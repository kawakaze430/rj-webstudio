import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  EDGE_PUBLISH_CONTRACTS,
  EDGE_PUBLISH_EVENT_TYPE,
  EDGE_PUBLISH_OP_KIND,
  EDGE_PUBLISH_STATUS,
  type DeltaCatchupResponse,
  type EdgePublishStatus,
  type EdgeRouteManifestEntry,
  type EdgeSnapshotManifest,
  type MutableVectorClock,
  type PersistedF03StateRecord,
  type PublishDeltaOp,
  type PublishRequest,
  type PublishResponse,
  type VectorClock,
} from "./edge_ssr_static_publishing_schema";

export interface EdgeDistributionResult {
  readonly edgeDeploymentId: string;
  readonly propagatedAt: string;
}

export interface EdgeDistributionProvider {
  readonly distribute: (
    manifest: EdgeSnapshotManifest,
    signal: AbortSignal
  ) => Promise<EdgeDistributionResult>;
}

export interface EdgeDeltaStreamEvent {
  readonly eventType: typeof EDGE_PUBLISH_EVENT_TYPE;
  readonly tenantId: string;
  readonly siteId: string;
  readonly lamportClock: number;
  readonly vectorClock: VectorClock;
  readonly deltas: readonly PublishDeltaOp[];
  readonly manifestEtag: string;
  readonly auditChecksum: string;
  readonly offlineFallback: boolean;
  readonly emittedAt: string;
}

export interface AuditChainEntry {
  readonly recordId: string;
  readonly tenantId: string;
  readonly status: EdgePublishStatus;
  readonly previousChecksum: string;
  readonly auditChecksum: string;
  readonly timestamp: string;
}

export interface EdgeServiceOptions {
  readonly distributionProvider?: EdgeDistributionProvider;
  readonly nowFn?: () => Date;
  readonly maxDeltaLogPerTenant?: number;
}

const GENESIS_CHECKSUM =
  "0000000000000000000000000000000000000000000000000000000000000000";

const DEFAULT_MAX_DELTA_LOG = 10_000;
const DEFAULT_TTL_SECONDS = 300;

export const canonicalJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      items.push(canonicalJson(item));
    }
    return `[${items.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const fieldVal = record[key];
    if (fieldVal !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${canonicalJson(fieldVal)}`);
    }
  }
  return `{${pairs.join(",")}}`;
};

export const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

export const mergeVectorClocks = (
  a: VectorClock,
  b: VectorClock
): VectorClock => {
  const keys = new Set<string>([...Object.keys(a), ...Object.keys(b)]);
  const sortedKeys = Array.from(keys).sort();
  const merged: MutableVectorClock = {};
  for (const key of sortedKeys) {
    const valA = a[key] ?? 0;
    const valB = b[key] ?? 0;
    merged[key] = valA >= valB ? valA : valB;
  }
  return merged;
};

const compareLex = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

export const compareDeltaOps = (
  a: PublishDeltaOp,
  b: PublishDeltaOp
): number => {
  if (a.lamportClock !== b.lamportClock) {
    return a.lamportClock - b.lamportClock;
  }
  const replicaOrder = compareLex(a.replicaId, b.replicaId);
  if (replicaOrder !== 0) {
    return replicaOrder;
  }
  const pathOrder = compareLex(a.path, b.path);
  if (pathOrder !== 0) {
    return pathOrder;
  }
  return compareLex(a.opId, b.opId);
};

interface DeltaLogEntry {
  readonly siteId: string;
  readonly op: PublishDeltaOp;
}

interface TenantState {
  lamportClock: number;
  vectorClock: VectorClock;
  manifestVersion: number;
  lastAuditChecksum: string;
  readonly winningOpsBySite: Map<string, Map<string, PublishDeltaOp>>;
  readonly latestManifestBySite: Map<string, EdgeSnapshotManifest>;
  readonly deltaLog: DeltaLogEntry[];
  readonly auditChain: AuditChainEntry[];
}

const createLocalEdgeDistributor = (
  nowFn: () => Date
): EdgeDistributionProvider => {
  const localEdgeStore = new Map<string, EdgeSnapshotManifest>();
  return {
    distribute: async (
      manifest: EdgeSnapshotManifest,
      signal: AbortSignal
    ): Promise<EdgeDistributionResult> => {
      if (signal.aborted) {
        throw new Error("Edge distribution aborted");
      }
      localEdgeStore.set(`${manifest.tenantId}::${manifest.siteId}`, manifest);
      return {
        edgeDeploymentId: `edge-dep-${manifest.contentDigest.slice(0, 16)}`,
        propagatedAt: nowFn().toISOString(),
      };
    },
  };
};

export class EdgeSsrStaticPublishingService {
  private readonly distributionProvider: EdgeDistributionProvider;
  private readonly nowFn: () => Date;
  private readonly maxDeltaLogPerTenant: number;
  private readonly tenantStates = new Map<string, TenantState>();
  private readonly recordsById = new Map<string, PersistedF03StateRecord>();
  private readonly idempotencyCache = new Map<string, PublishResponse>();
  private readonly inFlightByKey = new Map<string, Promise<PublishResponse>>();
  private readonly subscribersByTenant = new Map<
    string,
    Set<(event: EdgeDeltaStreamEvent) => void>
  >();

  constructor(options?: EdgeServiceOptions) {
    this.nowFn = options?.nowFn ?? (() => new Date());
    this.distributionProvider =
      options?.distributionProvider ?? createLocalEdgeDistributor(this.nowFn);
    this.maxDeltaLogPerTenant =
      options?.maxDeltaLogPerTenant ?? DEFAULT_MAX_DELTA_LOG;
  }

  private getOrCreateTenantState(tenantId: string): TenantState {
    const existing = this.tenantStates.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const created: TenantState = {
      lamportClock: 0,
      vectorClock: {},
      manifestVersion: 0,
      lastAuditChecksum: GENESIS_CHECKSUM,
      winningOpsBySite: new Map<string, Map<string, PublishDeltaOp>>(),
      latestManifestBySite: new Map<string, EdgeSnapshotManifest>(),
      deltaLog: [],
      auditChain: [],
    };
    this.tenantStates.set(tenantId, created);
    return created;
  }

  private getIdempotencyCompositeKey(
    tenantId: string,
    idempotencyKey: string
  ): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  private reconcileOperations(
    state: TenantState,
    siteId: string,
    operations: readonly PublishDeltaOp[]
  ): {
    readonly appliedOps: number;
    readonly supersededOps: number;
    readonly acceptedDeltas: readonly PublishDeltaOp[];
  } {
    let siteOps = state.winningOpsBySite.get(siteId);
    if (siteOps === undefined) {
      siteOps = new Map<string, PublishDeltaOp>();
      state.winningOpsBySite.set(siteId, siteOps);
    }

    const sortedIncoming = [...operations].sort(compareDeltaOps);
    let appliedOps = 0;
    let supersededOps = 0;
    const acceptedDeltas: PublishDeltaOp[] = [];

    for (const op of sortedIncoming) {
      state.vectorClock = mergeVectorClocks(state.vectorClock, op.vectorClock);
      if (op.lamportClock > state.lamportClock) {
        state.lamportClock = op.lamportClock;
      }

      const currentWinner = siteOps.get(op.path);
      if (
        currentWinner === undefined ||
        compareDeltaOps(op, currentWinner) > 0
      ) {
        siteOps.set(op.path, op);
        appliedOps += 1;
        acceptedDeltas.push(op);
        state.deltaLog.push({ siteId, op });
      } else {
        supersededOps += 1;
      }
    }

    if (state.deltaLog.length > this.maxDeltaLogPerTenant) {
      const overflow = state.deltaLog.length - this.maxDeltaLogPerTenant;
      state.deltaLog.splice(0, overflow);
    }

    return { appliedOps, supersededOps, acceptedDeltas };
  }

  private compactManifest(
    state: TenantState,
    tenantId: string,
    siteId: string,
    offlineFallback: boolean
  ): EdgeSnapshotManifest {
    const siteOps =
      state.winningOpsBySite.get(siteId) ?? new Map<string, PublishDeltaOp>();
    const activePaths = Array.from(siteOps.keys()).sort(compareLex);
    const routes: EdgeRouteManifestEntry[] = [];

    for (const routePath of activePaths) {
      const op = siteOps.get(routePath);
      if (op === undefined || op.kind === EDGE_PUBLISH_OP_KIND.DELETE_ROUTE) {
        continue;
      }
      const headers = op.headers ?? {};
      const ttlSeconds = op.ttlSeconds ?? DEFAULT_TTL_SECONDS;
      const routePayload = canonicalJson({
        path: op.path,
        renderMode: op.renderMode,
        contentHash: op.contentHash ?? null,
        htmlBody: op.htmlBody ?? null,
        designTokenRef: op.designTokenRef ?? null,
        astTagDigest: op.astTagDigest ?? null,
        headers,
        ttlSeconds,
      });
      const contentDigest = sha256Hex(routePayload);
      const etag = `"sha256-${contentDigest.slice(0, 32)}"`;

      routes.push({
        path: op.path,
        renderMode: op.renderMode,
        contentDigest,
        etag,
        lamportClock: op.lamportClock,
        replicaId: op.replicaId,
        opId: op.opId,
        designTokenRef: op.designTokenRef,
        astTagDigest: op.astTagDigest,
        headers,
        ttlSeconds,
        updatedAt: op.timestampIso,
      });
    }

    const manifestPayload = canonicalJson({
      tenantId,
      siteId,
      contracts: EDGE_PUBLISH_CONTRACTS,
      routes: routes.map((r) => ({
        path: r.path,
        renderMode: r.renderMode,
        contentDigest: r.contentDigest,
        etag: r.etag,
        designTokenRef: r.designTokenRef ?? null,
        astTagDigest: r.astTagDigest ?? null,
        headers: r.headers,
        ttlSeconds: r.ttlSeconds,
      })),
    });
    const contentDigest = sha256Hex(manifestPayload);
    const etag = `"sha256-${contentDigest.slice(0, 32)}"`;

    state.manifestVersion += 1;
    const manifest: EdgeSnapshotManifest = {
      manifestId: `mft_${contentDigest.slice(0, 24)}`,
      tenantId,
      siteId,
      version: state.manifestVersion,
      lamportClock: state.lamportClock,
      vectorClock: state.vectorClock,
      routes,
      contentDigest,
      etag,
      contracts: EDGE_PUBLISH_CONTRACTS,
      compactedAt: this.nowFn().toISOString(),
      offlineFallback,
    };
    state.latestManifestBySite.set(siteId, manifest);
    return manifest;
  }

  private recordStateTransition(
    state: TenantState,
    recordId: string,
    tenantId: string,
    idempotencyKey: string,
    status: EdgePublishStatus,
    payloadJson: string,
    createdAt: string
  ): PersistedF03StateRecord {
    const updatedAt = this.nowFn().toISOString();
    const previousChecksum = state.lastAuditChecksum;
    const auditChecksum = sha256Hex(
      `${previousChecksum}|${canonicalJson({
        id: recordId,
        tenant_id: tenantId,
        idempotency_key: idempotencyKey,
        status,
        payload_json: payloadJson,
        created_at: createdAt,
        updated_at: updatedAt,
      })}`
    );

    state.lastAuditChecksum = auditChecksum;
    state.auditChain.push({
      recordId,
      tenantId,
      status,
      previousChecksum,
      auditChecksum,
      timestamp: updatedAt,
    });

    const record: PersistedF03StateRecord = {
      id: recordId,
      tenant_id: tenantId,
      idempotency_key: idempotencyKey,
      status,
      payload_json: payloadJson,
      audit_checksum: auditChecksum,
      created_at: createdAt,
      updated_at: updatedAt,
    };
    this.recordsById.set(recordId, record);
    return record;
  }

  private emitDeltaStreamEvent(
    tenantId: string,
    siteId: string,
    manifest: EdgeSnapshotManifest,
    deltas: readonly PublishDeltaOp[],
    auditChecksum: string,
    offlineFallback: boolean
  ): void {
    const listeners = this.subscribersByTenant.get(tenantId);
    if (listeners === undefined || listeners.size === 0) {
      return;
    }
    const event: EdgeDeltaStreamEvent = {
      eventType: EDGE_PUBLISH_EVENT_TYPE,
      tenantId,
      siteId,
      lamportClock: manifest.lamportClock,
      vectorClock: manifest.vectorClock,
      deltas,
      manifestEtag: manifest.etag,
      auditChecksum,
      offlineFallback,
      emittedAt: this.nowFn().toISOString(),
    };
    for (const listener of listeners) {
      listener(event);
    }
  }

  public async publish(
    request: PublishRequest,
    signal?: AbortSignal
  ): Promise<PublishResponse> {
    const compositeKey = this.getIdempotencyCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );

    const cached = this.idempotencyCache.get(compositeKey);
    if (cached !== undefined) {
      return {
        ...cached,
        deduplicated: true,
        propagationMs: 0,
      };
    }

    const inFlight = this.inFlightByKey.get(compositeKey);
    if (inFlight !== undefined) {
      const resolved = await inFlight;
      return {
        ...resolved,
        deduplicated: true,
      };
    }

    const execution = this.executePublish(request, signal);
    this.inFlightByKey.set(compositeKey, execution);
    try {
      const result = await execution;
      this.idempotencyCache.set(compositeKey, result);
      return result;
    } finally {
      this.inFlightByKey.delete(compositeKey);
    }
  }

  private async executePublish(
    request: PublishRequest,
    signal?: AbortSignal
  ): Promise<PublishResponse> {
    const startedAt = performance.now();
    const state = this.getOrCreateTenantState(request.tenantId);
    const recordId = `f03_${randomUUID().replace(/-/g, "")}`;
    const createdAt = this.nowFn().toISOString();

    const queuedPayload = canonicalJson({
      siteId: request.siteId,
      operationCount: request.operations.length,
    });
    this.recordStateTransition(
      state,
      recordId,
      request.tenantId,
      request.idempotencyKey,
      EDGE_PUBLISH_STATUS.QUEUED,
      queuedPayload,
      createdAt
    );

    const { appliedOps, supersededOps, acceptedDeltas } =
      this.reconcileOperations(state, request.siteId, request.operations);

    const reconcilingPayload = canonicalJson({
      siteId: request.siteId,
      appliedOps,
      supersededOps,
      lamportClock: state.lamportClock,
      vectorClock: state.vectorClock,
    });
    this.recordStateTransition(
      state,
      recordId,
      request.tenantId,
      request.idempotencyKey,
      EDGE_PUBLISH_STATUS.RECONCILING,
      reconcilingPayload,
      createdAt
    );

    const manifest = this.compactManifest(
      state,
      request.tenantId,
      request.siteId,
      false
    );
    const compactedPayload = canonicalJson({
      manifestId: manifest.manifestId,
      etag: manifest.etag,
      contentDigest: manifest.contentDigest,
      routeCount: manifest.routes.length,
    });
    this.recordStateTransition(
      state,
      recordId,
      request.tenantId,
      request.idempotencyKey,
      EDGE_PUBLISH_STATUS.COMPACTED,
      compactedPayload,
      createdAt
    );

    const effectiveSignal = signal ?? new AbortController().signal;
    const distribution = await this.distributionProvider.distribute(
      manifest,
      effectiveSignal
    );

    const publishedPayload = canonicalJson({
      manifest,
      edgeDeploymentId: distribution.edgeDeploymentId,
      propagatedAt: distribution.propagatedAt,
      appliedOps,
      supersededOps,
    });
    const finalRecord = this.recordStateTransition(
      state,
      recordId,
      request.tenantId,
      request.idempotencyKey,
      EDGE_PUBLISH_STATUS.PUBLISHED,
      publishedPayload,
      createdAt
    );

    this.emitDeltaStreamEvent(
      request.tenantId,
      request.siteId,
      manifest,
      acceptedDeltas,
      finalRecord.audit_checksum,
      false
    );

    const propagationMs = Number((performance.now() - startedAt).toFixed(3));
    return {
      record: finalRecord,
      manifest,
      appliedOps,
      supersededOps,
      deduplicated: false,
      offlineFallback: false,
      propagationMs,
      eventType: EDGE_PUBLISH_EVENT_TYPE,
    };
  }

  public buildOfflineFallbackPublish(
    request: PublishRequest,
    reason: string
  ): PublishResponse {
    const startedAt = performance.now();
    const compositeKey = this.getIdempotencyCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );
    const cached = this.idempotencyCache.get(compositeKey);
    if (cached !== undefined) {
      return {
        ...cached,
        deduplicated: true,
        propagationMs: Number((performance.now() - startedAt).toFixed(3)),
      };
    }

    const state = this.getOrCreateTenantState(request.tenantId);
    const recordId = `f03_fb_${randomUUID().replace(/-/g, "")}`;
    const createdAt = this.nowFn().toISOString();

    const { appliedOps, supersededOps, acceptedDeltas } =
      this.reconcileOperations(state, request.siteId, request.operations);

    const manifest = this.compactManifest(
      state,
      request.tenantId,
      request.siteId,
      true
    );

    const fallbackPayload = canonicalJson({
      manifest,
      fallbackReason: reason,
      appliedOps,
      supersededOps,
    });
    const finalRecord = this.recordStateTransition(
      state,
      recordId,
      request.tenantId,
      request.idempotencyKey,
      EDGE_PUBLISH_STATUS.OFFLINE_FALLBACK,
      fallbackPayload,
      createdAt
    );

    this.emitDeltaStreamEvent(
      request.tenantId,
      request.siteId,
      manifest,
      acceptedDeltas,
      finalRecord.audit_checksum,
      true
    );

    const response: PublishResponse = {
      record: finalRecord,
      manifest,
      appliedOps,
      supersededOps,
      deduplicated: false,
      offlineFallback: true,
      propagationMs: Number((performance.now() - startedAt).toFixed(3)),
      eventType: EDGE_PUBLISH_EVENT_TYPE,
    };
    this.idempotencyCache.set(compositeKey, response);
    return response;
  }

  public getDeltaSince(
    tenantId: string,
    sinceLamportClock: number,
    siteId?: string
  ): DeltaCatchupResponse {
    const startedAt = performance.now();
    const state = this.tenantStates.get(tenantId);
    if (state === undefined) {
      return {
        tenantId,
        sinceLamportClock,
        currentLamportClock: 0,
        vectorClock: {},
        deltas: [],
        manifestEtag: null,
        catchupMs: Number((performance.now() - startedAt).toFixed(3)),
      };
    }

    const matching: PublishDeltaOp[] = [];
    for (const entry of state.deltaLog) {
      if (siteId !== undefined && entry.siteId !== siteId) {
        continue;
      }
      if (entry.op.lamportClock > sinceLamportClock) {
        matching.push(entry.op);
      }
    }
    matching.sort(compareDeltaOps);

    let manifestEtag: string | null = null;
    if (siteId !== undefined) {
      manifestEtag = state.latestManifestBySite.get(siteId)?.etag ?? null;
    } else {
      for (const manifest of state.latestManifestBySite.values()) {
        manifestEtag = manifest.etag;
      }
    }

    return {
      tenantId,
      sinceLamportClock,
      currentLamportClock: state.lamportClock,
      vectorClock: state.vectorClock,
      deltas: matching,
      manifestEtag,
      catchupMs: Number((performance.now() - startedAt).toFixed(3)),
    };
  }

  public getRecordById(
    tenantId: string,
    recordId: string
  ): PersistedF03StateRecord | null {
    const record = this.recordsById.get(recordId);
    if (record === undefined || record.tenant_id !== tenantId) {
      return null;
    }
    return record;
  }

  public getRecordOwnerTenant(recordId: string): string | null {
    const record = this.recordsById.get(recordId);
    return record === undefined ? null : record.tenant_id;
  }

  public getLatestManifest(
    tenantId: string,
    siteId?: string
  ): EdgeSnapshotManifest | null {
    const state = this.tenantStates.get(tenantId);
    if (state === undefined) {
      return null;
    }
    if (siteId !== undefined) {
      return state.latestManifestBySite.get(siteId) ?? null;
    }
    let latest: EdgeSnapshotManifest | null = null;
    for (const manifest of state.latestManifestBySite.values()) {
      if (latest === null || manifest.version > latest.version) {
        latest = manifest;
      }
    }
    return latest;
  }

  public getAuditChain(tenantId: string): readonly AuditChainEntry[] {
    const state = this.tenantStates.get(tenantId);
    return state === undefined ? [] : [...state.auditChain];
  }

  public verifyAuditChain(tenantId: string): boolean {
    const state = this.tenantStates.get(tenantId);
    if (state === undefined) {
      return true;
    }
    let expectedPrevious = GENESIS_CHECKSUM;
    for (const entry of state.auditChain) {
      if (entry.previousChecksum !== expectedPrevious) {
        return false;
      }
      if (!/^[0-9a-f]{64}$/.test(entry.auditChecksum)) {
        return false;
      }
      expectedPrevious = entry.auditChecksum;
    }
    return expectedPrevious === state.lastAuditChecksum;
  }

  public subscribeDeltas(
    tenantId: string,
    listener: (event: EdgeDeltaStreamEvent) => void
  ): () => void {
    let listeners = this.subscribersByTenant.get(tenantId);
    if (listeners === undefined) {
      listeners = new Set<(event: EdgeDeltaStreamEvent) => void>();
      this.subscribersByTenant.set(tenantId, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.subscribersByTenant.get(tenantId);
      if (current !== undefined) {
        current.delete(listener);
        if (current.size === 0) {
          this.subscribersByTenant.delete(tenantId);
        }
      }
    };
  }
}

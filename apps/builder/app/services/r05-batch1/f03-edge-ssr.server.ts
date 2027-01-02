import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import type {
  AuthGuardDependencies,
  R05Role,
  VerifiedPrincipal,
} from "../r05-auth-guard.server";
import type {
  Batch1FeatureKey,
  Batch1StateRecord,
  PrismaR05Batch1Repository,
} from "./prisma-repositories.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
  type TenantCircuitBreaker,
  type TenantRateLimiter,
} from "./resilience-and-crypto.server";
import type {
  CloudEventEnvelope,
  SseProgressEvent,
} from "./resilience-and-crypto.server";

const FEATURE_KEY: Batch1FeatureKey = "r05CoreF03State";
const FEATURE_ID = "R05-F03";
const CLOUD_EVENT_TYPE = "com.atelier.r05.edge_ssr_static_publishing.v1";
const CLOUD_EVENT_SOURCE = "/api/v2/edge-ssr";
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

const isLocalPath = (path: string) => {
  try {
    const decoded = decodeURIComponent(path);
    return (
      decoded.startsWith("/") &&
      !decoded.startsWith("//") &&
      !decoded.includes("\\") &&
      !decoded.split("/").includes("..")
    );
  } catch {
    return false;
  }
};

export const edgeSsrDeltaSchema = z.object({
  opId: z.string().trim().min(1).max(128).optional(),
  path: z.string().trim().min(1).max(512).refine(isLocalPath),
  op: z.enum(["upsert", "delete", "revalidate"]).default("upsert"),
  nodeId: z.string().trim().min(1).max(64).default("edge-primary"),
  lamport: z.number().int().min(0).optional(),
  contentHash: z.string().trim().min(1).max(128).optional(),
  html: z.string().max(500_000).optional(),
  headers: z.record(z.string().min(1), z.string()).optional(),
  ttlSeconds: z.number().int().min(0).max(31_536_000).optional(),
  payload: z.unknown().optional(),
});

export const edgeSsrPublishSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  siteSlug: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
  region: z.string().trim().min(2).max(64),
  lamportClock: z.number().int().min(0),
  vectorClock: z.record(z.string().min(1), z.number().int().min(0)),
  deltas: z.array(edgeSsrDeltaSchema).max(500),
  expectedVersion: z.number().int().min(1).optional(),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export const edgeSsrPatchSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  id: z.string().trim().min(1).max(128).optional(),
  siteSlug: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
    .optional(),
  region: z.string().trim().min(2).max(64).optional(),
  lamportClock: z.number().int().min(0).optional(),
  vectorClock: z.record(z.string().min(1), z.number().int().min(0)).optional(),
  deltas: z.array(edgeSsrDeltaSchema).max(500).optional(),
  expectedVersion: z.number().int().min(1),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export type EdgeSsrDeltaInput = z.infer<typeof edgeSsrDeltaSchema>;
export type EdgeSsrPublishInput = z.infer<typeof edgeSsrPublishSchema>;
export type EdgeSsrPatchInput = z.infer<typeof edgeSsrPatchSchema>;

export interface CompactedEdgeRoute {
  readonly path: string;
  readonly op: "upsert" | "revalidate";
  readonly nodeId: string;
  readonly lamport: number;
  readonly contentHash: string;
  readonly html?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly ttlSeconds?: number;
  readonly payload?: unknown;
}

export interface EdgeTombstone {
  readonly path: string;
  readonly nodeId: string;
  readonly lamport: number;
}

export interface EdgeSsrSnapshotState {
  readonly siteSlug: string;
  readonly region: string;
  readonly lamportClock: number;
  readonly vectorClock: Readonly<Record<string, number>>;
  readonly routes: Readonly<Record<string, CompactedEdgeRoute>>;
  readonly tombstones: Readonly<Record<string, EdgeTombstone>>;
  readonly snapshotDigest: string;
  readonly compactedDeltaCount: number;
  readonly appliedDeltaCount: number;
}

export interface F03EdgeSsrDependencies {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch1Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly emitCloudEvent?: (
    event: CloudEventEnvelope<unknown>
  ) => void | Promise<void>;
}

export interface F03EdgeSsrHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly handlePatch: (request: Request) => Promise<Response>;
  readonly handleDelete: (request: Request) => Promise<Response>;
}

const isRecordObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const mergeVectorClocks = (
  base: Readonly<Record<string, number>>,
  incoming: Readonly<Record<string, number>>
): Record<string, number> => {
  const keys = new Set<string>([
    ...Object.keys(base),
    ...Object.keys(incoming),
  ]);
  const sortedKeys = [...keys].sort();
  const merged: Record<string, number> = {};
  for (const key of sortedKeys) {
    const baseVal = base[key] ?? 0;
    const incomingVal = incoming[key] ?? 0;
    merged[key] = Math.max(baseVal, incomingVal);
  }
  return merged;
};

const isIncomingNewer = (
  existingLamport: number,
  existingNodeId: string,
  incomingLamport: number,
  incomingNodeId: string
): boolean => {
  if (incomingLamport !== existingLamport) {
    return incomingLamport > existingLamport;
  }
  return incomingNodeId >= existingNodeId;
};

const extractExistingSnapshot = (
  payloadJson: unknown
): EdgeSsrSnapshotState | null => {
  if (!isRecordObject(payloadJson)) {
    return null;
  }
  const siteSlug =
    typeof payloadJson.siteSlug === "string" ? payloadJson.siteSlug : null;
  const region =
    typeof payloadJson.region === "string" ? payloadJson.region : null;
  const lamportClock =
    typeof payloadJson.lamportClock === "number"
      ? payloadJson.lamportClock
      : null;
  if (siteSlug === null || region === null || lamportClock === null) {
    return null;
  }
  const vectorClock: Record<string, number> = {};
  if (isRecordObject(payloadJson.vectorClock)) {
    for (const [k, v] of Object.entries(payloadJson.vectorClock)) {
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) {
        vectorClock[k] = Math.floor(v);
      }
    }
  }
  const routes: Record<string, CompactedEdgeRoute> = {};
  if (isRecordObject(payloadJson.routes)) {
    for (const [pathKey, rawRoute] of Object.entries(payloadJson.routes)) {
      if (
        isRecordObject(rawRoute) &&
        typeof rawRoute.path === "string" &&
        typeof rawRoute.nodeId === "string" &&
        typeof rawRoute.lamport === "number" &&
        typeof rawRoute.contentHash === "string" &&
        (rawRoute.op === "upsert" || rawRoute.op === "revalidate")
      ) {
        routes[pathKey] = {
          path: rawRoute.path,
          op: rawRoute.op,
          nodeId: rawRoute.nodeId,
          lamport: rawRoute.lamport,
          contentHash: rawRoute.contentHash,
          ...(typeof rawRoute.html === "string" ? { html: rawRoute.html } : {}),
          ...(isRecordObject(rawRoute.headers)
            ? { headers: rawRoute.headers as Record<string, string> }
            : {}),
          ...(typeof rawRoute.ttlSeconds === "number"
            ? { ttlSeconds: rawRoute.ttlSeconds }
            : {}),
          ...(rawRoute.payload !== undefined
            ? { payload: rawRoute.payload }
            : {}),
        };
      }
    }
  }
  const tombstones: Record<string, EdgeTombstone> = {};
  if (isRecordObject(payloadJson.tombstones)) {
    for (const [pathKey, rawTomb] of Object.entries(payloadJson.tombstones)) {
      if (
        isRecordObject(rawTomb) &&
        typeof rawTomb.path === "string" &&
        typeof rawTomb.nodeId === "string" &&
        typeof rawTomb.lamport === "number"
      ) {
        tombstones[pathKey] = {
          path: rawTomb.path,
          nodeId: rawTomb.nodeId,
          lamport: rawTomb.lamport,
        };
      }
    }
  }
  const snapshotDigest =
    typeof payloadJson.snapshotDigest === "string"
      ? payloadJson.snapshotDigest
      : sha256Canonical({
          siteSlug,
          region,
          lamportClock,
          vectorClock,
          routes,
          tombstones,
        });
  const compactedDeltaCount =
    typeof payloadJson.compactedDeltaCount === "number"
      ? payloadJson.compactedDeltaCount
      : Object.keys(routes).length;
  const appliedDeltaCount =
    typeof payloadJson.appliedDeltaCount === "number"
      ? payloadJson.appliedDeltaCount
      : 0;

  return {
    siteSlug,
    region,
    lamportClock,
    vectorClock,
    routes,
    tombstones,
    snapshotDigest,
    compactedDeltaCount,
    appliedDeltaCount,
  };
};

export const reconcileEdgeSsrSnapshot = (
  existing: EdgeSsrSnapshotState | null,
  input: {
    readonly siteSlug: string;
    readonly region: string;
    readonly lamportClock: number;
    readonly vectorClock: Readonly<Record<string, number>>;
    readonly deltas: readonly EdgeSsrDeltaInput[];
  }
): EdgeSsrSnapshotState => {
  const routes: Record<string, CompactedEdgeRoute> = {
    ...(existing?.routes ?? {}),
  };
  const tombstones: Record<string, EdgeTombstone> = {
    ...(existing?.tombstones ?? {}),
  };
  let maxLamport = Math.max(existing?.lamportClock ?? 0, input.lamportClock);
  const mergedClock = mergeVectorClocks(
    existing?.vectorClock ?? {},
    input.vectorClock
  );

  const orderedDeltas = [...input.deltas].sort((a, b) => {
    const aLamport = a.lamport ?? input.lamportClock;
    const bLamport = b.lamport ?? input.lamportClock;
    if (aLamport !== bLamport) {
      return aLamport - bLamport;
    }
    if (a.nodeId !== b.nodeId) {
      return a.nodeId.localeCompare(b.nodeId);
    }
    if (a.path !== b.path) {
      return a.path.localeCompare(b.path);
    }
    const aOpId = a.opId ?? "";
    const bOpId = b.opId ?? "";
    if (aOpId !== bOpId) {
      return aOpId.localeCompare(bOpId);
    }
    return a.op.localeCompare(b.op);
  });

  for (const delta of orderedDeltas) {
    const deltaLamport = delta.lamport ?? input.lamportClock;
    if (deltaLamport > maxLamport) {
      maxLamport = deltaLamport;
    }
    const existingNodeTick = mergedClock[delta.nodeId] ?? 0;
    if (deltaLamport > existingNodeTick) {
      mergedClock[delta.nodeId] = deltaLamport;
    }

    const existingRoute = routes[delta.path];
    const existingTombstone = tombstones[delta.path];

    const currentMaxLamport = Math.max(
      existingRoute?.lamport ?? -1,
      existingTombstone?.lamport ?? -1
    );
    const currentWinningNode =
      existingRoute &&
      existingRoute.lamport >= (existingTombstone?.lamport ?? -1)
        ? existingRoute.nodeId
        : (existingTombstone?.nodeId ?? "");

    if (
      currentMaxLamport >= 0 &&
      !isIncomingNewer(
        currentMaxLamport,
        currentWinningNode,
        deltaLamport,
        delta.nodeId
      )
    ) {
      continue;
    }

    if (delta.op === "delete") {
      delete routes[delta.path];
      tombstones[delta.path] = {
        path: delta.path,
        nodeId: delta.nodeId,
        lamport: deltaLamport,
      };
      continue;
    }

    if (delta.op === "revalidate") {
      // Refresh only an existing publication. A revalidation carries no new
      // content and cannot turn a deletion into an empty live page.
      if (existingRoute) {
        routes[delta.path] = {
          ...existingRoute,
          op: "revalidate",
          nodeId: delta.nodeId,
          lamport: deltaLamport,
          ...(delta.ttlSeconds === undefined
            ? {}
            : { ttlSeconds: delta.ttlSeconds }),
        };
      }
      continue;
    }

    delete tombstones[delta.path];
    const computedContentHash =
      delta.contentHash ??
      sha256Canonical({
        path: delta.path,
        op: delta.op,
        html: delta.html ?? null,
        headers: delta.headers ?? null,
        ttlSeconds: delta.ttlSeconds ?? null,
        payload: delta.payload ?? null,
      });

    routes[delta.path] = {
      path: delta.path,
      op: delta.op,
      nodeId: delta.nodeId,
      lamport: deltaLamport,
      contentHash: computedContentHash,
      ...(delta.html !== undefined ? { html: delta.html } : {}),
      ...(delta.headers !== undefined ? { headers: delta.headers } : {}),
      ...(delta.ttlSeconds !== undefined
        ? { ttlSeconds: delta.ttlSeconds }
        : {}),
      ...(delta.payload !== undefined ? { payload: delta.payload } : {}),
    };
  }

  const sortedRoutes: Record<string, CompactedEdgeRoute> = {};
  for (const pathKey of Object.keys(routes).sort()) {
    const item = routes[pathKey];
    if (item !== undefined) {
      sortedRoutes[pathKey] = item;
    }
  }

  const sortedTombstones: Record<string, EdgeTombstone> = {};
  for (const pathKey of Object.keys(tombstones).sort()) {
    const item = tombstones[pathKey];
    if (item !== undefined) {
      sortedTombstones[pathKey] = item;
    }
  }

  const finalVectorClock = mergeVectorClocks(mergedClock, {});
  const snapshotCore = {
    siteSlug: input.siteSlug,
    region: input.region,
    lamportClock: maxLamport,
    vectorClock: finalVectorClock,
    routes: sortedRoutes,
    tombstones: sortedTombstones,
  };
  const snapshotDigest = sha256Canonical(snapshotCore);

  return {
    ...snapshotCore,
    snapshotDigest,
    compactedDeltaCount:
      Object.keys(sortedRoutes).length + Object.keys(sortedTombstones).length,
    appliedDeltaCount:
      (existing?.appliedDeltaCount ?? 0) + orderedDeltas.length,
  };
};

const readIdempotencyKey = (request: Request): string | null => {
  const raw =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    "";
  return raw.length > 0 ? raw : null;
};

const extractStoredRequestDigest = (
  record: Batch1StateRecord
): string | null => {
  if (!isRecordObject(record.extraMetaJson)) {
    return null;
  }
  return typeof record.extraMetaJson.requestDigest === "string"
    ? record.extraMetaJson.requestDigest
    : null;
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      ),
    };
  }
};

const buildSsePublishEvents = (params: {
  readonly recordId: string;
  readonly snapshot: EdgeSsrSnapshotState;
  readonly responseBody: Record<string, unknown>;
}): readonly SseProgressEvent[] => [
  {
    id: `${params.recordId}-1`,
    event: "edge_ssr.validated",
    data: {
      recordId: params.recordId,
      siteSlug: params.snapshot.siteSlug,
      region: params.snapshot.region,
      lamportClock: params.snapshot.lamportClock,
    },
  },
  {
    id: `${params.recordId}-2`,
    event: "edge_ssr.reconciled",
    data: {
      recordId: params.recordId,
      snapshotDigest: params.snapshot.snapshotDigest,
      compactedDeltaCount: params.snapshot.compactedDeltaCount,
      vectorClock: params.snapshot.vectorClock,
    },
  },
  {
    id: `${params.recordId}-3`,
    event: "edge_ssr.completed",
    data: params.responseBody,
  },
];

const buildDegradedStaticFallback = (params: {
  readonly principal: VerifiedPrincipal;
  readonly request: Request;
  readonly action: string;
  readonly snapshot: EdgeSsrSnapshotState;
  readonly recordId: string;
  readonly startMs: number;
  readonly reason: string;
}): Record<string, unknown> => {
  const cloudEvent = buildCloudEvent({
    type: CLOUD_EVENT_TYPE,
    source: CLOUD_EVENT_SOURCE,
    subject: `${params.principal.tenantId}/${params.recordId}`,
    data: {
      featureId: FEATURE_ID,
      action: params.action,
      recordId: params.recordId,
      tenantId: params.principal.tenantId,
      siteSlug: params.snapshot.siteSlug,
      region: params.snapshot.region,
      lamportClock: params.snapshot.lamportClock,
      snapshotDigest: params.snapshot.snapshotDigest,
      degraded: true,
      fallbackMode: "static-edge-cache",
      reason: params.reason,
    },
    traceparent: params.request.headers.get("traceparent") ?? undefined,
  });

  return {
    featureId: FEATURE_ID,
    id: params.recordId,
    tenantId: params.principal.tenantId,
    status: "DEGRADED_STATIC_FALLBACK",
    persisted: false,
    degraded: true,
    fallbackMode: "static-edge-cache",
    reason: params.reason,
    snapshot: params.snapshot,
    snapshotDigest: params.snapshot.snapshotDigest,
    cloudEvent,
    serverMs: measureServerMs(params.startMs),
  };
};

export const createF03EdgeSsrHandlers = (
  deps: F03EdgeSsrDependencies
): F03EdgeSsrHandlers => {
  const circuitBreaker = deps.circuitBreaker;
  const rateLimiter = deps.rateLimiter;

  const authorizeAndLimit = async (
    request: Request,
    requiredRole: R05Role
  ): Promise<
    | {
        readonly ok: true;
        readonly principal: VerifiedPrincipal;
        readonly rateRemaining: number;
      }
    | { readonly ok: false; readonly response: Response }
  > => {
    const authResult = await authenticateR05Request(request, deps.auth, {
      requiredRole,
    });
    if (!authResult.ok) {
      return { ok: false, response: authResult.response };
    }
    const limit = rateLimiter.consume(authResult.principal.tenantId);
    if (!limit.allowed) {
      return {
        ok: false,
        response: buildNoStoreJsonResponse(
          {
            error: {
              code: "RATE_LIMITED",
              message:
                "Tenant rate limit exceeded for Edge SSR/Static Publishing.",
            },
            remaining: limit.remaining,
          },
          429
        ),
      };
    }
    return {
      ok: true,
      principal: authResult.principal,
      rateRemaining: limit.remaining,
    };
  };

  const emitEventSafely = async (
    event: CloudEventEnvelope<unknown>
  ): Promise<void> => {
    if (!deps.emitCloudEvent) {
      return;
    }
    try {
      await deps.emitCloudEvent(event);
    } catch {
      // Non-blocking best-effort event emission
    }
  };

  const appendImmutableAudit = async (params: {
    readonly principal: VerifiedPrincipal;
    readonly action: string;
    readonly recordId: string;
    readonly snapshotDigest: string;
    readonly costUnits: number;
  }): Promise<{
    readonly auditChecksum: string;
    readonly prevChecksum: string;
  }> => {
    const latest = await deps.repository.getLatestLedgerEntry(
      params.principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latest?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: params.principal.tenantId,
      featureId: FEATURE_ID,
      actorId: params.principal.actorId,
      action: params.action,
      recordId: params.recordId,
      snapshotDigest: params.snapshotDigest,
      costUnits: params.costUnits,
    });
    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: params.principal.tenantId,
      featureId: FEATURE_ID,
      actorId: params.principal.actorId,
      action: params.action,
      costUnits: Math.max(0, params.costUnits),
      auditChecksum,
      prevChecksum,
    });
    return { auditChecksum, prevChecksum };
  };

  const handleGet = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const guard = await authorizeAndLimit(request, "viewer");
    if (!guard.ok) {
      return guard.response;
    }
    const { principal, rateRemaining } = guard;
    const url = new URL(request.url);
    const recordId = url.searchParams.get("id")?.trim() ?? "";
    const siteSlugFilter = url.searchParams.get("siteSlug")?.trim() ?? "";
    const rawLimit = url.searchParams.get("limit")?.trim() ?? "";
    const parsedLimit =
      rawLimit.length > 0 ? Number.parseInt(rawLimit, 10) : DEFAULT_LIMIT;
    const limit =
      Number.isFinite(parsedLimit) && parsedLimit > 0
        ? Math.min(parsedLimit, MAX_LIMIT)
        : DEFAULT_LIMIT;

    if (circuitBreaker.isOpen(principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          tenantId: principal.tenantId,
          status: "DEGRADED_STATIC_FALLBACK",
          degraded: true,
          fallbackMode: "static-edge-cache",
          records: [],
          rateRemaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    try {
      if (recordId.length > 0) {
        const record = await deps.repository.findById(
          FEATURE_KEY,
          principal.tenantId,
          recordId
        );
        if (!record) {
          return buildNoStoreJsonResponse(
            {
              error: {
                code: "NOT_FOUND",
                message: "Edge SSR snapshot record not found for tenant.",
              },
            },
            404
          );
        }
        circuitBreaker.recordSuccess(principal.tenantId);
        return buildNoStoreJsonResponse(
          {
            featureId: FEATURE_ID,
            record,
            rateRemaining,
            serverMs: measureServerMs(startMs),
          },
          200
        );
      }

      const records = await deps.repository.listByTenant(
        FEATURE_KEY,
        principal.tenantId,
        limit
      );
      const filtered =
        siteSlugFilter.length > 0
          ? records.filter((rec) => {
              const snap = extractExistingSnapshot(rec.payloadJson);
              return snap?.siteSlug === siteSlugFilter;
            })
          : records;
      const ledger = await deps.repository.listLedgerEntries(
        principal.tenantId,
        FEATURE_ID,
        20
      );
      circuitBreaker.recordSuccess(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          tenantId: principal.tenantId,
          degraded: false,
          records: filtered,
          ledgerCount: ledger.length,
          rateRemaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    } catch {
      circuitBreaker.recordFailure(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          tenantId: principal.tenantId,
          status: "DEGRADED_STATIC_FALLBACK",
          degraded: true,
          fallbackMode: "static-edge-cache",
          records: [],
          rateRemaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const guard = await authorizeAndLimit(request, "editor");
    if (!guard.ok) {
      return guard.response;
    }
    const { principal, rateRemaining } = guard;

    const jsonResult = await parseJsonBody(request);
    if (!jsonResult.ok) {
      return jsonResult.response;
    }

    const parsed = edgeSsrPublishSchema.safeParse(jsonResult.data);
    if (!parsed.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid Edge SSR/Static Publishing payload.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }

    const input = parsed.data;
    const requestDigest = sha256Canonical({
      siteSlug: input.siteSlug,
      region: input.region,
      lamportClock: input.lamportClock,
      vectorClock: input.vectorClock,
      deltas: input.deltas,
    });
    const headerIdempotencyKey = readIdempotencyKey(request);
    const idempotencyKey = headerIdempotencyKey ?? `f03-${randomUUID()}`;
    const snapshot = reconcileEdgeSsrSnapshot(null, {
      siteSlug: input.siteSlug,
      region: input.region,
      lamportClock: input.lamportClock,
      vectorClock: input.vectorClock,
      deltas: input.deltas,
    });

    if (
      input.simulatePoolDegraded === true ||
      circuitBreaker.isOpen(principal.tenantId)
    ) {
      if (input.simulatePoolDegraded === true) {
        circuitBreaker.recordFailure(principal.tenantId);
      }
      const fallbackId = `degraded-${randomUUID()}`;
      const fallbackBody = buildDegradedStaticFallback({
        principal,
        request,
        action: "PUBLISH_DEGRADED_FALLBACK",
        snapshot,
        recordId: fallbackId,
        startMs,
        reason:
          input.simulatePoolDegraded === true
            ? "SIMULATED_POOL_DEGRADED"
            : "TENANT_CIRCUIT_OPEN",
      });
      await emitEventSafely(
        fallbackBody.cloudEvent as CloudEventEnvelope<unknown>
      );
      if (input.stream === true) {
        const response = createSseProgressResponse(
          buildSsePublishEvents({
            recordId: fallbackId,
            snapshot,
            responseBody: fallbackBody,
          })
        );
        return new Response(response.body, {
          headers: response.headers,
          status: 503,
        });
      }
      return buildNoStoreJsonResponse(fallbackBody, 503);
    }

    try {
      if (headerIdempotencyKey !== null) {
        const existing = await deps.repository.findByIdempotencyKey(
          FEATURE_KEY,
          principal.tenantId,
          headerIdempotencyKey
        );
        if (existing !== null) {
          const existingDigest = extractStoredRequestDigest(existing);
          if (existingDigest !== null && existingDigest !== requestDigest) {
            return buildNoStoreJsonResponse(
              {
                error: {
                  code: "IDEMPOTENCY_CONFLICT",
                  message:
                    "Idempotency-Key was already used with a different payload.",
                },
              },
              409
            );
          }
          if (
            input.expectedVersion !== undefined &&
            existing.version !== input.expectedVersion
          ) {
            return buildNoStoreJsonResponse(
              {
                error: {
                  code: "VERSION_CONFLICT",
                  message:
                    "Optimistic concurrency conflict: expectedVersion does not match current record version.",
                  currentVersion: existing.version,
                },
              },
              409
            );
          }
          const existingSnap =
            extractExistingSnapshot(existing.payloadJson) ?? snapshot;
          const replayBody: Record<string, unknown> = {
            featureId: FEATURE_ID,
            id: existing.id,
            tenantId: principal.tenantId,
            version: existing.version,
            status: existing.status,
            degraded: existing.degraded,
            idempotentReplay: true,
            snapshot: existingSnap,
            snapshotDigest: existingSnap.snapshotDigest,
            auditChecksum: existing.auditChecksum,
            rateRemaining,
            serverMs: measureServerMs(startMs),
          };
          circuitBreaker.recordSuccess(principal.tenantId);
          if (input.stream === true) {
            return createSseProgressResponse(
              buildSsePublishEvents({
                recordId: existing.id,
                snapshot: existingSnap,
                responseBody: replayBody,
              })
            );
          }
          return buildNoStoreJsonResponse(replayBody, 200);
        }
      }

      const recordId = randomUUID();
      const costUnits = Math.max(1, input.deltas.length);
      const { auditChecksum, prevChecksum } = await appendImmutableAudit({
        principal,
        action: "PUBLISH_SNAPSHOT",
        recordId,
        snapshotDigest: snapshot.snapshotDigest,
        costUnits,
      });

      const created = await deps.repository.createRecord(FEATURE_KEY, {
        id: recordId,
        tenantId: principal.tenantId,
        idempotencyKey,
        status: "PUBLISHED",
        payloadJson: snapshot,
        auditChecksum,
        degraded: false,
        extraMetaJson: {
          requestDigest,
          prevChecksum,
          siteSlug: input.siteSlug,
          region: input.region,
        },
      });

      const cloudEvent = buildCloudEvent({
        type: CLOUD_EVENT_TYPE,
        source: CLOUD_EVENT_SOURCE,
        subject: `${principal.tenantId}/${created.id}`,
        data: {
          featureId: FEATURE_ID,
          action: "PUBLISH_SNAPSHOT",
          recordId: created.id,
          tenantId: principal.tenantId,
          siteSlug: snapshot.siteSlug,
          region: snapshot.region,
          version: created.version,
          lamportClock: snapshot.lamportClock,
          snapshotDigest: snapshot.snapshotDigest,
          degraded: false,
        },
        traceparent: request.headers.get("traceparent") ?? undefined,
      });
      await emitEventSafely(cloudEvent);
      circuitBreaker.recordSuccess(principal.tenantId);

      const responseBody: Record<string, unknown> = {
        featureId: FEATURE_ID,
        id: created.id,
        tenantId: principal.tenantId,
        version: created.version,
        status: created.status,
        degraded: created.degraded,
        idempotentReplay: false,
        snapshot,
        snapshotDigest: snapshot.snapshotDigest,
        auditChecksum: created.auditChecksum,
        cloudEvent,
        rateRemaining,
        serverMs: measureServerMs(startMs),
      };

      if (input.stream === true) {
        return createSseProgressResponse(
          buildSsePublishEvents({
            recordId: created.id,
            snapshot,
            responseBody,
          })
        );
      }
      return buildNoStoreJsonResponse(responseBody, 201);
    } catch {
      circuitBreaker.recordFailure(principal.tenantId);
      const fallbackId = `degraded-${randomUUID()}`;
      const fallbackBody = buildDegradedStaticFallback({
        principal,
        request,
        action: "PUBLISH_DEGRADED_FALLBACK",
        snapshot,
        recordId: fallbackId,
        startMs,
        reason: "REPOSITORY_UNAVAILABLE",
      });
      await emitEventSafely(
        fallbackBody.cloudEvent as CloudEventEnvelope<unknown>
      );
      if (input.stream === true) {
        const response = createSseProgressResponse(
          buildSsePublishEvents({
            recordId: fallbackId,
            snapshot,
            responseBody: fallbackBody,
          })
        );
        return new Response(response.body, {
          headers: response.headers,
          status: 503,
        });
      }
      return buildNoStoreJsonResponse(fallbackBody, 503);
    }
  };

  const handlePatch = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const guard = await authorizeAndLimit(request, "editor");
    if (!guard.ok) {
      return guard.response;
    }
    const { principal, rateRemaining } = guard;

    const jsonResult = await parseJsonBody(request);
    if (!jsonResult.ok) {
      return jsonResult.response;
    }

    const parsed = edgeSsrPatchSchema.safeParse(jsonResult.data);
    if (!parsed.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid Edge SSR delta-sync patch payload.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }

    const input = parsed.data;
    const url = new URL(request.url);
    const recordId = input.id ?? url.searchParams.get("id")?.trim() ?? "";
    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "Record id is required in body or query parameter.",
          },
        },
        400
      );
    }

    if (
      input.simulatePoolDegraded === true ||
      circuitBreaker.isOpen(principal.tenantId)
    ) {
      if (input.simulatePoolDegraded === true) {
        circuitBreaker.recordFailure(principal.tenantId);
      }
      const fallbackSnapshot = reconcileEdgeSsrSnapshot(null, {
        siteSlug: input.siteSlug ?? "degraded-site",
        region: input.region ?? "global",
        lamportClock: input.lamportClock ?? 0,
        vectorClock: input.vectorClock ?? {},
        deltas: input.deltas ?? [],
      });
      const fallbackBody = buildDegradedStaticFallback({
        principal,
        request,
        action: "PATCH_DEGRADED_FALLBACK",
        snapshot: fallbackSnapshot,
        recordId,
        startMs,
        reason:
          input.simulatePoolDegraded === true
            ? "SIMULATED_POOL_DEGRADED"
            : "TENANT_CIRCUIT_OPEN",
      });
      await emitEventSafely(
        fallbackBody.cloudEvent as CloudEventEnvelope<unknown>
      );
      if (input.stream === true) {
        const response = createSseProgressResponse(
          buildSsePublishEvents({
            recordId,
            snapshot: fallbackSnapshot,
            responseBody: fallbackBody,
          })
        );
        return new Response(response.body, {
          headers: response.headers,
          status: 503,
        });
      }
      return buildNoStoreJsonResponse(fallbackBody, 503);
    }

    try {
      const existing = await deps.repository.findById(
        FEATURE_KEY,
        principal.tenantId,
        recordId
      );
      if (!existing) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Edge SSR snapshot record not found for tenant.",
            },
          },
          404
        );
      }

      if (existing.version !== input.expectedVersion) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "VERSION_CONFLICT",
              message:
                "Optimistic concurrency conflict: expectedVersion does not match current record version.",
              currentVersion: existing.version,
            },
          },
          409
        );
      }

      const existingSnapshot = extractExistingSnapshot(existing.payloadJson);
      const nextSnapshot = reconcileEdgeSsrSnapshot(existingSnapshot, {
        siteSlug:
          input.siteSlug ?? existingSnapshot?.siteSlug ?? "default-site",
        region: input.region ?? existingSnapshot?.region ?? "global",
        lamportClock:
          input.lamportClock ?? (existingSnapshot?.lamportClock ?? 0) + 1,
        vectorClock: input.vectorClock ?? {},
        deltas: input.deltas ?? [],
      });

      const costUnits = Math.max(1, (input.deltas ?? []).length);
      const { auditChecksum, prevChecksum } = await appendImmutableAudit({
        principal,
        action: "DELTA_SYNC_PATCH",
        recordId: existing.id,
        snapshotDigest: nextSnapshot.snapshotDigest,
        costUnits,
      });

      const updateResult = await deps.repository.updateOptimistic(FEATURE_KEY, {
        id: existing.id,
        tenantId: principal.tenantId,
        expectedVersion: input.expectedVersion,
        status: "PUBLISHED",
        payloadJson: nextSnapshot,
        auditChecksum,
        degraded: false,
        extraMetaJson: {
          ...(isRecordObject(existing.extraMetaJson)
            ? existing.extraMetaJson
            : {}),
          prevChecksum,
          lastPatchDigest: nextSnapshot.snapshotDigest,
        },
      });

      if (!updateResult.updated || !updateResult.record) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "VERSION_CONFLICT",
              message:
                "Optimistic concurrency conflict while committing delta sync.",
            },
          },
          409
        );
      }

      const cloudEvent = buildCloudEvent({
        type: CLOUD_EVENT_TYPE,
        source: CLOUD_EVENT_SOURCE,
        subject: `${principal.tenantId}/${updateResult.record.id}`,
        data: {
          featureId: FEATURE_ID,
          action: "DELTA_SYNC_PATCH",
          recordId: updateResult.record.id,
          tenantId: principal.tenantId,
          siteSlug: nextSnapshot.siteSlug,
          region: nextSnapshot.region,
          version: updateResult.record.version,
          lamportClock: nextSnapshot.lamportClock,
          snapshotDigest: nextSnapshot.snapshotDigest,
          degraded: false,
        },
        traceparent: request.headers.get("traceparent") ?? undefined,
      });
      await emitEventSafely(cloudEvent);
      circuitBreaker.recordSuccess(principal.tenantId);

      const responseBody: Record<string, unknown> = {
        featureId: FEATURE_ID,
        id: updateResult.record.id,
        tenantId: principal.tenantId,
        version: updateResult.record.version,
        status: updateResult.record.status,
        degraded: updateResult.record.degraded,
        snapshot: nextSnapshot,
        snapshotDigest: nextSnapshot.snapshotDigest,
        auditChecksum: updateResult.record.auditChecksum,
        cloudEvent,
        rateRemaining,
        serverMs: measureServerMs(startMs),
      };

      if (input.stream === true) {
        return createSseProgressResponse(
          buildSsePublishEvents({
            recordId: updateResult.record.id,
            snapshot: nextSnapshot,
            responseBody,
          })
        );
      }
      return buildNoStoreJsonResponse(responseBody, 200);
    } catch {
      circuitBreaker.recordFailure(principal.tenantId);
      const fallbackSnapshot = reconcileEdgeSsrSnapshot(null, {
        siteSlug: input.siteSlug ?? "degraded-site",
        region: input.region ?? "global",
        lamportClock: input.lamportClock ?? 0,
        vectorClock: input.vectorClock ?? {},
        deltas: input.deltas ?? [],
      });
      const fallbackBody = buildDegradedStaticFallback({
        principal,
        request,
        action: "PATCH_DEGRADED_FALLBACK",
        snapshot: fallbackSnapshot,
        recordId,
        startMs,
        reason: "REPOSITORY_UNAVAILABLE",
      });
      await emitEventSafely(
        fallbackBody.cloudEvent as CloudEventEnvelope<unknown>
      );
      return buildNoStoreJsonResponse(fallbackBody, 503);
    }
  };

  const handleDelete = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const guard = await authorizeAndLimit(request, "admin");
    if (!guard.ok) {
      return guard.response;
    }
    const { principal, rateRemaining } = guard;

    const url = new URL(request.url);
    let recordId = url.searchParams.get("id")?.trim() ?? "";
    if (recordId.length === 0) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const jsonResult = await parseJsonBody(request);
        if (
          jsonResult.ok &&
          isRecordObject(jsonResult.data) &&
          typeof jsonResult.data.id === "string"
        ) {
          recordId = jsonResult.data.id.trim();
        }
      }
    }

    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message:
              "Record id is required to soft-delete an Edge SSR snapshot.",
          },
        },
        400
      );
    }

    try {
      const existing = await deps.repository.findById(
        FEATURE_KEY,
        principal.tenantId,
        recordId
      );
      if (!existing) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Edge SSR snapshot record not found for tenant.",
            },
          },
          404
        );
      }

      const deleted = await deps.repository.softDelete(
        FEATURE_KEY,
        principal.tenantId,
        recordId
      );
      if (!deleted) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Edge SSR snapshot record already deleted.",
            },
          },
          404
        );
      }

      const existingSnap = extractExistingSnapshot(existing.payloadJson);
      const { auditChecksum } = await appendImmutableAudit({
        principal,
        action: "SOFT_DELETE_SNAPSHOT",
        recordId,
        snapshotDigest: existingSnap?.snapshotDigest ?? existing.auditChecksum,
        costUnits: 0,
      });

      const cloudEvent = buildCloudEvent({
        type: CLOUD_EVENT_TYPE,
        source: CLOUD_EVENT_SOURCE,
        subject: `${principal.tenantId}/${recordId}`,
        data: {
          featureId: FEATURE_ID,
          action: "SOFT_DELETE_SNAPSHOT",
          recordId,
          tenantId: principal.tenantId,
          siteSlug: existingSnap?.siteSlug ?? null,
          region: existingSnap?.region ?? null,
          ledgerRefunded: false,
        },
        traceparent: request.headers.get("traceparent") ?? undefined,
      });
      await emitEventSafely(cloudEvent);
      circuitBreaker.recordSuccess(principal.tenantId);

      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          id: recordId,
          tenantId: principal.tenantId,
          status: "DELETED",
          deleted: true,
          ledgerRefunded: false,
          auditChecksum,
          cloudEvent,
          rateRemaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    } catch {
      circuitBreaker.recordFailure(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          id: recordId,
          tenantId: principal.tenantId,
          status: "DEGRADED_STATIC_FALLBACK",
          degraded: true,
          fallbackMode: "static-edge-cache",
          rateRemaining,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }
  };

  return {
    handleGet,
    handlePost,
    handlePatch,
    handleDelete,
  };
};

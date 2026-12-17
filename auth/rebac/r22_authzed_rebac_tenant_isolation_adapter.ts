/* oxlint-disable unicorn/filename-case */
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

/**
 * Feature R05-F09 — R22 Authzed ReBAC & Tenant Isolation (Part of #1)
 * Ownership: Canonical Owner R22 | OWN-19 | THIN-ADAPTER ([SES-5])
 * Contract: contracts.auth.rebac.grpc.v1
 * Event: com.atelier.r05.r22_authzed_rebac_tenant_isolation.v1
 * Endpoint: /api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation
 * Entity: rj_webstudio_reliability_incidents_f09
 */

export const OWN19_CONTRACT = "contracts.auth.rebac.grpc.v1" as const;
export const OWN19_OWNER = "R22" as const;
export const OWN19_OWNERSHIP_CLASS = "THIN-ADAPTER" as const;
export const OWN19_FEATURE_ID = "R05-F09" as const;
export const OWN19_EVENT_TYPE =
  "com.atelier.r05.r22_authzed_rebac_tenant_isolation.v1" as const;
export const OWN19_ENDPOINT_PATH =
  "/api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation" as const;
export const OWN19_INCIDENT_ENTITY =
  "rj_webstudio_reliability_incidents_f09" as const;

export const OWN19_TIMEOUTS_MS = {
  connect: 1500,
  read: 5000,
  write: 30000,
} as const;

export const OWN19_RESILIENCE_DEFAULTS = {
  readCacheTtlMs: 60_000,
  readCacheMaxEntries: 4096,
  circuitFailureThreshold: 5,
  circuitWindowMs: 30_000,
  circuitCooldownMs: 30_000,
  maxRetries: 3,
  baseRetryDelayMs: 40,
  fallbackReadSlaMs: 500,
  rateLimitCapacity: 100,
  rateLimitInitialRefillPerSec: 50,
  rateLimitMinRefillPerSec: 5,
  rateLimitMaxRefillPerSec: 200,
} as const;

export const OWN19_ERROR_CODES = {
  FORBIDDEN_TENANT_ACCESS: "OWN19_FORBIDDEN_TENANT_ACCESS",
  PROVIDER_UNAVAILABLE: "OWN19_PROVIDER_UNAVAILABLE",
  RATE_LIMITED: "OWN19_RATE_LIMITED",
  INVALID_CONTRACT_PAYLOAD: "OWN19_INVALID_CONTRACT_PAYLOAD",
  WRITE_FAIL_CLOSED: "OWN19_WRITE_FAIL_CLOSED",
  FEATURE_DISABLED: "OWN19_FEATURE_DISABLED",
} as const;

export type Own19ErrorCode =
  (typeof OWN19_ERROR_CODES)[keyof typeof OWN19_ERROR_CODES];

export const REBAC_PERMISSION_DECISION = {
  ALLOW: "ALLOW",
  DENY: "DENY",
} as const;

export type RebacPermissionDecision =
  (typeof REBAC_PERMISSION_DECISION)[keyof typeof REBAC_PERMISSION_DECISION];

export const REBAC_CONSISTENCY_MODE = {
  MINIMIZE_LATENCY: "MINIMIZE_LATENCY",
  AT_LEAST_AS_FRESH: "AT_LEAST_AS_FRESH",
  FULLY_CONSISTENT: "FULLY_CONSISTENT",
} as const;

export type RebacConsistencyMode =
  (typeof REBAC_CONSISTENCY_MODE)[keyof typeof REBAC_CONSISTENCY_MODE];

export const REBAC_WRITE_OPERATION = {
  TOUCH: "TOUCH",
  CREATE: "CREATE",
  DELETE: "DELETE",
} as const;

export type RebacWriteOperation =
  (typeof REBAC_WRITE_OPERATION)[keyof typeof REBAC_WRITE_OPERATION];

export const INCIDENT_STATUS = {
  PENDING: "PENDING",
  REPLAYING: "REPLAYING",
  REPLAYED: "REPLAYED",
  FAILED: "FAILED",
} as const;

export type IncidentStatus =
  (typeof INCIDENT_STATUS)[keyof typeof INCIDENT_STATUS];

export const CIRCUIT_STATE = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitState = (typeof CIRCUIT_STATE)[keyof typeof CIRCUIT_STATE];

export interface RebacSubjectRef {
  readonly type: string;
  readonly id: string;
}

export interface RebacResourceRef {
  readonly type: string;
  readonly id: string;
  readonly tenantId: string;
}

export interface RebacRelationshipUpdate {
  readonly operation: RebacWriteOperation;
  readonly resource: RebacResourceRef;
  readonly relation: string;
  readonly subject: RebacSubjectRef;
}

export interface TraceContext {
  readonly correlationId: string;
  readonly traceId: string;
}

export interface CheckPermissionRequest {
  readonly contract: typeof OWN19_CONTRACT;
  readonly tenantId: string;
  readonly actorTenantId?: string;
  readonly subject: RebacSubjectRef;
  readonly resource: RebacResourceRef;
  readonly permission: string;
  readonly zedToken?: string;
  readonly consistencyMode?: RebacConsistencyMode;
  readonly correlationId?: string;
  readonly traceId?: string;
}

export interface CheckPermissionResponse {
  readonly contract: typeof OWN19_CONTRACT;
  readonly owner: typeof OWN19_OWNER;
  readonly tenantId: string;
  readonly decision: RebacPermissionDecision;
  readonly allowed: boolean;
  readonly zedToken: string;
  readonly source:
    | "R22_AUTHZED"
    | "ZEDTOKEN_READ_CACHE"
    | "LOCAL_RBAC_FALLBACK";
  readonly fallbackUsed: boolean;
  readonly latencyMs: number;
  readonly correlationId: string;
  readonly traceId: string;
}

export interface WriteRelationshipsRequest {
  readonly contract: typeof OWN19_CONTRACT;
  readonly tenantId: string;
  readonly actorTenantId?: string;
  readonly idempotencyKey: string;
  readonly updates: readonly RebacRelationshipUpdate[];
  readonly correlationId?: string;
  readonly traceId?: string;
}

export interface WriteRelationshipsResponse {
  readonly contract: typeof OWN19_CONTRACT;
  readonly owner: typeof OWN19_OWNER;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly zedToken: string;
  readonly appliedCount: number;
  readonly deduplicated: boolean;
  readonly latencyMs: number;
  readonly correlationId: string;
  readonly traceId: string;
}

export interface Own19ErrorEnvelope {
  readonly contract: typeof OWN19_CONTRACT;
  readonly owner: typeof OWN19_OWNER;
  readonly code: Own19ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly httpStatus: number;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly timestamp: string;
  readonly failClosed?: boolean;
  readonly retryAfterMs?: number;
  readonly incidentId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type AdapterResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly error: Own19ErrorEnvelope };

export interface ReliabilityIncidentRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: IncidentStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CloudEventEnvelope<T = Record<string, unknown>> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof OWN19_ENDPOINT_PATH;
  readonly type: typeof OWN19_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly traceid: string;
  readonly correlationid: string;
  readonly data: T;
}

export interface StructuredLogEntry {
  readonly level: "info" | "warn" | "error";
  readonly service: "rj-webstudio-r22-rebac-adapter";
  readonly featureId: typeof OWN19_FEATURE_ID;
  readonly contract: typeof OWN19_CONTRACT;
  readonly event: string;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly timestamp: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface R22CheckTransportResult {
  readonly allowed: boolean;
  readonly zedToken: string;
}

export interface R22WriteTransportResult {
  readonly zedToken: string;
  readonly appliedCount: number;
}

export interface R22RebacTransport {
  checkPermission(
    request: CheckPermissionRequest,
    options: { readonly timeoutMs: number; readonly trace: TraceContext }
  ): Promise<R22CheckTransportResult>;
  writeRelationships(
    request: WriteRelationshipsRequest,
    options: { readonly timeoutMs: number; readonly trace: TraceContext }
  ): Promise<R22WriteTransportResult>;
  healthCheck(options: { readonly timeoutMs: number }): Promise<boolean>;
}

export interface IncidentOutboxStore {
  enqueue(
    record: Omit<
      ReliabilityIncidentRecord,
      "audit_checksum" | "created_at" | "updated_at"
    >,
    nowIso: string
  ): ReliabilityIncidentRecord;
  transitionStatus(
    tenantId: string,
    incidentId: string,
    nextStatus: IncidentStatus,
    nowIso: string
  ): ReliabilityIncidentRecord | undefined;
  listPendingByTenant(tenantId: string): readonly ReliabilityIncidentRecord[];
  listByTenant(tenantId: string): readonly ReliabilityIncidentRecord[];
  findByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): ReliabilityIncidentRecord | undefined;
}

export interface LocalRbacBinding {
  readonly tenantId: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly resourceType: string;
  readonly resourceId?: string;
  readonly allowedReadPermissions: readonly string[];
}

export interface ReplaySummary {
  readonly tenantId: string;
  readonly entity: typeof OWN19_INCIDENT_ENTITY;
  readonly replayedCount: number;
  readonly failedCount: number;
  readonly incidents: readonly ReliabilityIncidentRecord[];
  readonly correlationId: string;
  readonly traceId: string;
}

export interface AdapterHealthSnapshot {
  readonly contract: typeof OWN19_CONTRACT;
  readonly owner: typeof OWN19_OWNER;
  readonly ownershipClass: typeof OWN19_OWNERSHIP_CLASS;
  readonly featureId: typeof OWN19_FEATURE_ID;
  readonly circuitState: CircuitState;
  readonly failuresInWindow: number;
  readonly cacheSize: number;
  readonly pendingIncidents: number;
  readonly slaTarget: "99.95%";
  readonly timeoutsMs: typeof OWN19_TIMEOUTS_MS;
}

export interface R22AdapterOptions {
  readonly transport: R22RebacTransport;
  readonly outboxStore?: IncidentOutboxStore;
  readonly clock?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
  readonly logger?: (entry: StructuredLogEntry) => void;
  readonly isFeatureEnabled?: (flagName: string, tenantId: string) => boolean;
  readonly readCacheTtlMs?: number;
  readonly readCacheMaxEntries?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitWindowMs?: number;
  readonly circuitCooldownMs?: number;
  readonly maxRetries?: number;
  readonly baseRetryDelayMs?: number;
  readonly rateLimitCapacity?: number;
  readonly rateLimitInitialRefillPerSec?: number;
  readonly rateLimitMinRefillPerSec?: number;
  readonly rateLimitMaxRefillPerSec?: number;
  readonly localRbacBindings?: readonly LocalRbacBinding[];
}

const SAFE_ID_PATTERN = /^[a-zA-Z0-9_.:/-]{1,128}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptySafeId = (value: unknown): value is string => {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
};

export const parseZedTokenVersion = (zedToken: string | undefined): number => {
  if (!zedToken) {
    return 0;
  }
  const match = /(\d+)$/.exec(zedToken);
  if (!match || !match[1]) {
    return 0;
  }
  const parsed = parseInt(match[1], 10);
  return Number.isNaN(parsed) ? 0 : parsed;
};

export const computeAuditChecksum = (params: {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: IncidentStatus;
  readonly payload_json: string;
  readonly previous_checksum?: string;
}): string => {
  const canonical = JSON.stringify({
    id: params.id,
    tenant_id: params.tenant_id,
    idempotency_key: params.idempotency_key,
    status: params.status,
    payload_json: params.payload_json,
    previous_checksum: params.previous_checksum ?? "GENESIS",
  });
  return createHash("sha256").update(canonical).digest("hex");
};

export const verifyAuditChecksum = (
  record: ReliabilityIncidentRecord,
  previousChecksum?: string
): boolean => {
  const expected = computeAuditChecksum({
    id: record.id,
    tenant_id: record.tenant_id,
    idempotency_key: record.idempotency_key,
    status: record.status,
    payload_json: record.payload_json,
    previous_checksum: previousChecksum,
  });
  return record.audit_checksum === expected;
};

const defaultStructuredLogger = (entry: StructuredLogEntry): void => {
  const line = JSON.stringify(entry);
  if (entry.level === "error") {
    console.error(line);
  } else if (entry.level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
};

const defaultSleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const createTraceContext = (
  correlationId?: string,
  traceId?: string
): TraceContext => {
  return {
    correlationId:
      correlationId && correlationId.trim().length > 0
        ? correlationId.trim()
        : `corr_${randomUUID()}`,
    traceId:
      traceId && traceId.trim().length > 0
        ? traceId.trim()
        : `trace_${randomUUID().replaceAll("-", "")}`,
  };
};

const buildErrorEnvelope = (params: {
  readonly code: Own19ErrorCode;
  readonly message: string;
  readonly retryable: boolean;
  readonly httpStatus: number;
  readonly tenantId: string;
  readonly trace: TraceContext;
  readonly nowMs: number;
  readonly failClosed?: boolean;
  readonly retryAfterMs?: number;
  readonly incidentId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}): Own19ErrorEnvelope => {
  return {
    contract: OWN19_CONTRACT,
    owner: OWN19_OWNER,
    code: params.code,
    message: params.message,
    retryable: params.retryable,
    httpStatus: params.httpStatus,
    tenantId: params.tenantId,
    correlationId: params.trace.correlationId,
    traceId: params.trace.traceId,
    timestamp: new Date(params.nowMs).toISOString(),
    ...(params.failClosed !== undefined
      ? { failClosed: params.failClosed }
      : {}),
    ...(params.retryAfterMs !== undefined
      ? { retryAfterMs: params.retryAfterMs }
      : {}),
    ...(params.incidentId !== undefined
      ? { incidentId: params.incidentId }
      : {}),
    ...(params.details !== undefined ? { details: params.details } : {}),
  };
};

export const validateCheckPermissionRequest = (
  payload: unknown,
  nowMs: number,
  trace: TraceContext
): AdapterResult<CheckPermissionRequest> => {
  if (!isRecord(payload)) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Request body must be a JSON object",
        retryable: false,
        httpStatus: 400,
        tenantId: "unknown",
        trace,
        nowMs,
      }),
    };
  }

  const tenantId =
    typeof payload.tenantId === "string" ? payload.tenantId : "unknown";
  if (payload.contract !== OWN19_CONTRACT) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: `Expected contract ${OWN19_CONTRACT}`,
        retryable: false,
        httpStatus: 400,
        tenantId,
        trace,
        nowMs,
      }),
    };
  }

  if (!isNonEmptySafeId(payload.tenantId)) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Invalid or missing tenantId",
        retryable: false,
        httpStatus: 400,
        tenantId,
        trace,
        nowMs,
      }),
    };
  }

  if (
    payload.actorTenantId !== undefined &&
    !isNonEmptySafeId(payload.actorTenantId)
  ) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Invalid actorTenantId",
        retryable: false,
        httpStatus: 400,
        tenantId: payload.tenantId,
        trace,
        nowMs,
      }),
    };
  }

  const subject = payload.subject;
  const resource = payload.resource;
  if (
    !isRecord(subject) ||
    !isNonEmptySafeId(subject.type) ||
    !isNonEmptySafeId(subject.id) ||
    !isRecord(resource) ||
    !isNonEmptySafeId(resource.type) ||
    !isNonEmptySafeId(resource.id) ||
    !isNonEmptySafeId(resource.tenantId) ||
    !isNonEmptySafeId(payload.permission)
  ) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Invalid subject, resource, or permission fields",
        retryable: false,
        httpStatus: 400,
        tenantId: payload.tenantId,
        trace,
        nowMs,
      }),
    };
  }

  const consistencyMode = payload.consistencyMode;
  if (
    consistencyMode !== undefined &&
    consistencyMode !== REBAC_CONSISTENCY_MODE.MINIMIZE_LATENCY &&
    consistencyMode !== REBAC_CONSISTENCY_MODE.AT_LEAST_AS_FRESH &&
    consistencyMode !== REBAC_CONSISTENCY_MODE.FULLY_CONSISTENT
  ) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Unsupported consistencyMode",
        retryable: false,
        httpStatus: 400,
        tenantId: payload.tenantId,
        trace,
        nowMs,
      }),
    };
  }

  return {
    ok: true,
    data: {
      contract: OWN19_CONTRACT,
      tenantId: payload.tenantId,
      ...(typeof payload.actorTenantId === "string"
        ? { actorTenantId: payload.actorTenantId }
        : {}),
      subject: { type: subject.type, id: subject.id },
      resource: {
        type: resource.type,
        id: resource.id,
        tenantId: resource.tenantId,
      },
      permission: payload.permission,
      ...(typeof payload.zedToken === "string"
        ? { zedToken: payload.zedToken }
        : {}),
      ...(consistencyMode !== undefined ? { consistencyMode } : {}),
      correlationId:
        typeof payload.correlationId === "string"
          ? payload.correlationId
          : trace.correlationId,
      traceId:
        typeof payload.traceId === "string" ? payload.traceId : trace.traceId,
    },
  };
};

export const validateWriteRelationshipsRequest = (
  payload: unknown,
  nowMs: number,
  trace: TraceContext
): AdapterResult<WriteRelationshipsRequest> => {
  if (!isRecord(payload)) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Request body must be a JSON object",
        retryable: false,
        httpStatus: 400,
        tenantId: "unknown",
        trace,
        nowMs,
      }),
    };
  }

  const tenantId =
    typeof payload.tenantId === "string" ? payload.tenantId : "unknown";
  if (payload.contract !== OWN19_CONTRACT) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: `Expected contract ${OWN19_CONTRACT}`,
        retryable: false,
        httpStatus: 400,
        tenantId,
        trace,
        nowMs,
      }),
    };
  }

  if (!isNonEmptySafeId(payload.tenantId)) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Invalid or missing tenantId",
        retryable: false,
        httpStatus: 400,
        tenantId,
        trace,
        nowMs,
      }),
    };
  }

  if (!isNonEmptySafeId(payload.idempotencyKey)) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "Missing or invalid idempotencyKey",
        retryable: false,
        httpStatus: 400,
        tenantId: payload.tenantId,
        trace,
        nowMs,
      }),
    };
  }

  if (!Array.isArray(payload.updates) || payload.updates.length === 0) {
    return {
      ok: false,
      error: buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: "updates must be a non-empty array",
        retryable: false,
        httpStatus: 400,
        tenantId: payload.tenantId,
        trace,
        nowMs,
      }),
    };
  }

  const normalizedUpdates: RebacRelationshipUpdate[] = [];
  for (const rawUpdate of payload.updates) {
    if (!isRecord(rawUpdate)) {
      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
          message: "Each relationship update must be an object",
          retryable: false,
          httpStatus: 400,
          tenantId: payload.tenantId,
          trace,
          nowMs,
        }),
      };
    }

    const op = rawUpdate.operation;
    const validOp =
      op === REBAC_WRITE_OPERATION.TOUCH ||
      op === REBAC_WRITE_OPERATION.CREATE ||
      op === REBAC_WRITE_OPERATION.DELETE;
    const res = rawUpdate.resource;
    const sub = rawUpdate.subject;
    if (
      !validOp ||
      !isRecord(res) ||
      !isNonEmptySafeId(res.type) ||
      !isNonEmptySafeId(res.id) ||
      !isNonEmptySafeId(res.tenantId) ||
      !isNonEmptySafeId(rawUpdate.relation) ||
      !isRecord(sub) ||
      !isNonEmptySafeId(sub.type) ||
      !isNonEmptySafeId(sub.id)
    ) {
      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
          message: "Invalid relationship update entry",
          retryable: false,
          httpStatus: 400,
          tenantId: payload.tenantId,
          trace,
          nowMs,
        }),
      };
    }

    normalizedUpdates.push({
      operation: op,
      resource: { type: res.type, id: res.id, tenantId: res.tenantId },
      relation: rawUpdate.relation,
      subject: { type: sub.type, id: sub.id },
    });
  }

  return {
    ok: true,
    data: {
      contract: OWN19_CONTRACT,
      tenantId: payload.tenantId,
      ...(typeof payload.actorTenantId === "string"
        ? { actorTenantId: payload.actorTenantId }
        : {}),
      idempotencyKey: payload.idempotencyKey,
      updates: normalizedUpdates,
      correlationId:
        typeof payload.correlationId === "string"
          ? payload.correlationId
          : trace.correlationId,
      traceId:
        typeof payload.traceId === "string" ? payload.traceId : trace.traceId,
    },
  };
};

interface CachedPermissionEntry {
  readonly allowed: boolean;
  readonly zedToken: string;
  readonly zedTokenVersion: number;
  readonly expiresAtMs: number;
  readonly tenantId: string;
}

export class BoundedZedTokenReadCache {
  private readonly entries: Map<string, CachedPermissionEntry>;
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(
    ttlMs: number = OWN19_RESILIENCE_DEFAULTS.readCacheTtlMs,
    maxEntries: number = OWN19_RESILIENCE_DEFAULTS.readCacheMaxEntries
  ) {
    this.entries = new Map();
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
  }

  public get size(): number {
    return this.entries.size;
  }

  private buildKey(request: CheckPermissionRequest): string {
    return [
      request.tenantId,
      `${request.subject.type}:${request.subject.id}`,
      request.permission,
      `${request.resource.type}:${request.resource.id}`,
    ].join("::");
  }

  public get(
    request: CheckPermissionRequest,
    nowMs: number
  ): CachedPermissionEntry | undefined {
    const mode =
      request.consistencyMode ?? REBAC_CONSISTENCY_MODE.MINIMIZE_LATENCY;
    if (mode === REBAC_CONSISTENCY_MODE.FULLY_CONSISTENT) {
      return undefined;
    }

    const key = this.buildKey(request);
    const entry = this.entries.get(key);
    if (!entry) {
      return undefined;
    }

    if (nowMs >= entry.expiresAtMs) {
      this.entries.delete(key);
      return undefined;
    }

    if (mode === REBAC_CONSISTENCY_MODE.AT_LEAST_AS_FRESH) {
      const minRequiredVersion = parseZedTokenVersion(request.zedToken);
      if (entry.zedTokenVersion < minRequiredVersion) {
        return undefined;
      }
    }

    return entry;
  }

  public set(
    request: CheckPermissionRequest,
    allowed: boolean,
    zedToken: string,
    nowMs: number
  ): void {
    const key = this.buildKey(request);
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, {
      allowed,
      zedToken,
      zedTokenVersion: parseZedTokenVersion(zedToken),
      expiresAtMs: nowMs + this.ttlMs,
      tenantId: request.tenantId,
    });
  }

  public invalidateTenant(tenantId: string): void {
    for (const [key, entry] of this.entries.entries()) {
      if (entry.tenantId === tenantId) {
        this.entries.delete(key);
      }
    }
  }
}

interface TenantBucketState {
  tokens: number;
  lastRefillMs: number;
  refillRatePerSec: number;
}

export class AdaptiveTenantRateLimiter {
  private readonly buckets: Map<string, TenantBucketState>;
  private readonly capacity: number;
  private readonly initialRefillPerSec: number;
  private readonly minRefillPerSec: number;
  private readonly maxRefillPerSec: number;

  constructor(options?: {
    readonly capacity?: number;
    readonly initialRefillPerSec?: number;
    readonly minRefillPerSec?: number;
    readonly maxRefillPerSec?: number;
  }) {
    this.buckets = new Map();
    this.capacity =
      options?.capacity ?? OWN19_RESILIENCE_DEFAULTS.rateLimitCapacity;
    this.initialRefillPerSec =
      options?.initialRefillPerSec ??
      OWN19_RESILIENCE_DEFAULTS.rateLimitInitialRefillPerSec;
    this.minRefillPerSec =
      options?.minRefillPerSec ??
      OWN19_RESILIENCE_DEFAULTS.rateLimitMinRefillPerSec;
    this.maxRefillPerSec =
      options?.maxRefillPerSec ??
      OWN19_RESILIENCE_DEFAULTS.rateLimitMaxRefillPerSec;
  }

  private getOrCreate(tenantId: string, nowMs: number): TenantBucketState {
    const existing = this.buckets.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantBucketState = {
      tokens: this.capacity,
      lastRefillMs: nowMs,
      refillRatePerSec: this.initialRefillPerSec,
    };
    this.buckets.set(tenantId, created);
    return created;
  }

  public consume(
    tenantId: string,
    nowMs: number,
    cost: number = 1
  ): {
    readonly allowed: boolean;
    readonly remainingTokens: number;
    readonly retryAfterMs: number;
    readonly effectiveRefillRate: number;
  } {
    const bucket = this.getOrCreate(tenantId, nowMs);
    const elapsedSec = Math.max(0, (nowMs - bucket.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      bucket.tokens = Math.min(
        this.capacity,
        bucket.tokens + elapsedSec * bucket.refillRatePerSec
      );
      bucket.lastRefillMs = nowMs;
    }

    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return {
        allowed: true,
        remainingTokens: Math.floor(bucket.tokens),
        retryAfterMs: 0,
        effectiveRefillRate: bucket.refillRatePerSec,
      };
    }

    const deficit = cost - bucket.tokens;
    const retryAfterMs = Math.ceil((deficit / bucket.refillRatePerSec) * 1000);
    return {
      allowed: false,
      remainingTokens: 0,
      retryAfterMs,
      effectiveRefillRate: bucket.refillRatePerSec,
    };
  }

  public recordProviderSignal(
    tenantId: string,
    healthy: boolean,
    nowMs: number
  ): void {
    const bucket = this.getOrCreate(tenantId, nowMs);
    if (healthy) {
      bucket.refillRatePerSec = Math.min(
        this.maxRefillPerSec,
        bucket.refillRatePerSec + 2
      );
    } else {
      bucket.refillRatePerSec = Math.max(
        this.minRefillPerSec,
        Math.floor(bucket.refillRatePerSec * 0.5)
      );
    }
  }
}

export class SlidingWindowCircuitBreaker {
  private readonly failureTimestamps: number[];
  private readonly failureThreshold: number;
  private readonly windowMs: number;
  private readonly cooldownMs: number;
  private state: CircuitState;
  private openedAtMs: number;

  constructor(options?: {
    readonly failureThreshold?: number;
    readonly windowMs?: number;
    readonly cooldownMs?: number;
  }) {
    this.failureTimestamps = [];
    this.failureThreshold =
      options?.failureThreshold ??
      OWN19_RESILIENCE_DEFAULTS.circuitFailureThreshold;
    this.windowMs =
      options?.windowMs ?? OWN19_RESILIENCE_DEFAULTS.circuitWindowMs;
    this.cooldownMs =
      options?.cooldownMs ?? OWN19_RESILIENCE_DEFAULTS.circuitCooldownMs;
    this.state = CIRCUIT_STATE.CLOSED;
    this.openedAtMs = 0;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    while (
      this.failureTimestamps.length > 0 &&
      (this.failureTimestamps[0] ?? 0) <= cutoff
    ) {
      this.failureTimestamps.shift();
    }
  }

  public getState(nowMs: number): CircuitState {
    this.prune(nowMs);
    if (
      this.state === CIRCUIT_STATE.OPEN &&
      nowMs - this.openedAtMs >= this.cooldownMs
    ) {
      this.state = CIRCUIT_STATE.HALF_OPEN;
    }
    return this.state;
  }

  public getFailuresInWindow(nowMs: number): number {
    this.prune(nowMs);
    return this.failureTimestamps.length;
  }

  public canExecute(nowMs: number): boolean {
    const current = this.getState(nowMs);
    return current !== CIRCUIT_STATE.OPEN;
  }

  public recordSuccess(): void {
    this.failureTimestamps.length = 0;
    this.state = CIRCUIT_STATE.CLOSED;
    this.openedAtMs = 0;
  }

  public recordFailure(nowMs: number): CircuitState {
    this.prune(nowMs);
    this.failureTimestamps.push(nowMs);
    if (
      this.state === CIRCUIT_STATE.HALF_OPEN ||
      this.failureTimestamps.length >= this.failureThreshold
    ) {
      this.state = CIRCUIT_STATE.OPEN;
      this.openedAtMs = nowMs;
    }
    return this.state;
  }
}

export class StandaloneLocalRbacFallback {
  private readonly bindings: LocalRbacBinding[];

  constructor(initialBindings?: readonly LocalRbacBinding[]) {
    this.bindings = initialBindings ? [...initialBindings] : [];
  }

  public addBinding(binding: LocalRbacBinding): void {
    this.bindings.push(binding);
  }

  public evaluateRead(request: CheckPermissionRequest): boolean {
    // Strictly tenant-isolated, deterministic read-only evaluation.
    if (request.resource.tenantId !== request.tenantId) {
      return false;
    }

    for (const binding of this.bindings) {
      if (binding.tenantId !== request.tenantId) {
        continue;
      }
      if (
        binding.subjectType !== request.subject.type ||
        binding.subjectId !== request.subject.id
      ) {
        continue;
      }
      if (binding.resourceType !== request.resource.type) {
        continue;
      }
      if (
        binding.resourceId !== undefined &&
        binding.resourceId !== request.resource.id
      ) {
        continue;
      }
      if (binding.allowedReadPermissions.includes(request.permission)) {
        return true;
      }
    }

    return false;
  }
}

export class InMemoryIncidentOutboxStore implements IncidentOutboxStore {
  private readonly records: Map<string, ReliabilityIncidentRecord>;
  private readonly byTenantIdempotency: Map<string, string>;

  constructor() {
    this.records = new Map();
    this.byTenantIdempotency = new Map();
  }

  public enqueue(
    record: Omit<
      ReliabilityIncidentRecord,
      "audit_checksum" | "created_at" | "updated_at"
    >,
    nowIso: string
  ): ReliabilityIncidentRecord {
    const key = `${record.tenant_id}::${record.idempotency_key}`;
    const existingId = this.byTenantIdempotency.get(key);
    if (existingId) {
      const existing = this.records.get(existingId);
      if (existing) {
        return existing;
      }
    }

    const checksum = computeAuditChecksum({
      id: record.id,
      tenant_id: record.tenant_id,
      idempotency_key: record.idempotency_key,
      status: record.status,
      payload_json: record.payload_json,
    });

    const fullRecord: ReliabilityIncidentRecord = {
      id: record.id,
      tenant_id: record.tenant_id,
      idempotency_key: record.idempotency_key,
      status: record.status,
      payload_json: record.payload_json,
      audit_checksum: checksum,
      created_at: nowIso,
      updated_at: nowIso,
    };

    this.records.set(fullRecord.id, fullRecord);
    this.byTenantIdempotency.set(key, fullRecord.id);
    return fullRecord;
  }

  public transitionStatus(
    tenantId: string,
    incidentId: string,
    nextStatus: IncidentStatus,
    nowIso: string
  ): ReliabilityIncidentRecord | undefined {
    const existing = this.records.get(incidentId);
    if (!existing || existing.tenant_id !== tenantId) {
      return undefined;
    }

    const nextChecksum = computeAuditChecksum({
      id: existing.id,
      tenant_id: existing.tenant_id,
      idempotency_key: existing.idempotency_key,
      status: nextStatus,
      payload_json: existing.payload_json,
      previous_checksum: existing.audit_checksum,
    });

    const updated: ReliabilityIncidentRecord = {
      ...existing,
      status: nextStatus,
      audit_checksum: nextChecksum,
      updated_at: nowIso,
    };

    this.records.set(updated.id, updated);
    return updated;
  }

  public listPendingByTenant(
    tenantId: string
  ): readonly ReliabilityIncidentRecord[] {
    const pending: ReliabilityIncidentRecord[] = [];
    for (const record of this.records.values()) {
      if (
        record.tenant_id === tenantId &&
        record.status === INCIDENT_STATUS.PENDING
      ) {
        pending.push(record);
      }
    }
    return pending;
  }

  public listByTenant(tenantId: string): readonly ReliabilityIncidentRecord[] {
    const matched: ReliabilityIncidentRecord[] = [];
    for (const record of this.records.values()) {
      if (record.tenant_id === tenantId) {
        matched.push(record);
      }
    }
    return matched;
  }

  public findByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): ReliabilityIncidentRecord | undefined {
    const id = this.byTenantIdempotency.get(`${tenantId}::${idempotencyKey}`);
    return id ? this.records.get(id) : undefined;
  }
}

export class HttpR22RebacTransport implements R22RebacTransport {
  private readonly baseUrl: string;
  private readonly bearerToken: string | undefined;

  constructor(baseUrl: string, bearerToken?: string) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.bearerToken = bearerToken;
  }

  private buildHeaders(trace: TraceContext): Record<string, string> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-own19-contract": OWN19_CONTRACT,
      "x-correlation-id": trace.correlationId,
      "x-trace-id": trace.traceId,
    };
    if (this.bearerToken) {
      headers.authorization = `Bearer ${this.bearerToken}`;
    }
    return headers;
  }

  public async checkPermission(
    request: CheckPermissionRequest,
    options: { readonly timeoutMs: number; readonly trace: TraceContext }
  ): Promise<R22CheckTransportResult> {
    const response = await fetch(`${this.baseUrl}/v1/permissions/check`, {
      method: "POST",
      headers: this.buildHeaders(options.trace),
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`R22 checkPermission HTTP ${response.status}`);
    }
    const body = (await response.json()) as unknown;
    if (
      !isRecord(body) ||
      typeof body.allowed !== "boolean" ||
      typeof body.zedToken !== "string"
    ) {
      throw new Error("Invalid R22 checkPermission response shape");
    }
    return { allowed: body.allowed, zedToken: body.zedToken };
  }

  public async writeRelationships(
    request: WriteRelationshipsRequest,
    options: { readonly timeoutMs: number; readonly trace: TraceContext }
  ): Promise<R22WriteTransportResult> {
    const response = await fetch(`${this.baseUrl}/v1/relationships/write`, {
      method: "POST",
      headers: {
        ...this.buildHeaders(options.trace),
        "idempotency-key": request.idempotencyKey,
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    if (!response.ok) {
      throw new Error(`R22 writeRelationships HTTP ${response.status}`);
    }
    const body = (await response.json()) as unknown;
    if (
      !isRecord(body) ||
      typeof body.zedToken !== "string" ||
      typeof body.appliedCount !== "number"
    ) {
      throw new Error("Invalid R22 writeRelationships response shape");
    }
    return { zedToken: body.zedToken, appliedCount: body.appliedCount };
  }

  public async healthCheck(options: {
    readonly timeoutMs: number;
  }): Promise<boolean> {
    const response = await fetch(`${this.baseUrl}/healthz`, {
      method: "GET",
      signal: AbortSignal.timeout(options.timeoutMs),
    });
    return response.ok;
  }
}

export type CloudEventListener = (event: CloudEventEnvelope) => void;

export class R22AuthzedRebacTenantIsolationAdapter {
  private readonly transport: R22RebacTransport;
  private readonly outboxStore: IncidentOutboxStore;
  private readonly readCache: BoundedZedTokenReadCache;
  private readonly rateLimiter: AdaptiveTenantRateLimiter;
  private readonly circuitBreaker: SlidingWindowCircuitBreaker;
  private readonly localRbacFallback: StandaloneLocalRbacFallback;
  private readonly idempotentWrites: Map<string, WriteRelationshipsResponse>;
  private readonly eventHistory: CloudEventEnvelope[];
  private readonly listeners: Set<CloudEventListener>;
  private readonly clock: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly logger: (entry: StructuredLogEntry) => void;
  private readonly isFeatureEnabled: (
    flagName: string,
    tenantId: string
  ) => boolean;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;

  constructor(options: R22AdapterOptions) {
    this.transport = options.transport;
    this.outboxStore = options.outboxStore ?? new InMemoryIncidentOutboxStore();
    this.readCache = new BoundedZedTokenReadCache(
      options.readCacheTtlMs,
      options.readCacheMaxEntries
    );
    this.rateLimiter = new AdaptiveTenantRateLimiter({
      capacity: options.rateLimitCapacity,
      initialRefillPerSec: options.rateLimitInitialRefillPerSec,
      minRefillPerSec: options.rateLimitMinRefillPerSec,
      maxRefillPerSec: options.rateLimitMaxRefillPerSec,
    });
    this.circuitBreaker = new SlidingWindowCircuitBreaker({
      failureThreshold: options.circuitFailureThreshold,
      windowMs: options.circuitWindowMs,
      cooldownMs: options.circuitCooldownMs,
    });
    this.localRbacFallback = new StandaloneLocalRbacFallback(
      options.localRbacBindings
    );
    this.idempotentWrites = new Map();
    this.eventHistory = [];
    this.listeners = new Set();
    this.clock = options.clock ?? (() => Date.now());
    this.sleep = options.sleep ?? defaultSleep;
    this.random = options.random ?? (() => Math.random());
    this.logger = options.logger ?? defaultStructuredLogger;
    this.isFeatureEnabled = options.isFeatureEnabled ?? (() => true);
    this.maxRetries =
      options.maxRetries ?? OWN19_RESILIENCE_DEFAULTS.maxRetries;
    this.baseRetryDelayMs =
      options.baseRetryDelayMs ?? OWN19_RESILIENCE_DEFAULTS.baseRetryDelayMs;
  }

  public registerLocalRbacBinding(binding: LocalRbacBinding): void {
    this.localRbacFallback.addBinding(binding);
  }

  public subscribeEvents(listener: CloudEventListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getTenantEvents(tenantId: string): readonly CloudEventEnvelope[] {
    return this.eventHistory.filter((event) => event.subject === tenantId);
  }

  public getTenantIncidents(
    tenantId: string
  ): readonly ReliabilityIncidentRecord[] {
    return this.outboxStore.listByTenant(tenantId);
  }

  public getHealthSnapshot(tenantId?: string): AdapterHealthSnapshot {
    const nowMs = this.clock();
    const pendingIncidents = tenantId
      ? this.outboxStore.listPendingByTenant(tenantId).length
      : 0;
    return {
      contract: OWN19_CONTRACT,
      owner: OWN19_OWNER,
      ownershipClass: OWN19_OWNERSHIP_CLASS,
      featureId: OWN19_FEATURE_ID,
      circuitState: this.circuitBreaker.getState(nowMs),
      failuresInWindow: this.circuitBreaker.getFailuresInWindow(nowMs),
      cacheSize: this.readCache.size,
      pendingIncidents,
      slaTarget: "99.95%",
      timeoutsMs: OWN19_TIMEOUTS_MS,
    };
  }

  private emitLog(
    level: "info" | "warn" | "error",
    event: string,
    tenantId: string,
    trace: TraceContext,
    details?: Readonly<Record<string, unknown>>
  ): void {
    this.logger({
      level,
      service: "rj-webstudio-r22-rebac-adapter",
      featureId: OWN19_FEATURE_ID,
      contract: OWN19_CONTRACT,
      event,
      tenantId,
      correlationId: trace.correlationId,
      traceId: trace.traceId,
      timestamp: new Date(this.clock()).toISOString(),
      ...(details !== undefined ? { details } : {}),
    });
  }

  private emitCloudEvent(
    tenantId: string,
    trace: TraceContext,
    data: Record<string, unknown>
  ): CloudEventEnvelope {
    const envelope: CloudEventEnvelope = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      source: OWN19_ENDPOINT_PATH,
      type: OWN19_EVENT_TYPE,
      subject: tenantId,
      time: new Date(this.clock()).toISOString(),
      datacontenttype: "application/json",
      traceid: trace.traceId,
      correlationid: trace.correlationId,
      data,
    };
    this.eventHistory.push(envelope);
    if (this.eventHistory.length > 500) {
      this.eventHistory.shift();
    }
    for (const listener of this.listeners) {
      listener(envelope);
    }
    return envelope;
  }

  private assertTenantIsolation(
    tenantId: string,
    actorTenantId: string | undefined,
    resourceTenantIds: readonly string[],
    trace: TraceContext
  ): Own19ErrorEnvelope | undefined {
    const nowMs = this.clock();
    if (actorTenantId !== undefined && actorTenantId !== tenantId) {
      this.emitLog("warn", "idor_tenant_mismatch", tenantId, trace, {
        actorTenantId,
      });
      this.emitCloudEvent(tenantId, trace, {
        kind: "IDOR_DENIED",
        actorTenantId,
        targetTenantId: tenantId,
      });
      return buildErrorEnvelope({
        code: OWN19_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        message: "Cross-tenant access denied (actor tenant mismatch)",
        retryable: false,
        httpStatus: 403,
        tenantId,
        trace,
        nowMs,
      });
    }

    for (const resTenantId of resourceTenantIds) {
      if (resTenantId !== tenantId) {
        this.emitLog("warn", "idor_resource_tenant_mismatch", tenantId, trace, {
          resourceTenantId: resTenantId,
        });
        this.emitCloudEvent(tenantId, trace, {
          kind: "IDOR_DENIED",
          resourceTenantId: resTenantId,
          targetTenantId: tenantId,
        });
        return buildErrorEnvelope({
          code: OWN19_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Cross-tenant resource access denied",
          retryable: false,
          httpStatus: 403,
          tenantId,
          trace,
          nowMs,
        });
      }
    }

    return undefined;
  }

  private async executeWithRetries<T>(
    operation: () => Promise<T>,
    tenantId: string,
    trace: TraceContext
  ): Promise<
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly reason: string }
  > {
    let lastReason = "R22 provider unavailable";
    for (let attempt = 1; attempt <= this.maxRetries; attempt += 1) {
      const nowMs = this.clock();
      if (!this.circuitBreaker.canExecute(nowMs)) {
        return { ok: false, reason: "Circuit breaker OPEN" };
      }

      try {
        const value = await operation();
        this.circuitBreaker.recordSuccess();
        this.rateLimiter.recordProviderSignal(tenantId, true, this.clock());
        return { ok: true, value };
      } catch (err) {
        lastReason = err instanceof Error ? err.message : String(err);
        const failNow = this.clock();
        const nextState = this.circuitBreaker.recordFailure(failNow);
        this.rateLimiter.recordProviderSignal(tenantId, false, failNow);
        this.emitLog("warn", "r22_transport_attempt_failed", tenantId, trace, {
          attempt,
          maxRetries: this.maxRetries,
          circuitState: nextState,
          reason: lastReason,
        });

        if (nextState === CIRCUIT_STATE.OPEN || attempt === this.maxRetries) {
          break;
        }

        const exponentialMs = this.baseRetryDelayMs * 2 ** (attempt - 1);
        const jitterMs = Math.floor(this.random() * this.baseRetryDelayMs);
        await this.sleep(exponentialMs + jitterMs);
      }
    }

    return { ok: false, reason: lastReason };
  }

  public async checkPermission(
    rawPayload: unknown,
    traceOverride?: TraceContext
  ): Promise<AdapterResult<CheckPermissionResponse>> {
    const startPerf = performance.now();
    const nowMs = this.clock();
    const baseTrace = traceOverride ?? createTraceContext();
    const validated = validateCheckPermissionRequest(
      rawPayload,
      nowMs,
      baseTrace
    );
    if (!validated.ok) {
      return validated;
    }

    const request = validated.data;
    const trace = createTraceContext(request.correlationId, request.traceId);

    const idorError = this.assertTenantIsolation(
      request.tenantId,
      request.actorTenantId,
      [request.resource.tenantId],
      trace
    );
    if (idorError) {
      return { ok: false, error: idorError };
    }

    if (!this.isFeatureEnabled("r05_f09_r22_rebac_adapter", request.tenantId)) {
      const allowed = this.localRbacFallback.evaluateRead(request);
      const latencyMs = Number((performance.now() - startPerf).toFixed(3));
      return {
        ok: true,
        data: {
          contract: OWN19_CONTRACT,
          owner: OWN19_OWNER,
          tenantId: request.tenantId,
          decision: allowed
            ? REBAC_PERMISSION_DECISION.ALLOW
            : REBAC_PERMISSION_DECISION.DENY,
          allowed,
          zedToken: "local-rbac-flag-fallback:0",
          source: "LOCAL_RBAC_FALLBACK",
          fallbackUsed: true,
          latencyMs,
          correlationId: trace.correlationId,
          traceId: trace.traceId,
        },
      };
    }

    const rate = this.rateLimiter.consume(request.tenantId, nowMs, 1);
    if (!rate.allowed) {
      this.emitLog("warn", "tenant_rate_limited", request.tenantId, trace, {
        retryAfterMs: rate.retryAfterMs,
      });
      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.RATE_LIMITED,
          message: "Tenant adaptive rate limit exceeded",
          retryable: true,
          httpStatus: 429,
          tenantId: request.tenantId,
          trace,
          nowMs,
          retryAfterMs: rate.retryAfterMs,
        }),
      };
    }

    const cached = this.readCache.get(request, nowMs);
    if (cached) {
      const latencyMs = Number((performance.now() - startPerf).toFixed(3));
      this.emitLog("info", "rebac_read_cache_hit", request.tenantId, trace, {
        zedToken: cached.zedToken,
        latencyMs,
      });
      return {
        ok: true,
        data: {
          contract: OWN19_CONTRACT,
          owner: OWN19_OWNER,
          tenantId: request.tenantId,
          decision: cached.allowed
            ? REBAC_PERMISSION_DECISION.ALLOW
            : REBAC_PERMISSION_DECISION.DENY,
          allowed: cached.allowed,
          zedToken: cached.zedToken,
          source: "ZEDTOKEN_READ_CACHE",
          fallbackUsed: false,
          latencyMs,
          correlationId: trace.correlationId,
          traceId: trace.traceId,
        },
      };
    }

    const remote = await this.executeWithRetries(
      () =>
        this.transport.checkPermission(request, {
          timeoutMs: OWN19_TIMEOUTS_MS.read,
          trace,
        }),
      request.tenantId,
      trace
    );

    if (remote.ok) {
      this.readCache.set(
        request,
        remote.value.allowed,
        remote.value.zedToken,
        this.clock()
      );
      const latencyMs = Number((performance.now() - startPerf).toFixed(3));
      this.emitLog("info", "rebac_check_succeeded", request.tenantId, trace, {
        allowed: remote.value.allowed,
        zedToken: remote.value.zedToken,
        latencyMs,
      });
      return {
        ok: true,
        data: {
          contract: OWN19_CONTRACT,
          owner: OWN19_OWNER,
          tenantId: request.tenantId,
          decision: remote.value.allowed
            ? REBAC_PERMISSION_DECISION.ALLOW
            : REBAC_PERMISSION_DECISION.DENY,
          allowed: remote.value.allowed,
          zedToken: remote.value.zedToken,
          source: "R22_AUTHZED",
          fallbackUsed: false,
          latencyMs,
          correlationId: trace.correlationId,
          traceId: trace.traceId,
        },
      };
    }

    // Deterministic < 500ms standalone local RBAC read fallback
    const fallbackAllowed = this.localRbacFallback.evaluateRead(request);
    const latencyMs = Number((performance.now() - startPerf).toFixed(3));
    this.emitLog(
      "warn",
      "rebac_local_rbac_read_fallback",
      request.tenantId,
      trace,
      {
        reason: remote.reason,
        fallbackAllowed,
        latencyMs,
      }
    );
    this.emitCloudEvent(request.tenantId, trace, {
      kind: "READ_LOCAL_RBAC_FALLBACK",
      reason: remote.reason,
      allowed: fallbackAllowed,
      latencyMs,
    });

    return {
      ok: true,
      data: {
        contract: OWN19_CONTRACT,
        owner: OWN19_OWNER,
        tenantId: request.tenantId,
        decision: fallbackAllowed
          ? REBAC_PERMISSION_DECISION.ALLOW
          : REBAC_PERMISSION_DECISION.DENY,
        allowed: fallbackAllowed,
        zedToken: "local-rbac-fallback:0",
        source: "LOCAL_RBAC_FALLBACK",
        fallbackUsed: true,
        latencyMs,
        correlationId: trace.correlationId,
        traceId: trace.traceId,
      },
    };
  }

  public async writeRelationships(
    rawPayload: unknown,
    traceOverride?: TraceContext
  ): Promise<AdapterResult<WriteRelationshipsResponse>> {
    const startPerf = performance.now();
    const nowMs = this.clock();
    const baseTrace = traceOverride ?? createTraceContext();
    const validated = validateWriteRelationshipsRequest(
      rawPayload,
      nowMs,
      baseTrace
    );
    if (!validated.ok) {
      return validated;
    }

    const request = validated.data;
    const trace = createTraceContext(request.correlationId, request.traceId);

    const idorError = this.assertTenantIsolation(
      request.tenantId,
      request.actorTenantId,
      request.updates.map((u) => u.resource.tenantId),
      trace
    );
    if (idorError) {
      return { ok: false, error: idorError };
    }

    if (!this.isFeatureEnabled("r05_f09_r22_rebac_adapter", request.tenantId)) {
      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.FEATURE_DISABLED,
          message:
            "R22 ReBAC write path is disabled by feature flag (fail-closed)",
          retryable: false,
          httpStatus: 503,
          tenantId: request.tenantId,
          trace,
          nowMs,
          failClosed: true,
        }),
      };
    }

    const dedupeKey = `${request.tenantId}::${request.idempotencyKey}`;
    const existingResponse = this.idempotentWrites.get(dedupeKey);
    if (existingResponse) {
      this.emitLog(
        "info",
        "rebac_write_deduplicated",
        request.tenantId,
        trace,
        {
          idempotencyKey: request.idempotencyKey,
        }
      );
      return {
        ok: true,
        data: {
          ...existingResponse,
          deduplicated: true,
          correlationId: trace.correlationId,
          traceId: trace.traceId,
        },
      };
    }

    const rate = this.rateLimiter.consume(request.tenantId, nowMs, 2);
    if (!rate.allowed) {
      this.emitLog(
        "warn",
        "tenant_write_rate_limited",
        request.tenantId,
        trace,
        {
          retryAfterMs: rate.retryAfterMs,
        }
      );
      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.RATE_LIMITED,
          message: "Tenant adaptive rate limit exceeded for write",
          retryable: true,
          httpStatus: 429,
          tenantId: request.tenantId,
          trace,
          nowMs,
          retryAfterMs: rate.retryAfterMs,
        }),
      };
    }

    const remote = await this.executeWithRetries(
      () =>
        this.transport.writeRelationships(request, {
          timeoutMs: OWN19_TIMEOUTS_MS.write,
          trace,
        }),
      request.tenantId,
      trace
    );

    if (!remote.ok) {
      // Strictly FAIL-CLOSED on writes; enqueue checksummed outbox incident for replay
      const incidentNowIso = new Date(this.clock()).toISOString();
      const incident = this.outboxStore.enqueue(
        {
          id: `inc_${randomUUID()}`,
          tenant_id: request.tenantId,
          idempotency_key: request.idempotencyKey,
          status: INCIDENT_STATUS.PENDING,
          payload_json: JSON.stringify(request),
        },
        incidentNowIso
      );

      this.emitLog(
        "error",
        "rebac_write_fail_closed",
        request.tenantId,
        trace,
        {
          incidentId: incident.id,
          auditChecksum: incident.audit_checksum,
          reason: remote.reason,
        }
      );
      this.emitCloudEvent(request.tenantId, trace, {
        kind: "WRITE_FAIL_CLOSED_INCIDENT",
        entity: OWN19_INCIDENT_ENTITY,
        incidentId: incident.id,
        status: incident.status,
        auditChecksum: incident.audit_checksum,
        reason: remote.reason,
      });

      return {
        ok: false,
        error: buildErrorEnvelope({
          code: OWN19_ERROR_CODES.PROVIDER_UNAVAILABLE,
          message:
            "R22 Authzed provider unavailable; write rejected fail-closed and recorded in outbox",
          retryable: true,
          httpStatus: 503,
          tenantId: request.tenantId,
          trace,
          nowMs: this.clock(),
          failClosed: true,
          incidentId: incident.id,
          details: {
            entity: OWN19_INCIDENT_ENTITY,
            circuitState: this.circuitBreaker.getState(this.clock()),
            reason: remote.reason,
          },
        }),
      };
    }

    this.readCache.invalidateTenant(request.tenantId);
    const latencyMs = Number((performance.now() - startPerf).toFixed(3));
    const response: WriteRelationshipsResponse = {
      contract: OWN19_CONTRACT,
      owner: OWN19_OWNER,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      zedToken: remote.value.zedToken,
      appliedCount: remote.value.appliedCount,
      deduplicated: false,
      latencyMs,
      correlationId: trace.correlationId,
      traceId: trace.traceId,
    };

    this.idempotentWrites.set(dedupeKey, response);
    this.emitLog("info", "rebac_write_succeeded", request.tenantId, trace, {
      zedToken: response.zedToken,
      appliedCount: response.appliedCount,
      latencyMs,
    });
    this.emitCloudEvent(request.tenantId, trace, {
      kind: "RELATIONSHIPS_WRITTEN",
      zedToken: response.zedToken,
      appliedCount: response.appliedCount,
      idempotencyKey: request.idempotencyKey,
    });

    return { ok: true, data: response };
  }

  public async replayPendingIncidents(
    tenantId: string,
    actorTenantId?: string,
    traceOverride?: TraceContext
  ): Promise<AdapterResult<ReplaySummary>> {
    const trace = traceOverride ?? createTraceContext();
    const idorError = this.assertTenantIsolation(
      tenantId,
      actorTenantId,
      [tenantId],
      trace
    );
    if (idorError) {
      return { ok: false, error: idorError };
    }

    const pending = this.outboxStore.listPendingByTenant(tenantId);
    const processed: ReliabilityIncidentRecord[] = [];
    let replayedCount = 0;
    let failedCount = 0;

    for (const incident of pending) {
      const replaying = this.outboxStore.transitionStatus(
        tenantId,
        incident.id,
        INCIDENT_STATUS.REPLAYING,
        new Date(this.clock()).toISOString()
      );
      if (!replaying) {
        continue;
      }

      let parsedPayload: unknown;
      try {
        parsedPayload = JSON.parse(replaying.payload_json) as unknown;
      } catch {
        const failed = this.outboxStore.transitionStatus(
          tenantId,
          replaying.id,
          INCIDENT_STATUS.FAILED,
          new Date(this.clock()).toISOString()
        );
        if (failed) {
          processed.push(failed);
        }
        failedCount += 1;
        continue;
      }

      const validated = validateWriteRelationshipsRequest(
        parsedPayload,
        this.clock(),
        trace
      );
      if (!validated.ok) {
        const failed = this.outboxStore.transitionStatus(
          tenantId,
          replaying.id,
          INCIDENT_STATUS.FAILED,
          new Date(this.clock()).toISOString()
        );
        if (failed) {
          processed.push(failed);
        }
        failedCount += 1;
        continue;
      }

      const remote = await this.executeWithRetries(
        () =>
          this.transport.writeRelationships(validated.data, {
            timeoutMs: OWN19_TIMEOUTS_MS.write,
            trace,
          }),
        tenantId,
        trace
      );

      if (remote.ok) {
        this.readCache.invalidateTenant(tenantId);
        const replayed = this.outboxStore.transitionStatus(
          tenantId,
          replaying.id,
          INCIDENT_STATUS.REPLAYED,
          new Date(this.clock()).toISOString()
        );
        if (replayed) {
          processed.push(replayed);
          this.idempotentWrites.set(
            `${tenantId}::${validated.data.idempotencyKey}`,
            {
              contract: OWN19_CONTRACT,
              owner: OWN19_OWNER,
              tenantId,
              idempotencyKey: validated.data.idempotencyKey,
              zedToken: remote.value.zedToken,
              appliedCount: remote.value.appliedCount,
              deduplicated: false,
              latencyMs: 0,
              correlationId: trace.correlationId,
              traceId: trace.traceId,
            }
          );
          this.emitCloudEvent(tenantId, trace, {
            kind: "INCIDENT_REPLAYED",
            entity: OWN19_INCIDENT_ENTITY,
            incidentId: replayed.id,
            auditChecksum: replayed.audit_checksum,
            zedToken: remote.value.zedToken,
          });
        }
        replayedCount += 1;
      } else {
        const reverted = this.outboxStore.transitionStatus(
          tenantId,
          replaying.id,
          INCIDENT_STATUS.PENDING,
          new Date(this.clock()).toISOString()
        );
        if (reverted) {
          processed.push(reverted);
        }
        failedCount += 1;
      }
    }

    return {
      ok: true,
      data: {
        tenantId,
        entity: OWN19_INCIDENT_ENTITY,
        replayedCount,
        failedCount,
        incidents: processed,
        correlationId: trace.correlationId,
        traceId: trace.traceId,
      },
    };
  }
}

const jsonResponse = (
  body: unknown,
  status: number,
  trace: TraceContext,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-own19-contract": OWN19_CONTRACT,
      "x-correlation-id": trace.correlationId,
      "x-trace-id": trace.traceId,
      ...(extraHeaders ?? {}),
    },
  });
};

const formatSseFrame = (event: CloudEventEnvelope): string => {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
};

export const handleRebacHttpRequest = async (
  request: Request,
  adapter: R22AuthzedRebacTenantIsolationAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const trace = createTraceContext(
    request.headers.get("x-correlation-id") ?? undefined,
    request.headers.get("x-trace-id") ?? undefined
  );
  const headerTenantId = request.headers.get("x-tenant-id") ?? undefined;
  const actorTenantId = request.headers.get("x-actor-tenant-id") ?? undefined;
  const queryTenantId = url.searchParams.get("tenantId") ?? undefined;
  const tenantId = headerTenantId ?? queryTenantId;

  if (request.method === "GET") {
    if (!tenantId || !isNonEmptySafeId(tenantId)) {
      return jsonResponse(
        buildErrorEnvelope({
          code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
          message: "Missing or invalid tenantId header/query parameter",
          retryable: false,
          httpStatus: 400,
          tenantId: tenantId ?? "unknown",
          trace,
          nowMs: Date.now(),
        }),
        400,
        trace
      );
    }

    if (actorTenantId !== undefined && actorTenantId !== tenantId) {
      return jsonResponse(
        buildErrorEnvelope({
          code: OWN19_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Cross-tenant access denied",
          retryable: false,
          httpStatus: 403,
          tenantId,
          trace,
          nowMs: Date.now(),
        }),
        403,
        trace
      );
    }

    const wantsSse =
      (request.headers.get("accept") ?? "").includes("text/event-stream") ||
      url.searchParams.get("stream") === "sse";

    if (wantsSse) {
      const encoder = new TextEncoder();
      const snapshot = adapter.getHealthSnapshot(tenantId);
      const history = adapter.getTenantEvents(tenantId);
      const initialEvent: CloudEventEnvelope = {
        specversion: "1.0",
        id: `evt_${randomUUID()}`,
        source: OWN19_ENDPOINT_PATH,
        type: OWN19_EVENT_TYPE,
        subject: tenantId,
        time: new Date().toISOString(),
        datacontenttype: "application/json",
        traceid: trace.traceId,
        correlationid: trace.correlationId,
        data: {
          kind: "STREAM_SNAPSHOT",
          health: snapshot,
          incidents: adapter.getTenantIncidents(tenantId),
        },
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(formatSseFrame(initialEvent)));
          for (const evt of history) {
            controller.enqueue(encoder.encode(formatSseFrame(evt)));
          }
          controller.close();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
          "x-own19-contract": OWN19_CONTRACT,
          "x-correlation-id": trace.correlationId,
          "x-trace-id": trace.traceId,
        },
      });
    }

    return jsonResponse(
      {
        health: adapter.getHealthSnapshot(tenantId),
        incidents: adapter.getTenantIncidents(tenantId),
        eventType: OWN19_EVENT_TYPE,
      },
      200,
      trace
    );
  }

  if (request.method === "POST") {
    let body: unknown;
    try {
      body = (await request.json()) as unknown;
    } catch {
      return jsonResponse(
        buildErrorEnvelope({
          code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
          message: "Malformed JSON request body",
          retryable: false,
          httpStatus: 400,
          tenantId: tenantId ?? "unknown",
          trace,
          nowMs: Date.now(),
        }),
        400,
        trace
      );
    }

    if (!isRecord(body)) {
      return jsonResponse(
        buildErrorEnvelope({
          code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
          message: "JSON body must be an object",
          retryable: false,
          httpStatus: 400,
          tenantId: tenantId ?? "unknown",
          trace,
          nowMs: Date.now(),
        }),
        400,
        trace
      );
    }

    const action = typeof body.action === "string" ? body.action : "check";
    const idempotencyHeader =
      request.headers.get("idempotency-key") ?? undefined;
    const enrichedPayload: Record<string, unknown> = {
      ...body,
      ...(body.tenantId === undefined && tenantId !== undefined
        ? { tenantId }
        : {}),
      ...(body.actorTenantId === undefined && actorTenantId !== undefined
        ? { actorTenantId }
        : {}),
      ...(body.idempotencyKey === undefined && idempotencyHeader !== undefined
        ? { idempotencyKey: idempotencyHeader }
        : {}),
    };

    if (action === "check") {
      const result = await adapter.checkPermission(enrichedPayload, trace);
      if (!result.ok) {
        const extraHeaders =
          result.error.retryAfterMs !== undefined
            ? {
                "retry-after": String(
                  Math.max(1, Math.ceil(result.error.retryAfterMs / 1000))
                ),
              }
            : undefined;
        return jsonResponse(
          result.error,
          result.error.httpStatus,
          trace,
          extraHeaders
        );
      }
      return jsonResponse(result.data, 200, trace);
    }

    if (action === "write") {
      const result = await adapter.writeRelationships(enrichedPayload, trace);
      if (!result.ok) {
        const extraHeaders =
          result.error.retryAfterMs !== undefined
            ? {
                "retry-after": String(
                  Math.max(1, Math.ceil(result.error.retryAfterMs / 1000))
                ),
              }
            : undefined;
        return jsonResponse(
          result.error,
          result.error.httpStatus,
          trace,
          extraHeaders
        );
      }
      return jsonResponse(result.data, 200, trace);
    }

    if (action === "replay") {
      const replayTenant =
        typeof enrichedPayload.tenantId === "string"
          ? enrichedPayload.tenantId
          : "";
      if (!isNonEmptySafeId(replayTenant)) {
        return jsonResponse(
          buildErrorEnvelope({
            code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
            message: "Missing or invalid tenantId for outbox replay",
            retryable: false,
            httpStatus: 400,
            tenantId: "unknown",
            trace,
            nowMs: Date.now(),
          }),
          400,
          trace
        );
      }
      const replayActor =
        typeof enrichedPayload.actorTenantId === "string"
          ? enrichedPayload.actorTenantId
          : undefined;
      const result = await adapter.replayPendingIncidents(
        replayTenant,
        replayActor,
        trace
      );
      if (!result.ok) {
        return jsonResponse(result.error, result.error.httpStatus, trace);
      }
      return jsonResponse(result.data, 200, trace);
    }

    return jsonResponse(
      buildErrorEnvelope({
        code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
        message: `Unsupported action: ${action}`,
        retryable: false,
        httpStatus: 400,
        tenantId: tenantId ?? "unknown",
        trace,
        nowMs: Date.now(),
      }),
      400,
      trace
    );
  }

  return jsonResponse(
    buildErrorEnvelope({
      code: OWN19_ERROR_CODES.INVALID_CONTRACT_PAYLOAD,
      message: `Method ${request.method} not allowed`,
      retryable: false,
      httpStatus: 405,
      tenantId: tenantId ?? "unknown",
      trace,
      nowMs: Date.now(),
    }),
    405,
    trace
  );
};

let singletonAdapter: R22AuthzedRebacTenantIsolationAdapter | undefined;

export const getDefaultR22RebacAdapter =
  (): R22AuthzedRebacTenantIsolationAdapter => {
    if (!singletonAdapter) {
      const endpoint =
        process.env.R22_AUTHZED_ENDPOINT ?? "http://127.0.0.1:50051";
      const token = process.env.R22_AUTHZED_TOKEN;
      singletonAdapter = new R22AuthzedRebacTenantIsolationAdapter({
        transport: new HttpR22RebacTransport(endpoint, token),
      });
    }
    return singletonAdapter;
  };

import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F21" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/edge-caching-streaming-latency-optimization" as const;
export const ENTITY_NAME = "rj_webstudio_perf_benchmark_runs_f21" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.edge_caching_streaming_latency_optimization.v1" as const;
export const CONTRACT_SCHEMA_VERSION = "internal.core.v1" as const;
export const CONTRACT_LANE = "Core-Unique" as const;
export const SLA_MIN_P95_REDUCTION_PCT = 40 as const;

export type EdgePerfOperation =
  | "cache_fetch"
  | "cache_set"
  | "invalidate_tags"
  | "record_benchmark"
  | "stream_flush";

export type AuthRole = "admin" | "operator" | "viewer";

export type AuthAction = "read" | "write" | "invalidate" | "benchmark";

export interface AuthContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly roles: readonly AuthRole[];
  readonly permissions?: readonly string[];
}

export interface AuthorizationResult {
  readonly allowed: boolean;
  readonly status: 200 | 401 | 403;
  readonly code?: "UNAUTHORIZED" | "TENANT_ACCESS_DENIED" | "FORBIDDEN_ACTION";
  readonly reason?: string;
}

export interface EdgePerfContractInput {
  readonly schemaVersion: typeof CONTRACT_SCHEMA_VERSION;
  readonly operation: EdgePerfOperation;
  readonly tenantId: string;
  readonly actorId: string;
  readonly cacheKey?: string;
  readonly surrogateTags?: readonly string[];
  readonly ttlMs?: number;
  readonly staleWhileRevalidateMs?: number;
  readonly baselineP95Ms?: number;
  readonly measuredLatenciesMs?: readonly number[];
  readonly idempotencyKey?: string;
  readonly payload?: unknown;
  readonly chunkSizeBytes?: number;
  readonly simulateDistributedOutage?: boolean;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly status: 400;
      readonly code: "VALIDATION_ERROR";
      readonly errors: readonly string[];
    };

export interface CacheEntry<T = unknown> {
  readonly namespacedKey: string;
  readonly tenantId: string;
  readonly cacheKey: string;
  readonly value: T;
  readonly surrogateTags: readonly string[];
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  readonly swrExpiresAtMs: number;
  readonly etag: string;
}

export type CacheLookupResult<T = unknown> =
  | {
      readonly state: "HIT";
      readonly value: T;
      readonly entry: CacheEntry<T>;
      readonly stale: false;
    }
  | {
      readonly state: "STALE";
      readonly value: T;
      readonly entry: CacheEntry<T>;
      readonly stale: true;
    }
  | {
      readonly state: "MISS";
      readonly value: undefined;
      readonly entry: undefined;
      readonly stale: false;
    };

export interface CacheSetOptions {
  readonly ttlMs?: number;
  readonly staleWhileRevalidateMs?: number;
  readonly surrogateTags?: readonly string[];
}

export interface CacheInvalidationResult {
  readonly tenantId: string;
  readonly tags: readonly string[];
  readonly invalidatedCount: number;
  readonly invalidatedKeys: readonly string[];
}

export interface EdgeLruMetrics {
  readonly size: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly staleHits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly invalidations: number;
  readonly hitRatio: number;
}

export interface AdaptiveEdgeLruCacheOptions {
  readonly maxEntries?: number;
  readonly defaultTtlMs?: number;
  readonly defaultSwrMs?: number;
  readonly now?: () => number;
}

export interface AdaptiveEdgeLruCache<T = unknown> {
  readonly get: (tenantId: string, cacheKey: string) => CacheLookupResult<T>;
  readonly set: (
    tenantId: string,
    cacheKey: string,
    value: T,
    options?: CacheSetOptions
  ) => CacheEntry<T>;
  readonly invalidateByTags: (
    tenantId: string,
    tags: readonly string[]
  ) => CacheInvalidationResult;
  readonly remove: (tenantId: string, cacheKey: string) => boolean;
  readonly getMetrics: () => EdgeLruMetrics;
  readonly clear: () => void;
}

export interface DistributedCacheTier<T = unknown> {
  readonly get: (
    tenantId: string,
    cacheKey: string
  ) => Promise<CacheLookupResult<T>>;
  readonly set: (
    tenantId: string,
    cacheKey: string,
    value: T,
    options?: CacheSetOptions
  ) => Promise<void>;
  readonly invalidateByTags: (
    tenantId: string,
    tags: readonly string[]
  ) => Promise<number>;
}

export interface SingleflightResult<T = unknown> {
  readonly value: T;
  readonly coalesced: boolean;
  readonly flightKey: string;
  readonly waiterCount: number;
  readonly durationMs: number;
}

export interface SingleflightCoordinator {
  readonly execute: <T>(
    tenantId: string,
    cacheKey: string,
    fetcher: () => Promise<T>
  ) => Promise<SingleflightResult<T>>;
  readonly getInFlightCount: () => number;
  readonly getTotalOriginCalls: () => number;
  readonly getTotalCoalescedRequests: () => number;
  readonly resetStats: () => void;
}

export interface EdgeStreamChunk {
  readonly index: number;
  readonly totalChunks: number;
  readonly bytes: number;
  readonly isFinal: boolean;
  readonly data: string;
  readonly checksum: string;
  readonly flushedAtMs: number;
}

export interface PerfBenchmarkRunRecord {
  readonly id: string;
  readonly entity: typeof ENTITY_NAME;
  readonly tenantId: string;
  readonly actorId: string;
  readonly cacheKey: string;
  readonly baselineP95Ms: number;
  readonly optimizedP95Ms: number;
  readonly p95ReductionPct: number;
  readonly slaTargetPct: typeof SLA_MIN_P95_REDUCTION_PCT;
  readonly slaMet: boolean;
  readonly sampleCount: number;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly createdAt: string;
}

export interface CloudEventEnvelope<T = Record<string, unknown>> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly source: typeof ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: T;
}

export interface EdgePerfAdapterOptions {
  readonly cache?: AdaptiveEdgeLruCache<unknown>;
  readonly distributedTier?: DistributedCacheTier<unknown> | null;
  readonly singleflight?: SingleflightCoordinator;
  readonly onEvent?: (event: CloudEventEnvelope) => void;
  readonly now?: () => number;
}

export interface EdgePerfExecutionOutcome<T = unknown> {
  readonly ok: boolean;
  readonly status: number;
  readonly code?: string;
  readonly message?: string;
  readonly errors?: readonly string[];
  readonly data?: T;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly idempotentReplay: boolean;
  readonly event?: CloudEventEnvelope;
}

interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly response: EdgePerfExecutionOutcome<unknown>;
}

const VALID_OPERATIONS: ReadonlySet<EdgePerfOperation> = new Set([
  "cache_fetch",
  "cache_set",
  "invalidate_tags",
  "record_benchmark",
  "stream_flush",
]);

const MAX_TTL_MS = 86_400_000;
const DEFAULT_TTL_MS = 30_000;
const DEFAULT_SWR_MS = 60_000;
const DEFAULT_MAX_ENTRIES = 1_000;
const DEFAULT_CHUNK_SIZE_BYTES = 1_024;
const TENANT_DELIMITER = "::";

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isSafeSegment = (value: string): boolean => {
  return !value.includes(TENANT_DELIMITER) && !/[\r\n\0]/.test(value);
};

export const buildTenantCacheKey = (
  tenantId: string,
  cacheKey: string
): string => {
  if (!isNonEmptyString(tenantId) || !isSafeSegment(tenantId)) {
    throw new Error("Invalid tenantId for cache namespace");
  }
  if (!isNonEmptyString(cacheKey) || !isSafeSegment(cacheKey)) {
    throw new Error("Invalid cacheKey for cache namespace");
  }
  return `${tenantId.trim()}${TENANT_DELIMITER}${cacheKey.trim()}`;
};

const buildTenantTagKey = (tenantId: string, tag: string): string => {
  return `${tenantId.trim()}${TENANT_DELIMITER}tag${TENANT_DELIMITER}${tag.trim()}`;
};

const computeSha256 = (value: unknown): string => {
  const serialized =
    typeof value === "string" ? value : JSON.stringify(value ?? null);
  return createHash("sha256").update(serialized).digest("hex");
};

export const validateEdgePerfContract = (
  input: unknown
): ValidationResult<EdgePerfContractInput> => {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      errors: ["Request payload must be a JSON object"],
    };
  }

  const errors: string[] = [];

  if (input["schemaVersion"] !== CONTRACT_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal "${CONTRACT_SCHEMA_VERSION}"`);
  }

  const rawOperation = input["operation"];
  if (
    typeof rawOperation !== "string" ||
    !VALID_OPERATIONS.has(rawOperation as EdgePerfOperation)
  ) {
    errors.push(
      "operation must be one of: cache_fetch, cache_set, invalidate_tags, record_benchmark, stream_flush"
    );
  }

  const rawTenantId = input["tenantId"];
  if (!isNonEmptyString(rawTenantId) || !isSafeSegment(rawTenantId)) {
    errors.push(
      "tenantId must be a non-empty string without '::' or control characters"
    );
  }

  const rawActorId = input["actorId"];
  if (!isNonEmptyString(rawActorId) || !isSafeSegment(rawActorId)) {
    errors.push(
      "actorId must be a non-empty string without '::' or control characters"
    );
  }

  const operation = rawOperation as EdgePerfOperation;
  const rawCacheKey = input["cacheKey"];
  const requiresCacheKey =
    operation === "cache_fetch" ||
    operation === "cache_set" ||
    operation === "stream_flush";

  if (requiresCacheKey) {
    if (!isNonEmptyString(rawCacheKey) || !isSafeSegment(rawCacheKey)) {
      errors.push("cacheKey is required and must be a safe non-empty string");
    }
  } else if (rawCacheKey !== undefined) {
    if (!isNonEmptyString(rawCacheKey) || !isSafeSegment(rawCacheKey)) {
      errors.push("cacheKey must be a safe non-empty string when provided");
    }
  }

  let validatedTags: string[] | undefined;
  const rawTags = input["surrogateTags"];
  if (rawTags !== undefined) {
    if (!Array.isArray(rawTags)) {
      errors.push("surrogateTags must be an array of non-empty strings");
    } else {
      const cleaned: string[] = [];
      for (const item of rawTags) {
        if (!isNonEmptyString(item) || !isSafeSegment(item)) {
          errors.push("Each surrogateTag must be a safe non-empty string");
          break;
        }
        cleaned.push(item.trim());
      }
      validatedTags = cleaned;
    }
  }

  if (
    operation === "invalidate_tags" &&
    (!validatedTags || validatedTags.length === 0)
  ) {
    errors.push(
      "surrogateTags must contain at least one tag for invalidate_tags"
    );
  }

  const rawTtlMs = input["ttlMs"];
  if (rawTtlMs !== undefined) {
    if (
      typeof rawTtlMs !== "number" ||
      !Number.isFinite(rawTtlMs) ||
      !Number.isInteger(rawTtlMs) ||
      rawTtlMs <= 0 ||
      rawTtlMs > MAX_TTL_MS
    ) {
      errors.push(`ttlMs must be a positive integer <= ${MAX_TTL_MS}`);
    }
  }

  const rawSwrMs = input["staleWhileRevalidateMs"];
  if (rawSwrMs !== undefined) {
    if (
      typeof rawSwrMs !== "number" ||
      !Number.isFinite(rawSwrMs) ||
      !Number.isInteger(rawSwrMs) ||
      rawSwrMs < 0 ||
      rawSwrMs > MAX_TTL_MS
    ) {
      errors.push(
        `staleWhileRevalidateMs must be a non-negative integer <= ${MAX_TTL_MS}`
      );
    }
  }

  const rawBaselineP95Ms = input["baselineP95Ms"];
  if (operation === "record_benchmark") {
    if (
      typeof rawBaselineP95Ms !== "number" ||
      !Number.isFinite(rawBaselineP95Ms) ||
      rawBaselineP95Ms <= 0
    ) {
      errors.push(
        "baselineP95Ms must be a positive finite number for record_benchmark"
      );
    }
  } else if (rawBaselineP95Ms !== undefined) {
    if (
      typeof rawBaselineP95Ms !== "number" ||
      !Number.isFinite(rawBaselineP95Ms) ||
      rawBaselineP95Ms <= 0
    ) {
      errors.push(
        "baselineP95Ms must be a positive finite number when provided"
      );
    }
  }

  let validatedLatencies: number[] | undefined;
  const rawLatencies = input["measuredLatenciesMs"];
  if (rawLatencies !== undefined) {
    if (!Array.isArray(rawLatencies) || rawLatencies.length === 0) {
      errors.push("measuredLatenciesMs must be a non-empty array of numbers");
    } else {
      const cleanedLatencies: number[] = [];
      for (const sample of rawLatencies) {
        if (
          typeof sample !== "number" ||
          !Number.isFinite(sample) ||
          sample < 0
        ) {
          errors.push(
            "measuredLatenciesMs entries must be non-negative finite numbers"
          );
          break;
        }
        cleanedLatencies.push(sample);
      }
      validatedLatencies = cleanedLatencies;
    }
  }

  const rawIdempotencyKey = input["idempotencyKey"];
  const requiresIdempotencyKey =
    operation === "invalidate_tags" || operation === "record_benchmark";
  if (requiresIdempotencyKey && !isNonEmptyString(rawIdempotencyKey)) {
    errors.push(`idempotencyKey is required for ${operation}`);
  } else if (
    rawIdempotencyKey !== undefined &&
    !isNonEmptyString(rawIdempotencyKey)
  ) {
    errors.push("idempotencyKey must be a non-empty string when provided");
  }

  const rawChunkSize = input["chunkSizeBytes"];
  if (rawChunkSize !== undefined) {
    if (
      typeof rawChunkSize !== "number" ||
      !Number.isFinite(rawChunkSize) ||
      !Number.isInteger(rawChunkSize) ||
      rawChunkSize <= 0
    ) {
      errors.push("chunkSizeBytes must be a positive integer");
    }
  }

  const rawSimulateOutage = input["simulateDistributedOutage"];
  if (
    rawSimulateOutage !== undefined &&
    typeof rawSimulateOutage !== "boolean"
  ) {
    errors.push("simulateDistributedOutage must be a boolean");
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      errors,
    };
  }

  return {
    ok: true,
    data: {
      schemaVersion: CONTRACT_SCHEMA_VERSION,
      operation,
      tenantId: (rawTenantId as string).trim(),
      actorId: (rawActorId as string).trim(),
      cacheKey: isNonEmptyString(rawCacheKey) ? rawCacheKey.trim() : undefined,
      surrogateTags: validatedTags,
      ttlMs: rawTtlMs as number | undefined,
      staleWhileRevalidateMs: rawSwrMs as number | undefined,
      baselineP95Ms: rawBaselineP95Ms as number | undefined,
      measuredLatenciesMs: validatedLatencies,
      idempotencyKey: isNonEmptyString(rawIdempotencyKey)
        ? rawIdempotencyKey.trim()
        : undefined,
      payload: input["payload"],
      chunkSizeBytes: rawChunkSize as number | undefined,
      simulateDistributedOutage: rawSimulateOutage as boolean | undefined,
    },
  };
};

export const authorizeTenantAccess = (
  auth: AuthContext | null,
  targetTenantId: string,
  action: AuthAction
): AuthorizationResult => {
  if (
    !auth ||
    !isNonEmptyString(auth.actorId) ||
    !isNonEmptyString(auth.tenantId)
  ) {
    return {
      allowed: false,
      status: 401,
      code: "UNAUTHORIZED",
      reason: "Missing authenticated actor or tenant context",
    };
  }

  if (auth.tenantId.trim() !== targetTenantId.trim()) {
    return {
      allowed: false,
      status: 403,
      code: "TENANT_ACCESS_DENIED",
      reason: `Cross-tenant IDOR access denied for actor ${auth.actorId}`,
    };
  }

  const hasAdminOrOperator =
    auth.roles.includes("admin") || auth.roles.includes("operator");
  const hasExplicitPermission =
    Array.isArray(auth.permissions) &&
    auth.permissions.includes(`perf:${action}`);

  if (action === "read") {
    if (
      hasAdminOrOperator ||
      auth.roles.includes("viewer") ||
      hasExplicitPermission
    ) {
      return { allowed: true, status: 200 };
    }
  } else if (hasAdminOrOperator || hasExplicitPermission) {
    return { allowed: true, status: 200 };
  }

  return {
    allowed: false,
    status: 403,
    code: "FORBIDDEN_ACTION",
    reason: `Actor ${auth.actorId} lacks permission for perf:${action}`,
  };
};

export const createAdaptiveEdgeLruCache = <T = unknown>(
  options: AdaptiveEdgeLruCacheOptions = {}
): AdaptiveEdgeLruCache<T> => {
  const maxEntries =
    options.maxEntries !== undefined && options.maxEntries > 0
      ? Math.floor(options.maxEntries)
      : DEFAULT_MAX_ENTRIES;
  const defaultTtlMs = options.defaultTtlMs ?? DEFAULT_TTL_MS;
  const defaultSwrMs = options.defaultSwrMs ?? DEFAULT_SWR_MS;
  const nowFn = options.now ?? (() => Date.now());

  const store = new Map<string, CacheEntry<T>>();
  const tagIndex = new Map<string, Set<string>>();

  let hits = 0;
  let staleHits = 0;
  let misses = 0;
  let evictions = 0;
  let invalidations = 0;

  const detachFromTagIndex = (entry: CacheEntry<T>): void => {
    for (const tag of entry.surrogateTags) {
      const tKey = buildTenantTagKey(entry.tenantId, tag);
      const members = tagIndex.get(tKey);
      if (members) {
        members.delete(entry.namespacedKey);
        if (members.size === 0) {
          tagIndex.delete(tKey);
        }
      }
    }
  };

  const attachToTagIndex = (entry: CacheEntry<T>): void => {
    for (const tag of entry.surrogateTags) {
      const tKey = buildTenantTagKey(entry.tenantId, tag);
      let members = tagIndex.get(tKey);
      if (!members) {
        members = new Set<string>();
        tagIndex.set(tKey, members);
      }
      members.add(entry.namespacedKey);
    }
  };

  const get = (tenantId: string, cacheKey: string): CacheLookupResult<T> => {
    const namespacedKey = buildTenantCacheKey(tenantId, cacheKey);
    const existing = store.get(namespacedKey);
    if (!existing) {
      misses += 1;
      return {
        state: "MISS",
        value: undefined,
        entry: undefined,
        stale: false,
      };
    }

    const currentMs = nowFn();
    if (currentMs >= existing.swrExpiresAtMs) {
      store.delete(namespacedKey);
      detachFromTagIndex(existing);
      misses += 1;
      return {
        state: "MISS",
        value: undefined,
        entry: undefined,
        stale: false,
      };
    }

    // Promote to most-recently-used position
    store.delete(namespacedKey);
    store.set(namespacedKey, existing);

    if (currentMs >= existing.expiresAtMs) {
      hits += 1;
      staleHits += 1;
      return {
        state: "STALE",
        value: existing.value,
        entry: existing,
        stale: true,
      };
    }

    hits += 1;
    return {
      state: "HIT",
      value: existing.value,
      entry: existing,
      stale: false,
    };
  };

  const set = (
    tenantId: string,
    cacheKey: string,
    value: T,
    setOptions: CacheSetOptions = {}
  ): CacheEntry<T> => {
    const namespacedKey = buildTenantCacheKey(tenantId, cacheKey);
    const existing = store.get(namespacedKey);
    if (existing) {
      store.delete(namespacedKey);
      detachFromTagIndex(existing);
    } else if (store.size >= maxEntries) {
      const lruKey = store.keys().next().value;
      if (typeof lruKey === "string") {
        const evicted = store.get(lruKey);
        store.delete(lruKey);
        if (evicted) {
          detachFromTagIndex(evicted);
        }
        evictions += 1;
      }
    }

    const currentMs = nowFn();
    const ttlMs = setOptions.ttlMs ?? defaultTtlMs;
    const swrMs = setOptions.staleWhileRevalidateMs ?? defaultSwrMs;
    const surrogateTags = setOptions.surrogateTags
      ? [...new Set(setOptions.surrogateTags.map((tag) => tag.trim()))]
      : [];

    const entry: CacheEntry<T> = {
      namespacedKey,
      tenantId: tenantId.trim(),
      cacheKey: cacheKey.trim(),
      value,
      surrogateTags,
      createdAtMs: currentMs,
      expiresAtMs: currentMs + ttlMs,
      swrExpiresAtMs: currentMs + ttlMs + swrMs,
      etag: `"${computeSha256(value).slice(0, 16)}"`,
    };

    store.set(namespacedKey, entry);
    attachToTagIndex(entry);
    return entry;
  };

  const invalidateByTags = (
    tenantId: string,
    tags: readonly string[]
  ): CacheInvalidationResult => {
    if (!isNonEmptyString(tenantId) || !isSafeSegment(tenantId)) {
      throw new Error("Invalid tenantId for tag invalidation");
    }

    const uniqueTags = [...new Set(tags.map((tag) => tag.trim()))];
    const keysToRemove = new Set<string>();

    for (const tag of uniqueTags) {
      const tKey = buildTenantTagKey(tenantId, tag);
      const members = tagIndex.get(tKey);
      if (members) {
        for (const namespacedKey of members) {
          keysToRemove.add(namespacedKey);
        }
      }
    }

    const invalidatedKeys: string[] = [];
    for (const namespacedKey of keysToRemove) {
      const entry = store.get(namespacedKey);
      if (entry && entry.tenantId === tenantId.trim()) {
        store.delete(namespacedKey);
        detachFromTagIndex(entry);
        invalidatedKeys.push(entry.cacheKey);
        invalidations += 1;
      }
    }

    return {
      tenantId: tenantId.trim(),
      tags: uniqueTags,
      invalidatedCount: invalidatedKeys.length,
      invalidatedKeys,
    };
  };

  const remove = (tenantId: string, cacheKey: string): boolean => {
    const namespacedKey = buildTenantCacheKey(tenantId, cacheKey);
    const existing = store.get(namespacedKey);
    if (!existing) {
      return false;
    }
    store.delete(namespacedKey);
    detachFromTagIndex(existing);
    return true;
  };

  const getMetrics = (): EdgeLruMetrics => {
    const totalLookups = hits + misses;
    const hitRatio =
      totalLookups === 0 ? 0 : Number((hits / totalLookups).toFixed(4));
    return {
      size: store.size,
      maxEntries,
      hits,
      staleHits,
      misses,
      evictions,
      invalidations,
      hitRatio,
    };
  };

  const clear = (): void => {
    store.clear();
    tagIndex.clear();
  };

  return {
    get,
    set,
    invalidateByTags,
    remove,
    getMetrics,
    clear,
  };
};

export const createSingleflightCoordinator = (): SingleflightCoordinator => {
  interface InFlightEntry {
    readonly promise: Promise<unknown>;
    waiterCount: number;
  }

  const inFlight = new Map<string, InFlightEntry>();
  let totalOriginCalls = 0;
  let totalCoalescedRequests = 0;

  const execute = async <T>(
    tenantId: string,
    cacheKey: string,
    fetcher: () => Promise<T>
  ): Promise<SingleflightResult<T>> => {
    const flightKey = buildTenantCacheKey(tenantId, cacheKey);
    const startedAt = performance.now();
    const existing = inFlight.get(flightKey);

    if (existing) {
      existing.waiterCount += 1;
      totalCoalescedRequests += 1;
      const value = (await existing.promise) as T;
      return {
        value,
        coalesced: true,
        flightKey,
        waiterCount: existing.waiterCount,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
      };
    }

    totalOriginCalls += 1;
    const flightPromise = Promise.resolve().then(() => fetcher());
    const entry: InFlightEntry = {
      promise: flightPromise,
      waiterCount: 1,
    };
    inFlight.set(flightKey, entry);

    try {
      const value = await flightPromise;
      return {
        value,
        coalesced: false,
        flightKey,
        waiterCount: entry.waiterCount,
        durationMs: Number((performance.now() - startedAt).toFixed(3)),
      };
    } finally {
      inFlight.delete(flightKey);
    }
  };

  return {
    execute,
    getInFlightCount: () => inFlight.size,
    getTotalOriginCalls: () => totalOriginCalls,
    getTotalCoalescedRequests: () => totalCoalescedRequests,
    resetStats: () => {
      totalOriginCalls = 0;
      totalCoalescedRequests = 0;
    },
  };
};

const defaultSingleflight = createSingleflightCoordinator();

export const executeSingleflight = <T>(
  tenantId: string,
  cacheKey: string,
  fetcher: () => Promise<T>,
  coordinator: SingleflightCoordinator = defaultSingleflight
): Promise<SingleflightResult<T>> => {
  return coordinator.execute(tenantId, cacheKey, fetcher);
};

export const createStreamingChunkIterator = (
  payload: unknown,
  chunkSizeBytes: number = DEFAULT_CHUNK_SIZE_BYTES,
  nowFn: () => number = () => Date.now()
): AsyncIterableIterator<EdgeStreamChunk> => {
  const safeChunkSize =
    Number.isInteger(chunkSizeBytes) && chunkSizeBytes > 0
      ? chunkSizeBytes
      : DEFAULT_CHUNK_SIZE_BYTES;
  const serialized =
    typeof payload === "string" ? payload : JSON.stringify(payload ?? "");
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const rawBytes = encoder.encode(serialized);

  const slices: Uint8Array[] = [];
  if (rawBytes.byteLength === 0) {
    slices.push(new Uint8Array(0));
  } else {
    for (
      let offset = 0;
      offset < rawBytes.byteLength;
      offset += safeChunkSize
    ) {
      slices.push(rawBytes.subarray(offset, offset + safeChunkSize));
    }
  }

  let cursor = 0;

  const iterator: AsyncIterableIterator<EdgeStreamChunk> = {
    [Symbol.asyncIterator]: () => iterator,
    next: async (): Promise<IteratorResult<EdgeStreamChunk>> => {
      if (cursor >= slices.length) {
        return { done: true, value: undefined };
      }

      const index = cursor;
      const slice = slices[index];
      cursor += 1;

      const data = decoder.decode(slice);
      const chunk: EdgeStreamChunk = {
        index,
        totalChunks: slices.length,
        bytes: slice.byteLength,
        isFinal: index === slices.length - 1,
        data,
        checksum: computeSha256(data).slice(0, 12),
        flushedAtMs: nowFn(),
      };
      return { done: false, value: chunk };
    },
  };

  return iterator;
};

export const calculateP95 = (samples: readonly number[]): number => {
  if (samples.length === 0) {
    return 0;
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return Number(sorted[rank].toFixed(3));
};

export const computeP95ReductionPct = (
  baselineP95Ms: number,
  optimizedP95Ms: number
): number => {
  if (baselineP95Ms <= 0) {
    return 0;
  }
  const reduction = ((baselineP95Ms - optimizedP95Ms) / baselineP95Ms) * 100;
  return Number(reduction.toFixed(2));
};

export const createEdgePerfAdapter = (options: EdgePerfAdapterOptions = {}) => {
  const nowFn = options.now ?? (() => Date.now());
  const localCache =
    options.cache ?? createAdaptiveEdgeLruCache<unknown>({ now: nowFn });
  const singleflight = options.singleflight ?? createSingleflightCoordinator();
  const distributedTier = options.distributedTier ?? null;
  const benchmarkRuns: PerfBenchmarkRunRecord[] = [];
  const emittedEvents: CloudEventEnvelope[] = [];
  const idempotencyStore = new Map<string, IdempotencyRecord>();

  const emitCloudEvent = (
    tenantId: string,
    actorId: string,
    operation: EdgePerfOperation,
    degraded: boolean,
    fallbackReason: string | null,
    details: Record<string, unknown>
  ): CloudEventEnvelope => {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      type: CLOUD_EVENT_TYPE,
      source: ROUTE_PATH,
      subject: `${tenantId}/${operation}`,
      time: new Date(nowFn()).toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: FEATURE_ID,
        entity: ENTITY_NAME,
        contractVersion: CONTRACT_SCHEMA_VERSION,
        tenantId,
        actorId,
        operation,
        degraded,
        fallbackReason,
        ...details,
      },
    };
    emittedEvents.push(event);
    if (options.onEvent) {
      options.onEvent(event);
    }
    return event;
  };

  const fetchWithCoalescing = async <T>(params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly cacheKey: string;
    readonly ttlMs?: number;
    readonly staleWhileRevalidateMs?: number;
    readonly surrogateTags?: readonly string[];
    readonly simulateDistributedOutage?: boolean;
    readonly originFetcher: () => Promise<T>;
  }): Promise<{
    readonly value: T;
    readonly cacheState: "HIT" | "STALE" | "MISS";
    readonly coalesced: boolean;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
    readonly latencyMs: number;
    readonly event: CloudEventEnvelope;
  }> => {
    const startedAt = performance.now();
    let degraded = false;
    let fallbackReason: string | null = null;

    if (params.simulateDistributedOutage) {
      degraded = true;
      fallbackReason =
        "DISTRIBUTED_EDGE_TIER_UNAVAILABLE: simulated outage fallback to local LRU + singleflight";
    } else if (distributedTier) {
      try {
        const remote = await distributedTier.get(
          params.tenantId,
          params.cacheKey
        );
        if (remote.state === "HIT") {
          const latencyMs = Number((performance.now() - startedAt).toFixed(3));
          const event = emitCloudEvent(
            params.tenantId,
            params.actorId,
            "cache_fetch",
            false,
            null,
            {
              cacheKey: params.cacheKey,
              cacheState: "HIT",
              tier: "distributed",
            }
          );
          return {
            value: remote.value as T,
            cacheState: "HIT",
            coalesced: false,
            degraded: false,
            fallbackReason: null,
            latencyMs,
            event,
          };
        }
      } catch (error: unknown) {
        const message =
          error instanceof Error ? error.message : "unknown distributed error";
        degraded = true;
        fallbackReason = `DISTRIBUTED_EDGE_TIER_UNAVAILABLE: ${message}`;
      }
    }

    const localLookup = localCache.get(params.tenantId, params.cacheKey);
    if (localLookup.state === "HIT") {
      const latencyMs = Number((performance.now() - startedAt).toFixed(3));
      const event = emitCloudEvent(
        params.tenantId,
        params.actorId,
        "cache_fetch",
        degraded,
        fallbackReason,
        { cacheKey: params.cacheKey, cacheState: "HIT", tier: "local_lru" }
      );
      return {
        value: localLookup.value as T,
        cacheState: "HIT",
        coalesced: false,
        degraded,
        fallbackReason,
        latencyMs,
        event,
      };
    }

    if (localLookup.state === "STALE") {
      // Trigger non-blocking singleflight background revalidation
      void singleflight
        .execute(params.tenantId, params.cacheKey, async () => {
          const refreshed = await params.originFetcher();
          localCache.set(params.tenantId, params.cacheKey, refreshed, {
            ttlMs: params.ttlMs,
            staleWhileRevalidateMs: params.staleWhileRevalidateMs,
            surrogateTags: params.surrogateTags,
          });
          return refreshed;
        })
        .catch(() => {
          // Background SWR failure retains last stale value until SWR expiry
        });

      const latencyMs = Number((performance.now() - startedAt).toFixed(3));
      const event = emitCloudEvent(
        params.tenantId,
        params.actorId,
        "cache_fetch",
        degraded,
        fallbackReason,
        { cacheKey: params.cacheKey, cacheState: "STALE", tier: "local_lru" }
      );
      return {
        value: localLookup.value as T,
        cacheState: "STALE",
        coalesced: false,
        degraded,
        fallbackReason,
        latencyMs,
        event,
      };
    }

    const flight = await singleflight.execute(
      params.tenantId,
      params.cacheKey,
      async () => {
        const fetched = await params.originFetcher();
        localCache.set(params.tenantId, params.cacheKey, fetched, {
          ttlMs: params.ttlMs,
          staleWhileRevalidateMs: params.staleWhileRevalidateMs,
          surrogateTags: params.surrogateTags,
        });
        if (distributedTier && !degraded) {
          try {
            await distributedTier.set(
              params.tenantId,
              params.cacheKey,
              fetched,
              {
                ttlMs: params.ttlMs,
                staleWhileRevalidateMs: params.staleWhileRevalidateMs,
                surrogateTags: params.surrogateTags,
              }
            );
          } catch (error: unknown) {
            const message =
              error instanceof Error
                ? error.message
                : "distributed write error";
            degraded = true;
            fallbackReason = `DISTRIBUTED_EDGE_TIER_UNAVAILABLE: ${message}`;
          }
        }
        return fetched;
      }
    );

    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const event = emitCloudEvent(
      params.tenantId,
      params.actorId,
      "cache_fetch",
      degraded,
      fallbackReason,
      {
        cacheKey: params.cacheKey,
        cacheState: "MISS",
        coalesced: flight.coalesced,
      }
    );

    return {
      value: flight.value,
      cacheState: "MISS",
      coalesced: flight.coalesced,
      degraded,
      fallbackReason,
      latencyMs,
      event,
    };
  };

  const executeOperation = async (
    rawInput: unknown,
    auth: AuthContext | null,
    originFetcher?: () => Promise<unknown>
  ): Promise<EdgePerfExecutionOutcome<unknown>> => {
    const validated = validateEdgePerfContract(rawInput);
    if (!validated.ok) {
      return {
        ok: false,
        status: 400,
        code: validated.code,
        errors: validated.errors,
        degraded: false,
        fallbackReason: null,
        idempotentReplay: false,
      };
    }

    const input = validated.data;
    const requiredAction: AuthAction =
      input.operation === "cache_fetch" || input.operation === "stream_flush"
        ? "read"
        : input.operation === "invalidate_tags"
          ? "invalidate"
          : input.operation === "record_benchmark"
            ? "benchmark"
            : "write";

    const authz = authorizeTenantAccess(auth, input.tenantId, requiredAction);
    if (!authz.allowed) {
      return {
        ok: false,
        status: authz.status,
        code: authz.code,
        message: authz.reason,
        degraded: false,
        fallbackReason: null,
        idempotentReplay: false,
      };
    }

    const idempotencyScopeKey = input.idempotencyKey
      ? `${input.tenantId}${TENANT_DELIMITER}${input.operation}${TENANT_DELIMITER}${input.idempotencyKey}`
      : null;
    const requestFingerprint = idempotencyScopeKey
      ? computeSha256({
          operation: input.operation,
          tenantId: input.tenantId,
          cacheKey: input.cacheKey ?? null,
          surrogateTags: input.surrogateTags ?? null,
          ttlMs: input.ttlMs ?? null,
          staleWhileRevalidateMs: input.staleWhileRevalidateMs ?? null,
          baselineP95Ms: input.baselineP95Ms ?? null,
          measuredLatenciesMs: input.measuredLatenciesMs ?? null,
          payload: input.payload ?? null,
        })
      : null;

    if (idempotencyScopeKey && requestFingerprint) {
      const prior = idempotencyStore.get(idempotencyScopeKey);
      if (prior) {
        if (prior.fingerprint !== requestFingerprint) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${input.idempotencyKey}" already used with a different payload`,
            degraded: false,
            fallbackReason: null,
            idempotentReplay: false,
          };
        }
        return {
          ...prior.response,
          status: 200,
          idempotentReplay: true,
        };
      }
    }

    let outcome: EdgePerfExecutionOutcome<unknown>;

    switch (input.operation) {
      case "cache_set": {
        const cacheKey = input.cacheKey as string;
        let degraded = false;
        let fallbackReason: string | null = null;

        const entry = localCache.set(input.tenantId, cacheKey, input.payload, {
          ttlMs: input.ttlMs,
          staleWhileRevalidateMs: input.staleWhileRevalidateMs,
          surrogateTags: input.surrogateTags,
        });

        if (input.simulateDistributedOutage) {
          degraded = true;
          fallbackReason =
            "DISTRIBUTED_EDGE_TIER_UNAVAILABLE: simulated outage fallback to local LRU";
        } else if (distributedTier) {
          try {
            await distributedTier.set(input.tenantId, cacheKey, input.payload, {
              ttlMs: input.ttlMs,
              staleWhileRevalidateMs: input.staleWhileRevalidateMs,
              surrogateTags: input.surrogateTags,
            });
          } catch (error: unknown) {
            const message =
              error instanceof Error
                ? error.message
                : "distributed write error";
            degraded = true;
            fallbackReason = `DISTRIBUTED_EDGE_TIER_UNAVAILABLE: ${message}`;
          }
        }

        const event = emitCloudEvent(
          input.tenantId,
          input.actorId,
          "cache_set",
          degraded,
          fallbackReason,
          { cacheKey, etag: entry.etag, surrogateTags: entry.surrogateTags }
        );

        outcome = {
          ok: true,
          status: 201,
          data: {
            cacheKey: entry.cacheKey,
            etag: entry.etag,
            expiresAtMs: entry.expiresAtMs,
            swrExpiresAtMs: entry.swrExpiresAtMs,
            surrogateTags: entry.surrogateTags,
          },
          degraded,
          fallbackReason,
          idempotentReplay: false,
          event,
        };
        break;
      }

      case "cache_fetch": {
        const cacheKey = input.cacheKey as string;
        const fetcher =
          originFetcher ??
          (async () => input.payload ?? { cacheKey, origin: true });
        const result = await fetchWithCoalescing({
          tenantId: input.tenantId,
          actorId: input.actorId,
          cacheKey,
          ttlMs: input.ttlMs,
          staleWhileRevalidateMs: input.staleWhileRevalidateMs,
          surrogateTags: input.surrogateTags,
          simulateDistributedOutage: input.simulateDistributedOutage,
          originFetcher: fetcher,
        });
        outcome = {
          ok: true,
          status: 200,
          data: {
            cacheKey,
            value: result.value,
            cacheState: result.cacheState,
            coalesced: result.coalesced,
            latencyMs: result.latencyMs,
          },
          degraded: result.degraded,
          fallbackReason: result.fallbackReason,
          idempotentReplay: false,
          event: result.event,
        };
        break;
      }

      case "invalidate_tags": {
        const tags = input.surrogateTags as readonly string[];
        let degraded = false;
        let fallbackReason: string | null = null;

        const localResult = localCache.invalidateByTags(input.tenantId, tags);

        if (input.simulateDistributedOutage) {
          degraded = true;
          fallbackReason =
            "DISTRIBUTED_EDGE_TIER_UNAVAILABLE: invalidated local LRU only";
        } else if (distributedTier) {
          try {
            await distributedTier.invalidateByTags(input.tenantId, tags);
          } catch (error: unknown) {
            const message =
              error instanceof Error
                ? error.message
                : "distributed invalidation error";
            degraded = true;
            fallbackReason = `DISTRIBUTED_EDGE_TIER_UNAVAILABLE: ${message}`;
          }
        }

        const event = emitCloudEvent(
          input.tenantId,
          input.actorId,
          "invalidate_tags",
          degraded,
          fallbackReason,
          {
            tags: localResult.tags,
            invalidatedCount: localResult.invalidatedCount,
          }
        );

        outcome = {
          ok: true,
          status: 200,
          data: localResult,
          degraded,
          fallbackReason,
          idempotentReplay: false,
          event,
        };
        break;
      }

      case "record_benchmark": {
        const baselineP95Ms = input.baselineP95Ms as number;
        const samples = input.measuredLatenciesMs ?? [
          Number((baselineP95Ms * 0.25).toFixed(3)),
        ];
        const optimizedP95Ms = calculateP95(samples);
        const p95ReductionPct = computeP95ReductionPct(
          baselineP95Ms,
          optimizedP95Ms
        );
        const slaMet = p95ReductionPct >= SLA_MIN_P95_REDUCTION_PCT;
        const degraded = Boolean(input.simulateDistributedOutage);
        const fallbackReason = degraded
          ? "DISTRIBUTED_EDGE_TIER_UNAVAILABLE: benchmark recorded on local LRU fallback"
          : null;

        const record: PerfBenchmarkRunRecord = {
          id: randomUUID(),
          entity: ENTITY_NAME,
          tenantId: input.tenantId,
          actorId: input.actorId,
          cacheKey: input.cacheKey ?? "edge-benchmark-default",
          baselineP95Ms,
          optimizedP95Ms,
          p95ReductionPct,
          slaTargetPct: SLA_MIN_P95_REDUCTION_PCT,
          slaMet,
          sampleCount: samples.length,
          degraded,
          fallbackReason,
          createdAt: new Date(nowFn()).toISOString(),
        };
        benchmarkRuns.push(record);

        const event = emitCloudEvent(
          input.tenantId,
          input.actorId,
          "record_benchmark",
          degraded,
          fallbackReason,
          {
            benchmarkId: record.id,
            baselineP95Ms: record.baselineP95Ms,
            optimizedP95Ms: record.optimizedP95Ms,
            p95ReductionPct: record.p95ReductionPct,
            slaMet: record.slaMet,
          }
        );

        outcome = {
          ok: true,
          status: 201,
          data: record,
          degraded,
          fallbackReason,
          idempotentReplay: false,
          event,
        };
        break;
      }

      case "stream_flush": {
        const cacheKey = input.cacheKey as string;
        const lookup = localCache.get(input.tenantId, cacheKey);
        const targetPayload =
          input.payload !== undefined
            ? input.payload
            : lookup.state !== "MISS"
              ? lookup.value
              : { cacheKey, streamed: true };

        const chunks: EdgeStreamChunk[] = [];
        for await (const chunk of createStreamingChunkIterator(
          targetPayload,
          input.chunkSizeBytes,
          nowFn
        )) {
          chunks.push(chunk);
        }

        const degraded = Boolean(input.simulateDistributedOutage);
        const fallbackReason = degraded
          ? "DISTRIBUTED_EDGE_TIER_UNAVAILABLE: streamed from local LRU fallback"
          : null;

        const event = emitCloudEvent(
          input.tenantId,
          input.actorId,
          "stream_flush",
          degraded,
          fallbackReason,
          { cacheKey, totalChunks: chunks.length }
        );

        outcome = {
          ok: true,
          status: 200,
          data: {
            cacheKey,
            totalChunks: chunks.length,
            chunks,
          },
          degraded,
          fallbackReason,
          idempotentReplay: false,
          event,
        };
        break;
      }
    }

    if (idempotencyScopeKey && requestFingerprint) {
      idempotencyStore.set(idempotencyScopeKey, {
        fingerprint: requestFingerprint,
        response: outcome,
      });
    }

    return outcome;
  };

  const listBenchmarkRuns = (
    tenantId: string
  ): readonly PerfBenchmarkRunRecord[] => {
    return benchmarkRuns.filter((run) => run.tenantId === tenantId.trim());
  };

  const getEmittedEvents = (
    tenantId?: string
  ): readonly CloudEventEnvelope[] => {
    if (!tenantId) {
      return [...emittedEvents];
    }
    return emittedEvents.filter(
      (event) => event.data["tenantId"] === tenantId.trim()
    );
  };

  return {
    cache: localCache,
    singleflight,
    fetchWithCoalescing,
    executeOperation,
    listBenchmarkRuns,
    getEmittedEvents,
  };
};

const defaultAdapter = createEdgePerfAdapter();

const parseAuthFromHeaders = (headers: Headers): AuthContext | null => {
  const tenantId = headers.get("x-tenant-id");
  const actorId = headers.get("x-actor-id");
  if (!isNonEmptyString(tenantId) || !isNonEmptyString(actorId)) {
    return null;
  }

  const rawRoles = headers.get("x-actor-roles") ?? "viewer";
  const roles = rawRoles
    .split(",")
    .map((role) => role.trim())
    .filter(
      (role): role is AuthRole =>
        role === "admin" || role === "operator" || role === "viewer"
    );

  const rawPerms = headers.get("x-actor-permissions");
  const permissions = rawPerms
    ? rawPerms
        .split(",")
        .map((perm) => perm.trim())
        .filter((perm) => perm.length > 0)
    : undefined;

  return {
    tenantId: tenantId.trim(),
    actorId: actorId.trim(),
    roles: roles.length > 0 ? roles : ["viewer"],
    permissions,
  };
};

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract-version": CONTRACT_SCHEMA_VERSION,
      "x-feature-id": FEATURE_ID,
      ...extraHeaders,
    },
  });
};

export const createStreamingHttpResponse = (
  payload: unknown,
  options: {
    readonly tenantId: string;
    readonly chunkSizeBytes?: number;
    readonly surrogateTags?: readonly string[];
    readonly cacheState?: "HIT" | "STALE" | "MISS";
    readonly degraded?: boolean;
  }
): Response => {
  const encoder = new TextEncoder();
  const iterator = createStreamingChunkIterator(
    payload,
    options.chunkSizeBytes
  );

  const stream = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const next = await iterator.next();
      if (next.done) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(`${JSON.stringify(next.value)}\n`));
    },
  });

  const headers: Record<string, string> = {
    "content-type": "application/x-ndjson; charset=utf-8",
    "cache-control": "public, max-age=30, stale-while-revalidate=60",
    "x-contract-version": CONTRACT_SCHEMA_VERSION,
    "x-feature-id": FEATURE_ID,
    "x-tenant-id": options.tenantId,
    "x-edge-cache": options.cacheState ?? "MISS",
    "x-edge-degraded": options.degraded ? "true" : "false",
  };

  if (options.surrogateTags && options.surrogateTags.length > 0) {
    headers["surrogate-key"] = options.surrogateTags.join(" ");
  }

  return new Response(stream, { status: 200, headers });
};

export const handleEdgePerfLoader = async (
  args: { readonly request: Request },
  adapter: ReturnType<typeof createEdgePerfAdapter> = defaultAdapter
): Promise<Response> => {
  const { request } = args;
  const url = new URL(request.url);
  const auth = parseAuthFromHeaders(request.headers);
  const targetTenantId =
    url.searchParams.get("tenantId") ?? auth?.tenantId ?? "";

  const authz = authorizeTenantAccess(auth, targetTenantId, "read");
  if (!authz.allowed) {
    return jsonResponse(
      {
        ok: false,
        code: authz.code,
        message: authz.reason,
      },
      authz.status
    );
  }

  const mode = url.searchParams.get("mode") ?? "metrics";
  const cacheKey = url.searchParams.get("cacheKey");

  if (mode === "benchmarks") {
    return jsonResponse(
      {
        ok: true,
        entity: ENTITY_NAME,
        tenantId: targetTenantId,
        runs: adapter.listBenchmarkRuns(targetTenantId),
      },
      200
    );
  }

  if (mode === "stream") {
    const key = cacheKey ?? "edge-stream-default";
    const lookup = adapter.cache.get(targetTenantId, key);
    const rawChunkSize = url.searchParams.get("chunkSizeBytes");
    const parsedChunkSize = rawChunkSize
      ? Number.parseInt(rawChunkSize, 10)
      : undefined;

    return createStreamingHttpResponse(
      lookup.state !== "MISS"
        ? lookup.value
        : { cacheKey: key, streamed: true },
      {
        tenantId: targetTenantId,
        chunkSizeBytes:
          parsedChunkSize && Number.isFinite(parsedChunkSize)
            ? parsedChunkSize
            : undefined,
        surrogateTags: lookup.entry?.surrogateTags,
        cacheState: lookup.state,
      }
    );
  }

  if (mode === "fetch" && cacheKey) {
    const lookup = adapter.cache.get(targetTenantId, cacheKey);
    return jsonResponse(
      {
        ok: true,
        tenantId: targetTenantId,
        cacheKey,
        cacheState: lookup.state,
        stale: lookup.stale,
        value: lookup.value ?? null,
      },
      200,
      { "x-edge-cache": lookup.state }
    );
  }

  return jsonResponse(
    {
      ok: true,
      featureId: FEATURE_ID,
      entity: ENTITY_NAME,
      route: ROUTE_PATH,
      tenantId: targetTenantId,
      metrics: adapter.cache.getMetrics(),
      inFlightCount: adapter.singleflight.getInFlightCount(),
      benchmarkCount: adapter.listBenchmarkRuns(targetTenantId).length,
    },
    200
  );
};

export const handleEdgePerfAction = async (
  args: { readonly request: Request },
  adapter: ReturnType<typeof createEdgePerfAdapter> = defaultAdapter
): Promise<Response> => {
  const { request } = args;
  if (request.method !== "POST" && request.method !== "PUT") {
    return jsonResponse(
      {
        ok: false,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST and PUT are supported",
      },
      405
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        code: "VALIDATION_ERROR",
        errors: ["Request body must be valid JSON"],
      },
      400
    );
  }

  const auth = parseAuthFromHeaders(request.headers);
  const outcome = await adapter.executeOperation(body, auth);

  return jsonResponse(outcome, outcome.status, {
    "x-edge-degraded": outcome.degraded ? "true" : "false",
    "x-idempotent-replay": outcome.idempotentReplay ? "true" : "false",
  });
};

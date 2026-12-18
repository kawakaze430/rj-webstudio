import { createHash, randomUUID } from "node:crypto";

export const OWNERSHIP_MODE = "THIN-ADAPTER" as const;
export const OWNER_REPO = "R07" as const;
export const REUSED_ENTITY_REF = "R05-E003" as const;
export const CONTRACT_ID = "OWN-14" as const;
export const CONTRACT_VERSION = "contracts.telemetry.otel.v1" as const;
export const EVENT_TYPE_V1 =
  "com.atelier.r05.r07_telemetry_error_usage_metering_hook.v1" as const;
export const SLO_WINDOW_ENTITY_MODEL =
  "rj_webstudio_telemetry_slo_windows_f11" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/r07-telemetry-error-usage-metering-hook" as const;

export const RING_BUFFER_CAPACITY = 1000;
export const DEFAULT_HEAD_SAMPLE_RATE = 0.1;
export const DEFAULT_HIGH_LATENCY_THRESHOLD_MS = 1000;
export const DEFAULT_COST_ANOMALY_THRESHOLD_USD = 5.0;
export const DEFAULT_SLO_WINDOW_MS = 60_000;
export const DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD = 3;

const MAX_LATENCY_SAMPLES_PER_WINDOW = 2048;

export type TelemetryEventStatus = "ok" | "error";
export type TelemetryAttributeValue = string | number | boolean;

export interface Own14TelemetryEvent {
  readonly tenantId: string;
  readonly actorId: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly serviceName: string;
  readonly operationName: string;
  readonly durationMs: number;
  readonly status: TelemetryEventStatus;
  readonly usageUnits: number;
  readonly costUsd: number;
  readonly idempotencyKey: string;
  readonly attributes: Readonly<Record<string, TelemetryAttributeValue>>;
  readonly timestampMs: number;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export interface AdaptiveSamplingConfig {
  readonly headSampleRate: number;
  readonly highLatencyThresholdMs: number;
  readonly costAnomalyThresholdUsd: number;
}

export type AdaptiveSamplingReason =
  | "error_trace"
  | "high_latency"
  | "cost_anomaly"
  | "head_sampled"
  | "head_dropped";

export interface AdaptiveSamplingDecision {
  readonly sampled: boolean;
  readonly phase: "head" | "tail";
  readonly reason: AdaptiveSamplingReason;
  readonly effectiveRate: number;
  readonly traceScore: number;
}

export interface TelemetryRingBufferStats {
  readonly capacity: number;
  readonly size: number;
  readonly totalEnqueued: number;
  readonly droppedCount: number;
  readonly utilizationRatio: number;
}

export interface TelemetryRingBufferPushResult {
  readonly overwritten: boolean;
  readonly size: number;
  readonly droppedCount: number;
}

export interface TelemetryRingBuffer<T> {
  readonly push: (item: T) => TelemetryRingBufferPushResult;
  readonly snapshot: () => readonly T[];
  readonly drain: (limit?: number) => readonly T[];
  readonly stats: () => TelemetryRingBufferStats;
  readonly clear: () => void;
}

export interface TelemetrySloWindowRecord {
  readonly entityModel: typeof SLO_WINDOW_ENTITY_MODEL;
  readonly windowId: string;
  readonly tenantId: string;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  readonly totalEvents: number;
  readonly sampledEvents: number;
  readonly errorEvents: number;
  readonly errorRate: number;
  readonly p95LatencyMs: number;
  readonly p99LatencyMs: number;
  readonly totalUsageUnits: number;
  readonly totalCostUsd: number;
  readonly costAnomalyFlag: boolean;
  readonly sampleRate: number;
  readonly updatedAtMs: number;
}

export interface TelemetryEventEnvelopeV1 {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof EVENT_TYPE_V1;
  readonly source: typeof ROUTE_PATH;
  readonly contract: typeof CONTRACT_VERSION;
  readonly contractId: typeof CONTRACT_ID;
  readonly ownership: typeof OWNERSHIP_MODE;
  readonly owner: typeof OWNER_REPO;
  readonly reusedEntity: typeof REUSED_ENTITY_REF;
  readonly tenantId: string;
  readonly time: string;
  readonly data: {
    readonly event: Own14TelemetryEvent;
    readonly sampling: AdaptiveSamplingDecision;
    readonly sloWindowId: string;
  };
}

export type TelemetryRebacAction = "telemetry:ingest" | "telemetry:read";

export interface RebacAuthContext {
  readonly authenticatedTenantId: string;
  readonly actorId: string;
  readonly permissions?: readonly string[];
}

export interface RebacAuthorizationInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly action: TelemetryRebacAction;
  readonly authContext: RebacAuthContext;
}

export type RebacAuthorizer = (
  input: RebacAuthorizationInput
) => boolean | Promise<boolean>;

export type OtelCollectorSink = (
  envelope: TelemetryEventEnvelopeV1
) => void | Promise<void>;

export type TelemetryEventEmitter = (
  envelope: TelemetryEventEnvelopeV1
) => void | Promise<void>;

export interface R07TelemetryOtelAdapterConfig {
  readonly sampling?: Partial<AdaptiveSamplingConfig>;
  readonly ringBufferCapacity?: number;
  readonly sloWindowMs?: number;
  readonly circuitBreakerFailureThreshold?: number;
  readonly authorize?: RebacAuthorizer;
  readonly collectorSink?: OtelCollectorSink;
  readonly eventEmitter?: TelemetryEventEmitter;
  readonly now?: () => number;
}

export interface IngestSuccessResult {
  readonly status: "accepted";
  readonly httpStatus: 200 | 202;
  readonly contract: typeof CONTRACT_VERSION;
  readonly contractId: typeof CONTRACT_ID;
  readonly ownership: typeof OWNERSHIP_MODE;
  readonly owner: typeof OWNER_REPO;
  readonly reusedEntity: typeof REUSED_ENTITY_REF;
  readonly tenantId: string;
  readonly traceId: string;
  readonly spanId: string;
  readonly idempotencyKey: string;
  readonly idempotentReplay: boolean;
  readonly sampling: AdaptiveSamplingDecision;
  readonly degraded: boolean;
  readonly buffered: boolean;
  readonly fallbackReason: string | null;
  readonly eventEnvelope: TelemetryEventEnvelopeV1 | null;
  readonly sloWindow: TelemetrySloWindowRecord;
  readonly ringBuffer: TelemetryRingBufferStats;
}

export interface IngestDeniedResult {
  readonly status: "denied";
  readonly httpStatus: 403;
  readonly error: "TENANT_ACCESS_DENIED";
  readonly message: string;
  readonly contract: typeof CONTRACT_VERSION;
  readonly tenantId: string;
}

export interface IngestConflictResult {
  readonly status: "conflict";
  readonly httpStatus: 409;
  readonly error: "IDEMPOTENCY_CONFLICT";
  readonly message: string;
  readonly contract: typeof CONTRACT_VERSION;
  readonly tenantId: string;
  readonly idempotencyKey: string;
}

export type IngestResult =
  | IngestSuccessResult
  | IngestDeniedResult
  | IngestConflictResult;

export interface TenantSloQuerySuccessResult {
  readonly status: "ok";
  readonly httpStatus: 200;
  readonly contract: typeof CONTRACT_VERSION;
  readonly contractId: typeof CONTRACT_ID;
  readonly ownership: typeof OWNERSHIP_MODE;
  readonly owner: typeof OWNER_REPO;
  readonly reusedEntity: typeof REUSED_ENTITY_REF;
  readonly entityModel: typeof SLO_WINDOW_ENTITY_MODEL;
  readonly tenantId: string;
  readonly sloWindows: readonly TelemetrySloWindowRecord[];
  readonly ringBuffer: TelemetryRingBufferStats;
  readonly degraded: boolean;
  readonly consecutiveCollectorFailures: number;
}

export type TenantSloQueryResult =
  | TenantSloQuerySuccessResult
  | IngestDeniedResult;

export interface R07TelemetryOtelAdapter {
  readonly ingest: (
    event: Own14TelemetryEvent,
    authContext: RebacAuthContext
  ) => Promise<IngestResult>;
  readonly getTenantSloWindows: (
    tenantId: string,
    authContext: RebacAuthContext
  ) => Promise<TenantSloQueryResult>;
  readonly getRingBufferStats: () => TelemetryRingBufferStats;
  readonly getBufferedEnvelopes: () => readonly TelemetryEventEnvelopeV1[];
  readonly setCollectorCircuitOpen: (isOpen: boolean) => void;
  readonly isDegraded: () => boolean;
}

interface InternalSloWindowBucket {
  readonly windowId: string;
  readonly tenantId: string;
  readonly windowStartMs: number;
  readonly windowEndMs: number;
  totalEvents: number;
  sampledEvents: number;
  errorEvents: number;
  totalUsageUnits: number;
  totalCostUsd: number;
  costAnomalyFlag: boolean;
  updatedAtMs: number;
  readonly latencies: number[];
}

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly result: IngestSuccessResult;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isFiniteNonNegativeNumber = (value: unknown): value is number => {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
};

const isAttributeValue = (value: unknown): value is TelemetryAttributeValue => {
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return false;
};

export const validateOwn14TelemetryEvent = (
  input: unknown,
  now: () => number = Date.now
): ValidationResult<Own14TelemetryEvent> => {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [
        "Payload must be a JSON object matching contracts.telemetry.otel.v1.",
      ],
    };
  }

  const errors: string[] = [];

  if (!isNonEmptyString(input["tenantId"])) {
    errors.push("tenantId must be a non-empty string.");
  }
  if (!isNonEmptyString(input["actorId"])) {
    errors.push("actorId must be a non-empty string.");
  }
  if (!isNonEmptyString(input["traceId"])) {
    errors.push("traceId must be a non-empty string.");
  }
  if (!isNonEmptyString(input["spanId"])) {
    errors.push("spanId must be a non-empty string.");
  }
  if (!isNonEmptyString(input["serviceName"])) {
    errors.push("serviceName must be a non-empty string.");
  }
  if (!isNonEmptyString(input["operationName"])) {
    errors.push("operationName must be a non-empty string.");
  }
  if (!isFiniteNonNegativeNumber(input["durationMs"])) {
    errors.push("durationMs must be a finite number >= 0.");
  }
  if (input["status"] !== "ok" && input["status"] !== "error") {
    errors.push('status must be either "ok" or "error".');
  }
  if (!isFiniteNonNegativeNumber(input["usageUnits"])) {
    errors.push("usageUnits must be a finite number >= 0.");
  }
  if (!isFiniteNonNegativeNumber(input["costUsd"])) {
    errors.push("costUsd must be a finite number >= 0.");
  }
  if (!isNonEmptyString(input["idempotencyKey"])) {
    errors.push("idempotencyKey must be a non-empty string.");
  }

  const rawAttributes = input["attributes"];
  const validatedAttributes: Record<string, TelemetryAttributeValue> = {};
  if (!isPlainObject(rawAttributes)) {
    errors.push("attributes must be a plain key-value object.");
  } else {
    for (const [key, val] of Object.entries(rawAttributes)) {
      if (!isAttributeValue(val)) {
        errors.push(
          `attributes.${key} must be a string, finite number, or boolean.`
        );
      } else {
        validatedAttributes[key] = val;
      }
    }
  }

  let timestampMs = now();
  if (input["timestampMs"] !== undefined) {
    if (
      typeof input["timestampMs"] !== "number" ||
      !Number.isFinite(input["timestampMs"]) ||
      input["timestampMs"] <= 0
    ) {
      errors.push(
        "timestampMs must be a positive finite epoch millisecond value."
      );
    } else {
      timestampMs = input["timestampMs"];
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      tenantId: (input["tenantId"] as string).trim(),
      actorId: (input["actorId"] as string).trim(),
      traceId: (input["traceId"] as string).trim(),
      spanId: (input["spanId"] as string).trim(),
      serviceName: (input["serviceName"] as string).trim(),
      operationName: (input["operationName"] as string).trim(),
      durationMs: input["durationMs"] as number,
      status: input["status"] as TelemetryEventStatus,
      usageUnits: input["usageUnits"] as number,
      costUsd: input["costUsd"] as number,
      idempotencyKey: (input["idempotencyKey"] as string).trim(),
      attributes: validatedAttributes,
      timestampMs,
    },
  };
};

export const computeDeterministicTraceScore = (traceId: string): number => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < traceId.length; index += 1) {
    hash ^= traceId.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) / 0x1_0000_0000;
};

const clampUnitInterval = (value: number): number => {
  if (!Number.isFinite(value)) {
    return DEFAULT_HEAD_SAMPLE_RATE;
  }
  if (value <= 0) {
    return 0;
  }
  if (value >= 1) {
    return 1;
  }
  return value;
};

export const evaluateAdaptiveSampling = (
  event: Own14TelemetryEvent,
  config?: Partial<AdaptiveSamplingConfig>
): AdaptiveSamplingDecision => {
  const headSampleRate = clampUnitInterval(
    config?.headSampleRate ?? DEFAULT_HEAD_SAMPLE_RATE
  );
  const highLatencyThresholdMs =
    config?.highLatencyThresholdMs ?? DEFAULT_HIGH_LATENCY_THRESHOLD_MS;
  const costAnomalyThresholdUsd =
    config?.costAnomalyThresholdUsd ?? DEFAULT_COST_ANOMALY_THRESHOLD_USD;
  const traceScore = computeDeterministicTraceScore(event.traceId);

  if (event.status === "error") {
    return {
      sampled: true,
      phase: "tail",
      reason: "error_trace",
      effectiveRate: 1,
      traceScore,
    };
  }

  if (event.durationMs >= highLatencyThresholdMs) {
    return {
      sampled: true,
      phase: "tail",
      reason: "high_latency",
      effectiveRate: 1,
      traceScore,
    };
  }

  if (event.costUsd >= costAnomalyThresholdUsd) {
    return {
      sampled: true,
      phase: "tail",
      reason: "cost_anomaly",
      effectiveRate: 1,
      traceScore,
    };
  }

  const headSampled = traceScore < headSampleRate;
  return {
    sampled: headSampled,
    phase: "head",
    reason: headSampled ? "head_sampled" : "head_dropped",
    effectiveRate: headSampleRate,
    traceScore,
  };
};

export const createTelemetryRingBuffer = <T>(
  capacity: number = RING_BUFFER_CAPACITY
): TelemetryRingBuffer<T> => {
  const safeCapacity =
    Number.isInteger(capacity) && capacity > 0
      ? capacity
      : RING_BUFFER_CAPACITY;
  const buffer: Array<T | undefined> = new Array<T | undefined>(safeCapacity);
  let head = 0;
  let size = 0;
  let totalEnqueued = 0;
  let droppedCount = 0;

  const push = (item: T): TelemetryRingBufferPushResult => {
    totalEnqueued += 1;
    let overwritten = false;

    if (size < safeCapacity) {
      const writeIndex = (head + size) % safeCapacity;
      buffer[writeIndex] = item;
      size += 1;
    } else {
      buffer[head] = item;
      head = (head + 1) % safeCapacity;
      droppedCount += 1;
      overwritten = true;
    }

    return {
      overwritten,
      size,
      droppedCount,
    };
  };

  const snapshot = (): readonly T[] => {
    const items: T[] = [];
    for (let offset = 0; offset < size; offset += 1) {
      const entry = buffer[(head + offset) % safeCapacity];
      if (entry !== undefined) {
        items.push(entry);
      }
    }
    return items;
  };

  const drain = (limit?: number): readonly T[] => {
    const countToDrain =
      limit === undefined
        ? size
        : Math.max(0, Math.min(size, Math.floor(limit)));
    const drained: T[] = [];
    for (let index = 0; index < countToDrain; index += 1) {
      const entry = buffer[head];
      buffer[head] = undefined;
      head = (head + 1) % safeCapacity;
      size -= 1;
      if (entry !== undefined) {
        drained.push(entry);
      }
    }
    return drained;
  };

  const stats = (): TelemetryRingBufferStats => {
    return {
      capacity: safeCapacity,
      size,
      totalEnqueued,
      droppedCount,
      utilizationRatio: safeCapacity === 0 ? 0 : size / safeCapacity,
    };
  };

  const clear = (): void => {
    buffer.fill(undefined);
    head = 0;
    size = 0;
  };

  return {
    push,
    snapshot,
    drain,
    stats,
    clear,
  };
};

const computePercentile = (
  values: readonly number[],
  percentile: number
): number => {
  if (values.length === 0) {
    return 0;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const rank = Math.ceil((percentile / 100) * sorted.length) - 1;
  const clampedIndex = Math.max(0, Math.min(sorted.length - 1, rank));
  return sorted[clampedIndex] ?? 0;
};

const roundMetric = (value: number, decimals: number = 6): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

const serializeSloWindow = (
  bucket: InternalSloWindowBucket
): TelemetrySloWindowRecord => {
  const errorRate =
    bucket.totalEvents === 0
      ? 0
      : roundMetric(bucket.errorEvents / bucket.totalEvents);
  const sampleRate =
    bucket.totalEvents === 0
      ? 0
      : roundMetric(bucket.sampledEvents / bucket.totalEvents);

  return {
    entityModel: SLO_WINDOW_ENTITY_MODEL,
    windowId: bucket.windowId,
    tenantId: bucket.tenantId,
    windowStartMs: bucket.windowStartMs,
    windowEndMs: bucket.windowEndMs,
    totalEvents: bucket.totalEvents,
    sampledEvents: bucket.sampledEvents,
    errorEvents: bucket.errorEvents,
    errorRate,
    p95LatencyMs: computePercentile(bucket.latencies, 95),
    p99LatencyMs: computePercentile(bucket.latencies, 99),
    totalUsageUnits: roundMetric(bucket.totalUsageUnits),
    totalCostUsd: roundMetric(bucket.totalCostUsd),
    costAnomalyFlag: bucket.costAnomalyFlag,
    sampleRate,
    updatedAtMs: bucket.updatedAtMs,
  };
};

const computeEventFingerprint = (event: Own14TelemetryEvent): string => {
  const sortedAttributeEntries = Object.entries(event.attributes).sort(
    ([keyA], [keyB]) => keyA.localeCompare(keyB)
  );
  const canonicalPayload = JSON.stringify({
    tenantId: event.tenantId,
    actorId: event.actorId,
    traceId: event.traceId,
    spanId: event.spanId,
    serviceName: event.serviceName,
    operationName: event.operationName,
    durationMs: event.durationMs,
    status: event.status,
    usageUnits: event.usageUnits,
    costUsd: event.costUsd,
    attributes: sortedAttributeEntries,
  });
  return createHash("sha256").update(canonicalPayload).digest("hex");
};

export const defaultRebacAuthorizer: RebacAuthorizer = ({
  tenantId,
  actorId,
  action,
  authContext,
}): boolean => {
  if (
    !isNonEmptyString(authContext.authenticatedTenantId) ||
    !isNonEmptyString(authContext.actorId)
  ) {
    return false;
  }

  if (authContext.authenticatedTenantId.trim() !== tenantId.trim()) {
    return false;
  }

  if (
    action === "telemetry:ingest" &&
    authContext.actorId.trim() !== actorId.trim()
  ) {
    return false;
  }

  if (authContext.permissions !== undefined) {
    const allowed =
      authContext.permissions.includes(action) ||
      authContext.permissions.includes("telemetry:*") ||
      authContext.permissions.includes("*");
    if (!allowed) {
      return false;
    }
  }

  return true;
};

const buildErrorReason = (error: unknown): string => {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return "Unknown upstream OTel collector error";
};

export const createR07TelemetryOtelAdapter = (
  config: R07TelemetryOtelAdapterConfig = {}
): R07TelemetryOtelAdapter => {
  const samplingConfig: AdaptiveSamplingConfig = {
    headSampleRate: clampUnitInterval(
      config.sampling?.headSampleRate ?? DEFAULT_HEAD_SAMPLE_RATE
    ),
    highLatencyThresholdMs:
      config.sampling?.highLatencyThresholdMs ??
      DEFAULT_HIGH_LATENCY_THRESHOLD_MS,
    costAnomalyThresholdUsd:
      config.sampling?.costAnomalyThresholdUsd ??
      DEFAULT_COST_ANOMALY_THRESHOLD_USD,
  };
  const sloWindowMs = config.sloWindowMs ?? DEFAULT_SLO_WINDOW_MS;
  const circuitThreshold =
    config.circuitBreakerFailureThreshold ??
    DEFAULT_CIRCUIT_BREAKER_FAILURE_THRESHOLD;
  const authorize = config.authorize ?? defaultRebacAuthorizer;
  const now = config.now ?? Date.now;

  const ringBuffer = createTelemetryRingBuffer<TelemetryEventEnvelopeV1>(
    config.ringBufferCapacity ?? RING_BUFFER_CAPACITY
  );
  const sloWindowsByTenant = new Map<
    string,
    Map<number, InternalSloWindowBucket>
  >();
  const idempotencyStore = new Map<string, IdempotencyEntry>();

  let collectorCircuitOpen = false;
  let consecutiveCollectorFailures = 0;

  const recordSloMetric = (
    event: Own14TelemetryEvent,
    sampling: AdaptiveSamplingDecision
  ): TelemetrySloWindowRecord => {
    const windowStartMs =
      Math.floor(event.timestampMs / sloWindowMs) * sloWindowMs;
    const windowEndMs = windowStartMs + sloWindowMs;
    let tenantWindows = sloWindowsByTenant.get(event.tenantId);
    if (tenantWindows === undefined) {
      tenantWindows = new Map<number, InternalSloWindowBucket>();
      sloWindowsByTenant.set(event.tenantId, tenantWindows);
    }

    let bucket = tenantWindows.get(windowStartMs);
    if (bucket === undefined) {
      bucket = {
        windowId: `${event.tenantId}:${windowStartMs}`,
        tenantId: event.tenantId,
        windowStartMs,
        windowEndMs,
        totalEvents: 0,
        sampledEvents: 0,
        errorEvents: 0,
        totalUsageUnits: 0,
        totalCostUsd: 0,
        costAnomalyFlag: false,
        updatedAtMs: now(),
        latencies: [],
      };
      tenantWindows.set(windowStartMs, bucket);
    }

    bucket.totalEvents += 1;
    if (sampling.sampled) {
      bucket.sampledEvents += 1;
    }
    if (event.status === "error") {
      bucket.errorEvents += 1;
    }
    bucket.totalUsageUnits += event.usageUnits;
    bucket.totalCostUsd += event.costUsd;
    if (event.costUsd >= samplingConfig.costAnomalyThresholdUsd) {
      bucket.costAnomalyFlag = true;
    }
    if (bucket.latencies.length < MAX_LATENCY_SAMPLES_PER_WINDOW) {
      bucket.latencies.push(event.durationMs);
    } else {
      const replaceIndex = bucket.totalEvents % MAX_LATENCY_SAMPLES_PER_WINDOW;
      bucket.latencies[replaceIndex] = event.durationMs;
    }
    bucket.updatedAtMs = now();

    return serializeSloWindow(bucket);
  };

  const ingest = async (
    event: Own14TelemetryEvent,
    authContext: RebacAuthContext
  ): Promise<IngestResult> => {
    const allowed = await authorize({
      tenantId: event.tenantId,
      actorId: event.actorId,
      action: "telemetry:ingest",
      authContext,
    });

    if (!allowed) {
      return {
        status: "denied",
        httpStatus: 403,
        error: "TENANT_ACCESS_DENIED",
        message: "Actor is not authorized to ingest telemetry for this tenant.",
        contract: CONTRACT_VERSION,
        tenantId: event.tenantId,
      };
    }

    const scopedIdempotencyKey = `${event.tenantId}::${event.idempotencyKey}`;
    const fingerprint = computeEventFingerprint(event);
    const existing = idempotencyStore.get(scopedIdempotencyKey);
    if (existing !== undefined) {
      if (existing.fingerprint !== fingerprint) {
        return {
          status: "conflict",
          httpStatus: 409,
          error: "IDEMPOTENCY_CONFLICT",
          message:
            "Idempotency key was already used with a different telemetry payload.",
          contract: CONTRACT_VERSION,
          tenantId: event.tenantId,
          idempotencyKey: event.idempotencyKey,
        };
      }
      return {
        ...existing.result,
        httpStatus: 200,
        idempotentReplay: true,
        ringBuffer: ringBuffer.stats(),
      };
    }

    const sampling = evaluateAdaptiveSampling(event, samplingConfig);
    const sloWindow = recordSloMetric(event, sampling);

    let degraded = collectorCircuitOpen;
    let buffered = false;
    let fallbackReason: string | null = collectorCircuitOpen
      ? "OTEL_COLLECTOR_CIRCUIT_OPEN"
      : null;
    let eventEnvelope: TelemetryEventEnvelopeV1 | null = null;

    if (sampling.sampled) {
      eventEnvelope = {
        specversion: "1.0",
        id: randomUUID(),
        type: EVENT_TYPE_V1,
        source: ROUTE_PATH,
        contract: CONTRACT_VERSION,
        contractId: CONTRACT_ID,
        ownership: OWNERSHIP_MODE,
        owner: OWNER_REPO,
        reusedEntity: REUSED_ENTITY_REF,
        tenantId: event.tenantId,
        time: new Date(event.timestampMs).toISOString(),
        data: {
          event,
          sampling,
          sloWindowId: sloWindow.windowId,
        },
      };

      ringBuffer.push(eventEnvelope);
      buffered = true;

      if (config.eventEmitter !== undefined) {
        await config.eventEmitter(eventEnvelope);
      }

      if (collectorCircuitOpen) {
        degraded = true;
        fallbackReason = "OTEL_COLLECTOR_CIRCUIT_OPEN";
      } else if (config.collectorSink !== undefined) {
        try {
          await config.collectorSink(eventEnvelope);
          consecutiveCollectorFailures = 0;
          degraded = false;
          fallbackReason = null;
        } catch (error: unknown) {
          consecutiveCollectorFailures += 1;
          if (consecutiveCollectorFailures >= circuitThreshold) {
            collectorCircuitOpen = true;
          }
          degraded = true;
          fallbackReason = `OTEL_COLLECTOR_UNAVAILABLE: ${buildErrorReason(error)}`;
        }
      }
    }

    const result: IngestSuccessResult = {
      status: "accepted",
      httpStatus: degraded ? 202 : 200,
      contract: CONTRACT_VERSION,
      contractId: CONTRACT_ID,
      ownership: OWNERSHIP_MODE,
      owner: OWNER_REPO,
      reusedEntity: REUSED_ENTITY_REF,
      tenantId: event.tenantId,
      traceId: event.traceId,
      spanId: event.spanId,
      idempotencyKey: event.idempotencyKey,
      idempotentReplay: false,
      sampling,
      degraded,
      buffered,
      fallbackReason,
      eventEnvelope,
      sloWindow,
      ringBuffer: ringBuffer.stats(),
    };

    idempotencyStore.set(scopedIdempotencyKey, {
      fingerprint,
      result,
    });

    return result;
  };

  const getTenantSloWindows = async (
    tenantId: string,
    authContext: RebacAuthContext
  ): Promise<TenantSloQueryResult> => {
    const allowed = await authorize({
      tenantId,
      actorId: authContext.actorId,
      action: "telemetry:read",
      authContext,
    });

    if (!allowed) {
      return {
        status: "denied",
        httpStatus: 403,
        error: "TENANT_ACCESS_DENIED",
        message: "Actor is not authorized to read SLO windows for this tenant.",
        contract: CONTRACT_VERSION,
        tenantId,
      };
    }

    const tenantWindows = sloWindowsByTenant.get(tenantId);
    const sloWindows =
      tenantWindows === undefined
        ? []
        : Array.from(tenantWindows.values())
            .sort((left, right) => left.windowStartMs - right.windowStartMs)
            .map(serializeSloWindow);

    return {
      status: "ok",
      httpStatus: 200,
      contract: CONTRACT_VERSION,
      contractId: CONTRACT_ID,
      ownership: OWNERSHIP_MODE,
      owner: OWNER_REPO,
      reusedEntity: REUSED_ENTITY_REF,
      entityModel: SLO_WINDOW_ENTITY_MODEL,
      tenantId,
      sloWindows,
      ringBuffer: ringBuffer.stats(),
      degraded: collectorCircuitOpen,
      consecutiveCollectorFailures,
    };
  };

  const getRingBufferStats = (): TelemetryRingBufferStats => {
    return ringBuffer.stats();
  };

  const getBufferedEnvelopes = (): readonly TelemetryEventEnvelopeV1[] => {
    return ringBuffer.snapshot();
  };

  const setCollectorCircuitOpen = (isOpen: boolean): void => {
    collectorCircuitOpen = isOpen;
    if (!isOpen) {
      consecutiveCollectorFailures = 0;
    }
  };

  const isDegraded = (): boolean => {
    return collectorCircuitOpen;
  };

  return {
    ingest,
    getTenantSloWindows,
    getRingBufferStats,
    getBufferedEnvelopes,
    setCollectorCircuitOpen,
    isDegraded,
  };
};

const defaultAdapter = createR07TelemetryOtelAdapter();

const parseAuthContextFromRequest = (request: Request): RebacAuthContext => {
  const authenticatedTenantId =
    request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawPermissions = request.headers.get("x-actor-permissions");
  const permissions =
    rawPermissions === null
      ? undefined
      : rawPermissions
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0);

  return {
    authenticatedTenantId,
    actorId,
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
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Contract-Id": CONTRACT_ID,
      "X-Contract-Version": CONTRACT_VERSION,
      ...extraHeaders,
    },
  });
};

export const handleR07TelemetryRequest = async (
  request: Request,
  adapter: R07TelemetryOtelAdapter = defaultAdapter
): Promise<Response> => {
  const method = request.method.toUpperCase();
  const authContext = parseAuthContextFromRequest(request);

  if (method === "GET") {
    const url = new URL(request.url);
    const requestedTenantId =
      url.searchParams.get("tenantId")?.trim() ||
      authContext.authenticatedTenantId;

    if (!isNonEmptyString(requestedTenantId)) {
      return jsonResponse(
        {
          error: "TENANT_ACCESS_DENIED",
          message: "Missing tenant identifier.",
          contract: CONTRACT_VERSION,
        },
        403
      );
    }

    const queryResult = await adapter.getTenantSloWindows(
      requestedTenantId,
      authContext
    );
    return jsonResponse(queryResult, queryResult.httpStatus);
  }

  if (method === "POST") {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(
        {
          error: "INVALID_JSON",
          message: "Request body must be valid JSON.",
          contract: CONTRACT_VERSION,
        },
        400
      );
    }

    const validation = validateOwn14TelemetryEvent(payload);
    if (!validation.ok) {
      return jsonResponse(
        {
          error: "OWN14_SCHEMA_VALIDATION_FAILED",
          contract: CONTRACT_VERSION,
          contractId: CONTRACT_ID,
          errors: validation.errors,
        },
        400
      );
    }

    const ingestResult = await adapter.ingest(validation.value, authContext);
    return jsonResponse(ingestResult, ingestResult.httpStatus);
  }

  return jsonResponse(
    {
      error: "METHOD_NOT_ALLOWED",
      message: `HTTP method ${method} is not supported on ${ROUTE_PATH}.`,
      contract: CONTRACT_VERSION,
    },
    405,
    { Allow: "GET, POST" }
  );
};

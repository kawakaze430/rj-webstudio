import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  EXPORTER_ERROR_CODES,
  R05_F08_METADATA,
  checkPayloadByteLimit,
  validateIsolateExportSpec,
  type EmbeddableExportResult,
  type ExporterErrorCode,
  type ExporterErrorEnvelope,
  type IsolateExportSpec,
  type IsolateLifecycleTraceEntry,
  type PersistedF08StateRecord,
} from "./embeddable_micro_frontend_exporter_schema";
import {
  EmbeddableMicroFrontendExporterService,
  ExporterDomainError,
  type ExportExecutionContext,
} from "./embeddable_micro_frontend_exporter_service";

export const RESILIENCE_DEFAULTS = {
  timeouts: {
    fastMs: 1500,
    standardMs: 5000,
    extendedMs: 30_000,
  },
  maxRetries: 3,
  retryBaseDelayMs: 40,
  circuitBreakerFailureThreshold: 5,
  circuitBreakerResetMs: 30_000,
  featureFlagKey: "r05.f08.embeddable_micro_frontend_exporter",
} as const;

export const CIRCUIT_BREAKER_STATES = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitBreakerState =
  (typeof CIRCUIT_BREAKER_STATES)[keyof typeof CIRCUIT_BREAKER_STATES];

export interface AuthPrincipal {
  readonly tenantId: string;
  readonly actorId: string;
  readonly scopes: readonly string[];
}

export interface TelemetryEvent {
  readonly specversion: "1.0";
  readonly type: typeof R05_F08_METADATA.eventType;
  readonly source: typeof R05_F08_METADATA.endpoint;
  readonly owner: typeof R05_F08_METADATA.owner;
  readonly feature: typeof R05_F08_METADATA.featureId;
  readonly id: string;
  readonly time: string;
  readonly traceId: string;
  readonly correlationId: string;
  readonly tenantId: string;
  readonly action: string;
  readonly status: string;
  readonly durationMs: number;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface StructuredLogEntry {
  readonly level: "info" | "warn" | "error";
  readonly timestamp: string;
  readonly service: "r05-f08-embeddable-exporter";
  readonly owner: typeof R05_F08_METADATA.owner;
  readonly traceId: string;
  readonly correlationId: string;
  readonly tenantId: string;
  readonly message: string;
  readonly fields?: Readonly<Record<string, unknown>>;
}

export type ProviderDispatchFn = (
  spec: IsolateExportSpec,
  context: ExportExecutionContext
) => Promise<EmbeddableExportResult>;

export interface EmbeddableExporterAdapterOptions {
  readonly service?: EmbeddableMicroFrontendExporterService;
  readonly providerDispatch?: ProviderDispatchFn;
  readonly timeouts?: {
    readonly fastMs?: number;
    readonly standardMs?: number;
    readonly extendedMs?: number;
  };
  readonly maxRetries?: number;
  readonly retryBaseDelayMs?: number;
  readonly circuitBreakerFailureThreshold?: number;
  readonly circuitBreakerResetMs?: number;
  readonly isFeatureEnabled?: (flagKey: string, tenantId: string) => boolean;
  readonly onTelemetry?: (event: TelemetryEvent) => void;
  readonly onLog?: (entry: StructuredLogEntry) => void;
  readonly nowMs?: () => number;
  readonly randomFn?: () => number;
}

export interface CircuitBreakerSnapshot {
  readonly state: CircuitBreakerState;
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
  readonly resetAfterMs: number;
}

export const buildErrorEnvelope = (params: {
  readonly code: ExporterErrorCode;
  readonly message: string;
  readonly status: number;
  readonly retryable: boolean;
  readonly traceId: string;
  readonly correlationId: string;
  readonly details?: Readonly<Record<string, unknown>>;
}): ExporterErrorEnvelope => {
  return {
    error: {
      code: params.code,
      message: params.message,
      status: params.status,
      retryable: params.retryable,
      traceId: params.traceId,
      correlationId: params.correlationId,
      ...(params.details !== undefined ? { details: params.details } : {}),
    },
  };
};

const sleepMs = (ms: number): Promise<void> => {
  if (ms <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const withTimeout = async <T>(
  work: () => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerId = setTimeout(() => {
      reject(
        new ExporterDomainError(
          EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
          `Isolate export timed out after ${timeoutMs}ms.`,
          503,
          true,
          { timeoutMs }
        )
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([work(), timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
};

export class EmbeddableExporterAdapter {
  private readonly service: EmbeddableMicroFrontendExporterService;
  private readonly providerDispatch?: ProviderDispatchFn;
  private readonly timeouts: {
    readonly fastMs: number;
    readonly standardMs: number;
    readonly extendedMs: number;
  };
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly circuitBreakerFailureThreshold: number;
  private readonly circuitBreakerResetMs: number;
  private readonly isFeatureEnabledFn: (
    flagKey: string,
    tenantId: string
  ) => boolean;
  private readonly onTelemetry?: (event: TelemetryEvent) => void;
  private readonly onLog?: (entry: StructuredLogEntry) => void;
  private readonly nowMs: () => number;
  private readonly randomFn: () => number;

  private circuitState: CircuitBreakerState = CIRCUIT_BREAKER_STATES.CLOSED;
  private consecutiveFailures = 0;
  private circuitOpenedAtMs: number | null = null;

  public constructor(options: EmbeddableExporterAdapterOptions = {}) {
    this.service =
      options.service ?? new EmbeddableMicroFrontendExporterService();
    this.providerDispatch = options.providerDispatch;
    this.timeouts = {
      fastMs: options.timeouts?.fastMs ?? RESILIENCE_DEFAULTS.timeouts.fastMs,
      standardMs:
        options.timeouts?.standardMs ?? RESILIENCE_DEFAULTS.timeouts.standardMs,
      extendedMs:
        options.timeouts?.extendedMs ?? RESILIENCE_DEFAULTS.timeouts.extendedMs,
    };
    this.maxRetries = options.maxRetries ?? RESILIENCE_DEFAULTS.maxRetries;
    this.retryBaseDelayMs =
      options.retryBaseDelayMs ?? RESILIENCE_DEFAULTS.retryBaseDelayMs;
    this.circuitBreakerFailureThreshold =
      options.circuitBreakerFailureThreshold ??
      RESILIENCE_DEFAULTS.circuitBreakerFailureThreshold;
    this.circuitBreakerResetMs =
      options.circuitBreakerResetMs ??
      RESILIENCE_DEFAULTS.circuitBreakerResetMs;
    this.isFeatureEnabledFn = options.isFeatureEnabled ?? (() => true);
    this.onTelemetry = options.onTelemetry;
    this.onLog = options.onLog;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.randomFn = options.randomFn ?? (() => Math.random());
  }

  public getService(): EmbeddableMicroFrontendExporterService {
    return this.service;
  }

  public getCircuitBreakerSnapshot(): CircuitBreakerSnapshot {
    this.refreshCircuitState();
    return {
      state: this.circuitState,
      consecutiveFailures: this.consecutiveFailures,
      openedAtMs: this.circuitOpenedAtMs,
      resetAfterMs: this.circuitBreakerResetMs,
    };
  }

  private refreshCircuitState(): void {
    if (
      this.circuitState === CIRCUIT_BREAKER_STATES.OPEN &&
      this.circuitOpenedAtMs !== null
    ) {
      const elapsed = this.nowMs() - this.circuitOpenedAtMs;
      if (elapsed >= this.circuitBreakerResetMs) {
        this.circuitState = CIRCUIT_BREAKER_STATES.HALF_OPEN;
      }
    }
  }

  private recordCircuitSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitOpenedAtMs = null;
    this.circuitState = CIRCUIT_BREAKER_STATES.CLOSED;
  }

  private recordCircuitFailure(): void {
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures >= this.circuitBreakerFailureThreshold) {
      this.circuitState = CIRCUIT_BREAKER_STATES.OPEN;
      this.circuitOpenedAtMs = this.nowMs();
    }
  }

  public emitLog(
    entry: Omit<StructuredLogEntry, "timestamp" | "service" | "owner">
  ): void {
    if (this.onLog === undefined) {
      return;
    }
    this.onLog({
      ...entry,
      timestamp: new Date(this.nowMs()).toISOString(),
      service: "r05-f08-embeddable-exporter",
      owner: R05_F08_METADATA.owner,
    });
  }

  public emitTelemetry(params: {
    readonly traceId: string;
    readonly correlationId: string;
    readonly tenantId: string;
    readonly action: string;
    readonly status: string;
    readonly durationMs: number;
    readonly data: Readonly<Record<string, unknown>>;
  }): void {
    if (this.onTelemetry === undefined) {
      return;
    }
    this.onTelemetry({
      specversion: "1.0",
      type: R05_F08_METADATA.eventType,
      source: R05_F08_METADATA.endpoint,
      owner: R05_F08_METADATA.owner,
      feature: R05_F08_METADATA.featureId,
      id: randomUUID(),
      time: new Date(this.nowMs()).toISOString(),
      traceId: params.traceId,
      correlationId: params.correlationId,
      tenantId: params.tenantId,
      action: params.action,
      status: params.status,
      durationMs: params.durationMs,
      data: params.data,
    });
  }

  public assertFeatureEnabled(tenantId: string): void {
    const enabled = this.isFeatureEnabledFn(
      RESILIENCE_DEFAULTS.featureFlagKey,
      tenantId
    );
    if (!enabled) {
      throw new ExporterDomainError(
        EXPORTER_ERROR_CODES.FEATURE_DISABLED,
        `Feature '${R05_F08_METADATA.featureId}' is disabled for tenant '${tenantId}'.`,
        503,
        false,
        { flagKey: RESILIENCE_DEFAULTS.featureFlagKey }
      );
    }
  }

  public assertTenantAccess(
    principal: AuthPrincipal,
    targetTenantId: string,
    requiredScope: string
  ): void {
    if (
      principal.tenantId.trim().length === 0 ||
      principal.tenantId !== targetTenantId
    ) {
      throw new ExporterDomainError(
        EXPORTER_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        "Cross-tenant access denied by OWN-13 ReBAC guard.",
        403,
        false,
        {
          actorTenantId: principal.tenantId,
          targetTenantId,
        }
      );
    }
    if (
      principal.scopes.length > 0 &&
      !principal.scopes.includes(requiredScope) &&
      !principal.scopes.includes("embeddable:export:*")
    ) {
      throw new ExporterDomainError(
        EXPORTER_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        `Missing required scope '${requiredScope}'.`,
        403,
        false,
        { requiredScope }
      );
    }
  }

  private resolveTimeoutMs(tier: "fast" | "standard" | "extended"): number {
    if (tier === "fast") {
      return this.timeouts.fastMs;
    }
    if (tier === "extended") {
      return this.timeouts.extendedMs;
    }
    return this.timeouts.standardMs;
  }

  public async exportWithResilience(params: {
    readonly principal: AuthPrincipal;
    readonly spec: IsolateExportSpec;
    readonly idempotencyKey: string;
    readonly traceId: string;
    readonly correlationId: string;
    readonly timeoutTier?: "fast" | "standard" | "extended";
    readonly onLifecycleEvent?: (entry: IsolateLifecycleTraceEntry) => void;
  }): Promise<EmbeddableExportResult> {
    const startMs = performance.now();
    this.assertTenantAccess(
      params.principal,
      params.spec.tenantId,
      "embeddable:export:write"
    );
    this.assertFeatureEnabled(params.spec.tenantId);

    const context: ExportExecutionContext = {
      idempotencyKey: params.idempotencyKey,
      traceId: params.traceId,
      correlationId: params.correlationId,
      onLifecycleEvent: params.onLifecycleEvent,
    };

    this.refreshCircuitState();
    if (this.circuitState === CIRCUIT_BREAKER_STATES.OPEN) {
      if (params.spec.allowOfflineFallback === true) {
        const fallback = this.service.exportOfflineFallback(
          params.spec,
          context,
          "circuit_breaker_open_offline_fallback"
        );
        const durationMs = Number((performance.now() - startMs).toFixed(3));
        this.emitLog({
          level: "warn",
          traceId: params.traceId,
          correlationId: params.correlationId,
          tenantId: params.spec.tenantId,
          message:
            "Circuit breaker open; served deterministic offline fallback.",
          fields: { recordId: fallback.record.id, durationMs },
        });
        this.emitTelemetry({
          traceId: params.traceId,
          correlationId: params.correlationId,
          tenantId: params.spec.tenantId,
          action: "export.offline_fallback",
          status: fallback.record.status,
          durationMs,
          data: {
            recordId: fallback.record.id,
            contentHash: fallback.manifest.contentHash,
            circuitState: this.circuitState,
          },
        });
        return fallback;
      }

      throw new ExporterDomainError(
        EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
        "Embeddable exporter provider circuit breaker is OPEN.",
        503,
        true,
        {
          circuitState: this.circuitState,
          consecutiveFailures: this.consecutiveFailures,
          resetAfterMs: this.circuitBreakerResetMs,
        }
      );
    }

    const timeoutMs = this.resolveTimeoutMs(params.timeoutTier ?? "standard");
    let lastError: unknown;
    const totalAttempts = this.maxRetries + 1;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        const result = await withTimeout(() => {
          if (this.providerDispatch !== undefined) {
            return this.providerDispatch(params.spec, context);
          }
          return this.service.executeExport(params.spec, context);
        }, timeoutMs);

        this.recordCircuitSuccess();
        const durationMs = Number((performance.now() - startMs).toFixed(3));
        this.emitLog({
          level: "info",
          traceId: params.traceId,
          correlationId: params.correlationId,
          tenantId: params.spec.tenantId,
          message: "Embeddable micro-frontend export completed.",
          fields: {
            recordId: result.record.id,
            status: result.record.status,
            coldStartMs: result.coldStartMs,
            idempotentReplay: result.idempotentReplay,
            quarantined: result.quarantined,
            attempts: attempt + 1,
          },
        });
        this.emitTelemetry({
          traceId: params.traceId,
          correlationId: params.correlationId,
          tenantId: params.spec.tenantId,
          action: "export.execute",
          status: result.record.status,
          durationMs,
          data: {
            recordId: result.record.id,
            contentHash: result.manifest.contentHash,
            abiVersion: result.manifest.abiVersion,
            coldStartMs: result.coldStartMs,
            quarantined: result.quarantined,
            idempotentReplay: result.idempotentReplay,
          },
        });
        return result;
      } catch (caughtError: unknown) {
        lastError = caughtError;
        const isRetryable =
          caughtError instanceof ExporterDomainError
            ? caughtError.retryable
            : true;

        if (!isRetryable) {
          throw caughtError;
        }

        if (attempt < this.maxRetries) {
          const exponential = this.retryBaseDelayMs * 2 ** attempt;
          const jitter = Math.floor(
            this.randomFn() * Math.max(1, exponential * 0.5)
          );
          await sleepMs(exponential + jitter);
        }
      }
    }

    this.recordCircuitFailure();

    if (params.spec.allowOfflineFallback === true) {
      const fallback = this.service.exportOfflineFallback(
        params.spec,
        context,
        "retries_exhausted_offline_fallback"
      );
      const durationMs = Number((performance.now() - startMs).toFixed(3));
      this.emitLog({
        level: "warn",
        traceId: params.traceId,
        correlationId: params.correlationId,
        tenantId: params.spec.tenantId,
        message:
          "Provider retries exhausted; served deterministic offline fallback.",
        fields: { recordId: fallback.record.id, durationMs },
      });
      this.emitTelemetry({
        traceId: params.traceId,
        correlationId: params.correlationId,
        tenantId: params.spec.tenantId,
        action: "export.offline_fallback",
        status: fallback.record.status,
        durationMs,
        data: {
          recordId: fallback.record.id,
          contentHash: fallback.manifest.contentHash,
        },
      });
      return fallback;
    }

    if (lastError instanceof ExporterDomainError) {
      throw lastError;
    }
    throw new ExporterDomainError(
      EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
      lastError instanceof Error
        ? lastError.message
        : "Embeddable exporter provider unavailable.",
      503,
      true
    );
  }

  public getRecordForTenant(params: {
    readonly principal: AuthPrincipal;
    readonly recordId: string;
    readonly requestedTenantId?: string;
    readonly verifyChecksum?: boolean;
  }): {
    readonly record: PersistedF08StateRecord;
    readonly checksumVerification?: {
      readonly valid: boolean;
      readonly transitionsChecked: number;
    };
  } {
    const targetTenantId =
      params.requestedTenantId ?? params.principal.tenantId;
    this.assertTenantAccess(
      params.principal,
      targetTenantId,
      "embeddable:export:read"
    );
    this.assertFeatureEnabled(params.principal.tenantId);

    const record = this.service.getRecordById(
      params.principal.tenantId,
      params.recordId
    );
    if (record === undefined) {
      throw new ExporterDomainError(
        EXPORTER_ERROR_CODES.RECORD_NOT_FOUND,
        `Export record '${params.recordId}' not found for tenant.`,
        404,
        false,
        { recordId: params.recordId }
      );
    }

    const checksumVerification =
      params.verifyChecksum === true
        ? this.service.verifyStateChecksumChain(
            params.principal.tenantId,
            params.recordId
          )
        : undefined;

    return {
      record,
      ...(checksumVerification !== undefined ? { checksumVerification } : {}),
    };
  }
}

export const createEmbeddableExporterAdapter = (
  options: EmbeddableExporterAdapterOptions = {}
): EmbeddableExporterAdapter => {
  return new EmbeddableExporterAdapter(options);
};

const extractPrincipalFromRequest = (request: Request): AuthPrincipal => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "anonymous";
  const rawScopes = request.headers.get("x-scopes");
  const scopes =
    rawScopes !== null && rawScopes.trim().length > 0
      ? rawScopes
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : ["embeddable:export:read", "embeddable:export:write"];
  return { tenantId, actorId, scopes };
};

const buildBaseHeaders = (
  traceId: string,
  correlationId: string,
  contentType: string
): Headers => {
  const headers = new Headers();
  headers.set("content-type", contentType);
  headers.set("x-trace-id", traceId);
  headers.set("x-correlation-id", correlationId);
  headers.set("x-owner", R05_F08_METADATA.owner);
  headers.set("x-feature", R05_F08_METADATA.featureId);
  return headers;
};

const createJsonResponse = (
  body: unknown,
  status: number,
  traceId: string,
  correlationId: string
): Response => {
  const headers = buildBaseHeaders(
    traceId,
    correlationId,
    "application/json; charset=utf-8"
  );
  return new Response(JSON.stringify(body), { status, headers });
};

const createErrorResponse = (
  error: unknown,
  traceId: string,
  correlationId: string
): Response => {
  if (error instanceof ExporterDomainError) {
    return createJsonResponse(
      buildErrorEnvelope({
        code: error.code,
        message: error.message,
        status: error.status,
        retryable: error.retryable,
        traceId,
        correlationId,
        details: error.details,
      }),
      error.status,
      traceId,
      correlationId
    );
  }
  return createJsonResponse(
    buildErrorEnvelope({
      code: EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
      message:
        error instanceof Error ? error.message : "Unexpected internal error.",
      status: 503,
      retryable: true,
      traceId,
      correlationId,
    }),
    503,
    traceId,
    correlationId
  );
};

const formatSseFrame = (eventName: string, data: unknown): string => {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
};

const isSseRequested = (request: Request, url: URL): boolean => {
  const accept = request.headers.get("accept") ?? "";
  return (
    accept.includes("text/event-stream") ||
    url.searchParams.get("stream") === "1"
  );
};

const parseTimeoutTier = (
  raw: string | null
): "fast" | "standard" | "extended" => {
  if (raw === "fast" || raw === "extended") {
    return raw;
  }
  return "standard";
};

export const handleEmbeddableExporterHttpRequest = async (
  request: Request,
  adapter: EmbeddableExporterAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const traceId = request.headers.get("x-trace-id")?.trim() || randomUUID();
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || randomUUID();
  const principal = extractPrincipalFromRequest(request);

  if (principal.tenantId.length === 0) {
    return createJsonResponse(
      buildErrorEnvelope({
        code: EXPORTER_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        message: "Missing required 'x-tenant-id' header.",
        status: 403,
        retryable: false,
        traceId,
        correlationId,
      }),
      403,
      traceId,
      correlationId
    );
  }

  if (request.method === "GET") {
    try {
      const requestedTenantId =
        url.searchParams.get("tenantId")?.trim() || undefined;
      const recordId = url.searchParams.get("id")?.trim() || undefined;
      const verifyChecksum = url.searchParams.get("verifyChecksum") === "1";

      if (recordId !== undefined) {
        const fetched = adapter.getRecordForTenant({
          principal,
          recordId,
          requestedTenantId,
          verifyChecksum,
        });
        return createJsonResponse(
          {
            ...fetched,
            traceId,
            correlationId,
          },
          200,
          traceId,
          correlationId
        );
      }

      const targetTenant = requestedTenantId ?? principal.tenantId;
      adapter.assertTenantAccess(
        principal,
        targetTenant,
        "embeddable:export:read"
      );
      adapter.assertFeatureEnabled(principal.tenantId);

      const records = adapter
        .getService()
        .listTenantRecords(principal.tenantId);
      const limitRaw = url.searchParams.get("limit");
      const parsedLimit =
        limitRaw !== null ? parseInt(limitRaw, 10) : records.length;
      const safeLimit =
        Number.isInteger(parsedLimit) && parsedLimit > 0
          ? Math.min(parsedLimit, records.length)
          : records.length;
      const sliced = records.slice(0, safeLimit);

      if (isSseRequested(request, url)) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              encoder.encode(
                formatSseFrame("snapshot", {
                  owner: R05_F08_METADATA.owner,
                  feature: R05_F08_METADATA.featureId,
                  count: sliced.length,
                  records: sliced,
                  circuitBreaker: adapter.getCircuitBreakerSnapshot(),
                  traceId,
                  correlationId,
                })
              )
            );
            controller.enqueue(
              encoder.encode(formatSseFrame("complete", { done: true }))
            );
            controller.close();
          },
        });
        const headers = buildBaseHeaders(
          traceId,
          correlationId,
          "text/event-stream; charset=utf-8"
        );
        headers.set("cache-control", "no-cache");
        headers.set("connection", "keep-alive");
        return new Response(stream, { status: 200, headers });
      }

      return createJsonResponse(
        {
          owner: R05_F08_METADATA.owner,
          feature: R05_F08_METADATA.featureId,
          endpoint: R05_F08_METADATA.endpoint,
          circuitBreaker: adapter.getCircuitBreakerSnapshot(),
          records: sliced,
          traceId,
          correlationId,
        },
        200,
        traceId,
        correlationId
      );
    } catch (caughtError: unknown) {
      return createErrorResponse(caughtError, traceId, correlationId);
    }
  }

  if (request.method === "POST") {
    const rawBody = await request.text();
    const sizeCheck = checkPayloadByteLimit(rawBody);
    if (!sizeCheck.ok) {
      return createJsonResponse(
        buildErrorEnvelope({
          code: sizeCheck.code,
          message: sizeCheck.message,
          status: sizeCheck.status,
          retryable: false,
          traceId,
          correlationId,
          details: sizeCheck.details,
        }),
        sizeCheck.status,
        traceId,
        correlationId
      );
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      return createJsonResponse(
        buildErrorEnvelope({
          code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
          message: "Request body must be valid JSON.",
          status: 400,
          retryable: false,
          traceId,
          correlationId,
        }),
        400,
        traceId,
        correlationId
      );
    }

    const validated = validateIsolateExportSpec(parsedBody, rawBody);
    if (!validated.ok) {
      return createJsonResponse(
        buildErrorEnvelope({
          code: validated.code,
          message: validated.message,
          status: validated.status,
          retryable: false,
          traceId,
          correlationId,
          details: validated.details,
        }),
        validated.status,
        traceId,
        correlationId
      );
    }

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      validated.value.idempotencyKey ||
      randomUUID();
    const timeoutTier = parseTimeoutTier(url.searchParams.get("timeoutTier"));

    if (isSseRequested(request, url)) {
      const collectedLifecycle: IsolateLifecycleTraceEntry[] = [];
      try {
        const result = await adapter.exportWithResilience({
          principal,
          spec: validated.value,
          idempotencyKey,
          traceId,
          correlationId,
          timeoutTier,
          onLifecycleEvent: (entry) => {
            collectedLifecycle.push(entry);
          },
        });

        const encoder = new TextEncoder();
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const eventsToEmit =
              collectedLifecycle.length > 0
                ? collectedLifecycle
                : result.lifecycleTrace;
            for (const hookEntry of eventsToEmit) {
              controller.enqueue(
                encoder.encode(formatSseFrame("lifecycle", hookEntry))
              );
            }
            controller.enqueue(
              encoder.encode(formatSseFrame("manifest", result.manifest))
            );
            controller.enqueue(
              encoder.encode(formatSseFrame("complete", result))
            );
            controller.close();
          },
        });
        const headers = buildBaseHeaders(
          traceId,
          correlationId,
          "text/event-stream; charset=utf-8"
        );
        headers.set("cache-control", "no-cache");
        headers.set("connection", "keep-alive");
        return new Response(stream, { status: 200, headers });
      } catch (caughtError: unknown) {
        return createErrorResponse(caughtError, traceId, correlationId);
      }
    }

    try {
      const result = await adapter.exportWithResilience({
        principal,
        spec: validated.value,
        idempotencyKey,
        traceId,
        correlationId,
        timeoutTier,
      });
      const status = result.idempotentReplay ? 200 : 201;
      return createJsonResponse(result, status, traceId, correlationId);
    } catch (caughtError: unknown) {
      return createErrorResponse(caughtError, traceId, correlationId);
    }
  }

  return createJsonResponse(
    buildErrorEnvelope({
      code: EXPORTER_ERROR_CODES.METHOD_NOT_ALLOWED,
      message: `HTTP method '${request.method}' is not supported.`,
      status: 405,
      retryable: false,
      traceId,
      correlationId,
    }),
    405,
    traceId,
    correlationId
  );
};

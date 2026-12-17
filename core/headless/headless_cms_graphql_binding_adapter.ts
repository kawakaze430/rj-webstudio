import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  F04_ERROR_CODES,
  R05_F04_METADATA,
  validateHeadlessCmsBindingRequest,
} from "./headless_cms_graphql_binding_schema";
import type {
  F04ErrorCode,
  HeadlessCmsBindingPayload,
  HeadlessCmsBindingRequest,
  PersistedF04StateRecord,
} from "./headless_cms_graphql_binding_schema";
import { HeadlessCmsGraphQlBindingService } from "./headless_cms_graphql_binding_service";

export const F04_FEATURE_FLAG = "r05.f04.headless_cms_graphql_binding" as const;

export const F04_REQUIRED_SCOPES = {
  READ: "headless_cms:read",
  WRITE: "headless_cms:write",
} as const;

export const F04_DEFAULT_TIMEOUTS_MS = {
  connectMs: 1500,
  readMs: 5000,
  overallMs: 30000,
} as const;

export const F04_DEFAULT_CIRCUIT_BREAKER = {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
} as const;

export const F04_DEFAULT_RETRY = {
  maxRetries: 3,
  baseDelayMs: 25,
  maxDelayMs: 250,
} as const;

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";
export type FallbackMode = "degrade" | "strict";

export interface AuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly scopes: readonly string[];
}

export interface TraceContext {
  readonly correlationId: string;
  readonly traceId: string;
}

export interface StructuredTelemetryEvent {
  readonly timestamp: string;
  readonly level: "info" | "warn" | "error";
  readonly event: string;
  readonly featureId: typeof R05_F04_METADATA.featureId;
  readonly owner: typeof R05_F04_METADATA.owner;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly statusCode: number;
  readonly latencyMs: number;
  readonly details: Readonly<Record<string, unknown>>;
}

export interface HeadlessCmsErrorEnvelope {
  readonly error: {
    readonly code: F04ErrorCode;
    readonly message: string;
    readonly correlationId: string;
    readonly traceId: string;
    readonly owner: typeof R05_F04_METADATA.owner;
    readonly featureId: typeof R05_F04_METADATA.featureId;
    readonly details?: readonly string[];
  };
}

export interface CircuitBreakerSnapshot {
  readonly state: CircuitBreakerState;
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
}

export interface HeadlessCmsAdapterConfig {
  readonly service?: HeadlessCmsGraphQlBindingService;
  readonly timeoutsMs?: {
    readonly connectMs?: number;
    readonly readMs?: number;
    readonly overallMs?: number;
  };
  readonly retry?: {
    readonly maxRetries?: number;
    readonly baseDelayMs?: number;
    readonly maxDelayMs?: number;
  };
  readonly circuitBreaker?: {
    readonly failureThreshold?: number;
    readonly resetTimeoutMs?: number;
  };
  readonly fallbackMode?: FallbackMode;
  readonly isFeatureEnabled?: (flag: string, tenantId: string) => boolean;
  readonly telemetrySink?: (entry: StructuredTelemetryEvent) => void;
  readonly nowMs?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

export type AdapterResult<T> =
  | {
      readonly ok: true;
      readonly statusCode: number;
      readonly data: T;
      readonly trace: TraceContext;
    }
  | {
      readonly ok: false;
      readonly statusCode: number;
      readonly envelope: HeadlessCmsErrorEnvelope;
      readonly trace: TraceContext;
    };

const defaultSleep = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const defaultTelemetrySink = (entry: StructuredTelemetryEvent): void => {
  const serialized = JSON.stringify(entry);
  if (entry.level === "error") {
    console.error(serialized);
  } else if (entry.level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
};

export class HeadlessCmsGraphQlBindingAdapter {
  private readonly service: HeadlessCmsGraphQlBindingService;
  private readonly connectTimeoutMs: number;
  private readonly readTimeoutMs: number;
  private readonly overallTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly fallbackMode: FallbackMode;
  private readonly isFeatureEnabled: (
    flag: string,
    tenantId: string
  ) => boolean;
  private readonly telemetrySink: (entry: StructuredTelemetryEvent) => void;
  private readonly nowMs: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;

  private circuitState: CircuitBreakerState;
  private consecutiveFailures: number;
  private openedAtMs: number | null;

  constructor(config: HeadlessCmsAdapterConfig = {}) {
    this.service = config.service ?? new HeadlessCmsGraphQlBindingService();
    this.connectTimeoutMs =
      config.timeoutsMs?.connectMs ?? F04_DEFAULT_TIMEOUTS_MS.connectMs;
    this.readTimeoutMs =
      config.timeoutsMs?.readMs ?? F04_DEFAULT_TIMEOUTS_MS.readMs;
    this.overallTimeoutMs =
      config.timeoutsMs?.overallMs ?? F04_DEFAULT_TIMEOUTS_MS.overallMs;
    this.maxRetries = config.retry?.maxRetries ?? F04_DEFAULT_RETRY.maxRetries;
    this.baseDelayMs =
      config.retry?.baseDelayMs ?? F04_DEFAULT_RETRY.baseDelayMs;
    this.maxDelayMs = config.retry?.maxDelayMs ?? F04_DEFAULT_RETRY.maxDelayMs;
    this.failureThreshold =
      config.circuitBreaker?.failureThreshold ??
      F04_DEFAULT_CIRCUIT_BREAKER.failureThreshold;
    this.resetTimeoutMs =
      config.circuitBreaker?.resetTimeoutMs ??
      F04_DEFAULT_CIRCUIT_BREAKER.resetTimeoutMs;
    this.fallbackMode = config.fallbackMode ?? "degrade";
    this.isFeatureEnabled = config.isFeatureEnabled ?? (() => true);
    this.telemetrySink = config.telemetrySink ?? defaultTelemetrySink;
    this.nowMs = config.nowMs ?? (() => Date.now());
    this.sleep = config.sleep ?? defaultSleep;
    this.random = config.random ?? (() => Math.random());

    this.circuitState = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  public getService(): HeadlessCmsGraphQlBindingService {
    return this.service;
  }

  public getCircuitBreakerSnapshot(): CircuitBreakerSnapshot {
    this.refreshCircuitState();
    return {
      state: this.circuitState,
      consecutiveFailures: this.consecutiveFailures,
      openedAtMs: this.openedAtMs,
      failureThreshold: this.failureThreshold,
      resetTimeoutMs: this.resetTimeoutMs,
    };
  }

  private refreshCircuitState(): void {
    if (this.circuitState === "OPEN" && this.openedAtMs !== null) {
      const elapsed = this.nowMs() - this.openedAtMs;
      if (elapsed >= this.resetTimeoutMs) {
        this.circuitState = "HALF_OPEN";
      }
    }
  }

  private recordCircuitSuccess(): void {
    this.consecutiveFailures = 0;
    this.circuitState = "CLOSED";
    this.openedAtMs = null;
  }

  private recordCircuitFailure(): void {
    this.consecutiveFailures += 1;
    if (
      this.circuitState === "HALF_OPEN" ||
      this.consecutiveFailures >= this.failureThreshold
    ) {
      this.circuitState = "OPEN";
      this.openedAtMs = this.nowMs();
    }
  }

  private buildErrorEnvelope(
    code: F04ErrorCode,
    message: string,
    trace: TraceContext,
    details?: readonly string[]
  ): HeadlessCmsErrorEnvelope {
    return {
      error: {
        code,
        message,
        correlationId: trace.correlationId,
        traceId: trace.traceId,
        owner: R05_F04_METADATA.owner,
        featureId: R05_F04_METADATA.featureId,
        details,
      },
    };
  }

  private emitTelemetry(input: {
    readonly level: "info" | "warn" | "error";
    readonly event: string;
    readonly tenantId: string;
    readonly trace: TraceContext;
    readonly statusCode: number;
    readonly latencyMs: number;
    readonly details: Readonly<Record<string, unknown>>;
  }): void {
    this.telemetrySink({
      timestamp: new Date(this.nowMs()).toISOString(),
      level: input.level,
      event: input.event,
      featureId: R05_F04_METADATA.featureId,
      owner: R05_F04_METADATA.owner,
      tenantId: input.tenantId,
      correlationId: input.trace.correlationId,
      traceId: input.trace.traceId,
      statusCode: input.statusCode,
      latencyMs: Number(input.latencyMs.toFixed(3)),
      details: input.details,
    });
  }

  private authorizeTenantScope(
    auth: AuthContext,
    targetTenantId: string,
    requiredScope: string,
    trace: TraceContext,
    startedAt: number
  ): AdapterResult<never> | null {
    if (auth.tenantId.trim().length === 0 || auth.tenantId !== targetTenantId) {
      this.emitTelemetry({
        level: "warn",
        event: "r05.f04.authz.denied",
        tenantId: auth.tenantId || "unknown",
        trace,
        statusCode: 403,
        latencyMs: performance.now() - startedAt,
        details: {
          reason: "tenant_mismatch",
          targetTenantId,
          actorId: auth.actorId,
        },
      });
      return {
        ok: false,
        statusCode: 403,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Cross-tenant access is forbidden by ReBAC policy.",
          trace
        ),
        trace,
      };
    }

    if (!auth.scopes.includes(requiredScope)) {
      this.emitTelemetry({
        level: "warn",
        event: "r05.f04.authz.denied",
        tenantId: auth.tenantId,
        trace,
        statusCode: 403,
        latencyMs: performance.now() - startedAt,
        details: {
          reason: "missing_scope",
          requiredScope,
          actorId: auth.actorId,
        },
      });
      return {
        ok: false,
        statusCode: 403,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          `Missing required scope "${requiredScope}".`,
          trace
        ),
        trace,
      };
    }

    return null;
  }

  private async runWithTimeout<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error(`Operation timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
      });
      return await Promise.race([operation(controller.signal), timeoutPromise]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }

  public async bindSchema(
    rawBody: unknown,
    auth: AuthContext,
    trace: TraceContext,
    options: { readonly fallbackModeOverride?: FallbackMode } = {}
  ): Promise<AdapterResult<HeadlessCmsBindingPayload>> {
    const startedAt = performance.now();

    const validation = validateHeadlessCmsBindingRequest(rawBody);
    if (!validation.ok) {
      const statusCode =
        validation.code === F04_ERROR_CODES.SSRF_BLOCKED ? 400 : 400;
      this.emitTelemetry({
        level: "warn",
        event: "r05.f04.validation.failed",
        tenantId: auth.tenantId || "unknown",
        trace,
        statusCode,
        latencyMs: performance.now() - startedAt,
        details: { code: validation.code, details: validation.details },
      });
      return {
        ok: false,
        statusCode,
        envelope: this.buildErrorEnvelope(
          validation.code,
          validation.message,
          trace,
          validation.details
        ),
        trace,
      };
    }

    const request: HeadlessCmsBindingRequest = validation.value;

    const authFailure = this.authorizeTenantScope(
      auth,
      request.tenantId,
      F04_REQUIRED_SCOPES.WRITE,
      trace,
      startedAt
    );
    if (authFailure !== null) {
      return authFailure;
    }

    if (!this.isFeatureEnabled(F04_FEATURE_FLAG, request.tenantId)) {
      this.emitTelemetry({
        level: "warn",
        event: "r05.f04.feature_flag.disabled",
        tenantId: request.tenantId,
        trace,
        statusCode: 503,
        latencyMs: performance.now() - startedAt,
        details: { flag: F04_FEATURE_FLAG },
      });
      return {
        ok: false,
        statusCode: 503,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FEATURE_DISABLED,
          "Feature R05-F04 is currently disabled for this tenant.",
          trace
        ),
        trace,
      };
    }

    const effectiveFallbackMode =
      options.fallbackModeOverride ?? this.fallbackMode;

    this.refreshCircuitState();

    if (this.circuitState === "OPEN") {
      if (effectiveFallbackMode === "degrade") {
        const degraded = this.service.executeOfflineFallback(request);
        this.emitTelemetry({
          level: "warn",
          event: R05_F04_METADATA.eventType,
          tenantId: request.tenantId,
          trace,
          statusCode: 200,
          latencyMs: performance.now() - startedAt,
          details: {
            mode: "circuit_open_offline_fallback",
            bindingId: degraded.bindingId,
            complianceScore: degraded.compliance.complianceScore,
          },
        });
        return { ok: true, statusCode: 200, data: degraded, trace };
      }

      this.emitTelemetry({
        level: "error",
        event: "r05.f04.circuit_breaker.open",
        tenantId: request.tenantId,
        trace,
        statusCode: 503,
        latencyMs: performance.now() - startedAt,
        details: {
          consecutiveFailures: this.consecutiveFailures,
          resetTimeoutMs: this.resetTimeoutMs,
        },
      });
      return {
        ok: false,
        statusCode: 503,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.PROVIDER_UNAVAILABLE,
          "Headless CMS / R38 provider circuit breaker is open.",
          trace
        ),
        trace,
      };
    }

    const overallDeadline = this.nowMs() + this.overallTimeoutMs;
    const perAttemptTimeoutMs = Math.min(
      this.readTimeoutMs,
      Math.max(this.connectTimeoutMs, 100)
    );
    let lastErrorMessage = "Unknown provider failure";

    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      const remainingOverallMs = overallDeadline - this.nowMs();
      if (remainingOverallMs <= 0) {
        lastErrorMessage = `Overall timeout of ${this.overallTimeoutMs}ms exceeded.`;
        break;
      }

      const attemptTimeout = Math.min(perAttemptTimeoutMs, remainingOverallMs);
      try {
        const payload = await this.runWithTimeout(
          (signal) =>
            this.service.executeBinding(request, {
              signal,
              correlationId: trace.correlationId,
            }),
          attemptTimeout
        );
        this.recordCircuitSuccess();
        const statusCode = payload.deduplicated ? 200 : 201;
        this.emitTelemetry({
          level: "info",
          event: R05_F04_METADATA.eventType,
          tenantId: request.tenantId,
          trace,
          statusCode,
          latencyMs: performance.now() - startedAt,
          details: {
            bindingId: payload.bindingId,
            executionMode: payload.executionMode,
            deduplicated: payload.deduplicated,
            complianceScore: payload.compliance.complianceScore,
            auditChecksum: payload.auditChecksum,
          },
        });
        return { ok: true, statusCode, data: payload, trace };
      } catch (error: unknown) {
        lastErrorMessage =
          error instanceof Error ? error.message : String(error);
        this.recordCircuitFailure();
        if (
          (this.circuitState as string) === "OPEN" ||
          attempt >= this.maxRetries
        ) {
          break;
        }
        const expDelay = Math.min(
          this.maxDelayMs,
          this.baseDelayMs * Math.pow(2, attempt)
        );
        const jitter = Math.floor(this.random() * Math.max(1, expDelay * 0.5));
        await this.sleep(expDelay + jitter);
      }
    }

    if (effectiveFallbackMode === "degrade") {
      const fallbackPayload = this.service.executeOfflineFallback(request);
      this.emitTelemetry({
        level: "warn",
        event: R05_F04_METADATA.eventType,
        tenantId: request.tenantId,
        trace,
        statusCode: 200,
        latencyMs: performance.now() - startedAt,
        details: {
          mode: "degraded_offline_fallback",
          reason: lastErrorMessage,
          bindingId: fallbackPayload.bindingId,
          complianceScore: fallbackPayload.compliance.complianceScore,
        },
      });
      return { ok: true, statusCode: 200, data: fallbackPayload, trace };
    }

    this.emitTelemetry({
      level: "error",
      event: "r05.f04.provider.unavailable",
      tenantId: request.tenantId,
      trace,
      statusCode: 503,
      latencyMs: performance.now() - startedAt,
      details: {
        reason: lastErrorMessage,
        circuitState: this.circuitState,
        consecutiveFailures: this.consecutiveFailures,
      },
    });
    return {
      ok: false,
      statusCode: 503,
      envelope: this.buildErrorEnvelope(
        F04_ERROR_CODES.PROVIDER_UNAVAILABLE,
        `Upstream provider unavailable: ${lastErrorMessage}`,
        trace
      ),
      trace,
    };
  }

  public getBindingById(
    bindingId: string,
    auth: AuthContext,
    trace: TraceContext
  ): AdapterResult<PersistedF04StateRecord> {
    const startedAt = performance.now();
    if (!auth.scopes.includes(F04_REQUIRED_SCOPES.READ)) {
      return {
        ok: false,
        statusCode: 403,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          `Missing required scope "${F04_REQUIRED_SCOPES.READ}".`,
          trace
        ),
        trace,
      };
    }

    const rawRecord = this.service.getStateRecordByIdRaw(bindingId);
    if (rawRecord === null) {
      return {
        ok: false,
        statusCode: 404,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.NOT_FOUND,
          `Binding record "${bindingId}" was not found.`,
          trace
        ),
        trace,
      };
    }

    if (rawRecord.tenant_id !== auth.tenantId) {
      this.emitTelemetry({
        level: "warn",
        event: "r05.f04.idor.blocked",
        tenantId: auth.tenantId || "unknown",
        trace,
        statusCode: 403,
        latencyMs: performance.now() - startedAt,
        details: { bindingId, actorId: auth.actorId },
      });
      return {
        ok: false,
        statusCode: 403,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Cross-tenant binding access is forbidden.",
          trace
        ),
        trace,
      };
    }

    return { ok: true, statusCode: 200, data: rawRecord, trace };
  }

  public listTenantBindings(
    auth: AuthContext,
    trace: TraceContext
  ): AdapterResult<readonly PersistedF04StateRecord[]> {
    if (!auth.scopes.includes(F04_REQUIRED_SCOPES.READ)) {
      return {
        ok: false,
        statusCode: 403,
        envelope: this.buildErrorEnvelope(
          F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          `Missing required scope "${F04_REQUIRED_SCOPES.READ}".`,
          trace
        ),
        trace,
      };
    }
    const records = this.service.listTenantRecords(auth.tenantId);
    return { ok: true, statusCode: 200, data: records, trace };
  }
}

const extractAuthContext = (request: Request): AuthContext => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "anonymous";
  const rawScopes = request.headers.get("x-scopes") ?? "";
  const scopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  return { tenantId, actorId, scopes };
};

const extractTraceContext = (request: Request): TraceContext => {
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || randomUUID();
  const traceId =
    request.headers.get("x-trace-id")?.trim() ||
    request.headers.get("traceparent")?.trim() ||
    randomUUID();
  return { correlationId, traceId };
};

const buildJsonResponse = (
  body: unknown,
  statusCode: number,
  trace: TraceContext,
  extraHeaders: Readonly<Record<string, string>> = {}
): Response => {
  return new Response(JSON.stringify(body), {
    status: statusCode,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-correlation-id": trace.correlationId,
      "x-trace-id": trace.traceId,
      "x-r05-owner": R05_F04_METADATA.owner,
      ...extraHeaders,
    },
  });
};

const buildSseResponse = (
  payload: HeadlessCmsBindingPayload,
  trace: TraceContext
): Response => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      const bindingEvent = [
        `id: ${payload.bindingId}`,
        `event: ${R05_F04_METADATA.eventType}`,
        `data: ${JSON.stringify(payload)}`,
        "",
        "",
      ].join("\n");
      const doneEvent = [
        `event: done`,
        `data: ${JSON.stringify({ bindingId: payload.bindingId, status: payload.status })}`,
        "",
        "",
      ].join("\n");
      controller.enqueue(encoder.encode(bindingEvent));
      controller.enqueue(encoder.encode(doneEvent));
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-correlation-id": trace.correlationId,
      "x-trace-id": trace.traceId,
      "x-audit-checksum": payload.auditChecksum,
      "x-r05-execution-mode": payload.executionMode,
      "x-r05-owner": R05_F04_METADATA.owner,
    },
  });
};

export const handleHeadlessCmsHttpRequest = async (
  request: Request,
  adapter: HeadlessCmsGraphQlBindingAdapter
): Promise<Response> => {
  const auth = extractAuthContext(request);
  const trace = extractTraceContext(request);
  const method = request.method.toUpperCase();

  if (method === "GET") {
    const url = new URL(request.url);
    const bindingId = url.searchParams.get("id");
    if (bindingId !== null && bindingId.trim().length > 0) {
      const result = adapter.getBindingById(bindingId.trim(), auth, trace);
      if (!result.ok) {
        return buildJsonResponse(result.envelope, result.statusCode, trace);
      }
      return buildJsonResponse(result.data, result.statusCode, trace, {
        "x-audit-checksum": result.data.audit_checksum,
      });
    }

    const listResult = adapter.listTenantBindings(auth, trace);
    if (!listResult.ok) {
      return buildJsonResponse(
        listResult.envelope,
        listResult.statusCode,
        trace
      );
    }
    return buildJsonResponse(
      {
        entity: R05_F04_METADATA.entity,
        tenantId: auth.tenantId,
        records: listResult.data,
      },
      listResult.statusCode,
      trace
    );
  }

  if (method === "POST") {
    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      return buildJsonResponse(
        {
          error: {
            code: F04_ERROR_CODES.INVALID_REQUEST,
            message: "Request body must be valid JSON.",
            correlationId: trace.correlationId,
            traceId: trace.traceId,
            owner: R05_F04_METADATA.owner,
            featureId: R05_F04_METADATA.featureId,
          },
        },
        400,
        trace
      );
    }

    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const enrichedBody =
      typeof parsedBody === "object" &&
      parsedBody !== null &&
      !Array.isArray(parsedBody) &&
      headerIdempotencyKey !== undefined &&
      headerIdempotencyKey.length > 0 &&
      !("idempotencyKey" in parsedBody)
        ? {
            ...(parsedBody as Record<string, unknown>),
            idempotencyKey: headerIdempotencyKey,
          }
        : parsedBody;

    const fallbackHeader = request.headers
      .get("x-r05-fallback-mode")
      ?.trim()
      .toLowerCase();
    const fallbackModeOverride: FallbackMode | undefined =
      fallbackHeader === "strict" || fallbackHeader === "degrade"
        ? fallbackHeader
        : undefined;

    const result = await adapter.bindSchema(enrichedBody, auth, trace, {
      fallbackModeOverride,
    });

    if (!result.ok) {
      return buildJsonResponse(result.envelope, result.statusCode, trace);
    }

    const acceptHeader = request.headers.get("accept") ?? "";
    const bodyRequestsStream =
      typeof enrichedBody === "object" &&
      enrichedBody !== null &&
      !Array.isArray(enrichedBody) &&
      (enrichedBody as Record<string, unknown>)["stream"] === true;

    if (acceptHeader.includes("text/event-stream") || bodyRequestsStream) {
      return buildSseResponse(result.data, trace);
    }

    return buildJsonResponse(result.data, result.statusCode, trace, {
      "x-audit-checksum": result.data.auditChecksum,
      "x-r05-execution-mode": result.data.executionMode,
    });
  }

  return buildJsonResponse(
    {
      error: {
        code: F04_ERROR_CODES.METHOD_NOT_ALLOWED,
        message: `HTTP method "${method}" is not supported.`,
        correlationId: trace.correlationId,
        traceId: trace.traceId,
        owner: R05_F04_METADATA.owner,
        featureId: R05_F04_METADATA.featureId,
      },
    },
    405,
    trace
  );
};

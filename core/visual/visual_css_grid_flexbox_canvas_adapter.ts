/* oxlint-disable unicorn/filename-case */
/**
 * R05-F02 Visual CSS Grid/Flexbox Canvas Adapter & Web Standard HTTP/SSE Handler.
 *
 * AGENTS.md Public REST/SSE Exception:
 * This module implements the versioned public REST + Server-Sent Events (SSE)
 * endpoint `/api/v2/rj_webstudio/visual-css-grid-flexbox-canvas` (Owner: OWN-13).
 * Unlike internal builder mutations routed over tRPC, R05-F02 requires a public
 * REST + SSE transport for zero-copy chunked layout progress streaming
 * (`com.atelier.r05.visual_css_grid_flexbox_canvas.v1`), `Idempotency-Key`
 * header deduplication, and cross-runtime Web Standard Request/Response
 * interoperability.
 */
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  PersistedF02StateRecord,
  VisualCanvasErrorCode,
  VisualCanvasErrorEnvelope,
  VisualCanvasTransformRequest,
  VisualCanvasTransformResult,
} from "./visual_css_grid_flexbox_canvas_schema";
import {
  VISUAL_CANVAS_CONTRACTS,
  VISUAL_CANVAS_ENDPOINT,
  VISUAL_CANVAS_ENTITY,
  VISUAL_CANVAS_ERROR_CODES,
  VISUAL_CANVAS_EVENT_TYPE,
  VISUAL_CANVAS_FEATURE_ID,
  VISUAL_CANVAS_OWNER,
  validatePayloadByteSize,
  validateVisualCanvasRequest,
} from "./visual_css_grid_flexbox_canvas_schema";
import type {
  BackpressureMetrics,
  CacheMetrics,
  VisualCanvasProgressEvent,
  VisualCanvasServiceConfig,
} from "./visual_css_grid_flexbox_canvas_service";
import {
  VisualCanvasServiceError,
  VisualCssGridFlexboxCanvasService,
} from "./visual_css_grid_flexbox_canvas_service";

export const VISUAL_CANVAS_TIMEOUTS_MS = {
  CONNECT: 1500,
  REQUEST: 5000,
  STREAM: 30000,
} as const;

export const VISUAL_CANVAS_SCOPES = {
  READ: "visual_canvas:read",
  WRITE: "visual_canvas:write",
} as const;

export type VisualCanvasScope =
  (typeof VISUAL_CANVAS_SCOPES)[keyof typeof VISUAL_CANVAS_SCOPES];

export const CIRCUIT_BREAKER_STATE = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitBreakerState =
  (typeof CIRCUIT_BREAKER_STATE)[keyof typeof CIRCUIT_BREAKER_STATE];

export interface TenantPrincipal {
  readonly subjectId: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly allowedTenants?: readonly string[];
}

export type TenantAuthzResult =
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly status: 401 | 403;
      readonly code: VisualCanvasErrorCode;
      readonly message: string;
    };

export const authorizeTenantAction = (
  principal: TenantPrincipal | null,
  targetTenantId: string,
  requiredScope: VisualCanvasScope
): TenantAuthzResult => {
  if (!principal || !principal.subjectId || !principal.tenantId) {
    return {
      allowed: false,
      status: 401,
      code: VISUAL_CANVAS_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
      message: "Authenticated tenant principal is required",
    };
  }

  const permittedTenants = new Set<string>([
    principal.tenantId,
    ...(principal.allowedTenants ?? []),
  ]);
  if (!permittedTenants.has(targetTenantId)) {
    return {
      allowed: false,
      status: 403,
      code: VISUAL_CANVAS_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
      message: `Cross-tenant access denied for target tenant ${targetTenantId}`,
    };
  }

  const hasScope =
    principal.scopes.includes(requiredScope) ||
    principal.scopes.includes("visual_canvas:*") ||
    principal.scopes.includes("*");
  if (!hasScope) {
    return {
      allowed: false,
      status: 403,
      code: VISUAL_CANVAS_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
      message: `Missing required scope ${requiredScope}`,
    };
  }

  return { allowed: true };
};

export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
  readonly nowMs?: () => number;
}

export class VisualCanvasCircuitBreaker {
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly nowMs: () => number;
  private state: CircuitBreakerState;
  private consecutiveFailures: number;
  private openedAtMs: number | null;

  constructor(config?: Partial<CircuitBreakerConfig>) {
    this.failureThreshold = Math.max(1, config?.failureThreshold ?? 5);
    this.resetTimeoutMs = Math.max(1000, config?.resetTimeoutMs ?? 30000);
    this.nowMs = config?.nowMs ?? (() => Date.now());
    this.state = CIRCUIT_BREAKER_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  public getState(): CircuitBreakerState {
    if (
      this.state === CIRCUIT_BREAKER_STATE.OPEN &&
      this.openedAtMs !== null &&
      this.nowMs() - this.openedAtMs >= this.resetTimeoutMs
    ) {
      this.state = CIRCUIT_BREAKER_STATE.HALF_OPEN;
    }
    return this.state;
  }

  public canExecute(): boolean {
    const current = this.getState();
    return (
      current === CIRCUIT_BREAKER_STATE.CLOSED ||
      current === CIRCUIT_BREAKER_STATE.HALF_OPEN
    );
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.state = CIRCUIT_BREAKER_STATE.CLOSED;
  }

  public recordFailure(): void {
    this.consecutiveFailures += 1;
    if (
      this.state === CIRCUIT_BREAKER_STATE.HALF_OPEN ||
      this.consecutiveFailures >= this.failureThreshold
    ) {
      this.state = CIRCUIT_BREAKER_STATE.OPEN;
      this.openedAtMs = this.nowMs();
    }
  }

  public getSnapshot(): {
    readonly state: CircuitBreakerState;
    readonly consecutiveFailures: number;
    readonly failureThreshold: number;
    readonly resetTimeoutMs: number;
  } {
    return {
      state: this.getState(),
      consecutiveFailures: this.consecutiveFailures,
      failureThreshold: this.failureThreshold,
      resetTimeoutMs: this.resetTimeoutMs,
    };
  }
}

export interface RetryPolicyConfig {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly requestTimeoutMs: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

export interface VisualCanvasFeatureFlags {
  readonly enabled: boolean;
  readonly sseStreamingEnabled: boolean;
  readonly fallbackOnDegraded: boolean;
}

export type FeatureFlagEvaluator = (
  tenantId: string,
  correlationId: string
) => VisualCanvasFeatureFlags;

export interface StructuredTelemetryEvent {
  readonly event: typeof VISUAL_CANVAS_EVENT_TYPE;
  readonly owner: typeof VISUAL_CANVAS_OWNER;
  readonly feature: typeof VISUAL_CANVAS_FEATURE_ID;
  readonly level: "info" | "warn" | "error";
  readonly action: string;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly status: string;
  readonly durationMs: number;
  readonly cacheHit?: boolean;
  readonly degradedFallback?: boolean;
  readonly errorCode?: VisualCanvasErrorCode;
  readonly timestamp: string;
}

export type TelemetryEmitter = (event: StructuredTelemetryEvent) => void;

export interface VisualCanvasAdapterConfig {
  readonly service?: VisualCssGridFlexboxCanvasService;
  readonly serviceConfig?: VisualCanvasServiceConfig;
  readonly circuitBreaker?: VisualCanvasCircuitBreaker;
  readonly circuitBreakerConfig?: Partial<CircuitBreakerConfig>;
  readonly retryPolicy?: Partial<RetryPolicyConfig>;
  readonly evaluateFeatureFlags?: FeatureFlagEvaluator;
  readonly emitTelemetry?: TelemetryEmitter;
  readonly nowIso?: () => string;
}

const defaultSleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const defaultTelemetryEmitter: TelemetryEmitter = (event) => {
  const serialized = JSON.stringify(event);
  if (event.level === "error") {
    console.error(serialized);
  } else if (event.level === "warn") {
    console.warn(serialized);
  } else {
    console.info(serialized);
  }
};

const defaultFeatureFlagEvaluator: FeatureFlagEvaluator = () => {
  return {
    enabled: true,
    sseStreamingEnabled: true,
    fallbackOnDegraded: true,
  };
};

export const createErrorEnvelope = (params: {
  readonly code: VisualCanvasErrorCode;
  readonly message: string;
  readonly status: number;
  readonly correlationId: string;
  readonly retryable: boolean;
  readonly details?: Readonly<Record<string, unknown>>;
}): VisualCanvasErrorEnvelope => {
  return {
    ok: false,
    error: {
      code: params.code,
      message: params.message,
      status: params.status,
      owner: VISUAL_CANVAS_OWNER,
      feature: VISUAL_CANVAS_FEATURE_ID,
      correlationId: params.correlationId,
      retryable: params.retryable,
      ...(params.details !== undefined ? { details: params.details } : {}),
    },
  };
};

const withTimeout = async <T>(
  operation: () => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new VisualCanvasServiceError(
              VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
              `Operation timed out after ${timeoutMs}ms`,
              504,
              true
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

export type AdapterExecutionOutcome<T> =
  | { readonly ok: true; readonly data: T; readonly status: number }
  | {
      readonly ok: false;
      readonly envelope: VisualCanvasErrorEnvelope;
      readonly status: number;
    };

export class VisualCanvasAdapter {
  private readonly service: VisualCssGridFlexboxCanvasService;
  private readonly circuitBreaker: VisualCanvasCircuitBreaker;
  private readonly retryPolicy: RetryPolicyConfig;
  private readonly evaluateFeatureFlags: FeatureFlagEvaluator;
  private readonly emitTelemetry: TelemetryEmitter;
  private readonly nowIso: () => string;

  constructor(config?: VisualCanvasAdapterConfig) {
    this.service =
      config?.service ??
      new VisualCssGridFlexboxCanvasService(config?.serviceConfig);
    this.circuitBreaker =
      config?.circuitBreaker ??
      new VisualCanvasCircuitBreaker(config?.circuitBreakerConfig);
    this.retryPolicy = {
      maxRetries: config?.retryPolicy?.maxRetries ?? 3,
      baseDelayMs: config?.retryPolicy?.baseDelayMs ?? 15,
      maxDelayMs: config?.retryPolicy?.maxDelayMs ?? 250,
      requestTimeoutMs:
        config?.retryPolicy?.requestTimeoutMs ??
        VISUAL_CANVAS_TIMEOUTS_MS.REQUEST,
      sleep: config?.retryPolicy?.sleep ?? defaultSleep,
      random: config?.retryPolicy?.random ?? Math.random,
    };
    this.evaluateFeatureFlags =
      config?.evaluateFeatureFlags ?? defaultFeatureFlagEvaluator;
    this.emitTelemetry = config?.emitTelemetry ?? defaultTelemetryEmitter;
    this.nowIso = config?.nowIso ?? (() => new Date().toISOString());
  }

  public getService(): VisualCssGridFlexboxCanvasService {
    return this.service;
  }

  public getCircuitState(): CircuitBreakerState {
    return this.circuitBreaker.getState();
  }

  public getMetrics(): {
    readonly owner: typeof VISUAL_CANVAS_OWNER;
    readonly feature: typeof VISUAL_CANVAS_FEATURE_ID;
    readonly endpoint: typeof VISUAL_CANVAS_ENDPOINT;
    readonly entity: typeof VISUAL_CANVAS_ENTITY;
    readonly contracts: readonly string[];
    readonly timeoutsMs: typeof VISUAL_CANVAS_TIMEOUTS_MS;
    readonly cache: CacheMetrics;
    readonly backpressure: BackpressureMetrics;
    readonly circuitBreaker: ReturnType<
      VisualCanvasCircuitBreaker["getSnapshot"]
    >;
  } {
    const svcMetrics = this.service.getMetrics();
    return {
      owner: VISUAL_CANVAS_OWNER,
      feature: VISUAL_CANVAS_FEATURE_ID,
      endpoint: VISUAL_CANVAS_ENDPOINT,
      entity: VISUAL_CANVAS_ENTITY,
      contracts: VISUAL_CANVAS_CONTRACTS,
      timeoutsMs: VISUAL_CANVAS_TIMEOUTS_MS,
      cache: svcMetrics.cache,
      backpressure: svcMetrics.backpressure,
      circuitBreaker: this.circuitBreaker.getSnapshot(),
    };
  }

  private logTelemetry(params: {
    readonly level: "info" | "warn" | "error";
    readonly action: string;
    readonly tenantId: string;
    readonly correlationId: string;
    readonly traceId: string;
    readonly status: string;
    readonly durationMs: number;
    readonly cacheHit?: boolean;
    readonly degradedFallback?: boolean;
    readonly errorCode?: VisualCanvasErrorCode;
  }): void {
    this.emitTelemetry({
      event: VISUAL_CANVAS_EVENT_TYPE,
      owner: VISUAL_CANVAS_OWNER,
      feature: VISUAL_CANVAS_FEATURE_ID,
      level: params.level,
      action: params.action,
      tenantId: params.tenantId,
      correlationId: params.correlationId,
      traceId: params.traceId,
      status: params.status,
      durationMs: params.durationMs,
      ...(params.cacheHit !== undefined ? { cacheHit: params.cacheHit } : {}),
      ...(params.degradedFallback !== undefined
        ? { degradedFallback: params.degradedFallback }
        : {}),
      ...(params.errorCode !== undefined
        ? { errorCode: params.errorCode }
        : {}),
      timestamp: this.nowIso(),
    });
  }

  public getStateRecord(
    principal: TenantPrincipal | null,
    targetTenantId: string,
    recordId: string,
    correlationId: string,
    traceId: string
  ): AdapterExecutionOutcome<PersistedF02StateRecord> {
    const startedAt = performance.now();
    const authz = authorizeTenantAction(
      principal,
      targetTenantId,
      VISUAL_CANVAS_SCOPES.READ
    );
    if (!authz.allowed) {
      const envelope = createErrorEnvelope({
        code: authz.code,
        message: authz.message,
        status: authz.status,
        correlationId,
        retryable: false,
      });
      this.logTelemetry({
        level: "warn",
        action: "get_state_record",
        tenantId: targetTenantId,
        correlationId,
        traceId,
        status: String(authz.status),
        durationMs: performance.now() - startedAt,
        errorCode: authz.code,
      });
      return { ok: false, envelope, status: authz.status };
    }

    const record = this.service.getStateRecordForTenant(
      targetTenantId,
      recordId
    );
    if (!record) {
      const envelope = createErrorEnvelope({
        code: VISUAL_CANVAS_ERROR_CODES.NOT_FOUND,
        message: `Record ${recordId} was not found for tenant ${targetTenantId}`,
        status: 404,
        correlationId,
        retryable: false,
      });
      this.logTelemetry({
        level: "info",
        action: "get_state_record",
        tenantId: targetTenantId,
        correlationId,
        traceId,
        status: "404",
        durationMs: performance.now() - startedAt,
        errorCode: VISUAL_CANVAS_ERROR_CODES.NOT_FOUND,
      });
      return { ok: false, envelope, status: 404 };
    }

    this.logTelemetry({
      level: "info",
      action: "get_state_record",
      tenantId: targetTenantId,
      correlationId,
      traceId,
      status: "200",
      durationMs: performance.now() - startedAt,
    });
    return { ok: true, data: record, status: 200 };
  }

  public async executeTransform(
    principal: TenantPrincipal | null,
    request: VisualCanvasTransformRequest,
    correlationId: string,
    traceId: string
  ): Promise<AdapterExecutionOutcome<VisualCanvasTransformResult>> {
    const startedAt = performance.now();
    const authz = authorizeTenantAction(
      principal,
      request.tenantId,
      VISUAL_CANVAS_SCOPES.WRITE
    );
    if (!authz.allowed) {
      const envelope = createErrorEnvelope({
        code: authz.code,
        message: authz.message,
        status: authz.status,
        correlationId,
        retryable: false,
      });
      this.logTelemetry({
        level: "warn",
        action: "transform_canvas",
        tenantId: request.tenantId,
        correlationId,
        traceId,
        status: String(authz.status),
        durationMs: performance.now() - startedAt,
        errorCode: authz.code,
      });
      return { ok: false, envelope, status: authz.status };
    }

    const flags = this.evaluateFeatureFlags(request.tenantId, correlationId);
    if (!flags.enabled) {
      const envelope = createErrorEnvelope({
        code: VISUAL_CANVAS_ERROR_CODES.FEATURE_DISABLED,
        message:
          "Visual CSS Grid/Flexbox Canvas feature is disabled for tenant",
        status: 503,
        correlationId,
        retryable: false,
      });
      this.logTelemetry({
        level: "warn",
        action: "transform_canvas",
        tenantId: request.tenantId,
        correlationId,
        traceId,
        status: "503",
        durationMs: performance.now() - startedAt,
        errorCode: VISUAL_CANVAS_ERROR_CODES.FEATURE_DISABLED,
      });
      return { ok: false, envelope, status: 503 };
    }

    if (!this.circuitBreaker.canExecute()) {
      if (flags.fallbackOnDegraded) {
        const fallback = this.service.computeDeterministicOfflineFallback(
          request,
          "circuit_breaker_open"
        );
        this.logTelemetry({
          level: "warn",
          action: "transform_canvas_fallback",
          tenantId: request.tenantId,
          correlationId,
          traceId,
          status: fallback.status,
          durationMs: performance.now() - startedAt,
          degradedFallback: true,
        });
        return { ok: true, data: fallback, status: 200 };
      }

      const envelope = createErrorEnvelope({
        code: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
        message: "Visual canvas provider circuit breaker is OPEN",
        status: 503,
        correlationId,
        retryable: true,
        details: { circuitState: this.circuitBreaker.getState() },
      });
      this.logTelemetry({
        level: "error",
        action: "transform_canvas",
        tenantId: request.tenantId,
        correlationId,
        traceId,
        status: "503",
        durationMs: performance.now() - startedAt,
        errorCode: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
      });
      return { ok: false, envelope, status: 503 };
    }

    const sleepFn = this.retryPolicy.sleep ?? defaultSleep;
    const randomFn = this.retryPolicy.random ?? Math.random;
    let lastError: unknown = null;

    for (
      let attempt = 0;
      attempt <= this.retryPolicy.maxRetries;
      attempt += 1
    ) {
      try {
        const result = await withTimeout(
          () => this.service.transformCanvas(request),
          this.retryPolicy.requestTimeoutMs
        );
        this.circuitBreaker.recordSuccess();
        this.logTelemetry({
          level: "info",
          action: "transform_canvas",
          tenantId: request.tenantId,
          correlationId,
          traceId,
          status: result.status,
          durationMs: performance.now() - startedAt,
          cacheHit: result.cacheHit,
          degradedFallback: result.degradedFallback,
        });
        return { ok: true, data: result, status: 200 };
      } catch (error) {
        lastError = error;
        const isRetryable =
          error instanceof VisualCanvasServiceError ? error.retryable : true;
        if (!isRetryable || attempt >= this.retryPolicy.maxRetries) {
          break;
        }
        const exponential = this.retryPolicy.baseDelayMs * 2 ** attempt;
        const capped = Math.min(this.retryPolicy.maxDelayMs, exponential);
        const jittered = Math.max(
          1,
          Math.floor(capped * (0.5 + randomFn() * 0.5))
        );
        await sleepFn(jittered);
      }
    }

    this.circuitBreaker.recordFailure();
    const failureReason =
      lastError instanceof Error ? lastError.message : "provider_failure";

    if (flags.fallbackOnDegraded) {
      const fallback = this.service.computeDeterministicOfflineFallback(
        request,
        failureReason
      );
      this.logTelemetry({
        level: "warn",
        action: "transform_canvas_fallback",
        tenantId: request.tenantId,
        correlationId,
        traceId,
        status: fallback.status,
        durationMs: performance.now() - startedAt,
        degradedFallback: true,
        errorCode: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
      });
      return { ok: true, data: fallback, status: 200 };
    }

    const envelope = createErrorEnvelope({
      code: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
      message: `Visual canvas provider unavailable after retries: ${failureReason}`,
      status: 503,
      correlationId,
      retryable: true,
      details: {
        circuitState: this.circuitBreaker.getState(),
        retriesAttempted: this.retryPolicy.maxRetries,
      },
    });
    this.logTelemetry({
      level: "error",
      action: "transform_canvas",
      tenantId: request.tenantId,
      correlationId,
      traceId,
      status: "503",
      durationMs: performance.now() - startedAt,
      errorCode: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
    });
    return { ok: false, envelope, status: 503 };
  }

  public async createSseResponse(
    principal: TenantPrincipal | null,
    request: VisualCanvasTransformRequest,
    correlationId: string,
    traceId: string
  ): Promise<Response> {
    const authz = authorizeTenantAction(
      principal,
      request.tenantId,
      VISUAL_CANVAS_SCOPES.WRITE
    );
    if (!authz.allowed) {
      const envelope = createErrorEnvelope({
        code: authz.code,
        message: authz.message,
        status: authz.status,
        correlationId,
        retryable: false,
      });
      return jsonResponse(envelope, authz.status, correlationId, traceId);
    }

    const flags = this.evaluateFeatureFlags(request.tenantId, correlationId);
    if (!flags.enabled || !flags.sseStreamingEnabled) {
      const envelope = createErrorEnvelope({
        code: VISUAL_CANVAS_ERROR_CODES.FEATURE_DISABLED,
        message: "SSE streaming is disabled for tenant",
        status: 503,
        correlationId,
        retryable: false,
      });
      return jsonResponse(envelope, 503, correlationId, traceId);
    }

    const encoder = new TextEncoder();
    const service = this.service;
    const circuitBreaker = this.circuitBreaker;
    const logTelemetry = this.logTelemetry.bind(this);
    const nowIso = this.nowIso;

    const stream = new ReadableStream<Uint8Array>({
      start: async (controller) => {
        const startedAt = performance.now();
        const enqueueFrame = (eventName: string, payload: unknown): void => {
          const frame = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
          controller.enqueue(encoder.encode(frame));
        };

        try {
          if (!circuitBreaker.canExecute()) {
            if (flags.fallbackOnDegraded) {
              const fallback = service.computeDeterministicOfflineFallback(
                request,
                "circuit_breaker_open"
              );
              const progressFrame: VisualCanvasProgressEvent = {
                event: VISUAL_CANVAS_EVENT_TYPE,
                recordId: fallback.recordId,
                tenantId: fallback.tenantId,
                correlationId,
                status: fallback.status,
                progressPct: 100,
                processedNodes: fallback.nodeCount,
                totalNodes: fallback.nodeCount,
                auditChecksum: fallback.auditChecksum,
                timestamp: nowIso(),
                chunkCss: fallback.cssText,
              };
              enqueueFrame(VISUAL_CANVAS_EVENT_TYPE, progressFrame);
              enqueueFrame("result", fallback);
              controller.close();
              return;
            }
            enqueueFrame(
              "error",
              createErrorEnvelope({
                code: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
                message: "Visual canvas provider circuit breaker is OPEN",
                status: 503,
                correlationId,
                retryable: true,
              })
            );
            controller.close();
            return;
          }

          const generator = service.transformCanvasStream(
            request,
            correlationId
          );
          let step = await generator.next();
          while (!step.done) {
            enqueueFrame(VISUAL_CANVAS_EVENT_TYPE, step.value);
            step = await generator.next();
          }
          const finalResult = step.value;
          circuitBreaker.recordSuccess();
          enqueueFrame("result", finalResult);
          logTelemetry({
            level: "info",
            action: "transform_canvas_sse",
            tenantId: request.tenantId,
            correlationId,
            traceId,
            status: finalResult.status,
            durationMs: performance.now() - startedAt,
            cacheHit: finalResult.cacheHit,
            degradedFallback: finalResult.degradedFallback,
          });
          controller.close();
        } catch (error) {
          circuitBreaker.recordFailure();
          const reason =
            error instanceof Error ? error.message : "stream_error";
          if (flags.fallbackOnDegraded) {
            const fallback = service.computeDeterministicOfflineFallback(
              request,
              reason
            );
            enqueueFrame(VISUAL_CANVAS_EVENT_TYPE, {
              event: VISUAL_CANVAS_EVENT_TYPE,
              recordId: fallback.recordId,
              tenantId: fallback.tenantId,
              correlationId,
              status: fallback.status,
              progressPct: 100,
              processedNodes: fallback.nodeCount,
              totalNodes: fallback.nodeCount,
              auditChecksum: fallback.auditChecksum,
              timestamp: nowIso(),
              chunkCss: fallback.cssText,
            });
            enqueueFrame("result", fallback);
          } else {
            enqueueFrame(
              "error",
              createErrorEnvelope({
                code: VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
                message: `SSE transform failed: ${reason}`,
                status: 503,
                correlationId,
                retryable: true,
              })
            );
          }
          controller.close();
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache, no-transform",
        connection: "keep-alive",
        "x-correlation-id": correlationId,
        "x-trace-id": traceId,
        "x-owner": VISUAL_CANVAS_OWNER,
        "x-feature-id": VISUAL_CANVAS_FEATURE_ID,
      },
    });
  }
}

const jsonResponse = (
  payload: unknown,
  status: number,
  correlationId: string,
  traceId: string
): Response => {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-correlation-id": correlationId,
      "x-trace-id": traceId,
      "x-owner": VISUAL_CANVAS_OWNER,
      "x-feature-id": VISUAL_CANVAS_FEATURE_ID,
    },
  });
};

export const extractPrincipalFromHeaders = (
  headers: Headers
): TenantPrincipal | null => {
  const tenantId = headers.get("x-tenant-id")?.trim() ?? "";
  const subjectId = headers.get("x-subject-id")?.trim() ?? "";
  if (!tenantId || !subjectId) {
    return null;
  }
  const rawScopes = headers.get("x-scopes") ?? "";
  const scopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  const rawAllowed = headers.get("x-allowed-tenants") ?? "";
  const allowedTenants = rawAllowed
    .split(",")
    .map((tenant) => tenant.trim())
    .filter((tenant) => tenant.length > 0);

  return {
    subjectId,
    tenantId,
    scopes,
    ...(allowedTenants.length > 0 ? { allowedTenants } : {}),
  };
};

export const handleVisualCanvasHttpRequest = async (
  request: Request,
  adapter: VisualCanvasAdapter
): Promise<Response> => {
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() ||
    `corr_${randomUUID().replaceAll("-", "")}`;
  const traceId =
    request.headers.get("traceparent")?.trim() ||
    `trace_${randomUUID().replaceAll("-", "")}`;
  const principal = extractPrincipalFromHeaders(request.headers);
  const url = new URL(request.url, "http://localhost");
  const method = request.method.toUpperCase();

  if (method === "GET") {
    const recordId = url.searchParams.get("recordId")?.trim();
    if (recordId) {
      const targetTenantId =
        url.searchParams.get("tenantId")?.trim() || principal?.tenantId || "";
      const outcome = adapter.getStateRecord(
        principal,
        targetTenantId,
        recordId,
        correlationId,
        traceId
      );
      if (!outcome.ok) {
        return jsonResponse(
          outcome.envelope,
          outcome.status,
          correlationId,
          traceId
        );
      }
      return jsonResponse(
        { ok: true, record: outcome.data },
        outcome.status,
        correlationId,
        traceId
      );
    }

    return jsonResponse(
      { ok: true, ...adapter.getMetrics() },
      200,
      correlationId,
      traceId
    );
  }

  if (method === "POST") {
    const rawBody = await request.text();
    const sizeCheck = validatePayloadByteSize(rawBody);
    if (!sizeCheck.ok) {
      const envelope = createErrorEnvelope({
        code: sizeCheck.code,
        message: sizeCheck.message,
        status: sizeCheck.status,
        correlationId,
        retryable: false,
        ...(sizeCheck.details !== undefined
          ? { details: sizeCheck.details }
          : {}),
      });
      return jsonResponse(envelope, sizeCheck.status, correlationId, traceId);
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      const envelope = createErrorEnvelope({
        code: VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD,
        message: "Malformed JSON request body",
        status: 400,
        correlationId,
        retryable: false,
      });
      return jsonResponse(envelope, 400, correlationId, traceId);
    }

    const headerIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const validated = validateVisualCanvasRequest(
      parsedBody,
      headerIdempotencyKey
    );
    if (!validated.ok) {
      const envelope = createErrorEnvelope({
        code: validated.code,
        message: validated.message,
        status: validated.status,
        correlationId,
        retryable: false,
        ...(validated.details !== undefined
          ? { details: validated.details }
          : {}),
      });
      return jsonResponse(envelope, validated.status, correlationId, traceId);
    }

    const acceptHeader = request.headers.get("accept") ?? "";
    const wantsSse =
      acceptHeader.includes("text/event-stream") ||
      url.searchParams.get("stream") === "1";

    if (wantsSse) {
      return adapter.createSseResponse(
        principal,
        validated.value,
        correlationId,
        traceId
      );
    }

    const outcome = await adapter.executeTransform(
      principal,
      validated.value,
      correlationId,
      traceId
    );
    if (!outcome.ok) {
      return jsonResponse(
        outcome.envelope,
        outcome.status,
        correlationId,
        traceId
      );
    }
    return jsonResponse(
      { ok: true, result: outcome.data },
      outcome.status,
      correlationId,
      traceId
    );
  }

  const envelope = createErrorEnvelope({
    code: VISUAL_CANVAS_ERROR_CODES.METHOD_NOT_ALLOWED,
    message: `HTTP method ${method} is not allowed on ${VISUAL_CANVAS_ENDPOINT}`,
    status: 405,
    correlationId,
    retryable: false,
  });
  return jsonResponse(envelope, 405, correlationId, traceId);
};

export const createDefaultVisualCanvasAdapter = (
  config?: VisualCanvasAdapterConfig
): VisualCanvasAdapter => {
  return new VisualCanvasAdapter(config);
};

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  CWV_DEFAULT_PAGE_SIZE,
  CWV_ERROR_CODES,
  CWV_OPTIMIZER_CONTRACTS,
  CWV_OPTIMIZER_ENDPOINT,
  CWV_OPTIMIZER_ENTITY,
  CWV_OPTIMIZER_EVENT_TYPE,
  CWV_OPTIMIZER_FREEZE,
  CWV_OPTIMIZER_OWNER,
  CWV_OPTIMIZER_RELEASE,
  CWV_OPTIMIZER_ROLE,
  validateCwvOptimizeRequest,
  validatePayloadSize,
  type CwvErrorCode,
  type CwvOptimizeRequest,
  type CwvOptimizeResponse,
} from "./core_web_vitals_optimizer_schema";
import {
  CwvOptimizerError,
  createCwvOptimizerService,
  type CwvOptimizerService,
} from "./core_web_vitals_optimizer_service";

/**
 * AGENTS.md Public REST/SSE Transport Exception:
 * - Consumer: External and public Atelier R05 Core Web Vitals Optimizer clients,
 *   CI performance gates, and live progress dashboards.
 * - HTTP Requirement: Established public REST cursor pagination contract +
 *   `text/event-stream` Server-Sent Events (SSE) progress streaming at
 *   `/api/v2/rj_webstudio/core-web-vitals-optimizer`.
 */

export const CWV_DEFAULT_TIMEOUTS_MS = {
  connectMs: 1500,
  readMs: 5000,
  totalMs: 30000,
} as const;

export const CWV_CIRCUIT_BREAKER_DEFAULTS = {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
} as const;

export const CWV_RETRY_DEFAULTS = {
  maxRetries: 3,
  baseDelayMs: 50,
  maxJitterMs: 25,
} as const;

export interface CwvTimeoutConfig {
  readonly connectMs: number;
  readonly readMs: number;
  readonly totalMs: number;
}

export interface CwvCircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
}

export interface CwvRetryConfig {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxJitterMs: number;
}

export interface CwvAuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly scopes: readonly string[];
  readonly traceId: string;
  readonly correlationId: string;
}

export interface CwvStructuredLogEntry {
  readonly specversion: "1.0";
  readonly type: typeof CWV_OPTIMIZER_EVENT_TYPE;
  readonly source: typeof CWV_OPTIMIZER_ENDPOINT;
  readonly owner: typeof CWV_OPTIMIZER_OWNER;
  readonly role: typeof CWV_OPTIMIZER_ROLE;
  readonly release: typeof CWV_OPTIMIZER_RELEASE;
  readonly freeze: typeof CWV_OPTIMIZER_FREEZE;
  readonly entity: typeof CWV_OPTIMIZER_ENTITY;
  readonly time: string;
  readonly level: "info" | "warn" | "error";
  readonly event: string;
  readonly traceId: string;
  readonly correlationId: string;
  readonly tenantId: string;
  readonly durationMs?: number;
  readonly errorCode?: CwvErrorCode;
  readonly details?: Record<string, unknown>;
}

export interface CwvErrorEnvelope {
  readonly error: {
    readonly code: CwvErrorCode;
    readonly message: string;
    readonly owner: typeof CWV_OPTIMIZER_OWNER;
    readonly traceId: string;
    readonly correlationId: string;
    readonly retryable: boolean;
  };
}

export type CwvProviderExecutor = (
  request: CwvOptimizeRequest,
  idempotencyKey: string
) => Promise<CwvOptimizeResponse>;

export interface CwvOptimizerAdapterOptions {
  readonly service?: CwvOptimizerService;
  readonly providerExecutor?: CwvProviderExecutor;
  readonly timeouts?: Partial<CwvTimeoutConfig>;
  readonly retry?: Partial<CwvRetryConfig>;
  readonly circuitBreaker?: Partial<CwvCircuitBreakerConfig>;
  readonly allowOfflineFallback?: boolean;
  readonly isFeatureEnabled?: (flagName: string, tenantId: string) => boolean;
  readonly logSink?: (entry: CwvStructuredLogEntry) => void;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly randomFn?: () => number;
  readonly nowMsProvider?: () => number;
}

export interface CwvCircuitBreakerSnapshot {
  readonly state: "CLOSED" | "OPEN" | "HALF_OPEN";
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
}

export interface CwvOptimizerAdapter {
  readonly service: CwvOptimizerService;
  readonly getCircuitBreakerSnapshot: () => CwvCircuitBreakerSnapshot;
  readonly executeOptimize: (
    auth: CwvAuthContext,
    request: CwvOptimizeRequest,
    idempotencyKey: string,
    allowFallbackOverride?: boolean
  ) => Promise<CwvOptimizeResponse>;
  readonly authorizeTenant: (
    auth: CwvAuthContext,
    targetTenantId: string,
    requiredScope: string
  ) => void;
  readonly emitTelemetry: (
    level: "info" | "warn" | "error",
    event: string,
    auth: CwvAuthContext,
    extra?: {
      readonly durationMs?: number;
      readonly errorCode?: CwvErrorCode;
      readonly details?: Record<string, unknown>;
    }
  ) => void;
  readonly isEnabledForTenant: (tenantId: string) => boolean;
}

const FEATURE_FLAG_NAME = "r05.f06.core_web_vitals_optimizer";

const defaultSleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
};

const withTimeout = async <T>(
  operation: () => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(
          new CwvOptimizerError(
            CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
            `Operation timed out after ${timeoutMs}ms.`,
            503
          )
        );
      }, timeoutMs);
    });
    return await Promise.race([operation(), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

export const createCwvOptimizerAdapter = (
  options: CwvOptimizerAdapterOptions = {}
): CwvOptimizerAdapter => {
  const service = options.service ?? createCwvOptimizerService();
  const timeouts: CwvTimeoutConfig = {
    connectMs: options.timeouts?.connectMs ?? CWV_DEFAULT_TIMEOUTS_MS.connectMs,
    readMs: options.timeouts?.readMs ?? CWV_DEFAULT_TIMEOUTS_MS.readMs,
    totalMs: options.timeouts?.totalMs ?? CWV_DEFAULT_TIMEOUTS_MS.totalMs,
  };
  const retryConfig: CwvRetryConfig = {
    maxRetries: options.retry?.maxRetries ?? CWV_RETRY_DEFAULTS.maxRetries,
    baseDelayMs: options.retry?.baseDelayMs ?? CWV_RETRY_DEFAULTS.baseDelayMs,
    maxJitterMs: options.retry?.maxJitterMs ?? CWV_RETRY_DEFAULTS.maxJitterMs,
  };
  const breakerConfig: CwvCircuitBreakerConfig = {
    failureThreshold:
      options.circuitBreaker?.failureThreshold ??
      CWV_CIRCUIT_BREAKER_DEFAULTS.failureThreshold,
    resetTimeoutMs:
      options.circuitBreaker?.resetTimeoutMs ??
      CWV_CIRCUIT_BREAKER_DEFAULTS.resetTimeoutMs,
  };

  const allowOfflineFallbackDefault = options.allowOfflineFallback ?? true;
  const isFeatureEnabled = options.isFeatureEnabled ?? (() => true);
  const logSink =
    options.logSink ??
    ((entry: CwvStructuredLogEntry) => {
      console.info(JSON.stringify(entry));
    });
  const sleepFn = options.sleepFn ?? defaultSleep;
  const randomFn = options.randomFn ?? Math.random;
  const nowMsProvider = options.nowMsProvider ?? (() => Date.now());

  let circuitState: "CLOSED" | "OPEN" | "HALF_OPEN" = "CLOSED";
  let consecutiveFailures = 0;
  let openedAtMs: number | null = null;

  const refreshCircuitState = (): "CLOSED" | "OPEN" | "HALF_OPEN" => {
    if (circuitState === "OPEN" && openedAtMs !== null) {
      const elapsed = nowMsProvider() - openedAtMs;
      if (elapsed >= breakerConfig.resetTimeoutMs) {
        circuitState = "HALF_OPEN";
      }
    }
    return circuitState;
  };

  const recordSuccess = (): void => {
    consecutiveFailures = 0;
    openedAtMs = null;
    circuitState = "CLOSED";
  };

  const recordFailure = (): void => {
    consecutiveFailures += 1;
    if (consecutiveFailures >= breakerConfig.failureThreshold) {
      circuitState = "OPEN";
      openedAtMs = nowMsProvider();
    }
  };

  const getCircuitBreakerSnapshot = (): CwvCircuitBreakerSnapshot => {
    const state = refreshCircuitState();
    return {
      state,
      consecutiveFailures,
      openedAtMs,
    };
  };

  const emitTelemetry = (
    level: "info" | "warn" | "error",
    event: string,
    auth: CwvAuthContext,
    extra?: {
      readonly durationMs?: number;
      readonly errorCode?: CwvErrorCode;
      readonly details?: Record<string, unknown>;
    }
  ): void => {
    logSink({
      specversion: "1.0",
      type: CWV_OPTIMIZER_EVENT_TYPE,
      source: CWV_OPTIMIZER_ENDPOINT,
      owner: CWV_OPTIMIZER_OWNER,
      role: CWV_OPTIMIZER_ROLE,
      release: CWV_OPTIMIZER_RELEASE,
      freeze: CWV_OPTIMIZER_FREEZE,
      entity: CWV_OPTIMIZER_ENTITY,
      time: new Date(nowMsProvider()).toISOString(),
      level,
      event,
      traceId: auth.traceId,
      correlationId: auth.correlationId,
      tenantId: auth.tenantId,
      durationMs: extra?.durationMs,
      errorCode: extra?.errorCode,
      details: extra?.details,
    });
  };

  const authorizeTenant = (
    auth: CwvAuthContext,
    targetTenantId: string,
    requiredScope: string
  ): void => {
    if (auth.tenantId.trim().length === 0 || auth.actorId.trim().length === 0) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        "Missing authenticated tenant or actor identity.",
        403
      );
    }
    if (auth.tenantId !== targetTenantId) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        "Cross-tenant access denied by ReBAC tenant guard.",
        403
      );
    }
    const hasScope =
      auth.scopes.includes("*") || auth.scopes.includes(requiredScope);
    if (!hasScope) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        `Missing required ReBAC scope: ${requiredScope}.`,
        403
      );
    }
  };

  const isEnabledForTenant = (tenantId: string): boolean => {
    return isFeatureEnabled(FEATURE_FLAG_NAME, tenantId);
  };

  const executeOptimize = async (
    auth: CwvAuthContext,
    request: CwvOptimizeRequest,
    idempotencyKey: string,
    allowFallbackOverride?: boolean
  ): Promise<CwvOptimizeResponse> => {
    authorizeTenant(auth, request.tenantId, "cwv:optimize:write");

    if (!isEnabledForTenant(request.tenantId)) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.FEATURE_DISABLED,
        "Core Web Vitals Optimizer feature flag is disabled for this tenant.",
        503
      );
    }

    const useFallback = allowFallbackOverride ?? allowOfflineFallbackDefault;
    const providerExecutor: CwvProviderExecutor =
      options.providerExecutor ?? ((req, key) => service.optimize(req, key));

    const startedMs = performance.now();
    const stateBeforeCall = refreshCircuitState();

    if (stateBeforeCall === "OPEN") {
      emitTelemetry("warn", "circuit_breaker_open", auth, {
        errorCode: CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
        details: {
          consecutiveFailures,
          useFallback,
        },
      });
      if (useFallback) {
        const fallbackResponse = service.runOfflineFallbackPlan(
          request,
          idempotencyKey
        );
        emitTelemetry("info", "offline_fallback_completed", auth, {
          durationMs: Number((performance.now() - startedMs).toFixed(3)),
          details: {
            stateId: fallbackResponse.stateId,
            auditChecksum: fallbackResponse.auditChecksum,
          },
        });
        return fallbackResponse;
      }
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
        "Core Web Vitals optimization provider circuit breaker is open.",
        503
      );
    }

    let lastError: unknown;
    const maxAttempts = retryConfig.maxRetries + 1;

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      const elapsedTotal = performance.now() - startedMs;
      if (elapsedTotal >= timeouts.totalMs) {
        lastError = new CwvOptimizerError(
          CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
          `Total operation timeout (${timeouts.totalMs}ms) exceeded.`,
          503
        );
        break;
      }

      const attemptTimeoutMs = Math.min(
        timeouts.readMs,
        Math.max(1, Math.floor(timeouts.totalMs - elapsedTotal))
      );

      try {
        const response = await withTimeout(
          () => providerExecutor(request, idempotencyKey),
          attemptTimeoutMs
        );
        recordSuccess();
        emitTelemetry("info", "optimize_completed", auth, {
          durationMs: Number((performance.now() - startedMs).toFixed(3)),
          details: {
            stateId: response.stateId,
            deduplicated: response.deduplicated,
            totalMatched: response.totalMatched,
            attempt: attempt + 1,
          },
        });
        return response;
      } catch (error) {
        if (
          error instanceof CwvOptimizerError &&
          error.code !== CWV_ERROR_CODES.PROVIDER_UNAVAILABLE
        ) {
          throw error;
        }
        lastError = error;
        recordFailure();

        if (refreshCircuitState() === "OPEN") {
          break;
        }

        if (attempt < retryConfig.maxRetries) {
          const exponential = retryConfig.baseDelayMs * Math.pow(2, attempt);
          const jitter = Math.floor(randomFn() * retryConfig.maxJitterMs);
          await sleepFn(exponential + jitter);
        }
      }
    }

    emitTelemetry("error", "provider_unavailable", auth, {
      durationMs: Number((performance.now() - startedMs).toFixed(3)),
      errorCode: CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
      details: {
        consecutiveFailures,
        circuitState: refreshCircuitState(),
        reason:
          lastError instanceof Error
            ? lastError.message
            : "Unknown provider error",
      },
    });

    if (useFallback) {
      const fallbackResponse = service.runOfflineFallbackPlan(
        request,
        idempotencyKey
      );
      emitTelemetry("info", "offline_fallback_completed", auth, {
        durationMs: Number((performance.now() - startedMs).toFixed(3)),
        details: {
          stateId: fallbackResponse.stateId,
          auditChecksum: fallbackResponse.auditChecksum,
        },
      });
      return fallbackResponse;
    }

    throw new CwvOptimizerError(
      CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
      "Core Web Vitals optimization provider is unavailable after retries.",
      503
    );
  };

  return {
    service,
    getCircuitBreakerSnapshot,
    executeOptimize,
    authorizeTenant,
    emitTelemetry,
    isEnabledForTenant,
  };
};

const extractAuthContext = (request: Request): CwvAuthContext => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawScopes =
    request.headers.get("x-scopes") ?? "cwv:optimize:read,cwv:optimize:write";
  const scopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  const traceId = request.headers.get("x-trace-id")?.trim() || randomUUID();
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || traceId;

  return {
    tenantId,
    actorId,
    scopes,
    traceId,
    correlationId,
  };
};

const buildErrorResponse = (
  code: CwvErrorCode,
  message: string,
  status: number,
  auth: CwvAuthContext
): Response => {
  const envelope: CwvErrorEnvelope = {
    error: {
      code,
      message,
      owner: CWV_OPTIMIZER_OWNER,
      traceId: auth.traceId,
      correlationId: auth.correlationId,
      retryable: status >= 500 || status === 429,
    },
  };

  return new Response(JSON.stringify(envelope), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-owner": CWV_OPTIMIZER_OWNER,
      "x-trace-id": auth.traceId,
      "x-correlation-id": auth.correlationId,
    },
  });
};

const formatSseEvent = (eventName: string, data: unknown): string => {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
};

const buildSseOptimizeResponse = (
  result: CwvOptimizeResponse,
  auth: CwvAuthContext
): Response => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        encoder.encode(
          formatSseEvent("progress", {
            stage: "QUEUED",
            stateId: result.stateId,
            tenantId: result.tenantId,
            traceId: auth.traceId,
          })
        )
      );
      controller.enqueue(
        encoder.encode(
          formatSseEvent("plan", {
            stage: "PLANNING",
            queryPlan: result.queryPlan,
            contracts: CWV_OPTIMIZER_CONTRACTS,
          })
        )
      );
      controller.enqueue(encoder.encode(formatSseEvent("result", result)));
      controller.enqueue(
        encoder.encode(
          formatSseEvent("done", {
            stateId: result.stateId,
            status: result.status,
            auditChecksum: result.auditChecksum,
          })
        )
      );
      controller.close();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-owner": CWV_OPTIMIZER_OWNER,
      "x-trace-id": auth.traceId,
      "x-correlation-id": auth.correlationId,
      "x-audit-checksum": result.auditChecksum,
    },
  });
};

const isSseRequested = (request: Request, url: URL): boolean => {
  const accept = request.headers.get("accept") ?? "";
  return (
    accept.includes("text/event-stream") ||
    url.searchParams.get("stream") === "sse"
  );
};

let sharedDefaultAdapter: CwvOptimizerAdapter | null = null;

const getDefaultAdapter = (): CwvOptimizerAdapter => {
  if (sharedDefaultAdapter === null) {
    sharedDefaultAdapter = createCwvOptimizerAdapter();
  }
  return sharedDefaultAdapter;
};

export const handleCwvOptimizerHttpRequest = async (
  request: Request,
  adapter: CwvOptimizerAdapter = getDefaultAdapter()
): Promise<Response> => {
  const auth = extractAuthContext(request);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  try {
    if (method === "GET") {
      const requestedTenantId =
        url.searchParams.get("tenantId")?.trim() || auth.tenantId;
      adapter.authorizeTenant(auth, requestedTenantId, "cwv:optimize:read");

      if (!adapter.isEnabledForTenant(requestedTenantId)) {
        throw new CwvOptimizerError(
          CWV_ERROR_CODES.FEATURE_DISABLED,
          "Core Web Vitals Optimizer feature flag is disabled for this tenant.",
          503
        );
      }

      const stateId = url.searchParams.get("stateId")?.trim();
      if (stateId !== undefined && stateId.length > 0) {
        const record = adapter.service.getStateById(requestedTenantId, stateId);
        const history = adapter.service.getStateHistory(
          requestedTenantId,
          stateId
        );
        const payload = {
          record,
          history,
          contracts: CWV_OPTIMIZER_CONTRACTS,
        };

        if (isSseRequested(request, url)) {
          const encoder = new TextEncoder();
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const entry of history) {
                controller.enqueue(
                  encoder.encode(formatSseEvent("state", entry))
                );
              }
              controller.enqueue(
                encoder.encode(
                  formatSseEvent("done", {
                    stateId: record.id,
                    auditChecksum: record.audit_checksum,
                  })
                )
              );
              controller.close();
            },
          });
          return new Response(stream, {
            status: 200,
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              "x-owner": CWV_OPTIMIZER_OWNER,
              "x-trace-id": auth.traceId,
              "x-correlation-id": auth.correlationId,
              "x-audit-checksum": record.audit_checksum,
            },
          });
        }

        return new Response(JSON.stringify(payload), {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "x-owner": CWV_OPTIMIZER_OWNER,
            "x-trace-id": auth.traceId,
            "x-correlation-id": auth.correlationId,
            "x-audit-checksum": record.audit_checksum,
          },
        });
      }

      const cursor = url.searchParams.get("cursor")?.trim() || undefined;
      const rawLimit = url.searchParams.get("limit")?.trim();
      let limit = CWV_DEFAULT_PAGE_SIZE;
      if (rawLimit !== undefined && rawLimit.length > 0) {
        const parsedLimit = parseInt(rawLimit, 10);
        if (Number.isNaN(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
          return buildErrorResponse(
            CWV_ERROR_CODES.INVALID_PAYLOAD,
            "limit query parameter must be an integer between 1 and 100.",
            400,
            auth
          );
        }
        limit = parsedLimit;
      }

      const page = adapter.service.listTenantStates(
        requestedTenantId,
        cursor,
        limit
      );
      return new Response(JSON.stringify(page), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-owner": CWV_OPTIMIZER_OWNER,
          "x-trace-id": auth.traceId,
          "x-correlation-id": auth.correlationId,
        },
      });
    }

    if (method === "POST") {
      const rawBody = await request.text();
      const byteLength = Buffer.byteLength(rawBody, "utf8");
      const sizeCheck = validatePayloadSize(byteLength);
      if (!sizeCheck.ok) {
        return buildErrorResponse(
          sizeCheck.code,
          sizeCheck.message,
          sizeCheck.status,
          auth
        );
      }

      let parsedBody: unknown;
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        return buildErrorResponse(
          CWV_ERROR_CODES.INVALID_PAYLOAD,
          "Request body must be valid JSON.",
          400,
          auth
        );
      }

      const validated = validateCwvOptimizeRequest(parsedBody, byteLength);
      if (!validated.ok) {
        return buildErrorResponse(
          validated.code,
          validated.message,
          validated.status,
          auth
        );
      }

      const idempotencyKey =
        request.headers.get("idempotency-key")?.trim() ||
        `auto_${auth.correlationId}`;
      const fallbackHeader = request.headers.get("x-allow-fallback")?.trim();
      const allowFallbackOverride =
        fallbackHeader === "false"
          ? false
          : fallbackHeader === "true"
            ? true
            : undefined;

      const result = await adapter.executeOptimize(
        auth,
        validated.value,
        idempotencyKey,
        allowFallbackOverride
      );

      if (isSseRequested(request, url)) {
        return buildSseOptimizeResponse(result, auth);
      }

      return new Response(JSON.stringify(result), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "x-owner": CWV_OPTIMIZER_OWNER,
          "x-trace-id": auth.traceId,
          "x-correlation-id": auth.correlationId,
          "x-audit-checksum": result.auditChecksum,
          "x-idempotency-replayed": result.deduplicated ? "true" : "false",
        },
      });
    }

    return buildErrorResponse(
      CWV_ERROR_CODES.METHOD_NOT_ALLOWED,
      `HTTP method ${method} is not supported.`,
      405,
      auth
    );
  } catch (error) {
    if (error instanceof CwvOptimizerError) {
      adapter.emitTelemetry("warn", "request_rejected", auth, {
        errorCode: error.code,
        details: { status: error.status, message: error.message },
      });
      return buildErrorResponse(error.code, error.message, error.status, auth);
    }

    adapter.emitTelemetry("error", "unhandled_error", auth, {
      errorCode: CWV_ERROR_CODES.INTERNAL_ERROR,
      details: {
        message: error instanceof Error ? error.message : "Unknown error",
      },
    });
    return buildErrorResponse(
      CWV_ERROR_CODES.INTERNAL_ERROR,
      "An internal error occurred while optimizing Core Web Vitals.",
      500,
      auth
    );
  }
};

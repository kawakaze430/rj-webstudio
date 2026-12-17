import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  F05_ERROR_CODES,
  MAX_PAYLOAD_BYTES,
  R05_F05_ENDPOINT,
  R05_F05_EVENT_TYPE,
  R05_F05_FEATURE_ID,
  R05_F05_OWNER,
  validateMarketplaceVariantRequest,
} from "./component_marketplace_variants_schema";
import type {
  F05ErrorCode,
  MarketplaceVariantRequest,
  MarketplaceVariantResponse,
  PersistedF05StateRecord,
} from "./component_marketplace_variants_schema";
import {
  ComponentMarketplaceVariantsService,
  MarketplaceDomainError,
} from "./component_marketplace_variants_service";
import type { AuditChainIntegrityReport } from "./component_marketplace_variants_service";

export const TIMEOUT_TIERS_MS = {
  FAST: 1500,
  STANDARD: 5000,
  STREAM: 30000,
} as const;

export const REQUIRED_SCOPES = {
  READ: "r05:component_marketplace:read",
  WRITE: "r05:component_marketplace:write",
} as const;

export const CIRCUIT_BREAKER_STATE = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitBreakerState =
  (typeof CIRCUIT_BREAKER_STATE)[keyof typeof CIRCUIT_BREAKER_STATE];

export const FEATURE_FLAG_NAME =
  "r05.f05.component_marketplace_variants.enabled" as const;

export interface TenantAuthContext {
  readonly actorId: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly correlationId: string;
  readonly traceId: string;
}

export interface ErrorEnvelope {
  readonly error: {
    readonly code: F05ErrorCode;
    readonly message: string;
    readonly statusCode: number;
    readonly owner: typeof R05_F05_OWNER;
    readonly featureId: typeof R05_F05_FEATURE_ID;
    readonly correlationId: string;
    readonly traceId: string;
    readonly timestamp: string;
    readonly details?: Readonly<Record<string, string>>;
  };
}

export interface TelemetryEvent {
  readonly eventType: typeof R05_F05_EVENT_TYPE;
  readonly owner: typeof R05_F05_OWNER;
  readonly featureId: typeof R05_F05_FEATURE_ID;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly action: string;
  readonly status: string;
  readonly latencyMs: number;
  readonly timestamp: string;
  readonly metadata: Readonly<Record<string, string | number | boolean>>;
}

export interface StructuredLogEntry {
  readonly level: "info" | "warn" | "error";
  readonly owner: typeof R05_F05_OWNER;
  readonly featureId: typeof R05_F05_FEATURE_ID;
  readonly eventType: typeof R05_F05_EVENT_TYPE;
  readonly correlationId: string;
  readonly traceId: string;
  readonly tenantId: string;
  readonly message: string;
  readonly timestamp: string;
  readonly context?: Readonly<Record<string, string | number | boolean>>;
}

export interface CircuitBreakerSnapshot {
  readonly state: CircuitBreakerState;
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
  readonly resetTimeoutMs: number;
}

export type FeatureFlagEvaluator = (
  flagName: string,
  tenantId: string
) => boolean;

export type UpstreamProviderHook = (
  request: MarketplaceVariantRequest,
  context: TenantAuthContext
) => Promise<void>;

export interface ComponentMarketplaceAdapterOptions {
  readonly service?: ComponentMarketplaceVariantsService;
  readonly featureFlagEvaluator?: FeatureFlagEvaluator;
  readonly upstreamProvider?: UpstreamProviderHook;
  readonly enableOfflineFallback?: boolean;
  readonly retryMaxAttempts?: number;
  readonly retryBaseDelayMs?: number;
  readonly providerTimeoutMs?: number;
  readonly circuitBreakerFailureThreshold?: number;
  readonly circuitBreakerResetTimeoutMs?: number;
  readonly clock?: () => number;
  readonly onTelemetry?: (event: TelemetryEvent) => void;
  readonly onLog?: (entry: StructuredLogEntry) => void;
}

export class ProviderUnavailableError extends Error {
  public readonly code: typeof F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE;

  public constructor(message: string) {
    super(message);
    this.name = "ProviderUnavailableError";
    this.code = F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE;
  }
}

export class CircuitBreaker {
  private state: CircuitBreakerState;
  private consecutiveFailures: number;
  private openedAtMs: number | null;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly clock: () => number;

  public constructor(options?: {
    readonly failureThreshold?: number;
    readonly resetTimeoutMs?: number;
    readonly clock?: () => number;
  }) {
    this.state = CIRCUIT_BREAKER_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.resetTimeoutMs = options?.resetTimeoutMs ?? 30000;
    this.clock = options?.clock ?? (() => Date.now());
  }

  public canExecute = (): boolean => {
    if (this.state === CIRCUIT_BREAKER_STATE.CLOSED) {
      return true;
    }
    if (this.state === CIRCUIT_BREAKER_STATE.OPEN) {
      const now = this.clock();
      if (
        this.openedAtMs !== null &&
        now - this.openedAtMs >= this.resetTimeoutMs
      ) {
        this.state = CIRCUIT_BREAKER_STATE.HALF_OPEN;
        return true;
      }
      return false;
    }
    return true;
  };

  public recordSuccess = (): void => {
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
    this.state = CIRCUIT_BREAKER_STATE.CLOSED;
  };

  public recordFailure = (): void => {
    this.consecutiveFailures += 1;
    if (
      this.state === CIRCUIT_BREAKER_STATE.HALF_OPEN ||
      this.consecutiveFailures >= this.failureThreshold
    ) {
      this.state = CIRCUIT_BREAKER_STATE.OPEN;
      this.openedAtMs = this.clock();
    }
  };

  public getSnapshot = (): CircuitBreakerSnapshot => {
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      openedAtMs: this.openedAtMs,
      resetTimeoutMs: this.resetTimeoutMs,
    };
  };
}

export const buildErrorEnvelope = (params: {
  readonly code: F05ErrorCode;
  readonly message: string;
  readonly statusCode: number;
  readonly correlationId: string;
  readonly traceId: string;
  readonly details?: Readonly<Record<string, string>>;
}): ErrorEnvelope => {
  return {
    error: {
      code: params.code,
      message: params.message,
      statusCode: params.statusCode,
      owner: R05_F05_OWNER,
      featureId: R05_F05_FEATURE_ID,
      correlationId: params.correlationId,
      traceId: params.traceId,
      timestamp: new Date().toISOString(),
      ...(params.details !== undefined ? { details: params.details } : {}),
    },
  };
};

export const authorizeTenantAccess = (
  auth: TenantAuthContext,
  targetTenantId: string,
  requiredScope: string
):
  | { readonly allowed: true }
  | {
      readonly allowed: false;
      readonly statusCode: 403;
      readonly code: typeof F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS;
      readonly message: string;
    } => {
  if (auth.tenantId.trim().length === 0 || auth.actorId.trim().length === 0) {
    return {
      allowed: false,
      statusCode: 403,
      code: F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS,
      message: "Missing authenticated tenant or actor identity",
    };
  }
  if (auth.tenantId !== targetTenantId) {
    return {
      allowed: false,
      statusCode: 403,
      code: F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS,
      message: "Cross-tenant access denied by OWN-13 ReBAC guard",
    };
  }
  if (!auth.scopes.includes(requiredScope)) {
    return {
      allowed: false,
      statusCode: 403,
      code: F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS,
      message: `Missing required scope "${requiredScope}"`,
    };
  }
  return { allowed: true };
};

const delayMs = (ms: number): Promise<void> => {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
};

const runWithTimeout = async <T>(
  operation: () => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timerId = setTimeout(() => {
      reject(
        new ProviderUnavailableError(
          `Upstream marketplace provider timed out after ${timeoutMs}ms`
        )
      );
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation(), timeoutPromise]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
};

export type AdapterResult<T> =
  | { readonly ok: true; readonly statusCode: number; readonly data: T }
  | {
      readonly ok: false;
      readonly statusCode: number;
      readonly envelope: ErrorEnvelope;
    };

export class ComponentMarketplaceVariantsAdapter {
  private readonly service: ComponentMarketplaceVariantsService;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly featureFlagEvaluator: FeatureFlagEvaluator;
  private readonly upstreamProvider: UpstreamProviderHook | undefined;
  private readonly enableOfflineFallback: boolean;
  private readonly retryMaxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly providerTimeoutMs: number;
  private readonly onTelemetry: ((event: TelemetryEvent) => void) | undefined;
  private readonly onLog: ((entry: StructuredLogEntry) => void) | undefined;

  public constructor(options?: ComponentMarketplaceAdapterOptions) {
    this.service =
      options?.service ?? new ComponentMarketplaceVariantsService();
    this.circuitBreaker = new CircuitBreaker({
      failureThreshold: options?.circuitBreakerFailureThreshold ?? 5,
      resetTimeoutMs: options?.circuitBreakerResetTimeoutMs ?? 30000,
      ...(options?.clock !== undefined ? { clock: options.clock } : {}),
    });
    this.featureFlagEvaluator = options?.featureFlagEvaluator ?? (() => true);
    this.upstreamProvider = options?.upstreamProvider;
    this.enableOfflineFallback = options?.enableOfflineFallback ?? true;
    this.retryMaxAttempts = options?.retryMaxAttempts ?? 3;
    this.retryBaseDelayMs = options?.retryBaseDelayMs ?? 15;
    this.providerTimeoutMs =
      options?.providerTimeoutMs ?? TIMEOUT_TIERS_MS.FAST;
    this.onTelemetry = options?.onTelemetry;
    this.onLog = options?.onLog;
  }

  private emitLog = (
    level: "info" | "warn" | "error",
    auth: TenantAuthContext,
    message: string,
    context?: Readonly<Record<string, string | number | boolean>>
  ): void => {
    const entry: StructuredLogEntry = {
      level,
      owner: R05_F05_OWNER,
      featureId: R05_F05_FEATURE_ID,
      eventType: R05_F05_EVENT_TYPE,
      correlationId: auth.correlationId,
      traceId: auth.traceId,
      tenantId: auth.tenantId,
      message,
      timestamp: new Date().toISOString(),
      ...(context !== undefined ? { context } : {}),
    };

    if (this.onLog !== undefined) {
      this.onLog(entry);
      return;
    }

    const serialized = JSON.stringify(entry);
    if (level === "error") {
      console.error(serialized);
    } else if (level === "warn") {
      console.warn(serialized);
    } else {
      console.info(serialized);
    }
  };

  private emitTelemetry = (
    auth: TenantAuthContext,
    action: string,
    status: string,
    latencyMs: number,
    metadata: Readonly<Record<string, string | number | boolean>>
  ): void => {
    if (this.onTelemetry === undefined) {
      return;
    }
    this.onTelemetry({
      eventType: R05_F05_EVENT_TYPE,
      owner: R05_F05_OWNER,
      featureId: R05_F05_FEATURE_ID,
      tenantId: auth.tenantId,
      correlationId: auth.correlationId,
      traceId: auth.traceId,
      action,
      status,
      latencyMs,
      timestamp: new Date().toISOString(),
      metadata,
    });
  };

  private invokeUpstreamWithResilience = async (
    request: MarketplaceVariantRequest,
    auth: TenantAuthContext
  ): Promise<void> => {
    if (this.upstreamProvider === undefined) {
      return;
    }

    if (!this.circuitBreaker.canExecute()) {
      throw new ProviderUnavailableError(
        "OWN13 circuit breaker is OPEN after consecutive provider failures"
      );
    }

    const provider = this.upstreamProvider;
    let lastError: unknown;
    const totalAttempts = 1 + this.retryMaxAttempts;

    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        await runWithTimeout(
          () => provider(request, auth),
          this.providerTimeoutMs
        );
        this.circuitBreaker.recordSuccess();
        return;
      } catch (err) {
        lastError = err;
        if (attempt < this.retryMaxAttempts) {
          const exponential = this.retryBaseDelayMs * Math.pow(2, attempt);
          const jitter = Math.floor(Math.random() * this.retryBaseDelayMs);
          await delayMs(exponential + jitter);
        }
      }
    }

    this.circuitBreaker.recordFailure();
    const message =
      lastError instanceof Error
        ? lastError.message
        : "Upstream marketplace provider unavailable";
    throw new ProviderUnavailableError(message);
  };

  public evaluateVariants = async (
    auth: TenantAuthContext,
    rawInput: unknown
  ): Promise<AdapterResult<MarketplaceVariantResponse>> => {
    const startMs = performance.now();

    if (!this.featureFlagEvaluator(FEATURE_FLAG_NAME, auth.tenantId)) {
      const envelope = buildErrorEnvelope({
        code: F05_ERROR_CODES.OWN13_FEATURE_DISABLED,
        message: "R05-F05 component marketplace variants feature is disabled",
        statusCode: 503,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
      });
      this.emitTelemetry(
        auth,
        "evaluate_variants",
        "FEATURE_DISABLED",
        performance.now() - startMs,
        { flag: FEATURE_FLAG_NAME }
      );
      return { ok: false, statusCode: 503, envelope };
    }

    const validation = validateMarketplaceVariantRequest(rawInput);
    if (!validation.ok) {
      const statusCode =
        validation.code === F05_ERROR_CODES.OWN13_PAYLOAD_TOO_LARGE ? 413 : 400;
      const envelope = buildErrorEnvelope({
        code: validation.code,
        message: validation.message,
        statusCode,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
        ...(validation.details !== undefined
          ? { details: validation.details }
          : {}),
      });
      this.emitLog("warn", auth, validation.message, { code: validation.code });
      return { ok: false, statusCode, envelope };
    }

    const request = validation.value;
    const authz = authorizeTenantAccess(
      auth,
      request.tenantId,
      REQUIRED_SCOPES.WRITE
    );
    if (!authz.allowed) {
      const envelope = buildErrorEnvelope({
        code: authz.code,
        message: authz.message,
        statusCode: authz.statusCode,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
      });
      this.emitLog("warn", auth, authz.message, {
        code: authz.code,
        targetTenantId: request.tenantId,
      });
      return { ok: false, statusCode: 403, envelope };
    }

    try {
      const response = await this.service.evaluateAndPersist(request, {
        beforeEvaluateHook: async () => {
          await this.invokeUpstreamWithResilience(request, auth);
        },
      });
      const latencyMs = performance.now() - startMs;
      this.emitLog("info", auth, "Evaluated marketplace component variants", {
        recordId: response.recordId,
        status: response.status,
        replayed: response.replayed,
      });
      this.emitTelemetry(
        auth,
        "evaluate_variants",
        response.status,
        latencyMs,
        {
          recordId: response.recordId,
          replayed: response.replayed,
          fallbackUsed: response.fallbackUsed,
          variantCount: response.evaluatedVariants.length,
        }
      );
      return {
        ok: true,
        statusCode: response.replayed ? 200 : 201,
        data: response,
      };
    } catch (err) {
      if (err instanceof ProviderUnavailableError) {
        if (this.enableOfflineFallback) {
          try {
            const fallbackResponse =
              this.service.executeDeterministicOfflineFallback(
                request,
                err.message
              );
            const latencyMs = performance.now() - startMs;
            this.emitLog(
              "warn",
              auth,
              "Executed deterministic offline fallback after provider failure",
              {
                recordId: fallbackResponse.recordId,
                providerErrorCode: F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
              }
            );
            this.emitTelemetry(
              auth,
              "evaluate_variants_fallback",
              fallbackResponse.status,
              latencyMs,
              {
                recordId: fallbackResponse.recordId,
                fallbackUsed: true,
                providerErrorCode: F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
              }
            );
            return {
              ok: true,
              statusCode: 200,
              data: fallbackResponse,
            };
          } catch (fallbackErr) {
            if (fallbackErr instanceof MarketplaceDomainError) {
              const envelope = buildErrorEnvelope({
                code: fallbackErr.code,
                message: fallbackErr.message,
                statusCode: fallbackErr.statusCode,
                correlationId: auth.correlationId,
                traceId: auth.traceId,
                ...(fallbackErr.details !== undefined
                  ? { details: fallbackErr.details }
                  : {}),
              });
              return {
                ok: false,
                statusCode: fallbackErr.statusCode,
                envelope,
              };
            }
          }
        }

        const envelope = buildErrorEnvelope({
          code: F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
          message: err.message,
          statusCode: 503,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
          details: {
            circuitState: this.circuitBreaker.getSnapshot().state,
          },
        });
        this.emitLog("error", auth, err.message, {
          code: F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
          circuitState: this.circuitBreaker.getSnapshot().state,
        });
        this.emitTelemetry(
          auth,
          "evaluate_variants",
          F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
          performance.now() - startMs,
          { circuitState: this.circuitBreaker.getSnapshot().state }
        );
        return { ok: false, statusCode: 503, envelope };
      }

      if (err instanceof MarketplaceDomainError) {
        const envelope = buildErrorEnvelope({
          code: err.code,
          message: err.message,
          statusCode: err.statusCode,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
          ...(err.details !== undefined ? { details: err.details } : {}),
        });
        this.emitLog("warn", auth, err.message, { code: err.code });
        this.emitTelemetry(
          auth,
          "evaluate_variants",
          err.code,
          performance.now() - startMs,
          { statusCode: err.statusCode }
        );
        return { ok: false, statusCode: err.statusCode, envelope };
      }

      const envelope = buildErrorEnvelope({
        code: F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE,
        message:
          err instanceof Error ? err.message : "Unexpected evaluation failure",
        statusCode: 500,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
      });
      return { ok: false, statusCode: 500, envelope };
    }
  };

  public getRecord = (
    auth: TenantAuthContext,
    recordId: string
  ): AdapterResult<PersistedF05StateRecord> => {
    const authz = authorizeTenantAccess(
      auth,
      auth.tenantId,
      REQUIRED_SCOPES.READ
    );
    if (!authz.allowed) {
      return {
        ok: false,
        statusCode: 403,
        envelope: buildErrorEnvelope({
          code: authz.code,
          message: authz.message,
          statusCode: 403,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
        }),
      };
    }

    const lookup = this.service.getRecordForTenant(recordId, auth.tenantId);
    if (lookup.status === "NOT_FOUND") {
      return {
        ok: false,
        statusCode: 404,
        envelope: buildErrorEnvelope({
          code: F05_ERROR_CODES.OWN13_RESOURCE_NOT_FOUND,
          message: `Record "${recordId}" not found`,
          statusCode: 404,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
        }),
      };
    }
    if (lookup.status === "FORBIDDEN") {
      this.emitLog("warn", auth, "Blocked cross-tenant IDOR read attempt", {
        recordId,
        code: F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS,
      });
      return {
        ok: false,
        statusCode: 403,
        envelope: buildErrorEnvelope({
          code: F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS,
          message: "Access to another tenant's state record is forbidden",
          statusCode: 403,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
        }),
      };
    }

    return { ok: true, statusCode: 200, data: lookup.record };
  };

  public listRecords = (
    auth: TenantAuthContext
  ): AdapterResult<{
    readonly endpoint: typeof R05_F05_ENDPOINT;
    readonly tenantId: string;
    readonly records: readonly PersistedF05StateRecord[];
    readonly auditIntegrity: AuditChainIntegrityReport;
  }> => {
    const authz = authorizeTenantAccess(
      auth,
      auth.tenantId,
      REQUIRED_SCOPES.READ
    );
    if (!authz.allowed) {
      return {
        ok: false,
        statusCode: 403,
        envelope: buildErrorEnvelope({
          code: authz.code,
          message: authz.message,
          statusCode: 403,
          correlationId: auth.correlationId,
          traceId: auth.traceId,
        }),
      };
    }

    return {
      ok: true,
      statusCode: 200,
      data: {
        endpoint: R05_F05_ENDPOINT,
        tenantId: auth.tenantId,
        records: this.service.listRecordsForTenant(auth.tenantId),
        auditIntegrity: this.service.verifyAuditChainIntegrity(),
      },
    };
  };

  public getCircuitBreakerSnapshot = (): CircuitBreakerSnapshot => {
    return this.circuitBreaker.getSnapshot();
  };

  public getService = (): ComponentMarketplaceVariantsService => {
    return this.service;
  };
}

const extractAuthContext = (request: Request): TenantAuthContext => {
  const tenantId = request.headers.get("x-tenant-id") ?? "";
  const actorId = request.headers.get("x-actor-id") ?? "";
  const rawScopes = request.headers.get("x-auth-scopes") ?? "";
  const scopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  const correlationId =
    request.headers.get("x-correlation-id") ?? `corr_${randomUUID()}`;
  const traceId = request.headers.get("x-trace-id") ?? `trace_${randomUUID()}`;

  return {
    actorId,
    tenantId,
    scopes,
    correlationId,
    traceId,
  };
};

const wantsSseStream = (request: Request): boolean => {
  const accept = request.headers.get("accept") ?? "";
  if (accept.includes("text/event-stream")) {
    return true;
  }
  const url = new URL(request.url);
  return url.searchParams.get("stream") === "1";
};

const formatSseEvent = (eventName: string, data: unknown): string => {
  return `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
};

const createJsonResponse = (
  body: unknown,
  status: number,
  auth: TenantAuthContext,
  extraHeaders?: Readonly<Record<string, string>>
): Response => {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "x-correlation-id": auth.correlationId,
    "x-trace-id": auth.traceId,
    "x-owner": R05_F05_OWNER,
  });
  if (extraHeaders !== undefined) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
};

const createSseResponse = (
  frames: readonly string[],
  auth: TenantAuthContext
): Response => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(frame));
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
      "x-correlation-id": auth.correlationId,
      "x-trace-id": auth.traceId,
      "x-owner": R05_F05_OWNER,
    },
  });
};

export const handleComponentMarketplaceHttpRequest = async (
  request: Request,
  adapter: ComponentMarketplaceVariantsAdapter
): Promise<Response> => {
  const auth = extractAuthContext(request);
  const method = request.method.toUpperCase();

  if (method === "GET") {
    const url = new URL(request.url);
    const recordId = url.searchParams.get("recordId");

    if (recordId !== null && recordId.length > 0) {
      const result = adapter.getRecord(auth, recordId);
      if (!result.ok) {
        return createJsonResponse(result.envelope, result.statusCode, auth);
      }
      if (wantsSseStream(request)) {
        const frames = [
          formatSseEvent("progress", {
            eventType: R05_F05_EVENT_TYPE,
            stage: "record_fetched",
            recordId: result.data.id,
            correlationId: auth.correlationId,
          }),
          formatSseEvent("complete", {
            eventType: R05_F05_EVENT_TYPE,
            record: result.data,
            correlationId: auth.correlationId,
          }),
        ];
        return createSseResponse(frames, auth);
      }
      return createJsonResponse(result.data, result.statusCode, auth);
    }

    const listResult = adapter.listRecords(auth);
    if (!listResult.ok) {
      return createJsonResponse(
        listResult.envelope,
        listResult.statusCode,
        auth
      );
    }

    if (wantsSseStream(request)) {
      const frames: string[] = [
        formatSseEvent("progress", {
          eventType: R05_F05_EVENT_TYPE,
          stage: "listing_records",
          count: listResult.data.records.length,
          correlationId: auth.correlationId,
        }),
      ];
      for (const rec of listResult.data.records) {
        frames.push(
          formatSseEvent("record", {
            eventType: R05_F05_EVENT_TYPE,
            record: rec,
          })
        );
      }
      frames.push(
        formatSseEvent("complete", {
          eventType: R05_F05_EVENT_TYPE,
          auditIntegrity: listResult.data.auditIntegrity,
          totalRecords: listResult.data.records.length,
          correlationId: auth.correlationId,
        })
      );
      return createSseResponse(frames, auth);
    }

    return createJsonResponse(listResult.data, listResult.statusCode, auth);
  }

  if (method === "POST") {
    const rawBody = await request.text();
    const byteLength = Buffer.byteLength(rawBody, "utf8");
    if (byteLength > MAX_PAYLOAD_BYTES) {
      const envelope = buildErrorEnvelope({
        code: F05_ERROR_CODES.OWN13_PAYLOAD_TOO_LARGE,
        message: `Payload size ${byteLength} bytes exceeds limit of ${MAX_PAYLOAD_BYTES} bytes`,
        statusCode: 413,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
      });
      return createJsonResponse(envelope, 413, auth);
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(rawBody);
    } catch {
      const envelope = buildErrorEnvelope({
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: "Request body must be valid JSON",
        statusCode: 400,
        correlationId: auth.correlationId,
        traceId: auth.traceId,
      });
      return createJsonResponse(envelope, 400, auth);
    }

    const headerIdempotencyKey = request.headers.get("idempotency-key");
    if (
      typeof parsedBody === "object" &&
      parsedBody !== null &&
      !Array.isArray(parsedBody) &&
      headerIdempotencyKey !== null &&
      headerIdempotencyKey.trim().length > 0 &&
      !("idempotencyKey" in parsedBody)
    ) {
      parsedBody = {
        ...parsedBody,
        idempotencyKey: headerIdempotencyKey.trim(),
      };
    }

    const result = await adapter.evaluateVariants(auth, parsedBody);
    if (!result.ok) {
      return createJsonResponse(result.envelope, result.statusCode, auth);
    }

    if (wantsSseStream(request)) {
      const frames = [
        formatSseEvent("progress", {
          eventType: R05_F05_EVENT_TYPE,
          stage: "validated_and_verified",
          recordId: result.data.recordId,
          dagOrder: result.data.dagOrder,
          correlationId: auth.correlationId,
        }),
        formatSseEvent("progress", {
          eventType: R05_F05_EVENT_TYPE,
          stage: "audit_committed",
          auditChecksum: result.data.auditChecksum,
          auditChainLength: result.data.auditChainLength,
          correlationId: auth.correlationId,
        }),
        formatSseEvent("complete", {
          eventType: R05_F05_EVENT_TYPE,
          result: result.data,
          correlationId: auth.correlationId,
        }),
      ];
      return createSseResponse(frames, auth);
    }

    return createJsonResponse(result.data, result.statusCode, auth, {
      "x-idempotency-replayed": result.data.replayed ? "true" : "false",
      "x-audit-checksum": result.data.auditChecksum,
    });
  }

  const methodEnvelope = buildErrorEnvelope({
    code: F05_ERROR_CODES.OWN13_METHOD_NOT_ALLOWED,
    message: `HTTP method ${method} is not allowed on ${R05_F05_ENDPOINT}`,
    statusCode: 405,
    correlationId: auth.correlationId,
    traceId: auth.traceId,
  });
  return createJsonResponse(methodEnvelope, 405, auth, {
    allow: "GET, POST",
  });
};

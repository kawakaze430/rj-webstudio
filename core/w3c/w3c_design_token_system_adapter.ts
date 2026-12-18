/* oxlint-disable unicorn/filename-case */

import { randomUUID } from "node:crypto";
import { DagValidationError } from "./compiler-dag";
import { EventEmitter } from "node:events";
import {
  AST_TAGGER_CONTRACT_ID,
  DTCG_CONTRACT_ID,
  FEATURE_ID,
  OWNER_ID,
  W3C_EVENT_TYPE,
  validateCompileTokensRequest,
} from "./w3c_design_token_system_schema.js";
import type {
  CompileTokensOutput,
  CompileTokensRequest,
  PersistedStateRecord,
  StateMachineStatus,
} from "./w3c_design_token_system_schema.js";
import { W3cServiceError } from "./w3c_design_token_system_service.js";
import type {
  CompileHooks,
  ProgressHook,
  W3cDesignTokenSystemService,
} from "./w3c_design_token_system_service.js";

export type W3cScope = "w3c:tokens:write" | "w3c:tokens:read";

export type AuthContext = {
  tenantId: string;
  actorId: string;
  scopes: readonly string[];
  traceId?: string;
  correlationId?: string;
};

export const TIMEOUT_TIERS_MS = {
  fast: 1500,
  standard: 5000,
  long: 30000,
} as const;

export type TimeoutTier = keyof typeof TIMEOUT_TIERS_MS;

export const OFFLINE_FALLBACK_BUDGET_MS = 500;

export type W3cErrorEnvelope = {
  error: {
    code: string;
    owner: typeof OWNER_ID;
    feature: typeof FEATURE_ID;
    message: string;
    retryable: boolean;
    traceId: string;
    correlationId: string;
    details?: unknown;
  };
};

export type W3cTelemetryEvent = {
  type: typeof W3C_EVENT_TYPE;
  specversion: "1.0";
  source: "rj-webstudio/core/w3c";
  id: string;
  time: string;
  tenantId: string;
  traceId: string;
  correlationId: string;
  data: {
    executionId: string;
    stage: StateMachineStatus;
    progressPercent: number;
    checksum: string;
    fallbackUsed: boolean;
    deduplicated: boolean;
    message: string;
  };
};

export type W3cTelemetryListener = (event: W3cTelemetryEvent) => void;

export type W3cAdapterErrorOptions = {
  statusCode: number;
  code: string;
  message: string;
  retryable: boolean;
  traceId?: string;
  correlationId?: string;
  details?: unknown;
};

export class W3cAdapterError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly traceId: string;
  public readonly correlationId: string;
  public readonly details?: unknown;

  constructor(options: W3cAdapterErrorOptions) {
    super(options.message);
    this.name = "W3cAdapterError";
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.retryable = options.retryable;
    this.traceId = options.traceId ?? randomUUID();
    this.correlationId = options.correlationId ?? randomUUID();
    this.details = options.details;
  }

  public toEnvelope(): W3cErrorEnvelope {
    return createErrorEnvelope({
      code: this.code,
      message: this.message,
      retryable: this.retryable,
      traceId: this.traceId,
      correlationId: this.correlationId,
      details: this.details,
    });
  }
}

export const createErrorEnvelope = (params: {
  code: string;
  message: string;
  retryable: boolean;
  traceId: string;
  correlationId: string;
  details?: unknown;
}): W3cErrorEnvelope => {
  const errorPayload: W3cErrorEnvelope["error"] = {
    code: params.code,
    owner: OWNER_ID,
    feature: FEATURE_ID,
    message: params.message,
    retryable: params.retryable,
    traceId: params.traceId,
    correlationId: params.correlationId,
  };
  if (params.details !== undefined) {
    errorPayload.details = params.details;
  }
  return { error: errorPayload };
};

export const toW3cErrorEnvelope = (
  error: unknown,
  traceId: string,
  correlationId: string
): { statusCode: number; envelope: W3cErrorEnvelope } => {
  if (error instanceof W3cAdapterError) {
    return {
      statusCode: error.statusCode,
      envelope: createErrorEnvelope({
        code: error.code,
        message: error.message,
        retryable: error.retryable,
        traceId: error.traceId || traceId,
        correlationId: error.correlationId || correlationId,
        details: error.details,
      }),
    };
  }
  if (error instanceof DagValidationError) {
    return {
      statusCode: 422,
      envelope: createErrorEnvelope({
        code: error.code,
        message: error.message,
        retryable: false,
        traceId,
        correlationId,
        details: { path: error.path },
      }),
    };
  }
  if (error instanceof W3cServiceError) {
    return {
      statusCode: error.statusCode,
      envelope: createErrorEnvelope({
        code: error.code,
        message: error.message,
        retryable: error.statusCode >= 500,
        traceId,
        correlationId,
        details: error.issues.length > 0 ? error.issues : undefined,
      }),
    };
  }
  const message =
    error instanceof Error ? error.message : "Unexpected W3C token error";
  return {
    statusCode: 500,
    envelope: createErrorEnvelope({
      code: "OWN13_INTERNAL_ERROR",
      message,
      retryable: true,
      traceId,
      correlationId,
    }),
  };
};

/**
 * [SES-1] Strict Authz / ReBAC tenant guard preventing cross-tenant IDOR.
 */
export const authorizeTenantAction = (
  auth: AuthContext,
  requestedTenantId: string,
  requiredScope: W3cScope
): void => {
  const traceId = auth.traceId ?? randomUUID();
  const correlationId = auth.correlationId ?? randomUUID();

  if (
    typeof auth.tenantId !== "string" ||
    auth.tenantId.trim().length === 0 ||
    typeof auth.actorId !== "string" ||
    auth.actorId.trim().length === 0
  ) {
    throw new W3cAdapterError({
      statusCode: 401,
      code: "OWN13_UNAUTHORIZED",
      message: "Authenticated tenantId and actorId are required",
      retryable: false,
      traceId,
      correlationId,
    });
  }

  if (
    typeof requestedTenantId !== "string" ||
    requestedTenantId.trim().length === 0 ||
    requestedTenantId !== auth.tenantId
  ) {
    throw new W3cAdapterError({
      statusCode: 403,
      code: "OWN13_FORBIDDEN_TENANT_ACCESS",
      message: "Cross-tenant access denied by ReBAC tenant guard",
      retryable: false,
      traceId,
      correlationId,
      details: {
        authenticatedTenantId: auth.tenantId,
        requestedTenantId,
      },
    });
  }

  if (!Array.isArray(auth.scopes) || !auth.scopes.includes(requiredScope)) {
    throw new W3cAdapterError({
      statusCode: 403,
      code: "OWN13_FORBIDDEN_TENANT_ACCESS",
      message: `Missing required scope: ${requiredScope}`,
      retryable: false,
      traceId,
      correlationId,
      details: {
        requiredScope,
      },
    });
  }
};

export type CircuitBreakerState = "CLOSED" | "OPEN" | "HALF_OPEN";

export type CircuitBreakerSnapshot = {
  state: CircuitBreakerState;
  consecutiveFailures: number;
  failureThreshold: number;
  cooldownMs: number;
  openedAtMs: number | null;
  nextProbeAtMs: number | null;
};

export type CircuitBreakerOptions = {
  failureThreshold?: number;
  cooldownMs?: number;
  now?: () => number;
};

/**
 * [SES-2] Deterministic circuit breaker: opens after `failureThreshold`
 * consecutive failures (default 5) for `cooldownMs` (default 30,000ms), then
 * allows a half-open probe.
 */
export class CircuitBreaker {
  private readonly failureThreshold: number;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private state: CircuitBreakerState;
  private consecutiveFailures: number;
  private openedAtMs: number | null;

  constructor(options?: CircuitBreakerOptions) {
    this.failureThreshold = options?.failureThreshold ?? 5;
    this.cooldownMs = options?.cooldownMs ?? 30000;
    this.now = options?.now ?? (() => Date.now());
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  private evaluateCooldown(): void {
    if (this.state === "OPEN" && this.openedAtMs !== null) {
      if (this.now() - this.openedAtMs >= this.cooldownMs) {
        this.state = "HALF_OPEN";
      }
    }
  }

  public getState(): CircuitBreakerState {
    this.evaluateCooldown();
    return this.state;
  }

  public canExecute(): boolean {
    this.evaluateCooldown();
    return this.state !== "OPEN";
  }

  public recordSuccess(): void {
    this.consecutiveFailures = 0;
    this.state = "CLOSED";
    this.openedAtMs = null;
  }

  public recordFailure(): void {
    this.consecutiveFailures += 1;
    if (
      this.state === "HALF_OPEN" ||
      this.consecutiveFailures >= this.failureThreshold
    ) {
      this.state = "OPEN";
      this.openedAtMs = this.now();
    }
  }

  public reset(): void {
    this.state = "CLOSED";
    this.consecutiveFailures = 0;
    this.openedAtMs = null;
  }

  public getSnapshot(): CircuitBreakerSnapshot {
    this.evaluateCooldown();
    return {
      state: this.state,
      consecutiveFailures: this.consecutiveFailures,
      failureThreshold: this.failureThreshold,
      cooldownMs: this.cooldownMs,
      openedAtMs: this.openedAtMs,
      nextProbeAtMs:
        this.state === "OPEN" && this.openedAtMs !== null
          ? this.openedAtMs + this.cooldownMs
          : null,
    };
  }
}

const defaultSleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => {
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
      reject(new Error(`Operation exceeded timeout budget of ${timeoutMs}ms`));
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

export type JitteredRetryOptions = {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
  shouldRetry?: (error: unknown) => boolean;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

/**
 * [SES-2] Executes an async operation with bounded exponential backoff,
 * jittered retries (default 3 attempts), and per-attempt timeout enforcement.
 */
export const withJitteredRetry = async <T>(
  operation: (attempt: number) => Promise<T>,
  options?: JitteredRetryOptions
): Promise<T> => {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 3);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 25);
  const maxDelayMs = Math.max(baseDelayMs, options?.maxDelayMs ?? 250);
  const timeoutMs = Math.max(
    1,
    options?.timeoutMs ?? TIMEOUT_TIERS_MS.standard
  );
  const shouldRetry =
    options?.shouldRetry ??
    ((error: unknown): boolean => {
      if (error instanceof W3cAdapterError) {
        return error.retryable;
      }
      if (error instanceof DagValidationError) {
        return false;
      }
      if (error instanceof W3cServiceError) {
        return error.statusCode >= 500;
      }
      return true;
    });
  const sleep = options?.sleep ?? defaultSleep;
  const random = options?.random ?? Math.random;

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await runWithTimeout(() => operation(attempt), timeoutMs);
    } catch (error) {
      lastError = error;
      if (attempt >= maxAttempts || !shouldRetry(error)) {
        throw error;
      }
      const exponential = Math.min(
        maxDelayMs,
        baseDelayMs * 2 ** (attempt - 1)
      );
      const jitterFactor = 0.5 + random() * 0.5;
      const delayMs = Math.max(1, Math.floor(exponential * jitterFactor));
      await sleep(delayMs);
    }
  }

  throw lastError;
};

const defaultIsFeatureEnabled = (): boolean => {
  const raw = process.env.W3C_DESIGN_TOKEN_SYSTEM_ENABLED;
  if (raw === undefined) {
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized !== "false" && normalized !== "0" && normalized !== "off";
};

const logStructured = (
  level: "info" | "warn" | "error",
  payload: {
    event: string;
    tenantId: string;
    traceId: string;
    correlationId: string;
    message: string;
    details?: Record<string, unknown>;
  }
): void => {
  const entry = JSON.stringify({
    level,
    owner: OWNER_ID,
    feature: FEATURE_ID,
    source: "rj-webstudio/core/w3c",
    event: payload.event,
    tenantId: payload.tenantId,
    traceId: payload.traceId,
    correlationId: payload.correlationId,
    message: payload.message,
    details: payload.details,
    timestamp: new Date().toISOString(),
  });
  if (level === "error") {
    console.error(entry);
    return;
  }
  if (level === "warn") {
    console.warn(entry);
    return;
  }
  console.info(entry);
};

export type W3cDesignTokenSystemAdapterOptions = {
  service: W3cDesignTokenSystemService;
  circuitBreaker?: CircuitBreaker;
  isFeatureEnabled?: () => boolean;
  enableOfflineFallback?: boolean;
  timeoutMs?: number;
  retryMaxAttempts?: number;
  retryBaseDelayMs?: number;
  compileExecutor?: (
    request: CompileTokensRequest,
    hooks?: CompileHooks
  ) => Promise<CompileTokensOutput>;
};

export type ExecuteCompileOptions = {
  onEvent?: W3cTelemetryListener;
  timeoutTier?: TimeoutTier;
  simulatePoolFailure?: boolean;
};

export type W3cHealthStatus = {
  status: "ok" | "degraded";
  owner: typeof OWNER_ID;
  feature: typeof FEATURE_ID;
  featureEnabled: boolean;
  contracts: {
    dtcg: typeof DTCG_CONTRACT_ID;
    astTagger: typeof AST_TAGGER_CONTRACT_ID;
  };
  eventType: typeof W3C_EVENT_TYPE;
  circuitBreaker: CircuitBreakerSnapshot;
  timestamp: string;
};

/**
 * [SES-1][SES-2][SES-3] Production adapter orchestrating ReBAC tenant guard,
 * circuit breaker + jittered retries + deterministic `< 500ms` offline
 * fallback, feature flag gating, and CloudEvents-compatible telemetry.
 */
export class W3cDesignTokenSystemAdapter {
  private readonly service: W3cDesignTokenSystemService;
  private readonly circuitBreaker: CircuitBreaker;
  private readonly isFeatureEnabled: () => boolean;
  private readonly enableOfflineFallback: boolean;
  private readonly timeoutMs: number;
  private readonly retryMaxAttempts: number;
  private readonly retryBaseDelayMs: number;
  private readonly compileExecutor?: (
    request: CompileTokensRequest,
    hooks?: CompileHooks
  ) => Promise<CompileTokensOutput>;
  private readonly emitter: EventEmitter;

  constructor(options: W3cDesignTokenSystemAdapterOptions) {
    this.service = options.service;
    this.circuitBreaker = options.circuitBreaker ?? new CircuitBreaker();
    this.isFeatureEnabled = options.isFeatureEnabled ?? defaultIsFeatureEnabled;
    this.enableOfflineFallback = options.enableOfflineFallback ?? true;
    this.timeoutMs = options.timeoutMs ?? TIMEOUT_TIERS_MS.standard;
    this.retryMaxAttempts = options.retryMaxAttempts ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 25;
    this.compileExecutor = options.compileExecutor;
    this.emitter = new EventEmitter();
    this.emitter.setMaxListeners(100);
  }

  private publishTelemetry(
    event: W3cTelemetryEvent,
    directListener?: W3cTelemetryListener
  ): void {
    if (directListener) {
      directListener(event);
    }
    this.emitter.emit(W3C_EVENT_TYPE, event);
  }

  private buildTelemetryEvent(params: {
    tenantId: string;
    traceId: string;
    correlationId: string;
    executionId: string;
    stage: StateMachineStatus;
    progressPercent: number;
    checksum: string;
    fallbackUsed: boolean;
    deduplicated: boolean;
    message: string;
  }): W3cTelemetryEvent {
    return {
      type: W3C_EVENT_TYPE,
      specversion: "1.0",
      source: "rj-webstudio/core/w3c",
      id: randomUUID(),
      time: new Date().toISOString(),
      tenantId: params.tenantId,
      traceId: params.traceId,
      correlationId: params.correlationId,
      data: {
        executionId: params.executionId,
        stage: params.stage,
        progressPercent: params.progressPercent,
        checksum: params.checksum,
        fallbackUsed: params.fallbackUsed,
        deduplicated: params.deduplicated,
        message: params.message,
      },
    };
  }

  private async runOfflineFallback(
    request: CompileTokensRequest,
    reason: string,
    traceId: string,
    correlationId: string,
    onEvent?: W3cTelemetryListener
  ): Promise<CompileTokensOutput> {
    const startedAt = Date.now();
    const fallbackProgressHook: ProgressHook = (update) => {
      const event = this.buildTelemetryEvent({
        tenantId: update.tenantId,
        traceId,
        correlationId,
        executionId: update.executionId,
        stage: update.stage,
        progressPercent: update.progressPercent,
        checksum: update.checksum,
        fallbackUsed: true,
        deduplicated: false,
        message: update.message,
      });
      this.publishTelemetry(event, onEvent);
    };

    const fallbackOutput = await runWithTimeout(
      () =>
        Promise.resolve(
          this.service.compileDeterministicOfflineFallback(
            request,
            reason,
            fallbackProgressHook
          )
        ),
      OFFLINE_FALLBACK_BUDGET_MS
    );
    const elapsedMs = Date.now() - startedAt;

    logStructured("warn", {
      event: "w3c_tokens_degraded_fallback",
      tenantId: request.tenantId,
      traceId,
      correlationId,
      message: "Served deterministic offline fallback for W3C design tokens",
      details: {
        reason,
        elapsedMs,
        executionId: fallbackOutput.executionId,
        checksum: fallbackOutput.auditChecksum,
        circuitState: this.circuitBreaker.getState(),
      },
    });

    return fallbackOutput;
  }

  public async executeCompile(
    auth: AuthContext,
    rawRequest: unknown,
    options?: ExecuteCompileOptions
  ): Promise<CompileTokensOutput> {
    const traceId = auth.traceId ?? randomUUID();
    const correlationId = auth.correlationId ?? randomUUID();

    if (!this.isFeatureEnabled()) {
      throw new W3cAdapterError({
        statusCode: 503,
        code: "OWN13_FEATURE_DISABLED",
        message: "W3C Design Token System feature flag is disabled",
        retryable: false,
        traceId,
        correlationId,
      });
    }

    const validation = validateCompileTokensRequest(rawRequest);
    if (!validation.ok) {
      throw new W3cAdapterError({
        statusCode: 400,
        code: "OWN13_INVALID_REQUEST",
        message: "Design token compile request failed schema validation",
        retryable: false,
        traceId,
        correlationId,
        details: validation.issues,
      });
    }
    const validatedRequest = validation.data;

    authorizeTenantAction(
      { ...auth, traceId, correlationId },
      validatedRequest.tenantId,
      "w3c:tokens:write"
    );

    if (!this.circuitBreaker.canExecute()) {
      if (this.enableOfflineFallback) {
        return this.runOfflineFallback(
          validatedRequest,
          "CIRCUIT_OPEN",
          traceId,
          correlationId,
          options?.onEvent
        );
      }
      throw new W3cAdapterError({
        statusCode: 503,
        code: "OWN13_PROVIDER_UNAVAILABLE",
        message:
          "W3C Design Token System circuit breaker is open and fallback is disabled",
        retryable: true,
        traceId,
        correlationId,
        details: {
          circuitBreaker: this.circuitBreaker.getSnapshot(),
        },
      });
    }

    const effectiveTimeoutMs = options?.timeoutTier
      ? TIMEOUT_TIERS_MS[options.timeoutTier]
      : this.timeoutMs;

    let emittedTerminalEvent = false;

    const progressHook: ProgressHook = (update) => {
      if (
        update.stage === "COMPLETED" ||
        update.stage === "DEGRADED_FALLBACK" ||
        update.stage === "FAILED"
      ) {
        emittedTerminalEvent = true;
      }
      const event = this.buildTelemetryEvent({
        tenantId: update.tenantId,
        traceId,
        correlationId,
        executionId: update.executionId,
        stage: update.stage,
        progressPercent: update.progressPercent,
        checksum: update.checksum,
        fallbackUsed: update.stage === "DEGRADED_FALLBACK",
        deduplicated: false,
        message: update.message,
      });
      this.publishTelemetry(event, options?.onEvent);
    };

    const compileHooks: CompileHooks = {
      onProgress: progressHook,
    };

    try {
      const output = await withJitteredRetry(
        async () => {
          if (options?.simulatePoolFailure) {
            throw new W3cAdapterError({
              statusCode: 503,
              code: "OWN13_PROVIDER_UNAVAILABLE",
              message: "Simulated Webstudio compiler pool degradation",
              retryable: true,
              traceId,
              correlationId,
            });
          }
          if (this.compileExecutor) {
            return this.compileExecutor(validatedRequest, compileHooks);
          }
          return this.service.compile(validatedRequest, compileHooks);
        },
        {
          maxAttempts: this.retryMaxAttempts,
          baseDelayMs: this.retryBaseDelayMs,
          timeoutMs: effectiveTimeoutMs,
        }
      );

      this.circuitBreaker.recordSuccess();

      if (!emittedTerminalEvent) {
        const terminalEvent = this.buildTelemetryEvent({
          tenantId: output.tenantId,
          traceId,
          correlationId,
          executionId: output.executionId,
          stage: output.status,
          progressPercent: 100,
          checksum: output.auditChecksum,
          fallbackUsed: output.fallbackUsed,
          deduplicated: output.deduplicated,
          message: output.deduplicated
            ? "Returned deduplicated W3C design token compilation"
            : "W3C design token compilation completed",
        });
        this.publishTelemetry(terminalEvent, options?.onEvent);
      }

      logStructured("info", {
        event: "w3c_tokens_compile_succeeded",
        tenantId: output.tenantId,
        traceId,
        correlationId,
        message: "Compiled W3C design tokens",
        details: {
          executionId: output.executionId,
          checksum: output.auditChecksum,
          deduplicated: output.deduplicated,
          fallbackUsed: output.fallbackUsed,
        },
      });

      return output;
    } catch (error) {
      if (
        error instanceof DagValidationError ||
        (error instanceof W3cAdapterError && !error.retryable) ||
        (error instanceof W3cServiceError && error.statusCode < 500)
      ) {
        throw error;
      }

      this.circuitBreaker.recordFailure();
      const reason =
        error instanceof Error
          ? error.message
          : "Webstudio compiler pool unavailable";

      if (this.enableOfflineFallback) {
        return this.runOfflineFallback(
          validatedRequest,
          reason,
          traceId,
          correlationId,
          options?.onEvent
        );
      }

      logStructured("error", {
        event: "w3c_tokens_provider_unavailable",
        tenantId: validatedRequest.tenantId,
        traceId,
        correlationId,
        message: reason,
        details: {
          circuitState: this.circuitBreaker.getState(),
        },
      });

      throw new W3cAdapterError({
        statusCode: 503,
        code: "OWN13_PROVIDER_UNAVAILABLE",
        message: reason,
        retryable: true,
        traceId,
        correlationId,
        details: {
          circuitBreaker: this.circuitBreaker.getSnapshot(),
        },
      });
    }
  }

  public async getExecution(
    auth: AuthContext,
    requestedTenantId: string,
    executionId: string
  ): Promise<CompileTokensOutput | null> {
    const traceId = auth.traceId ?? randomUUID();
    const correlationId = auth.correlationId ?? randomUUID();

    authorizeTenantAction(
      { ...auth, traceId, correlationId },
      requestedTenantId,
      "w3c:tokens:read"
    );

    return this.service.getExecution(requestedTenantId, executionId);
  }

  public async listExecutions(
    auth: AuthContext,
    requestedTenantId: string,
    limit?: number
  ): Promise<readonly PersistedStateRecord[]> {
    const traceId = auth.traceId ?? randomUUID();
    const correlationId = auth.correlationId ?? randomUUID();

    authorizeTenantAction(
      { ...auth, traceId, correlationId },
      requestedTenantId,
      "w3c:tokens:read"
    );

    return this.service.listExecutions(requestedTenantId, limit);
  }

  public subscribeEvents(
    auth: AuthContext,
    requestedTenantId: string,
    listener: W3cTelemetryListener
  ): () => void {
    const traceId = auth.traceId ?? randomUUID();
    const correlationId = auth.correlationId ?? randomUUID();

    authorizeTenantAction(
      { ...auth, traceId, correlationId },
      requestedTenantId,
      "w3c:tokens:read"
    );

    const tenantScopedListener = (event: W3cTelemetryEvent): void => {
      if (event.tenantId === requestedTenantId) {
        listener(event);
      }
    };

    this.emitter.on(W3C_EVENT_TYPE, tenantScopedListener);

    return () => {
      this.emitter.off(W3C_EVENT_TYPE, tenantScopedListener);
    };
  }

  public getCircuitState(): CircuitBreakerSnapshot {
    return this.circuitBreaker.getSnapshot();
  }

  public getHealth(): W3cHealthStatus {
    const circuitBreaker = this.circuitBreaker.getSnapshot();
    const featureEnabled = this.isFeatureEnabled();
    return {
      status:
        featureEnabled && circuitBreaker.state === "CLOSED" ? "ok" : "degraded",
      owner: OWNER_ID,
      feature: FEATURE_ID,
      featureEnabled,
      contracts: {
        dtcg: DTCG_CONTRACT_ID,
        astTagger: AST_TAGGER_CONTRACT_ID,
      },
      eventType: W3C_EVENT_TYPE,
      circuitBreaker,
      timestamp: new Date().toISOString(),
    };
  }
}

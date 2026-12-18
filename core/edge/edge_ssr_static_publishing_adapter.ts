import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  EDGE_ERROR_CODE,
  EDGE_PUBLISH_ENDPOINT,
  EDGE_PUBLISH_EVENT_TYPE,
  EDGE_PUBLISH_OWNER,
  MAX_PAYLOAD_BYTES,
  safeJsonParse,
  validatePublishRequest,
  type DeltaCatchupResponse,
  type EdgeErrorCode,
  type EdgeErrorEnvelope,
  type EdgeSnapshotManifest,
  type PersistedF03StateRecord,
  type PublishRequest,
  type PublishResponse,
} from "./edge_ssr_static_publishing_schema";
import type {
  EdgeDeltaStreamEvent,
  EdgeSsrStaticPublishingService,
} from "./edge_ssr_static_publishing_service";

export const SES2_TIMEOUTS = {
  CONNECT_MS: 1_500,
  REQUEST_MS: 5_000,
  STREAM_MS: 30_000,
} as const;

export const SES2_RETRY_CONFIG = {
  MAX_RETRIES: 3,
  BASE_DELAY_MS: 100,
  MAX_DELAY_MS: 1_500,
} as const;

export const SES2_CIRCUIT_BREAKER_CONFIG = {
  FAILURE_THRESHOLD: 5,
  RESET_TIMEOUT_MS: 30_000,
} as const;

export const EDGE_PUBLISH_FEATURE_FLAG =
  "r05.f03.edge_ssr_static_publishing" as const;

export const EDGE_REQUIRED_SCOPE = {
  READ: "edge:read",
  PUBLISH: "edge:publish",
} as const;

export const CIRCUIT_STATE = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitState = (typeof CIRCUIT_STATE)[keyof typeof CIRCUIT_STATE];

export interface EdgeAuthContext {
  readonly subjectId: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
  readonly allowedTenants?: readonly string[];
}

export interface TraceContext {
  readonly traceId: string;
  readonly correlationId: string;
}

export interface EdgeTelemetryEvent {
  readonly eventType: typeof EDGE_PUBLISH_EVENT_TYPE;
  readonly owner: typeof EDGE_PUBLISH_OWNER;
  readonly level: "info" | "warn" | "error";
  readonly action: string;
  readonly tenantId: string;
  readonly traceId: string;
  readonly correlationId: string;
  readonly durationMs: number;
  readonly status: string;
  readonly timestamp: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export type TelemetrySink = (event: EdgeTelemetryEvent) => void;

export type FeatureFlagEvaluator = (
  flagName: string,
  context: { readonly tenantId: string; readonly subjectId: string }
) => boolean;

export type AuthResolver = (request: Request) => EdgeAuthContext | null;

export interface CircuitBreakerSnapshot {
  readonly state: CircuitState;
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
  readonly resetTimeoutMs: number;
}

export interface EdgeAdapterOptions {
  readonly connectTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly streamTimeoutMs?: number;
  readonly maxRetries?: number;
  readonly baseRetryDelayMs?: number;
  readonly failureThreshold?: number;
  readonly circuitResetTimeoutMs?: number;
  readonly enableOfflineFallback?: boolean;
  readonly telemetrySink?: TelemetrySink;
  readonly featureFlagEvaluator?: FeatureFlagEvaluator;
  readonly authResolver?: AuthResolver;
  readonly nowMsFn?: () => number;
  readonly randomFn?: () => number;
}

export type AdapterResult<T> =
  | { readonly ok: true; readonly status: number; readonly data: T }
  | {
      readonly ok: false;
      readonly status: number;
      readonly envelope: EdgeErrorEnvelope;
    };

const defaultTelemetrySink: TelemetrySink = (event) => {
  const line = JSON.stringify(event);
  if (event.level === "error") {
    console.error(line);
  } else if (event.level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
};

const defaultFeatureFlagEvaluator: FeatureFlagEvaluator = () => true;

const defaultAuthResolver: AuthResolver = (request) => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const subjectId = request.headers.get("x-subject-id")?.trim() ?? "";
  if (tenantId.length === 0 || subjectId.length === 0) {
    return null;
  }
  const rawScopes = request.headers.get("x-auth-scopes") ?? "";
  const scopes = rawScopes
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const rawAllowed = request.headers.get("x-allowed-tenants") ?? "";
  const allowedTenants = rawAllowed
    .split(",")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);

  return {
    subjectId,
    tenantId,
    scopes,
    allowedTenants: allowedTenants.length > 0 ? allowedTenants : undefined,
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

export class EdgeSsrStaticPublishingAdapter {
  private readonly service: EdgeSsrStaticPublishingService;
  private readonly connectTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly streamTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly failureThreshold: number;
  private readonly circuitResetTimeoutMs: number;
  private readonly enableOfflineFallback: boolean;
  private readonly telemetrySink: TelemetrySink;
  private readonly featureFlagEvaluator: FeatureFlagEvaluator;
  private readonly authResolver: AuthResolver;
  private readonly nowMsFn: () => number;
  private readonly randomFn: () => number;

  private circuitState: CircuitState = CIRCUIT_STATE.CLOSED;
  private consecutiveFailures = 0;
  private circuitOpenedAtMs: number | null = null;

  constructor(
    service: EdgeSsrStaticPublishingService,
    options?: EdgeAdapterOptions
  ) {
    this.service = service;
    this.connectTimeoutMs =
      options?.connectTimeoutMs ?? SES2_TIMEOUTS.CONNECT_MS;
    this.requestTimeoutMs =
      options?.requestTimeoutMs ?? SES2_TIMEOUTS.REQUEST_MS;
    this.streamTimeoutMs = options?.streamTimeoutMs ?? SES2_TIMEOUTS.STREAM_MS;
    this.maxRetries = options?.maxRetries ?? SES2_RETRY_CONFIG.MAX_RETRIES;
    this.baseRetryDelayMs =
      options?.baseRetryDelayMs ?? SES2_RETRY_CONFIG.BASE_DELAY_MS;
    this.failureThreshold =
      options?.failureThreshold ??
      SES2_CIRCUIT_BREAKER_CONFIG.FAILURE_THRESHOLD;
    this.circuitResetTimeoutMs =
      options?.circuitResetTimeoutMs ??
      SES2_CIRCUIT_BREAKER_CONFIG.RESET_TIMEOUT_MS;
    this.enableOfflineFallback = options?.enableOfflineFallback ?? true;
    this.telemetrySink = options?.telemetrySink ?? defaultTelemetrySink;
    this.featureFlagEvaluator =
      options?.featureFlagEvaluator ?? defaultFeatureFlagEvaluator;
    this.authResolver = options?.authResolver ?? defaultAuthResolver;
    this.nowMsFn = options?.nowMsFn ?? (() => Date.now());
    this.randomFn = options?.randomFn ?? (() => Math.random());
  }

  public getStreamTimeoutMs(): number {
    return this.streamTimeoutMs;
  }

  public getConnectTimeoutMs(): number {
    return this.connectTimeoutMs;
  }

  public resolveAuth(request: Request): EdgeAuthContext | null {
    return this.authResolver(request);
  }

  public getCircuitBreakerSnapshot(): CircuitBreakerSnapshot {
    this.evaluateCircuitWindow();
    return {
      state: this.circuitState,
      consecutiveFailures: this.consecutiveFailures,
      openedAtMs: this.circuitOpenedAtMs,
      resetTimeoutMs: this.circuitResetTimeoutMs,
    };
  }

  private evaluateCircuitWindow(): void {
    if (
      this.circuitState === CIRCUIT_STATE.OPEN &&
      this.circuitOpenedAtMs !== null
    ) {
      const elapsed = this.nowMsFn() - this.circuitOpenedAtMs;
      if (elapsed >= this.circuitResetTimeoutMs) {
        this.circuitState = CIRCUIT_STATE.HALF_OPEN;
      }
    }
  }

  private recordCircuitSuccess(): void {
    this.circuitState = CIRCUIT_STATE.CLOSED;
    this.consecutiveFailures = 0;
    this.circuitOpenedAtMs = null;
  }

  private recordCircuitFailure(): void {
    this.consecutiveFailures += 1;
    if (
      this.circuitState === CIRCUIT_STATE.HALF_OPEN ||
      this.consecutiveFailures >= this.failureThreshold
    ) {
      this.circuitState = CIRCUIT_STATE.OPEN;
      this.circuitOpenedAtMs = this.nowMsFn();
    }
  }

  public buildErrorEnvelope(
    code: EdgeErrorCode,
    message: string,
    status: number,
    retryable: boolean,
    trace: TraceContext,
    details?: Readonly<Record<string, unknown>>
  ): EdgeErrorEnvelope {
    return {
      error: {
        code,
        message,
        status,
        retryable,
        traceId: trace.traceId,
        correlationId: trace.correlationId,
        timestamp: new Date(this.nowMsFn()).toISOString(),
        details,
      },
    };
  }

  private emitTelemetry(
    level: "info" | "warn" | "error",
    action: string,
    tenantId: string,
    trace: TraceContext,
    durationMs: number,
    status: string,
    metadata?: Readonly<Record<string, unknown>>
  ): void {
    this.telemetrySink({
      eventType: EDGE_PUBLISH_EVENT_TYPE,
      owner: EDGE_PUBLISH_OWNER,
      level,
      action,
      tenantId,
      traceId: trace.traceId,
      correlationId: trace.correlationId,
      durationMs: Number(durationMs.toFixed(3)),
      status,
      timestamp: new Date(this.nowMsFn()).toISOString(),
      metadata,
    });
  }

  public authorizeTenantAccess(
    auth: EdgeAuthContext | null,
    targetTenantId: string,
    requiredScope: string,
    trace: TraceContext
  ):
    | { readonly ok: true }
    | { readonly ok: false; readonly envelope: EdgeErrorEnvelope } {
    if (auth === null || auth.tenantId.length === 0) {
      return {
        ok: false,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS,
          "Missing authenticated tenant context",
          403,
          false,
          trace
        ),
      };
    }

    const tenantPermitted =
      auth.tenantId === targetTenantId ||
      (auth.allowedTenants !== undefined &&
        auth.allowedTenants.includes(targetTenantId));

    if (!tenantPermitted) {
      this.emitTelemetry(
        "warn",
        "rebac.tenant_denied",
        auth.tenantId,
        trace,
        0,
        "FORBIDDEN",
        { targetTenantId, subjectId: auth.subjectId }
      );
      return {
        ok: false,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS,
          `Tenant ${auth.tenantId} is not authorized to access tenant ${targetTenantId}`,
          403,
          false,
          trace,
          { targetTenantId }
        ),
      };
    }

    if (!auth.scopes.includes(requiredScope)) {
      this.emitTelemetry(
        "warn",
        "rebac.scope_denied",
        auth.tenantId,
        trace,
        0,
        "FORBIDDEN",
        { requiredScope, subjectId: auth.subjectId }
      );
      return {
        ok: false,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS,
          `Missing required scope: ${requiredScope}`,
          403,
          false,
          trace,
          { requiredScope }
        ),
      };
    }

    return { ok: true };
  }

  private isFeatureEnabled(auth: EdgeAuthContext): boolean {
    return this.featureFlagEvaluator(EDGE_PUBLISH_FEATURE_FLAG, {
      tenantId: auth.tenantId,
      subjectId: auth.subjectId,
    });
  }

  private async runWithTimeout<T>(
    operation: (signal: AbortSignal) => Promise<T>,
    timeoutMs: number
  ): Promise<T> {
    const controller = new AbortController();
    let timerId: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<never>((_resolve, reject) => {
      timerId = setTimeout(() => {
        controller.abort();
        reject(new Error(`Operation timed out after ${timeoutMs}ms`));
      }, timeoutMs);
    });

    try {
      return await Promise.race([operation(controller.signal), timeoutPromise]);
    } finally {
      if (timerId !== undefined) {
        clearTimeout(timerId);
      }
    }
  }

  public async publish(
    auth: EdgeAuthContext | null,
    request: PublishRequest,
    trace: TraceContext
  ): Promise<AdapterResult<PublishResponse>> {
    const startedAt = performance.now();
    const authz = this.authorizeTenantAccess(
      auth,
      request.tenantId,
      EDGE_REQUIRED_SCOPE.PUBLISH,
      trace
    );
    if (!authz.ok) {
      return { ok: false, status: 403, envelope: authz.envelope };
    }

    if (auth !== null && !this.isFeatureEnabled(auth)) {
      this.emitTelemetry(
        "warn",
        "publish.feature_disabled",
        request.tenantId,
        trace,
        performance.now() - startedAt,
        "DISABLED"
      );
      return {
        ok: false,
        status: 503,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE,
          `Feature flag ${EDGE_PUBLISH_FEATURE_FLAG} is disabled`,
          503,
          true,
          trace
        ),
      };
    }

    this.evaluateCircuitWindow();
    if (this.circuitState === CIRCUIT_STATE.OPEN) {
      return this.handleProviderUnavailable(
        request,
        trace,
        startedAt,
        "Circuit breaker is OPEN"
      );
    }

    let lastErrorMessage = "Edge distribution provider failed";
    for (let attempt = 0; attempt <= this.maxRetries; attempt += 1) {
      try {
        const result = await this.runWithTimeout(
          (signal) => this.service.publish(request, signal),
          this.requestTimeoutMs
        );
        this.recordCircuitSuccess();
        this.emitTelemetry(
          "info",
          "publish.succeeded",
          request.tenantId,
          trace,
          performance.now() - startedAt,
          result.record.status,
          {
            recordId: result.record.id,
            etag: result.manifest.etag,
            deduplicated: result.deduplicated,
            attempt,
          }
        );
        return { ok: true, status: 200, data: result };
      } catch (err: unknown) {
        lastErrorMessage =
          err instanceof Error ? err.message : "Unknown provider error";
        if (attempt < this.maxRetries) {
          const maxBackoff = Math.min(
            SES2_RETRY_CONFIG.MAX_DELAY_MS,
            this.baseRetryDelayMs * 2 ** attempt
          );
          const jitterDelay = Math.floor(this.randomFn() * maxBackoff);
          await sleepMs(jitterDelay);
        }
      }
    }

    this.recordCircuitFailure();
    return this.handleProviderUnavailable(
      request,
      trace,
      startedAt,
      lastErrorMessage
    );
  }

  private handleProviderUnavailable(
    request: PublishRequest,
    trace: TraceContext,
    startedAt: number,
    reason: string
  ): AdapterResult<PublishResponse> {
    if (this.enableOfflineFallback) {
      const fallback = this.service.buildOfflineFallbackPublish(
        request,
        reason
      );
      this.emitTelemetry(
        "warn",
        "publish.offline_fallback",
        request.tenantId,
        trace,
        performance.now() - startedAt,
        fallback.record.status,
        {
          reason,
          errorCode: EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE,
          recordId: fallback.record.id,
          etag: fallback.manifest.etag,
          circuitState: this.circuitState,
        }
      );
      return { ok: true, status: 200, data: fallback };
    }

    this.emitTelemetry(
      "error",
      "publish.provider_unavailable",
      request.tenantId,
      trace,
      performance.now() - startedAt,
      "FAILED",
      {
        reason,
        circuitState: this.circuitState,
        consecutiveFailures: this.consecutiveFailures,
      }
    );
    return {
      ok: false,
      status: 503,
      envelope: this.buildErrorEnvelope(
        EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE,
        reason,
        503,
        true,
        trace,
        {
          circuitState: this.circuitState,
          consecutiveFailures: this.consecutiveFailures,
        }
      ),
    };
  }

  public getDeltaSince(
    auth: EdgeAuthContext | null,
    tenantId: string,
    sinceLamportClock: number,
    siteId: string | undefined,
    trace: TraceContext
  ): AdapterResult<DeltaCatchupResponse> {
    const startedAt = performance.now();
    const authz = this.authorizeTenantAccess(
      auth,
      tenantId,
      EDGE_REQUIRED_SCOPE.READ,
      trace
    );
    if (!authz.ok) {
      return { ok: false, status: 403, envelope: authz.envelope };
    }
    const catchup = this.service.getDeltaSince(
      tenantId,
      sinceLamportClock,
      siteId
    );
    this.emitTelemetry(
      "info",
      "delta.catchup",
      tenantId,
      trace,
      performance.now() - startedAt,
      "OK",
      {
        sinceLamportClock,
        deltaCount: catchup.deltas.length,
        currentLamportClock: catchup.currentLamportClock,
      }
    );
    return { ok: true, status: 200, data: catchup };
  }

  public getSnapshotRecord(
    auth: EdgeAuthContext | null,
    recordId: string,
    trace: TraceContext
  ): AdapterResult<PersistedF03StateRecord> {
    const startedAt = performance.now();
    if (auth === null || auth.tenantId.length === 0) {
      return {
        ok: false,
        status: 403,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS,
          "Missing authenticated tenant context",
          403,
          false,
          trace
        ),
      };
    }

    const ownerTenant = this.service.getRecordOwnerTenant(recordId);
    if (ownerTenant === null) {
      return {
        ok: false,
        status: 404,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.NOT_FOUND,
          `Snapshot record ${recordId} was not found`,
          404,
          false,
          trace
        ),
      };
    }

    const authz = this.authorizeTenantAccess(
      auth,
      ownerTenant,
      EDGE_REQUIRED_SCOPE.READ,
      trace
    );
    if (!authz.ok) {
      return { ok: false, status: 403, envelope: authz.envelope };
    }

    const record = this.service.getRecordById(ownerTenant, recordId);
    if (record === null) {
      return {
        ok: false,
        status: 404,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.NOT_FOUND,
          `Snapshot record ${recordId} was not found`,
          404,
          false,
          trace
        ),
      };
    }

    this.emitTelemetry(
      "info",
      "snapshot.get_record",
      ownerTenant,
      trace,
      performance.now() - startedAt,
      "OK",
      { recordId }
    );
    return { ok: true, status: 200, data: record };
  }

  public getLatestManifest(
    auth: EdgeAuthContext | null,
    tenantId: string,
    siteId: string | undefined,
    trace: TraceContext
  ): AdapterResult<EdgeSnapshotManifest> {
    const authz = this.authorizeTenantAccess(
      auth,
      tenantId,
      EDGE_REQUIRED_SCOPE.READ,
      trace
    );
    if (!authz.ok) {
      return { ok: false, status: 403, envelope: authz.envelope };
    }
    const manifest = this.service.getLatestManifest(tenantId, siteId);
    if (manifest === null) {
      return {
        ok: false,
        status: 404,
        envelope: this.buildErrorEnvelope(
          EDGE_ERROR_CODE.NOT_FOUND,
          "No published edge manifest found for tenant",
          404,
          false,
          trace
        ),
      };
    }
    return { ok: true, status: 200, data: manifest };
  }

  public subscribeTenantDeltas(
    tenantId: string,
    listener: (event: EdgeDeltaStreamEvent) => void
  ): () => void {
    return this.service.subscribeDeltas(tenantId, listener);
  }
}

const extractTraceContext = (request: Request): TraceContext => {
  const traceId =
    request.headers.get("x-trace-id")?.trim() ||
    request.headers.get("traceparent")?.trim() ||
    randomUUID();
  const correlationId =
    request.headers.get("x-correlation-id")?.trim() || randomUUID();
  return { traceId, correlationId };
};

const buildJsonResponse = (
  body: unknown,
  status: number,
  trace: TraceContext,
  extraHeaders?: Readonly<Record<string, string>>
): Response => {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Trace-Id": trace.traceId,
    "X-Correlation-Id": trace.correlationId,
  });
  if (extraHeaders !== undefined) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
};

const extractRecordIdFromPath = (pathname: string): string | null => {
  const normalized = pathname.replace(/\/+$/, "");
  const baseIndex = normalized.indexOf(EDGE_PUBLISH_ENDPOINT);
  if (baseIndex === -1) {
    return null;
  }
  const suffix = normalized.slice(baseIndex + EDGE_PUBLISH_ENDPOINT.length);
  if (suffix.length === 0 || suffix === "/" || suffix === "/health") {
    return null;
  }
  const segment = suffix.replace(/^\/+/, "");
  if (segment.length === 0 || segment.includes("/")) {
    return null;
  }
  return decodeURIComponent(segment);
};

const formatSseFrame = (
  id: string,
  eventName: string,
  payload: unknown
): Uint8Array => {
  const frame = `id: ${id}\nevent: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
  return new TextEncoder().encode(frame);
};

/**
 * AGENTS.md Public REST/SSE Transport Exception:
 * Endpoint `/api/v2/rj_webstudio/edge-ssr-static-publishing` is an established
 * public/external HTTP contract for edge CDN snapshot manifest retrieval (with
 * ETag / SHA-256 content digests) and Server-Sent Events (SSE) delta streaming
 * (`com.atelier.r05.edge_ssr_static_publishing.v1`), which cannot be transported
 * over internal tRPC JSON procedures.
 */
export const handleEdgePublishHttpRequest = async (
  request: Request,
  adapter: EdgeSsrStaticPublishingAdapter
): Promise<Response> => {
  const trace = extractTraceContext(request);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (
    method === "GET" &&
    (url.pathname.endsWith("/health") || url.searchParams.get("health") === "1")
  ) {
    return buildJsonResponse(
      {
        status: "ok",
        owner: EDGE_PUBLISH_OWNER,
        eventType: EDGE_PUBLISH_EVENT_TYPE,
        endpoint: EDGE_PUBLISH_ENDPOINT,
        circuitBreaker: adapter.getCircuitBreakerSnapshot(),
      },
      200,
      trace
    );
  }

  const auth = adapter.resolveAuth(request);

  if (method === "GET") {
    const acceptHeader = request.headers.get("accept") ?? "";
    const wantsSse =
      acceptHeader.includes("text/event-stream") ||
      url.searchParams.get("stream") === "sse";

    if (wantsSse) {
      const targetTenantId =
        url.searchParams.get("tenantId")?.trim() || auth?.tenantId || "";
      const authz = adapter.authorizeTenantAccess(
        auth,
        targetTenantId,
        EDGE_REQUIRED_SCOPE.READ,
        trace
      );
      if (!authz.ok) {
        return buildJsonResponse(authz.envelope, 403, trace);
      }

      const rawSince = url.searchParams.get("sinceClock") ?? "0";
      const sinceClock = parseInt(rawSince, 10);
      if (Number.isNaN(sinceClock) || sinceClock < 0) {
        const envelope = adapter.buildErrorEnvelope(
          EDGE_ERROR_CODE.VALIDATION_ERROR,
          "sinceClock must be a non-negative integer",
          400,
          false,
          trace
        );
        return buildJsonResponse(envelope, 400, trace);
      }

      const siteId = url.searchParams.get("siteId")?.trim() || undefined;
      const closeAfterCatchup =
        url.searchParams.get("once") === "1" ||
        request.headers.get("x-sse-close-after-catchup") === "true";

      const catchup = adapter.getDeltaSince(
        auth,
        targetTenantId,
        sinceClock,
        siteId,
        trace
      );
      if (!catchup.ok) {
        return buildJsonResponse(catchup.envelope, catchup.status, trace);
      }

      let unsubscribe: (() => void) | null = null;
      let streamTimer: ReturnType<typeof setTimeout> | null = null;

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            formatSseFrame(
              String(catchup.data.currentLamportClock),
              EDGE_PUBLISH_EVENT_TYPE,
              {
                kind: "catchup",
                tenantId: targetTenantId,
                sinceLamportClock: sinceClock,
                currentLamportClock: catchup.data.currentLamportClock,
                vectorClock: catchup.data.vectorClock,
                deltas: catchup.data.deltas,
                manifestEtag: catchup.data.manifestEtag,
              }
            )
          );

          if (closeAfterCatchup) {
            controller.close();
            return;
          }

          unsubscribe = adapter.subscribeTenantDeltas(
            targetTenantId,
            (event) => {
              if (siteId !== undefined && event.siteId !== siteId) {
                return;
              }
              try {
                controller.enqueue(
                  formatSseFrame(
                    String(event.lamportClock),
                    EDGE_PUBLISH_EVENT_TYPE,
                    event
                  )
                );
              } catch {
                if (unsubscribe !== null) {
                  unsubscribe();
                  unsubscribe = null;
                }
              }
            }
          );

          streamTimer = setTimeout(() => {
            if (unsubscribe !== null) {
              unsubscribe();
              unsubscribe = null;
            }
            try {
              controller.close();
            } catch {
              // Stream already closed by consumer.
            }
          }, adapter.getStreamTimeoutMs());
        },
        cancel() {
          if (unsubscribe !== null) {
            unsubscribe();
            unsubscribe = null;
          }
          if (streamTimer !== null) {
            clearTimeout(streamTimer);
            streamTimer = null;
          }
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
          Connection: "keep-alive",
          "X-Trace-Id": trace.traceId,
          "X-Correlation-Id": trace.correlationId,
        },
      });
    }

    const rawSinceClock = url.searchParams.get("sinceClock");
    if (rawSinceClock !== null) {
      const sinceClock = parseInt(rawSinceClock, 10);
      if (Number.isNaN(sinceClock) || sinceClock < 0) {
        const envelope = adapter.buildErrorEnvelope(
          EDGE_ERROR_CODE.VALIDATION_ERROR,
          "sinceClock must be a non-negative integer",
          400,
          false,
          trace
        );
        return buildJsonResponse(envelope, 400, trace);
      }
      const targetTenantId =
        url.searchParams.get("tenantId")?.trim() || auth?.tenantId || "";
      const siteId = url.searchParams.get("siteId")?.trim() || undefined;
      const result = adapter.getDeltaSince(
        auth,
        targetTenantId,
        sinceClock,
        siteId,
        trace
      );
      if (!result.ok) {
        return buildJsonResponse(result.envelope, result.status, trace);
      }
      const extraHeaders: Record<string, string> = {};
      if (result.data.manifestEtag !== null) {
        extraHeaders.ETag = result.data.manifestEtag;
      }
      return buildJsonResponse(result.data, result.status, trace, extraHeaders);
    }

    const recordId =
      url.searchParams.get("id")?.trim() ||
      extractRecordIdFromPath(url.pathname);
    if (recordId !== null && recordId.length > 0) {
      const result = adapter.getSnapshotRecord(auth, recordId, trace);
      if (!result.ok) {
        return buildJsonResponse(result.envelope, result.status, trace);
      }
      return buildJsonResponse(result.data, result.status, trace, {
        "X-Audit-Checksum": result.data.audit_checksum,
      });
    }

    const targetTenantId =
      url.searchParams.get("tenantId")?.trim() || auth?.tenantId || "";
    const siteId = url.searchParams.get("siteId")?.trim() || undefined;
    const latest = adapter.getLatestManifest(
      auth,
      targetTenantId,
      siteId,
      trace
    );
    if (!latest.ok) {
      return buildJsonResponse(latest.envelope, latest.status, trace);
    }
    return buildJsonResponse(latest.data, latest.status, trace, {
      ETag: latest.data.etag,
    });
  }

  if (method === "POST") {
    const contentLengthHeader = request.headers.get("content-length");
    if (contentLengthHeader !== null) {
      const declaredLength = parseInt(contentLengthHeader, 10);
      if (!Number.isNaN(declaredLength) && declaredLength > MAX_PAYLOAD_BYTES) {
        const envelope = adapter.buildErrorEnvelope(
          EDGE_ERROR_CODE.VALIDATION_ERROR,
          `Payload exceeds maximum size of ${MAX_PAYLOAD_BYTES} bytes`,
          413,
          false,
          trace
        );
        return buildJsonResponse(envelope, 413, trace);
      }
    }

    const rawBody = await request.text();
    const parsed = safeJsonParse(rawBody);
    if (!parsed.ok) {
      const status = parsed.error.includes("maximum size") ? 413 : 400;
      const envelope = adapter.buildErrorEnvelope(
        EDGE_ERROR_CODE.VALIDATION_ERROR,
        parsed.error,
        status,
        false,
        trace,
        parsed.field !== undefined ? { field: parsed.field } : undefined
      );
      return buildJsonResponse(envelope, status, trace);
    }

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() || undefined;
    const validated = validatePublishRequest(
      parsed.value,
      headerIdempotencyKey
    );
    if (!validated.ok) {
      const envelope = adapter.buildErrorEnvelope(
        EDGE_ERROR_CODE.VALIDATION_ERROR,
        validated.error,
        400,
        false,
        trace,
        validated.field !== undefined ? { field: validated.field } : undefined
      );
      return buildJsonResponse(envelope, 400, trace);
    }

    const effectiveTrace: TraceContext = {
      traceId: validated.value.traceId ?? trace.traceId,
      correlationId: validated.value.correlationId ?? trace.correlationId,
    };

    const result = await adapter.publish(auth, validated.value, effectiveTrace);
    if (!result.ok) {
      return buildJsonResponse(result.envelope, result.status, effectiveTrace);
    }

    const responseHeaders: Record<string, string> = {
      ETag: result.data.manifest.etag,
      "X-Audit-Checksum": result.data.record.audit_checksum,
      "X-Idempotent-Replay": result.data.deduplicated ? "true" : "false",
    };
    if (result.data.offlineFallback) {
      responseHeaders["X-Edge-Fallback"] = "deterministic-offline";
      responseHeaders["X-Edge-Error-Code"] =
        EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE;
    }

    return buildJsonResponse(
      result.data,
      result.status,
      effectiveTrace,
      responseHeaders
    );
  }

  const envelope = adapter.buildErrorEnvelope(
    EDGE_ERROR_CODE.METHOD_NOT_ALLOWED,
    `HTTP method ${method} is not allowed on ${EDGE_PUBLISH_ENDPOINT}`,
    405,
    false,
    trace
  );
  return buildJsonResponse(envelope, 405, trace, { Allow: "GET, POST" });
};

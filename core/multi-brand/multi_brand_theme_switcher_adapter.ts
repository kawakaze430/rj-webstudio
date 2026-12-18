import { randomUUID } from "node:crypto";
import {
  F07_CIRCUIT_BREAKER_DEFAULTS,
  F07_ENDPOINT,
  F07_ERROR_CODES,
  F07_EVENT_TYPE,
  F07_OWNER,
  F07_RECORD_STATUS,
  F07_TIMEOUTS,
  parseAndValidateTriggerJson,
} from "./multi_brand_theme_switcher_schema";
import type {
  CloudEventEnvelope,
  F07ErrorCode,
  F07ErrorEnvelope,
  ThemeSwitchEventData,
} from "./multi_brand_theme_switcher_schema";
import { MultiBrandThemeSwitcherService } from "./multi_brand_theme_switcher_service";
import type {
  ThemeDispatchInput,
  ThemeDownstreamDispatcher,
} from "./multi_brand_theme_switcher_service";

export interface AuthPrincipal {
  readonly actorId: string;
  readonly tenantId: string;
  readonly scopes: readonly string[];
}

export interface StructuredLogEntry {
  readonly level: "info" | "warn" | "error";
  readonly owner: typeof F07_OWNER;
  readonly event: string;
  readonly tenantId?: string;
  readonly traceId: string;
  readonly correlationId: string;
  readonly timestamp: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export type StructuredLogger = (entry: StructuredLogEntry) => void;
export type FeatureFlagEvaluator = (
  flagName: string,
  tenantId: string
) => boolean;
export type CloudEventSubscriber = (
  envelope: CloudEventEnvelope<ThemeSwitchEventData>
) => void;

export interface RetryPolicyConfig {
  readonly maxRetries: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly timeoutMs: number;
}

export interface MultiBrandThemeSwitcherAdapterOptions {
  readonly service?: MultiBrandThemeSwitcherService;
  readonly downstreamDispatcher?: ThemeDownstreamDispatcher;
  readonly retryPolicy?: Partial<RetryPolicyConfig>;
  readonly logger?: StructuredLogger;
  readonly isFeatureEnabled?: FeatureFlagEvaluator;
  readonly authResolver?: (request: Request) => AuthPrincipal | null;
  readonly now?: () => Date;
}

export const F07_FEATURE_FLAG = "r05_f07_multi_brand_theme_switcher" as const;

const defaultLogger: StructuredLogger = (entry) => {
  const line = JSON.stringify(entry);
  if (entry.level === "error") {
    console.error(line);
  } else if (entry.level === "warn") {
    console.warn(line);
  } else {
    console.info(line);
  }
};

const defaultAuthResolver = (request: Request): AuthPrincipal | null => {
  const authTenant =
    request.headers.get("x-auth-tenant-id") ??
    request.headers.get("x-tenant-id");
  if (authTenant === null || authTenant.trim().length === 0) {
    return null;
  }
  const actorId = request.headers.get("x-actor-id") ?? "system-client";
  const rawScopes =
    request.headers.get("x-auth-scopes") ?? "theme:read,theme:write";
  const scopes = rawScopes
    .split(",")
    .map((scope) => scope.trim())
    .filter((scope) => scope.length > 0);
  return {
    actorId,
    tenantId: authTenant.trim(),
    scopes,
  };
};

const sleepMs = async (delayMs: number): Promise<void> => {
  if (delayMs <= 0) {
    return;
  }
  await new Promise<void>((resolve) => {
    setTimeout(resolve, delayMs);
  });
};

const withTimeout = async <T>(
  operation: () => Promise<T>,
  timeoutMs: number
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(
        new Error(`Downstream dispatch timed out after ${String(timeoutMs)}ms.`)
      );
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation(), timeoutPromise]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

const buildErrorEnvelope = (params: {
  readonly code: F07ErrorCode;
  readonly message: string;
  readonly correlationId: string;
  readonly traceId: string;
  readonly retryable: boolean;
  readonly timestamp: string;
}): F07ErrorEnvelope => {
  return {
    error: {
      code: params.code,
      message: params.message,
      owner: F07_OWNER,
      correlationId: params.correlationId,
      traceId: params.traceId,
      retryable: params.retryable,
      timestamp: params.timestamp,
    },
  };
};

const jsonResponse = (
  status: number,
  body: unknown,
  headers: Record<string, string> = {}
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...headers,
    },
  });
};

export const formatCloudEventSseFrame = (
  envelope: CloudEventEnvelope<ThemeSwitchEventData>
): string => {
  return [
    `id: ${envelope.id}`,
    `event: ${envelope.type}`,
    `data: ${JSON.stringify(envelope)}`,
    "",
    "",
  ].join("\n");
};

export class MultiBrandThemeSwitcherAdapter {
  public readonly service: MultiBrandThemeSwitcherService;
  private readonly downstreamDispatcher: ThemeDownstreamDispatcher;
  private readonly retryPolicy: RetryPolicyConfig;
  private readonly logger: StructuredLogger;
  private readonly isFeatureEnabled: FeatureFlagEvaluator;
  private readonly authResolver: (request: Request) => AuthPrincipal | null;
  private readonly now: () => Date;
  private readonly subscribers = new Set<CloudEventSubscriber>();
  private readonly eventLog: CloudEventEnvelope<ThemeSwitchEventData>[] = [];

  constructor(options: MultiBrandThemeSwitcherAdapterOptions = {}) {
    this.downstreamDispatcher =
      options.downstreamDispatcher ?? (async () => {});
    this.retryPolicy = {
      maxRetries:
        options.retryPolicy?.maxRetries ??
        F07_CIRCUIT_BREAKER_DEFAULTS.maxRetries,
      baseDelayMs: options.retryPolicy?.baseDelayMs ?? 10,
      maxDelayMs: options.retryPolicy?.maxDelayMs ?? 250,
      timeoutMs: options.retryPolicy?.timeoutMs ?? F07_TIMEOUTS.requestMs,
    };
    this.logger = options.logger ?? defaultLogger;
    this.isFeatureEnabled = options.isFeatureEnabled ?? (() => true);
    this.authResolver = options.authResolver ?? defaultAuthResolver;
    this.now = options.now ?? (() => new Date());
    this.service =
      options.service ??
      new MultiBrandThemeSwitcherService({
        now: this.now,
      });
  }

  public subscribeCloudEvents(subscriber: CloudEventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  public getTenantCloudEvents(
    tenantId: string
  ): readonly CloudEventEnvelope<ThemeSwitchEventData>[] {
    return this.eventLog.filter((evt) => evt.tenantid === tenantId);
  }

  public emitCloudEvent(
    envelope: CloudEventEnvelope<ThemeSwitchEventData>
  ): void {
    this.eventLog.push(envelope);
    if (this.eventLog.length > 1000) {
      this.eventLog.shift();
    }
    for (const subscriber of this.subscribers) {
      subscriber(envelope);
    }
  }

  public log(entry: Omit<StructuredLogEntry, "owner" | "timestamp">): void {
    this.logger({
      ...entry,
      owner: F07_OWNER,
      timestamp: this.now().toISOString(),
    });
  }

  public resolveAuth(request: Request): AuthPrincipal | null {
    return this.authResolver(request);
  }

  public checkFeatureEnabled(tenantId: string): boolean {
    return this.isFeatureEnabled(F07_FEATURE_FLAG, tenantId);
  }

  public async dispatchWithResilience(
    input: ThemeDispatchInput
  ): Promise<void> {
    let lastError: unknown;
    const totalAttempts = this.retryPolicy.maxRetries + 1;
    for (let attempt = 0; attempt < totalAttempts; attempt += 1) {
      try {
        await withTimeout(
          () => this.downstreamDispatcher(input),
          Math.min(this.retryPolicy.timeoutMs, F07_TIMEOUTS.maxMs)
        );
        return;
      } catch (err) {
        lastError = err;
        if (attempt < this.retryPolicy.maxRetries) {
          const expDelay = Math.min(
            this.retryPolicy.baseDelayMs * Math.pow(2, attempt),
            this.retryPolicy.maxDelayMs
          );
          const jitter = Math.floor(Math.random() * Math.max(1, expDelay / 2));
          await sleepMs(expDelay + jitter);
        }
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Downstream provider unavailable.");
  }

  public getNowIso(): string {
    return this.now().toISOString();
  }
}

export const createMultiBrandThemeSwitcherAdapter = (
  options: MultiBrandThemeSwitcherAdapterOptions = {}
): MultiBrandThemeSwitcherAdapter => {
  return new MultiBrandThemeSwitcherAdapter(options);
};

const extractTraceHeaders = (
  request: Request
): { readonly traceId: string; readonly correlationId: string } => {
  const traceId =
    request.headers.get("x-trace-id") ??
    request.headers.get("traceparent") ??
    `trace_${randomUUID()}`;
  const correlationId =
    request.headers.get("x-correlation-id") ?? `corr_${randomUUID()}`;
  return { traceId, correlationId };
};

const handleSseStreamRequest = (
  request: Request,
  adapter: MultiBrandThemeSwitcherAdapter,
  principal: AuthPrincipal,
  traceId: string,
  correlationId: string
): Response => {
  const url = new URL(request.url);
  const once = url.searchParams.get("once") === "true";
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const existing = adapter.getTenantCloudEvents(principal.tenantId);
      for (const evt of existing) {
        controller.enqueue(encoder.encode(formatCloudEventSseFrame(evt)));
      }
      if (once) {
        controller.close();
        return;
      }
      const unsubscribe = adapter.subscribeCloudEvents((evt) => {
        if (evt.tenantid !== principal.tenantId) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(formatCloudEventSseFrame(evt)));
        } catch {
          unsubscribe();
        }
      });
      request.signal.addEventListener("abort", () => {
        unsubscribe();
        try {
          controller.close();
        } catch {
          // Stream already closed.
        }
      });
    },
  });

  adapter.log({
    level: "info",
    event: "sse_stream_opened",
    tenantId: principal.tenantId,
    traceId,
    correlationId,
    details: { once },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-trace-id": traceId,
      "x-correlation-id": correlationId,
    },
  });
};

export const handleMultiBrandThemeHttpRequest = async (
  request: Request,
  adapter: MultiBrandThemeSwitcherAdapter
): Promise<Response> => {
  const { traceId, correlationId } = extractTraceHeaders(request);
  const baseHeaders: Record<string, string> = {
    "x-trace-id": traceId,
    "x-correlation-id": correlationId,
  };

  const principal = adapter.resolveAuth(request);
  if (principal === null) {
    return jsonResponse(
      403,
      buildErrorEnvelope({
        code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        message: "Authenticated tenant principal is required.",
        correlationId,
        traceId,
        retryable: false,
        timestamp: adapter.getNowIso(),
      }),
      baseHeaders
    );
  }

  if (!adapter.checkFeatureEnabled(principal.tenantId)) {
    return jsonResponse(
      503,
      buildErrorEnvelope({
        code: F07_ERROR_CODES.FEATURE_DISABLED,
        message: `Feature flag ${F07_FEATURE_FLAG} is disabled for tenant.`,
        correlationId,
        traceId,
        retryable: true,
        timestamp: adapter.getNowIso(),
      }),
      baseHeaders
    );
  }

  const method = request.method.toUpperCase();
  const url = new URL(request.url);

  if (method === "GET") {
    if (!principal.scopes.includes("theme:read")) {
      return jsonResponse(
        403,
        buildErrorEnvelope({
          code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Missing required scope: theme:read.",
          correlationId,
          traceId,
          retryable: false,
          timestamp: adapter.getNowIso(),
        }),
        baseHeaders
      );
    }

    const requestedTenant = url.searchParams.get("tenantId");
    if (requestedTenant !== null && requestedTenant !== principal.tenantId) {
      adapter.log({
        level: "warn",
        event: "rebac_tenant_mismatch",
        tenantId: principal.tenantId,
        traceId,
        correlationId,
        details: { requestedTenant },
      });
      return jsonResponse(
        403,
        buildErrorEnvelope({
          code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Cross-tenant access denied.",
          correlationId,
          traceId,
          retryable: false,
          timestamp: adapter.getNowIso(),
        }),
        baseHeaders
      );
    }

    const accept = request.headers.get("accept") ?? "";
    if (
      accept.includes("text/event-stream") ||
      url.searchParams.get("stream") === "sse"
    ) {
      return handleSseStreamRequest(
        request,
        adapter,
        principal,
        traceId,
        correlationId
      );
    }

    const recordId = url.searchParams.get("id");
    if (recordId !== null && recordId.length > 0) {
      const ownerTenant = adapter.service.getRecordOwnerTenant(recordId);
      if (ownerTenant === null) {
        return jsonResponse(
          404,
          buildErrorEnvelope({
            code: F07_ERROR_CODES.NOT_FOUND,
            message: `State record "${recordId}" was not found.`,
            correlationId,
            traceId,
            retryable: false,
            timestamp: adapter.getNowIso(),
          }),
          baseHeaders
        );
      }
      if (ownerTenant !== principal.tenantId) {
        adapter.log({
          level: "warn",
          event: "idor_record_access_blocked",
          tenantId: principal.tenantId,
          traceId,
          correlationId,
          details: { recordId },
        });
        return jsonResponse(
          403,
          buildErrorEnvelope({
            code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
            message:
              "Access to another tenant's theme state record is forbidden.",
            correlationId,
            traceId,
            retryable: false,
            timestamp: adapter.getNowIso(),
          }),
          baseHeaders
        );
      }
      const record = adapter.service.getRecordForTenant(
        principal.tenantId,
        recordId
      );
      return jsonResponse(200, { record }, baseHeaders);
    }

    const records = adapter.service.listRecordsForTenant(principal.tenantId);
    return jsonResponse(
      200,
      {
        tenantId: principal.tenantId,
        count: records.length,
        records,
      },
      baseHeaders
    );
  }

  if (method === "POST") {
    if (!principal.scopes.includes("theme:write")) {
      return jsonResponse(
        403,
        buildErrorEnvelope({
          code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Missing required scope: theme:write.",
          correlationId,
          traceId,
          retryable: false,
          timestamp: adapter.getNowIso(),
        }),
        baseHeaders
      );
    }

    const rawBody = await request.text();
    const headerIdempotencyKey =
      request.headers.get("idempotency-key") ?? undefined;
    const validation = parseAndValidateTriggerJson(rawBody, {
      headerIdempotencyKey,
      headerTenantId: principal.tenantId,
      headerTraceId: traceId,
      headerCorrelationId: correlationId,
      nowIso: adapter.getNowIso(),
    });

    if (!validation.ok) {
      return jsonResponse(
        validation.status,
        buildErrorEnvelope({
          code: validation.code,
          message: validation.message,
          correlationId,
          traceId,
          retryable: false,
          timestamp: adapter.getNowIso(),
        }),
        baseHeaders
      );
    }

    const trigger = validation.value;
    if (trigger.tenantId !== principal.tenantId) {
      adapter.log({
        level: "warn",
        event: "rebac_write_tenant_mismatch",
        tenantId: principal.tenantId,
        traceId,
        correlationId,
        details: { payloadTenantId: trigger.tenantId },
      });
      return jsonResponse(
        403,
        buildErrorEnvelope({
          code: F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          message: "Payload tenantId does not match authenticated tenant.",
          correlationId,
          traceId,
          retryable: false,
          timestamp: adapter.getNowIso(),
        }),
        baseHeaders
      );
    }

    const result = await adapter.service.executeSwitch(trigger, (input) =>
      adapter.dispatchWithResilience(input)
    );

    if (result.record.status === F07_RECORD_STATUS.FAILED) {
      adapter.log({
        level: "error",
        event: "theme_switch_provider_unavailable",
        tenantId: trigger.tenantId,
        traceId: trigger.traceId,
        correlationId: trigger.correlationId,
        details: {
          targetId: trigger.targetId,
          recordId: result.record.id,
        },
      });
      return jsonResponse(
        503,
        buildErrorEnvelope({
          code: F07_ERROR_CODES.PROVIDER_UNAVAILABLE,
          message: `Downstream target "${trigger.targetId}" is unavailable.`,
          correlationId: trigger.correlationId,
          traceId: trigger.traceId,
          retryable: true,
          timestamp: adapter.getNowIso(),
        }),
        {
          ...baseHeaders,
          "x-audit-checksum": result.record.audit_checksum,
        }
      );
    }

    const cloudEvent: CloudEventEnvelope<ThemeSwitchEventData> = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      source: F07_ENDPOINT,
      type: F07_EVENT_TYPE,
      subject: `${trigger.tenantId}/${trigger.brandId}/${trigger.mode}`,
      time: adapter.getNowIso(),
      datacontenttype: "application/json",
      tenantid: trigger.tenantId,
      traceid: trigger.traceId,
      correlationid: trigger.correlationId,
      idempotencykey: trigger.idempotencyKey,
      auditchecksum: result.record.audit_checksum,
      data: {
        recordId: result.record.id,
        tenantId: trigger.tenantId,
        targetId: trigger.targetId,
        status: result.record.status,
        replayed: result.replayed,
        fallbackApplied: result.fallbackApplied,
        fallbackReason: result.fallbackReason,
        dispatchLagMs: result.dispatchLagMs,
        theme: result.theme,
      },
    };

    if (!result.replayed) {
      adapter.emitCloudEvent(cloudEvent);
    }

    adapter.log({
      level: result.fallbackApplied ? "warn" : "info",
      event: result.replayed
        ? "theme_switch_replayed"
        : result.fallbackApplied
          ? "theme_switch_fallback"
          : "theme_switch_completed",
      tenantId: trigger.tenantId,
      traceId: trigger.traceId,
      correlationId: trigger.correlationId,
      details: {
        recordId: result.record.id,
        targetId: trigger.targetId,
        dispatchLagMs: result.dispatchLagMs,
        fallbackApplied: result.fallbackApplied,
      },
    });

    return jsonResponse(
      result.replayed ? 200 : 201,
      {
        record: result.record,
        event: cloudEvent,
      },
      {
        ...baseHeaders,
        "x-audit-checksum": result.record.audit_checksum,
        "x-idempotency-replayed": result.replayed ? "true" : "false",
      }
    );
  }

  return jsonResponse(
    405,
    buildErrorEnvelope({
      code: F07_ERROR_CODES.METHOD_NOT_ALLOWED,
      message: `HTTP method ${method} is not supported on ${F07_ENDPOINT}.`,
      correlationId,
      traceId,
      retryable: false,
      timestamp: adapter.getNowIso(),
    }),
    {
      ...baseHeaders,
      allow: "GET, POST",
    }
  );
};

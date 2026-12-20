import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch3RuntimeDeps } from "./runtime-composition.server";

export const F11_FEATURE_ID = "R05-F11";
export const F11_EVENT_TYPE =
  "com.atelier.r05.r07_telemetry_error_usage_metering_hook.v1";
export const F11_ROUTE_SOURCE = "/api/v2/telemetry-otel";

export const F11TelemetrySchema = z.object({
  id: z.string().min(1).max(120).optional(),
  serviceName: z.string().min(1).max(120),
  windowMinutes: z.number().int().min(1).max(1440).default(5),
  totalRequests: z.number().int().min(0),
  errorCount: z.number().int().min(0),
  p95LatencyMs: z.number().min(0).max(120_000),
  costAnomalyScore: z.number().min(0).max(1).default(0),
  baseSampleRate: z.number().min(0.01).max(1).default(0.1),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F11TelemetryPayload = z.infer<typeof F11TelemetrySchema>;

export interface TelemetrySamplingDecision {
  readonly effectiveSampleRate: number;
  readonly preserveFullTrace: boolean;
  readonly errorRatePct: number;
  readonly sloBurnStatus: "healthy" | "warning" | "critical";
}

export const computeAdaptiveSampling = (
  payload: F11TelemetryPayload
): TelemetrySamplingDecision => {
  const errorRatePct =
    payload.totalRequests === 0
      ? 0
      : Number(((payload.errorCount / payload.totalRequests) * 100).toFixed(2));
  const preserveFullTrace =
    payload.errorCount > 0 ||
    payload.p95LatencyMs > 500 ||
    payload.costAnomalyScore >= 0.7;
  const effectiveSampleRate = preserveFullTrace ? 1 : payload.baseSampleRate;
  const sloBurnStatus =
    errorRatePct >= 5 || payload.p95LatencyMs > 1500
      ? "critical"
      : errorRatePct >= 1 || payload.p95LatencyMs > 500
        ? "warning"
        : "healthy";
  return {
    effectiveSampleRate,
    preserveFullTrace,
    errorRatePct,
    sloBurnStatus,
  };
};

const appendF11Audit = async (
  deps: Batch3RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F11_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F11_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F11_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF11Loader = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F11.",
        },
      },
      429
    );
  }
  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          "r05TelemetrySloWindowsF11",
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        "r05TelemetrySloWindowsF11",
        auth.principal.tenantId,
        50
      );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "telemetry.snapshot",
        data: {
          featureId: F11_FEATURE_ID,
          count: records.length,
          latencyMs: measureServerMs(startMs),
        },
      },
    ]);
  }
  return buildNoStoreJsonResponse(
    {
      featureId: F11_FEATURE_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF11Action = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: method === "DELETE" ? "admin" : "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F11.",
        },
      },
      429
    );
  }
  if (method === "DELETE") {
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_REQUEST",
            message: "Query param 'id' required.",
          },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      "r05TelemetrySloWindowsF11",
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "NOT_FOUND", message: "Record not found for tenant." },
        },
        404
      );
    }
    const auditChecksum = await appendF11Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F11_FEATURE_ID,
        id,
        status: "DELETED",
        auditChecksum,
        ledgerRefunded: false,
      },
      200
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
      },
      400
    );
  }
  const parsed = F11TelemetrySchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid telemetry payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }
  const payload = parsed.data;
  const sampling = computeAdaptiveSampling(payload);
  const payloadHash = sha256Canonical({
    serviceName: payload.serviceName,
    totalRequests: payload.totalRequests,
    errorCount: payload.errorCount,
    p95LatencyMs: payload.p95LatencyMs,
  });

  let degraded = false;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF11Audit(
      deps,
      auth.principal,
      "UPDATE_SLO_WINDOW",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(
      "r05TelemetrySloWindowsF11",
      {
        id: payload.id,
        tenantId: auth.principal.tenantId,
        expectedVersion: payload.expectedVersion,
        status: degraded ? "DEGRADED_FALLBACK" : "RECORDED",
        payloadJson: payload,
        extraMetaJson: { payloadHash, sampling },
        auditChecksum,
        degraded,
      }
    );
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock mismatch.",
          },
        },
        409
      );
    }
    const event = buildCloudEvent({
      type: F11_EVENT_TYPE,
      source: F11_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        sloBurnStatus: sampling.sloBurnStatus,
        degraded,
      },
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F11_FEATURE_ID,
        record: updated.record,
        sampling,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f11-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;
  const existing = await deps.repository.findByIdempotencyKey(
    "r05TelemetrySloWindowsF11",
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const meta = existing.extraMetaJson as
      | { payloadHash?: string; sampling?: TelemetrySamplingDecision }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F11_FEATURE_ID,
        idempotentReplay: true,
        record: existing,
        sampling: meta?.sampling ?? sampling,
      },
      200
    );
  }

  const auditChecksum = await appendF11Audit(
    deps,
    auth.principal,
    "CREATE_SLO_WINDOW",
    payloadHash
  );
  const created = await deps.repository.createRecord(
    "r05TelemetrySloWindowsF11",
    {
      id: payload.id ?? `f11_${randomUUID()}`,
      tenantId: auth.principal.tenantId,
      idempotencyKey,
      status: degraded ? "DEGRADED_FALLBACK" : "RECORDED",
      payloadJson: payload,
      extraMetaJson: { payloadHash, sampling },
      auditChecksum,
      degraded,
    }
  );
  const event = buildCloudEvent({
    type: F11_EVENT_TYPE,
    source: F11_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      sloBurnStatus: sampling.sloBurnStatus,
      degraded,
    },
  });
  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "telemetry.recorded",
        data: {
          recordId: created.id,
          effectiveSampleRate: sampling.effectiveSampleRate,
        },
      },
    ]);
  }
  return buildNoStoreJsonResponse(
    {
      featureId: F11_FEATURE_ID,
      record: created,
      sampling,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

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
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch5RuntimeDeps } from "./runtime-composition.server";

export const F23_FEATURE_ID = "R05-F23" as const;
export const F23_CONTRACT_ID = "contracts.bi.embed.jwt.v1" as const;
export const F23_MODEL_KEY = "r05ReportSchedulesF23" as const;
export const F23_EVENT_TYPE =
  "com.atelier.r05.r37_embedded_analytics_executive_dashboards.v1" as const;
export const F23_ROUTE_SOURCE = "/api/v2/embedded-analytics" as const;

export const f23AnalyticsRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  dashboardId: z.string().min(1).max(120),
  widgetIds: z.array(z.string().min(1)).min(1).max(32),
  ttlSeconds: z.number().int().min(60).max(900).default(300),
  rlsTenantFilter: z.string().min(1).max(120).optional(),
  scheduleCron: z.string().min(5).max(64).default("0 9 * * 1"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F23AnalyticsRequest = z.infer<typeof f23AnalyticsRequestSchema>;

export interface EmbedAnalyticsJwtInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly rlsTenantId?: string;
  readonly ttlSeconds?: number;
  readonly nowEpochSec?: number;
}

export interface EmbedAnalyticsJwtClaims {
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly rlsTenantId: string;
  readonly iat: number;
  readonly exp: number;
}

export interface MintedEmbedAnalyticsJwt {
  readonly token: string;
  readonly expiresAtIso: string;
  readonly renderMs: number;
  readonly slaWithinBudget: boolean;
}

export interface VerifyEmbedAnalyticsJwtResult {
  readonly valid: boolean;
  readonly claims?: EmbedAnalyticsJwtClaims;
  readonly reason?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

export const mintEmbedAnalyticsJwt = (
  claims: EmbedAnalyticsJwtInput,
  secret: string
): MintedEmbedAnalyticsJwt => {
  const startMs = performance.now();
  const iat = claims.nowEpochSec ?? Math.floor(Date.now() / 1000);
  const ttlSeconds = claims.ttlSeconds ?? 300;
  const exp = iat + ttlSeconds;

  const header = {
    alg: "HS256",
    typ: "JWT",
  } as const;

  const payload: EmbedAnalyticsJwtClaims = {
    tenantId: claims.tenantId,
    actorId: claims.actorId,
    dashboardId: claims.dashboardId,
    widgetIds: [...claims.widgetIds],
    rlsTenantId: claims.rlsTenantId ?? claims.tenantId,
    iat,
    exp,
  };

  const encodedHeader = Buffer.from(JSON.stringify(header), "utf8").toString(
    "base64url"
  );
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url"
  );
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signature = hmacSha256Hex(signingInput, secret);
  const token = `${signingInput}.${signature}`;
  const renderMs = measureServerMs(startMs);

  return {
    token,
    expiresAtIso: new Date(exp * 1000).toISOString(),
    renderMs,
    slaWithinBudget: renderMs < 250,
  };
};

export const verifyEmbedAnalyticsJwt = (
  token: string,
  secret: string,
  nowEpochSec?: number
): VerifyEmbedAnalyticsJwtResult => {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { valid: false, reason: "INVALID_JWS_STRUCTURE" };
  }
  const [encodedHeader, encodedPayload, providedSignature] = parts;
  if (!encodedHeader || !encodedPayload || !providedSignature) {
    return { valid: false, reason: "INVALID_JWS_STRUCTURE" };
  }

  let parsedHeader: unknown;
  try {
    parsedHeader = JSON.parse(
      Buffer.from(encodedHeader, "base64url").toString("utf8")
    );
  } catch {
    return { valid: false, reason: "INVALID_JWS_HEADER" };
  }

  if (
    !isRecord(parsedHeader) ||
    parsedHeader.alg !== "HS256" ||
    parsedHeader.typ !== "JWT"
  ) {
    return { valid: false, reason: "INVALID_JWS_HEADER" };
  }

  const signingInput = `${encodedHeader}.${encodedPayload}`;
  if (!verifyHmacConstantTime(signingInput, providedSignature, secret)) {
    return { valid: false, reason: "INVALID_SIGNATURE" };
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(
      Buffer.from(encodedPayload, "base64url").toString("utf8")
    );
  } catch {
    return { valid: false, reason: "INVALID_CLAIMS" };
  }

  if (
    !isRecord(parsedPayload) ||
    typeof parsedPayload.tenantId !== "string" ||
    typeof parsedPayload.actorId !== "string" ||
    typeof parsedPayload.dashboardId !== "string" ||
    !isStringArray(parsedPayload.widgetIds) ||
    typeof parsedPayload.rlsTenantId !== "string" ||
    typeof parsedPayload.iat !== "number" ||
    typeof parsedPayload.exp !== "number"
  ) {
    return { valid: false, reason: "INVALID_CLAIMS" };
  }

  const now = nowEpochSec ?? Math.floor(Date.now() / 1000);
  if (!(parsedPayload.exp > now)) {
    return { valid: false, reason: "TOKEN_EXPIRED" };
  }

  const claims: EmbedAnalyticsJwtClaims = {
    tenantId: parsedPayload.tenantId,
    actorId: parsedPayload.actorId,
    dashboardId: parsedPayload.dashboardId,
    widgetIds: parsedPayload.widgetIds,
    rlsTenantId: parsedPayload.rlsTenantId,
    iat: parsedPayload.iat,
    exp: parsedPayload.exp,
  };

  return { valid: true, claims };
};

const appendF23Audit = async (
  deps: Batch5RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F23_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F23_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F23_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF23Loader = async (
  request: Request,
  deps: Batch5RuntimeDeps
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
          message: "Rate limit exceeded for R05-F23.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F23_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listByTenant(
        F23_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Embedded analytics report schedule not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F23_FEATURE_ID,
    25
  );

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  const circuitState = circuitOpen ? "OPEN" : "CLOSED";
  const degraded = circuitOpen;

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "analytics.snapshot",
        data: {
          featureId: F23_FEATURE_ID,
          contract: F23_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState,
          degraded,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "analytics.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F23_FEATURE_ID,
      contract: F23_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState,
      degraded,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF23Action = async (
  request: Request,
  deps: Batch5RuntimeDeps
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
          message: "Rate limit exceeded for R05-F23.",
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
      F23_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Embedded analytics report schedule not found for tenant.",
          },
        },
        404
      );
    }
    const auditChecksum = await appendF23Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F23_FEATURE_ID,
        contract: F23_CONTRACT_ID,
        id,
        status: "DELETED",
        auditChecksum,
        ledgerRefunded: false,
        latencyMs: measureServerMs(startMs),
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

  const parsed = f23AnalyticsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid embedded analytics payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  if (
    payload.rlsTenantFilter !== undefined &&
    payload.rlsTenantFilter !== auth.principal.tenantId
  ) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RLS_TENANT_SPOOFING_DENIED",
          message:
            "Cross-tenant RLS filter spoofing is denied for embedded analytics.",
        },
      },
      403
    );
  }

  const payloadHash = sha256Canonical({
    dashboardId: payload.dashboardId,
    widgetIds: [...payload.widgetIds],
    ttlSeconds: payload.ttlSeconds,
    rlsTenantFilter: payload.rlsTenantFilter ?? auth.principal.tenantId,
    scheduleCron: payload.scheduleCron,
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

  const circuitState = deps.circuitBreaker.isOpen(auth.principal.tenantId)
    ? "OPEN"
    : "CLOSED";

  const embedJwt = mintEmbedAnalyticsJwt(
    {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      dashboardId: payload.dashboardId,
      widgetIds: payload.widgetIds,
      rlsTenantId: auth.principal.tenantId,
      ttlSeconds: payload.ttlSeconds,
    },
    deps.encryptionSecret
  );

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

    const auditChecksum = await appendF23Audit(
      deps,
      auth.principal,
      "UPDATE_ANALYTICS_SCHEDULE",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F23_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, embedJwt, circuitState },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock mismatch or cross-tenant record.",
          },
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F23_EVENT_TYPE,
      source: F23_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        dashboardId: payload.dashboardId,
        widgetCount: payload.widgetIds.length,
        scheduleCron: payload.scheduleCron,
        slaWithinBudget: embedJwt.slaWithinBudget,
        degraded,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F23_FEATURE_ID,
        contract: F23_CONTRACT_ID,
        record: updated.record,
        embedJwt,
        token: embedJwt.token,
        expiresAtIso: embedJwt.expiresAtIso,
        renderMs: embedJwt.renderMs,
        slaWithinBudget: embedJwt.slaWithinBudget,
        circuitState,
        degraded,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f23-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F23_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const meta = existing.extraMetaJson as
      | {
          readonly payloadHash?: string;
          readonly embedJwt?: MintedEmbedAnalyticsJwt;
        }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key reused with different embedded analytics payload.",
          },
        },
        409
      );
    }
    const existingJwt = meta?.embedJwt ?? embedJwt;
    return buildNoStoreJsonResponse(
      {
        featureId: F23_FEATURE_ID,
        contract: F23_CONTRACT_ID,
        replayed: true,
        idempotentReplay: true,
        record: existing,
        embedJwt: existingJwt,
        token: existingJwt.token,
        expiresAtIso: existingJwt.expiresAtIso,
        renderMs: existingJwt.renderMs,
        slaWithinBudget: existingJwt.slaWithinBudget,
        circuitState,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f23_${randomUUID()}`;
  const auditChecksum = await appendF23Audit(
    deps,
    auth.principal,
    "CREATE_ANALYTICS_SCHEDULE",
    payloadHash
  );
  const created = await deps.repository.createRecord(F23_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, embedJwt, circuitState },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F23_EVENT_TYPE,
    source: F23_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      dashboardId: payload.dashboardId,
      widgetCount: payload.widgetIds.length,
      scheduleCron: payload.scheduleCron,
      slaWithinBudget: embedJwt.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "analytics.minted",
        data: {
          recordId: created.id,
          dashboardId: payload.dashboardId,
          expiresAtIso: embedJwt.expiresAtIso,
          renderMs: embedJwt.renderMs,
          slaWithinBudget: embedJwt.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "analytics.completed",
        data: {
          eventId: event.id,
          circuitState,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F23_FEATURE_ID,
      contract: F23_CONTRACT_ID,
      replayed: false,
      record: created,
      embedJwt,
      token: embedJwt.token,
      expiresAtIso: embedJwt.expiresAtIso,
      renderMs: embedJwt.renderMs,
      slaWithinBudget: embedJwt.slaWithinBudget,
      circuitState,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

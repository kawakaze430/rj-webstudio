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
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch4RuntimeDeps } from "./runtime-composition.server";

export const F20_CONTRACT_ID = "contracts.telemetry.otel.v1" as const;
export const F20_FEATURE_ID = "R05-F20" as const;
export const F20_MODEL_KEY = "r05BillingEntitlementsF20" as const;
export const F20_EVENT_TYPE =
  "com.atelier.r05.stripe_usage_metering_self_serve_billing.v1" as const;
export const F20_ROUTE_SOURCE = "/api/v2/billing-metering" as const;

export const f20BillingRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  planTier: z.enum(["free", "pro", "team", "enterprise"]),
  metricName: z.string().min(1).max(64),
  windowStartIso: z.string().min(10).max(40),
  windowEndIso: z.string().min(10).max(40),
  usageUnits: z.number().int().min(0).max(100_000_000),
  unitPriceCents: z.number().min(0).max(10_000).default(1),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F20BillingRequest = z.infer<typeof f20BillingRequestSchema>;

const PLAN_QUOTAS: Readonly<Record<F20BillingRequest["planTier"], number>> = {
  free: 1_000,
  pro: 50_000,
  team: 250_000,
  enterprise: 5_000_000,
};

export interface BillingEntitlementResult {
  readonly planTier: F20BillingRequest["planTier"];
  readonly metricName: string;
  readonly quota: number;
  readonly quotaUnits: number;
  readonly usageUnits: number;
  readonly remainingUnits: number;
  readonly overageUnits: number;
  readonly unitPriceCents: number;
  readonly overageCents: number;
  readonly allowed: boolean;
  readonly hardCapEnforced: boolean;
  readonly evaluationMs: number;
}

export const evaluateBillingEntitlement = (
  input: F20BillingRequest
): BillingEntitlementResult => {
  const startMs = performance.now();
  const quotaUnits = PLAN_QUOTAS[input.planTier];
  const overageUnits = Math.max(0, input.usageUnits - quotaUnits);
  const remainingUnits = Math.max(0, quotaUnits - input.usageUnits);
  const isFreeTier = input.planTier === "free";
  const allowed = isFreeTier ? input.usageUnits <= quotaUnits : true;
  const overageCents = isFreeTier
    ? 0
    : Math.round(overageUnits * input.unitPriceCents);
  const evaluationMs = measureServerMs(startMs);

  return {
    planTier: input.planTier,
    metricName: input.metricName,
    quota: quotaUnits,
    quotaUnits,
    usageUnits: input.usageUnits,
    remainingUnits,
    overageUnits,
    unitPriceCents: input.unitPriceCents,
    overageCents,
    allowed,
    hardCapEnforced: isFreeTier,
    evaluationMs,
  };
};

export const signStripeWebhookHeader = (
  payloadJson: string,
  timestampSec: number,
  secret: string
): string => {
  const signature = hmacSha256Hex(`${timestampSec}.${payloadJson}`, secret);
  return `t=${timestampSec},v1=${signature}`;
};

export const verifyStripeWebhookHeader = (
  payloadJson: string,
  header: string,
  secret: string
): boolean => {
  if (header.trim().length === 0 || secret.length === 0) {
    return false;
  }
  let timestampRaw = "";
  let signatureHex = "";
  for (const segment of header.split(",")) {
    const trimmed = segment.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim();
    if (key === "t" && timestampRaw.length === 0) {
      timestampRaw = value;
    } else if (key === "v1" && signatureHex.length === 0) {
      signatureHex = value;
    }
  }
  if (!/^\d+$/.test(timestampRaw) || !/^[0-9a-fA-F]+$/.test(signatureHex)) {
    return false;
  }
  const parsedTimestamp = Number.parseInt(timestampRaw, 10);
  if (!Number.isSafeInteger(parsedTimestamp) || parsedTimestamp < 0) {
    return false;
  }
  return verifyHmacConstantTime(
    `${timestampRaw}.${payloadJson}`,
    signatureHex,
    secret
  );
};

const extractBillingPayloadFingerprint = (input: F20BillingRequest): string =>
  sha256Canonical({
    planTier: input.planTier,
    metricName: input.metricName,
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
    usageUnits: input.usageUnits,
    unitPriceCents: input.unitPriceCents,
  });

const extractStoredPayloadHash = (
  extraMetaJson: unknown,
  payloadJson: unknown
): string | null => {
  if (extraMetaJson && typeof extraMetaJson === "object") {
    const meta = extraMetaJson as Record<string, unknown>;
    if (typeof meta.payloadHash === "string" && meta.payloadHash.length > 0) {
      return meta.payloadHash;
    }
  }
  if (payloadJson && typeof payloadJson === "object") {
    const parsed = f20BillingRequestSchema.safeParse(payloadJson);
    if (parsed.success) {
      return extractBillingPayloadFingerprint(parsed.data);
    }
  }
  return null;
};

const appendBillingAuditLedger = async (
  deps: Batch4RuntimeDeps,
  principal: VerifiedPrincipal,
  params: {
    readonly action: string;
    readonly costUnits: number;
    readonly subjectId: string;
    readonly payloadHash: string;
  }
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F20_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F20_FEATURE_ID,
    actorId: principal.actorId,
    action: params.action,
    subjectId: params.subjectId,
    costUnits: params.costUnits,
    payloadHash: params.payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F20_FEATURE_ID,
    actorId: principal.actorId,
    action: params.action,
    costUnits: params.costUnits,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

const buildSignedWebhookEnvelope = (params: {
  readonly principal: VerifiedPrincipal;
  readonly subject: string;
  readonly data: Record<string, unknown>;
  readonly secret: string;
}) => {
  const event = buildCloudEvent({
    type: F20_EVENT_TYPE,
    source: F20_ROUTE_SOURCE,
    subject: params.subject,
    data: {
      contractId: F20_CONTRACT_ID,
      featureId: F20_FEATURE_ID,
      tenantId: params.principal.tenantId,
      actorId: params.principal.actorId,
      ...params.data,
    },
  });
  const timestampSec = Math.floor(Date.now() / 1000);
  const stripeWebhookPayload = canonicalJson(event);
  const stripeSignatureHeader = signStripeWebhookHeader(
    stripeWebhookPayload,
    timestampSec,
    params.secret
  );
  return { event, stripeWebhookPayload, stripeSignatureHeader };
};

const buildRateLimitResponse = (remaining: number): Response =>
  buildNoStoreJsonResponse(
    {
      error: {
        code: "RATE_LIMITED",
        message: "Tenant rate limit exceeded for billing metering.",
      },
      featureId: F20_FEATURE_ID,
      contractId: F20_CONTRACT_ID,
      remaining,
    },
    429
  );

const parseJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const raw = await request.text();
    if (raw.trim().length === 0) {
      return { ok: true, data: {} };
    }
    return { ok: true, data: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
};

export const handleF20Loader = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const authOutcome = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!authOutcome.ok) {
    return authOutcome.response;
  }
  const { principal } = authOutcome;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildRateLimitResponse(rate.remaining);
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim() ?? "";
  const streamParam = url.searchParams.get("stream")?.trim() ?? "";
  const limitRaw = url.searchParams.get("limit")?.trim() ?? "";
  const parsedLimit = limitRaw.length > 0 ? Number.parseInt(limitRaw, 10) : 50;
  const take =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 200)
      : 50;

  if (idParam.length > 0) {
    const record = await deps.repository.findById(
      F20_MODEL_KEY,
      principal.tenantId,
      idParam
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Billing entitlement record not found for tenant.",
          },
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
        },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        ok: true,
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        tenantId: principal.tenantId,
        item: record,
        record,
        degraded: deps.circuitBreaker.isOpen(principal.tenantId),
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const [records, ledgerEntries] = await Promise.all([
    deps.repository.listByTenant(F20_MODEL_KEY, principal.tenantId, take),
    deps.repository.listLedgerEntries(principal.tenantId, F20_FEATURE_ID, take),
  ]);

  const degraded = deps.circuitBreaker.isOpen(principal.tenantId);
  const serverMs = measureServerMs(startMs);

  if (streamParam === "1" || streamParam.toLowerCase() === "true") {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "billing.stream.started",
        data: {
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
          tenantId: principal.tenantId,
        },
      },
      {
        id: randomUUID(),
        event: "billing.records.snapshot",
        data: {
          count: records.length,
          items: records,
          records,
          degraded,
        },
      },
      {
        id: randomUUID(),
        event: "billing.stream.completed",
        data: {
          count: records.length,
          ledgerCount: ledgerEntries.length,
          serverMs,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      featureId: F20_FEATURE_ID,
      contractId: F20_CONTRACT_ID,
      tenantId: principal.tenantId,
      items: records,
      records,
      ledgerEntries,
      count: records.length,
      degraded,
      rateLimitRemaining: rate.remaining,
      serverMs,
    },
    200
  );
};

export const handleF20Action = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  if (
    method !== "POST" &&
    method !== "PUT" &&
    method !== "PATCH" &&
    method !== "DELETE"
  ) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `HTTP method '${method}' is not supported.`,
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
      },
      405
    );
  }

  const requiredRole = method === "DELETE" ? "admin" : "editor";
  const authOutcome = await authenticateR05Request(request, deps.auth, {
    requiredRole,
  });
  if (!authOutcome.ok) {
    return authOutcome.response;
  }
  const { principal } = authOutcome;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildRateLimitResponse(rate.remaining);
  }

  const url = new URL(request.url);
  const stripeSigHeader = request.headers.get("stripe-signature");
  let rawTextForWebhook: string | null = null;
  if (stripeSigHeader !== null) {
    rawTextForWebhook = await request.clone().text();
    if (
      !verifyStripeWebhookHeader(
        rawTextForWebhook,
        stripeSigHeader,
        deps.encryptionSecret
      )
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_STRIPE_SIGNATURE",
            message: "Invalid or tampered stripe-signature header.",
          },
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
        },
        401
      );
    }
  }
  const bodyOutcome = await parseJsonBody(request);
  if (!bodyOutcome.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
      },
      400
    );
  }

  if (method === "DELETE") {
    const bodyObj =
      bodyOutcome.data && typeof bodyOutcome.data === "object"
        ? (bodyOutcome.data as Record<string, unknown>)
        : {};
    const bodyId = typeof bodyObj.id === "string" ? bodyObj.id.trim() : "";
    const queryId = url.searchParams.get("id")?.trim() ?? "";
    const targetId = bodyId.length > 0 ? bodyId : queryId;
    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Record id is required for DELETE.",
          },
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      F20_MODEL_KEY,
      principal.tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Billing entitlement record not found for tenant.",
          },
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
        },
        404
      );
    }

    const auditChecksum = await appendBillingAuditLedger(deps, principal, {
      action: "SOFT_DELETE",
      costUnits: 0,
      subjectId: targetId,
      payloadHash: sha256Canonical({ id: targetId, action: "SOFT_DELETE" }),
    });
    const signed = buildSignedWebhookEnvelope({
      principal,
      subject: targetId,
      data: { action: "SOFT_DELETE", ledgerPreserved: true, auditChecksum },
      secret: deps.encryptionSecret,
    });

    return buildNoStoreJsonResponse(
      {
        ok: true,
        deleted: true,
        id: targetId,
        ledgerPreserved: true,
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        tenantId: principal.tenantId,
        auditChecksum,
        event: signed.event,
        stripeWebhookPayload: signed.stripeWebhookPayload,
        stripeSignatureHeader: signed.stripeSignatureHeader,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const parsed = f20BillingRequestSchema.safeParse(bodyOutcome.data);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid billing metering payload.",
          issues: parsed.error.issues,
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
      },
      400
    );
  }

  const input = parsed.data;
  const entitlement = evaluateBillingEntitlement(input);
  const payloadHash = extractBillingPayloadFingerprint(input);
  const canonicalPayload = canonicalJson({
    planTier: input.planTier,
    metricName: input.metricName,
    windowStartIso: input.windowStartIso,
    windowEndIso: input.windowEndIso,
    usageUnits: input.usageUnits,
    unitPriceCents: input.unitPriceCents,
  });

  if (input.simulateUpstreamFailure === true) {
    const opened = deps.circuitBreaker.recordFailure(principal.tenantId);
    if (!opened && !deps.circuitBreaker.isOpen(principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "UPSTREAM_BILLING_UNAVAILABLE",
            message: "Upstream Stripe metering endpoint failed.",
          },
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
          tenantId: principal.tenantId,
          degraded: false,
          circuitBreakerOpen: false,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }
    const fallbackSubject = input.id ?? `degraded-${randomUUID()}`;
    const signed = buildSignedWebhookEnvelope({
      principal,
      subject: fallbackSubject,
      data: {
        action: "DEGRADED_FALLBACK",
        degraded: true,
        entitlement,
      },
      secret: deps.encryptionSecret,
    });
    return buildNoStoreJsonResponse(
      {
        ok: true,
        degraded: true,
        circuitBreakerOpen: true,
        fallbackMode: "local_entitlement_evaluation",
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        tenantId: principal.tenantId,
        entitlement,
        event: signed.event,
        stripeWebhookPayload: signed.stripeWebhookPayload,
        stripeSignatureHeader: signed.stripeSignatureHeader,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  if (deps.circuitBreaker.isOpen(principal.tenantId)) {
    const fallbackSubject = input.id ?? `degraded-${randomUUID()}`;
    const signed = buildSignedWebhookEnvelope({
      principal,
      subject: fallbackSubject,
      data: {
        action: "DEGRADED_FALLBACK",
        degraded: true,
        entitlement,
      },
      secret: deps.encryptionSecret,
    });
    return buildNoStoreJsonResponse(
      {
        ok: true,
        degraded: true,
        circuitBreakerOpen: true,
        fallbackMode: "local_entitlement_evaluation",
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        tenantId: principal.tenantId,
        entitlement,
        event: signed.event,
        stripeWebhookPayload: signed.stripeWebhookPayload,
        stripeSignatureHeader: signed.stripeSignatureHeader,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  deps.circuitBreaker.recordSuccess(principal.tenantId);

  if (method === "POST") {
    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      "";
    const idempotencyKey =
      headerIdempotencyKey.length > 0
        ? headerIdempotencyKey
        : `f20-${randomUUID()}`;

    const existing = await deps.repository.findByIdempotencyKey(
      F20_MODEL_KEY,
      principal.tenantId,
      idempotencyKey
    );
    if (existing) {
      const existingHash = extractStoredPayloadHash(
        existing.extraMetaJson,
        existing.payloadJson
      );
      if (existingHash !== null && existingHash !== payloadHash) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key already used with a different billing metering payload.",
            },
            featureId: F20_FEATURE_ID,
            contractId: F20_CONTRACT_ID,
            idempotencyKey,
          },
          409
        );
      }

      const signed = buildSignedWebhookEnvelope({
        principal,
        subject: existing.id,
        data: {
          action: "METER_USAGE_REPLAY",
          idempotentReplay: true,
          entitlement,
        },
        secret: deps.encryptionSecret,
      });
      return buildNoStoreJsonResponse(
        {
          ok: true,
          idempotentReplay: true,
          featureId: F20_FEATURE_ID,
          contractId: F20_CONTRACT_ID,
          tenantId: principal.tenantId,
          record: existing,
          entitlement,
          auditChecksum: existing.auditChecksum,
          degraded: existing.degraded,
          event: signed.event,
          stripeWebhookPayload: signed.stripeWebhookPayload,
          stripeSignatureHeader: signed.stripeSignatureHeader,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    const recordId = input.id ?? randomUUID();
    const status = entitlement.allowed ? "ACTIVE" : "QUOTA_EXCEEDED";
    const auditChecksum = await appendBillingAuditLedger(deps, principal, {
      action: "METER_USAGE",
      costUnits: input.usageUnits,
      subjectId: recordId,
      payloadHash,
    });
    const record = await deps.repository.createRecord(F20_MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status,
      payloadJson: {
        ...input,
        entitlement,
      },
      extraMetaJson: {
        payloadHash,
        canonicalPayload,
        contractId: F20_CONTRACT_ID,
        featureId: F20_FEATURE_ID,
      },
      auditChecksum,
      degraded: false,
    });
    const signed = buildSignedWebhookEnvelope({
      principal,
      subject: record.id,
      data: {
        action: "METER_USAGE",
        status,
        entitlement,
        auditChecksum,
      },
      secret: deps.encryptionSecret,
    });
    const serverMs = measureServerMs(startMs);

    if (input.streamSse === true) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "billing.entitlement.evaluated",
          data: { recordId: record.id, entitlement },
        },
        {
          id: randomUUID(),
          event: "billing.usage.recorded",
          data: {
            record,
            auditChecksum,
            event: signed.event,
            stripeSignatureHeader: signed.stripeSignatureHeader,
            serverMs,
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        ok: true,
        idempotentReplay: false,
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        tenantId: principal.tenantId,
        record,
        entitlement,
        auditChecksum,
        degraded: false,
        event: signed.event,
        stripeWebhookPayload: signed.stripeWebhookPayload,
        stripeSignatureHeader: signed.stripeSignatureHeader,
        serverMs,
      },
      201
    );
  }

  const targetId = input.id ?? url.searchParams.get("id")?.trim() ?? "";
  if (targetId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Record id is required for update.",
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
      },
      400
    );
  }

  const existing = await deps.repository.findById(
    F20_MODEL_KEY,
    principal.tenantId,
    targetId
  );
  if (!existing) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Billing entitlement record not found for tenant.",
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
      },
      404
    );
  }

  const expectedVersion = input.expectedVersion ?? existing.version;
  const status = entitlement.allowed ? "ACTIVE" : "QUOTA_EXCEEDED";
  const pendingChecksum = sha256Canonical({
    id: targetId,
    expectedVersion,
    payloadHash,
    status,
  });

  const updateResult = await deps.repository.updateOptimistic(F20_MODEL_KEY, {
    id: targetId,
    tenantId: principal.tenantId,
    expectedVersion,
    status,
    payloadJson: {
      ...input,
      entitlement,
    },
    extraMetaJson: {
      payloadHash,
      canonicalPayload,
      contractId: F20_CONTRACT_ID,
      featureId: F20_FEATURE_ID,
    },
    auditChecksum: pendingChecksum,
    degraded: false,
  });

  if (!updateResult.updated || !updateResult.record) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VERSION_CONFLICT",
          message:
            "Optimistic concurrency conflict: expectedVersion does not match current version.",
        },
        featureId: F20_FEATURE_ID,
        contractId: F20_CONTRACT_ID,
        expectedVersion,
        currentVersion: existing.version,
      },
      409
    );
  }

  const auditChecksum = await appendBillingAuditLedger(deps, principal, {
    action: "UPDATE_BILLING_ENTITLEMENT",
    costUnits: input.usageUnits,
    subjectId: targetId,
    payloadHash,
  });
  const signed = buildSignedWebhookEnvelope({
    principal,
    subject: targetId,
    data: {
      action: "UPDATE_BILLING_ENTITLEMENT",
      version: updateResult.record.version,
      status,
      entitlement,
      auditChecksum,
    },
    secret: deps.encryptionSecret,
  });
  const serverMs = measureServerMs(startMs);

  if (input.streamSse === true) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "billing.entitlement.updated",
        data: {
          record: updateResult.record,
          entitlement,
          auditChecksum,
          event: signed.event,
          stripeSignatureHeader: signed.stripeSignatureHeader,
          serverMs,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      featureId: F20_FEATURE_ID,
      contractId: F20_CONTRACT_ID,
      tenantId: principal.tenantId,
      record: updateResult.record,
      entitlement,
      auditChecksum,
      degraded: false,
      event: signed.event,
      stripeWebhookPayload: signed.stripeWebhookPayload,
      stripeSignatureHeader: signed.stripeSignatureHeader,
      serverMs,
    },
    200
  );
};

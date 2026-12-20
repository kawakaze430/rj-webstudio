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
import type { Batch6RuntimeDeps } from "./runtime-composition.server";

export const F26_FEATURE_ID = "R05-F26" as const;
export const F26_CONTRACT_ID = "contracts.download.rpc.v1" as const;
export const F26_MODEL_KEY = "r05CommsDeliveryLogF26" as const;
export const F26_EVENT_TYPE =
  "com.atelier.r05.r25_branded_email_edge_inbound_reply_pipe.v1" as const;
export const F26_ROUTE_SOURCE = "/api/v2/branded-email" as const;

export const f26BrandedEmailRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  fromDomain: z
    .string()
    .min(3)
    .max(120)
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i),
  recipientEmail: z.string().email().max(254),
  subject: z.string().min(1).max(200),
  bodyMarkdown: z.string().min(1).max(32_000),
  direction: z.enum(["outbound", "inbound-reply"]).default("outbound"),
  dkimSelector: z.string().min(1).max(64).default("atelier2026"),
  mtaStsPolicy: z.enum(["enforce", "testing"]).default("enforce"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F26BrandedEmailRequest = z.infer<
  typeof f26BrandedEmailRequestSchema
>;

export interface BrandedEmailDispatchPlan {
  readonly tenantId: string;
  readonly direction: "outbound" | "inbound-reply";
  readonly fromDomain: string;
  readonly recipientHash: string;
  readonly dkimSelector: string;
  readonly mtaStsPolicy: "enforce" | "testing";
  readonly bodySha256: string;
  readonly enqueueMs: number;
  readonly slaWithinBudget: boolean;
}

export const detectEmailHeaderInjection = (
  subject: string,
  fromDomain: string
): readonly string[] => {
  const issues: string[] = [];
  if (/[\r\n]/.test(subject)) {
    issues.push("CRLF_IN_SUBJECT");
  }
  if (/\b(?:bcc|cc|to|content-type):/i.test(subject)) {
    issues.push("HEADER_SPOOF_IN_SUBJECT");
  }
  if (/[\r\n\s]/.test(fromDomain)) {
    issues.push("INVALID_DOMAIN_CHARS");
  }
  return issues;
};

export const planBrandedEmailDispatch = (
  tenantId: string,
  input: F26BrandedEmailRequest
): BrandedEmailDispatchPlan => {
  const startMs = performance.now();
  const recipientHash = sha256Canonical({
    tenantId,
    recipient: input.recipientEmail.toLowerCase(),
  });
  const bodySha256 = sha256Canonical({
    subject: input.subject,
    bodyMarkdown: input.bodyMarkdown,
  });
  const enqueueMs = measureServerMs(startMs);
  return {
    tenantId,
    direction: input.direction,
    fromDomain: input.fromDomain.toLowerCase(),
    recipientHash,
    dkimSelector: input.dkimSelector,
    mtaStsPolicy: input.mtaStsPolicy,
    bodySha256,
    enqueueMs,
    slaWithinBudget: enqueueMs < 120,
  };
};

export const signDkimEnvelope = (
  plan: BrandedEmailDispatchPlan,
  secret: string
): string => hmacSha256Hex(canonicalJson(plan), secret);

export const verifyDkimEnvelope = (
  plan: BrandedEmailDispatchPlan,
  signatureHex: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(plan), signatureHex, secret);

const appendF26Audit = async (
  deps: Batch6RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F26_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F26_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F26_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF26Loader = async (
  request: Request,
  deps: Batch6RuntimeDeps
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
          message: "Rate limit exceeded for R05-F26.",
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
          F26_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F26_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Email delivery record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F26_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "email.snapshot",
        data: {
          featureId: F26_FEATURE_ID,
          contract: F26_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "email.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F26_FEATURE_ID,
      contract: F26_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF26Action = async (
  request: Request,
  deps: Batch6RuntimeDeps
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
          message: "Rate limit exceeded for R05-F26.",
        },
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F26_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF26Audit(
      deps,
      auth.principal,
      "DELETE_EMAIL_DELIVERY",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F26_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f26BrandedEmailRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid branded email payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const headerIssues = detectEmailHeaderInjection(
    payload.subject,
    payload.fromDomain
  );
  if (headerIssues.length > 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "EMAIL_HEADER_INJECTION",
          message: "Rejected unsafe email header characters.",
          violations: headerIssues,
        },
      },
      400
    );
  }

  const dispatchPlan = planBrandedEmailDispatch(
    auth.principal.tenantId,
    payload
  );
  const dkimSignature = signDkimEnvelope(dispatchPlan, deps.encryptionSecret);
  const payloadHash = sha256Canonical({
    fromDomain: payload.fromDomain,
    recipientHash: dispatchPlan.recipientHash,
    subject: payload.subject,
    bodySha256: dispatchPlan.bodySha256,
    direction: payload.direction,
    dkimSelector: payload.dkimSelector,
    mtaStsPolicy: payload.mtaStsPolicy,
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
    const auditChecksum = await appendF26Audit(
      deps,
      auth.principal,
      "UPDATE_EMAIL_DELIVERY",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F26_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_OUTBOX_QUEUED" : "ENQUEUED",
      payloadJson: {
        fromDomain: payload.fromDomain,
        direction: payload.direction,
        dkimSelector: payload.dkimSelector,
        mtaStsPolicy: payload.mtaStsPolicy,
        recipientHash: dispatchPlan.recipientHash,
      },
      extraMetaJson: { payloadHash, dispatchPlan, dkimSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F26 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F26_FEATURE_ID,
        contract: F26_CONTRACT_ID,
        record: updated.record,
        dispatchPlan,
        dkimSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F26_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F26_FEATURE_ID,
        contract: F26_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF26Audit(
    deps,
    auth.principal,
    "CREATE_EMAIL_DELIVERY",
    payloadHash
  );
  const created = await deps.repository.createRecord(F26_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_OUTBOX_QUEUED" : "ENQUEUED",
    payloadJson: {
      fromDomain: payload.fromDomain,
      direction: payload.direction,
      dkimSelector: payload.dkimSelector,
      mtaStsPolicy: payload.mtaStsPolicy,
      recipientHash: dispatchPlan.recipientHash,
    },
    extraMetaJson: { payloadHash, dispatchPlan, dkimSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F26_EVENT_TYPE,
    source: F26_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      direction: payload.direction,
      fromDomain: dispatchPlan.fromDomain,
      enqueueMs: dispatchPlan.enqueueMs,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "email.enqueued",
        data: {
          recordId: created.id,
          enqueueMs: dispatchPlan.enqueueMs,
          mtaStsPolicy: dispatchPlan.mtaStsPolicy,
        },
      },
      {
        id: randomUUID(),
        event: "email.completed",
        data: { eventId: event.id, dkimSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F26_FEATURE_ID,
      contract: F26_CONTRACT_ID,
      record: created,
      dispatchPlan,
      dkimSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

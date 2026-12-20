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
import {
  getBatch11RuntimeDeps,
  type Batch11RuntimeDeps,
} from "./runtime-composition.server";

export const F52_FEATURE_ID = "R05-F52" as const;
export const F52_CONTRACT_ID = "internal.core.v1" as const;
export const F52_MODEL_KEY = "r05RebacGovernanceF52" as const;
export const F52_EVENT_TYPE =
  "com.atelier.r05.r22_rebac_component_publish_governance.v1" as const;
export const F52_ROUTE_SOURCE = "/api/v2/rebac-governance" as const;

export const f52ApprovalRoleSchema = z.enum(["brand", "legal"]);
export const f52ActorRoleSchema = z.enum([
  "admin",
  "brand",
  "legal",
  "marketing",
]);

export const f52RebacGovernanceRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  resourceTuple: z.string().min(1).max(120),
  slotLocked: z.boolean().default(false),
  actorRole: f52ActorRoleSchema.default("marketing"),
  approvals: z.array(f52ApprovalRoleSchema).default([]),
  requireApprovals: z.array(f52ApprovalRoleSchema).default([]),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F52RebacGovernanceRequest = z.infer<
  typeof f52RebacGovernanceRequestSchema
>;

export type RebacGovernanceResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly resourceTuple: string;
      readonly actorRole: F52RebacGovernanceRequest["actorRole"];
      readonly enforcedServerSide: true;
      readonly approvalsVerified: readonly F52RebacGovernanceRequest["approvals"][number][];
      readonly evalMs: number;
      readonly decisionDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "SLOT_OR_TOKEN_LOCKED" | "MISSING_PUBLISH_APPROVALS";
      readonly missingApprovals: readonly string[];
    };

export const evaluateRebacGovernance = (
  tenantId: string,
  input: F52RebacGovernanceRequest
): RebacGovernanceResult => {
  const startMs = performance.now();
  if (
    input.slotLocked &&
    input.actorRole !== "admin" &&
    input.actorRole !== "brand"
  ) {
    return {
      ok: false,
      reason: "SLOT_OR_TOKEN_LOCKED",
      missingApprovals: [],
    };
  }

  const missingApprovals = input.requireApprovals.filter(
    (req) => !input.approvals.includes(req)
  );
  if (missingApprovals.length > 0) {
    return {
      ok: false,
      reason: "MISSING_PUBLISH_APPROVALS",
      missingApprovals,
    };
  }

  const evalMs = measureServerMs(startMs);
  const decisionDigest = sha256Canonical({
    tenantId,
    resourceTuple: input.resourceTuple,
    slotLocked: input.slotLocked,
    actorRole: input.actorRole,
    approvals: input.approvals,
    requireApprovals: input.requireApprovals,
    enforcedServerSide: true,
  });

  return {
    ok: true,
    tenantId,
    resourceTuple: input.resourceTuple,
    actorRole: input.actorRole,
    enforcedServerSide: true,
    approvalsVerified: input.approvals,
    evalMs,
    decisionDigest,
  };
};

export const signRebacDecision = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyRebacDecision = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF52Audit = async (
  deps: Batch11RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F52_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF52Loader = async (
  request: Request,
  deps: Batch11RuntimeDeps = getBatch11RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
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
          message: "Rate limit exceeded for R05-F52.",
        },
        remaining: rate.remaining,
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
          F52_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F52_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "ReBAC governance decision not found for tenant.",
        },
        remaining: rate.remaining,
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F52_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "rebac_governance.snapshot",
        data: {
          featureId: F52_FEATURE_ID,
          contract: F52_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "rebac_governance.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F52_FEATURE_ID,
      contract: F52_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      remaining: rate.remaining,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF52Action = async (
  request: Request,
  deps: Batch11RuntimeDeps = getBatch11RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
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
          message: "Rate limit exceeded for R05-F52.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const streamQuery =
    url.searchParams.get("stream") === "sse" ||
    url.searchParams.get("stream") === "1";

  if (method === "DELETE") {
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Query param 'id' required.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F52_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "ReBAC governance decision not found.",
          },
          remaining: rate.remaining,
        },
        404
      );
    }
    const auditChecksum = await appendF52Audit(
      deps,
      auth.principal,
      "DELETE_REBAC_GOVERNANCE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F52_FEATURE_ID,
        contract: F52_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        remaining: rate.remaining,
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
        remaining: rate.remaining,
      },
      400
    );
  }

  const parsed = f52RebacGovernanceRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid ReBAC governance request payload.",
          issues: parsed.error.issues,
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payload = parsed.data;
  const decision = evaluateRebacGovernance(auth.principal.tenantId, payload);
  if (!decision.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: decision.reason,
          message:
            decision.reason === "SLOT_OR_TOKEN_LOCKED"
              ? "Locked slot or token requires admin or brand role."
              : "Missing required publish approvals.",
          missingApprovals: decision.missingApprovals,
        },
        remaining: rate.remaining,
      },
      403
    );
  }

  const payloadHash = sha256Canonical({
    resourceTuple: payload.resourceTuple,
    slotLocked: payload.slotLocked,
    actorRole: payload.actorRole,
    approvals: payload.approvals,
    requireApprovals: payload.requireApprovals,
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

  const shouldStreamSse = Boolean(payload.streamSse || streamQuery);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }

    const auditChecksum = await appendF52Audit(
      deps,
      auth.principal,
      "UPDATE_REBAC_GOVERNANCE",
      payloadHash
    );
    const decisionSignature = signRebacDecision(
      {
        tenantId: auth.principal.tenantId,
        resourceTuple: decision.resourceTuple,
        actorRole: decision.actorRole,
        enforcedServerSide: decision.enforcedServerSide,
        approvalsVerified: decision.approvalsVerified,
        decisionDigest: decision.decisionDigest,
        auditChecksum,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F52_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_GOVERNANCE" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        decision,
        decisionSignature,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      if (updated.reason === "NOT_FOUND") {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "ReBAC governance decision not found.",
            },
            remaining: rate.remaining,
          },
          404
        );
      }
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F52 record.",
          },
          remaining: rate.remaining,
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F52_EVENT_TYPE,
      source: F52_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        resourceTuple: decision.resourceTuple,
        actorRole: decision.actorRole,
        enforcedServerSide: decision.enforcedServerSide,
        approvalsVerified: decision.approvalsVerified,
        evalMs: decision.evalMs,
        decisionDigest: decision.decisionDigest,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "rebac_governance.updated",
          data: {
            recordId: updated.record.id,
            decisionDigest: decision.decisionDigest,
            evalMs: decision.evalMs,
            actorRole: decision.actorRole,
            remaining: rate.remaining,
          },
        },
        {
          id: randomUUID(),
          event: "rebac_governance.completed",
          data: { eventId: event.id, decisionSignature, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F52_FEATURE_ID,
        contract: F52_CONTRACT_ID,
        record: updated.record,
        decision,
        decisionSignature,
        event,
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F52_MODEL_KEY,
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
          remaining: rate.remaining,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F52_FEATURE_ID,
        contract: F52_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF52Audit(
    deps,
    auth.principal,
    "CREATE_REBAC_GOVERNANCE",
    payloadHash
  );
  const decisionSignature = signRebacDecision(
    {
      tenantId: auth.principal.tenantId,
      resourceTuple: decision.resourceTuple,
      actorRole: decision.actorRole,
      enforcedServerSide: decision.enforcedServerSide,
      approvalsVerified: decision.approvalsVerified,
      decisionDigest: decision.decisionDigest,
      auditChecksum,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F52_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_GOVERNANCE" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      decision,
      decisionSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F52_EVENT_TYPE,
    source: F52_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      resourceTuple: decision.resourceTuple,
      actorRole: decision.actorRole,
      enforcedServerSide: decision.enforcedServerSide,
      approvalsVerified: decision.approvalsVerified,
      evalMs: decision.evalMs,
      decisionDigest: decision.decisionDigest,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "rebac_governance.evaluated",
        data: {
          recordId: created.id,
          decisionDigest: decision.decisionDigest,
          evalMs: decision.evalMs,
          actorRole: decision.actorRole,
          remaining: rate.remaining,
        },
      },
      {
        id: randomUUID(),
        event: "rebac_governance.completed",
        data: { eventId: event.id, decisionSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F52_FEATURE_ID,
      contract: F52_CONTRACT_ID,
      record: created,
      decision,
      decisionSignature,
      event,
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

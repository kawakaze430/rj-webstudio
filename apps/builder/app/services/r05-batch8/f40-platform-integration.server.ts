import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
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
import type { Batch8RuntimeDeps } from "./runtime-composition.server";

export const F40_FEATURE_ID = "R05-F40" as const;
export const F40_CONTRACT_ID = "contracts.platform.sdk.p1_p8.v1" as const;
export const F40_MODEL_KEY = "r05PlatformIntegrationBindingsF40" as const;
export const F40_EVENT_TYPE =
  "com.atelier.r05.final_platform_integration_p5_atelier_creative_s.v1" as const;
export const F40_ROUTE_SOURCE = "/api/v2/platform-integration" as const;
export const F40_PARTICIPATING_REPOS = [
  "R05",
  "R09",
  "R17",
  "R23",
  "R30",
  "R36",
] as const;
export const F40_WORKFLOW_CHAIN = [
  "R17",
  "R31",
  "R23",
  "R02",
  "R09",
  "R30",
  "R05",
  "R36",
  "R12",
] as const;
export const F40_HOP_SLA_MS = 25;

const WORKFLOW_CHAIN_SET: ReadonlySet<string> = new Set(F40_WORKFLOW_CHAIN);

export const f40PlatformRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  platformId: z.enum(["P5"]).default("P5"),
  targetRepos: z.array(z.string().min(1).max(32)).min(1).max(12),
  zedToken: z.string().min(1).max(128),
  traceparent: z.string().min(1).max(128).optional(),
  standaloneFallback: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F40PlatformRequest = z.infer<typeof f40PlatformRequestSchema>;

export type F40WorkflowBindingResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly platformId: "P5";
      readonly participatingRepos: typeof F40_PARTICIPATING_REPOS;
      readonly workflowChain: typeof F40_WORKFLOW_CHAIN;
      readonly boundRepos: readonly string[];
      readonly zedTokenDigest: string;
      readonly standaloneGuaranteed: true;
      readonly hopOverheadMs: number;
      readonly slaWithinBudget: boolean;
    }
  | {
      readonly ok: false;
      readonly unknownRepos: readonly string[];
    };

export const evaluateP5WorkflowBinding = (
  tenantId: string,
  input: F40PlatformRequest
): F40WorkflowBindingResult => {
  const startMs = performance.now();
  const unknownRepos = input.targetRepos.filter(
    (repo) => !WORKFLOW_CHAIN_SET.has(repo)
  );
  if (unknownRepos.length > 0) {
    return {
      ok: false,
      unknownRepos,
    };
  }

  const hopOverheadMs = measureServerMs(startMs);
  return {
    ok: true,
    tenantId,
    platformId: input.platformId,
    participatingRepos: F40_PARTICIPATING_REPOS,
    workflowChain: F40_WORKFLOW_CHAIN,
    boundRepos: input.targetRepos,
    zedTokenDigest: sha256Canonical({ zedToken: input.zedToken }),
    standaloneGuaranteed: true,
    hopOverheadMs,
    slaWithinBudget: hopOverheadMs < F40_HOP_SLA_MS,
  };
};

export const signPlatformBinding = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyPlatformBinding = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF40Loader = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F40.",
          remaining: rate.remaining,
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
          F40_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F40_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Platform integration binding not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F40_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "platform_integration.snapshot",
        data: {
          featureId: F40_FEATURE_ID,
          contract: F40_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "platform_integration.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F40_FEATURE_ID,
      contract: F40_CONTRACT_ID,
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

export const handleF40Action = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F40.",
          remaining: rate.remaining,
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
      F40_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F40_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_PLATFORM_INTEGRATION_BINDING",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id: idParam }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F40_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum: auditEntry.auditChecksum,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f40PlatformRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid platform integration request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    platformId: payload.platformId,
    targetRepos: payload.targetRepos,
    zedToken: payload.zedToken,
    traceparent: payload.traceparent ?? null,
    standaloneFallback: payload.standaloneFallback,
  });

  const binding = evaluateP5WorkflowBinding(auth.principal.tenantId, payload);
  if (!binding.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "UNKNOWN_PLATFORM_REPO",
          message:
            "One or more targetRepos are not part of the P5 workflow chain.",
          unknownRepos: binding.unknownRepos,
        },
      },
      400
    );
  }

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
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F40_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_PLATFORM_INTEGRATION_BINDING",
      costUnits: 1,
      payloadDigest: payloadHash,
    });
    const bindingSignature = signPlatformBinding(
      {
        tenantId: auth.principal.tenantId,
        platformId: binding.platformId,
        boundRepos: binding.boundRepos,
        zedTokenDigest: binding.zedTokenDigest,
        standaloneGuaranteed: binding.standaloneGuaranteed,
        auditChecksum: auditEntry.auditChecksum,
      },
      deps.signingSecret
    );
    const updated = await deps.repository.updateOptimistic(F40_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        binding,
        bindingSignature,
      },
      auditChecksum: auditEntry.auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message:
              updated.reason === "NOT_FOUND"
                ? "R05-F40 record not found."
                : "Optimistic lock conflict on R05-F40 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F40_FEATURE_ID,
        contract: F40_CONTRACT_ID,
        record: updated.record,
        binding,
        bindingSignature,
        degraded,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F40_MODEL_KEY,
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
        featureId: F40_FEATURE_ID,
        contract: F40_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditEntry = await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F40_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_PLATFORM_INTEGRATION_BINDING",
    costUnits: 1,
    payloadDigest: payloadHash,
  });
  const bindingSignature = signPlatformBinding(
    {
      tenantId: auth.principal.tenantId,
      platformId: binding.platformId,
      boundRepos: binding.boundRepos,
      zedTokenDigest: binding.zedTokenDigest,
      standaloneGuaranteed: binding.standaloneGuaranteed,
      auditChecksum: auditEntry.auditChecksum,
    },
    deps.signingSecret
  );
  const created = await deps.repository.createRecord(F40_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      binding,
      bindingSignature,
    },
    auditChecksum: auditEntry.auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F40_EVENT_TYPE,
    source: F40_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      platformId: binding.platformId,
      participatingRepos: binding.participatingRepos,
      workflowChain: binding.workflowChain,
      boundRepos: binding.boundRepos,
      zedTokenDigest: binding.zedTokenDigest,
      standaloneGuaranteed: binding.standaloneGuaranteed,
      hopOverheadMs: binding.hopOverheadMs,
      slaWithinBudget: binding.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "platform_integration.bound",
        data: {
          recordId: created.id,
          platformId: binding.platformId,
          boundRepos: binding.boundRepos,
          hopOverheadMs: binding.hopOverheadMs,
          slaWithinBudget: binding.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "platform_integration.completed",
        data: {
          eventId: event.id,
          zedTokenDigest: binding.zedTokenDigest,
          bindingSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F40_FEATURE_ID,
      contract: F40_CONTRACT_ID,
      record: created,
      binding,
      bindingSignature,
      degraded,
      circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
        ? "OPEN"
        : "CLOSED",
      remaining: rate.remaining,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

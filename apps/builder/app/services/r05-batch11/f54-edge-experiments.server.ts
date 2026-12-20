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
import type { Batch11RuntimeDeps } from "./runtime-composition.server";

export const F54_FEATURE_ID = "R05-F54" as const;
export const F54_CONTRACT_ID = "internal.core.v1" as const;
export const F54_MODEL_KEY = "r05EdgeExperimentsF54" as const;
export const F54_EVENT_TYPE =
  "com.atelier.r05.zero_flicker_r16_edge_experiment_bandit_slots.v1" as const;
export const F54_ROUTE_SOURCE = "/api/v2/edge-experiments" as const;
export const F54_EDGE_BUCKET_SLA_MS = 4;

export const f54VariantSchema = z.object({
  key: z.string().min(1).max(40),
  weight: z.number().int().min(1).max(100),
});

export type F54Variant = z.infer<typeof f54VariantSchema>;

export const f54EdgeExperimentRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  experimentKey: z.string().min(1).max(80),
  visitorKey: z.string().min(1).max(120),
  variants: z.array(f54VariantSchema).min(2).max(10),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F54EdgeExperimentRequest = z.infer<
  typeof f54EdgeExperimentRequestSchema
>;

export interface F54AssignmentSuccess {
  readonly ok: true;
  readonly tenantId: string;
  readonly experimentKey: string;
  readonly assignedVariant: string;
  readonly bucket: number;
  readonly clientFlickerMs: 0;
  readonly bucketMs: number;
  readonly slaWithinBudget: boolean;
  readonly assignmentDigest: string;
}

export interface F54AssignmentFailure {
  readonly ok: false;
  readonly reason: "INVALID_TRAFFIC_SPLIT";
  readonly totalWeight: number;
}

export type F54AssignmentResult = F54AssignmentSuccess | F54AssignmentFailure;

export const assignEdgeExperimentVariant = (
  tenantId: string,
  input: F54EdgeExperimentRequest
): F54AssignmentResult => {
  const startMs = performance.now();
  const totalWeight = input.variants.reduce((acc, v) => acc + v.weight, 0);
  if (totalWeight !== 100) {
    return {
      ok: false,
      reason: "INVALID_TRAFFIC_SPLIT",
      totalWeight,
    };
  }

  const bucketHex = sha256Canonical({
    tenantId,
    experimentKey: input.experimentKey,
    visitorKey: input.visitorKey,
  }).slice(0, 8);
  const bucket = Number.parseInt(bucketHex, 16) % 100;

  let cumulative = 0;
  let assignedVariant = "";
  for (const variant of input.variants) {
    cumulative += variant.weight;
    if (bucket < cumulative) {
      assignedVariant = variant.key;
      break;
    }
  }

  const bucketMs = measureServerMs(startMs);
  const slaWithinBudget = bucketMs < F54_EDGE_BUCKET_SLA_MS;
  const assignmentDigest = sha256Canonical({
    tenantId,
    experimentKey: input.experimentKey,
    visitorKey: input.visitorKey,
    assignedVariant,
    bucket,
  });

  return {
    ok: true,
    tenantId,
    experimentKey: input.experimentKey,
    assignedVariant,
    bucket,
    clientFlickerMs: 0,
    bucketMs,
    slaWithinBudget,
    assignmentDigest,
  };
};

export const signExperimentAssignment = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyExperimentAssignment = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF54Audit = async (
  deps: Batch11RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F54_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

const sanitizePayloadForStorage = (
  payload: F54EdgeExperimentRequest
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  experimentKey: payload.experimentKey,
  visitorKey: payload.visitorKey,
  variants: payload.variants,
});

export const handleF54Loader = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F54.",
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
          F54_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F54_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Edge experiment record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F54_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_experiment.snapshot",
        data: {
          featureId: F54_FEATURE_ID,
          contract: F54_CONTRACT_ID,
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
        event: "edge_experiment.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F54_FEATURE_ID,
      contract: F54_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF54Action = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F54.",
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
      F54_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF54Audit(
      deps,
      auth.principal,
      "DELETE_EDGE_EXPERIMENT",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F54_FEATURE_ID,
        contract: F54_CONTRACT_ID,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f54EdgeExperimentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid edge experiment payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const result = assignEdgeExperimentVariant(auth.principal.tenantId, payload);
  if (!result.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: result.reason,
          message: "Variant traffic split weights must sum to 100.",
          totalWeight: result.totalWeight,
        },
      },
      400
    );
  }

  const signature = signExperimentAssignment(result, deps.signingSecret);
  const storedPayload = sanitizePayloadForStorage(payload);
  const payloadHash = sha256Canonical(storedPayload);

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

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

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
    const auditChecksum = await appendF54Audit(
      deps,
      auth.principal,
      "UPDATE_EDGE_EXPERIMENT",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F54_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: storedPayload,
      extraMetaJson: { payloadHash, result, signature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F54 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F54_FEATURE_ID,
        contract: F54_CONTRACT_ID,
        record: updated.record,
        result,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F54_MODEL_KEY,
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
        featureId: F54_FEATURE_ID,
        contract: F54_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF54Audit(
    deps,
    auth.principal,
    "CREATE_EDGE_EXPERIMENT",
    payloadHash
  );
  const created = await deps.repository.createRecord(F54_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: storedPayload,
    extraMetaJson: { payloadHash, result, signature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F54_EVENT_TYPE,
    source: F54_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      experimentKey: result.experimentKey,
      assignedVariant: result.assignedVariant,
      bucket: result.bucket,
      clientFlickerMs: result.clientFlickerMs,
      bucketMs: result.bucketMs,
      slaWithinBudget: result.slaWithinBudget,
      assignmentDigest: result.assignmentDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_experiment.assigned",
        data: {
          recordId: created.id,
          experimentKey: result.experimentKey,
          assignedVariant: result.assignedVariant,
          bucket: result.bucket,
          clientFlickerMs: result.clientFlickerMs,
          bucketMs: result.bucketMs,
          slaWithinBudget: result.slaWithinBudget,
          assignmentDigest: result.assignmentDigest,
        },
      },
      {
        id: randomUUID(),
        event: "edge_experiment.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
          remaining: rate.remaining,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F54_FEATURE_ID,
      contract: F54_CONTRACT_ID,
      record: created,
      result,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

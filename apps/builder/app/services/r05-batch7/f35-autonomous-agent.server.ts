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
  validateDagKahn,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch7RuntimeDeps } from "./runtime-composition.server";

export const F35_FEATURE_ID = "R05-F35" as const;
export const F35_CONTRACT_ID = "internal.core.v1" as const;
export const F35_MODEL_KEY = "r05AutonomousAgentRunsF35" as const;
export const F35_EVENT_TYPE =
  "com.atelier.r05.self_optimizing_autonomous_domain_agent_v2.v1" as const;
export const F35_ROUTE_SOURCE = "/api/v2/autonomous-agent" as const;
export const F35_SANDBOX_SLA_MS = 1_500;

export const f35PlanStepSchema = z.object({
  id: z.string().min(1).max(120),
  phase: z.enum(["plan", "act", "observe", "reflect"]),
  estimatedTokens: z.number().int().min(1).max(32_000),
});

export const f35PlanEdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
});

export const f35AgentRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  goal: z.string().min(1).max(500),
  maxSteps: z.number().int().min(1).max(12).default(6),
  tokenBudget: z.number().int().min(100).max(32_000).default(8_000),
  steps: z.array(f35PlanStepSchema).min(1).max(12),
  edges: z.array(f35PlanEdgeSchema).default([]),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F35PlanStep = z.infer<typeof f35PlanStepSchema>;
export type F35PlanEdge = z.infer<typeof f35PlanEdgeSchema>;
export type F35AgentRequest = z.infer<typeof f35AgentRequestSchema>;

export type F35AgentExecutionResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly orderedStepIds: readonly string[];
      readonly totalEstimatedTokens: number;
      readonly sandboxSpinUpMs: number;
      readonly slaWithinBudget: boolean;
      readonly traceDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "AGENT_PLAN_CYCLE";
      readonly cycleNodes: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: "BUDGET_EXCEEDED";
      readonly totalEstimatedTokens: number;
    };

export const executeBoundedAgentPlan = (
  tenantId: string,
  input: F35AgentRequest
): F35AgentExecutionResult => {
  const startMs = performance.now();
  const nodeIds = input.steps.map((step) => step.id);
  const dag = validateDagKahn(nodeIds, input.edges);
  if (!dag.acyclic) {
    return {
      ok: false,
      reason: "AGENT_PLAN_CYCLE",
      cycleNodes: dag.cycleNodes,
    };
  }

  const totalEstimatedTokens = input.steps.reduce(
    (sum, step) => sum + step.estimatedTokens,
    0
  );
  if (
    input.steps.length > input.maxSteps ||
    totalEstimatedTokens > input.tokenBudget
  ) {
    return {
      ok: false,
      reason: "BUDGET_EXCEEDED",
      totalEstimatedTokens,
    };
  }

  const sandboxSpinUpMs = measureServerMs(startMs);
  const traceDigest = sha256Canonical({
    tenantId,
    goal: input.goal,
    orderedStepIds: dag.order,
    totalEstimatedTokens,
  });

  return {
    ok: true,
    tenantId,
    orderedStepIds: dag.order,
    totalEstimatedTokens,
    sandboxSpinUpMs,
    slaWithinBudget: sandboxSpinUpMs < F35_SANDBOX_SLA_MS,
    traceDigest,
  };
};

export const signAgentRunTrace = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyAgentRunTrace = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF35Loader = async (
  request: Request,
  deps: Batch7RuntimeDeps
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
          message: "Rate limit exceeded for R05-F35.",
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
          F35_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F35_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Autonomous agent run not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F35_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "autonomous_agent.snapshot",
        data: {
          featureId: F35_FEATURE_ID,
          contract: F35_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "autonomous_agent.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F35_FEATURE_ID,
      contract: F35_CONTRACT_ID,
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

export const handleF35Action = async (
  request: Request,
  deps: Batch7RuntimeDeps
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
          message: "Rate limit exceeded for R05-F35.",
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
      F35_MODEL_KEY,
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
      featureId: F35_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_AUTONOMOUS_AGENT_RUN",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id: idParam }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F35_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum: auditEntry.auditChecksum,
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

  const parsed = f35AgentRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid autonomous agent request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    goal: payload.goal,
    maxSteps: payload.maxSteps,
    tokenBudget: payload.tokenBudget,
    steps: payload.steps,
    edges: payload.edges,
  });

  const execution = executeBoundedAgentPlan(auth.principal.tenantId, payload);
  if (!execution.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: execution.reason,
          message:
            execution.reason === "AGENT_PLAN_CYCLE"
              ? "Agent execution plan contains a dependency cycle."
              : "Agent execution plan exceeds maxSteps or tokenBudget.",
          ...(execution.reason === "AGENT_PLAN_CYCLE"
            ? { cycleNodes: execution.cycleNodes }
            : { totalEstimatedTokens: execution.totalEstimatedTokens }),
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
      featureId: F35_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_AUTONOMOUS_AGENT_RUN",
      costUnits: 1,
      payloadDigest: payloadHash,
    });
    const traceSignature = signAgentRunTrace(
      {
        tenantId: auth.principal.tenantId,
        goal: payload.goal,
        orderedStepIds: execution.orderedStepIds,
        totalEstimatedTokens: execution.totalEstimatedTokens,
        traceDigest: execution.traceDigest,
        auditChecksum: auditEntry.auditChecksum,
      },
      deps.signingSecret
    );
    const updated = await deps.repository.updateOptimistic(F35_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        execution,
        traceSignature,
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
                ? "R05-F35 record not found."
                : "Optimistic lock conflict on R05-F35 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F35_FEATURE_ID,
        contract: F35_CONTRACT_ID,
        record: updated.record,
        execution,
        traceSignature,
        degraded,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F35_MODEL_KEY,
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
        featureId: F35_FEATURE_ID,
        contract: F35_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditEntry = await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F35_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_AUTONOMOUS_AGENT_RUN",
    costUnits: 1,
    payloadDigest: payloadHash,
  });
  const traceSignature = signAgentRunTrace(
    {
      tenantId: auth.principal.tenantId,
      goal: payload.goal,
      orderedStepIds: execution.orderedStepIds,
      totalEstimatedTokens: execution.totalEstimatedTokens,
      traceDigest: execution.traceDigest,
      auditChecksum: auditEntry.auditChecksum,
    },
    deps.signingSecret
  );
  const created = await deps.repository.createRecord(F35_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      execution,
      traceSignature,
    },
    auditChecksum: auditEntry.auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F35_EVENT_TYPE,
    source: F35_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      goal: payload.goal,
      orderedStepCount: execution.orderedStepIds.length,
      totalEstimatedTokens: execution.totalEstimatedTokens,
      sandboxSpinUpMs: execution.sandboxSpinUpMs,
      slaWithinBudget: execution.slaWithinBudget,
      traceDigest: execution.traceDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "autonomous_agent.planned",
        data: {
          recordId: created.id,
          orderedStepIds: execution.orderedStepIds,
          totalEstimatedTokens: execution.totalEstimatedTokens,
          sandboxSpinUpMs: execution.sandboxSpinUpMs,
          slaWithinBudget: execution.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "autonomous_agent.completed",
        data: {
          eventId: event.id,
          traceDigest: execution.traceDigest,
          traceSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F35_FEATURE_ID,
      contract: F35_CONTRACT_ID,
      record: created,
      execution,
      traceSignature,
      degraded,
      circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
        ? "OPEN"
        : "CLOSED",
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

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
import {
  getBatch11RuntimeDeps,
  type Batch11RuntimeDeps,
} from "./runtime-composition.server";

export const F51_FEATURE_ID = "R05-F51" as const;
export const F51_CONTRACT_ID = "internal.core.v1" as const;
export const F51_MODEL_KEY = "r05CrdtBranchesF51" as const;
export const F51_EVENT_TYPE =
  "com.atelier.r05.r11_multiplayer_crdt_canvas_branching.v1" as const;
export const F51_ROUTE_SOURCE = "/api/v2/crdt-branches" as const;
export const F51_SYNC_SLA_MS = 40;

export const f51CrdtOpSchema = z.object({
  componentId: z.string().min(1).max(80),
  prop: z.string().min(1).max(80),
  value: z.string().max(400),
  lamportTs: z.number().int().nonnegative(),
  clientId: z.string().min(1).max(64),
});

export type F51CrdtOp = z.infer<typeof f51CrdtOpSchema>;

export const f51CrdtBranchRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  branchName: z.string().min(1).max(80),
  baseVector: z.record(z.string(), z.number().int().nonnegative()).default({}),
  incomingOps: z.array(f51CrdtOpSchema).min(1).max(100),
  lockedComponentIds: z.array(z.string().min(1).max(80)).default([]),
  editorCount: z.number().int().min(1).max(200).default(1),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F51CrdtBranchRequest = z.infer<typeof f51CrdtBranchRequestSchema>;

export type CrdtBranchMergeResult =
  | {
      readonly ok: false;
      readonly reason: "COMPONENT_LOCKED";
      readonly lockedConflicts: readonly string[];
    }
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly branchName: string;
      readonly mergedVector: Readonly<Record<string, number>>;
      readonly appliedOpsCount: number;
      readonly conflictFree: true;
      readonly syncMs: number;
      readonly syncWithinSla: boolean;
      readonly mergeDigest: string;
    };

export const mergeCrdtCanvasBranch = (
  tenantId: string,
  input: F51CrdtBranchRequest
): CrdtBranchMergeResult => {
  const startMs = performance.now();
  const lockSet = new Set(input.lockedComponentIds);
  const lockedConflicts = input.incomingOps
    .map((op) => op.componentId)
    .filter((componentId) => lockSet.has(componentId));

  if (lockedConflicts.length > 0) {
    return {
      ok: false,
      reason: "COMPONENT_LOCKED",
      lockedConflicts: [...new Set(lockedConflicts)],
    };
  }

  const mergedVector: Record<string, number> = { ...input.baseVector };
  for (const op of input.incomingOps) {
    const prev = mergedVector[op.clientId] ?? 0;
    if (op.lamportTs > prev) {
      mergedVector[op.clientId] = op.lamportTs;
    }
  }

  const syncMs = measureServerMs(startMs);
  const mergeDigest = sha256Canonical({
    tenantId,
    branchName: input.branchName,
    mergedVector,
    incomingOps: input.incomingOps,
  });

  return {
    ok: true,
    tenantId,
    branchName: input.branchName,
    mergedVector,
    appliedOpsCount: input.incomingOps.length,
    conflictFree: true,
    syncMs,
    syncWithinSla: syncMs < F51_SYNC_SLA_MS,
    mergeDigest,
  };
};

export const signCrdtBranchSnapshot = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyCrdtBranchSnapshot = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        { error: "INVALID_JSON", message: "Request body must be valid JSON." },
        400
      ),
    };
  }
};

export const handleF51Loader = async (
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

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      { error: "RATE_LIMIT_EXCEEDED", remaining: rate.remaining },
      429
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const streamSse = url.searchParams.get("stream") === "sse";

  if (id) {
    const record = await deps.repository.findById(
      F51_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "CRDT branch record not found." },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F51_FEATURE_ID,
        contract: F51_CONTRACT_ID,
        record,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const records = await deps.repository.listActive(
    F51_MODEL_KEY,
    auth.principal.tenantId,
    50
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F51_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "crdt_branch.snapshot",
        data: {
          featureId: F51_FEATURE_ID,
          contract: F51_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "crdt_branch.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F51_FEATURE_ID,
      contract: F51_CONTRACT_ID,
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

export const handleF51Action = async (
  request: Request,
  deps: Batch11RuntimeDeps = getBatch11RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      { error: "RATE_LIMIT_EXCEEDED", remaining: rate.remaining },
      429
    );
  }

  const method = request.method.toUpperCase();
  if (method === "DELETE") {
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (!id) {
      return buildNoStoreJsonResponse(
        { error: "MISSING_ID", message: "Query parameter id is required." },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F51_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Record not found for deletion." },
        404
      );
    }
    await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F51_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id, deleted: true }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F51_FEATURE_ID,
        deleted: true,
        id,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  if (method !== "POST" && method !== "PUT") {
    return buildNoStoreJsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405);
  }

  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const validation = f51CrdtBranchRequestSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return buildNoStoreJsonResponse(
      {
        error: "VALIDATION_ERROR",
        issues: validation.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400
    );
  }

  const payload = validation.data;
  const merged = mergeCrdtCanvasBranch(auth.principal.tenantId, payload);
  if (!merged.ok) {
    return buildNoStoreJsonResponse(
      {
        error: merged.reason,
        lockedConflicts: merged.lockedConflicts,
      },
      409
    );
  }

  const snapshotSignature = signCrdtBranchSnapshot(merged, deps.signingSecret);
  const auditChecksum = sha256Canonical({
    tenantId: auth.principal.tenantId,
    branchName: payload.branchName,
    mergeDigest: merged.mergeDigest,
  });

  let degraded = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  if (payload.simulateUpstreamFailure) {
    deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    degraded = true;
  } else if (!degraded) {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  if (method === "PUT") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: "MISSING_VERSION_OR_ID",
          message: "PUT requires id and expectedVersion for optimistic lock.",
        },
        400
      );
    }
    const updateRes = await deps.repository.updateOptimistic(F51_MODEL_KEY, {
      tenantId: auth.principal.tenantId,
      id: payload.id,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_LOCAL_CRDT" : "MERGED",
      payloadJson: payload,
      extraMetaJson: { merged, snapshotSignature },
      auditChecksum,
      degraded,
    });
    if (!updateRes.updated) {
      return buildNoStoreJsonResponse(
        {
          error:
            updateRes.reason === "CONFLICT"
              ? "OPTIMISTIC_LOCK_CONFLICT"
              : "NOT_FOUND",
        },
        updateRes.reason === "CONFLICT" ? 409 : 404
      );
    }
    await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F51_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      costUnits: 1,
      payloadDigest: auditChecksum,
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F51_FEATURE_ID,
        contract: F51_CONTRACT_ID,
        record: updateRes.record,
        merged,
        snapshotSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F51_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    if (existing.auditChecksum !== auditChecksum) {
      return buildNoStoreJsonResponse(
        {
          error: "IDEMPOTENCY_CONFLICT",
          message: "Idempotency-Key reused with different payload.",
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F51_FEATURE_ID,
        contract: F51_CONTRACT_ID,
        replayed: true,
        record: existing,
        merged,
        snapshotSignature,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const created = await deps.repository.createRecord(F51_MODEL_KEY, {
    id: payload.id,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_LOCAL_CRDT" : "MERGED",
    payloadJson: payload,
    extraMetaJson: { merged, snapshotSignature },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F51_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    costUnits: 1,
    payloadDigest: auditChecksum,
  });

  const event = buildCloudEvent({
    type: F51_EVENT_TYPE,
    source: F51_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      branchName: merged.branchName,
      appliedOpsCount: merged.appliedOpsCount,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "crdt_branch.merged",
        data: {
          recordId: created.id,
          branchName: merged.branchName,
          mergeDigest: merged.mergeDigest,
        },
      },
      {
        id: randomUUID(),
        event: "crdt_branch.completed",
        data: { eventId: event.id, snapshotSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F51_FEATURE_ID,
      contract: F51_CONTRACT_ID,
      record: created,
      merged,
      snapshotSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

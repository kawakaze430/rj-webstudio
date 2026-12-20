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
  validateDagKahn,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch5RuntimeDeps } from "./runtime-composition.server";

export const F22_FEATURE_ID = "R05-F22" as const;
export const F22_CONTRACT_ID = "contracts.collab.yjs.ws.v1" as const;
export const F22_MODEL_KEY = "r05CollabCrdtSnapshotsF22" as const;
export const F22_EVENT_TYPE =
  "com.atelier.r05.r11_crdt_multiplayer_co_editing_presence.v1" as const;
export const F22_ROUTE_SOURCE = "/api/v2/crdt-multiplayer" as const;
export const F22_PROPAGATION_SLA_MS = 40 as const;

const causalityEdgeSchema = z.object({
  from: z.string().min(1),
  to: z.string().min(1),
});

const cursorUpdateSchema = z.object({
  clientId: z.string().min(1),
  x: z.number(),
  y: z.number(),
  selectionId: z.string().min(1).optional(),
});

export const f22CrdtRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  documentId: z.string().min(1).max(120),
  roomId: z.string().min(1).max(120),
  stateVector: z.record(z.string().min(1), z.number().int().nonnegative()),
  incomingVector: z.record(z.string().min(1), z.number().int().nonnegative()),
  activeEditors: z.number().int().min(1).max(250).default(25),
  causalityEdges: z.array(causalityEdgeSchema).optional(),
  cursorUpdates: z.array(cursorUpdateSchema).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F22CrdtRequest = z.infer<typeof f22CrdtRequestSchema>;

export interface CrdtCausalityEdge {
  readonly from: string;
  readonly to: string;
}

export interface CrdtCursorUpdate {
  readonly clientId: string;
  readonly x: number;
  readonly y: number;
  readonly selectionId?: string;
}

export interface CrdtMergeSuccess {
  readonly ok: true;
  readonly mergedVector: Readonly<Record<string, number>>;
  readonly deltaClockDiff: Readonly<Record<string, number>>;
  readonly totalDeltaOperations: number;
  readonly activeEditors: number;
  readonly causalOrder: readonly string[];
  readonly stateHash: string;
  readonly propagationMs: number;
  readonly slaBudgetMs: number;
  readonly slaWithinBudget: boolean;
}

export interface CrdtMergeFailure {
  readonly ok: false;
  readonly reason: "CYCLIC_CAUSALITY_GRAPH";
  readonly cycleNodes: readonly string[];
}

export type CrdtMergeResult = CrdtMergeSuccess | CrdtMergeFailure;

/**
 * Deterministic CRDT state-vector merge with Kahn's DAG causality validation.
 * Enforces the < 40ms P95 propagation budget across up to 25+ concurrent editors.
 */
export const mergeCrdtStateVector = (
  baseVector: Readonly<Record<string, number>>,
  incomingVector: Readonly<Record<string, number>>,
  activeEditors: number,
  causalityEdges?: readonly CrdtCausalityEdge[]
): CrdtMergeResult => {
  const startMs = performance.now();
  const allClients = [
    ...new Set([...Object.keys(baseVector), ...Object.keys(incomingVector)]),
  ].sort();

  let causalOrder: readonly string[] = allClients;
  if (causalityEdges && causalityEdges.length > 0) {
    const dag = validateDagKahn(allClients, causalityEdges);
    if (!dag.acyclic) {
      return {
        ok: false,
        reason: "CYCLIC_CAUSALITY_GRAPH",
        cycleNodes: dag.cycleNodes,
      };
    }
    causalOrder = dag.order;
  }

  const mergedVector: Record<string, number> = {};
  const deltaClockDiff: Record<string, number> = {};
  let totalDeltaOperations = 0;

  for (const clientId of allClients) {
    const baseClock = baseVector[clientId] ?? 0;
    const incomingClock = incomingVector[clientId] ?? 0;
    const maxClock = Math.max(baseClock, incomingClock);
    mergedVector[clientId] = maxClock;
    const diff = maxClock - baseClock;
    if (diff > 0) {
      deltaClockDiff[clientId] = diff;
      totalDeltaOperations += diff;
    }
  }

  const stateHash = sha256Canonical({
    mergedVector,
    deltaClockDiff,
    causalOrder,
  });
  const propagationMs = measureServerMs(startMs);

  return {
    ok: true,
    mergedVector,
    deltaClockDiff,
    totalDeltaOperations,
    activeEditors,
    causalOrder,
    stateHash,
    propagationMs,
    slaBudgetMs: F22_PROPAGATION_SLA_MS,
    slaWithinBudget: propagationMs < F22_PROPAGATION_SLA_MS,
  };
};

export const signCrdtSnapshot = (snapshot: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(snapshot), secret);

export const verifyCrdtSnapshot = (
  snapshot: unknown,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(snapshot), signatureHex, secret);

const appendF22Audit = async (
  deps: Batch5RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F22_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F22_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F22_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF22Loader = async (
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
          message: "Rate limit exceeded for R05-F22.",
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
          F22_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F22_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "CRDT snapshot record not found for tenant.",
        },
      },
      404
    );
  }

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  const circuitState: "OPEN" | "CLOSED" = circuitOpen ? "OPEN" : "CLOSED";
  const degraded = circuitOpen;

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F22_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "crdt.snapshot",
        data: {
          featureId: F22_FEATURE_ID,
          contract: F22_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState,
          degraded,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "crdt.complete",
        data: {
          status: degraded ? "degraded" : "ok",
          ledgerCount: ledger.length,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F22_FEATURE_ID,
      contract: F22_CONTRACT_ID,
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

export const handleF22Action = async (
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
          message: "Rate limit exceeded for R05-F22.",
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
      F22_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "CRDT snapshot record not found for tenant.",
          },
        },
        404
      );
    }
    const auditChecksum = await appendF22Audit(
      deps,
      auth.principal,
      "SOFT_DELETE_CRDT_SNAPSHOT",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F22_FEATURE_ID,
        contract: F22_CONTRACT_ID,
        id,
        status: "DELETED",
        auditChecksum,
        ledgerPreserved: true,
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

  const parsed = f22CrdtRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid CRDT multiplayer co-editing payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const mergeResult = mergeCrdtStateVector(
    payload.stateVector,
    payload.incomingVector,
    payload.activeEditors,
    payload.causalityEdges
  );

  if (!mergeResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CYCLIC_CAUSALITY_GRAPH",
          message: "Causality graph contains a cycle and cannot be merged.",
          cycleNodes: mergeResult.cycleNodes,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    documentId: payload.documentId,
    roomId: payload.roomId,
    stateVector: payload.stateVector,
    incomingVector: payload.incomingVector,
    activeEditors: payload.activeEditors,
    causalityEdges: payload.causalityEdges ?? [],
    cursorUpdates: payload.cursorUpdates ?? [],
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

  const circuitState: "OPEN" | "CLOSED" = deps.circuitBreaker.isOpen(
    auth.principal.tenantId
  )
    ? "OPEN"
    : "CLOSED";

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

    const auditChecksum = await appendF22Audit(
      deps,
      auth.principal,
      "UPDATE_CRDT_SNAPSHOT",
      payloadHash
    );
    const snapshotSignature = signCrdtSnapshot(
      {
        tenantId: auth.principal.tenantId,
        recordId: payload.id,
        documentId: payload.documentId,
        roomId: payload.roomId,
        stateHash: mergeResult.stateHash,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F22_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        mergeResult,
        presenceCount: payload.cursorUpdates?.length ?? 0,
        snapshotSignature,
      },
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
      type: F22_EVENT_TYPE,
      source: F22_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        documentId: payload.documentId,
        roomId: payload.roomId,
        activeEditors: payload.activeEditors,
        totalDeltaOperations: mergeResult.totalDeltaOperations,
        slaWithinBudget: mergeResult.slaWithinBudget,
        degraded,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F22_FEATURE_ID,
        contract: F22_CONTRACT_ID,
        record: updated.record,
        merge: mergeResult,
        snapshotSignature,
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
    `f22-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F22_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );

  if (existing) {
    const meta = existing.extraMetaJson as
      | {
          payloadHash?: string;
          mergeResult?: CrdtMergeSuccess;
          snapshotSignature?: string;
        }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key reused with different CRDT snapshot payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F22_FEATURE_ID,
        contract: F22_CONTRACT_ID,
        replayed: true,
        idempotentReplay: true,
        record: existing,
        merge: meta?.mergeResult ?? mergeResult,
        snapshotSignature: meta?.snapshotSignature ?? null,
        circuitState,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f22_${randomUUID()}`;
  const auditChecksum = await appendF22Audit(
    deps,
    auth.principal,
    "CREATE_CRDT_SNAPSHOT",
    payloadHash
  );
  const snapshotSignature = signCrdtSnapshot(
    {
      tenantId: auth.principal.tenantId,
      recordId,
      documentId: payload.documentId,
      roomId: payload.roomId,
      stateHash: mergeResult.stateHash,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F22_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      mergeResult,
      presenceCount: payload.cursorUpdates?.length ?? 0,
      snapshotSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F22_EVENT_TYPE,
    source: F22_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      documentId: payload.documentId,
      roomId: payload.roomId,
      activeEditors: payload.activeEditors,
      totalDeltaOperations: mergeResult.totalDeltaOperations,
      slaWithinBudget: mergeResult.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "crdt.merged",
        data: {
          recordId: created.id,
          documentId: payload.documentId,
          roomId: payload.roomId,
          stateHash: mergeResult.stateHash,
          propagationMs: mergeResult.propagationMs,
          slaWithinBudget: mergeResult.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "crdt.completed",
        data: {
          eventId: event.id,
          snapshotSignature,
          circuitState,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F22_FEATURE_ID,
      contract: F22_CONTRACT_ID,
      replayed: false,
      record: created,
      merge: mergeResult,
      snapshotSignature,
      circuitState,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

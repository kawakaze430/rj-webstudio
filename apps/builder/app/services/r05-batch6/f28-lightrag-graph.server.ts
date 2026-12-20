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

export const F28_FEATURE_ID = "R05-F28" as const;
export const F28_CONTRACT_ID = "contracts.rag.graph.http.v1" as const;
export const F28_MODEL_KEY = "r05GraphSyncEntitiesF28" as const;
export const F28_EVENT_TYPE =
  "com.atelier.r05.r42_lightrag_multi_hop_context_enrichment.v1" as const;
export const F28_ROUTE_SOURCE = "/api/v2/lightrag-graph" as const;

export const f28EntitySchema = z.object({
  id: z.string().min(1).max(120),
  label: z.string().min(1).max(200),
  summary: z.string().min(1).max(2_000),
});

export const f28EdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
  relation: z.string().min(1).max(120),
  weight: z.number().min(0).max(10),
});

export const f28LightRagRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  query: z.string().min(1).max(500),
  maxHops: z.number().int().min(1).max(2).default(2),
  topK: z.number().int().min(1).max(20).default(5),
  entities: z.array(f28EntitySchema).min(1).max(64),
  edges: z.array(f28EdgeSchema).max(128).default([]),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F28LightRagRequest = z.infer<typeof f28LightRagRequestSchema>;
export type F28Entity = z.infer<typeof f28EntitySchema>;
export type F28Edge = z.infer<typeof f28EdgeSchema>;

export interface GraphCitationProvenance {
  readonly entityId: string;
  readonly hopDepth: number;
  readonly score: number;
  readonly path: readonly string[];
}

export interface LightRagMultiHopResult {
  readonly tenantId: string;
  readonly query: string;
  readonly maxHops: number;
  readonly topK: number;
  readonly seedEntityIds: readonly string[];
  readonly citations: readonly GraphCitationProvenance[];
  readonly visitedCount: number;
  readonly queryMs: number;
  readonly slaWithinBudget: boolean;
}

export interface GraphContextPack {
  readonly tenantId: string;
  readonly query: string;
  readonly citations: readonly GraphCitationProvenance[];
  readonly auditChecksum: string;
}

interface AdjacencyEntry {
  readonly targetId: string;
  readonly relation: string;
  readonly weight: number;
}

interface BfsState {
  readonly entityId: string;
  readonly hopDepth: number;
  readonly score: number;
  readonly path: readonly string[];
}

const tokenize = (text: string): ReadonlySet<string> => {
  const matches = text.toLowerCase().match(/[a-z0-9]+/g);
  return new Set(matches ?? []);
};

const computeLexicalOverlap = (
  queryTokens: ReadonlySet<string>,
  entity: F28Entity
): number => {
  if (queryTokens.size === 0) {
    return 0;
  }
  const entityTokens = tokenize(`${entity.label} ${entity.summary}`);
  let overlapCount = 0;
  for (const token of queryTokens) {
    if (entityTokens.has(token)) {
      overlapCount += 1;
    }
  }
  return Math.round((overlapCount / queryTokens.size) * 10_000) / 10_000;
};

const roundScore = (value: number): number =>
  Math.round(value * 10_000) / 10_000;

export const runLightRagMultiHopQuery = (
  tenantId: string,
  input: Pick<
    F28LightRagRequest,
    "query" | "maxHops" | "topK" | "entities" | "edges"
  >
): LightRagMultiHopResult => {
  const startMs = performance.now();
  const effectiveMaxHops = Math.min(Math.max(1, input.maxHops), 2);
  const queryTokens = tokenize(input.query);

  const entityMap = new Map<string, F28Entity>();
  const lexicalScoreMap = new Map<string, number>();
  for (const entity of input.entities) {
    entityMap.set(entity.id, entity);
    lexicalScoreMap.set(entity.id, computeLexicalOverlap(queryTokens, entity));
  }

  const adjacency = new Map<string, AdjacencyEntry[]>();
  const addAdjacency = (fromId: string, entry: AdjacencyEntry): void => {
    const existing = adjacency.get(fromId);
    if (existing !== undefined) {
      existing.push(entry);
    } else {
      adjacency.set(fromId, [entry]);
    }
  };

  for (const edge of input.edges) {
    if (!entityMap.has(edge.from) || !entityMap.has(edge.to)) {
      continue;
    }
    if (edge.from === edge.to) {
      continue;
    }
    addAdjacency(edge.from, {
      targetId: edge.to,
      relation: edge.relation,
      weight: edge.weight,
    });
    addAdjacency(edge.to, {
      targetId: edge.from,
      relation: edge.relation,
      weight: edge.weight,
    });
  }

  const seedEntityIds: string[] = [];
  const bestByEntity = new Map<string, GraphCitationProvenance>();
  const queue: BfsState[] = [];

  for (const entity of input.entities) {
    const lexScore = lexicalScoreMap.get(entity.id) ?? 0;
    if (lexScore > 0) {
      seedEntityIds.push(entity.id);
      const initial: BfsState = {
        entityId: entity.id,
        hopDepth: 0,
        score: roundScore(lexScore),
        path: [entity.id],
      };
      bestByEntity.set(entity.id, initial);
      queue.push(initial);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const current = queue[head];
    head += 1;
    if (current.hopDepth >= effectiveMaxHops) {
      continue;
    }
    const neighbors = adjacency.get(current.entityId) ?? [];
    for (const neighbor of neighbors) {
      if (current.path.includes(neighbor.targetId)) {
        continue;
      }
      const nextHop = current.hopDepth + 1;
      const targetLex = lexicalScoreMap.get(neighbor.targetId) ?? 0;
      const candidateScore = roundScore(
        current.score * 0.5 + targetLex + neighbor.weight / (nextHop + 1)
      );
      const existingBest = bestByEntity.get(neighbor.targetId);
      if (existingBest === undefined || candidateScore > existingBest.score) {
        const nextState: BfsState = {
          entityId: neighbor.targetId,
          hopDepth: nextHop,
          score: candidateScore,
          path: [...current.path, neighbor.targetId],
        };
        bestByEntity.set(neighbor.targetId, nextState);
        queue.push(nextState);
      }
    }
  }

  const citations = [...bestByEntity.values()]
    .sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (a.hopDepth !== b.hopDepth) {
        return a.hopDepth - b.hopDepth;
      }
      return a.entityId.localeCompare(b.entityId);
    })
    .slice(0, input.topK);

  const queryMs = measureServerMs(startMs);
  return {
    tenantId,
    query: input.query,
    maxHops: effectiveMaxHops,
    topK: input.topK,
    seedEntityIds,
    citations,
    visitedCount: bestByEntity.size,
    queryMs,
    slaWithinBudget: queryMs < 200,
  };
};

export const signGraphContextPack = (
  pack: GraphContextPack,
  secret: string
): string => hmacSha256Hex(canonicalJson(pack), secret);

export const verifyGraphContextPack = (
  pack: GraphContextPack,
  signatureHex: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(pack), signatureHex, secret);

const appendF28Audit = async (
  deps: Batch6RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F28_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F28_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F28_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF28Loader = async (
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
          message: "Rate limit exceeded for R05-F28.",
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
          F28_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F28_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "LightRAG graph record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F28_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "lightrag_graph.snapshot",
        data: {
          featureId: F28_FEATURE_ID,
          contract: F28_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "lightrag_graph.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F28_FEATURE_ID,
      contract: F28_CONTRACT_ID,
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

export const handleF28Action = async (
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
          message: "Rate limit exceeded for R05-F28.",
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
      F28_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF28Audit(
      deps,
      auth.principal,
      "DELETE_LIGHTRAG_GRAPH_QUERY",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F28_FEATURE_ID,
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

  const parsed = f28LightRagRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid LightRAG multi-hop graph payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    query: payload.query,
    maxHops: payload.maxHops,
    topK: payload.topK,
    entities: payload.entities,
    edges: payload.edges,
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

  const effectiveInput = degraded ? { ...payload, maxHops: 1 } : payload;
  const analysis = runLightRagMultiHopQuery(
    auth.principal.tenantId,
    effectiveInput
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
    const auditChecksum = await appendF28Audit(
      deps,
      auth.principal,
      "UPDATE_LIGHTRAG_GRAPH_QUERY",
      payloadHash
    );
    const contextPack: GraphContextPack = {
      tenantId: auth.principal.tenantId,
      query: payload.query,
      citations: analysis.citations,
      auditChecksum,
    };
    const contextPackSignature = signGraphContextPack(
      contextPack,
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F28_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_1HOP_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        analysis,
        contextPackSignature,
      },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F28 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F28_FEATURE_ID,
        contract: F28_CONTRACT_ID,
        record: updated.record,
        analysis,
        contextPackSignature,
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
    F28_MODEL_KEY,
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
        featureId: F28_FEATURE_ID,
        contract: F28_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF28Audit(
    deps,
    auth.principal,
    "CREATE_LIGHTRAG_GRAPH_QUERY",
    payloadHash
  );
  const contextPack: GraphContextPack = {
    tenantId: auth.principal.tenantId,
    query: payload.query,
    citations: analysis.citations,
    auditChecksum,
  };
  const contextPackSignature = signGraphContextPack(
    contextPack,
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F28_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_1HOP_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      analysis,
      contextPackSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F28_EVENT_TYPE,
    source: F28_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      query: payload.query,
      maxHops: analysis.maxHops,
      citationCount: analysis.citations.length,
      slaWithinBudget: analysis.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "lightrag_graph.computed",
        data: {
          recordId: created.id,
          citationCount: analysis.citations.length,
          queryMs: analysis.queryMs,
          slaWithinBudget: analysis.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "lightrag_graph.completed",
        data: {
          eventId: event.id,
          contextPackSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F28_FEATURE_ID,
      contract: F28_CONTRACT_ID,
      record: created,
      analysis,
      contextPackSignature,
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

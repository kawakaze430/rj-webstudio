import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
  type SseProgressEvent,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch3FeatureKey } from "./prisma-repositories.server";
import type { Batch3RuntimeDeps } from "./runtime-composition.server";

export const F14_FEATURE_ID = "R05-F14" as const;
export const F14_MODEL_KEY: Batch3FeatureKey = "r05SearchSyncCheckpointsF14";
export const F14_CONTRACT_ID = "contracts.search.hybrid.http.v1" as const;
export const F14_EVENT_TYPE =
  "com.atelier.r05.r24_hybrid_lexical_vector_search_adapter.v1" as const;
export const F14_EVENT_SOURCE = "/api/v2/hybrid-search" as const;

export const LexicalHitSchema = z.object({
  docId: z.string().trim().min(1).max(256),
  bm25Score: z.number().finite(),
});

export const VectorHitSchema = z.object({
  docId: z.string().trim().min(1).max(256),
  cosineScore: z.number().finite().min(-1).max(1),
});

export const F14HybridSearchInputSchema = z.object({
  indexName: z.string().trim().min(1).max(128),
  queryText: z.string().trim().min(1).max(2048),
  lexicalHits: z.array(LexicalHitSchema).max(500).default([]),
  vectorHits: z.array(VectorHitSchema).max(500).default([]),
  rrfK: z.number().int().min(1).max(10_000).default(60),
  topK: z.number().int().min(1).max(500).default(10),
  expectedVersion: z.number().int().min(1).optional(),
  simulateUpstreamFailure: z.boolean().default(false),
  streamSse: z.boolean().default(false),
});

export const F14HybridSearchUpdateSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  indexName: z.string().trim().min(1).max(128).optional(),
  queryText: z.string().trim().min(1).max(2048).optional(),
  lexicalHits: z.array(LexicalHitSchema).max(500).optional(),
  vectorHits: z.array(VectorHitSchema).max(500).optional(),
  rrfK: z.number().int().min(1).max(10_000).optional(),
  topK: z.number().int().min(1).max(500).optional(),
  expectedVersion: z.number().int().min(1),
  simulateUpstreamFailure: z.boolean().default(false),
  streamSse: z.boolean().default(false),
});

export type LexicalHit = z.infer<typeof LexicalHitSchema>;
export type VectorHit = z.infer<typeof VectorHitSchema>;
export type F14HybridSearchInput = z.infer<typeof F14HybridSearchInputSchema>;

export interface RrfFusedDocument {
  readonly docId: string;
  readonly fusedRank: number;
  readonly rrfScore: number;
  readonly lexicalRank: number | null;
  readonly bm25Score: number | null;
  readonly vectorRank: number | null;
  readonly cosineScore: number | null;
  readonly matchedSources: readonly ("lexical" | "vector")[];
}

export interface HybridRrfFusionResult {
  readonly indexName: string;
  readonly queryText: string;
  readonly rrfK: number;
  readonly topK: number;
  readonly lexicalCount: number;
  readonly vectorCount: number;
  readonly totalUniqueDocs: number;
  readonly overlapCount: number;
  readonly results: readonly RrfFusedDocument[];
  readonly rankingDigest: string;
}

interface StoredF14Payload {
  readonly contract: typeof F14_CONTRACT_ID;
  readonly requestHash: string;
  readonly input: {
    readonly indexName: string;
    readonly queryText: string;
    readonly lexicalHits: readonly LexicalHit[];
    readonly vectorHits: readonly VectorHit[];
    readonly rrfK: number;
    readonly topK: number;
  };
  readonly fusion: HybridRrfFusionResult;
}

const compareDocIds = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

export const computeHybridRrfFusion = (params: {
  readonly indexName: string;
  readonly queryText: string;
  readonly lexicalHits: readonly LexicalHit[];
  readonly vectorHits: readonly VectorHit[];
  readonly rrfK: number;
  readonly topK: number;
}): HybridRrfFusionResult => {
  const bestLexical = new Map<string, number>();
  for (const hit of params.lexicalHits) {
    const existing = bestLexical.get(hit.docId);
    if (existing === undefined || hit.bm25Score > existing) {
      bestLexical.set(hit.docId, hit.bm25Score);
    }
  }

  const bestVector = new Map<string, number>();
  for (const hit of params.vectorHits) {
    const existing = bestVector.get(hit.docId);
    if (existing === undefined || hit.cosineScore > existing) {
      bestVector.set(hit.docId, hit.cosineScore);
    }
  }

  const sortedLexical = [...bestLexical.entries()].sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return compareDocIds(a[0], b[0]);
  });

  const sortedVector = [...bestVector.entries()].sort((a, b) => {
    if (b[1] !== a[1]) {
      return b[1] - a[1];
    }
    return compareDocIds(a[0], b[0]);
  });

  const lexicalRankMap = new Map<
    string,
    { readonly rank: number; readonly score: number }
  >();
  for (let i = 0; i < sortedLexical.length; i += 1) {
    const entry = sortedLexical[i];
    if (entry !== undefined) {
      lexicalRankMap.set(entry[0], { rank: i + 1, score: entry[1] });
    }
  }

  const vectorRankMap = new Map<
    string,
    { readonly rank: number; readonly score: number }
  >();
  for (let i = 0; i < sortedVector.length; i += 1) {
    const entry = sortedVector[i];
    if (entry !== undefined) {
      vectorRankMap.set(entry[0], { rank: i + 1, score: entry[1] });
    }
  }

  const allDocIds = new Set<string>([
    ...lexicalRankMap.keys(),
    ...vectorRankMap.keys(),
  ]);

  let overlapCount = 0;
  const candidates: Array<{
    readonly docId: string;
    readonly rrfScore: number;
    readonly lexicalRank: number | null;
    readonly bm25Score: number | null;
    readonly vectorRank: number | null;
    readonly cosineScore: number | null;
    readonly matchedSources: readonly ("lexical" | "vector")[];
  }> = [];

  for (const docId of allDocIds) {
    const lex = lexicalRankMap.get(docId);
    const vec = vectorRankMap.get(docId);
    const lexContribution =
      lex !== undefined ? 1 / (params.rrfK + lex.rank) : 0;
    const vecContribution =
      vec !== undefined ? 1 / (params.rrfK + vec.rank) : 0;
    const rrfScore = Number((lexContribution + vecContribution).toFixed(8));

    const matchedSources: ("lexical" | "vector")[] = [];
    if (lex !== undefined) {
      matchedSources.push("lexical");
    }
    if (vec !== undefined) {
      matchedSources.push("vector");
    }
    if (lex !== undefined && vec !== undefined) {
      overlapCount += 1;
    }

    candidates.push({
      docId,
      rrfScore,
      lexicalRank: lex !== undefined ? lex.rank : null,
      bm25Score: lex !== undefined ? lex.score : null,
      vectorRank: vec !== undefined ? vec.rank : null,
      cosineScore: vec !== undefined ? vec.score : null,
      matchedSources,
    });
  }

  candidates.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) {
      return b.rrfScore - a.rrfScore;
    }
    const aLex = a.bm25Score ?? Number.NEGATIVE_INFINITY;
    const bLex = b.bm25Score ?? Number.NEGATIVE_INFINITY;
    if (bLex !== aLex) {
      return bLex - aLex;
    }
    const aVec = a.cosineScore ?? Number.NEGATIVE_INFINITY;
    const bVec = b.cosineScore ?? Number.NEGATIVE_INFINITY;
    if (bVec !== aVec) {
      return bVec - aVec;
    }
    return compareDocIds(a.docId, b.docId);
  });

  const results: RrfFusedDocument[] = candidates
    .slice(0, params.topK)
    .map((item, idx) => ({
      docId: item.docId,
      fusedRank: idx + 1,
      rrfScore: item.rrfScore,
      lexicalRank: item.lexicalRank,
      bm25Score: item.bm25Score,
      vectorRank: item.vectorRank,
      cosineScore: item.cosineScore,
      matchedSources: item.matchedSources,
    }));

  const rankingDigest = sha256Canonical({
    indexName: params.indexName,
    queryText: params.queryText,
    rrfK: params.rrfK,
    topK: params.topK,
    results,
  });

  return {
    indexName: params.indexName,
    queryText: params.queryText,
    rrfK: params.rrfK,
    topK: params.topK,
    lexicalCount: sortedLexical.length,
    vectorCount: sortedVector.length,
    totalUniqueDocs: allDocIds.size,
    overlapCount,
    results,
    rankingDigest,
  };
};

const parseJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const text = await request.text();
    if (text.trim().length === 0) {
      return { ok: true, data: {} };
    }
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

const parseLimit = (raw: string | null): number => {
  if (raw === null || raw.trim().length === 0) {
    return 50;
  }
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return 50;
  }
  return Math.min(parsed, 100);
};

const isSseRequested = (request: Request, url: URL): boolean => {
  const streamParam = url.searchParams.get("stream")?.trim().toLowerCase();
  if (streamParam === "sse" || streamParam === "1" || streamParam === "true") {
    return true;
  }
  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  return accept.includes("text/event-stream");
};

const extractStoredPayload = (
  payloadJson: unknown
): StoredF14Payload | null => {
  if (payloadJson === null || typeof payloadJson !== "object") {
    return null;
  }
  const candidate = payloadJson as Partial<StoredF14Payload>;
  if (
    typeof candidate.requestHash !== "string" ||
    candidate.input === undefined ||
    candidate.fusion === undefined
  ) {
    return null;
  }
  return candidate as StoredF14Payload;
};

const buildRateLimitedResponse = (
  remaining: number,
  startMs: number
): Response =>
  buildNoStoreJsonResponse(
    {
      error: {
        code: "RATE_LIMITED",
        message: "Tenant rate limit exceeded for R05-F14 hybrid search.",
      },
      featureId: F14_FEATURE_ID,
      contract: F14_CONTRACT_ID,
      remaining,
      serverMs: measureServerMs(startMs),
    },
    429
  );

export const handleF14Loader = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const authResult = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!authResult.ok) {
    return authResult.response;
  }
  const { principal } = authResult;

  const rateLimit = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateLimit.allowed) {
    return buildRateLimitedResponse(rateLimit.remaining, startMs);
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim() ?? "";
  const limit = parseLimit(url.searchParams.get("limit"));
  const wantsSse = isSseRequested(request, url);

  if (id.length > 0) {
    const record = await deps.repository.findById(
      F14_MODEL_KEY,
      principal.tenantId,
      id
    );
    if (record === null) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Hybrid search checkpoint '${id}' was not found.`,
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    if (wantsSse) {
      const events: SseProgressEvent[] = [
        {
          id: `${record.id}:checkpoint`,
          event: "checkpoint",
          data: {
            featureId: F14_FEATURE_ID,
            contract: F14_CONTRACT_ID,
            record,
          },
        },
        {
          id: `${record.id}:done`,
          event: "done",
          data: {
            featureId: F14_FEATURE_ID,
            id: record.id,
            serverMs: measureServerMs(startMs),
          },
        },
      ];
      return createSseProgressResponse(events);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        record,
        rateLimitRemaining: rateLimit.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const [items, ledger] = await Promise.all([
    deps.repository.listByTenant(F14_MODEL_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(
      principal.tenantId,
      F14_FEATURE_ID,
      limit
    ),
  ]);

  if (wantsSse) {
    const events: SseProgressEvent[] = [
      {
        id: "snapshot-start",
        event: "snapshot",
        data: {
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          count: items.length,
        },
      },
      ...items.map((item) => ({
        id: item.id,
        event: "checkpoint",
        data: item,
      })),
      {
        id: "snapshot-done",
        event: "done",
        data: {
          featureId: F14_FEATURE_ID,
          count: items.length,
          ledgerCount: ledger.length,
          serverMs: measureServerMs(startMs),
        },
      },
    ];
    return createSseProgressResponse(events);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F14_FEATURE_ID,
      contract: F14_CONTRACT_ID,
      items,
      count: items.length,
      ledger,
      rateLimitRemaining: rateLimit.remaining,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF14Action = async (
  request: Request,
  deps: Batch3RuntimeDeps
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
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      405
    );
  }

  const authResult = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!authResult.ok) {
    return authResult.response;
  }
  const { principal } = authResult;

  const rateLimit = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateLimit.allowed) {
    return buildRateLimitedResponse(rateLimit.remaining, startMs);
  }

  const url = new URL(request.url);
  const traceparent = request.headers.get("traceparent")?.trim() || undefined;

  if (method === "DELETE") {
    const parsedBody = await parseJsonBody(request);
    const bodyId =
      parsedBody.ok &&
      parsedBody.data !== null &&
      typeof parsedBody.data === "object" &&
      typeof (parsedBody.data as Record<string, unknown>).id === "string"
        ? ((parsedBody.data as Record<string, unknown>).id as string).trim()
        : "";
    const targetId = url.searchParams.get("id")?.trim() || bodyId;

    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message:
              "A checkpoint 'id' query parameter or body field is required for DELETE.",
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      F14_MODEL_KEY,
      principal.tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Hybrid search checkpoint '${targetId}' was not found.`,
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const prevLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      F14_FEATURE_ID
    );
    const prevChecksum = prevLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      featureId: F14_FEATURE_ID,
      action: "DELETE",
      recordId: targetId,
      actorId: principal.actorId,
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: F14_FEATURE_ID,
      actorId: principal.actorId,
      action: "DELETE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: F14_EVENT_TYPE,
      source: F14_EVENT_SOURCE,
      subject: `${principal.tenantId}:${targetId}`,
      traceparent,
      data: {
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        action: "DELETE",
        recordId: targetId,
        actorId: principal.actorId,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        deleted: true,
        id: targetId,
        cloudEvent,
        ledgerEntry,
        rateLimitRemaining: rateLimit.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const parsedJson = await parseJsonBody(request);
  if (!parsedJson.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  if (method === "POST") {
    const validated = F14HybridSearchInputSchema.safeParse(parsedJson.data);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Hybrid search payload failed schema validation.",
            issues: validated.error.issues,
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const input = validated.data;
    const normalizedInput = {
      indexName: input.indexName,
      queryText: input.queryText,
      lexicalHits: input.lexicalHits,
      vectorHits: input.vectorHits,
      rrfK: input.rrfK,
      topK: input.topK,
    };
    const requestHash = sha256Canonical(normalizedInput);

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      "";
    const idempotencyKey =
      headerIdempotencyKey.length > 0
        ? headerIdempotencyKey
        : `f14-${randomUUID()}`;

    if (headerIdempotencyKey.length > 0) {
      const existing = await deps.repository.findByIdempotencyKey(
        F14_MODEL_KEY,
        principal.tenantId,
        idempotencyKey
      );
      if (existing !== null) {
        const storedPayload = extractStoredPayload(existing.payloadJson);
        if (
          storedPayload !== null &&
          storedPayload.requestHash === requestHash
        ) {
          return buildNoStoreJsonResponse(
            {
              featureId: F14_FEATURE_ID,
              contract: F14_CONTRACT_ID,
              idempotentReplay: true,
              record: existing,
              fusion: storedPayload.fusion,
              rateLimitRemaining: rateLimit.remaining,
              serverMs: measureServerMs(startMs),
            },
            200
          );
        }
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency-Key was already used with a different hybrid search payload.",
            },
            featureId: F14_FEATURE_ID,
            contract: F14_CONTRACT_ID,
            idempotencyKey,
            serverMs: measureServerMs(startMs),
          },
          409
        );
      }
    }

    if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CIRCUIT_BREAKER_OPEN",
            message:
              "Hybrid search circuit breaker is open for this tenant due to repeated upstream failures.",
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          circuitOpen: true,
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    if (input.simulateUpstreamFailure) {
      const opened = deps.circuitBreaker.recordFailure(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          error: {
            code: opened ? "CIRCUIT_BREAKER_OPEN" : "UPSTREAM_SEARCH_FAILURE",
            message:
              "Simulated upstream lexical/vector search adapter failure recorded.",
          },
          featureId: F14_FEATURE_ID,
          contract: F14_CONTRACT_ID,
          circuitOpen: opened,
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    deps.circuitBreaker.recordSuccess(principal.tenantId);

    const fusion = computeHybridRrfFusion(normalizedInput);
    const recordId = randomUUID();
    const prevLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      F14_FEATURE_ID
    );
    const prevChecksum = prevLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      featureId: F14_FEATURE_ID,
      action: "CREATE",
      recordId,
      requestHash,
      rankingDigest: fusion.rankingDigest,
    });

    const cloudEvent = buildCloudEvent({
      type: F14_EVENT_TYPE,
      source: F14_EVENT_SOURCE,
      subject: `${principal.tenantId}:${recordId}`,
      traceparent,
      data: {
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        action: "CREATE",
        recordId,
        indexName: fusion.indexName,
        queryText: fusion.queryText,
        rrfK: fusion.rrfK,
        topK: fusion.topK,
        totalUniqueDocs: fusion.totalUniqueDocs,
        overlapCount: fusion.overlapCount,
        rankingDigest: fusion.rankingDigest,
        auditChecksum,
      },
    });

    const payloadJson: StoredF14Payload = {
      contract: F14_CONTRACT_ID,
      requestHash,
      input: normalizedInput,
      fusion,
    };

    const record = await deps.repository.createRecord(F14_MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status: "ACTIVE",
      payloadJson,
      auditChecksum,
      degraded: false,
      extraMetaJson: {
        cloudEvent,
        actorId: principal.actorId,
      },
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: F14_FEATURE_ID,
      actorId: principal.actorId,
      action: "CREATE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    if (input.streamSse) {
      const events: SseProgressEvent[] = [
        {
          id: `${recordId}:accepted`,
          event: "accepted",
          data: {
            featureId: F14_FEATURE_ID,
            recordId,
            indexName: fusion.indexName,
          },
        },
        {
          id: `${recordId}:fused`,
          event: "fused",
          data: fusion,
        },
        {
          id: `${recordId}:persisted`,
          event: "persisted",
          data: {
            record,
            cloudEvent,
            ledgerEntry,
            serverMs: measureServerMs(startMs),
          },
        },
      ];
      return createSseProgressResponse(events);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        idempotentReplay: false,
        record,
        fusion,
        cloudEvent,
        ledgerEntry,
        rateLimitRemaining: rateLimit.remaining,
        serverMs: measureServerMs(startMs),
      },
      201
    );
  }

  // PUT / PATCH with optimistic locking
  const validatedUpdate = F14HybridSearchUpdateSchema.safeParse(
    parsedJson.data
  );
  if (!validatedUpdate.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message:
            "Hybrid search update payload requires expectedVersion and valid fields.",
          issues: validatedUpdate.error.issues,
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const updateInput = validatedUpdate.data;
  const targetId =
    url.searchParams.get("id")?.trim() || updateInput.id?.trim() || "";
  if (targetId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message:
            "A checkpoint 'id' query parameter or body field is required for updates.",
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const existing = await deps.repository.findById(
    F14_MODEL_KEY,
    principal.tenantId,
    targetId
  );
  if (existing === null) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: `Hybrid search checkpoint '${targetId}' was not found.`,
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      404
    );
  }

  const priorPayload = extractStoredPayload(existing.payloadJson);
  const mergedInput = {
    indexName: updateInput.indexName ?? priorPayload?.input.indexName ?? "",
    queryText: updateInput.queryText ?? priorPayload?.input.queryText ?? "",
    lexicalHits:
      updateInput.lexicalHits ?? priorPayload?.input.lexicalHits ?? [],
    vectorHits: updateInput.vectorHits ?? priorPayload?.input.vectorHits ?? [],
    rrfK: updateInput.rrfK ?? priorPayload?.input.rrfK ?? 60,
    topK: updateInput.topK ?? priorPayload?.input.topK ?? 10,
  };

  if (
    mergedInput.indexName.length === 0 ||
    mergedInput.queryText.length === 0
  ) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Both indexName and queryText must be non-empty.",
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const fusion = computeHybridRrfFusion(mergedInput);
  const requestHash = sha256Canonical(mergedInput);
  const prevLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F14_FEATURE_ID
  );
  const prevChecksum = prevLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F14_FEATURE_ID,
    action: "UPDATE",
    recordId: targetId,
    expectedVersion: updateInput.expectedVersion,
    requestHash,
    rankingDigest: fusion.rankingDigest,
  });

  const cloudEvent = buildCloudEvent({
    type: F14_EVENT_TYPE,
    source: F14_EVENT_SOURCE,
    subject: `${principal.tenantId}:${targetId}`,
    traceparent,
    data: {
      featureId: F14_FEATURE_ID,
      contract: F14_CONTRACT_ID,
      action: "UPDATE",
      recordId: targetId,
      version: updateInput.expectedVersion + 1,
      rankingDigest: fusion.rankingDigest,
      auditChecksum,
    },
  });

  const payloadJson: StoredF14Payload = {
    contract: F14_CONTRACT_ID,
    requestHash,
    input: mergedInput,
    fusion,
  };

  const updateResult = await deps.repository.updateOptimistic(F14_MODEL_KEY, {
    id: targetId,
    tenantId: principal.tenantId,
    expectedVersion: updateInput.expectedVersion,
    status: "ACTIVE",
    payloadJson,
    auditChecksum,
    degraded: false,
    extraMetaJson: {
      cloudEvent,
      actorId: principal.actorId,
    },
  });

  if (!updateResult.updated || updateResult.record === null) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "OPTIMISTIC_LOCK_CONFLICT",
          message: `Checkpoint '${targetId}' version mismatch; expected ${String(updateInput.expectedVersion)}, current ${String(existing.version)}.`,
        },
        featureId: F14_FEATURE_ID,
        contract: F14_CONTRACT_ID,
        id: targetId,
        expectedVersion: updateInput.expectedVersion,
        currentVersion: existing.version,
        serverMs: measureServerMs(startMs),
      },
      409
    );
  }

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F14_FEATURE_ID,
    actorId: principal.actorId,
    action: "UPDATE",
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });

  return buildNoStoreJsonResponse(
    {
      featureId: F14_FEATURE_ID,
      contract: F14_CONTRACT_ID,
      record: updateResult.record,
      fusion,
      cloudEvent,
      ledgerEntry,
      rateLimitRemaining: rateLimit.remaining,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

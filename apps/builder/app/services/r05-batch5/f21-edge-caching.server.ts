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
import type { Batch5RuntimeDeps } from "./runtime-composition.server";

export const F21_FEATURE_ID = "R05-F21" as const;
export const F21_CONTRACT_ID = "internal.core.v1" as const;
export const F21_MODEL_KEY = "r05PerfBenchmarkRunsF21" as const;
export const F21_EVENT_TYPE =
  "com.atelier.r05.edge_caching_streaming_latency_optimization.v1" as const;
export const F21_ROUTE_SOURCE = "/api/v2/edge-caching" as const;

export const f21EdgeCacheRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  cacheKey: z.string().min(1).max(160),
  originRoute: z.string().min(1).max(160),
  ttlSeconds: z.number().int().min(10).max(86_400).default(300),
  staleWhileRevalidateSec: z.number().int().min(0).max(3_600).default(60),
  baselineP95Ms: z.number().min(10).max(30_000),
  edgeP95Ms: z.number().min(1).max(30_000),
  concurrentRequests: z.number().int().min(1).max(10_000).default(50),
  maxLruEntries: z.number().int().min(16).max(100_000).default(2_048),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F21EdgeCacheRequest = z.infer<typeof f21EdgeCacheRequestSchema>;

export interface EdgeLatencyAnalysis {
  readonly cacheKey: string;
  readonly originRoute: string;
  readonly baselineP95Ms: number;
  readonly edgeP95Ms: number;
  readonly p95ReductionPct: number;
  readonly slaReductionMet: boolean;
  readonly singleflightCoalescedCount: number;
  readonly cacheControlHeader: string;
  readonly evaluationMs: number;
}

const inFlightSingleflight = new Map<string, Promise<unknown>>();

export const coalesceSingleflight = async <T>(
  key: string,
  compute: () => Promise<T>
): Promise<{ readonly value: T; readonly coalesced: boolean }> => {
  const existing = inFlightSingleflight.get(key) as Promise<T> | undefined;
  if (existing !== undefined) {
    return { value: await existing, coalesced: true };
  }
  const promise = compute().finally(() => {
    inFlightSingleflight.delete(key);
  });
  inFlightSingleflight.set(key, promise);
  return { value: await promise, coalesced: false };
};

export const evaluateEdgeCacheLatency = (
  input: F21EdgeCacheRequest
): EdgeLatencyAnalysis => {
  const startMs = performance.now();
  const reductionRaw =
    ((input.baselineP95Ms - input.edgeP95Ms) / input.baselineP95Ms) * 100;
  const p95ReductionPct = Math.round(reductionRaw * 100) / 100;
  const slaReductionMet = p95ReductionPct >= 40;
  const singleflightCoalescedCount = Math.max(0, input.concurrentRequests - 1);
  const cacheControlHeader = `public, s-maxage=${input.ttlSeconds}, stale-while-revalidate=${input.staleWhileRevalidateSec}`;
  return {
    cacheKey: input.cacheKey,
    originRoute: input.originRoute,
    baselineP95Ms: input.baselineP95Ms,
    edgeP95Ms: input.edgeP95Ms,
    p95ReductionPct,
    slaReductionMet,
    singleflightCoalescedCount,
    cacheControlHeader,
    evaluationMs: measureServerMs(startMs),
  };
};

export const signCachePurgeToken = (
  params: {
    readonly tenantId: string;
    readonly cacheKey: string;
    readonly originRoute: string;
    readonly auditChecksum: string;
  },
  secret: string
): string => hmacSha256Hex(canonicalJson(params), secret);

export const verifyCachePurgeToken = (
  params: {
    readonly tenantId: string;
    readonly cacheKey: string;
    readonly originRoute: string;
    readonly auditChecksum: string;
  },
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(params), signatureHex, secret);

const appendF21Audit = async (
  deps: Batch5RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F21_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F21_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F21_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF21Loader = async (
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
          message: "Rate limit exceeded for R05-F21.",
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
          F21_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F21_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Edge cache benchmark record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F21_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_cache.snapshot",
        data: {
          featureId: F21_FEATURE_ID,
          contract: F21_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "edge_cache.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F21_FEATURE_ID,
      contract: F21_CONTRACT_ID,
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

export const handleF21Action = async (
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
          message: "Rate limit exceeded for R05-F21.",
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
      F21_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF21Audit(
      deps,
      auth.principal,
      "DELETE_EDGE_CACHE_RUN",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F21_FEATURE_ID,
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

  const parsed = f21EdgeCacheRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid edge cache benchmark payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const { value: analysis, coalesced } = await coalesceSingleflight(
    `${auth.principal.tenantId}:${payload.cacheKey}`,
    async () => evaluateEdgeCacheLatency(payload)
  );

  const payloadHash = sha256Canonical({
    cacheKey: payload.cacheKey,
    originRoute: payload.originRoute,
    ttlSeconds: payload.ttlSeconds,
    staleWhileRevalidateSec: payload.staleWhileRevalidateSec,
    baselineP95Ms: payload.baselineP95Ms,
    edgeP95Ms: payload.edgeP95Ms,
    concurrentRequests: payload.concurrentRequests,
    maxLruEntries: payload.maxLruEntries,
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
    const auditChecksum = await appendF21Audit(
      deps,
      auth.principal,
      "UPDATE_EDGE_CACHE_RUN",
      payloadHash
    );
    const purgeSignature = signCachePurgeToken(
      {
        tenantId: auth.principal.tenantId,
        cacheKey: payload.cacheKey,
        originRoute: payload.originRoute,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F21_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_LOCAL_LRU" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, analysis, coalesced, purgeSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F21 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F21_FEATURE_ID,
        contract: F21_CONTRACT_ID,
        record: updated.record,
        analysis,
        purgeSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F21_MODEL_KEY,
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
        featureId: F21_FEATURE_ID,
        contract: F21_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF21Audit(
    deps,
    auth.principal,
    "CREATE_EDGE_CACHE_RUN",
    payloadHash
  );
  const purgeSignature = signCachePurgeToken(
    {
      tenantId: auth.principal.tenantId,
      cacheKey: payload.cacheKey,
      originRoute: payload.originRoute,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F21_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_LOCAL_LRU" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, analysis, coalesced, purgeSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F21_EVENT_TYPE,
    source: F21_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      cacheKey: payload.cacheKey,
      p95ReductionPct: analysis.p95ReductionPct,
      slaReductionMet: analysis.slaReductionMet,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_cache.computed",
        data: {
          recordId: created.id,
          p95ReductionPct: analysis.p95ReductionPct,
          slaReductionMet: analysis.slaReductionMet,
        },
      },
      {
        id: randomUUID(),
        event: "edge_cache.completed",
        data: { eventId: event.id, purgeSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F21_FEATURE_ID,
      contract: F21_CONTRACT_ID,
      record: created,
      analysis,
      coalesced,
      purgeSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

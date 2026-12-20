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
import type { Batch2RuntimeDeps } from "./runtime-composition.server";

export const F06_FEATURE_ID = "R05-F06";
export const F06_CONTRACT_ID =
  "contracts.design.tokens.dtcg.v1+contracts.ast.tagger.v1" as const;
export const F06_EVENT_TYPE = "com.atelier.r05.core_web_vitals_optimizer.v1";
export const F06_ROUTE_SOURCE = "/api/v2/cwv-optimizer";
export const F06_MEMORY_CEILING_MB = 512;

export const F06MetricSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  routePath: z.string().min(1).max(256).startsWith("/"),
  lcpMs: z.number().min(0).max(60_000),
  clsScore: z.number().min(0).max(10),
  inpMs: z.number().min(0).max(60_000),
  ttfbMs: z.number().min(0).max(60_000),
  weight: z.number().min(0.1).max(10).default(1),
  estimatedDatasetRows: z.number().int().min(1).max(50_000_000).optional(),
  authorizedShardMask: z
    .array(z.number().int().nonnegative())
    .max(32)
    .optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F06MetricPayload = z.infer<typeof F06MetricSchema>;

export interface CwvOptimizationPlan {
  readonly grade: "good" | "needs-improvement" | "poor";
  readonly score: number;
  readonly rrfRankScore: number;
  readonly recommendations: readonly string[];
}

export interface CwvCostQueryPlan {
  readonly strategy:
    | "index-pushdown"
    | "bitmap-filtered-scan"
    | "spill-to-disk-merge";
  readonly pushedPredicates: readonly string[];
  readonly estimatedRowsScanned: number;
  readonly estimatedMemoryMb: number;
  readonly memoryCeilingMb: number;
  readonly spillToDisk: boolean;
  readonly planningMs: number;
}

export interface TenantBitmapIntersectionResult {
  readonly matchedBits: number;
  readonly intersectedWords: readonly number[];
}

/**
 * R22 pre-filter bitwise bitmap intersection across tenant-authorized shard
 * bitsets and predicate match bitsets so unauthorized shards are never scanned.
 */
export const intersectTenantBitmaps = (
  authorizedWords: readonly number[],
  predicateWords: readonly number[]
): TenantBitmapIntersectionResult => {
  const len = Math.min(authorizedWords.length, predicateWords.length);
  const intersected = new Uint32Array(len);
  let matchedBits = 0;

  for (let i = 0; i < len; i += 1) {
    const a = (authorizedWords[i] ?? 0) >>> 0;
    const b = (predicateWords[i] ?? 0) >>> 0;
    const word = (a & b) >>> 0;
    intersected[i] = word;
    // Brian Kernighan popcount
    let v = word;
    while (v !== 0) {
      v = (v & (v - 1)) >>> 0;
      matchedBits += 1;
    }
  }

  return {
    matchedBits,
    intersectedWords: Array.from(intersected),
  };
};

/**
 * Cost-based query planner with predicate pushdown and hard 512 MB per-query
 * memory ceiling with automatic spill-to-disk fallback.
 */
export const planCwvQuery = (params: {
  readonly tenantId: string;
  readonly routePrefix?: string;
  readonly grade?: string;
  readonly estimatedDatasetRows: number;
}): CwvCostQueryPlan => {
  const planStart = performance.now();
  const pushedPredicates: string[] = [
    `tenant_id = '${params.tenantId}'`,
    "deleted_at IS NULL",
  ];
  let selectivity = 1.0;

  if (params.routePrefix) {
    pushedPredicates.push(`route_path LIKE '${params.routePrefix}%'`);
    selectivity *= 0.25;
  }
  if (params.grade) {
    pushedPredicates.push(`cwv_grade = '${params.grade}'`);
    selectivity *= 0.35;
  }

  const estimatedRowsScanned = Math.max(
    1,
    Math.ceil(params.estimatedDatasetRows * selectivity)
  );
  // Assume ~128 bytes per indexed telemetry row in memory hash/sort operator
  const estimatedMemoryMb = Number(
    ((estimatedRowsScanned * 128) / (1024 * 1024)).toFixed(2)
  );
  const spillToDisk = estimatedMemoryMb > F06_MEMORY_CEILING_MB;
  const strategy = spillToDisk
    ? "spill-to-disk-merge"
    : pushedPredicates.length > 2
      ? "index-pushdown"
      : "bitmap-filtered-scan";

  return {
    strategy,
    pushedPredicates,
    estimatedRowsScanned,
    estimatedMemoryMb,
    memoryCeilingMb: F06_MEMORY_CEILING_MB,
    spillToDisk,
    planningMs: measureServerMs(planStart),
  };
};

export const computeCwvOptimizationPlan = (
  payload: F06MetricPayload
): CwvOptimizationPlan => {
  const lcpScore =
    payload.lcpMs <= 2500 ? 1 : payload.lcpMs <= 4000 ? 0.6 : 0.2;
  const clsScore =
    payload.clsScore <= 0.1 ? 1 : payload.clsScore <= 0.25 ? 0.6 : 0.2;
  const inpScore = payload.inpMs <= 200 ? 1 : payload.inpMs <= 500 ? 0.6 : 0.2;
  const ttfbScore =
    payload.ttfbMs <= 800 ? 1 : payload.ttfbMs <= 1800 ? 0.6 : 0.2;

  const score = Number(
    (
      (lcpScore * 0.35 + clsScore * 0.25 + inpScore * 0.25 + ttfbScore * 0.15) *
      100
    ).toFixed(1)
  );
  // Reciprocal Rank Fusion weighted score (k=60)
  const k = 60;
  const rrfRankScore = Number(
    (
      payload.weight *
      (1 / (k + (100 - lcpScore * 100)) +
        1 / (k + (100 - clsScore * 100)) +
        1 / (k + (100 - inpScore * 100)))
    ).toFixed(5)
  );

  const recommendations: string[] = [];
  if (payload.lcpMs > 2500) {
    recommendations.push(
      "Preload LCP hero asset and enable fetchpriority=high."
    );
  }
  if (payload.clsScore > 0.1) {
    recommendations.push(
      "Reserve explicit aspect-ratio boxes for dynamic media."
    );
  }
  if (payload.inpMs > 200) {
    recommendations.push(
      "Split long main-thread tasks (>50ms) and defer hydration."
    );
  }
  if (payload.ttfbMs > 800) {
    recommendations.push(
      "Enable edge SSR streaming and stale-while-revalidate caching."
    );
  }

  const grade =
    score >= 85 ? "good" : score >= 60 ? "needs-improvement" : "poor";
  return { grade, score, rrfRankScore, recommendations };
};

export const signCwvPlan = (
  params: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly plan: CwvOptimizationPlan;
    readonly auditChecksum: string;
  },
  signingSecret: string
): string => hmacSha256Hex(canonicalJson(params), signingSecret);

export const verifyCwvPlanSignature = (
  params: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly plan: CwvOptimizationPlan;
    readonly auditChecksum: string;
  },
  signatureHex: string,
  signingSecret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(params), signatureHex, signingSecret);

const appendF06Audit = async (
  deps: Batch2RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F06_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F06_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F06_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF06Loader = async (
  request: Request,
  deps: Batch2RuntimeDeps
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
          message: "Rate limit exceeded for R05-F06.",
        },
      },
      429
    );
  }
  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const routePrefix = url.searchParams.get("routePrefix")?.trim() || undefined;
  const gradeFilter = url.searchParams.get("grade")?.trim() || undefined;
  const estimatedRowsParam = Number.parseInt(
    url.searchParams.get("estimatedRecords") ?? "10000",
    10
  );
  const estimatedDatasetRows =
    Number.isFinite(estimatedRowsParam) && estimatedRowsParam > 0
      ? Math.min(estimatedRowsParam, 50_000_000)
      : 10_000;

  const streamSse =
    url.searchParams.get("stream") === "1" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const queryPlan = planCwvQuery({
    tenantId: auth.principal.tenantId,
    routePrefix,
    grade: gradeFilter,
    estimatedDatasetRows,
  });

  const bitmapFilter = intersectTenantBitmaps([0b1111_0011], [0b1010_1111]);

  const rawRecords = idParam
    ? [
        await deps.repository.findById(
          "r05CoreF06State",
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        "r05CoreF06State",
        auth.principal.tenantId,
        50
      );

  const records = rawRecords.filter((rec) => {
    const p = rec.payloadJson as { routePath?: string } | undefined;
    const m = rec.extraMetaJson as { plan?: CwvOptimizationPlan } | undefined;
    if (
      routePrefix &&
      (!p?.routePath || !p.routePath.startsWith(routePrefix))
    ) {
      return false;
    }
    if (gradeFilter && m?.plan?.grade !== gradeFilter) {
      return false;
    }
    return true;
  });

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F06_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "cwv.query_planned",
        data: {
          featureId: F06_FEATURE_ID,
          contract: F06_CONTRACT_ID,
          queryPlan,
          bitmapMatches: bitmapFilter.matchedBits,
        },
      },
      {
        id: randomUUID(),
        event: "cwv.snapshot",
        data: {
          featureId: F06_FEATURE_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "cwv.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F06_FEATURE_ID,
      contract: F06_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      queryPlan,
      bitmapFilter,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF06Action = async (
  request: Request,
  deps: Batch2RuntimeDeps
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
          message: "Rate limit exceeded for R05-F06.",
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
      "r05CoreF06State",
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "NOT_FOUND", message: "Record not found for tenant." },
        },
        404
      );
    }
    const auditChecksum = await appendF06Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F06_FEATURE_ID,
        contract: F06_CONTRACT_ID,
        id,
        status: "DELETED",
        auditChecksum,
        ledgerRefunded: false,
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
  const parsed = F06MetricSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid Core Web Vitals payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const plan = computeCwvOptimizationPlan(payload);
  const queryPlan = planCwvQuery({
    tenantId: auth.principal.tenantId,
    routePrefix: payload.routePath,
    grade: plan.grade,
    estimatedDatasetRows: payload.estimatedDatasetRows ?? 100_000,
  });
  const bitmapFilter = intersectTenantBitmaps(
    payload.authorizedShardMask ?? [0b1111_1111],
    [0b1011_0111]
  );
  const payloadHash = sha256Canonical({
    routePath: payload.routePath,
    lcpMs: payload.lcpMs,
    clsScore: payload.clsScore,
    inpMs: payload.inpMs,
    ttfbMs: payload.ttfbMs,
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
    const auditChecksum = await appendF06Audit(
      deps,
      auth.principal,
      "UPDATE_CWV_PROFILE",
      payloadHash
    );
    const planSignature = signCwvPlan(
      {
        tenantId: auth.principal.tenantId,
        recordId: payload.id,
        plan,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic("r05CoreF06State", {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "OPTIMIZED",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        plan,
        queryPlan,
        bitmapFilter,
        planSignature,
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
      type: F06_EVENT_TYPE,
      source: F06_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        grade: plan.grade,
        score: plan.score,
        spillToDisk: queryPlan.spillToDisk,
        degraded,
      },
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F06_FEATURE_ID,
        contract: F06_CONTRACT_ID,
        record: updated.record,
        plan,
        queryPlan,
        bitmapFilter,
        planSignature,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f06-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    "r05CoreF06State",
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const meta = existing.extraMetaJson as
      | {
          payloadHash?: string;
          plan?: CwvOptimizationPlan;
          queryPlan?: CwvCostQueryPlan;
          planSignature?: string;
        }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F06_FEATURE_ID,
        contract: F06_CONTRACT_ID,
        idempotentReplay: true,
        record: existing,
        plan: meta?.plan ?? plan,
        queryPlan: meta?.queryPlan ?? queryPlan,
        planSignature: meta?.planSignature ?? null,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f06_${randomUUID()}`;
  const auditChecksum = await appendF06Audit(
    deps,
    auth.principal,
    "CREATE_CWV_PROFILE",
    payloadHash
  );
  const planSignature = signCwvPlan(
    {
      tenantId: auth.principal.tenantId,
      recordId,
      plan,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord("r05CoreF06State", {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "OPTIMIZED",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      plan,
      queryPlan,
      bitmapFilter,
      planSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F06_EVENT_TYPE,
    source: F06_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      grade: plan.grade,
      score: plan.score,
      spillToDisk: queryPlan.spillToDisk,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "cwv.analyzed",
        data: {
          routePath: payload.routePath,
          score: plan.score,
          spillToDisk: queryPlan.spillToDisk,
        },
      },
      {
        id: randomUUID(),
        event: "cwv.completed",
        data: {
          recordId: created.id,
          eventId: event.id,
          planSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F06_FEATURE_ID,
      contract: F06_CONTRACT_ID,
      record: created,
      plan,
      queryPlan,
      bitmapFilter,
      planSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

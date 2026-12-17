import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  CWV_DEFAULT_PAGE_SIZE,
  CWV_EFFORT_LEVEL,
  CWV_ERROR_CODES,
  CWV_MEMORY_CEILING_BYTES,
  CWV_OPTIMIZER_CONTRACTS,
  CWV_RISK_LEVEL,
  CWV_RRF_K,
  CWV_STATE_STATUS,
  decodeCursor,
  encodeCursor,
  type CwvActionCandidate,
  type CwvEffortLevel,
  type CwvErrorCode,
  type CwvMetricSnapshot,
  type CwvOptimizationAction,
  type CwvOptimizeRequest,
  type CwvOptimizeResponse,
  type CwvPredicateFilter,
  type CwvRiskLevel,
  type CwvStatePageResponse,
  type CwvStateStatus,
  type PersistedF06StateRecord,
  type QueryPlanSummary,
} from "./core_web_vitals_optimizer_schema";

export class CwvOptimizerError extends Error {
  readonly code: CwvErrorCode;
  readonly status: number;

  constructor(code: CwvErrorCode, message: string, status: number) {
    super(message);
    this.name = "CwvOptimizerError";
    this.code = code;
    this.status = status;
  }
}

export interface CwvOptimizerServiceOptions {
  readonly memoryCeilingBytes?: number;
  readonly memoryUsageProvider?: () => number;
  readonly nowProvider?: () => Date;
  readonly rrfK?: number;
}

export interface CwvChecksumVerificationResult {
  readonly valid: boolean;
  readonly brokenIndex: number | null;
  readonly reason?: string;
}

const EFFORT_ORDER: Record<CwvEffortLevel, number> = {
  [CWV_EFFORT_LEVEL.LOW]: 1,
  [CWV_EFFORT_LEVEL.MEDIUM]: 2,
  [CWV_EFFORT_LEVEL.HIGH]: 3,
};

const RISK_ORDER: Record<CwvRiskLevel, number> = {
  [CWV_RISK_LEVEL.LOW]: 1,
  [CWV_RISK_LEVEL.MEDIUM]: 2,
  [CWV_RISK_LEVEL.HIGH]: 3,
};

export const DEFAULT_CWV_CANDIDATES: readonly CwvActionCandidate[] = [
  {
    actionId: "cwv-lcp-preload-hero",
    title: "Preload LCP hero media with fetchpriority=high",
    description:
      "Emit link rel=preload and high fetchpriority on the primary LCP image or video poster.",
    targetVital: "LCP",
    estimatedImpactScore: 95,
    estimatedEffortScore: 15,
    estimatedRiskScore: 10,
    effort: CWV_EFFORT_LEVEL.LOW,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 0,
    astTag: "ast.media.hero_image",
    designTokenRef: "tokens.media.hero.preload",
    estimatedSavingsMs: 620,
  },
  {
    actionId: "cwv-lcp-inline-critical-css",
    title: "Inline above-the-fold DTCG critical CSS",
    description:
      "Inline critical design-token CSS rules for first viewport and defer secondary stylesheets.",
    targetVital: "LCP",
    estimatedImpactScore: 86,
    estimatedEffortScore: 32,
    estimatedRiskScore: 22,
    effort: CWV_EFFORT_LEVEL.MEDIUM,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 1,
    astTag: "ast.style.critical_path",
    designTokenRef: "tokens.css.critical.inline",
    estimatedSavingsMs: 410,
  },
  {
    actionId: "cwv-inp-yield-long-tasks",
    title: "Chunk hydration and yield main-thread long tasks",
    description:
      "Split synchronous component hydration batches into <= 50ms scheduler yields to cut INP latency.",
    targetVital: "INP",
    estimatedImpactScore: 92,
    estimatedEffortScore: 40,
    estimatedRiskScore: 24,
    effort: CWV_EFFORT_LEVEL.MEDIUM,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 2,
    astTag: "ast.runtime.hydration_chunk",
    designTokenRef: "tokens.motion.interaction.budget",
    estimatedSavingsMs: 145,
  },
  {
    actionId: "cwv-inp-defer-third-party",
    title: "Defer non-essential third-party scripts off main thread",
    description:
      "Move analytics and marketing tags to idle scheduling or worker isolation.",
    targetVital: "INP",
    estimatedImpactScore: 84,
    estimatedEffortScore: 20,
    estimatedRiskScore: 18,
    effort: CWV_EFFORT_LEVEL.LOW,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 3,
    astTag: "ast.script.third_party",
    estimatedSavingsMs: 110,
  },
  {
    actionId: "cwv-cls-explicit-aspect-ratio",
    title: "Enforce explicit width/height and aspect-ratio on media",
    description:
      "Lock intrinsic media box dimensions from design tokens to eliminate layout shifts.",
    targetVital: "CLS",
    estimatedImpactScore: 90,
    estimatedEffortScore: 12,
    estimatedRiskScore: 8,
    effort: CWV_EFFORT_LEVEL.LOW,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 4,
    astTag: "ast.layout.aspect_box",
    designTokenRef: "tokens.layout.media.aspect_ratio",
    estimatedClsDelta: -0.14,
  },
  {
    actionId: "cwv-cls-font-metric-overrides",
    title: "Apply font-display swap with fallback metric overrides",
    description:
      "Generate size-adjust, ascent-override, and descent-override declarations for web fonts.",
    targetVital: "CLS",
    estimatedImpactScore: 79,
    estimatedEffortScore: 25,
    estimatedRiskScore: 14,
    effort: CWV_EFFORT_LEVEL.LOW,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 5,
    astTag: "ast.typography.font_face",
    designTokenRef: "tokens.typography.fallback_metrics",
    estimatedClsDelta: -0.07,
  },
  {
    actionId: "cwv-ttfb-edge-swr-cache",
    title: "Enable stale-while-revalidate edge HTML caching",
    description:
      "Serve cacheable document shells from edge PoPs with background revalidation.",
    targetVital: "TTFB",
    estimatedImpactScore: 88,
    estimatedEffortScore: 30,
    estimatedRiskScore: 28,
    effort: CWV_EFFORT_LEVEL.MEDIUM,
    risk: CWV_RISK_LEVEL.MEDIUM,
    permissionBit: 6,
    astTag: "ast.edge.cache_control",
    estimatedSavingsMs: 340,
  },
  {
    actionId: "cwv-fcp-preconnect-origins",
    title: "Emit preconnect hints for critical font and asset origins",
    description:
      "Warm TLS and DNS handshakes early for critical CDN and font origins.",
    targetVital: "FCP",
    estimatedImpactScore: 76,
    estimatedEffortScore: 10,
    estimatedRiskScore: 6,
    effort: CWV_EFFORT_LEVEL.LOW,
    risk: CWV_RISK_LEVEL.LOW,
    permissionBit: 7,
    astTag: "ast.head.resource_hints",
    designTokenRef: "tokens.network.preconnect",
    estimatedSavingsMs: 190,
  },
];

export const toPermissionBitmap = (words?: readonly number[]): Uint32Array => {
  if (words === undefined || words.length === 0) {
    return new Uint32Array([0xffffffff, 0xffffffff]);
  }
  const result = new Uint32Array(words.length);
  for (let i = 0; i < words.length; i += 1) {
    result[i] = words[i] >>> 0;
  }
  return result;
};

export const intersectPermissionBitmaps = (
  tenantBitmap: Uint32Array,
  resourceBitmap: Uint32Array
): Uint32Array => {
  const length = Math.min(tenantBitmap.length, resourceBitmap.length);
  const intersected = new Uint32Array(length);
  for (let i = 0; i < length; i += 1) {
    intersected[i] = (tenantBitmap[i] & resourceBitmap[i]) >>> 0;
  }
  return intersected;
};

export const hasPermissionBit = (
  bitmap: Uint32Array,
  bitIndex: number
): boolean => {
  if (bitIndex < 0) {
    return false;
  }
  const wordIndex = Math.floor(bitIndex / 32);
  if (wordIndex >= bitmap.length) {
    return false;
  }
  const bitOffset = bitIndex % 32;
  return ((bitmap[wordIndex] >>> bitOffset) & 1) === 1;
};

export const computeStateAuditChecksum = (params: {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: CwvStateStatus;
  readonly payload_json: string;
  readonly previous_checksum: string | null;
}): string => {
  const canonical = JSON.stringify({
    id: params.id,
    tenant_id: params.tenant_id,
    idempotency_key: params.idempotency_key,
    status: params.status,
    payload_json: params.payload_json,
    previous_checksum: params.previous_checksum,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
};

export const verifyStateChecksumChain = (
  records: readonly PersistedF06StateRecord[]
): CwvChecksumVerificationResult => {
  let expectedPrevious: string | null = null;
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i];
    if (record.previous_checksum !== expectedPrevious) {
      return {
        valid: false,
        brokenIndex: i,
        reason: `Broken previous_checksum link at index ${i}.`,
      };
    }
    const recomputed = computeStateAuditChecksum({
      id: record.id,
      tenant_id: record.tenant_id,
      idempotency_key: record.idempotency_key,
      status: record.status,
      payload_json: record.payload_json,
      previous_checksum: record.previous_checksum,
    });
    if (recomputed !== record.audit_checksum) {
      return {
        valid: false,
        brokenIndex: i,
        reason: `Checksum mismatch at index ${i}.`,
      };
    }
    expectedPrevious = record.audit_checksum;
  }
  return { valid: true, brokenIndex: null };
};

const computeVitalUrgencyMultiplier = (
  snapshot: CwvMetricSnapshot,
  vital: CwvActionCandidate["targetVital"]
): number => {
  if (vital === "LCP") {
    return snapshot.lcpMs > 4000 ? 1.35 : snapshot.lcpMs > 2500 ? 1.15 : 1.0;
  }
  if (vital === "INP") {
    return snapshot.inpMs > 500 ? 1.35 : snapshot.inpMs > 200 ? 1.15 : 1.0;
  }
  if (vital === "CLS") {
    return snapshot.clsScore > 0.25
      ? 1.35
      : snapshot.clsScore > 0.1
        ? 1.15
        : 1.0;
  }
  if (vital === "TTFB") {
    return snapshot.ttfbMs > 1800 ? 1.3 : snapshot.ttfbMs > 800 ? 1.12 : 1.0;
  }
  return snapshot.fcpMs > 3000 ? 1.25 : snapshot.fcpMs > 1800 ? 1.1 : 1.0;
};

export const applyPredicatePushdown = (
  candidates: readonly CwvActionCandidate[],
  filter?: CwvPredicateFilter
): {
  readonly filtered: readonly CwvActionCandidate[];
  readonly pushedPredicates: readonly string[];
} => {
  if (filter === undefined) {
    return { filtered: candidates, pushedPredicates: [] };
  }

  const pushedPredicates: string[] = [];
  const vitalSet =
    filter.targetVitals !== undefined && filter.targetVitals.length > 0
      ? new Set(filter.targetVitals)
      : null;

  if (vitalSet !== null) {
    pushedPredicates.push(`targetVital IN (${filter.targetVitals?.join(",")})`);
  }
  if (filter.maxRisk !== undefined) {
    pushedPredicates.push(`risk <= ${filter.maxRisk}`);
  }
  if (filter.maxEffort !== undefined) {
    pushedPredicates.push(`effort <= ${filter.maxEffort}`);
  }
  if (filter.minImpactScore !== undefined) {
    pushedPredicates.push(`estimatedImpactScore >= ${filter.minImpactScore}`);
  }
  if (filter.astTagPrefix !== undefined && filter.astTagPrefix.length > 0) {
    pushedPredicates.push(`astTag PREFIX "${filter.astTagPrefix}"`);
  }

  const filtered: CwvActionCandidate[] = [];
  for (const candidate of candidates) {
    if (vitalSet !== null && !vitalSet.has(candidate.targetVital)) {
      continue;
    }
    if (
      filter.maxRisk !== undefined &&
      RISK_ORDER[candidate.risk] > RISK_ORDER[filter.maxRisk]
    ) {
      continue;
    }
    if (
      filter.maxEffort !== undefined &&
      EFFORT_ORDER[candidate.effort] > EFFORT_ORDER[filter.maxEffort]
    ) {
      continue;
    }
    if (
      filter.minImpactScore !== undefined &&
      candidate.estimatedImpactScore < filter.minImpactScore
    ) {
      continue;
    }
    if (
      filter.astTagPrefix !== undefined &&
      filter.astTagPrefix.length > 0 &&
      (candidate.astTag === undefined ||
        !candidate.astTag.startsWith(filter.astTagPrefix))
    ) {
      continue;
    }
    filtered.push(candidate);
  }

  return { filtered, pushedPredicates };
};

export const rankActionsWithRrf = (
  candidates: readonly CwvActionCandidate[],
  snapshot: CwvMetricSnapshot,
  rrfK: number = CWV_RRF_K,
  pushedDown: boolean = false
): readonly CwvOptimizationAction[] => {
  if (candidates.length === 0) {
    return [];
  }

  const impactSorted = [...candidates].sort((a, b) => {
    const scoreA =
      a.estimatedImpactScore *
      computeVitalUrgencyMultiplier(snapshot, a.targetVital);
    const scoreB =
      b.estimatedImpactScore *
      computeVitalUrgencyMultiplier(snapshot, b.targetVital);
    if (scoreB !== scoreA) {
      return scoreB - scoreA;
    }
    return a.actionId.localeCompare(b.actionId);
  });

  const effortSorted = [...candidates].sort((a, b) => {
    if (a.estimatedEffortScore !== b.estimatedEffortScore) {
      return a.estimatedEffortScore - b.estimatedEffortScore;
    }
    return a.actionId.localeCompare(b.actionId);
  });

  const riskSorted = [...candidates].sort((a, b) => {
    if (a.estimatedRiskScore !== b.estimatedRiskScore) {
      return a.estimatedRiskScore - b.estimatedRiskScore;
    }
    return a.actionId.localeCompare(b.actionId);
  });

  const impactRanks = new Map<string, number>();
  const effortRanks = new Map<string, number>();
  const riskRanks = new Map<string, number>();

  for (let i = 0; i < impactSorted.length; i += 1) {
    impactRanks.set(impactSorted[i].actionId, i + 1);
    effortRanks.set(effortSorted[i].actionId, i + 1);
    riskRanks.set(riskSorted[i].actionId, i + 1);
  }

  const ranked: CwvOptimizationAction[] = candidates.map((candidate) => {
    const impactRank = impactRanks.get(candidate.actionId) ?? candidates.length;
    const effortRank = effortRanks.get(candidate.actionId) ?? candidates.length;
    const riskRank = riskRanks.get(candidate.actionId) ?? candidates.length;
    const rawRrf =
      1 / (rrfK + impactRank) + 1 / (rrfK + effortRank) + 1 / (rrfK + riskRank);
    const rrfScore = Number(rawRrf.toFixed(10));
    return {
      ...candidate,
      rrfScore,
      impactRank,
      effortRank,
      riskRank,
      pushedDown,
    };
  });

  ranked.sort((a, b) => {
    if (b.rrfScore !== a.rrfScore) {
      return b.rrfScore - a.rrfScore;
    }
    return a.actionId.localeCompare(b.actionId);
  });

  return ranked;
};

export interface CwvOptimizerService {
  readonly optimize: (
    request: CwvOptimizeRequest,
    idempotencyKey: string,
    options?: { readonly forceOfflineFallback?: boolean }
  ) => Promise<CwvOptimizeResponse>;
  readonly runOfflineFallbackPlan: (
    request: CwvOptimizeRequest,
    idempotencyKey: string
  ) => CwvOptimizeResponse;
  readonly getStateById: (
    tenantId: string,
    stateId: string
  ) => PersistedF06StateRecord;
  readonly getStateHistory: (
    tenantId: string,
    stateId: string
  ) => readonly PersistedF06StateRecord[];
  readonly listTenantStates: (
    tenantId: string,
    cursor?: string,
    limit?: number
  ) => CwvStatePageResponse;
}

export const createCwvOptimizerService = (
  options: CwvOptimizerServiceOptions = {}
): CwvOptimizerService => {
  const memoryCeilingBytes =
    options.memoryCeilingBytes ?? CWV_MEMORY_CEILING_BYTES;
  const memoryUsageProvider =
    options.memoryUsageProvider ?? (() => process.memoryUsage().rss);
  const nowProvider = options.nowProvider ?? (() => new Date());
  const rrfK = options.rrfK ?? CWV_RRF_K;

  const stateById = new Map<string, PersistedF06StateRecord>();
  const historyByStateId = new Map<string, PersistedF06StateRecord[]>();
  const tenantStateOrder = new Map<string, string[]>();
  const idempotencyResults = new Map<string, CwvOptimizeResponse>();
  const inFlightLocks = new Map<string, Promise<CwvOptimizeResponse>>();

  const assertMemoryCeiling = (): number => {
    const rssBytes = memoryUsageProvider();
    if (rssBytes > memoryCeilingBytes) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.MEMORY_CEILING_EXCEEDED,
        `Memory usage (${rssBytes} bytes) exceeded hard ceiling (${memoryCeilingBytes} bytes).`,
        503
      );
    }
    return rssBytes;
  };

  const appendStateTransition = (params: {
    readonly stateId: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: CwvStateStatus;
    readonly payload: unknown;
  }): PersistedF06StateRecord => {
    const existingHistory = historyByStateId.get(params.stateId) ?? [];
    const previousRecord =
      existingHistory.length > 0
        ? existingHistory[existingHistory.length - 1]
        : null;
    const nowIso = nowProvider().toISOString();
    const createdAt = previousRecord ? previousRecord.created_at : nowIso;
    const payloadJson = JSON.stringify(params.payload);
    const previousChecksum = previousRecord
      ? previousRecord.audit_checksum
      : null;

    const auditChecksum = computeStateAuditChecksum({
      id: params.stateId,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: payloadJson,
      previous_checksum: previousChecksum,
    });

    const record: PersistedF06StateRecord = {
      id: params.stateId,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: payloadJson,
      audit_checksum: auditChecksum,
      previous_checksum: previousChecksum,
      created_at: createdAt,
      updated_at: nowIso,
    };

    const nextHistory = [...existingHistory, record];
    historyByStateId.set(params.stateId, nextHistory);
    stateById.set(params.stateId, record);

    const tenantList = tenantStateOrder.get(params.tenantId) ?? [];
    if (!tenantList.includes(params.stateId)) {
      tenantStateOrder.set(params.tenantId, [...tenantList, params.stateId]);
    }

    return record;
  };

  const executePlanSync = (
    request: CwvOptimizeRequest,
    idempotencyKey: string,
    plannerMode: "cost_based_primary" | "deterministic_offline_fallback"
  ): CwvOptimizeResponse => {
    const startMs = performance.now();
    const memoryBefore = assertMemoryCeiling();

    const stateId = createHash("sha256")
      .update(`${request.tenantId}::${request.projectId}::${idempotencyKey}`)
      .digest("hex")
      .slice(0, 24);
    const planId = `plan_${stateId.slice(0, 12)}`;

    appendStateTransition({
      stateId,
      tenantId: request.tenantId,
      idempotencyKey,
      status: CWV_STATE_STATUS.QUEUED,
      payload: {
        projectId: request.projectId,
        routePath: request.snapshot.routePath,
        plannerMode,
      },
    });

    const sourceCandidates =
      request.candidates !== undefined && request.candidates.length > 0
        ? request.candidates
        : DEFAULT_CWV_CANDIDATES;

    const { filtered: pushedCandidates, pushedPredicates } =
      applyPredicatePushdown(sourceCandidates, request.filter);

    const tenantBitmap = toPermissionBitmap(request.tenantPermissionBitmap);
    const resourceBitmap = toPermissionBitmap(request.resourcePermissionBitmap);
    const effectiveBitmap = intersectPermissionBitmaps(
      tenantBitmap,
      resourceBitmap
    );

    const permittedCandidates = pushedCandidates.filter((candidate) =>
      hasPermissionBit(effectiveBitmap, candidate.permissionBit)
    );

    appendStateTransition({
      stateId,
      tenantId: request.tenantId,
      idempotencyKey,
      status: CWV_STATE_STATUS.PLANNING,
      payload: {
        planId,
        totalCandidates: sourceCandidates.length,
        afterPredicatePushdown: pushedCandidates.length,
        afterPermissionBitmap: permittedCandidates.length,
      },
    });

    const rankedActions = rankActionsWithRrf(
      permittedCandidates,
      request.snapshot,
      rrfK,
      pushedPredicates.length > 0
    );

    const memoryAfter = assertMemoryCeiling();
    const memoryUsedBytes = Math.max(memoryBefore, memoryAfter);
    const executionTimeMs = Number((performance.now() - startMs).toFixed(3));
    const estimatedCostUnits = Number(
      (
        sourceCandidates.length * 0.25 +
        pushedCandidates.length * 0.5 +
        permittedCandidates.length * 1.15
      ).toFixed(2)
    );

    const limit = request.limit ?? CWV_DEFAULT_PAGE_SIZE;
    let offset = 0;
    if (request.cursor !== undefined) {
      const decoded = decodeCursor(request.cursor);
      if (!decoded.ok) {
        throw new CwvOptimizerError(
          decoded.code,
          decoded.message,
          decoded.status
        );
      }
      if (decoded.value.tenantId !== request.tenantId) {
        throw new CwvOptimizerError(
          CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Cross-tenant cursor access is forbidden.",
          403
        );
      }
      offset = decoded.value.offset;
    }

    const pageActions = rankedActions.slice(offset, offset + limit);
    const finalStatus =
      plannerMode === "deterministic_offline_fallback"
        ? CWV_STATE_STATUS.FALLBACK_OPTIMIZED
        : CWV_STATE_STATUS.OPTIMIZED;

    const queryPlan: QueryPlanSummary = {
      planId,
      plannerMode,
      rrfK,
      totalCandidates: sourceCandidates.length,
      afterPredicatePushdown: pushedCandidates.length,
      afterPermissionBitmap: permittedCandidates.length,
      estimatedCostUnits,
      pushedPredicates,
      executionTimeMs,
      memoryUsedBytes,
      memoryCeilingBytes,
    };

    const finalRecord = appendStateTransition({
      stateId,
      tenantId: request.tenantId,
      idempotencyKey,
      status: finalStatus,
      payload: {
        queryPlan,
        totalMatched: rankedActions.length,
        topActionIds: rankedActions.slice(0, 5).map((item) => item.actionId),
      },
    });

    const nextOffset = offset + pageActions.length;
    const nextCursor =
      nextOffset < rankedActions.length
        ? encodeCursor({
            offset: nextOffset,
            planId,
            tenantId: request.tenantId,
            checksumPrefix: finalRecord.audit_checksum.slice(0, 12),
          })
        : null;

    return {
      stateId,
      tenantId: request.tenantId,
      idempotencyKey,
      deduplicated: false,
      status: finalStatus,
      auditChecksum: finalRecord.audit_checksum,
      queryPlan,
      actions: pageActions,
      nextCursor,
      totalMatched: rankedActions.length,
      contracts: CWV_OPTIMIZER_CONTRACTS,
    };
  };

  const runOfflineFallbackPlan = (
    request: CwvOptimizeRequest,
    idempotencyKey: string
  ): CwvOptimizeResponse => {
    const compositeKey = `${request.tenantId}::${idempotencyKey}::${request.cursor ?? "start"}::${request.limit ?? CWV_DEFAULT_PAGE_SIZE}`;
    const cached = idempotencyResults.get(compositeKey);
    if (cached !== undefined) {
      return {
        ...cached,
        deduplicated: true,
      };
    }

    const response = executePlanSync(
      request,
      idempotencyKey,
      "deterministic_offline_fallback"
    );
    idempotencyResults.set(compositeKey, response);
    return response;
  };

  const optimize = async (
    request: CwvOptimizeRequest,
    idempotencyKey: string,
    optimizeOptions?: { readonly forceOfflineFallback?: boolean }
  ): Promise<CwvOptimizeResponse> => {
    const compositeKey = `${request.tenantId}::${idempotencyKey}::${request.cursor ?? "start"}::${request.limit ?? CWV_DEFAULT_PAGE_SIZE}`;
    const existing = idempotencyResults.get(compositeKey);
    if (existing !== undefined) {
      return {
        ...existing,
        deduplicated: true,
      };
    }

    const inFlight = inFlightLocks.get(compositeKey);
    if (inFlight !== undefined) {
      const shared = await inFlight;
      return {
        ...shared,
        deduplicated: true,
      };
    }

    const plannerMode = optimizeOptions?.forceOfflineFallback
      ? "deterministic_offline_fallback"
      : "cost_based_primary";

    const workPromise = Promise.resolve().then(() => {
      const result = executePlanSync(request, idempotencyKey, plannerMode);
      idempotencyResults.set(compositeKey, result);
      return result;
    });

    inFlightLocks.set(compositeKey, workPromise);
    try {
      return await workPromise;
    } finally {
      inFlightLocks.delete(compositeKey);
    }
  };

  const getStateById = (
    tenantId: string,
    stateId: string
  ): PersistedF06StateRecord => {
    const record = stateById.get(stateId);
    if (record === undefined) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.RESOURCE_NOT_FOUND,
        `Optimization state ${stateId} not found.`,
        404
      );
    }
    if (record.tenant_id !== tenantId) {
      throw new CwvOptimizerError(
        CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        "Cross-tenant access to optimization state is forbidden.",
        403
      );
    }
    return record;
  };

  const getStateHistory = (
    tenantId: string,
    stateId: string
  ): readonly PersistedF06StateRecord[] => {
    const record = getStateById(tenantId, stateId);
    return historyByStateId.get(record.id) ?? [record];
  };

  const listTenantStates = (
    tenantId: string,
    cursor?: string,
    limit: number = CWV_DEFAULT_PAGE_SIZE
  ): CwvStatePageResponse => {
    const ids = tenantStateOrder.get(tenantId) ?? [];
    let offset = 0;

    if (cursor !== undefined) {
      const decoded = decodeCursor(cursor);
      if (!decoded.ok) {
        throw new CwvOptimizerError(
          decoded.code,
          decoded.message,
          decoded.status
        );
      }
      if (decoded.value.tenantId !== tenantId) {
        throw new CwvOptimizerError(
          CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Cursor tenant does not match authenticated tenant.",
          403
        );
      }
      offset = decoded.value.offset;
    }

    const boundedLimit = Math.max(1, Math.min(limit, 100));
    const sliceIds = ids.slice(offset, offset + boundedLimit);
    const items: PersistedF06StateRecord[] = [];
    for (const id of sliceIds) {
      const record = stateById.get(id);
      if (record !== undefined && record.tenant_id === tenantId) {
        items.push(record);
      }
    }

    const nextOffset = offset + items.length;
    const lastChecksum =
      items.length > 0
        ? items[items.length - 1].audit_checksum.slice(0, 12)
        : "";
    const nextCursor =
      nextOffset < ids.length
        ? encodeCursor({
            offset: nextOffset,
            planId: "state_list",
            tenantId,
            checksumPrefix: lastChecksum,
          })
        : null;

    return {
      tenantId,
      items,
      nextCursor,
      totalCount: ids.length,
    };
  };

  return {
    optimize,
    runOfflineFallbackPlan,
    getStateById,
    getStateHistory,
    listTenantStates,
  };
};

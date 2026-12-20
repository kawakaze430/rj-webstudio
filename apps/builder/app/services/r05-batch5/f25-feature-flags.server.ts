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

export const F25_FEATURE_ID = "R05-F25" as const;
export const F25_CONTRACT_ID = "contracts.telemetry.otel.v1" as const;
export const F25_MODEL_KEY = "r05ExperimentAssignmentsF25" as const;
export const F25_EVENT_TYPE =
  "com.atelier.r05.r16_feature_flags_controlled_rollout_sdk.v1" as const;
export const F25_ROUTE_SOURCE = "/api/v2/feature-flags" as const;

const INVALID_VARIANT_WEIGHTS_CODE = "INVALID_VARIANT_WEIGHTS" as const;

export const f25FlagVariantSchema = z.object({
  key: z.string().min(1).max(80),
  weight: z.number().min(0).max(100),
});

export const f25PrerequisiteEdgeSchema = z.object({
  from: z.string().min(1).max(80),
  to: z.string().min(1).max(80),
});

export const f25FlagRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  flagKey: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z][a-z0-9._-]*$/),
  subjectKey: z.string().min(1).max(120),
  rolloutPercentage: z.number().min(0).max(100),
  variants: z
    .array(f25FlagVariantSchema)
    .min(2)
    .max(8)
    .refine(
      (items) => {
        const totalWeight = items.reduce((sum, item) => sum + item.weight, 0);
        return Math.abs(totalWeight - 100) < 1e-6;
      },
      { message: INVALID_VARIANT_WEIGHTS_CODE }
    ),
  prerequisiteEdges: z.array(f25PrerequisiteEdgeSchema).optional(),
  killSwitchEnabled: z.boolean().default(false),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F25FlagVariant = z.infer<typeof f25FlagVariantSchema>;
export type F25PrerequisiteEdge = z.infer<typeof f25PrerequisiteEdgeSchema>;
export type F25FlagRequest = z.infer<typeof f25FlagRequestSchema>;

export interface StickyBucketCyclicResult {
  readonly ok: false;
  readonly reason: "CYCLIC_FLAG_PREREQUISITES";
  readonly cycleNodes: readonly string[];
  readonly evalMs: number;
  readonly slaWithinBudget: boolean;
}

export interface StickyBucketEvaluatedResult {
  readonly ok: true;
  readonly tenantId: string;
  readonly flagKey: string;
  readonly subjectKey: string;
  readonly bucketBps: number;
  readonly rolloutPercentage: number;
  readonly killSwitchEnabled: boolean;
  readonly enabled: boolean;
  readonly variant: string | null;
  readonly reason: "KILL_SWITCH_ACTIVE" | "ROLLOUT_MATCH" | "OUTSIDE_ROLLOUT";
  readonly prerequisiteOrder: readonly string[];
  readonly digestPrefix: string;
  readonly evalMs: number;
  readonly slaWithinBudget: boolean;
}

export type StickyBucketEvaluation =
  | StickyBucketCyclicResult
  | StickyBucketEvaluatedResult;

export interface F25FlagBundle {
  readonly featureId: typeof F25_FEATURE_ID;
  readonly contract: typeof F25_CONTRACT_ID;
  readonly tenantId: string;
  readonly recordId: string;
  readonly flagKey: string;
  readonly subjectKey: string;
  readonly bucketBps: number;
  readonly rolloutPercentage: number;
  readonly killSwitchEnabled: boolean;
  readonly enabled: boolean;
  readonly variant: string | null;
  readonly auditChecksum: string;
}

/**
 * Deterministic SHA-256 sticky bucketing and Kahn DAG prerequisite validation.
 * Derives a 0..9999 basis-point bucket for (tenantId, flagKey, subjectKey)
 * within the < 2ms local SDK flag evaluation SLA.
 */
export const evaluateStickyBucket = (
  tenantId: string,
  flagKey: string,
  subjectKey: string,
  rolloutPercentage: number,
  variants: readonly F25FlagVariant[],
  killSwitchEnabled: boolean,
  prerequisiteEdges?: readonly F25PrerequisiteEdge[]
): StickyBucketEvaluation => {
  const startMs = performance.now();
  const edges = prerequisiteEdges ?? [];
  const dagCheck = validateDagKahn([flagKey], edges);
  if (!dagCheck.acyclic) {
    const evalMs = measureServerMs(startMs);
    return {
      ok: false,
      reason: "CYCLIC_FLAG_PREREQUISITES",
      cycleNodes: dagCheck.cycleNodes,
      evalMs,
      slaWithinBudget: evalMs < 2,
    };
  }

  const digestHex = sha256Canonical({
    tenantId,
    flagKey,
    subjectKey,
  });
  const bucketUint32 = Number.parseInt(digestHex.slice(0, 8), 16);
  const bucketBps = bucketUint32 % 10_000;
  const rolloutThresholdBps = Math.round(rolloutPercentage * 100);
  const inRollout = !killSwitchEnabled && bucketBps < rolloutThresholdBps;

  let selectedVariant: string | null = null;
  if (inRollout && variants.length > 0) {
    const variantUint32 = Number.parseInt(digestHex.slice(8, 16), 16);
    const variantBps = variantUint32 % 10_000;
    let cumulativeBps = 0;
    selectedVariant = variants[variants.length - 1]?.key ?? null;
    for (const candidate of variants) {
      cumulativeBps += Math.round(candidate.weight * 100);
      if (variantBps < cumulativeBps) {
        selectedVariant = candidate.key;
        break;
      }
    }
  }

  const evalMs = measureServerMs(startMs);
  const reason: StickyBucketEvaluatedResult["reason"] = killSwitchEnabled
    ? "KILL_SWITCH_ACTIVE"
    : inRollout
      ? "ROLLOUT_MATCH"
      : "OUTSIDE_ROLLOUT";

  return {
    ok: true,
    tenantId,
    flagKey,
    subjectKey,
    bucketBps,
    rolloutPercentage,
    killSwitchEnabled,
    enabled: inRollout,
    variant: selectedVariant,
    reason,
    prerequisiteOrder: dagCheck.order,
    digestPrefix: digestHex.slice(0, 16),
    evalMs,
    slaWithinBudget: evalMs < 2,
  };
};

export const signFlagBundle = (bundle: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(bundle), secret);

export const verifyFlagBundle = (
  bundle: unknown,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(bundle), signatureHex, secret);

const appendF25Audit = async (
  deps: Batch5RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F25_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F25_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F25_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF25Loader = async (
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
          message: "Rate limit exceeded for R05-F25.",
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

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  const circuitState = circuitOpen ? "OPEN" : "CLOSED";
  const degraded = circuitOpen;

  const records = idParam
    ? [
        await deps.repository.findById(
          F25_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F25_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Feature flag assignment record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F25_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "flags.snapshot",
        data: {
          featureId: F25_FEATURE_ID,
          contract: F25_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState,
          degraded,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "flags.complete",
        data: {
          status: degraded ? "degraded" : "ok",
          ledgerCount: ledger.length,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F25_FEATURE_ID,
      contract: F25_CONTRACT_ID,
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

export const handleF25Action = async (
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
          message: "Rate limit exceeded for R05-F25.",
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
      F25_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Feature flag assignment not found for tenant.",
          },
        },
        404
      );
    }
    const auditChecksum = await appendF25Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F25_FEATURE_ID,
        contract: F25_CONTRACT_ID,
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

  const parsed = f25FlagRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    const hasWeightError = parsed.error.issues.some(
      (issue) => issue.message === INVALID_VARIANT_WEIGHTS_CODE
    );
    if (hasWeightError) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: INVALID_VARIANT_WEIGHTS_CODE,
            message: "Variant weights must sum to 100.",
            issues: parsed.error.issues,
          },
        },
        400
      );
    }
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid Feature Flags & Controlled Rollout SDK payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const evaluation = evaluateStickyBucket(
    auth.principal.tenantId,
    payload.flagKey,
    payload.subjectKey,
    payload.rolloutPercentage,
    payload.variants,
    payload.killSwitchEnabled,
    payload.prerequisiteEdges
  );
  if (!evaluation.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CYCLIC_FLAG_PREREQUISITES",
          message: "Flag prerequisite graph contains a cycle.",
          cycleNodes: evaluation.cycleNodes,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    flagKey: payload.flagKey,
    subjectKey: payload.subjectKey,
    rolloutPercentage: payload.rolloutPercentage,
    variants: payload.variants,
    prerequisiteEdges: payload.prerequisiteEdges ?? [],
    killSwitchEnabled: payload.killSwitchEnabled,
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
  const circuitState = deps.circuitBreaker.isOpen(auth.principal.tenantId)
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
    const auditChecksum = await appendF25Audit(
      deps,
      auth.principal,
      "UPDATE_FEATURE_FLAG",
      payloadHash
    );
    const flagBundle: F25FlagBundle = {
      featureId: F25_FEATURE_ID,
      contract: F25_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      recordId: payload.id,
      flagKey: payload.flagKey,
      subjectKey: payload.subjectKey,
      bucketBps: evaluation.bucketBps,
      rolloutPercentage: payload.rolloutPercentage,
      killSwitchEnabled: payload.killSwitchEnabled,
      enabled: evaluation.enabled,
      variant: evaluation.variant,
      auditChecksum,
    };
    const bundleSignature = signFlagBundle(flagBundle, deps.encryptionSecret);
    const updated = await deps.repository.updateOptimistic(F25_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        evaluation,
        flagBundle,
        bundleSignature,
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
      type: F25_EVENT_TYPE,
      source: F25_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        flagKey: payload.flagKey,
        subjectKey: payload.subjectKey,
        bucketBps: evaluation.bucketBps,
        variant: evaluation.variant,
        enabled: evaluation.enabled,
        degraded,
      },
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F25_FEATURE_ID,
        contract: F25_CONTRACT_ID,
        record: updated.record,
        evaluation,
        flagBundle,
        bundleSignature,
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
    `f25-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F25_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const meta = existing.extraMetaJson as
      | {
          payloadHash?: string;
          evaluation?: StickyBucketEvaluatedResult;
          flagBundle?: F25FlagBundle;
          bundleSignature?: string;
        }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key reused with different feature flag payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F25_FEATURE_ID,
        contract: F25_CONTRACT_ID,
        replayed: true,
        idempotentReplay: true,
        record: existing,
        evaluation: meta?.evaluation ?? evaluation,
        flagBundle: meta?.flagBundle ?? null,
        bundleSignature: meta?.bundleSignature ?? null,
        circuitState,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f25_${randomUUID()}`;
  const auditChecksum = await appendF25Audit(
    deps,
    auth.principal,
    "CREATE_FEATURE_FLAG",
    payloadHash
  );
  const flagBundle: F25FlagBundle = {
    featureId: F25_FEATURE_ID,
    contract: F25_CONTRACT_ID,
    tenantId: auth.principal.tenantId,
    recordId,
    flagKey: payload.flagKey,
    subjectKey: payload.subjectKey,
    bucketBps: evaluation.bucketBps,
    rolloutPercentage: payload.rolloutPercentage,
    killSwitchEnabled: payload.killSwitchEnabled,
    enabled: evaluation.enabled,
    variant: evaluation.variant,
    auditChecksum,
  };
  const bundleSignature = signFlagBundle(flagBundle, deps.encryptionSecret);
  const created = await deps.repository.createRecord(F25_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      evaluation,
      flagBundle,
      bundleSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F25_EVENT_TYPE,
    source: F25_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      flagKey: payload.flagKey,
      subjectKey: payload.subjectKey,
      bucketBps: evaluation.bucketBps,
      variant: evaluation.variant,
      enabled: evaluation.enabled,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "flags.evaluated",
        data: {
          recordId: created.id,
          flagKey: payload.flagKey,
          bucketBps: evaluation.bucketBps,
          variant: evaluation.variant,
          evalMs: evaluation.evalMs,
          slaWithinBudget: evaluation.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "flags.completed",
        data: {
          eventId: event.id,
          bundleSignature,
          circuitState,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F25_FEATURE_ID,
      contract: F25_CONTRACT_ID,
      replayed: false,
      record: created,
      evaluation,
      flagBundle,
      bundleSignature,
      circuitState,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

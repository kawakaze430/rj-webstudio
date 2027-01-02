import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  validateDagKahn,
  verifyHmacConstantTime,
  type CloudEventEnvelope,
  type SseProgressEvent,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch2FeatureKey } from "./prisma-repositories.server";
import type { Batch2RuntimeDeps } from "./runtime-composition.server";

export const F09_FEATURE_ID = "R05-F09" as const;
export const F09_MODEL_KEY: Batch2FeatureKey = "r05ReliabilityIncidentsF09";
export const F09_CONTRACT_ID = "contracts.auth.rebac.grpc.v1" as const;
export const F09_EVENT_TYPE =
  "com.atelier.r05.r22_authzed_rebac_tenant_isolation.v1" as const;
export const F09_EVENT_SOURCE = "/api/v2/rebac-isolation" as const;

const rebacHierarchyEdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
});

export const rebacTupleSchema = z.object({
  resourceType: z.string().trim().min(1).max(64),
  resourceId: z.string().trim().min(1).max(160),
  relation: z.string().trim().min(1).max(64),
  subjectType: z.string().trim().min(1).max(64).default("user"),
  subjectId: z.string().trim().min(1).max(160),
});

export const f09RebacRequestSchema = z.object({
  contract: z.literal(F09_CONTRACT_ID).optional().default(F09_CONTRACT_ID),
  resourceType: z.string().trim().min(1).max(64),
  resourceId: z.string().trim().min(1).max(160),
  relation: z.string().trim().min(1).max(64),
  subjectType: z.string().trim().min(1).max(64).default("user"),
  subjectId: z.string().trim().min(1).max(160),
  permissionCheck: z.string().trim().min(1).max(64),
  zedToken: z.string().trim().min(1).max(256).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
  idempotencyKey: z.string().trim().min(1).max(160).optional(),
  incidentSeverity: z
    .enum(["info", "low", "medium", "high", "critical"])
    .optional(),
  caveatContext: z.record(z.string(), z.unknown()).optional(),
  tuples: z.array(rebacTupleSchema).max(50).optional(),
  hierarchyEdges: z.array(rebacHierarchyEdgeSchema).max(64).optional(),
});

export const f09RebacUpdateSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  resourceType: z.string().trim().min(1).max(64).optional(),
  resourceId: z.string().trim().min(1).max(160).optional(),
  relation: z.string().trim().min(1).max(64).optional(),
  subjectType: z.string().trim().min(1).max(64).optional(),
  subjectId: z.string().trim().min(1).max(160).optional(),
  permissionCheck: z.string().trim().min(1).max(64).optional(),
  zedToken: z.string().trim().min(1).max(256).optional(),
  expectedVersion: z.number().int().positive(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
  incidentSeverity: z
    .enum(["info", "low", "medium", "high", "critical"])
    .optional(),
  caveatContext: z.record(z.string(), z.unknown()).optional(),
  tuples: z.array(rebacTupleSchema).max(50).optional(),
  hierarchyEdges: z.array(rebacHierarchyEdgeSchema).max(64).optional(),
});

export type F09RebacRequestInput = z.infer<typeof f09RebacRequestSchema>;
export type F09RebacUpdateInput = z.infer<typeof f09RebacUpdateSchema>;

export interface RebacEvaluationInput {
  readonly tenantId: string;
  readonly principalRoles: readonly R05Role[];
  readonly resourceType: string;
  readonly resourceId: string;
  readonly relation: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly permissionCheck: string;
  readonly zedToken?: string;
  readonly degradedFallback?: boolean;
}

export type RebacDecisionCode =
  | "ALLOW_REBAC"
  | "DENY_INSUFFICIENT_RELATION"
  | "ALLOW_DEGRADED_LOCAL_RBAC"
  | "DENY_DEGRADED_LOCAL_RBAC"
  | "DENY_CROSS_TENANT_ISOLATION";

export interface RebacEvaluationResult {
  readonly contract: typeof F09_CONTRACT_ID;
  readonly tenantId: string;
  readonly allowed: boolean;
  readonly decision: RebacDecisionCode;
  readonly evaluationMode: "authzed_rebac" | "degraded_local_rbac";
  readonly crossTenantViolation: boolean;
  readonly violationReason: string | null;
  readonly scopedResourceKey: string;
  readonly scopedSubjectKey: string;
  readonly relation: string;
  readonly permissionCheck: string;
  readonly zedToken: string;
  readonly previousZedToken: string | null;
}

type RebacOutboxStatus = "ENQUEUED" | "REPLAYED_FALLBACK";

interface StoredRebacPayload {
  readonly contract: typeof F09_CONTRACT_ID;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly relation: string;
  readonly subjectType: string;
  readonly subjectId: string;
  readonly permissionCheck: string;
  readonly zedToken: string;
  readonly evaluation: RebacEvaluationResult;
  readonly incidentSeverity?: "info" | "low" | "medium" | "high" | "critical";
  readonly caveatContext?: Record<string, unknown>;
  readonly tuples?: readonly z.infer<typeof rebacTupleSchema>[];
  readonly hierarchyEdges?: readonly z.infer<typeof rebacHierarchyEdgeSchema>[];
}

export const signRebacZedToken = (
  params: {
    readonly tenantId: string;
    readonly resourceType: string;
    readonly resourceId: string;
    readonly version: number;
    readonly decision: string;
  },
  signingSecret: string
): string => {
  const payloadB64 = Buffer.from(
    JSON.stringify({
      tenantId: params.tenantId,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      version: params.version,
      decision: params.decision,
    }),
    "utf8"
  ).toString("base64url");
  const hmacHex = hmacSha256Hex(payloadB64, signingSecret);
  return `${payloadB64}.${hmacHex}`;
};

export const verifyRebacZedToken = (
  token: string,
  signingSecret: string
): boolean => {
  const dotIndex = token.indexOf(".");
  if (dotIndex <= 0 || dotIndex !== token.lastIndexOf(".")) {
    return false;
  }
  const payloadB64 = token.slice(0, dotIndex);
  const providedHex = token.slice(dotIndex + 1);
  if (payloadB64.length === 0 || providedHex.length === 0) {
    return false;
  }
  return verifyHmacConstantTime(payloadB64, providedHex, signingSecret);
};

const RELATION_RANK: Readonly<Record<string, number>> = {
  viewer: 1,
  reader: 1,
  auditor: 1,
  member: 2,
  contributor: 2,
  editor: 2,
  writer: 2,
  maintainer: 3,
  admin: 3,
  owner: 4,
};

const PERMISSION_REQUIRED_RANK: Readonly<Record<string, number>> = {
  read: 1,
  view: 1,
  list: 1,
  inspect: 1,
  audit: 1,
  check: 1,
  write: 2,
  edit: 2,
  update: 2,
  create: 2,
  publish: 2,
  deploy: 2,
  admin: 3,
  manage: 3,
  manage_members: 3,
  rotate_keys: 3,
  grant: 3,
  revoke: 3,
  delete: 4,
  destroy: 4,
  transfer_ownership: 4,
  manage_billing: 4,
};

const PRINCIPAL_ROLE_RANK: Readonly<Record<R05Role, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const TENANT_PREFIX_PATTERN =
  /^(?:tenant|tnt|org)[:/_-]([a-zA-Z0-9._-]+)(?:[:/].*)?$/i;

const TENANT_SCOPED_SEGMENT_PATTERN =
  /^((?:tenant|tnt|org)[a-zA-Z0-9._-]*)[:/](.+)$/i;

const extractExplicitTenantFromIdentifier = (
  identifier: string
): string | null => {
  const trimmed = identifier.trim();
  const colonMatch = TENANT_SCOPED_SEGMENT_PATTERN.exec(trimmed);
  if (colonMatch && colonMatch[1]) {
    return colonMatch[1];
  }
  const prefixMatch = TENANT_PREFIX_PATTERN.exec(trimmed);
  if (prefixMatch && prefixMatch[1]) {
    if (
      trimmed.toLowerCase().startsWith("tenant:") ||
      trimmed.toLowerCase().startsWith("org:") ||
      trimmed.toLowerCase().startsWith("tnt:")
    ) {
      return prefixMatch[1];
    }
  }
  return null;
};

const checkTenantIsolationViolation = (
  tenantId: string,
  resourceId: string,
  subjectId: string
): { readonly violated: boolean; readonly reason: string | null } => {
  const resourceTenant = extractExplicitTenantFromIdentifier(resourceId);
  if (resourceTenant !== null && resourceTenant !== tenantId) {
    return {
      violated: true,
      reason: `Resource '${resourceId}' is scoped to tenant '${resourceTenant}', outside authenticated tenant '${tenantId}'.`,
    };
  }
  const subjectTenant = extractExplicitTenantFromIdentifier(subjectId);
  if (subjectTenant !== null && subjectTenant !== tenantId) {
    return {
      violated: true,
      reason: `Subject '${subjectId}' is scoped to tenant '${subjectTenant}', outside authenticated tenant '${tenantId}'.`,
    };
  }
  return { violated: false, reason: null };
};

const getMaxPrincipalRoleRank = (roles: readonly R05Role[]): number => {
  let maxRank = 0;
  for (const role of roles) {
    const rank = PRINCIPAL_ROLE_RANK[role];
    if (rank > maxRank) {
      maxRank = rank;
    }
  }
  return maxRank;
};

const validateRebacHierarchyEdges = (
  hierarchyEdges:
    | readonly z.infer<typeof rebacHierarchyEdgeSchema>[]
    | undefined,
  startMs: number
): Response | null => {
  if (!hierarchyEdges || hierarchyEdges.length === 0) {
    return null;
  }
  const dag = validateDagKahn([], hierarchyEdges);
  if (!dag.acyclic) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CYCLIC_REBAC_GRAPH",
          message:
            "Cyclic ReBAC hierarchy graph detected; hierarchyEdges must form a DAG.",
          cycleNodes: dag.cycleNodes,
        },
        code: "CYCLIC_REBAC_GRAPH",
        cycleNodes: dag.cycleNodes,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }
  return null;
};

/**
 * Deterministic OWN-19 ReBAC permission evaluator producing a SHA-256 zedToken
 * consistency token with strict cross-tenant isolation and degraded local RBAC fallback.
 */
export const evaluateRebacCheck = (
  input: RebacEvaluationInput
): RebacEvaluationResult => {
  const degraded = input.degradedFallback === true;
  const evaluationMode = degraded ? "degraded_local_rbac" : "authzed_rebac";
  const normalizedRelation = input.relation.trim().toLowerCase();
  const normalizedPermission = input.permissionCheck.trim().toLowerCase();
  const scopedResourceKey = `${input.tenantId}::${input.resourceType.trim()}:${input.resourceId.trim()}`;
  const scopedSubjectKey = `${input.tenantId}::${input.subjectType.trim()}:${input.subjectId.trim()}`;

  const isolation = checkTenantIsolationViolation(
    input.tenantId,
    input.resourceId,
    input.subjectId
  );

  let allowed = false;
  let decision: RebacDecisionCode = "DENY_CROSS_TENANT_ISOLATION";

  if (!isolation.violated) {
    const requiredRank = PERMISSION_REQUIRED_RANK[normalizedPermission] ?? 3;
    if (degraded) {
      const principalRank = getMaxPrincipalRoleRank(input.principalRoles);
      allowed = principalRank >= requiredRank;
      decision = allowed
        ? "ALLOW_DEGRADED_LOCAL_RBAC"
        : "DENY_DEGRADED_LOCAL_RBAC";
    } else {
      const relationRank = RELATION_RANK[normalizedRelation] ?? 0;
      allowed = relationRank >= requiredRank;
      decision = allowed ? "ALLOW_REBAC" : "DENY_INSUFFICIENT_RELATION";
    }
  }

  const zedDigest = sha256Canonical({
    contract: F09_CONTRACT_ID,
    tenantId: input.tenantId,
    scopedResourceKey,
    scopedSubjectKey,
    relation: normalizedRelation,
    permissionCheck: normalizedPermission,
    allowed,
    decision,
    evaluationMode,
    previousZedToken: input.zedToken ?? null,
  });

  return {
    contract: F09_CONTRACT_ID,
    tenantId: input.tenantId,
    allowed,
    decision,
    evaluationMode,
    crossTenantViolation: isolation.violated,
    violationReason: isolation.reason,
    scopedResourceKey,
    scopedSubjectKey,
    relation: normalizedRelation,
    permissionCheck: normalizedPermission,
    zedToken: `zed_v1_${zedDigest}`,
    previousZedToken: input.zedToken ?? null,
  };
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const raw = await request.text();
    if (raw.trim().length === 0) {
      return { ok: true, data: {} };
    }
    return { ok: true, data: JSON.parse(raw) as unknown };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      ),
    };
  }
};

const extractStoredFingerprint = (extraMetaJson: unknown): string | null => {
  if (!extraMetaJson || typeof extraMetaJson !== "object") {
    return null;
  }
  const meta = extraMetaJson as Record<string, unknown>;
  return typeof meta.requestFingerprint === "string"
    ? meta.requestFingerprint
    : null;
};

const extractStoredMetaString = (
  extraMetaJson: unknown,
  key: string
): string | null => {
  if (!extraMetaJson || typeof extraMetaJson !== "object") {
    return null;
  }
  const meta = extraMetaJson as Record<string, unknown>;
  return typeof meta[key] === "string" ? meta[key] : null;
};

const extractStoredPayload = (
  payloadJson: unknown
): StoredRebacPayload | null => {
  if (!payloadJson || typeof payloadJson !== "object") {
    return null;
  }
  const obj = payloadJson as Record<string, unknown>;
  if (
    typeof obj.resourceType === "string" &&
    typeof obj.resourceId === "string" &&
    typeof obj.relation === "string" &&
    typeof obj.subjectType === "string" &&
    typeof obj.subjectId === "string" &&
    typeof obj.permissionCheck === "string" &&
    typeof obj.zedToken === "string"
  ) {
    return obj as unknown as StoredRebacPayload;
  }
  return null;
};

const buildRateLimitResponse = (
  tenantId: string,
  remaining: number,
  startMs: number
): Response =>
  buildNoStoreJsonResponse(
    {
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: `Rate limit exceeded for tenant '${tenantId}'.`,
      },
      remaining,
      serverMs: measureServerMs(startMs),
    },
    429
  );

const buildRebacCloudEvent = (params: {
  readonly tenantId: string;
  readonly recordId: string;
  readonly action: string;
  readonly actorId: string;
  readonly degraded: boolean;
  readonly zedToken: string | null;
  readonly allowed: boolean | null;
  readonly traceparent?: string;
}): CloudEventEnvelope<{
  readonly featureId: typeof F09_FEATURE_ID;
  readonly contract: typeof F09_CONTRACT_ID;
  readonly tenantId: string;
  readonly recordId: string;
  readonly action: string;
  readonly actorId: string;
  readonly degraded: boolean;
  readonly zedToken: string | null;
  readonly allowed: boolean | null;
}> =>
  buildCloudEvent({
    type: F09_EVENT_TYPE,
    source: F09_EVENT_SOURCE,
    subject: `${params.tenantId}/${params.recordId}`,
    traceparent: params.traceparent,
    data: {
      featureId: F09_FEATURE_ID,
      contract: F09_CONTRACT_ID,
      tenantId: params.tenantId,
      recordId: params.recordId,
      action: params.action,
      actorId: params.actorId,
      degraded: params.degraded,
      zedToken: params.zedToken,
      allowed: params.allowed,
    },
  });

const checkAdditionalTuplesIsolation = (
  tenantId: string,
  tuples: readonly z.infer<typeof rebacTupleSchema>[] | undefined
): string | null => {
  if (!tuples || tuples.length === 0) {
    return null;
  }
  for (const tuple of tuples) {
    const check = checkTenantIsolationViolation(
      tenantId,
      tuple.resourceId,
      tuple.subjectId
    );
    if (check.violated) {
      return check.reason;
    }
  }
  return null;
};

const resolveSigningSecret = (deps: Batch2RuntimeDeps): string =>
  deps.auth.signingSecret || deps.encryptionSecret;

export const handleF09Loader = async (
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
  const { principal } = auth;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildRateLimitResponse(principal.tenantId, rate.remaining, startMs);
  }

  const url = new URL(request.url);
  const recordId = url.searchParams.get("id")?.trim() ?? "";
  const streamRequested =
    url.searchParams.get("stream") === "true" ||
    url.searchParams.get("streamSse") === "true" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  if (recordId.length > 0) {
    const record = await deps.repository.findById(
      F09_MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `ReBAC record '${recordId}' not found for tenant '${principal.tenantId}'.`,
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }
    if (streamRequested) {
      const events: SseProgressEvent[] = [
        {
          id: "1",
          event: "rebac.read.started",
          data: {
            featureId: F09_FEATURE_ID,
            tenantId: principal.tenantId,
            recordId,
          },
        },
        {
          id: "2",
          event: "rebac.read.completed",
          data: {
            featureId: F09_FEATURE_ID,
            record,
            items: [record],
            serverMs: measureServerMs(startMs),
          },
        },
      ];
      return createSseProgressResponse(events);
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F09_FEATURE_ID,
        contract: F09_CONTRACT_ID,
        tenantId: principal.tenantId,
        record,
        items: [record],
        circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit > 0
      ? Math.min(parsedLimit, 100)
      : 50;

  const [items, ledgerEntries] = await Promise.all([
    deps.repository.listByTenant(F09_MODEL_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(principal.tenantId, F09_FEATURE_ID, 25),
  ]);

  if (streamRequested) {
    const events: SseProgressEvent[] = [
      {
        id: "1",
        event: "rebac.snapshot.started",
        data: {
          featureId: F09_FEATURE_ID,
          contract: F09_CONTRACT_ID,
          tenantId: principal.tenantId,
        },
      },
      {
        id: "2",
        event: "rebac.snapshot.records",
        data: {
          count: items.length,
          ledgerCount: ledgerEntries.length,
          items,
        },
      },
      {
        id: "3",
        event: "rebac.snapshot.completed",
        data: {
          featureId: F09_FEATURE_ID,
          circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
          serverMs: measureServerMs(startMs),
        },
      },
    ];
    return createSseProgressResponse(events);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F09_FEATURE_ID,
      contract: F09_CONTRACT_ID,
      tenantId: principal.tenantId,
      items,
      ledgerCount: ledgerEntries.length,
      circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

const handlePost = async (
  request: Request,
  deps: Batch2RuntimeDeps,
  principal: VerifiedPrincipal,
  startMs: number
): Promise<Response> => {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const validation = f09RebacRequestSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid ReBAC request payload.",
          issues: validation.error.issues,
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const input = validation.data;
  const cyclicResponse = validateRebacHierarchyEdges(
    input.hierarchyEdges,
    startMs
  );
  if (cyclicResponse !== null) {
    return cyclicResponse;
  }

  const primaryIsolation = checkTenantIsolationViolation(
    principal.tenantId,
    input.resourceId,
    input.subjectId
  );
  if (primaryIsolation.violated) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CROSS_TENANT_ISOLATION_VIOLATION",
          message: primaryIsolation.reason,
        },
        serverMs: measureServerMs(startMs),
      },
      403
    );
  }

  const tupleViolation = checkAdditionalTuplesIsolation(
    principal.tenantId,
    input.tuples
  );
  if (tupleViolation !== null) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CROSS_TENANT_ISOLATION_VIOLATION",
          message: tupleViolation,
        },
        serverMs: measureServerMs(startMs),
      },
      403
    );
  }

  const requestFingerprint = sha256Canonical({
    contract: input.contract,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    relation: input.relation,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    permissionCheck: input.permissionCheck,
    zedToken: input.zedToken ?? null,
    incidentSeverity: input.incidentSeverity ?? null,
    caveatContext: input.caveatContext ?? null,
    tuples: input.tuples ?? null,
    hierarchyEdges: input.hierarchyEdges ?? null,
  });

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    input.idempotencyKey?.trim() ||
    `f09_${requestFingerprint.slice(0, 32)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F09_MODEL_KEY,
    principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingFingerprint = extractStoredFingerprint(
      existing.extraMetaJson
    );
    if (
      existingFingerprint !== null &&
      existingFingerprint !== requestFingerprint
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key '${idempotencyKey}' was already used with a different ReBAC payload.`,
          },
          existingId: existing.id,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }
    const existingPayload = extractStoredPayload(existing.payloadJson);
    const existingZedToken =
      extractStoredMetaString(existing.extraMetaJson, "zedToken") ??
      existingPayload?.zedToken ??
      null;
    const existingOutboxStatus: RebacOutboxStatus = existing.degraded
      ? "REPLAYED_FALLBACK"
      : "ENQUEUED";
    return buildNoStoreJsonResponse(
      {
        featureId: F09_FEATURE_ID,
        contract: F09_CONTRACT_ID,
        idempotentReplay: true,
        degraded: existing.degraded,
        outboxStatus: existingOutboxStatus,
        zedToken: existingZedToken,
        zedTokenSigned: existingZedToken !== null,
        record: existing,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  let degraded = deps.circuitBreaker.isOpen(principal.tenantId);
  if (input.simulateUpstreamFailure) {
    deps.circuitBreaker.recordFailure(principal.tenantId);
    degraded = true;
  } else if (!degraded) {
    deps.circuitBreaker.recordSuccess(principal.tenantId);
  }

  const outboxStatus: RebacOutboxStatus = degraded
    ? "REPLAYED_FALLBACK"
    : "ENQUEUED";

  const evaluation = evaluateRebacCheck({
    tenantId: principal.tenantId,
    principalRoles: principal.roles,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    relation: input.relation,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    permissionCheck: input.permissionCheck,
    zedToken: input.zedToken,
    degradedFallback: degraded,
  });

  const signedZedToken = signRebacZedToken(
    {
      tenantId: principal.tenantId,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      version: 1,
      decision: evaluation.decision,
    },
    resolveSigningSecret(deps)
  );

  const recordId = randomUUID();
  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F09_FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    recordId,
    idempotencyKey,
    zedToken: signedZedToken,
    allowed: evaluation.allowed,
    decision: evaluation.decision,
    degraded,
    outboxStatus,
  });

  const traceparent = request.headers.get("traceparent")?.trim() || undefined;
  const cloudEvent = buildRebacCloudEvent({
    tenantId: principal.tenantId,
    recordId,
    action: degraded ? "REBAC_DEGRADED_FALLBACK" : "REBAC_CHECK_CREATE",
    actorId: principal.actorId,
    degraded,
    zedToken: signedZedToken,
    allowed: evaluation.allowed,
    traceparent,
  });

  const payloadJson: StoredRebacPayload = {
    contract: F09_CONTRACT_ID,
    resourceType: input.resourceType,
    resourceId: input.resourceId,
    relation: input.relation,
    subjectType: input.subjectType,
    subjectId: input.subjectId,
    permissionCheck: input.permissionCheck,
    zedToken: signedZedToken,
    evaluation,
    ...(input.incidentSeverity !== undefined
      ? { incidentSeverity: input.incidentSeverity }
      : {}),
    ...(input.caveatContext !== undefined
      ? { caveatContext: input.caveatContext }
      : {}),
    ...(input.tuples !== undefined ? { tuples: input.tuples } : {}),
    ...(input.hierarchyEdges !== undefined
      ? { hierarchyEdges: input.hierarchyEdges }
      : {}),
  };

  const status = degraded
    ? "DEGRADED_LOCAL_RBAC"
    : evaluation.allowed
      ? "ALLOWED"
      : "DENIED";

  const record = await deps.repository.createRecord(F09_MODEL_KEY, {
    id: recordId,
    tenantId: principal.tenantId,
    idempotencyKey,
    status,
    payloadJson,
    auditChecksum,
    degraded,
    extraMetaJson: {
      contract: F09_CONTRACT_ID,
      requestFingerprint,
      cloudEvent,
      zedToken: signedZedToken,
      zedTokenSigned: true,
      outboxStatus,
    },
  });

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    action: degraded ? "REBAC_DEGRADED_FALLBACK" : "REBAC_CHECK_CREATE",
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });

  if (input.streamSse) {
    const events: SseProgressEvent[] = [
      {
        id: "1",
        event: "rebac.check.started",
        data: {
          featureId: F09_FEATURE_ID,
          tenantId: principal.tenantId,
          recordId,
        },
      },
      {
        id: "2",
        event: "rebac.check.evaluated",
        data: {
          degraded,
          outboxStatus,
          zedToken: signedZedToken,
          zedTokenSigned: true,
          evaluation,
        },
      },
      {
        id: "3",
        event: "rebac.check.persisted",
        data: {
          record,
          ledgerEntry,
          cloudEvent,
          outboxStatus,
          zedToken: signedZedToken,
          zedTokenSigned: true,
          serverMs: measureServerMs(startMs),
        },
      },
    ];
    return createSseProgressResponse(events);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F09_FEATURE_ID,
      contract: F09_CONTRACT_ID,
      idempotentReplay: false,
      degraded,
      outboxStatus,
      zedToken: signedZedToken,
      zedTokenSigned: true,
      evaluation,
      record,
      ledgerEntry,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    },
    201
  );
};

const handleUpdate = async (
  request: Request,
  deps: Batch2RuntimeDeps,
  principal: VerifiedPrincipal,
  startMs: number
): Promise<Response> => {
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const validation = f09RebacUpdateSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid ReBAC update payload.",
          issues: validation.error.issues,
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const input = validation.data;
  const cyclicResponse = validateRebacHierarchyEdges(
    input.hierarchyEdges,
    startMs
  );
  if (cyclicResponse !== null) {
    return cyclicResponse;
  }

  const url = new URL(request.url);
  const recordId = input.id?.trim() || url.searchParams.get("id")?.trim() || "";
  if (recordId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message:
            "Record 'id' is required via query parameter or request body.",
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const existing = await deps.repository.findById(
    F09_MODEL_KEY,
    principal.tenantId,
    recordId
  );
  if (!existing) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: `ReBAC record '${recordId}' not found for tenant '${principal.tenantId}'.`,
        },
        serverMs: measureServerMs(startMs),
      },
      404
    );
  }

  const prevPayload = extractStoredPayload(existing.payloadJson);
  const resourceType =
    input.resourceType ?? prevPayload?.resourceType ?? "resource";
  const resourceId = input.resourceId ?? prevPayload?.resourceId ?? recordId;
  const relation = input.relation ?? prevPayload?.relation ?? "viewer";
  const subjectType = input.subjectType ?? prevPayload?.subjectType ?? "user";
  const subjectId =
    input.subjectId ?? prevPayload?.subjectId ?? principal.actorId;
  const permissionCheck =
    input.permissionCheck ?? prevPayload?.permissionCheck ?? "read";
  const previousZedToken = input.zedToken ?? prevPayload?.zedToken;

  const isolation = checkTenantIsolationViolation(
    principal.tenantId,
    resourceId,
    subjectId
  );
  if (isolation.violated) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CROSS_TENANT_ISOLATION_VIOLATION",
          message: isolation.reason,
        },
        serverMs: measureServerMs(startMs),
      },
      403
    );
  }

  const tupleViolation = checkAdditionalTuplesIsolation(
    principal.tenantId,
    input.tuples
  );
  if (tupleViolation !== null) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CROSS_TENANT_ISOLATION_VIOLATION",
          message: tupleViolation,
        },
        serverMs: measureServerMs(startMs),
      },
      403
    );
  }

  let degraded = deps.circuitBreaker.isOpen(principal.tenantId);
  if (input.simulateUpstreamFailure) {
    deps.circuitBreaker.recordFailure(principal.tenantId);
    degraded = true;
  } else if (!degraded) {
    deps.circuitBreaker.recordSuccess(principal.tenantId);
  }

  const outboxStatus: RebacOutboxStatus = degraded
    ? "REPLAYED_FALLBACK"
    : "ENQUEUED";

  const evaluation = evaluateRebacCheck({
    tenantId: principal.tenantId,
    principalRoles: principal.roles,
    resourceType,
    resourceId,
    relation,
    subjectType,
    subjectId,
    permissionCheck,
    zedToken: previousZedToken,
    degradedFallback: degraded,
  });

  const signedZedToken = signRebacZedToken(
    {
      tenantId: principal.tenantId,
      resourceType,
      resourceId,
      version: input.expectedVersion + 1,
      decision: evaluation.decision,
    },
    resolveSigningSecret(deps)
  );

  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F09_FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    recordId,
    expectedVersion: input.expectedVersion,
    zedToken: signedZedToken,
    allowed: evaluation.allowed,
    decision: evaluation.decision,
    degraded,
    outboxStatus,
  });

  const traceparent = request.headers.get("traceparent")?.trim() || undefined;
  const cloudEvent = buildRebacCloudEvent({
    tenantId: principal.tenantId,
    recordId,
    action: "REBAC_CHECK_UPDATE",
    actorId: principal.actorId,
    degraded,
    zedToken: signedZedToken,
    allowed: evaluation.allowed,
    traceparent,
  });

  const nextPayload: StoredRebacPayload = {
    contract: F09_CONTRACT_ID,
    resourceType,
    resourceId,
    relation,
    subjectType,
    subjectId,
    permissionCheck,
    zedToken: signedZedToken,
    evaluation,
    ...(input.incidentSeverity !== undefined
      ? { incidentSeverity: input.incidentSeverity }
      : prevPayload?.incidentSeverity !== undefined
        ? { incidentSeverity: prevPayload.incidentSeverity }
        : {}),
    ...(input.caveatContext !== undefined
      ? { caveatContext: input.caveatContext }
      : prevPayload?.caveatContext !== undefined
        ? { caveatContext: prevPayload.caveatContext }
        : {}),
    ...(input.tuples !== undefined
      ? { tuples: input.tuples }
      : prevPayload?.tuples !== undefined
        ? { tuples: prevPayload.tuples }
        : {}),
    ...(input.hierarchyEdges !== undefined
      ? { hierarchyEdges: input.hierarchyEdges }
      : prevPayload?.hierarchyEdges !== undefined
        ? { hierarchyEdges: prevPayload.hierarchyEdges }
        : {}),
  };

  const nextFingerprint = sha256Canonical({
    contract: F09_CONTRACT_ID,
    resourceType,
    resourceId,
    relation,
    subjectType,
    subjectId,
    permissionCheck,
    zedToken: previousZedToken ?? null,
    incidentSeverity: nextPayload.incidentSeverity ?? null,
    caveatContext: nextPayload.caveatContext ?? null,
    tuples: nextPayload.tuples ?? null,
    hierarchyEdges: nextPayload.hierarchyEdges ?? null,
  });

  const status = degraded
    ? "DEGRADED_LOCAL_RBAC"
    : evaluation.allowed
      ? "ALLOWED"
      : "DENIED";

  const updateResult = await deps.repository.updateOptimistic(F09_MODEL_KEY, {
    id: recordId,
    tenantId: principal.tenantId,
    expectedVersion: input.expectedVersion,
    status,
    payloadJson: nextPayload,
    auditChecksum,
    degraded,
    extraMetaJson: {
      contract: F09_CONTRACT_ID,
      requestFingerprint: nextFingerprint,
      cloudEvent,
      zedToken: signedZedToken,
      zedTokenSigned: true,
      outboxStatus,
    },
  });

  if (!updateResult.updated || !updateResult.record) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "OPTIMISTIC_LOCK_CONFLICT",
          message: `Version conflict updating ReBAC record '${recordId}' (expectedVersion=${input.expectedVersion}).`,
        },
        currentVersion: existing.version,
        serverMs: measureServerMs(startMs),
      },
      409
    );
  }

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    action: "REBAC_CHECK_UPDATE",
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });

  return buildNoStoreJsonResponse(
    {
      featureId: F09_FEATURE_ID,
      contract: F09_CONTRACT_ID,
      degraded,
      outboxStatus,
      zedToken: signedZedToken,
      zedTokenSigned: true,
      evaluation,
      record: updateResult.record,
      ledgerEntry,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

const handleDelete = async (
  request: Request,
  deps: Batch2RuntimeDeps,
  principal: VerifiedPrincipal,
  startMs: number
): Promise<Response> => {
  const url = new URL(request.url);
  let recordId = url.searchParams.get("id")?.trim() ?? "";

  if (recordId.length === 0) {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }
    if (parsedBody.data && typeof parsedBody.data === "object") {
      const bodyId = (parsedBody.data as Record<string, unknown>).id;
      if (typeof bodyId === "string") {
        recordId = bodyId.trim();
      }
    }
  }

  if (recordId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Record 'id' is required for soft-delete.",
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const existing = await deps.repository.findById(
    F09_MODEL_KEY,
    principal.tenantId,
    recordId
  );
  if (!existing) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: `ReBAC record '${recordId}' not found for tenant '${principal.tenantId}'.`,
        },
        serverMs: measureServerMs(startMs),
      },
      404
    );
  }

  const deleted = await deps.repository.softDelete(
    F09_MODEL_KEY,
    principal.tenantId,
    recordId
  );
  if (!deleted) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: `ReBAC record '${recordId}' was already deleted.`,
        },
        serverMs: measureServerMs(startMs),
      },
      404
    );
  }

  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F09_FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    recordId,
    action: "REBAC_SOFT_DELETE",
  });

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F09_FEATURE_ID,
    actorId: principal.actorId,
    action: "REBAC_SOFT_DELETE",
    costUnits: 0,
    auditChecksum,
    prevChecksum,
  });

  const traceparent = request.headers.get("traceparent")?.trim() || undefined;
  const cloudEvent = buildRebacCloudEvent({
    tenantId: principal.tenantId,
    recordId,
    action: "REBAC_SOFT_DELETE",
    actorId: principal.actorId,
    degraded: existing.degraded,
    zedToken: null,
    allowed: null,
    traceparent,
  });

  return buildNoStoreJsonResponse(
    {
      featureId: F09_FEATURE_ID,
      contract: F09_CONTRACT_ID,
      deleted: true,
      id: recordId,
      ledgerPreserved: true,
      ledgerEntry,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF09Action = async (
  request: Request,
  deps: Batch2RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();

  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const { principal } = auth;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildRateLimitResponse(principal.tenantId, rate.remaining, startMs);
  }

  if (method === "POST") {
    return handlePost(request, deps, principal, startMs);
  }
  if (method === "PUT" || method === "PATCH") {
    return handleUpdate(request, deps, principal, startMs);
  }
  if (method === "DELETE") {
    return handleDelete(request, deps, principal, startMs);
  }

  return buildNoStoreJsonResponse(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not supported on ${F09_EVENT_SOURCE}.`,
      },
      serverMs: measureServerMs(startMs),
    },
    405
  );
};

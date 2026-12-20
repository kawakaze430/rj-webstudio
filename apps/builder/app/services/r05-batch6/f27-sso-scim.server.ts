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
import type { Batch6RuntimeDeps } from "./runtime-composition.server";

export const F27_FEATURE_ID = "R05-F27" as const;
export const F27_CONTRACT_ID = "contracts.auth.rebac.grpc.v1" as const;
export const F27_MODEL_KEY = "r05EnterpriseScimSyncF27" as const;
export const F27_EVENT_TYPE =
  "com.atelier.r05.sso_saml_oidc_scim_immutable_audit_log.v1" as const;
export const F27_ROUTE_SOURCE = "/api/v2/sso-scim" as const;

export const f27ScimGroupSchema = z.object({
  groupId: z.string().min(1).max(120),
  role: z.enum(["viewer", "editor", "admin"]),
  members: z.array(z.string().min(1).max(160)),
});

export const f27GroupHierarchyEdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
});

export const f27SsoScimRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  providerProtocol: z.enum(["saml-2.0", "oidc-1.0", "scim-2.0"]),
  issuerUrl: z.string().url(),
  scimDomain: z.string().min(3).max(120),
  targetTenantId: z.string().min(1).max(120).optional(),
  groups: z.array(f27ScimGroupSchema).min(1).max(32),
  groupHierarchyEdges: z.array(f27GroupHierarchyEdgeSchema).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F27ScimGroup = z.infer<typeof f27ScimGroupSchema>;
export type F27GroupHierarchyEdge = z.infer<typeof f27GroupHierarchyEdgeSchema>;
export type F27SsoScimRequest = z.infer<typeof f27SsoScimRequestSchema>;

export interface RebacTuple {
  readonly object: string;
  readonly relation: "viewer" | "editor" | "admin";
  readonly subject: string;
}

export type ScimGroupMappingResult =
  | {
      readonly ok: true;
      readonly tuples: readonly RebacTuple[];
      readonly orderedGroupIds: readonly string[];
      readonly propagationMs: number;
      readonly slaWithinBudget: boolean;
    }
  | {
      readonly ok: false;
      readonly reason: "CYCLIC_SCIM_GROUP_HIERARCHY";
      readonly cycleNodes: readonly string[];
    };

export const mapScimGroupsToRebacTuples = (
  tenantId: string,
  groups: readonly F27ScimGroup[],
  groupHierarchyEdges?: readonly F27GroupHierarchyEdge[]
): ScimGroupMappingResult => {
  const startMs = performance.now();
  const nodes = groups.map((group) => group.groupId);
  const edges = groupHierarchyEdges ?? [];
  const dag = validateDagKahn(nodes, edges);
  if (!dag.acyclic) {
    return {
      ok: false,
      reason: "CYCLIC_SCIM_GROUP_HIERARCHY",
      cycleNodes: dag.cycleNodes,
    };
  }

  const seen = new Set<string>();
  const tuples: RebacTuple[] = [];
  const object = `tenant:${tenantId}`;

  for (const group of groups) {
    for (const member of group.members) {
      const subject = `user:${member}`;
      const dedupeKey = `${object}#${group.role}@${subject}`;
      if (!seen.has(dedupeKey)) {
        seen.add(dedupeKey);
        tuples.push({
          object,
          relation: group.role,
          subject,
        });
      }
    }
  }

  const propagationMs = measureServerMs(startMs);
  return {
    ok: true,
    tuples,
    orderedGroupIds: dag.order,
    propagationMs,
    slaWithinBudget: propagationMs < 50,
  };
};

export const signSsoAssertion = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifySsoAssertion = (
  payload: unknown,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(payload), signatureHex, secret);

const appendF27Audit = async (
  deps: Batch6RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F27_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F27_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F27_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF27Loader = async (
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
          message: "Rate limit exceeded for R05-F27.",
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
          F27_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F27_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "SSO/SCIM sync record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F27_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sso_scim.snapshot",
        data: {
          featureId: F27_FEATURE_ID,
          contract: F27_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "sso_scim.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F27_FEATURE_ID,
      contract: F27_CONTRACT_ID,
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

export const handleF27Action = async (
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
          message: "Rate limit exceeded for R05-F27.",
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
      F27_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF27Audit(
      deps,
      auth.principal,
      "DELETE_SSO_SCIM_SYNC",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F27_FEATURE_ID,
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

  const parsed = f27SsoScimRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid SSO/SCIM sync payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  if (
    payload.targetTenantId !== undefined &&
    payload.targetTenantId !== auth.principal.tenantId
  ) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "SCIM_TENANT_MISMATCH",
          message:
            "targetTenantId does not match authenticated principal tenantId.",
        },
      },
      403
    );
  }

  const mapping = mapScimGroupsToRebacTuples(
    auth.principal.tenantId,
    payload.groups,
    payload.groupHierarchyEdges
  );
  if (!mapping.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: mapping.reason,
          message: "SCIM group hierarchy contains a cycle.",
          cycleNodes: mapping.cycleNodes,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    providerProtocol: payload.providerProtocol,
    issuerUrl: payload.issuerUrl,
    scimDomain: payload.scimDomain,
    targetTenantId: payload.targetTenantId ?? null,
    groups: payload.groups,
    groupHierarchyEdges: payload.groupHierarchyEdges ?? [],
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
    const auditChecksum = await appendF27Audit(
      deps,
      auth.principal,
      "UPDATE_SSO_SCIM_SYNC",
      payloadHash
    );
    const assertionSignature = signSsoAssertion(
      {
        tenantId: auth.principal.tenantId,
        providerProtocol: payload.providerProtocol,
        issuerUrl: payload.issuerUrl,
        scimDomain: payload.scimDomain,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F27_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_LOCAL_AUDIT" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        mapping,
        assertionSignature,
      },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F27 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F27_FEATURE_ID,
        contract: F27_CONTRACT_ID,
        record: updated.record,
        mapping,
        assertionSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F27_MODEL_KEY,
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
        featureId: F27_FEATURE_ID,
        contract: F27_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF27Audit(
    deps,
    auth.principal,
    "CREATE_SSO_SCIM_SYNC",
    payloadHash
  );
  const assertionSignature = signSsoAssertion(
    {
      tenantId: auth.principal.tenantId,
      providerProtocol: payload.providerProtocol,
      issuerUrl: payload.issuerUrl,
      scimDomain: payload.scimDomain,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F27_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_LOCAL_AUDIT" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      mapping,
      assertionSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F27_EVENT_TYPE,
    source: F27_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      providerProtocol: payload.providerProtocol,
      scimDomain: payload.scimDomain,
      tupleCount: mapping.tuples.length,
      propagationMs: mapping.propagationMs,
      slaWithinBudget: mapping.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sso_scim.mapped",
        data: {
          recordId: created.id,
          tupleCount: mapping.tuples.length,
          propagationMs: mapping.propagationMs,
          slaWithinBudget: mapping.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "sso_scim.completed",
        data: { eventId: event.id, assertionSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F27_FEATURE_ID,
      contract: F27_CONTRACT_ID,
      record: created,
      mapping,
      assertionSignature,
      event,
      degraded,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

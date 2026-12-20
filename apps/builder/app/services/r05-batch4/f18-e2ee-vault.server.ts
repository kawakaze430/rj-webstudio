import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  validateDagKahn,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch4RuntimeDeps } from "./runtime-composition.server";

export const F18_CONTRACT_ID = "contracts.auth.rebac.grpc.v1" as const;
export const F18_FEATURE_ID = "R05-F18" as const;
export const F18_MODEL_KEY = "r05SecurityAuditLedgerF18" as const;
export const F18_EVENT_TYPE =
  "com.atelier.r05.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1" as const;
export const F18_ROUTE_SOURCE = "/api/v2/e2ee-vault" as const;

export const f18VaultPermissionSchema = z.enum([
  "read_vault",
  "write_vault",
  "rotate_key",
]);

export type F18VaultPermission = z.infer<typeof f18VaultPermissionSchema>;

export const f18RelationshipEdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
});

export type F18RelationshipEdge = z.infer<typeof f18RelationshipEdgeSchema>;

export const f18VaultRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  vaultScope: z.string().min(1).max(80),
  keyId: z.string().min(1).max(80),
  plaintextPayload: z.string().min(1).max(16_000),
  subjectId: z.string().min(1).max(120),
  requiredPermission: f18VaultPermissionSchema,
  grantedPermissions: z.array(f18VaultPermissionSchema).min(1),
  relationshipEdges: z.array(f18RelationshipEdgeSchema).max(64).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F18VaultRequest = z.infer<typeof f18VaultRequestSchema>;

export interface F18RebacDecision {
  readonly allowed: boolean;
  readonly reason: "ALLOWED" | "CYCLIC_REBAC_GRAPH" | "VAULT_PERMISSION_DENIED";
  readonly cycleNodes: readonly string[];
  readonly topologicalOrder: readonly string[];
  readonly evaluatedMs: number;
}

export interface F18VaultReceiptPayload {
  readonly recordId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly subjectId: string;
  readonly vaultScope: string;
  readonly keyId: string;
  readonly requiredPermission: F18VaultPermission;
  readonly ciphertextSha256: string;
  readonly version: number;
  readonly issuedAt: string;
}

export interface F18SignedVaultReceipt {
  readonly payload: F18VaultReceiptPayload;
  readonly signature: string;
  readonly algorithm: "HMAC-SHA256";
}

const deriveVaultKeyMaterial = (
  tenantId: string,
  keyId: string,
  secret: string
): string => `${secret}:${tenantId}:${keyId}`;

export const encryptVaultEnvelope = (
  plaintextPayload: string,
  tenantId: string,
  keyId: string,
  secret: string
): string =>
  aes256GcmEncrypt(
    plaintextPayload,
    deriveVaultKeyMaterial(tenantId, keyId, secret)
  );

export const decryptVaultEnvelope = (
  ciphertext: string,
  tenantId: string,
  keyId: string,
  secret: string
): string =>
  aes256GcmDecrypt(ciphertext, deriveVaultKeyMaterial(tenantId, keyId, secret));

export const evaluateVaultRebacDecision = (params: {
  readonly subjectId: string;
  readonly vaultScope: string;
  readonly requiredPermission: F18VaultPermission;
  readonly grantedPermissions: readonly F18VaultPermission[];
  readonly relationshipEdges?: readonly F18RelationshipEdge[];
}): F18RebacDecision => {
  const startedAt = performance.now();
  const edges = params.relationshipEdges ?? [];
  const nodeSet = new Set<string>([params.subjectId, params.vaultScope]);
  for (const edge of edges) {
    nodeSet.add(edge.from);
    nodeSet.add(edge.to);
  }
  const dagResult = validateDagKahn([...nodeSet], edges);
  if (!dagResult.acyclic) {
    return {
      allowed: false,
      reason: "CYCLIC_REBAC_GRAPH",
      cycleNodes: dagResult.cycleNodes,
      topologicalOrder: [],
      evaluatedMs: measureServerMs(startedAt),
    };
  }

  const grantedSet = new Set<F18VaultPermission>(params.grantedPermissions);
  if (!grantedSet.has(params.requiredPermission)) {
    return {
      allowed: false,
      reason: "VAULT_PERMISSION_DENIED",
      cycleNodes: [],
      topologicalOrder: dagResult.order,
      evaluatedMs: measureServerMs(startedAt),
    };
  }

  return {
    allowed: true,
    reason: "ALLOWED",
    cycleNodes: [],
    topologicalOrder: dagResult.order,
    evaluatedMs: measureServerMs(startedAt),
  };
};

export const signVaultReceipt = (
  payload: F18VaultReceiptPayload,
  secret: string
): F18SignedVaultReceipt => ({
  payload,
  signature: hmacSha256Hex(canonicalJson(payload), secret),
  algorithm: "HMAC-SHA256",
});

export const verifyVaultReceipt = (
  receipt: F18SignedVaultReceipt,
  secret: string
): boolean =>
  verifyHmacConstantTime(
    canonicalJson(receipt.payload),
    receipt.signature,
    secret
  );

const buildRequestFingerprint = (payload: F18VaultRequest): string =>
  sha256Canonical({
    vaultScope: payload.vaultScope,
    keyId: payload.keyId,
    plaintextDigest: sha256Canonical(payload.plaintextPayload),
    subjectId: payload.subjectId,
    requiredPermission: payload.requiredPermission,
    grantedPermissions: payload.grantedPermissions,
    relationshipEdges: payload.relationshipEdges ?? [],
  });

const extractStoredFingerprint = (extraMetaJson: unknown): string | null => {
  if (
    extraMetaJson !== null &&
    typeof extraMetaJson === "object" &&
    "requestFingerprint" in extraMetaJson
  ) {
    const value = (extraMetaJson as { readonly requestFingerprint?: unknown })
      .requestFingerprint;
    if (typeof value === "string" && value.length > 0) {
      return value;
    }
  }
  return null;
};

const resolveReceiptSecret = (deps: Batch4RuntimeDeps): string =>
  deps.auth.signingSecret.length > 0
    ? deps.auth.signingSecret
    : deps.encryptionSecret;

const parseJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
};

const parseLimitParam = (raw: string | null): number => {
  if (raw === null || raw.trim().length === 0) {
    return 50;
  }
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return 50;
  }
  return Math.min(parsed, 100);
};

const evaluateCircuitState = (
  deps: Batch4RuntimeDeps,
  tenantId: string,
  simulateUpstreamFailure: boolean
): {
  readonly degraded: boolean;
  readonly breakerOpen: boolean;
  readonly status: "ACTIVE" | "DEGRADED_FALLBACK";
} => {
  if (simulateUpstreamFailure) {
    const breakerOpen = deps.circuitBreaker.recordFailure(tenantId);
    return {
      degraded: true,
      breakerOpen,
      status: "DEGRADED_FALLBACK",
    };
  }
  if (deps.circuitBreaker.isOpen(tenantId)) {
    return {
      degraded: true,
      breakerOpen: true,
      status: "DEGRADED_FALLBACK",
    };
  }
  deps.circuitBreaker.recordSuccess(tenantId);
  return {
    degraded: false,
    breakerOpen: false,
    status: "ACTIVE",
  };
};

const appendF18AuditLedger = async (params: {
  readonly deps: Batch4RuntimeDeps;
  readonly principal: VerifiedPrincipal;
  readonly recordId: string;
  readonly action: string;
  readonly costUnits: number;
  readonly detailsHash: string;
  readonly version: number;
}): Promise<{
  readonly auditChecksum: string;
  readonly prevChecksum: string;
}> => {
  const latest = await params.deps.repository.getLatestLedgerEntry(
    params.principal.tenantId,
    F18_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: params.principal.tenantId,
    featureId: F18_FEATURE_ID,
    actorId: params.principal.actorId,
    recordId: params.recordId,
    action: params.action,
    detailsHash: params.detailsHash,
    version: params.version,
  });
  await params.deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: params.principal.tenantId,
    featureId: F18_FEATURE_ID,
    actorId: params.principal.actorId,
    action: params.action,
    costUnits: params.costUnits,
    auditChecksum,
    prevChecksum,
  });
  return { auditChecksum, prevChecksum };
};

export const handleF18Loader = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Per-tenant rate limit exceeded.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const recordId = url.searchParams.get("id")?.trim() ?? "";
  const streamRequested =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "true";
  const limit = parseLimitParam(url.searchParams.get("limit"));
  const breakerOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (recordId.length > 0) {
    const record = await deps.repository.findById(
      F18_MODEL_KEY,
      auth.principal.tenantId,
      recordId
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Vault envelope record not found for tenant.",
          },
        },
        404
      );
    }
    const singleList = [record];
    if (streamRequested) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "vault_snapshot",
          data: {
            contractId: F18_CONTRACT_ID,
            featureId: F18_FEATURE_ID,
            tenantId: auth.principal.tenantId,
            record,
            degraded: breakerOpen,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }
    return buildNoStoreJsonResponse(
      {
        ok: true,
        contractId: F18_CONTRACT_ID,
        featureId: F18_FEATURE_ID,
        tenantId: auth.principal.tenantId,
        record,
        items: singleList,
        records: singleList,
        degraded: breakerOpen,
        serverMs: measureServerMs(startedAt),
      },
      200
    );
  }

  const [records, ledgerEntries] = await Promise.all([
    deps.repository.listByTenant(F18_MODEL_KEY, auth.principal.tenantId, limit),
    deps.repository.listLedgerEntries(
      auth.principal.tenantId,
      F18_FEATURE_ID,
      limit
    ),
  ]);

  if (streamRequested) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "vault_list_started",
        data: {
          contractId: F18_CONTRACT_ID,
          featureId: F18_FEATURE_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
        },
      },
      {
        id: randomUUID(),
        event: "vault_list_completed",
        data: {
          items: records,
          records,
          ledgerCount: ledgerEntries.length,
          degraded: breakerOpen,
          serverMs: measureServerMs(startedAt),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      contractId: F18_CONTRACT_ID,
      featureId: F18_FEATURE_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      ledgerEntries,
      degraded: breakerOpen,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

export const handleF18Action = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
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
          message: `Unsupported HTTP method '${method}'.`,
        },
      },
      405
    );
  }

  const requiredRole = method === "DELETE" ? "admin" : "editor";
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole,
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Per-tenant rate limit exceeded.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const tenantId = auth.principal.tenantId;
  const url = new URL(request.url);

  if (method === "DELETE") {
    let targetId = url.searchParams.get("id")?.trim() ?? "";
    if (targetId.length === 0) {
      const parsedBody = await parseJsonBody(request);
      if (
        parsedBody.ok &&
        parsedBody.data !== null &&
        typeof parsedBody.data === "object" &&
        "id" in parsedBody.data
      ) {
        const rawId = (parsedBody.data as { readonly id?: unknown }).id;
        if (typeof rawId === "string") {
          targetId = rawId.trim();
        }
      }
    }
    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "Record id is required for DELETE.",
          },
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      F18_MODEL_KEY,
      tenantId,
      targetId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Vault envelope record not found for tenant.",
          },
        },
        404
      );
    }

    const deleted = await deps.repository.softDelete(
      F18_MODEL_KEY,
      tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Vault envelope record not found for tenant.",
          },
        },
        404
      );
    }

    const { auditChecksum } = await appendF18AuditLedger({
      deps,
      principal: auth.principal,
      recordId: targetId,
      action: "SOFT_DELETE_VAULT_ENVELOPE",
      costUnits: 0,
      detailsHash: existing.auditChecksum,
      version: existing.version,
    });

    const cloudEvent = buildCloudEvent({
      type: F18_EVENT_TYPE,
      source: F18_ROUTE_SOURCE,
      subject: `${tenantId}/${targetId}`,
      data: {
        action: "SOFT_DELETE_VAULT_ENVELOPE",
        recordId: targetId,
        tenantId,
        ledgerPreserved: true,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        ok: true,
        contractId: F18_CONTRACT_ID,
        featureId: F18_FEATURE_ID,
        deleted: true,
        id: targetId,
        ledgerPreserved: true,
        auditChecksum,
        cloudEvent,
        serverMs: measureServerMs(startedAt),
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
      },
      400
    );
  }

  const validated = f18VaultRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid E2EE vault request payload.",
          issues: validated.error.issues,
        },
      },
      400
    );
  }

  const payload = validated.data;
  const rebacDecision = evaluateVaultRebacDecision({
    subjectId: payload.subjectId,
    vaultScope: payload.vaultScope,
    requiredPermission: payload.requiredPermission,
    grantedPermissions: payload.grantedPermissions,
    relationshipEdges: payload.relationshipEdges,
  });

  if (!rebacDecision.allowed) {
    if (rebacDecision.reason === "CYCLIC_REBAC_GRAPH") {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CYCLIC_REBAC_GRAPH",
            message: "Relationship graph contains a cycle.",
            cycleNodes: rebacDecision.cycleNodes,
          },
          rebacDecision,
        },
        400
      );
    }
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VAULT_PERMISSION_DENIED",
          message: `Required permission '${payload.requiredPermission}' is not granted.`,
        },
        rebacDecision,
      },
      403
    );
  }

  const requestFingerprint = buildRequestFingerprint(payload);
  const receiptSecret = resolveReceiptSecret(deps);

  if (method === "POST") {
    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      `f18-${randomUUID()}`;

    const existing = await deps.repository.findByIdempotencyKey(
      F18_MODEL_KEY,
      tenantId,
      idempotencyKey
    );
    if (existing) {
      const storedFingerprint = extractStoredFingerprint(
        existing.extraMetaJson
      );
      if (
        storedFingerprint !== null &&
        storedFingerprint !== requestFingerprint
      ) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different request payload.",
            },
          },
          409
        );
      }
      return buildNoStoreJsonResponse(
        {
          ok: true,
          contractId: F18_CONTRACT_ID,
          featureId: F18_FEATURE_ID,
          idempotentReplay: true,
          degraded: existing.degraded,
          record: existing,
          serverMs: measureServerMs(startedAt),
        },
        200
      );
    }

    const circuit = evaluateCircuitState(
      deps,
      tenantId,
      payload.simulateUpstreamFailure === true
    );
    const recordId = payload.id ?? randomUUID();
    const ciphertext = encryptVaultEnvelope(
      payload.plaintextPayload,
      tenantId,
      payload.keyId,
      deps.encryptionSecret
    );
    const ciphertextSha256 = sha256Canonical(ciphertext);
    const accessReceipt = signVaultReceipt(
      {
        recordId,
        tenantId,
        actorId: auth.principal.actorId,
        subjectId: payload.subjectId,
        vaultScope: payload.vaultScope,
        keyId: payload.keyId,
        requiredPermission: payload.requiredPermission,
        ciphertextSha256,
        version: 1,
        issuedAt: new Date().toISOString(),
      },
      receiptSecret
    );

    const { auditChecksum } = await appendF18AuditLedger({
      deps,
      principal: auth.principal,
      recordId,
      action: circuit.degraded
        ? "CREATE_VAULT_ENVELOPE_DEGRADED"
        : "CREATE_VAULT_ENVELOPE",
      costUnits: 1,
      detailsHash: ciphertextSha256,
      version: 1,
    });

    const payloadJson = {
      contractId: F18_CONTRACT_ID,
      featureId: F18_FEATURE_ID,
      vaultScope: payload.vaultScope,
      keyId: payload.keyId,
      subjectId: payload.subjectId,
      requiredPermission: payload.requiredPermission,
      grantedPermissions: payload.grantedPermissions,
      encryption: {
        algorithm: "AES-256-GCM",
        zeroKnowledge: true,
        ciphertext,
        ciphertextSha256,
        plaintextByteLength: Buffer.byteLength(
          payload.plaintextPayload,
          "utf8"
        ),
      },
      rebacDecision,
      accessReceipt,
    };

    const extraMetaJson = {
      requestFingerprint,
      breakerOpen: circuit.breakerOpen,
      degraded: circuit.degraded,
      receiptVerified: verifyVaultReceipt(accessReceipt, receiptSecret),
      actorId: auth.principal.actorId,
    };

    const record = await deps.repository.createRecord(F18_MODEL_KEY, {
      id: recordId,
      tenantId,
      idempotencyKey,
      status: circuit.status,
      payloadJson,
      extraMetaJson,
      auditChecksum,
      degraded: circuit.degraded,
    });

    const cloudEvent = buildCloudEvent({
      type: F18_EVENT_TYPE,
      source: F18_ROUTE_SOURCE,
      subject: `${tenantId}/${record.id}`,
      data: {
        action: "CREATE_VAULT_ENVELOPE",
        recordId: record.id,
        tenantId,
        vaultScope: payload.vaultScope,
        keyId: payload.keyId,
        subjectId: payload.subjectId,
        status: record.status,
        version: record.version,
        degraded: circuit.degraded,
        breakerOpen: circuit.breakerOpen,
        auditChecksum,
        receiptSignature: accessReceipt.signature,
      },
    });

    if (payload.streamSse === true) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "rebac_evaluated",
          data: {
            recordId: record.id,
            rebacDecision,
          },
        },
        {
          id: randomUUID(),
          event: "envelope_encrypted",
          data: {
            recordId: record.id,
            keyId: payload.keyId,
            ciphertextSha256,
            zeroKnowledge: true,
          },
        },
        {
          id: randomUUID(),
          event: "vault_persisted",
          data: {
            record,
            accessReceipt,
            cloudEvent,
            degraded: circuit.degraded,
            breakerOpen: circuit.breakerOpen,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        ok: true,
        contractId: F18_CONTRACT_ID,
        featureId: F18_FEATURE_ID,
        idempotentReplay: false,
        degraded: circuit.degraded,
        breakerOpen: circuit.breakerOpen,
        record,
        accessReceipt,
        cloudEvent,
        serverMs: measureServerMs(startedAt),
      },
      201
    );
  }

  // PUT / PATCH optimistic-lock update
  const targetId = payload.id ?? url.searchParams.get("id")?.trim() ?? "";
  if (targetId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "MISSING_RECORD_ID",
          message: "Record id is required for PUT/PATCH.",
        },
      },
      400
    );
  }

  const existing = await deps.repository.findById(
    F18_MODEL_KEY,
    tenantId,
    targetId
  );
  if (!existing) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Vault envelope record not found for tenant.",
        },
      },
      404
    );
  }

  const expectedVersion = payload.expectedVersion ?? existing.version;
  if (expectedVersion !== existing.version) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "OPTIMISTIC_LOCK_CONFLICT",
          message: "Record version mismatch.",
          expectedVersion,
          currentVersion: existing.version,
        },
      },
      409
    );
  }

  const circuit = evaluateCircuitState(
    deps,
    tenantId,
    payload.simulateUpstreamFailure === true
  );
  const nextVersion = expectedVersion + 1;
  const ciphertext = encryptVaultEnvelope(
    payload.plaintextPayload,
    tenantId,
    payload.keyId,
    deps.encryptionSecret
  );
  const ciphertextSha256 = sha256Canonical(ciphertext);
  const accessReceipt = signVaultReceipt(
    {
      recordId: targetId,
      tenantId,
      actorId: auth.principal.actorId,
      subjectId: payload.subjectId,
      vaultScope: payload.vaultScope,
      keyId: payload.keyId,
      requiredPermission: payload.requiredPermission,
      ciphertextSha256,
      version: nextVersion,
      issuedAt: new Date().toISOString(),
    },
    receiptSecret
  );

  const { auditChecksum } = await appendF18AuditLedger({
    deps,
    principal: auth.principal,
    recordId: targetId,
    action: circuit.degraded
      ? "UPDATE_VAULT_ENVELOPE_DEGRADED"
      : "UPDATE_VAULT_ENVELOPE",
    costUnits: 1,
    detailsHash: ciphertextSha256,
    version: nextVersion,
  });

  const payloadJson = {
    contractId: F18_CONTRACT_ID,
    featureId: F18_FEATURE_ID,
    vaultScope: payload.vaultScope,
    keyId: payload.keyId,
    subjectId: payload.subjectId,
    requiredPermission: payload.requiredPermission,
    grantedPermissions: payload.grantedPermissions,
    encryption: {
      algorithm: "AES-256-GCM",
      zeroKnowledge: true,
      ciphertext,
      ciphertextSha256,
      plaintextByteLength: Buffer.byteLength(payload.plaintextPayload, "utf8"),
    },
    rebacDecision,
    accessReceipt,
  };

  const extraMetaJson = {
    requestFingerprint,
    breakerOpen: circuit.breakerOpen,
    degraded: circuit.degraded,
    receiptVerified: verifyVaultReceipt(accessReceipt, receiptSecret),
    actorId: auth.principal.actorId,
  };

  const updateResult = await deps.repository.updateOptimistic(F18_MODEL_KEY, {
    id: targetId,
    tenantId,
    expectedVersion,
    status: circuit.status,
    payloadJson,
    extraMetaJson,
    auditChecksum,
    degraded: circuit.degraded,
  });

  if (!updateResult.updated || !updateResult.record) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "OPTIMISTIC_LOCK_CONFLICT",
          message: "Concurrent update detected; retry with latest version.",
          expectedVersion,
        },
      },
      409
    );
  }

  const cloudEvent = buildCloudEvent({
    type: F18_EVENT_TYPE,
    source: F18_ROUTE_SOURCE,
    subject: `${tenantId}/${updateResult.record.id}`,
    data: {
      action: "UPDATE_VAULT_ENVELOPE",
      recordId: updateResult.record.id,
      tenantId,
      vaultScope: payload.vaultScope,
      keyId: payload.keyId,
      subjectId: payload.subjectId,
      status: updateResult.record.status,
      version: updateResult.record.version,
      degraded: circuit.degraded,
      breakerOpen: circuit.breakerOpen,
      auditChecksum,
      receiptSignature: accessReceipt.signature,
    },
  });

  if (payload.streamSse === true) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "rebac_evaluated",
        data: {
          recordId: updateResult.record.id,
          rebacDecision,
        },
      },
      {
        id: randomUUID(),
        event: "vault_updated",
        data: {
          record: updateResult.record,
          accessReceipt,
          cloudEvent,
          degraded: circuit.degraded,
          breakerOpen: circuit.breakerOpen,
          serverMs: measureServerMs(startedAt),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      contractId: F18_CONTRACT_ID,
      featureId: F18_FEATURE_ID,
      degraded: circuit.degraded,
      breakerOpen: circuit.breakerOpen,
      record: updateResult.record,
      accessReceipt,
      cloudEvent,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

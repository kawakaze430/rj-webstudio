import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F18" as const;
export const OWNERSHIP_CONTRACT = "OWN-19" as const;
export const REBAC_GRPC_CONTRACT = "contracts.auth.rebac.grpc.v1" as const;
export const VAULT_ROUTE_PATH =
  "/api/v2/rj_webstudio/r08-zero-knowledge-e2ee-sensitive-vault-mode" as const;
export const AUDIT_LEDGER_ENTITY =
  "rj_webstudio_security_audit_ledger_f18" as const;
export const VAULT_EVENT_TYPE =
  "com.atelier.r05.r08_zero_knowledge_e2ee_sensitive_vault_mode.v1" as const;
export const CACHED_REBAC_SLA_P99_MS = 6 as const;
export const GENESIS_AUDIT_HASH = "0".repeat(64);

export type VaultOperation =
  | "STORE_ENVELOPE"
  | "RETRIEVE_ENVELOPE"
  | "ROTATE_KEY";

export type VaultRelation = "owner" | "vault_editor" | "vault_reader";
export type GraphRelation = VaultRelation | "member";

export interface ZanzibarTuple {
  readonly tenantId: string;
  readonly objectType: "vault" | "group";
  readonly objectId: string;
  readonly relation: GraphRelation;
  readonly subjectType: "actor" | "group";
  readonly subjectId: string;
}

export interface ZeroKnowledgeVaultEnvelopeInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly vaultId: string;
  readonly keyVersion: number;
  readonly algorithm: "AES-256-GCM";
  readonly ciphertextB64: string;
  readonly ivB64: string;
  readonly authTagB64: string;
  readonly wrappedDekB64: string;
  readonly aadHash: string;
  readonly idempotencyKey: string;
  readonly operation?: VaultOperation;
}

export interface StoredVaultEnvelope extends ZeroKnowledgeVaultEnvelopeInput {
  readonly operation: VaultOperation;
  readonly envelopeId: string;
  readonly storedAt: string;
  readonly payloadFingerprint: string;
  readonly contract: typeof REBAC_GRPC_CONTRACT;
}

export interface AuthContext {
  readonly tenantId: string;
  readonly actorId: string;
}

export interface ValidationFailure {
  readonly ok: false;
  readonly code: "SCHEMA_VALIDATION_ERROR" | "ZERO_KNOWLEDGE_VIOLATION";
  readonly httpStatus: 400 | 422;
  readonly message: string;
  readonly details: readonly string[];
}

export interface ValidationSuccess {
  readonly ok: true;
  readonly value: ZeroKnowledgeVaultEnvelopeInput & {
    readonly operation: VaultOperation;
  };
}

export type EnvelopeValidationResult = ValidationSuccess | ValidationFailure;

export interface RebacEvaluationRequest {
  readonly tenantId: string;
  readonly actorId: string;
  readonly vaultId: string;
  readonly requiredRelation: VaultRelation;
}

export interface RebacDecision {
  readonly allowed: boolean;
  readonly matchedRelation: VaultRelation | null;
  readonly path: readonly string[];
  readonly cached: boolean;
  readonly evaluatedAt: number;
  readonly latencyMs: number;
  readonly contract: typeof REBAC_GRPC_CONTRACT;
}

export interface CachedRebacEntry {
  readonly decision: Omit<RebacDecision, "cached" | "latencyMs">;
  readonly expiresAt: number;
}

export type AuditOutcome =
  | "ALLOWED"
  | "DENIED"
  | "DEGRADED_READ"
  | "DEGRADED_BLOCKED"
  | "CONFLICT"
  | "REPLAY"
  | "REJECTED";

export interface SecurityAuditLedgerEntry {
  readonly sequence: number;
  readonly entity: typeof AUDIT_LEDGER_ENTITY;
  readonly entryId: string;
  readonly timestamp: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly vaultId: string;
  readonly action: string;
  readonly outcome: AuditOutcome;
  readonly keyVersion: number | null;
  readonly contract: typeof REBAC_GRPC_CONTRACT;
  readonly metadataHash: string;
  readonly previousHash: string;
  readonly entryHash: string;
}

export interface AuditChainVerificationResult {
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly brokenAtSequence: number | null;
  readonly reason: string | null;
}

export interface VaultCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof VAULT_EVENT_TYPE;
  readonly datacontenttype: "application/json";
  readonly time: string;
  readonly subject: string;
  readonly data: {
    readonly featureId: typeof FEATURE_ID;
    readonly ownership: typeof OWNERSHIP_CONTRACT;
    readonly contract: typeof REBAC_GRPC_CONTRACT;
    readonly entity: typeof AUDIT_LEDGER_ENTITY;
    readonly tenantId: string;
    readonly actorId: string;
    readonly vaultId: string;
    readonly operation: string;
    readonly outcome: AuditOutcome;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
    readonly auditEntryHash: string;
  };
}

export interface VaultServiceResponse<TData = unknown> {
  readonly ok: boolean;
  readonly status: number;
  readonly code: string;
  readonly featureId: typeof FEATURE_ID;
  readonly contract: typeof REBAC_GRPC_CONTRACT;
  readonly ownership: typeof OWNERSHIP_CONTRACT;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly idempotencyReplayed?: boolean;
  readonly rebacCached?: boolean;
  readonly auditEntryHash?: string;
  readonly data?: TData;
  readonly error?: string;
  readonly details?: readonly string[];
}

export interface VaultHttpRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: {
    get(name: string): string | null;
  };
  json(): Promise<unknown>;
}

export interface VaultRouteArgs {
  readonly request: VaultHttpRequest;
}

export interface VaultAdapterOptions {
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly upstreamAvailable?: boolean;
  readonly fallbackReason?: string | null;
  readonly initialTuples?: readonly ZanzibarTuple[];
  readonly eventEmitter?: (event: VaultCloudEvent) => void;
  readonly nowFn?: () => number;
}

export interface ZeroKnowledgeVaultAdapter {
  readonly addTuple: (tuple: ZanzibarTuple) => void;
  readonly removeTuple: (tuple: ZanzibarTuple) => void;
  readonly setUpstreamHealth: (
    available: boolean,
    fallbackReason?: string | null
  ) => void;
  readonly clearDecisionCache: () => void;
  readonly evaluateZanzibarVaultAccess: (
    req: RebacEvaluationRequest
  ) => RebacDecision;
  readonly storeOrRotateEnvelope: (
    rawPayload: unknown,
    auth: AuthContext
  ) => VaultServiceResponse<StoredVaultEnvelope>;
  readonly retrieveEnvelope: (
    vaultId: string,
    auth: AuthContext
  ) => VaultServiceResponse<StoredVaultEnvelope>;
  readonly getAuditLedger: () => readonly SecurityAuditLedgerEntry[];
  readonly verifyAuditLedger: () => AuditChainVerificationResult;
  readonly getEmittedEvents: () => readonly VaultCloudEvent[];
  readonly handleLoader: (args: VaultRouteArgs) => Promise<Response>;
  readonly handleAction: (args: VaultRouteArgs) => Promise<Response>;
}

const FORBIDDEN_PLAINTEXT_KEYS = new Set<string>([
  "plaintext",
  "plain_text",
  "cleartext",
  "clear_text",
  "secret",
  "secretvalue",
  "secret_value",
  "rawkey",
  "raw_key",
  "rawdek",
  "raw_dek",
  "unencryptedkey",
  "unencrypted_key",
  "privatekey",
  "private_key",
  "privatekeypem",
  "private_key_pem",
  "decrypted",
  "decryptedpayload",
  "decrypted_payload",
  "password",
  "passphrase",
  "mnemonic",
  "seedphrase",
  "seed_phrase",
  "masterkey",
  "master_key",
]);

const FORBIDDEN_KEY_MARKERS: readonly string[] = [
  "-----BEGIN PRIVATE KEY-----",
  "-----BEGIN RSA PRIVATE KEY-----",
  "-----BEGIN EC PRIVATE KEY-----",
  "-----BEGIN OPENSSH PRIVATE KEY-----",
];

const BASE64_PATTERN =
  /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const SHA256_HEX_PATTERN = /^[a-fA-F0-9]{64}$/;

const RELATION_IMPLIES: Readonly<
  Record<VaultRelation, readonly VaultRelation[]>
> = {
  owner: ["owner", "vault_editor", "vault_reader"],
  vault_editor: ["vault_editor", "vault_reader"],
  vault_reader: ["vault_reader"],
};

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isValidBase64 = (value: string): boolean => {
  if (value.length === 0 || value.length % 4 !== 0) {
    return false;
  }
  return BASE64_PATTERN.test(value);
};

const decodeBase64Bytes = (value: string): Buffer => {
  return Buffer.from(value, "base64");
};

const containsForbiddenKeyMaterial = (value: string): boolean => {
  for (const marker of FORBIDDEN_KEY_MARKERS) {
    if (value.includes(marker)) {
      return true;
    }
  }
  if (isValidBase64(value)) {
    const decoded = decodeBase64Bytes(value).toString("utf8");
    for (const marker of FORBIDDEN_KEY_MARKERS) {
      if (decoded.includes(marker)) {
        return true;
      }
    }
  }
  return false;
};

const findForbiddenPlaintextPaths = (
  node: unknown,
  prefix: string,
  acc: string[]
): void => {
  if (Array.isArray(node)) {
    for (let idx = 0; idx < node.length; idx += 1) {
      findForbiddenPlaintextPaths(node[idx], `${prefix}[${String(idx)}]`, acc);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  for (const [key, val] of Object.entries(node)) {
    const normalized = key.toLowerCase();
    const path = prefix.length > 0 ? `${prefix}.${key}` : key;
    if (FORBIDDEN_PLAINTEXT_KEYS.has(normalized)) {
      acc.push(path);
    }
    if (isRecord(val) || Array.isArray(val)) {
      findForbiddenPlaintextPaths(val, path, acc);
    }
  }
};

export const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

export const canonicalizeJson = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const sortedKeys = Object.keys(value).sort();
    const parts = sortedKeys.map(
      (key) => `${JSON.stringify(key)}:${canonicalizeJson(value[key])}`
    );
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value);
};

export const validateOwn19VaultEnvelope = (
  rawPayload: unknown
): EnvelopeValidationResult => {
  if (!isRecord(rawPayload)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      httpStatus: 400,
      message: "OWN-19 vault envelope payload must be a JSON object.",
      details: ["payload must be a non-null object"],
    };
  }

  const forbiddenPaths: string[] = [];
  findForbiddenPlaintextPaths(rawPayload, "", forbiddenPaths);
  if (forbiddenPaths.length > 0) {
    return {
      ok: false,
      code: "ZERO_KNOWLEDGE_VIOLATION",
      httpStatus: 422,
      message:
        "Zero-knowledge violation: server refuses plaintext secrets or raw key material.",
      details: forbiddenPaths.map(
        (path) => `forbidden plaintext/raw-key field detected: ${path}`
      ),
    };
  }

  const errors: string[] = [];

  if (!isNonEmptyString(rawPayload.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(rawPayload.actorId)) {
    errors.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(rawPayload.vaultId)) {
    errors.push("vaultId must be a non-empty string");
  }
  if (
    typeof rawPayload.keyVersion !== "number" ||
    !Number.isInteger(rawPayload.keyVersion) ||
    rawPayload.keyVersion < 1
  ) {
    errors.push("keyVersion must be an integer >= 1");
  }
  if (rawPayload.algorithm !== "AES-256-GCM") {
    errors.push('algorithm must be "AES-256-GCM"');
  }

  if (!isNonEmptyString(rawPayload.ciphertextB64)) {
    errors.push("ciphertextB64 must be a non-empty base64 string");
  } else if (containsForbiddenKeyMaterial(rawPayload.ciphertextB64)) {
    return {
      ok: false,
      code: "ZERO_KNOWLEDGE_VIOLATION",
      httpStatus: 422,
      message:
        "Zero-knowledge violation: raw private key PEM material detected in ciphertextB64.",
      details: ["ciphertextB64 contains unencrypted private key markers"],
    };
  } else if (!isValidBase64(rawPayload.ciphertextB64)) {
    errors.push("ciphertextB64 must be valid base64");
  }

  if (!isNonEmptyString(rawPayload.ivB64)) {
    errors.push("ivB64 must be a non-empty base64 string");
  } else if (
    !isValidBase64(rawPayload.ivB64) ||
    decodeBase64Bytes(rawPayload.ivB64).length !== 12
  ) {
    errors.push("ivB64 must be valid base64 encoding a 12-byte GCM nonce");
  }

  if (!isNonEmptyString(rawPayload.authTagB64)) {
    errors.push("authTagB64 must be a non-empty base64 string");
  } else if (
    !isValidBase64(rawPayload.authTagB64) ||
    decodeBase64Bytes(rawPayload.authTagB64).length !== 16
  ) {
    errors.push(
      "authTagB64 must be valid base64 encoding a 16-byte GCM authentication tag"
    );
  }

  if (!isNonEmptyString(rawPayload.wrappedDekB64)) {
    errors.push("wrappedDekB64 must be a non-empty base64 string");
  } else if (containsForbiddenKeyMaterial(rawPayload.wrappedDekB64)) {
    return {
      ok: false,
      code: "ZERO_KNOWLEDGE_VIOLATION",
      httpStatus: 422,
      message:
        "Zero-knowledge violation: raw private key PEM material detected in wrappedDekB64.",
      details: ["wrappedDekB64 contains unencrypted private key markers"],
    };
  } else if (!isValidBase64(rawPayload.wrappedDekB64)) {
    errors.push("wrappedDekB64 must be valid base64");
  }

  if (
    !isNonEmptyString(rawPayload.aadHash) ||
    !SHA256_HEX_PATTERN.test(rawPayload.aadHash)
  ) {
    errors.push("aadHash must be a 64-character SHA-256 hex digest");
  }

  if (
    !isNonEmptyString(rawPayload.idempotencyKey) ||
    rawPayload.idempotencyKey.trim().length < 8
  ) {
    errors.push("idempotencyKey must be a string of at least 8 characters");
  }

  let operation: VaultOperation = "STORE_ENVELOPE";
  if (rawPayload.operation !== undefined) {
    if (
      rawPayload.operation === "STORE_ENVELOPE" ||
      rawPayload.operation === "RETRIEVE_ENVELOPE" ||
      rawPayload.operation === "ROTATE_KEY"
    ) {
      operation = rawPayload.operation;
    } else {
      errors.push(
        'operation must be one of "STORE_ENVELOPE", "RETRIEVE_ENVELOPE", or "ROTATE_KEY"'
      );
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      httpStatus: 400,
      message: `OWN-19 (${REBAC_GRPC_CONTRACT}) envelope validation failed.`,
      details: errors,
    };
  }

  return {
    ok: true,
    value: {
      tenantId: (rawPayload.tenantId as string).trim(),
      actorId: (rawPayload.actorId as string).trim(),
      vaultId: (rawPayload.vaultId as string).trim(),
      keyVersion: rawPayload.keyVersion as number,
      algorithm: "AES-256-GCM",
      ciphertextB64: rawPayload.ciphertextB64 as string,
      ivB64: rawPayload.ivB64 as string,
      authTagB64: rawPayload.authTagB64 as string,
      wrappedDekB64: rawPayload.wrappedDekB64 as string,
      aadHash: (rawPayload.aadHash as string).toLowerCase(),
      idempotencyKey: (rawPayload.idempotencyKey as string).trim(),
      operation,
    },
  };
};

export const computeAuditEntryHash = (
  entry: Omit<SecurityAuditLedgerEntry, "entryHash">
): string => {
  return sha256Hex(canonicalizeJson(entry));
};

export const verifyAuditLedgerChain = (
  entries: readonly SecurityAuditLedgerEntry[]
): AuditChainVerificationResult => {
  let expectedPreviousHash = GENESIS_AUDIT_HASH;

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx];
    if (entry.sequence !== idx) {
      return {
        valid: false,
        checkedCount: idx,
        brokenAtSequence: idx,
        reason: `Expected sequence ${String(idx)}, got ${String(entry.sequence)}`,
      };
    }
    if (entry.previousHash !== expectedPreviousHash) {
      return {
        valid: false,
        checkedCount: idx,
        brokenAtSequence: idx,
        reason: `Previous hash mismatch at sequence ${String(idx)}`,
      };
    }
    const { entryHash, ...unsigned } = entry;
    const recomputed = computeAuditEntryHash(unsigned);
    if (entryHash !== recomputed) {
      return {
        valid: false,
        checkedCount: idx,
        brokenAtSequence: idx,
        reason: `Entry hash mismatch (tampering detected) at sequence ${String(idx)}`,
      };
    }
    expectedPreviousHash = entryHash;
  }

  return {
    valid: true,
    checkedCount: entries.length,
    brokenAtSequence: null,
    reason: null,
  };
};

const tupleIdentityKey = (tuple: ZanzibarTuple): string => {
  return `${tuple.tenantId}|${tuple.objectType}|${tuple.objectId}|${tuple.relation}|${tuple.subjectType}|${tuple.subjectId}`;
};

const decisionCacheKey = (req: RebacEvaluationRequest): string => {
  return `${req.tenantId}|${req.actorId}|${req.vaultId}|${req.requiredRelation}`;
};

const relationSatisfies = (
  granted: VaultRelation,
  required: VaultRelation
): boolean => {
  return RELATION_IMPLIES[granted].includes(required);
};

const isVaultRelation = (
  relation: GraphRelation
): relation is VaultRelation => {
  return (
    relation === "owner" ||
    relation === "vault_editor" ||
    relation === "vault_reader"
  );
};

const toJsonResponse = <TData>(
  payload: VaultServiceResponse<TData>
): Response => {
  return new Response(JSON.stringify(payload), {
    status: payload.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": FEATURE_ID,
      "x-contract": REBAC_GRPC_CONTRACT,
      "x-degraded-mode": payload.degraded ? "true" : "false",
    },
  });
};

export const createZeroKnowledgeVaultAdapter = (
  options: VaultAdapterOptions = {}
): ZeroKnowledgeVaultAdapter => {
  const cacheTtlMs = options.cacheTtlMs ?? 30_000;
  const cacheMaxEntries = options.cacheMaxEntries ?? 1_000;
  const nowFn = options.nowFn ?? (() => Date.now());
  const eventEmitter = options.eventEmitter;

  let upstreamAvailable = options.upstreamAvailable ?? true;
  let fallbackReason: string | null = options.fallbackReason ?? null;

  const tuples = new Map<string, ZanzibarTuple>();
  const decisionCache = new Map<string, CachedRebacEntry>();
  const envelopesByVaultKey = new Map<string, StoredVaultEnvelope>();
  const vaultOwnerTenant = new Map<string, string>();
  const idempotencyStore = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly envelope: StoredVaultEnvelope;
    }
  >();
  const auditLedger: SecurityAuditLedgerEntry[] = [];
  const emittedEvents: VaultCloudEvent[] = [];

  if (options.initialTuples !== undefined) {
    for (const tuple of options.initialTuples) {
      tuples.set(tupleIdentityKey(tuple), tuple);
      if (
        tuple.objectType === "vault" &&
        !vaultOwnerTenant.has(tuple.objectId)
      ) {
        vaultOwnerTenant.set(tuple.objectId, tuple.tenantId);
      }
    }
  }

  const appendAuditEntry = (params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly vaultId: string;
    readonly action: string;
    readonly outcome: AuditOutcome;
    readonly keyVersion: number | null;
    readonly metadata: Record<string, unknown>;
  }): SecurityAuditLedgerEntry => {
    const previousHash =
      auditLedger.length === 0
        ? GENESIS_AUDIT_HASH
        : auditLedger[auditLedger.length - 1].entryHash;

    const unsigned: Omit<SecurityAuditLedgerEntry, "entryHash"> = {
      sequence: auditLedger.length,
      entity: AUDIT_LEDGER_ENTITY,
      entryId: randomUUID(),
      timestamp: new Date(nowFn()).toISOString(),
      tenantId: params.tenantId,
      actorId: params.actorId,
      vaultId: params.vaultId,
      action: params.action,
      outcome: params.outcome,
      keyVersion: params.keyVersion,
      contract: REBAC_GRPC_CONTRACT,
      metadataHash: sha256Hex(canonicalizeJson(params.metadata)),
      previousHash,
    };

    const entryHash = computeAuditEntryHash(unsigned);
    const entry: SecurityAuditLedgerEntry = {
      ...unsigned,
      entryHash,
    };
    auditLedger.push(entry);
    return entry;
  };

  const emitCloudEvent = (params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly vaultId: string;
    readonly operation: string;
    readonly outcome: AuditOutcome;
    readonly degraded: boolean;
    readonly fallbackReasonValue: string | null;
    readonly auditEntryHash: string;
  }): VaultCloudEvent => {
    const event: VaultCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      source: VAULT_ROUTE_PATH,
      type: VAULT_EVENT_TYPE,
      datacontenttype: "application/json",
      time: new Date(nowFn()).toISOString(),
      subject: `tenant/${params.tenantId}/vault/${params.vaultId}`,
      data: {
        featureId: FEATURE_ID,
        ownership: OWNERSHIP_CONTRACT,
        contract: REBAC_GRPC_CONTRACT,
        entity: AUDIT_LEDGER_ENTITY,
        tenantId: params.tenantId,
        actorId: params.actorId,
        vaultId: params.vaultId,
        operation: params.operation,
        outcome: params.outcome,
        degraded: params.degraded,
        fallbackReason: params.fallbackReasonValue,
        auditEntryHash: params.auditEntryHash,
      },
    };
    emittedEvents.push(event);
    if (eventEmitter !== undefined) {
      eventEmitter(event);
    }
    return event;
  };

  const getCachedDecision = (
    req: RebacEvaluationRequest
  ): CachedRebacEntry | null => {
    const key = decisionCacheKey(req);
    const cached = decisionCache.get(key);
    if (cached === undefined) {
      return null;
    }
    if (nowFn() >= cached.expiresAt) {
      decisionCache.delete(key);
      return null;
    }
    return cached;
  };

  const setCachedDecision = (
    req: RebacEvaluationRequest,
    decision: Omit<RebacDecision, "cached" | "latencyMs">
  ): void => {
    const key = decisionCacheKey(req);
    if (decisionCache.size >= cacheMaxEntries && !decisionCache.has(key)) {
      const oldestKey = decisionCache.keys().next().value;
      if (oldestKey !== undefined) {
        decisionCache.delete(oldestKey);
      }
    }
    decisionCache.set(key, {
      decision,
      expiresAt: nowFn() + cacheTtlMs,
    });
  };

  const resolveActorGroups = (
    tenantId: string,
    actorId: string
  ): ReadonlyMap<string, readonly string[]> => {
    const groupPaths = new Map<string, readonly string[]>();
    const queue: Array<{
      readonly id: string;
      readonly path: readonly string[];
    }> = [];

    for (const tuple of tuples.values()) {
      if (
        tuple.tenantId === tenantId &&
        tuple.objectType === "group" &&
        tuple.relation === "member" &&
        tuple.subjectType === "actor" &&
        tuple.subjectId === actorId
      ) {
        if (!groupPaths.has(tuple.objectId)) {
          const path = [`actor:${actorId}`, `group:${tuple.objectId}`];
          groupPaths.set(tuple.objectId, path);
          queue.push({ id: tuple.objectId, path });
        }
      }
    }

    while (queue.length > 0) {
      const current = queue.shift();
      if (current === undefined) {
        break;
      }
      for (const tuple of tuples.values()) {
        if (
          tuple.tenantId === tenantId &&
          tuple.objectType === "group" &&
          tuple.relation === "member" &&
          tuple.subjectType === "group" &&
          tuple.subjectId === current.id
        ) {
          if (!groupPaths.has(tuple.objectId)) {
            const nextPath = [...current.path, `group:${tuple.objectId}`];
            groupPaths.set(tuple.objectId, nextPath);
            queue.push({ id: tuple.objectId, path: nextPath });
          }
        }
      }
    }

    return groupPaths;
  };

  const evaluateZanzibarVaultAccess = (
    req: RebacEvaluationRequest
  ): RebacDecision => {
    const startedAt = performance.now();
    const cached = getCachedDecision(req);
    if (cached !== null) {
      return {
        ...cached.decision,
        cached: true,
        latencyMs: performance.now() - startedAt,
      };
    }

    let matchedRelation: VaultRelation | null = null;
    let matchedPath: readonly string[] = [];

    for (const tuple of tuples.values()) {
      if (
        tuple.tenantId === req.tenantId &&
        tuple.objectType === "vault" &&
        tuple.objectId === req.vaultId &&
        tuple.subjectType === "actor" &&
        tuple.subjectId === req.actorId &&
        isVaultRelation(tuple.relation) &&
        relationSatisfies(tuple.relation, req.requiredRelation)
      ) {
        matchedRelation = tuple.relation;
        matchedPath = [
          `actor:${req.actorId}`,
          `relation:${tuple.relation}`,
          `vault:${req.vaultId}`,
        ];
        break;
      }
    }

    if (matchedRelation === null) {
      const actorGroups = resolveActorGroups(req.tenantId, req.actorId);
      for (const tuple of tuples.values()) {
        if (
          tuple.tenantId === req.tenantId &&
          tuple.objectType === "vault" &&
          tuple.objectId === req.vaultId &&
          tuple.subjectType === "group" &&
          isVaultRelation(tuple.relation) &&
          relationSatisfies(tuple.relation, req.requiredRelation)
        ) {
          const groupPath = actorGroups.get(tuple.subjectId);
          if (groupPath !== undefined) {
            matchedRelation = tuple.relation;
            matchedPath = [
              ...groupPath,
              `relation:${tuple.relation}`,
              `vault:${req.vaultId}`,
            ];
            break;
          }
        }
      }
    }

    const baseDecision: Omit<RebacDecision, "cached" | "latencyMs"> = {
      allowed: matchedRelation !== null,
      matchedRelation,
      path: matchedPath,
      evaluatedAt: nowFn(),
      contract: REBAC_GRPC_CONTRACT,
    };

    setCachedDecision(req, baseDecision);

    return {
      ...baseDecision,
      cached: false,
      latencyMs: performance.now() - startedAt,
    };
  };

  const addTuple = (tuple: ZanzibarTuple): void => {
    tuples.set(tupleIdentityKey(tuple), tuple);
    if (tuple.objectType === "vault" && !vaultOwnerTenant.has(tuple.objectId)) {
      vaultOwnerTenant.set(tuple.objectId, tuple.tenantId);
    }
    decisionCache.clear();
  };

  const removeTuple = (tuple: ZanzibarTuple): void => {
    tuples.delete(tupleIdentityKey(tuple));
    decisionCache.clear();
  };

  const setUpstreamHealth = (
    available: boolean,
    reason: string | null = null
  ): void => {
    upstreamAvailable = available;
    fallbackReason = available
      ? null
      : (reason ?? "R08 upstream KMS/ReBAC gRPC service unavailable");
  };

  const clearDecisionCache = (): void => {
    decisionCache.clear();
  };

  const storeOrRotateEnvelope = (
    rawPayload: unknown,
    auth: AuthContext
  ): VaultServiceResponse<StoredVaultEnvelope> => {
    const validation = validateOwn19VaultEnvelope(rawPayload);
    if (!validation.ok) {
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: "unknown",
        action: "VALIDATE_ENVELOPE",
        outcome: "REJECTED",
        keyVersion: null,
        metadata: { code: validation.code, details: validation.details },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: "unknown",
        operation: "VALIDATE_ENVELOPE",
        outcome: "REJECTED",
        degraded: !upstreamAvailable,
        fallbackReasonValue: fallbackReason,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: validation.httpStatus,
        code: validation.code,
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        auditEntryHash: auditEntry.entryHash,
        error: validation.message,
        details: validation.details,
      };
    }

    const payload = validation.value;

    const existingVaultTenant = vaultOwnerTenant.get(payload.vaultId);
    if (
      payload.tenantId !== auth.tenantId ||
      payload.actorId !== auth.actorId ||
      (existingVaultTenant !== undefined &&
        existingVaultTenant !== auth.tenantId)
    ) {
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        action: payload.operation,
        outcome: "DENIED",
        keyVersion: payload.keyVersion,
        metadata: {
          reason: "CROSS_TENANT_OR_ACTOR_MISMATCH",
          requestedTenantId: payload.tenantId,
        },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        operation: payload.operation,
        outcome: "DENIED",
        degraded: !upstreamAvailable,
        fallbackReasonValue: fallbackReason,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        auditEntryHash: auditEntry.entryHash,
        error:
          "Access denied: cross-tenant or actor identity mismatch (SES-1 IDOR protection).",
      };
    }

    if (!upstreamAvailable) {
      const reason =
        fallbackReason ?? "R08 upstream KMS/ReBAC gRPC service unavailable";
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        action: payload.operation,
        outcome: "DEGRADED_BLOCKED",
        keyVersion: payload.keyVersion,
        metadata: { fallbackReason: reason },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        operation: payload.operation,
        outcome: "DEGRADED_BLOCKED",
        degraded: true,
        fallbackReasonValue: reason,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 503,
        code: "UPSTREAM_KMS_REBAC_UNAVAILABLE",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: true,
        fallbackReason: reason,
        auditEntryHash: auditEntry.entryHash,
        error:
          "Mutating vault write/key-rotation failed closed while upstream R08 KMS/ReBAC is degraded.",
      };
    }

    const requiredRelation: VaultRelation =
      payload.operation === "ROTATE_KEY" ? "owner" : "vault_editor";
    const rebacDecision = evaluateZanzibarVaultAccess({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId: payload.vaultId,
      requiredRelation,
    });

    if (!rebacDecision.allowed) {
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        action: payload.operation,
        outcome: "DENIED",
        keyVersion: payload.keyVersion,
        metadata: { requiredRelation },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        operation: payload.operation,
        outcome: "DENIED",
        degraded: false,
        fallbackReasonValue: null,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: false,
        fallbackReason: null,
        rebacCached: rebacDecision.cached,
        auditEntryHash: auditEntry.entryHash,
        error: `Access denied: actor lacks required Zanzibar relation "${requiredRelation}" on vault "${payload.vaultId}".`,
      };
    }

    const payloadFingerprint = sha256Hex(canonicalizeJson(payload));
    const idemKey = `${auth.tenantId}:${payload.idempotencyKey}`;
    const existingIdem = idempotencyStore.get(idemKey);

    if (existingIdem !== undefined) {
      if (existingIdem.fingerprint === payloadFingerprint) {
        const auditEntry = appendAuditEntry({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId: payload.vaultId,
          action: payload.operation,
          outcome: "REPLAY",
          keyVersion: payload.keyVersion,
          metadata: { idempotencyKey: payload.idempotencyKey },
        });
        emitCloudEvent({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId: payload.vaultId,
          operation: payload.operation,
          outcome: "REPLAY",
          degraded: false,
          fallbackReasonValue: null,
          auditEntryHash: auditEntry.entryHash,
        });
        return {
          ok: true,
          status: 200,
          code: "IDEMPOTENCY_REPLAY",
          featureId: FEATURE_ID,
          contract: REBAC_GRPC_CONTRACT,
          ownership: OWNERSHIP_CONTRACT,
          degraded: false,
          fallbackReason: null,
          idempotencyReplayed: true,
          rebacCached: rebacDecision.cached,
          auditEntryHash: auditEntry.entryHash,
          data: existingIdem.envelope,
        };
      }

      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        action: payload.operation,
        outcome: "CONFLICT",
        keyVersion: payload.keyVersion,
        metadata: { idempotencyKey: payload.idempotencyKey },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId: payload.vaultId,
        operation: payload.operation,
        outcome: "CONFLICT",
        degraded: false,
        fallbackReasonValue: null,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 409,
        code: "IDEMPOTENCY_CONFLICT",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: false,
        fallbackReason: null,
        rebacCached: rebacDecision.cached,
        auditEntryHash: auditEntry.entryHash,
        error:
          "Idempotency conflict: key was previously used with a different vault envelope payload.",
      };
    }

    const storedEnvelope: StoredVaultEnvelope = {
      ...payload,
      envelopeId: randomUUID(),
      storedAt: new Date(nowFn()).toISOString(),
      payloadFingerprint,
      contract: REBAC_GRPC_CONTRACT,
    };

    const vaultKey = `${auth.tenantId}:${payload.vaultId}`;
    envelopesByVaultKey.set(vaultKey, storedEnvelope);
    vaultOwnerTenant.set(payload.vaultId, auth.tenantId);
    idempotencyStore.set(idemKey, {
      fingerprint: payloadFingerprint,
      envelope: storedEnvelope,
    });

    const auditEntry = appendAuditEntry({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId: payload.vaultId,
      action: payload.operation,
      outcome: "ALLOWED",
      keyVersion: payload.keyVersion,
      metadata: {
        envelopeId: storedEnvelope.envelopeId,
        aadHash: storedEnvelope.aadHash,
        matchedRelation: rebacDecision.matchedRelation,
      },
    });

    emitCloudEvent({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId: payload.vaultId,
      operation: payload.operation,
      outcome: "ALLOWED",
      degraded: false,
      fallbackReasonValue: null,
      auditEntryHash: auditEntry.entryHash,
    });

    return {
      ok: true,
      status: 201,
      code:
        payload.operation === "ROTATE_KEY"
          ? "VAULT_KEY_ROTATED"
          : "VAULT_ENVELOPE_STORED",
      featureId: FEATURE_ID,
      contract: REBAC_GRPC_CONTRACT,
      ownership: OWNERSHIP_CONTRACT,
      degraded: false,
      fallbackReason: null,
      idempotencyReplayed: false,
      rebacCached: rebacDecision.cached,
      auditEntryHash: auditEntry.entryHash,
      data: storedEnvelope,
    };
  };

  const retrieveEnvelope = (
    vaultId: string,
    auth: AuthContext
  ): VaultServiceResponse<StoredVaultEnvelope> => {
    const existingVaultTenant = vaultOwnerTenant.get(vaultId);
    if (
      existingVaultTenant !== undefined &&
      existingVaultTenant !== auth.tenantId
    ) {
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        action: "RETRIEVE_ENVELOPE",
        outcome: "DENIED",
        keyVersion: null,
        metadata: { reason: "CROSS_TENANT_VAULT_ACCESS" },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        operation: "RETRIEVE_ENVELOPE",
        outcome: "DENIED",
        degraded: !upstreamAvailable,
        fallbackReasonValue: fallbackReason,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        auditEntryHash: auditEntry.entryHash,
        error: "Access denied: vault belongs to a different tenant.",
      };
    }

    const rebacReq: RebacEvaluationRequest = {
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId,
      requiredRelation: "vault_reader",
    };

    if (!upstreamAvailable) {
      const reason =
        fallbackReason ?? "R08 upstream KMS/ReBAC gRPC service unavailable";
      const cached = getCachedDecision(rebacReq);
      if (cached === null) {
        const auditEntry = appendAuditEntry({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId,
          action: "RETRIEVE_ENVELOPE",
          outcome: "DEGRADED_BLOCKED",
          keyVersion: null,
          metadata: { fallbackReason: reason, cacheMiss: true },
        });
        emitCloudEvent({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId,
          operation: "RETRIEVE_ENVELOPE",
          outcome: "DEGRADED_BLOCKED",
          degraded: true,
          fallbackReasonValue: reason,
          auditEntryHash: auditEntry.entryHash,
        });
        return {
          ok: false,
          status: 503,
          code: "UPSTREAM_KMS_REBAC_UNAVAILABLE",
          featureId: FEATURE_ID,
          contract: REBAC_GRPC_CONTRACT,
          ownership: OWNERSHIP_CONTRACT,
          degraded: true,
          fallbackReason: reason,
          rebacCached: false,
          auditEntryHash: auditEntry.entryHash,
          error:
            "Degraded mode: no cached ReBAC decision available for read-only vault retrieval.",
        };
      }

      if (!cached.decision.allowed) {
        const auditEntry = appendAuditEntry({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId,
          action: "RETRIEVE_ENVELOPE",
          outcome: "DENIED",
          keyVersion: null,
          metadata: { fallbackReason: reason, cachedDeny: true },
        });
        emitCloudEvent({
          tenantId: auth.tenantId,
          actorId: auth.actorId,
          vaultId,
          operation: "RETRIEVE_ENVELOPE",
          outcome: "DENIED",
          degraded: true,
          fallbackReasonValue: reason,
          auditEntryHash: auditEntry.entryHash,
        });
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          featureId: FEATURE_ID,
          contract: REBAC_GRPC_CONTRACT,
          ownership: OWNERSHIP_CONTRACT,
          degraded: true,
          fallbackReason: reason,
          rebacCached: true,
          auditEntryHash: auditEntry.entryHash,
          error: "Access denied by cached ReBAC decision.",
        };
      }

      const envelope = envelopesByVaultKey.get(`${auth.tenantId}:${vaultId}`);
      if (envelope === undefined) {
        return {
          ok: false,
          status: 404,
          code: "VAULT_ENVELOPE_NOT_FOUND",
          featureId: FEATURE_ID,
          contract: REBAC_GRPC_CONTRACT,
          ownership: OWNERSHIP_CONTRACT,
          degraded: true,
          fallbackReason: reason,
          rebacCached: true,
          error: `Vault envelope "${vaultId}" was not found.`,
        };
      }

      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        action: "RETRIEVE_ENVELOPE",
        outcome: "DEGRADED_READ",
        keyVersion: envelope.keyVersion,
        metadata: { fallbackReason: reason, rebacCached: true },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        operation: "RETRIEVE_ENVELOPE",
        outcome: "DEGRADED_READ",
        degraded: true,
        fallbackReasonValue: reason,
        auditEntryHash: auditEntry.entryHash,
      });

      return {
        ok: true,
        status: 200,
        code: "VAULT_ENVELOPE_RETRIEVED_DEGRADED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: true,
        fallbackReason: reason,
        rebacCached: true,
        auditEntryHash: auditEntry.entryHash,
        data: envelope,
      };
    }

    const decision = evaluateZanzibarVaultAccess(rebacReq);
    if (!decision.allowed) {
      const auditEntry = appendAuditEntry({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        action: "RETRIEVE_ENVELOPE",
        outcome: "DENIED",
        keyVersion: null,
        metadata: { requiredRelation: "vault_reader" },
      });
      emitCloudEvent({
        tenantId: auth.tenantId,
        actorId: auth.actorId,
        vaultId,
        operation: "RETRIEVE_ENVELOPE",
        outcome: "DENIED",
        degraded: false,
        fallbackReasonValue: null,
        auditEntryHash: auditEntry.entryHash,
      });
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: false,
        fallbackReason: null,
        rebacCached: decision.cached,
        auditEntryHash: auditEntry.entryHash,
        error: `Access denied: actor lacks "vault_reader" relation on vault "${vaultId}".`,
      };
    }

    const envelope = envelopesByVaultKey.get(`${auth.tenantId}:${vaultId}`);
    if (envelope === undefined) {
      return {
        ok: false,
        status: 404,
        code: "VAULT_ENVELOPE_NOT_FOUND",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: false,
        fallbackReason: null,
        rebacCached: decision.cached,
        error: `Vault envelope "${vaultId}" was not found.`,
      };
    }

    const auditEntry = appendAuditEntry({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId,
      action: "RETRIEVE_ENVELOPE",
      outcome: "ALLOWED",
      keyVersion: envelope.keyVersion,
      metadata: {
        envelopeId: envelope.envelopeId,
        matchedRelation: decision.matchedRelation,
      },
    });
    emitCloudEvent({
      tenantId: auth.tenantId,
      actorId: auth.actorId,
      vaultId,
      operation: "RETRIEVE_ENVELOPE",
      outcome: "ALLOWED",
      degraded: false,
      fallbackReasonValue: null,
      auditEntryHash: auditEntry.entryHash,
    });

    return {
      ok: true,
      status: 200,
      code: "VAULT_ENVELOPE_RETRIEVED",
      featureId: FEATURE_ID,
      contract: REBAC_GRPC_CONTRACT,
      ownership: OWNERSHIP_CONTRACT,
      degraded: false,
      fallbackReason: null,
      rebacCached: decision.cached,
      auditEntryHash: auditEntry.entryHash,
      data: envelope,
    };
  };

  const extractAuthHeaders = (
    request: VaultHttpRequest
  ): AuthContext | null => {
    const tenantId = request.headers.get("x-tenant-id");
    const actorId = request.headers.get("x-actor-id");
    if (!isNonEmptyString(tenantId) || !isNonEmptyString(actorId)) {
      return null;
    }
    return {
      tenantId: tenantId.trim(),
      actorId: actorId.trim(),
    };
  };

  const handleLoader = async ({
    request,
  }: VaultRouteArgs): Promise<Response> => {
    const auth = extractAuthHeaders(request);
    if (auth === null) {
      return toJsonResponse({
        ok: false,
        status: 401,
        code: "MISSING_AUTH_CONTEXT",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        error: "Headers x-tenant-id and x-actor-id are required.",
      });
    }

    const url = new URL(request.url);
    const vaultId = url.searchParams.get("vaultId");
    if (!isNonEmptyString(vaultId)) {
      return toJsonResponse({
        ok: false,
        status: 400,
        code: "MISSING_VAULT_ID",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        error: "Query parameter vaultId is required.",
      });
    }

    const result = retrieveEnvelope(vaultId.trim(), auth);
    return toJsonResponse(result);
  };

  const handleAction = async ({
    request,
  }: VaultRouteArgs): Promise<Response> => {
    const auth = extractAuthHeaders(request);
    if (auth === null) {
      return toJsonResponse({
        ok: false,
        status: 401,
        code: "MISSING_AUTH_CONTEXT",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        error: "Headers x-tenant-id and x-actor-id are required.",
      });
    }

    if (request.method.toUpperCase() !== "POST") {
      return toJsonResponse({
        ok: false,
        status: 405,
        code: "METHOD_NOT_ALLOWED",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        error:
          "Only POST is supported for vault envelope writes and rotations.",
      });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return toJsonResponse({
        ok: false,
        status: 400,
        code: "INVALID_JSON_BODY",
        featureId: FEATURE_ID,
        contract: REBAC_GRPC_CONTRACT,
        ownership: OWNERSHIP_CONTRACT,
        degraded: !upstreamAvailable,
        fallbackReason,
        error: "Request body must be valid JSON.",
      });
    }

    const result = storeOrRotateEnvelope(body, auth);
    return toJsonResponse(result);
  };

  return {
    addTuple,
    removeTuple,
    setUpstreamHealth,
    clearDecisionCache,
    evaluateZanzibarVaultAccess,
    storeOrRotateEnvelope,
    retrieveEnvelope,
    getAuditLedger: () => [...auditLedger],
    verifyAuditLedger: () => verifyAuditLedgerChain(auditLedger),
    getEmittedEvents: () => [...emittedEvents],
    handleLoader,
    handleAction,
  };
};

export const defaultZeroKnowledgeVaultAdapter: ZeroKnowledgeVaultAdapter =
  createZeroKnowledgeVaultAdapter();

export const handleZeroKnowledgeVaultLoader = async (
  args: VaultRouteArgs
): Promise<Response> => {
  return defaultZeroKnowledgeVaultAdapter.handleLoader(args);
};

export const handleZeroKnowledgeVaultAction = async (
  args: VaultRouteArgs
): Promise<Response> => {
  return defaultZeroKnowledgeVaultAdapter.handleAction(args);
};

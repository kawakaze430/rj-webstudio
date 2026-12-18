import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomUUID,
  sign,
  timingSafeEqual,
  verify,
} from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  F05_ERROR_CODES,
  F05_STATUS,
  POLICY_RULE_EFFECT,
  R05_F05_CONTRACT_REFS,
  canonicalizeJson,
  compareSemver,
} from "./component_marketplace_variants_schema";
import type {
  AuditChainEntry,
  ComponentVariantSpec,
  Ed25519Attestation,
  F05ErrorCode,
  F05Status,
  MarketplaceVariantRequest,
  MarketplaceVariantResponse,
  PersistedF05StateRecord,
  PolicyDagRule,
  VariantEvaluationResult,
} from "./component_marketplace_variants_schema";

export class MarketplaceDomainError extends Error {
  public readonly code: F05ErrorCode;
  public readonly statusCode: number;
  public readonly details?: Readonly<Record<string, string>>;

  public constructor(
    code: F05ErrorCode,
    message: string,
    statusCode: number,
    details?: Readonly<Record<string, string>>
  ) {
    super(message);
    this.name = "MarketplaceDomainError";
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export interface Ed25519KeyPair {
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
}

export interface AuditChainIntegrityReport {
  readonly valid: boolean;
  readonly checkedEntries: number;
  readonly brokenAtSequence: number | null;
}

export type TenantRecordLookupResult =
  | { readonly status: "OK"; readonly record: PersistedF05StateRecord }
  | { readonly status: "NOT_FOUND" }
  | { readonly status: "FORBIDDEN" };

export interface DagSortSuccess {
  readonly ok: true;
  readonly order: readonly string[];
}

export interface DagSortFailure {
  readonly ok: false;
  readonly code: F05ErrorCode;
  readonly message: string;
}

export type DagSortResult = DagSortSuccess | DagSortFailure;

interface CachedVariantEvaluation {
  readonly allowed: boolean;
  readonly matchedRules: readonly string[];
  readonly deniedByRules: readonly string[];
  readonly signatureVerified: boolean;
  readonly contentDigestSha256: string;
  readonly matrixKey: string;
}

export const AUDIT_CHAIN_GENESIS_SEED = "R05-F05:OWN-13:AUDIT-GENESIS:v1";

export const computeSha256Hex = (payload: string | Uint8Array): string => {
  return createHash("sha256").update(payload).digest("hex");
};

export const AUDIT_CHAIN_GENESIS_CHECKSUM = computeSha256Hex(
  AUDIT_CHAIN_GENESIS_SEED
);

export const computeVariantContentDigest = (
  variant: ComponentVariantSpec
): string => {
  const canonicalPayload = canonicalizeJson({
    variantId: variant.variantId,
    componentId: variant.componentId,
    version: variant.version,
    axes: variant.axes,
    tokens: variant.tokens,
    astTags: variant.astTags,
    capabilities: [...variant.capabilities].sort(),
  });
  return computeSha256Hex(canonicalPayload);
};

export const computePackageContentDigest = (
  marketplacePackageId: string,
  variants: readonly ComponentVariantSpec[]
): string => {
  const variantDigests = variants
    .map((variant) => ({
      variantId: variant.variantId,
      digest: computeVariantContentDigest(variant),
    }))
    .sort((left, right) => left.variantId.localeCompare(right.variantId));

  return computeSha256Hex(
    canonicalizeJson({
      marketplacePackageId,
      variants: variantDigests,
    })
  );
};

export const computeVariantMatrixKey = (
  variant: ComponentVariantSpec
): string => {
  const sortedAxes = Object.keys(variant.axes)
    .sort()
    .map((key) => `${key}=${variant.axes[key] ?? ""}`)
    .join("&");
  return `${variant.componentId}@${variant.version}|${sortedAxes}`;
};

export const generateEd25519KeyPair = (): Ed25519KeyPair => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
};

export const signVariantBundleEd25519 = (params: {
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly publicKeyPem: string;
  readonly marketplacePackageId: string;
  readonly variants: readonly ComponentVariantSpec[];
  readonly signedAt?: string;
}): Ed25519Attestation => {
  const contentDigestSha256 = computePackageContentDigest(
    params.marketplacePackageId,
    params.variants
  );
  const privateKey = createPrivateKey(params.privateKeyPem);
  const signatureBuffer = sign(
    null,
    Buffer.from(contentDigestSha256, "utf8"),
    privateKey
  );
  return {
    keyId: params.keyId,
    publicKeyPem: params.publicKeyPem,
    signatureBase64: signatureBuffer.toString("base64"),
    contentDigestSha256,
    signedAt: params.signedAt ?? new Date().toISOString(),
  };
};

export const verifyEd25519Attestation = (
  attestation: Ed25519Attestation,
  expectedDigestSha256: string
): boolean => {
  try {
    const expectedBuf = Buffer.from(expectedDigestSha256.toLowerCase(), "utf8");
    const providedBuf = Buffer.from(
      attestation.contentDigestSha256.toLowerCase(),
      "utf8"
    );
    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      return false;
    }

    const publicKey = createPublicKey(attestation.publicKeyPem);
    const signatureBuffer = Buffer.from(attestation.signatureBase64, "base64");
    return verify(null, expectedBuf, publicKey, signatureBuffer);
  } catch {
    return false;
  }
};

export const topologicalSortPolicyDag = (
  rules: readonly PolicyDagRule[]
): DagSortResult => {
  const ruleMap = new Map<string, PolicyDagRule>();
  for (const rule of rules) {
    ruleMap.set(rule.ruleId, rule);
  }

  const inDegree = new Map<string, number>();
  const adjacency = new Map<string, string[]>();

  for (const rule of rules) {
    inDegree.set(rule.ruleId, 0);
    adjacency.set(rule.ruleId, []);
  }

  for (const rule of rules) {
    for (const depId of rule.dependsOn) {
      if (!ruleMap.has(depId)) {
        return {
          ok: false,
          code: F05_ERROR_CODES.OWN13_POLICY_BOUNDARY_DENIED,
          message: `Policy rule "${rule.ruleId}" references missing dependency "${depId}" (fail-closed)`,
        };
      }
      const neighbors = adjacency.get(depId);
      if (neighbors !== undefined) {
        neighbors.push(rule.ruleId);
      }
      inDegree.set(rule.ruleId, (inDegree.get(rule.ruleId) ?? 0) + 1);
    }
  }

  const ready: string[] = [];
  for (const [ruleId, degree] of inDegree.entries()) {
    if (degree === 0) {
      ready.push(ruleId);
    }
  }
  ready.sort();

  const order: string[] = [];
  while (ready.length > 0) {
    const current = ready.shift();
    if (current === undefined) {
      break;
    }
    order.push(current);

    const neighbors = adjacency.get(current) ?? [];
    for (const nextId of neighbors) {
      const nextDegree = (inDegree.get(nextId) ?? 1) - 1;
      inDegree.set(nextId, nextDegree);
      if (nextDegree === 0) {
        ready.push(nextId);
        ready.sort();
      }
    }
  }

  if (order.length !== rules.length) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_POLICY_CYCLE_DETECTED,
      message: "Cycle detected in policy governance DAG (fail-closed)",
    };
  }

  return { ok: true, order };
};

const evaluateRulePredicate = (
  variant: ComponentVariantSpec,
  rule: PolicyDagRule
): boolean => {
  const capabilitySet = new Set(variant.capabilities);

  if (rule.minSemver !== undefined) {
    if (compareSemver(variant.version, rule.minSemver) < 0) {
      return false;
    }
  }

  if (rule.requiredCapabilities !== undefined) {
    for (const reqCap of rule.requiredCapabilities) {
      if (!capabilitySet.has(reqCap)) {
        return false;
      }
    }
  }

  if (rule.forbiddenCapabilities !== undefined) {
    for (const forbiddenCap of rule.forbiddenCapabilities) {
      if (capabilitySet.has(forbiddenCap)) {
        return false;
      }
    }
  }

  if (rule.allowedTokenPrefixes !== undefined) {
    for (const token of variant.tokens) {
      const prefixAllowed = rule.allowedTokenPrefixes.some((prefix) =>
        token.tokenRef.startsWith(prefix)
      );
      if (!prefixAllowed) {
        return false;
      }
    }
  }

  return true;
};

export const evaluateVariantAgainstPolicyDag = (
  variant: ComponentVariantSpec,
  rules: readonly PolicyDagRule[],
  dagOrder: readonly string[]
): {
  readonly allowed: boolean;
  readonly matchedRules: readonly string[];
  readonly deniedByRules: readonly string[];
} => {
  if (rules.length === 0 || dagOrder.length === 0) {
    return {
      allowed: false,
      matchedRules: [],
      deniedByRules: ["FAIL_CLOSED_EMPTY_POLICY_DAG"],
    };
  }

  const ruleById = new Map<string, PolicyDagRule>();
  for (const rule of rules) {
    ruleById.set(rule.ruleId, rule);
  }

  const rulePassed = new Map<string, boolean>();
  const matchedRules: string[] = [];
  const deniedByRules: string[] = [];
  let hasExplicitAllow = false;

  for (const ruleId of dagOrder) {
    const rule = ruleById.get(ruleId);
    if (rule === undefined) {
      deniedByRules.push(`FAIL_CLOSED_MISSING_RULE:${ruleId}`);
      continue;
    }

    const dependenciesSatisfied = rule.dependsOn.every(
      (depId) => rulePassed.get(depId) === true
    );
    if (!dependenciesSatisfied) {
      rulePassed.set(ruleId, false);
      deniedByRules.push(`${ruleId}:dependency_failed`);
      continue;
    }

    const predicateMatched = evaluateRulePredicate(variant, rule);
    if (rule.effect === POLICY_RULE_EFFECT.DENY) {
      if (predicateMatched) {
        rulePassed.set(ruleId, false);
        deniedByRules.push(ruleId);
      } else {
        rulePassed.set(ruleId, true);
        matchedRules.push(ruleId);
      }
    } else {
      if (predicateMatched) {
        rulePassed.set(ruleId, true);
        matchedRules.push(ruleId);
        hasExplicitAllow = true;
      } else {
        rulePassed.set(ruleId, false);
        deniedByRules.push(ruleId);
      }
    }
  }

  return {
    allowed: hasExplicitAllow && deniedByRules.length === 0,
    matchedRules,
    deniedByRules,
  };
};

export const computeAuditEntryChecksum = (params: {
  readonly sequence: number;
  readonly recordId: string;
  readonly tenantId: string;
  readonly action: string;
  readonly payloadHash: string;
  readonly previousChecksum: string;
  readonly timestamp: string;
}): string => {
  return computeSha256Hex(
    canonicalizeJson({
      sequence: params.sequence,
      recordId: params.recordId,
      tenantId: params.tenantId,
      action: params.action,
      payloadHash: params.payloadHash,
      previousChecksum: params.previousChecksum,
      timestamp: params.timestamp,
    })
  );
};

export const verifyAuditChainEntries = (
  entries: readonly AuditChainEntry[]
): AuditChainIntegrityReport => {
  let expectedPrevious = AUDIT_CHAIN_GENESIS_CHECKSUM;

  for (let idx = 0; idx < entries.length; idx += 1) {
    const entry = entries[idx];
    if (entry === undefined) {
      return {
        valid: false,
        checkedEntries: idx,
        brokenAtSequence: idx + 1,
      };
    }

    const expectedSequence = idx + 1;
    if (
      entry.sequence !== expectedSequence ||
      entry.previousChecksum !== expectedPrevious
    ) {
      return {
        valid: false,
        checkedEntries: idx + 1,
        brokenAtSequence: entry.sequence,
      };
    }

    const recomputed = computeAuditEntryChecksum({
      sequence: entry.sequence,
      recordId: entry.recordId,
      tenantId: entry.tenantId,
      action: entry.action,
      payloadHash: entry.payloadHash,
      previousChecksum: entry.previousChecksum,
      timestamp: entry.timestamp,
    });
    if (recomputed !== entry.checksum) {
      return {
        valid: false,
        checkedEntries: idx + 1,
        brokenAtSequence: entry.sequence,
      };
    }

    expectedPrevious = entry.checksum;
  }

  return {
    valid: true,
    checkedEntries: entries.length,
    brokenAtSequence: null,
  };
};

export interface ComponentMarketplaceServiceOptions {
  readonly maxCacheEntries?: number;
}

export class ComponentMarketplaceVariantsService {
  private readonly recordsById: Map<string, PersistedF05StateRecord>;
  private readonly recordIdByTenantIdempotency: Map<string, string>;
  private readonly responseByRecordId: Map<string, MarketplaceVariantResponse>;
  private readonly inFlightByTenantIdempotency: Map<
    string,
    Promise<MarketplaceVariantResponse>
  >;
  private readonly verificationCache: Map<string, CachedVariantEvaluation>;
  private readonly auditChain: AuditChainEntry[];
  private readonly maxCacheEntries: number;

  public constructor(options?: ComponentMarketplaceServiceOptions) {
    this.recordsById = new Map();
    this.recordIdByTenantIdempotency = new Map();
    this.responseByRecordId = new Map();
    this.inFlightByTenantIdempotency = new Map();
    this.verificationCache = new Map();
    this.auditChain = [];
    this.maxCacheEntries = options?.maxCacheEntries ?? 4096;
  }

  private getIdempotencyCompositeKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => {
    return `${tenantId}::${idempotencyKey}`;
  };

  private appendAuditEntry = (params: {
    readonly recordId: string;
    readonly tenantId: string;
    readonly action: string;
    readonly payloadJson: string;
    readonly timestamp: string;
  }): AuditChainEntry => {
    const previousEntry = this.auditChain[this.auditChain.length - 1];
    const previousChecksum =
      previousEntry !== undefined
        ? previousEntry.checksum
        : AUDIT_CHAIN_GENESIS_CHECKSUM;
    const sequence = this.auditChain.length + 1;
    const payloadHash = computeSha256Hex(params.payloadJson);
    const checksum = computeAuditEntryChecksum({
      sequence,
      recordId: params.recordId,
      tenantId: params.tenantId,
      action: params.action,
      payloadHash,
      previousChecksum,
      timestamp: params.timestamp,
    });

    const entry: AuditChainEntry = {
      sequence,
      recordId: params.recordId,
      tenantId: params.tenantId,
      action: params.action,
      payloadHash,
      previousChecksum,
      checksum,
      timestamp: params.timestamp,
    };
    this.auditChain.push(entry);
    return entry;
  };

  private setCacheEntry = (
    key: string,
    value: CachedVariantEvaluation
  ): void => {
    if (this.verificationCache.size >= this.maxCacheEntries) {
      const oldestKey = this.verificationCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.verificationCache.delete(oldestKey);
      }
    }
    this.verificationCache.set(key, value);
  };

  private evaluateCoreSynchronously = (
    request: MarketplaceVariantRequest,
    fallbackUsed: boolean,
    fallbackReason?: string
  ): MarketplaceVariantResponse => {
    const startMs = performance.now();

    const dagSort = topologicalSortPolicyDag(request.policyDag);
    if (!dagSort.ok) {
      throw new MarketplaceDomainError(dagSort.code, dagSort.message, 422);
    }

    const packageDigest = computePackageContentDigest(
      request.marketplacePackageId,
      request.variants
    );
    const policyDagDigest = computeSha256Hex(
      canonicalizeJson(request.policyDag)
    );
    const attestationDigest =
      request.attestation !== undefined
        ? computeSha256Hex(canonicalizeJson(request.attestation))
        : "UNSIGNED";

    let bundleSignatureVerified = false;
    if (request.attestation !== undefined) {
      const verified = verifyEd25519Attestation(
        request.attestation,
        packageDigest
      );
      if (!verified) {
        throw new MarketplaceDomainError(
          F05_ERROR_CODES.OWN13_SIGNATURE_VERIFICATION_FAILED,
          "Ed25519 cryptographic attestation verification failed (fail-closed)",
          422,
          {
            keyId: request.attestation.keyId,
            expectedDigest: packageDigest,
          }
        );
      }
      bundleSignatureVerified = true;
    } else if (request.requireSignature === true) {
      throw new MarketplaceDomainError(
        F05_ERROR_CODES.OWN13_SIGNATURE_VERIFICATION_FAILED,
        "Ed25519 cryptographic attestation is required but missing (fail-closed)",
        422
      );
    }

    const evaluatedVariants: VariantEvaluationResult[] = [];
    const variantMatrix: Record<string, string> = {};
    let cacheHits = 0;

    for (const variant of request.variants) {
      const variantStartMs = performance.now();
      const computedDigest = computeVariantContentDigest(variant);

      if (
        variant.sourceDigest !== undefined &&
        variant.sourceDigest !== computedDigest
      ) {
        throw new MarketplaceDomainError(
          F05_ERROR_CODES.OWN13_SIGNATURE_VERIFICATION_FAILED,
          `Variant "${variant.variantId}" sourceDigest mismatch (fail-closed)`,
          422,
          {
            variantId: variant.variantId,
            expectedDigest: computedDigest,
            providedDigest: variant.sourceDigest,
          }
        );
      }

      const cacheKey = computeSha256Hex(
        `${request.tenantId}:${computedDigest}:${policyDagDigest}:${attestationDigest}`
      );
      const cached = this.verificationCache.get(cacheKey);
      if (cached !== undefined) {
        cacheHits += 1;
        const latencyMs = performance.now() - variantStartMs;
        evaluatedVariants.push({
          variantId: variant.variantId,
          componentId: variant.componentId,
          version: variant.version,
          matrixKey: cached.matrixKey,
          contentDigestSha256: cached.contentDigestSha256,
          allowed: cached.allowed,
          matchedRules: cached.matchedRules,
          deniedByRules: cached.deniedByRules,
          signatureVerified: cached.signatureVerified,
          cached: true,
          latencyMs,
        });
        if (cached.allowed) {
          variantMatrix[cached.matrixKey] = variant.variantId;
        }
        continue;
      }

      const dagEval = evaluateVariantAgainstPolicyDag(
        variant,
        request.policyDag,
        dagSort.order
      );
      const matrixKey = computeVariantMatrixKey(variant);
      const cacheEntry: CachedVariantEvaluation = {
        allowed: dagEval.allowed,
        matchedRules: dagEval.matchedRules,
        deniedByRules: dagEval.deniedByRules,
        signatureVerified: bundleSignatureVerified,
        contentDigestSha256: computedDigest,
        matrixKey,
      };
      this.setCacheEntry(cacheKey, cacheEntry);

      const latencyMs = performance.now() - variantStartMs;
      evaluatedVariants.push({
        variantId: variant.variantId,
        componentId: variant.componentId,
        version: variant.version,
        matrixKey,
        contentDigestSha256: computedDigest,
        allowed: dagEval.allowed,
        matchedRules: dagEval.matchedRules,
        deniedByRules: dagEval.deniedByRules,
        signatureVerified: bundleSignatureVerified,
        cached: false,
        latencyMs,
      });
      if (dagEval.allowed) {
        variantMatrix[matrixKey] = variant.variantId;
      }
    }

    const allAllowed = evaluatedVariants.every((item) => item.allowed);
    let status: F05Status;
    if (fallbackUsed) {
      status = allAllowed ? F05_STATUS.FALLBACK : F05_STATUS.REJECTED;
    } else {
      status = allAllowed ? F05_STATUS.VERIFIED : F05_STATUS.REJECTED;
    }

    const recordId = `f05_${randomUUID()}`;
    const timestamp = new Date().toISOString();
    const evaluationLatencyMs = performance.now() - startMs;
    const cacheHitRate =
      evaluatedVariants.length > 0 ? cacheHits / evaluatedVariants.length : 0;

    const payloadJson = canonicalizeJson({
      marketplacePackageId: request.marketplacePackageId,
      status,
      fallbackUsed,
      ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      contractRefs: R05_F05_CONTRACT_REFS,
      dagOrder: dagSort.order,
      variantMatrix,
      evaluatedVariants: evaluatedVariants.map((item) => ({
        variantId: item.variantId,
        componentId: item.componentId,
        version: item.version,
        matrixKey: item.matrixKey,
        contentDigestSha256: item.contentDigestSha256,
        allowed: item.allowed,
        matchedRules: item.matchedRules,
        deniedByRules: item.deniedByRules,
        signatureVerified: item.signatureVerified,
      })),
    });

    const auditEntry = this.appendAuditEntry({
      recordId,
      tenantId: request.tenantId,
      action: fallbackUsed
        ? "EVALUATE_OFFLINE_FALLBACK"
        : "EVALUATE_AND_PERSIST",
      payloadJson,
      timestamp,
    });

    const persistedRecord: PersistedF05StateRecord = {
      id: recordId,
      tenant_id: request.tenantId,
      idempotency_key: request.idempotencyKey,
      status,
      payload_json: payloadJson,
      audit_checksum: auditEntry.checksum,
      created_at: timestamp,
      updated_at: timestamp,
    };

    const compositeKey = this.getIdempotencyCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );
    this.recordsById.set(recordId, persistedRecord);
    this.recordIdByTenantIdempotency.set(compositeKey, recordId);

    const response: MarketplaceVariantResponse = {
      recordId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status,
      replayed: false,
      fallbackUsed,
      contractRefs: R05_F05_CONTRACT_REFS,
      marketplacePackageId: request.marketplacePackageId,
      evaluatedVariants,
      variantMatrix,
      dagOrder: dagSort.order,
      auditChecksum: auditEntry.checksum,
      auditChainLength: this.auditChain.length,
      evaluationLatencyMs,
      cacheHitRate,
      createdAt: timestamp,
      updatedAt: timestamp,
    };

    this.responseByRecordId.set(recordId, response);
    return response;
  };

  public evaluateAndPersist = async (
    request: MarketplaceVariantRequest,
    options?: { readonly beforeEvaluateHook?: () => Promise<void> }
  ): Promise<MarketplaceVariantResponse> => {
    const compositeKey = this.getIdempotencyCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );

    const existingRecordId = this.recordIdByTenantIdempotency.get(compositeKey);
    if (existingRecordId !== undefined) {
      const existingResponse = this.responseByRecordId.get(existingRecordId);
      if (existingResponse !== undefined) {
        return {
          ...existingResponse,
          replayed: true,
        };
      }
    }

    const existingInFlight = this.inFlightByTenantIdempotency.get(compositeKey);
    if (existingInFlight !== undefined) {
      const sharedResult = await existingInFlight;
      return {
        ...sharedResult,
        replayed: true,
      };
    }

    const executionPromise = (async (): Promise<MarketplaceVariantResponse> => {
      if (options?.beforeEvaluateHook !== undefined) {
        await options.beforeEvaluateHook();
      }
      return this.evaluateCoreSynchronously(request, false);
    })();

    this.inFlightByTenantIdempotency.set(compositeKey, executionPromise);
    try {
      return await executionPromise;
    } finally {
      this.inFlightByTenantIdempotency.delete(compositeKey);
    }
  };

  public executeDeterministicOfflineFallback = (
    request: MarketplaceVariantRequest,
    reason: string
  ): MarketplaceVariantResponse => {
    const compositeKey = this.getIdempotencyCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );
    const existingRecordId = this.recordIdByTenantIdempotency.get(compositeKey);
    if (existingRecordId !== undefined) {
      const existingResponse = this.responseByRecordId.get(existingRecordId);
      if (existingResponse !== undefined) {
        return {
          ...existingResponse,
          replayed: true,
        };
      }
    }
    return this.evaluateCoreSynchronously(request, true, reason);
  };

  public getRecordForTenant = (
    recordId: string,
    requestingTenantId: string
  ): TenantRecordLookupResult => {
    const record = this.recordsById.get(recordId);
    if (record === undefined) {
      return { status: "NOT_FOUND" };
    }
    if (record.tenant_id !== requestingTenantId) {
      return { status: "FORBIDDEN" };
    }
    return { status: "OK", record };
  };

  public listRecordsForTenant = (
    tenantId: string
  ): readonly PersistedF05StateRecord[] => {
    const results: PersistedF05StateRecord[] = [];
    for (const record of this.recordsById.values()) {
      if (record.tenant_id === tenantId) {
        results.push(record);
      }
    }
    return results;
  };

  public getAuditChain = (): readonly AuditChainEntry[] => {
    return [...this.auditChain];
  };

  public verifyAuditChainIntegrity = (): AuditChainIntegrityReport => {
    return verifyAuditChainEntries(this.auditChain);
  };

  public clearVerificationCache = (): void => {
    this.verificationCache.clear();
  };
}

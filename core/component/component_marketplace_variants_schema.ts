export const R05_F05_FEATURE_ID = "R05-F05" as const;
export const R05_F05_OWNER = "OWN-13" as const;
export const R05_F05_CONTRACT_REFS = [
  "contracts.design.tokens.dtcg.v1",
  "contracts.ast.tagger.v1",
] as const;
export const R05_F05_EVENT_TYPE =
  "com.atelier.r05.component_marketplace_variants.v1" as const;
export const R05_F05_ENDPOINT =
  "/api/v2/rj_webstudio/component-marketplace-variants" as const;
export const R05_F05_ENTITY_TABLE = "rj_webstudio_core_f05_state_f05" as const;
export const MAX_PAYLOAD_BYTES = 1024 * 1024;
export const MAX_VALIDATION_DEPTH = 32;

export const F05_STATUS = {
  PENDING: "PENDING",
  VERIFIED: "VERIFIED",
  REJECTED: "REJECTED",
  FALLBACK: "FALLBACK",
} as const;

export type F05Status = (typeof F05_STATUS)[keyof typeof F05_STATUS];

export const F05_ERROR_CODES = {
  OWN13_FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  OWN13_RESOURCE_NOT_FOUND: "OWN13_RESOURCE_NOT_FOUND",
  OWN13_INVALID_PAYLOAD: "OWN13_INVALID_PAYLOAD",
  OWN13_PAYLOAD_TOO_LARGE: "OWN13_PAYLOAD_TOO_LARGE",
  OWN13_PROTOTYPE_POLLUTION_BLOCKED: "OWN13_PROTOTYPE_POLLUTION_BLOCKED",
  OWN13_POLICY_CYCLE_DETECTED: "OWN13_POLICY_CYCLE_DETECTED",
  OWN13_POLICY_BOUNDARY_DENIED: "OWN13_POLICY_BOUNDARY_DENIED",
  OWN13_SIGNATURE_VERIFICATION_FAILED: "OWN13_SIGNATURE_VERIFICATION_FAILED",
  OWN13_PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  OWN13_FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
  OWN13_METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
} as const;

export type F05ErrorCode =
  (typeof F05_ERROR_CODES)[keyof typeof F05_ERROR_CODES];

export interface DesignTokenBinding {
  readonly tokenRef: string;
  readonly contract: "contracts.design.tokens.dtcg.v1";
  readonly value: string;
}

export interface AstTagBinding {
  readonly tagName: string;
  readonly contract: "contracts.ast.tagger.v1";
  readonly attributes: Readonly<Record<string, string>>;
}

export interface ComponentVariantSpec {
  readonly variantId: string;
  readonly componentId: string;
  readonly version: string;
  readonly axes: Readonly<Record<string, string>>;
  readonly tokens: readonly DesignTokenBinding[];
  readonly astTags: readonly AstTagBinding[];
  readonly capabilities: readonly string[];
  readonly sourceDigest?: string;
}

export const POLICY_RULE_EFFECT = {
  ALLOW: "ALLOW",
  DENY: "DENY",
} as const;

export type PolicyRuleEffect =
  (typeof POLICY_RULE_EFFECT)[keyof typeof POLICY_RULE_EFFECT];

export interface PolicyDagRule {
  readonly ruleId: string;
  readonly dependsOn: readonly string[];
  readonly effect: PolicyRuleEffect;
  readonly requiredCapabilities?: readonly string[];
  readonly forbiddenCapabilities?: readonly string[];
  readonly allowedTokenPrefixes?: readonly string[];
  readonly minSemver?: string;
  readonly failClosedOnMissing?: boolean;
}

export interface Ed25519Attestation {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly signatureBase64: string;
  readonly contentDigestSha256: string;
  readonly signedAt: string;
}

export interface MarketplaceVariantRequest {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly correlationId?: string;
  readonly marketplacePackageId: string;
  readonly variants: readonly ComponentVariantSpec[];
  readonly policyDag: readonly PolicyDagRule[];
  readonly attestation?: Ed25519Attestation;
  readonly requireSignature?: boolean;
}

export interface VariantEvaluationResult {
  readonly variantId: string;
  readonly componentId: string;
  readonly version: string;
  readonly matrixKey: string;
  readonly contentDigestSha256: string;
  readonly allowed: boolean;
  readonly matchedRules: readonly string[];
  readonly deniedByRules: readonly string[];
  readonly signatureVerified: boolean;
  readonly cached: boolean;
  readonly latencyMs: number;
}

export interface AuditChainEntry {
  readonly sequence: number;
  readonly recordId: string;
  readonly tenantId: string;
  readonly action: string;
  readonly payloadHash: string;
  readonly previousChecksum: string;
  readonly checksum: string;
  readonly timestamp: string;
}

export interface PersistedF05StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F05Status;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface MarketplaceVariantResponse {
  readonly recordId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F05Status;
  readonly replayed: boolean;
  readonly fallbackUsed: boolean;
  readonly contractRefs: readonly string[];
  readonly marketplacePackageId: string;
  readonly evaluatedVariants: readonly VariantEvaluationResult[];
  readonly variantMatrix: Readonly<Record<string, string>>;
  readonly dagOrder: readonly string[];
  readonly auditChecksum: string;
  readonly auditChainLength: number;
  readonly evaluationLatencyMs: number;
  readonly cacheHitRate: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: F05ErrorCode;
      readonly message: string;
      readonly details?: Readonly<Record<string, string>>;
    };

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const SEMVER_REGEX =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

export const isValidSemver = (value: string): boolean => {
  return SEMVER_REGEX.test(value);
};

export const compareSemver = (left: string, right: string): number => {
  const leftMatch = SEMVER_REGEX.exec(left);
  const rightMatch = SEMVER_REGEX.exec(right);
  if (leftMatch === null || rightMatch === null) {
    throw new Error(`Invalid SemVer comparison: "${left}" vs "${right}"`);
  }

  for (let idx = 1; idx <= 3; idx += 1) {
    const leftNum = parseInt(leftMatch[idx] ?? "0", 10);
    const rightNum = parseInt(rightMatch[idx] ?? "0", 10);
    if (leftNum !== rightNum) {
      return leftNum > rightNum ? 1 : -1;
    }
  }

  const leftPre = leftMatch[4];
  const rightPre = rightMatch[4];
  if (leftPre === undefined && rightPre === undefined) {
    return 0;
  }
  if (leftPre === undefined) {
    return 1;
  }
  if (rightPre === undefined) {
    return -1;
  }
  if (leftPre === rightPre) {
    return 0;
  }
  return leftPre > rightPre ? 1 : -1;
};

export const hasPrototypePollution = (input: unknown, depth = 0): boolean => {
  if (depth > MAX_VALIDATION_DEPTH) {
    return true;
  }
  if (input === null || typeof input !== "object") {
    return false;
  }
  if (Array.isArray(input)) {
    for (const item of input) {
      if (hasPrototypePollution(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }

  const keys = Object.getOwnPropertyNames(input);
  for (const key of keys) {
    if (DANGEROUS_KEYS.has(key)) {
      return true;
    }
    const child = (input as Record<string, unknown>)[key];
    if (hasPrototypePollution(child, depth + 1)) {
      return true;
    }
  }
  return false;
};

export const measurePayloadBytes = (input: unknown): number => {
  try {
    const serialized = JSON.stringify(input);
    if (typeof serialized !== "string") {
      return 0;
    }
    return Buffer.byteLength(serialized, "utf8");
  } catch {
    return MAX_PAYLOAD_BYTES + 1;
  }
};

export const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => canonicalizeJson(item));
    return `[${items.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of sortedKeys) {
    const propValue = record[key];
    if (propValue !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${canonicalizeJson(propValue)}`);
    }
  }
  return `{${pairs.join(",")}}`;
};

const validateStringRecord = (
  value: unknown,
  fieldName: string
): ValidationResult<Readonly<Record<string, string>>> => {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `${fieldName} must be an object of string values`,
    };
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isNonEmptyString(key) || typeof entry !== "string") {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `${fieldName} entries must have non-empty string keys and string values`,
      };
    }
    result[key] = entry;
  }
  return { ok: true, value: result };
};

const validateStringArray = (
  value: unknown,
  fieldName: string
): ValidationResult<readonly string[]> => {
  if (!Array.isArray(value)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `${fieldName} must be an array of strings`,
    };
  }
  const items: string[] = [];
  for (const item of value) {
    if (!isNonEmptyString(item)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `${fieldName} must contain only non-empty strings`,
      };
    }
    items.push(item);
  }
  return { ok: true, value: items };
};

const validateVariantSpec = (
  input: unknown,
  index: number
): ValidationResult<ComponentVariantSpec> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}] must be an object`,
    };
  }
  if (!isNonEmptyString(input.variantId)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}].variantId must be a non-empty string`,
    };
  }
  if (!isNonEmptyString(input.componentId)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}].componentId must be a non-empty string`,
    };
  }
  if (!isNonEmptyString(input.version) || !isValidSemver(input.version)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}].version must be a valid SemVer string`,
    };
  }

  const axesResult = validateStringRecord(
    input.axes,
    `variants[${index}].axes`
  );
  if (!axesResult.ok) {
    return axesResult;
  }

  if (!Array.isArray(input.tokens)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}].tokens must be an array`,
    };
  }
  const tokens: DesignTokenBinding[] = [];
  for (let tokenIdx = 0; tokenIdx < input.tokens.length; tokenIdx += 1) {
    const token = input.tokens[tokenIdx];
    if (!isRecord(token)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `variants[${index}].tokens[${tokenIdx}] must be an object`,
      };
    }
    if (
      !isNonEmptyString(token.tokenRef) ||
      token.contract !== "contracts.design.tokens.dtcg.v1" ||
      typeof token.value !== "string"
    ) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `variants[${index}].tokens[${tokenIdx}] must satisfy contracts.design.tokens.dtcg.v1`,
      };
    }
    tokens.push({
      tokenRef: token.tokenRef,
      contract: "contracts.design.tokens.dtcg.v1",
      value: token.value,
    });
  }

  if (!Array.isArray(input.astTags)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `variants[${index}].astTags must be an array`,
    };
  }
  const astTags: AstTagBinding[] = [];
  for (let tagIdx = 0; tagIdx < input.astTags.length; tagIdx += 1) {
    const tag = input.astTags[tagIdx];
    if (!isRecord(tag)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `variants[${index}].astTags[${tagIdx}] must be an object`,
      };
    }
    if (
      !isNonEmptyString(tag.tagName) ||
      tag.contract !== "contracts.ast.tagger.v1"
    ) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `variants[${index}].astTags[${tagIdx}] must satisfy contracts.ast.tagger.v1`,
      };
    }
    const attrsResult = validateStringRecord(
      tag.attributes,
      `variants[${index}].astTags[${tagIdx}].attributes`
    );
    if (!attrsResult.ok) {
      return attrsResult;
    }
    astTags.push({
      tagName: tag.tagName,
      contract: "contracts.ast.tagger.v1",
      attributes: attrsResult.value,
    });
  }

  const capabilitiesResult = validateStringArray(
    input.capabilities,
    `variants[${index}].capabilities`
  );
  if (!capabilitiesResult.ok) {
    return capabilitiesResult;
  }

  let sourceDigest: string | undefined;
  if (input.sourceDigest !== undefined) {
    if (
      typeof input.sourceDigest !== "string" ||
      !SHA256_HEX_REGEX.test(input.sourceDigest)
    ) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `variants[${index}].sourceDigest must be a 64-character SHA-256 hex digest`,
      };
    }
    sourceDigest = input.sourceDigest.toLowerCase();
  }

  return {
    ok: true,
    value: {
      variantId: input.variantId,
      componentId: input.componentId,
      version: input.version,
      axes: axesResult.value,
      tokens,
      astTags,
      capabilities: capabilitiesResult.value,
      ...(sourceDigest !== undefined ? { sourceDigest } : {}),
    },
  };
};

const validatePolicyRule = (
  input: unknown,
  index: number
): ValidationResult<PolicyDagRule> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `policyDag[${index}] must be an object`,
    };
  }
  if (!isNonEmptyString(input.ruleId)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `policyDag[${index}].ruleId must be a non-empty string`,
    };
  }
  const dependsOnResult = validateStringArray(
    input.dependsOn,
    `policyDag[${index}].dependsOn`
  );
  if (!dependsOnResult.ok) {
    return dependsOnResult;
  }
  if (
    input.effect !== POLICY_RULE_EFFECT.ALLOW &&
    input.effect !== POLICY_RULE_EFFECT.DENY
  ) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: `policyDag[${index}].effect must be ALLOW or DENY`,
    };
  }

  let requiredCapabilities: readonly string[] | undefined;
  if (input.requiredCapabilities !== undefined) {
    const res = validateStringArray(
      input.requiredCapabilities,
      `policyDag[${index}].requiredCapabilities`
    );
    if (!res.ok) {
      return res;
    }
    requiredCapabilities = res.value;
  }

  let forbiddenCapabilities: readonly string[] | undefined;
  if (input.forbiddenCapabilities !== undefined) {
    const res = validateStringArray(
      input.forbiddenCapabilities,
      `policyDag[${index}].forbiddenCapabilities`
    );
    if (!res.ok) {
      return res;
    }
    forbiddenCapabilities = res.value;
  }

  let allowedTokenPrefixes: readonly string[] | undefined;
  if (input.allowedTokenPrefixes !== undefined) {
    const res = validateStringArray(
      input.allowedTokenPrefixes,
      `policyDag[${index}].allowedTokenPrefixes`
    );
    if (!res.ok) {
      return res;
    }
    allowedTokenPrefixes = res.value;
  }

  let minSemver: string | undefined;
  if (input.minSemver !== undefined) {
    if (!isNonEmptyString(input.minSemver) || !isValidSemver(input.minSemver)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `policyDag[${index}].minSemver must be a valid SemVer string`,
      };
    }
    minSemver = input.minSemver;
  }

  let failClosedOnMissing: boolean | undefined;
  if (input.failClosedOnMissing !== undefined) {
    if (typeof input.failClosedOnMissing !== "boolean") {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `policyDag[${index}].failClosedOnMissing must be a boolean`,
      };
    }
    failClosedOnMissing = input.failClosedOnMissing;
  }

  return {
    ok: true,
    value: {
      ruleId: input.ruleId,
      dependsOn: dependsOnResult.value,
      effect: input.effect,
      ...(requiredCapabilities !== undefined ? { requiredCapabilities } : {}),
      ...(forbiddenCapabilities !== undefined ? { forbiddenCapabilities } : {}),
      ...(allowedTokenPrefixes !== undefined ? { allowedTokenPrefixes } : {}),
      ...(minSemver !== undefined ? { minSemver } : {}),
      ...(failClosedOnMissing !== undefined ? { failClosedOnMissing } : {}),
    },
  };
};

const validateAttestation = (
  input: unknown
): ValidationResult<Ed25519Attestation> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "attestation must be an object",
    };
  }
  if (
    !isNonEmptyString(input.keyId) ||
    !isNonEmptyString(input.publicKeyPem) ||
    !isNonEmptyString(input.signatureBase64) ||
    !isNonEmptyString(input.contentDigestSha256) ||
    !SHA256_HEX_REGEX.test(input.contentDigestSha256) ||
    !isNonEmptyString(input.signedAt)
  ) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message:
        "attestation requires keyId, publicKeyPem, signatureBase64, 64-char contentDigestSha256, and signedAt",
    };
  }

  return {
    ok: true,
    value: {
      keyId: input.keyId,
      publicKeyPem: input.publicKeyPem,
      signatureBase64: input.signatureBase64,
      contentDigestSha256: input.contentDigestSha256.toLowerCase(),
      signedAt: input.signedAt,
    },
  };
};

export const validateMarketplaceVariantRequest = (
  input: unknown
): ValidationResult<MarketplaceVariantRequest> => {
  if (hasPrototypePollution(input)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_PROTOTYPE_POLLUTION_BLOCKED,
      message: "Payload contains forbidden prototype pollution keys",
    };
  }

  const byteSize = measurePayloadBytes(input);
  if (byteSize > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_PAYLOAD_TOO_LARGE,
      message: `Payload size ${byteSize} bytes exceeds limit of ${MAX_PAYLOAD_BYTES} bytes`,
      details: {
        byteSize: String(byteSize),
        maxBytes: String(MAX_PAYLOAD_BYTES),
      },
    };
  }

  if (!isRecord(input)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "Request body must be a JSON object",
    };
  }

  if (!isNonEmptyString(input.tenantId)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "tenantId must be a non-empty string",
    };
  }
  if (!isNonEmptyString(input.idempotencyKey)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "idempotencyKey must be a non-empty string",
    };
  }
  if (!isNonEmptyString(input.marketplacePackageId)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "marketplacePackageId must be a non-empty string",
    };
  }

  if (!Array.isArray(input.variants) || input.variants.length === 0) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "variants must be a non-empty array",
    };
  }
  const variants: ComponentVariantSpec[] = [];
  for (let idx = 0; idx < input.variants.length; idx += 1) {
    const variantResult = validateVariantSpec(input.variants[idx], idx);
    if (!variantResult.ok) {
      return variantResult;
    }
    variants.push(variantResult.value);
  }

  if (!Array.isArray(input.policyDag)) {
    return {
      ok: false,
      code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
      message: "policyDag must be an array",
    };
  }
  const policyDag: PolicyDagRule[] = [];
  const seenRuleIds = new Set<string>();
  for (let idx = 0; idx < input.policyDag.length; idx += 1) {
    const ruleResult = validatePolicyRule(input.policyDag[idx], idx);
    if (!ruleResult.ok) {
      return ruleResult;
    }
    if (seenRuleIds.has(ruleResult.value.ruleId)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: `Duplicate policyDag ruleId: ${ruleResult.value.ruleId}`,
      };
    }
    seenRuleIds.add(ruleResult.value.ruleId);
    policyDag.push(ruleResult.value);
  }

  let attestation: Ed25519Attestation | undefined;
  if (input.attestation !== undefined) {
    const attResult = validateAttestation(input.attestation);
    if (!attResult.ok) {
      return attResult;
    }
    attestation = attResult.value;
  }

  let requireSignature: boolean | undefined;
  if (input.requireSignature !== undefined) {
    if (typeof input.requireSignature !== "boolean") {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: "requireSignature must be a boolean",
      };
    }
    requireSignature = input.requireSignature;
  }

  let correlationId: string | undefined;
  if (input.correlationId !== undefined) {
    if (!isNonEmptyString(input.correlationId)) {
      return {
        ok: false,
        code: F05_ERROR_CODES.OWN13_INVALID_PAYLOAD,
        message: "correlationId must be a non-empty string when provided",
      };
    }
    correlationId = input.correlationId;
  }

  return {
    ok: true,
    value: {
      tenantId: input.tenantId,
      idempotencyKey: input.idempotencyKey,
      marketplacePackageId: input.marketplacePackageId,
      variants,
      policyDag,
      ...(correlationId !== undefined ? { correlationId } : {}),
      ...(attestation !== undefined ? { attestation } : {}),
      ...(requireSignature !== undefined ? { requireSignature } : {}),
    },
  };
};

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F25" as const;
export const CONTRACT_ID = "OWN-14" as const;
export const CONTRACT_SCHEMA = "contracts.telemetry.otel.v1" as const;
export const ENTITY_NAME = "rj_webstudio_experiment_assignments_f25" as const;
export const EVENT_TYPE =
  "com.atelier.r05.r16_feature_flags_controlled_rollout_sdk.v1" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/r16-feature-flags-controlled-rollout-sdk" as const;
export const LOCAL_EVAL_SLA_MS = 2 as const;

export type AttributePrimitive = string | number | boolean | null;
export type TargetingAttributes = Record<string, AttributePrimitive>;

export type TargetingOperator =
  | "eq"
  | "neq"
  | "in"
  | "not_in"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains";

export interface TargetingRule {
  readonly attribute: string;
  readonly operator: TargetingOperator;
  readonly value:
    | string
    | number
    | boolean
    | readonly (string | number | boolean)[];
}

export interface FlagVariant {
  readonly key: string;
  readonly value: unknown;
  readonly weight?: number;
}

export interface FeatureFlagDefinition {
  readonly flagKey: string;
  readonly tenantId: string;
  readonly enabled: boolean;
  readonly rolloutPercent: number;
  readonly defaultVariant: string;
  readonly variants: readonly FlagVariant[];
  readonly targetingRules?: readonly TargetingRule[];
  readonly hashSeed?: number;
  readonly updatedAt?: string;
}

export interface OtelTraceContext {
  readonly traceId: string;
  readonly spanId: string;
}

export interface FlagEvaluationInput {
  readonly tenantId: string;
  readonly actorId: string;
  readonly flagKey: string;
  readonly subjectKey: string;
  readonly attributes: TargetingAttributes;
  readonly rolloutPercent: number;
  readonly variants: readonly FlagVariant[];
  readonly idempotencyKey: string;
  readonly defaultVariant?: string;
  readonly enabled?: boolean;
  readonly targetingRules?: readonly TargetingRule[];
  readonly hashSeed?: number;
  readonly schemaVersion?: string;
  readonly traceContext?: OtelTraceContext;
}

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly ValidationIssue[] };

export interface RebacContext {
  readonly authenticatedTenantId: string;
  readonly actorId: string;
  readonly roles?: readonly string[];
  readonly allowedTenantIds?: readonly string[];
}

export type AssignmentReason =
  | "ROLLOUT_MATCH"
  | "ROLLOUT_EXCLUDED"
  | "TARGETING_MISMATCH"
  | "FLAG_DISABLED"
  | "DEGRADED_FALLBACK";

export interface ExperimentAssignmentRecord {
  readonly assignmentId: string;
  readonly entity: typeof ENTITY_NAME;
  readonly contract: typeof CONTRACT_ID;
  readonly schema: typeof CONTRACT_SCHEMA;
  readonly tenantId: string;
  readonly actorId: string;
  readonly flagKey: string;
  readonly subjectKey: string;
  readonly hashValue: number;
  readonly bucket: number;
  readonly rolloutPercent: number;
  readonly inRollout: boolean;
  readonly variantKey: string;
  readonly variantValue: unknown;
  readonly reason: AssignmentReason;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly idempotencyKey: string;
  readonly evaluationDurationMs: number;
  readonly otelTraceId: string;
  readonly otelSpanId: string;
  readonly assignedAt: string;
}

export interface CloudEventEnvelope<TData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof EVENT_TYPE;
  readonly source: typeof ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly dataschema: typeof CONTRACT_SCHEMA;
  readonly data: TData;
}

export interface AssignmentEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly contract: typeof CONTRACT_ID;
  readonly entity: typeof ENTITY_NAME;
  readonly assignment: ExperimentAssignmentRecord;
  readonly otel: {
    readonly traceId: string;
    readonly spanId: string;
    readonly evaluationDurationMs: number;
  };
}

export type AssignmentCloudEvent = CloudEventEnvelope<AssignmentEventData>;

export interface UpstreamFlagProvider {
  readonly fetchFlagDefinition: (
    tenantId: string,
    flagKey: string
  ) => Promise<FeatureFlagDefinition | null>;
}

export interface AdapterError {
  readonly code:
    | "SCHEMA_VALIDATION_FAILED"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "METHOD_NOT_ALLOWED"
    | "INVALID_JSON";
  readonly message: string;
  readonly status: 400 | 403 | 405 | 409;
  readonly details?: readonly ValidationIssue[] | Record<string, unknown>;
}

export type EvaluationOutcome =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly idempotentReplay: boolean;
      readonly assignment: ExperimentAssignmentRecord;
      readonly event: AssignmentCloudEvent | null;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409;
      readonly error: AdapterError;
    };

export type ListAssignmentsOutcome =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly entity: typeof ENTITY_NAME;
      readonly tenantId: string;
      readonly assignments: readonly ExperimentAssignmentRecord[];
    }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly error: AdapterError;
    };

export interface FeatureFlagsAdapterOptions {
  readonly upstreamProvider?: UpstreamFlagProvider;
  readonly defaultRuleset?: readonly FeatureFlagDefinition[];
  readonly eventSink?: (event: AssignmentCloudEvent) => void;
  readonly now?: () => Date;
}

interface StoredIdempotencyEntry {
  readonly fingerprint: string;
  readonly assignment: ExperimentAssignmentRecord;
}

const VALID_OPERATORS: ReadonlySet<string> = new Set([
  "eq",
  "neq",
  "in",
  "not_in",
  "gt",
  "gte",
  "lt",
  "lte",
  "contains",
]);

const FLAG_KEY_PATTERN = /^[a-zA-Z0-9._:-]{1,128}$/;
const TEXT_ENCODER = new TextEncoder();

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (
  value: unknown,
  maxLength: number
): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength;
};

const isPrimitiveAttribute = (value: unknown): value is AttributePrimitive => {
  if (value === null) {
    return true;
  }
  const valueType = typeof value;
  if (valueType === "string" || valueType === "boolean") {
    return true;
  }
  if (valueType === "number") {
    return Number.isFinite(value);
  }
  return false;
};

const isRuleScalar = (value: unknown): value is string | number | boolean => {
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return false;
};

const rotl32 = (value: number, shift: number): number => {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
};

/**
 * Deterministic 32-bit MurmurHash3 (x86_32) over UTF-8 bytes.
 */
export const murmurHash3_32 = (key: string, seed = 0): number => {
  const bytes = TEXT_ENCODER.encode(key);
  const length = bytes.length;
  const nblocks = length >>> 2;

  const c1 = 0xcc9e2d51;
  const c2 = 0x1b873593;

  let h1 = seed >>> 0;

  for (let i = 0; i < nblocks; i += 1) {
    const offset = i * 4;
    let k1 =
      ((bytes[offset] ?? 0) |
        ((bytes[offset + 1] ?? 0) << 8) |
        ((bytes[offset + 2] ?? 0) << 16) |
        ((bytes[offset + 3] ?? 0) << 24)) >>>
      0;

    k1 = Math.imul(k1, c1) >>> 0;
    k1 = rotl32(k1, 15);
    k1 = Math.imul(k1, c2) >>> 0;

    h1 = (h1 ^ k1) >>> 0;
    h1 = rotl32(h1, 13);
    h1 = (Math.imul(h1, 5) + 0xe6546b64) >>> 0;
  }

  const tailOffset = nblocks * 4;
  let k1 = 0;
  const tailLen = length & 3;

  if (tailLen === 3) {
    k1 = (k1 ^ ((bytes[tailOffset + 2] ?? 0) << 16)) >>> 0;
  }
  if (tailLen >= 2) {
    k1 = (k1 ^ ((bytes[tailOffset + 1] ?? 0) << 8)) >>> 0;
  }
  if (tailLen >= 1) {
    k1 = (k1 ^ (bytes[tailOffset] ?? 0)) >>> 0;
    k1 = Math.imul(k1, c1) >>> 0;
    k1 = rotl32(k1, 15);
    k1 = Math.imul(k1, c2) >>> 0;
    h1 = (h1 ^ k1) >>> 0;
  }

  h1 = (h1 ^ length) >>> 0;
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;
  h1 = Math.imul(h1, 0x85ebca6b) >>> 0;
  h1 = (h1 ^ (h1 >>> 13)) >>> 0;
  h1 = Math.imul(h1, 0xc2b2ae35) >>> 0;
  h1 = (h1 ^ (h1 >>> 16)) >>> 0;

  return h1 >>> 0;
};

/**
 * Computes deterministic sticky bucket in [0, 99.99] using MurmurHash3_32.
 */
export const computeStickyBucket = (
  flagKey: string,
  subjectKey: string,
  seed = 0
): { readonly hashValue: number; readonly bucket: number } => {
  const hashValue = murmurHash3_32(`${flagKey}:${subjectKey}`, seed);
  const bucket = (hashValue % 10000) / 100;
  return { hashValue, bucket };
};

export const validateTargetingRules = (
  rules: unknown,
  fieldPrefix = "targetingRules"
): ValidationResult<readonly TargetingRule[]> => {
  if (!Array.isArray(rules)) {
    return {
      ok: false,
      errors: [{ field: fieldPrefix, message: "must be an array" }],
    };
  }

  const errors: ValidationIssue[] = [];
  const validated: TargetingRule[] = [];

  for (let i = 0; i < rules.length; i += 1) {
    const item = rules[i];
    const path = `${fieldPrefix}[${i}]`;
    if (!isRecord(item)) {
      errors.push({ field: path, message: "must be an object" });
      continue;
    }

    if (!isNonEmptyString(item.attribute, 128)) {
      errors.push({
        field: `${path}.attribute`,
        message: "must be a non-empty string (<= 128 chars)",
      });
    }

    if (
      typeof item.operator !== "string" ||
      !VALID_OPERATORS.has(item.operator)
    ) {
      errors.push({
        field: `${path}.operator`,
        message: "must be a supported targeting operator",
      });
    }

    const operator = item.operator;
    if (operator === "in" || operator === "not_in") {
      if (
        !Array.isArray(item.value) ||
        item.value.length === 0 ||
        !item.value.every((entry) => isRuleScalar(entry))
      ) {
        errors.push({
          field: `${path}.value`,
          message: "must be a non-empty array of scalar values for in/not_in",
        });
      }
    } else if (!isRuleScalar(item.value)) {
      errors.push({
        field: `${path}.value`,
        message: "must be a finite number, boolean, or string",
      });
    }

    if (errors.length === 0) {
      validated.push({
        attribute: (item.attribute as string).trim(),
        operator: item.operator as TargetingOperator,
        value: item.value as TargetingRule["value"],
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: validated };
};

export const validateVariants = (
  variants: unknown,
  fieldPrefix = "variants"
): ValidationResult<readonly FlagVariant[]> => {
  if (!Array.isArray(variants) || variants.length === 0) {
    return {
      ok: false,
      errors: [
        {
          field: fieldPrefix,
          message: "must be a non-empty array of variants",
        },
      ],
    };
  }

  const errors: ValidationIssue[] = [];
  const validated: FlagVariant[] = [];
  const seenKeys = new Set<string>();
  let totalWeight = 0;
  let weightedCount = 0;

  for (let i = 0; i < variants.length; i += 1) {
    const entry = variants[i];
    const path = `${fieldPrefix}[${i}]`;

    if (!isRecord(entry)) {
      errors.push({ field: path, message: "must be a variant object" });
      continue;
    }

    if (!isNonEmptyString(entry.key, 64)) {
      errors.push({
        field: `${path}.key`,
        message: "must be a non-empty string (<= 64 chars)",
      });
      continue;
    }

    const key = entry.key.trim();
    if (seenKeys.has(key)) {
      errors.push({
        field: `${path}.key`,
        message: `duplicate variant key "${key}"`,
      });
    }
    seenKeys.add(key);

    if (!("value" in entry)) {
      errors.push({
        field: `${path}.value`,
        message: "variant value is required",
      });
    }

    let weight: number | undefined;
    if (entry.weight !== undefined) {
      if (
        typeof entry.weight !== "number" ||
        !Number.isFinite(entry.weight) ||
        entry.weight < 0 ||
        entry.weight > 100
      ) {
        errors.push({
          field: `${path}.weight`,
          message: "must be a finite number between 0 and 100",
        });
      } else {
        weight = entry.weight;
        totalWeight += weight;
        weightedCount += 1;
      }
    }

    if (errors.length === 0) {
      validated.push(
        weight === undefined
          ? { key, value: entry.value }
          : { key, value: entry.value, weight }
      );
    }
  }

  if (weightedCount > 0 && weightedCount !== variants.length) {
    errors.push({
      field: fieldPrefix,
      message:
        "variant weights must be specified for all variants or omitted for all",
    });
  }

  if (weightedCount > 0 && totalWeight > 100.0001) {
    errors.push({
      field: fieldPrefix,
      message: "sum of variant weights cannot exceed 100",
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, value: validated };
};

export const validateFlagDefinition = (
  input: unknown
): ValidationResult<FeatureFlagDefinition> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [{ field: "definition", message: "must be a JSON object" }],
    };
  }

  const errors: ValidationIssue[] = [];

  if (!isNonEmptyString(input.tenantId, 128)) {
    errors.push({
      field: "tenantId",
      message: "must be a non-empty string (<= 128 chars)",
    });
  }

  if (
    typeof input.flagKey !== "string" ||
    !FLAG_KEY_PATTERN.test(input.flagKey.trim())
  ) {
    errors.push({
      field: "flagKey",
      message: "must match /^[a-zA-Z0-9._:-]{1,128}$/",
    });
  }

  if (typeof input.enabled !== "boolean") {
    errors.push({ field: "enabled", message: "must be a boolean" });
  }

  if (
    typeof input.rolloutPercent !== "number" ||
    !Number.isFinite(input.rolloutPercent) ||
    input.rolloutPercent < 0 ||
    input.rolloutPercent > 100
  ) {
    errors.push({
      field: "rolloutPercent",
      message: "must be a finite number between 0 and 100",
    });
  }

  const variantsResult = validateVariants(input.variants, "variants");
  if (!variantsResult.ok) {
    errors.push(...variantsResult.errors);
  }

  if (!isNonEmptyString(input.defaultVariant, 64)) {
    errors.push({
      field: "defaultVariant",
      message: "must be a non-empty string (<= 64 chars)",
    });
  } else if (
    variantsResult.ok &&
    !variantsResult.value.some(
      (v) => v.key === (input.defaultVariant as string).trim()
    )
  ) {
    errors.push({
      field: "defaultVariant",
      message: "must reference one of the declared variant keys",
    });
  }

  let validatedRules: readonly TargetingRule[] | undefined;
  if (input.targetingRules !== undefined) {
    const rulesResult = validateTargetingRules(
      input.targetingRules,
      "targetingRules"
    );
    if (!rulesResult.ok) {
      errors.push(...rulesResult.errors);
    } else {
      validatedRules = rulesResult.value;
    }
  }

  let hashSeed: number | undefined;
  if (input.hashSeed !== undefined) {
    if (
      typeof input.hashSeed !== "number" ||
      !Number.isInteger(input.hashSeed) ||
      input.hashSeed < 0
    ) {
      errors.push({
        field: "hashSeed",
        message: "must be a non-negative integer",
      });
    } else {
      hashSeed = input.hashSeed;
    }
  }

  if (errors.length > 0 || !variantsResult.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      tenantId: (input.tenantId as string).trim(),
      flagKey: (input.flagKey as string).trim(),
      enabled: input.enabled as boolean,
      rolloutPercent: input.rolloutPercent as number,
      defaultVariant: (input.defaultVariant as string).trim(),
      variants: variantsResult.value,
      targetingRules: validatedRules,
      hashSeed,
      updatedAt:
        typeof input.updatedAt === "string" ? input.updatedAt : undefined,
    },
  };
};

/**
 * Strict OWN-14 (contracts.telemetry.otel.v1) schema validator for evaluation requests.
 */
export const validateOwn14EvaluationRequest = (
  input: unknown
): ValidationResult<FlagEvaluationInput> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [
        { field: "body", message: "request payload must be a JSON object" },
      ],
    };
  }

  const errors: ValidationIssue[] = [];

  if (
    input.schemaVersion !== undefined &&
    input.schemaVersion !== CONTRACT_SCHEMA
  ) {
    errors.push({
      field: "schemaVersion",
      message: `must equal "${CONTRACT_SCHEMA}" (OWN-14)`,
    });
  }

  if (!isNonEmptyString(input.tenantId, 128)) {
    errors.push({
      field: "tenantId",
      message: "must be a non-empty string (<= 128 chars)",
    });
  }

  if (!isNonEmptyString(input.actorId, 128)) {
    errors.push({
      field: "actorId",
      message: "must be a non-empty string (<= 128 chars)",
    });
  }

  if (
    typeof input.flagKey !== "string" ||
    !FLAG_KEY_PATTERN.test(input.flagKey.trim())
  ) {
    errors.push({
      field: "flagKey",
      message: "must match /^[a-zA-Z0-9._:-]{1,128}$/",
    });
  }

  if (!isNonEmptyString(input.subjectKey, 256)) {
    errors.push({
      field: "subjectKey",
      message: "must be a non-empty string (<= 256 chars)",
    });
  }

  if (!isNonEmptyString(input.idempotencyKey, 128)) {
    errors.push({
      field: "idempotencyKey",
      message: "must be a non-empty string (<= 128 chars)",
    });
  }

  const validatedAttributes: TargetingAttributes = {};
  if (!isRecord(input.attributes)) {
    errors.push({
      field: "attributes",
      message: "must be a plain object of primitive targeting attributes",
    });
  } else {
    for (const [attrKey, attrVal] of Object.entries(input.attributes)) {
      if (!isNonEmptyString(attrKey, 128)) {
        errors.push({
          field: `attributes.${attrKey}`,
          message: "attribute key must be non-empty (<= 128 chars)",
        });
        continue;
      }
      if (!isPrimitiveAttribute(attrVal)) {
        errors.push({
          field: `attributes.${attrKey}`,
          message:
            "attribute value must be string, finite number, boolean, or null",
        });
        continue;
      }
      validatedAttributes[attrKey] = attrVal;
    }
  }

  if (
    typeof input.rolloutPercent !== "number" ||
    !Number.isFinite(input.rolloutPercent) ||
    input.rolloutPercent < 0 ||
    input.rolloutPercent > 100
  ) {
    errors.push({
      field: "rolloutPercent",
      message: "must be a finite number between 0 and 100",
    });
  }

  const variantsResult = validateVariants(input.variants, "variants");
  if (!variantsResult.ok) {
    errors.push(...variantsResult.errors);
  }

  if (input.defaultVariant !== undefined) {
    if (!isNonEmptyString(input.defaultVariant, 64)) {
      errors.push({
        field: "defaultVariant",
        message: "must be a non-empty string (<= 64 chars)",
      });
    } else if (
      variantsResult.ok &&
      !variantsResult.value.some(
        (v) => v.key === (input.defaultVariant as string).trim()
      )
    ) {
      errors.push({
        field: "defaultVariant",
        message: "must match one of the declared variant keys",
      });
    }
  }

  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    errors.push({ field: "enabled", message: "must be a boolean" });
  }

  let validatedRules: readonly TargetingRule[] | undefined;
  if (input.targetingRules !== undefined) {
    const rulesResult = validateTargetingRules(
      input.targetingRules,
      "targetingRules"
    );
    if (!rulesResult.ok) {
      errors.push(...rulesResult.errors);
    } else {
      validatedRules = rulesResult.value;
    }
  }

  let hashSeed: number | undefined;
  if (input.hashSeed !== undefined) {
    if (
      typeof input.hashSeed !== "number" ||
      !Number.isInteger(input.hashSeed) ||
      input.hashSeed < 0
    ) {
      errors.push({
        field: "hashSeed",
        message: "must be a non-negative integer",
      });
    } else {
      hashSeed = input.hashSeed;
    }
  }

  let traceContext: OtelTraceContext | undefined;
  if (input.traceContext !== undefined) {
    if (
      !isRecord(input.traceContext) ||
      !isNonEmptyString(input.traceContext.traceId, 64) ||
      !isNonEmptyString(input.traceContext.spanId, 32)
    ) {
      errors.push({
        field: "traceContext",
        message: "must contain non-empty traceId and spanId strings",
      });
    } else {
      traceContext = {
        traceId: input.traceContext.traceId.trim(),
        spanId: input.traceContext.spanId.trim(),
      };
    }
  }

  if (errors.length > 0 || !variantsResult.ok) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      tenantId: (input.tenantId as string).trim(),
      actorId: (input.actorId as string).trim(),
      flagKey: (input.flagKey as string).trim(),
      subjectKey: (input.subjectKey as string).trim(),
      attributes: validatedAttributes,
      rolloutPercent: input.rolloutPercent as number,
      variants: variantsResult.value,
      idempotencyKey: (input.idempotencyKey as string).trim(),
      defaultVariant:
        typeof input.defaultVariant === "string"
          ? input.defaultVariant.trim()
          : undefined,
      enabled: typeof input.enabled === "boolean" ? input.enabled : true,
      targetingRules: validatedRules,
      hashSeed,
      schemaVersion: CONTRACT_SCHEMA,
      traceContext,
    },
  };
};

const evaluateSingleRule = (
  rule: TargetingRule,
  attributes: TargetingAttributes
): boolean => {
  const actual = attributes[rule.attribute];
  if (actual === undefined || actual === null) {
    return rule.operator === "neq" || rule.operator === "not_in";
  }

  switch (rule.operator) {
    case "eq": {
      return actual === rule.value;
    }
    case "neq": {
      return actual !== rule.value;
    }
    case "in": {
      return Array.isArray(rule.value) && rule.value.includes(actual);
    }
    case "not_in": {
      return Array.isArray(rule.value) && !rule.value.includes(actual);
    }
    case "gt": {
      return (
        typeof actual === "number" &&
        typeof rule.value === "number" &&
        actual > rule.value
      );
    }
    case "gte": {
      return (
        typeof actual === "number" &&
        typeof rule.value === "number" &&
        actual >= rule.value
      );
    }
    case "lt": {
      return (
        typeof actual === "number" &&
        typeof rule.value === "number" &&
        actual < rule.value
      );
    }
    case "lte": {
      return (
        typeof actual === "number" &&
        typeof rule.value === "number" &&
        actual <= rule.value
      );
    }
    case "contains": {
      return (
        typeof actual === "string" &&
        typeof rule.value === "string" &&
        actual.includes(rule.value)
      );
    }
    default: {
      return false;
    }
  }
};

const evaluateTargetingRules = (
  rules: readonly TargetingRule[] | undefined,
  attributes: TargetingAttributes
): boolean => {
  if (!rules || rules.length === 0) {
    return true;
  }
  return rules.every((rule) => evaluateSingleRule(rule, attributes));
};

const selectVariantForBucket = (
  variants: readonly FlagVariant[],
  bucket: number,
  rolloutPercent: number
): FlagVariant => {
  const firstVariant = variants[0];
  if (!firstVariant) {
    throw new Error("At least one variant is required");
  }
  if (variants.length === 1 || rolloutPercent <= 0) {
    return firstVariant;
  }

  const normalizedPosition = Math.min(
    0.999999,
    Math.max(0, bucket / rolloutPercent)
  );
  const hasWeights = variants.every((v) => typeof v.weight === "number");

  if (hasWeights) {
    const totalWeight = variants.reduce((sum, v) => sum + (v.weight ?? 0), 0);
    if (totalWeight > 0) {
      let cumulative = 0;
      const target = normalizedPosition * totalWeight;
      for (const variant of variants) {
        cumulative += variant.weight ?? 0;
        if (target < cumulative) {
          return variant;
        }
      }
      return variants[variants.length - 1] ?? firstVariant;
    }
  }

  const index = Math.min(
    variants.length - 1,
    Math.floor(normalizedPosition * variants.length)
  );
  return variants[index] ?? firstVariant;
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalizeValue(value[key]);
      }
    }
    return sorted;
  }
  return value;
};

const computeRequestFingerprint = (request: FlagEvaluationInput): string => {
  const canonicalPayload = canonicalizeValue({
    tenantId: request.tenantId,
    actorId: request.actorId,
    flagKey: request.flagKey,
    subjectKey: request.subjectKey,
    attributes: request.attributes,
    rolloutPercent: request.rolloutPercent,
    variants: request.variants,
    defaultVariant: request.defaultVariant ?? null,
    enabled: request.enabled ?? true,
    targetingRules: request.targetingRules ?? [],
    hashSeed: request.hashSeed ?? 0,
  });

  return createHash("sha256")
    .update(JSON.stringify(canonicalPayload))
    .digest("hex");
};

const isTenantAuthorized = (
  requestedTenantId: string,
  rebac: RebacContext
): boolean => {
  if (rebac.authenticatedTenantId === requestedTenantId) {
    return true;
  }
  if (
    rebac.allowedTenantIds &&
    rebac.allowedTenantIds.includes(requestedTenantId)
  ) {
    return true;
  }
  return false;
};

const generateTraceContext = (
  provided?: OtelTraceContext
): OtelTraceContext => {
  if (provided) {
    return provided;
  }
  return {
    traceId: randomBytes(16).toString("hex"),
    spanId: randomBytes(8).toString("hex"),
  };
};

export class FeatureFlagsControlledRolloutAdapter {
  private readonly upstreamProvider?: UpstreamFlagProvider;
  private readonly localFlagCache: Map<string, FeatureFlagDefinition>;
  private readonly assignmentsByTenant: Map<
    string,
    ExperimentAssignmentRecord[]
  >;
  private readonly idempotencyStore: Map<string, StoredIdempotencyEntry>;
  private readonly emittedEventsByTenant: Map<string, AssignmentCloudEvent[]>;
  private readonly eventSink?: (event: AssignmentCloudEvent) => void;
  private readonly now: () => Date;

  public constructor(options: FeatureFlagsAdapterOptions = {}) {
    this.upstreamProvider = options.upstreamProvider;
    this.localFlagCache = new Map<string, FeatureFlagDefinition>();
    this.assignmentsByTenant = new Map<string, ExperimentAssignmentRecord[]>();
    this.idempotencyStore = new Map<string, StoredIdempotencyEntry>();
    this.emittedEventsByTenant = new Map<string, AssignmentCloudEvent[]>();
    this.eventSink = options.eventSink;
    this.now = options.now ?? (() => new Date());

    if (options.defaultRuleset) {
      for (const definition of options.defaultRuleset) {
        const validated = validateFlagDefinition(definition);
        if (validated.ok) {
          this.cacheFlagDefinition(validated.value);
        }
      }
    }
  }

  public cacheFlagDefinition(definition: FeatureFlagDefinition): void {
    const cacheKey = `${definition.tenantId}::${definition.flagKey}`;
    this.localFlagCache.set(cacheKey, definition);
  }

  public getCachedFlagDefinition(
    tenantId: string,
    flagKey: string
  ): FeatureFlagDefinition | undefined {
    return this.localFlagCache.get(`${tenantId}::${flagKey}`);
  }

  /**
   * Synchronous local SDK evaluation path (< 2ms SLA) using deterministic MurmurHash3_32.
   */
  public evaluateLocalRuleset(
    request: FlagEvaluationInput,
    definition?: FeatureFlagDefinition,
    degraded = false,
    fallbackReason: string | null = null
  ): ExperimentAssignmentRecord {
    const startMs = performance.now();

    const activeEnabled = definition
      ? definition.enabled
      : (request.enabled ?? true);
    const activeRolloutPercent = definition
      ? definition.rolloutPercent
      : request.rolloutPercent;
    const activeVariants = definition ? definition.variants : request.variants;
    const activeRules = definition
      ? definition.targetingRules
      : request.targetingRules;
    const activeSeed = definition?.hashSeed ?? request.hashSeed ?? 0;

    const defaultVariantKey =
      definition?.defaultVariant ??
      request.defaultVariant ??
      activeVariants[0]?.key ??
      "control";
    const defaultVariantObj =
      activeVariants.find((v) => v.key === defaultVariantKey) ??
      activeVariants[0];

    const { hashValue, bucket } = computeStickyBucket(
      request.flagKey,
      request.subjectKey,
      activeSeed
    );

    let inRollout = false;
    let selectedVariant = defaultVariantObj;
    let reason: AssignmentReason = "ROLLOUT_EXCLUDED";

    if (!activeEnabled) {
      inRollout = false;
      selectedVariant = defaultVariantObj;
      reason = "FLAG_DISABLED";
    } else if (!evaluateTargetingRules(activeRules, request.attributes)) {
      inRollout = false;
      selectedVariant = defaultVariantObj;
      reason = "TARGETING_MISMATCH";
    } else if (activeRolloutPercent > 0 && bucket < activeRolloutPercent) {
      inRollout = true;
      selectedVariant = selectVariantForBucket(
        activeVariants,
        bucket,
        activeRolloutPercent
      );
      reason = degraded ? "DEGRADED_FALLBACK" : "ROLLOUT_MATCH";
    } else {
      inRollout = false;
      selectedVariant = defaultVariantObj;
      reason = degraded ? "DEGRADED_FALLBACK" : "ROLLOUT_EXCLUDED";
    }

    const trace = generateTraceContext(request.traceContext);
    const durationMs = Number((performance.now() - startMs).toFixed(4));

    return {
      assignmentId: randomUUID(),
      entity: ENTITY_NAME,
      contract: CONTRACT_ID,
      schema: CONTRACT_SCHEMA,
      tenantId: request.tenantId,
      actorId: request.actorId,
      flagKey: request.flagKey,
      subjectKey: request.subjectKey,
      hashValue,
      bucket,
      rolloutPercent: activeRolloutPercent,
      inRollout,
      variantKey: selectedVariant?.key ?? defaultVariantKey,
      variantValue: selectedVariant?.value ?? null,
      reason,
      degraded,
      fallbackReason,
      idempotencyKey: request.idempotencyKey,
      evaluationDurationMs: durationMs,
      otelTraceId: trace.traceId,
      otelSpanId: trace.spanId,
      assignedAt: this.now().toISOString(),
    };
  }

  public async evaluateFlag(
    rawInput: unknown,
    rebac: RebacContext,
    options?: { readonly forceDegradedFallback?: boolean }
  ): Promise<EvaluationOutcome> {
    const validation = validateOwn14EvaluationRequest(rawInput);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        error: {
          code: "SCHEMA_VALIDATION_FAILED",
          message:
            "Request failed OWN-14 (contracts.telemetry.otel.v1) schema validation",
          status: 400,
          details: validation.errors,
        },
      };
    }

    const request = validation.value;

    // [SES-1] ReBAC tenant isolation & IDOR 403 denial
    if (!isTenantAuthorized(request.tenantId, rebac)) {
      return {
        ok: false,
        status: 403,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: `Actor "${rebac.actorId}" is not authorized to access tenant "${request.tenantId}"`,
          status: 403,
          details: {
            authenticatedTenantId: rebac.authenticatedTenantId,
            requestedTenantId: request.tenantId,
          },
        },
      };
    }

    // Idempotency replay & 409 conflict detection
    const idempotencyKey = `${request.tenantId}::${request.idempotencyKey}`;
    const fingerprint = computeRequestFingerprint(request);
    const existing = this.idempotencyStore.get(idempotencyKey);

    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        return {
          ok: false,
          status: 409,
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${request.idempotencyKey}" was already used with a different payload`,
            status: 409,
            details: {
              tenantId: request.tenantId,
              idempotencyKey: request.idempotencyKey,
            },
          },
        };
      }

      return {
        ok: true,
        status: 200,
        idempotentReplay: true,
        assignment: existing.assignment,
        event: null,
      };
    }

    // [SES-2] Resolve flag definition from upstream R16 GrowthBook or degraded local fallback
    let resolvedDefinition: FeatureFlagDefinition | undefined;
    let degraded = false;
    let fallbackReason: string | null = null;

    if (options?.forceDegradedFallback) {
      degraded = true;
      fallbackReason = "UPSTREAM_GROWTHBOOK_UNAVAILABLE: forced_degraded_drill";
      resolvedDefinition = this.getCachedFlagDefinition(
        request.tenantId,
        request.flagKey
      );
    } else if (this.upstreamProvider) {
      try {
        const upstreamDef = await this.upstreamProvider.fetchFlagDefinition(
          request.tenantId,
          request.flagKey
        );
        if (upstreamDef) {
          const defValidation = validateFlagDefinition(upstreamDef);
          if (defValidation.ok) {
            resolvedDefinition = defValidation.value;
            this.cacheFlagDefinition(defValidation.value);
          } else {
            degraded = true;
            fallbackReason = "UPSTREAM_GROWTHBOOK_INVALID_SCHEMA";
            resolvedDefinition = this.getCachedFlagDefinition(
              request.tenantId,
              request.flagKey
            );
          }
        } else {
          resolvedDefinition = this.getCachedFlagDefinition(
            request.tenantId,
            request.flagKey
          );
        }
      } catch (err: unknown) {
        degraded = true;
        const reasonMessage =
          err instanceof Error ? err.message : "unknown_upstream_error";
        fallbackReason = `UPSTREAM_GROWTHBOOK_UNAVAILABLE: ${reasonMessage}`;
        resolvedDefinition = this.getCachedFlagDefinition(
          request.tenantId,
          request.flagKey
        );
      }
    } else {
      resolvedDefinition = this.getCachedFlagDefinition(
        request.tenantId,
        request.flagKey
      );
    }

    const assignment = this.evaluateLocalRuleset(
      request,
      resolvedDefinition,
      degraded,
      fallbackReason
    );

    // Persist tenant-scoped assignment log
    const tenantLogs = this.assignmentsByTenant.get(request.tenantId) ?? [];
    tenantLogs.push(assignment);
    this.assignmentsByTenant.set(request.tenantId, tenantLogs);

    this.idempotencyStore.set(idempotencyKey, {
      fingerprint,
      assignment,
    });

    // [SES-3] CloudEvents emission
    const event: AssignmentCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      type: EVENT_TYPE,
      source: ROUTE_PATH,
      subject: `${request.tenantId}/${request.flagKey}/${request.subjectKey}`,
      time: assignment.assignedAt,
      datacontenttype: "application/json",
      dataschema: CONTRACT_SCHEMA,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        entity: ENTITY_NAME,
        assignment,
        otel: {
          traceId: assignment.otelTraceId,
          spanId: assignment.otelSpanId,
          evaluationDurationMs: assignment.evaluationDurationMs,
        },
      },
    };

    const tenantEvents = this.emittedEventsByTenant.get(request.tenantId) ?? [];
    tenantEvents.push(event);
    this.emittedEventsByTenant.set(request.tenantId, tenantEvents);

    if (this.eventSink) {
      this.eventSink(event);
    }

    return {
      ok: true,
      status: 200,
      idempotentReplay: false,
      assignment,
      event,
    };
  }

  public listAssignments(
    requestedTenantId: string,
    rebac: RebacContext,
    filter?: { readonly flagKey?: string; readonly subjectKey?: string }
  ): ListAssignmentsOutcome {
    if (!isTenantAuthorized(requestedTenantId, rebac)) {
      return {
        ok: false,
        status: 403,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: `Actor "${rebac.actorId}" is not authorized to list assignments for tenant "${requestedTenantId}"`,
          status: 403,
          details: {
            authenticatedTenantId: rebac.authenticatedTenantId,
            requestedTenantId,
          },
        },
      };
    }

    const records = this.assignmentsByTenant.get(requestedTenantId) ?? [];
    const filtered = records.filter((record) => {
      if (filter?.flagKey && record.flagKey !== filter.flagKey) {
        return false;
      }
      if (filter?.subjectKey && record.subjectKey !== filter.subjectKey) {
        return false;
      }
      return true;
    });

    return {
      ok: true,
      status: 200,
      entity: ENTITY_NAME,
      tenantId: requestedTenantId,
      assignments: filtered,
    };
  }

  public getEmittedEvents(tenantId: string): readonly AssignmentCloudEvent[] {
    return this.emittedEventsByTenant.get(tenantId) ?? [];
  }
}

export const createFeatureFlagsAdapter = (
  options?: FeatureFlagsAdapterOptions
): FeatureFlagsControlledRolloutAdapter => {
  return new FeatureFlagsControlledRolloutAdapter(options);
};

export const defaultFeatureFlagsAdapter = createFeatureFlagsAdapter();

const jsonResponse = (payload: unknown, status: number): Response => {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract-id": CONTRACT_ID,
      "x-contract-schema": CONTRACT_SCHEMA,
      "x-feature-id": FEATURE_ID,
    },
  });
};

const extractRebacContext = (
  request: Request,
  fallbackTenantId?: string,
  fallbackActorId?: string
): RebacContext => {
  const headerTenant = request.headers.get("x-tenant-id")?.trim();
  const headerActor = request.headers.get("x-actor-id")?.trim();
  const allowedHeader = request.headers.get("x-allowed-tenants")?.trim();

  const allowedTenantIds = allowedHeader
    ? allowedHeader
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry.length > 0)
    : undefined;

  return {
    authenticatedTenantId: headerTenant || fallbackTenantId || "",
    actorId: headerActor || fallbackActorId || "anonymous",
    allowedTenantIds,
  };
};

export const handleFeatureFlagsLoader = async (
  args: { readonly request: Request },
  adapter: FeatureFlagsControlledRolloutAdapter = defaultFeatureFlagsAdapter
): Promise<Response> => {
  const url = new URL(args.request.url);
  const requestedTenantId =
    url.searchParams.get("tenantId")?.trim() ||
    args.request.headers.get("x-tenant-id")?.trim() ||
    "";
  const flagKey = url.searchParams.get("flagKey")?.trim() || undefined;
  const subjectKey = url.searchParams.get("subjectKey")?.trim() || undefined;

  if (!requestedTenantId) {
    return jsonResponse(
      {
        ok: true,
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        schema: CONTRACT_SCHEMA,
        entity: ENTITY_NAME,
        eventType: EVENT_TYPE,
        route: ROUTE_PATH,
        slaMs: LOCAL_EVAL_SLA_MS,
        status: "ready",
      },
      200
    );
  }

  const rebac = extractRebacContext(args.request);
  const result = adapter.listAssignments(requestedTenantId, rebac, {
    flagKey,
    subjectKey,
  });

  if (!result.ok) {
    return jsonResponse({ ok: false, error: result.error }, result.status);
  }

  return jsonResponse(
    {
      ok: true,
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      schema: CONTRACT_SCHEMA,
      entity: result.entity,
      tenantId: result.tenantId,
      count: result.assignments.length,
      assignments: result.assignments,
    },
    200
  );
};

export const handleFeatureFlagsAction = async (
  args: { readonly request: Request },
  adapter: FeatureFlagsControlledRolloutAdapter = defaultFeatureFlagsAdapter
): Promise<Response> => {
  if (args.request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Only POST is supported for feature flag evaluation",
          status: 405,
        },
      },
      405
    );
  }

  let body: unknown;
  try {
    body = await args.request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON",
          status: 400,
        },
      },
      400
    );
  }

  const idempotencyHeader = args.request.headers
    .get("x-idempotency-key")
    ?.trim();
  const normalizedBody =
    isRecord(body) && idempotencyHeader && !body.idempotencyKey
      ? { ...body, idempotencyKey: idempotencyHeader }
      : body;

  const fallbackTenantId =
    isRecord(normalizedBody) && typeof normalizedBody.tenantId === "string"
      ? normalizedBody.tenantId
      : undefined;
  const fallbackActorId =
    isRecord(normalizedBody) && typeof normalizedBody.actorId === "string"
      ? normalizedBody.actorId
      : undefined;

  const hasExplicitTenantHeader = Boolean(
    args.request.headers.get("x-tenant-id")?.trim()
  );
  const rebac = extractRebacContext(
    args.request,
    hasExplicitTenantHeader ? undefined : fallbackTenantId,
    fallbackActorId
  );

  const forceDegradedFallback =
    args.request.headers.get("x-simulate-upstream-outage") === "true";

  const outcome = await adapter.evaluateFlag(normalizedBody, rebac, {
    forceDegradedFallback,
  });

  if (!outcome.ok) {
    return jsonResponse({ ok: false, error: outcome.error }, outcome.status);
  }

  return jsonResponse(
    {
      ok: true,
      idempotentReplay: outcome.idempotentReplay,
      assignment: outcome.assignment,
      event: outcome.event,
    },
    outcome.status
  );
};

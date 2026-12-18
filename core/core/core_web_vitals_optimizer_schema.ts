export const CWV_OPTIMIZER_OWNER = "OWN-13" as const;
export const CWV_OPTIMIZER_ROLE = "CANONICAL-OWNER" as const;
export const CWV_OPTIMIZER_RELEASE = "R05" as const;
export const CWV_OPTIMIZER_FREEZE = "Q2-27" as const;
export const CWV_OPTIMIZER_CONTRACTS = [
  "contracts.design.tokens.dtcg.v1",
  "contracts.ast.tagger.v1",
] as const;
export const CWV_OPTIMIZER_EVENT_TYPE =
  "com.atelier.r05.core_web_vitals_optimizer.v1" as const;
export const CWV_OPTIMIZER_ENDPOINT =
  "/api/v2/rj_webstudio/core-web-vitals-optimizer" as const;
export const CWV_OPTIMIZER_ENTITY = "rj_webstudio_core_f06_state_f06" as const;

export const CWV_MAX_PAYLOAD_BYTES = 1024 * 1024;
export const CWV_MEMORY_CEILING_BYTES = 512 * 1024 * 1024;
export const CWV_DEFAULT_PAGE_SIZE = 20;
export const CWV_MAX_PAGE_SIZE = 100;
export const CWV_RRF_K = 60;

export const CWV_VITAL_KEYS = ["LCP", "INP", "CLS", "TTFB", "FCP"] as const;
export type CwvVitalKey = (typeof CWV_VITAL_KEYS)[number];

export const CWV_STATE_STATUS = {
  QUEUED: "QUEUED",
  PLANNING: "PLANNING",
  OPTIMIZED: "OPTIMIZED",
  FALLBACK_OPTIMIZED: "FALLBACK_OPTIMIZED",
  FAILED: "FAILED",
} as const;
export type CwvStateStatus =
  (typeof CWV_STATE_STATUS)[keyof typeof CWV_STATE_STATUS];

export const CWV_EFFORT_LEVEL = {
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
} as const;
export type CwvEffortLevel =
  (typeof CWV_EFFORT_LEVEL)[keyof typeof CWV_EFFORT_LEVEL];

export const CWV_RISK_LEVEL = {
  LOW: "LOW",
  MEDIUM: "MEDIUM",
  HIGH: "HIGH",
} as const;
export type CwvRiskLevel = (typeof CWV_RISK_LEVEL)[keyof typeof CWV_RISK_LEVEL];

export const CWV_ERROR_CODES = {
  INVALID_PAYLOAD: "OWN13_INVALID_PAYLOAD",
  PAYLOAD_TOO_LARGE: "OWN13_PAYLOAD_TOO_LARGE",
  PROTOTYPE_POLLUTION: "OWN13_PROTOTYPE_POLLUTION",
  INVALID_CURSOR: "OWN13_INVALID_CURSOR",
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  RESOURCE_NOT_FOUND: "OWN13_RESOURCE_NOT_FOUND",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  MEMORY_CEILING_EXCEEDED: "OWN13_MEMORY_CEILING_EXCEEDED",
  FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
  INTERNAL_ERROR: "OWN13_INTERNAL_ERROR",
} as const;
export type CwvErrorCode =
  (typeof CWV_ERROR_CODES)[keyof typeof CWV_ERROR_CODES];

export interface CwvMetricSnapshot {
  readonly lcpMs: number;
  readonly inpMs: number;
  readonly clsScore: number;
  readonly ttfbMs: number;
  readonly fcpMs: number;
  readonly capturedAt: string;
  readonly routePath: string;
  readonly deviceClass: "mobile" | "desktop";
}

export interface CwvActionCandidate {
  readonly actionId: string;
  readonly title: string;
  readonly description: string;
  readonly targetVital: CwvVitalKey;
  readonly estimatedImpactScore: number;
  readonly estimatedEffortScore: number;
  readonly estimatedRiskScore: number;
  readonly effort: CwvEffortLevel;
  readonly risk: CwvRiskLevel;
  readonly permissionBit: number;
  readonly astTag?: string;
  readonly designTokenRef?: string;
  readonly estimatedSavingsMs?: number;
  readonly estimatedClsDelta?: number;
}

export interface CwvOptimizationAction extends CwvActionCandidate {
  readonly rrfScore: number;
  readonly impactRank: number;
  readonly effortRank: number;
  readonly riskRank: number;
  readonly pushedDown: boolean;
}

export interface CwvPredicateFilter {
  readonly targetVitals?: readonly CwvVitalKey[];
  readonly maxRisk?: CwvRiskLevel;
  readonly maxEffort?: CwvEffortLevel;
  readonly minImpactScore?: number;
  readonly astTagPrefix?: string;
}

export interface QueryPlanSummary {
  readonly planId: string;
  readonly plannerMode: "cost_based_primary" | "deterministic_offline_fallback";
  readonly rrfK: number;
  readonly totalCandidates: number;
  readonly afterPredicatePushdown: number;
  readonly afterPermissionBitmap: number;
  readonly estimatedCostUnits: number;
  readonly pushedPredicates: readonly string[];
  readonly executionTimeMs: number;
  readonly memoryUsedBytes: number;
  readonly memoryCeilingBytes: number;
}

export interface PersistedF06StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: CwvStateStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly previous_checksum: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CwvOptimizeRequest {
  readonly tenantId: string;
  readonly projectId: string;
  readonly snapshot: CwvMetricSnapshot;
  readonly candidates?: readonly CwvActionCandidate[];
  readonly filter?: CwvPredicateFilter;
  readonly tenantPermissionBitmap?: readonly number[];
  readonly resourcePermissionBitmap?: readonly number[];
  readonly cursor?: string;
  readonly limit?: number;
}

export interface CwvCursorPayload {
  readonly offset: number;
  readonly planId: string;
  readonly tenantId: string;
  readonly checksumPrefix: string;
}

export interface CwvOptimizeResponse {
  readonly stateId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly deduplicated: boolean;
  readonly status: CwvStateStatus;
  readonly auditChecksum: string;
  readonly queryPlan: QueryPlanSummary;
  readonly actions: readonly CwvOptimizationAction[];
  readonly nextCursor: string | null;
  readonly totalMatched: number;
  readonly contracts: readonly string[];
}

export interface CwvStatePageResponse {
  readonly tenantId: string;
  readonly items: readonly PersistedF06StateRecord[];
  readonly nextCursor: string | null;
  readonly totalCount: number;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: CwvErrorCode;
      readonly message: string;
      readonly status: number;
    };

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const VITAL_SET = new Set<string>(CWV_VITAL_KEYS);
const EFFORT_SET = new Set<string>(Object.values(CWV_EFFORT_LEVEL));
const RISK_SET = new Set<string>(Object.values(CWV_RISK_LEVEL));

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isFiniteNonNegativeNumber = (value: unknown): value is number => {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
};

export const hasPrototypePollution = (value: unknown): boolean => {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasPrototypePollution(item)) {
        return true;
      }
    }
    return false;
  }

  if (typeof value !== "object" || value === null) {
    return false;
  }

  const record = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(record)) {
    if (DANGEROUS_KEYS.has(key)) {
      return true;
    }
    if (hasPrototypePollution(record[key])) {
      return true;
    }
  }

  return false;
};

export const validatePayloadSize = (
  rawByteLength: number
): ValidationResult<number> => {
  if (!Number.isFinite(rawByteLength) || rawByteLength < 0) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "Invalid payload byte length.",
      status: 400,
    };
  }
  if (rawByteLength > CWV_MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: `Payload exceeds maximum allowed size of ${CWV_MAX_PAYLOAD_BYTES} bytes (1 MiB).`,
      status: 413,
    };
  }
  return { ok: true, value: rawByteLength };
};

export const encodeCursor = (payload: CwvCursorPayload): string => {
  const serialized = JSON.stringify(payload);
  return Buffer.from(serialized, "utf8").toString("base64url");
};

export const decodeCursor = (
  cursor: string
): ValidationResult<CwvCursorPayload> => {
  if (!isNonEmptyString(cursor) || cursor.length > 1024) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_CURSOR,
      message: "Cursor must be a non-empty base64url string.",
      status: 400,
    };
  }

  if (!/^[A-Za-z0-9_-]+$/.test(cursor)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_CURSOR,
      message: "Cursor contains invalid base64url characters.",
      status: 400,
    };
  }

  let parsed: unknown;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    parsed = JSON.parse(decoded);
  } catch {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_CURSOR,
      message: "Cursor could not be decoded.",
      status: 400,
    };
  }

  if (hasPrototypePollution(parsed) || !isRecord(parsed)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_CURSOR,
      message: "Cursor payload is malformed.",
      status: 400,
    };
  }

  const offset = parsed.offset;
  const planId = parsed.planId;
  const tenantId = parsed.tenantId;
  const checksumPrefix = parsed.checksumPrefix;

  if (
    typeof offset !== "number" ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    !isNonEmptyString(planId) ||
    !isNonEmptyString(tenantId) ||
    typeof checksumPrefix !== "string"
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_CURSOR,
      message: "Cursor is missing required pagination fields.",
      status: 400,
    };
  }

  return {
    ok: true,
    value: {
      offset,
      planId,
      tenantId,
      checksumPrefix,
    },
  };
};

const validateSnapshot = (
  value: unknown
): ValidationResult<CwvMetricSnapshot> => {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "snapshot must be an object.",
      status: 400,
    };
  }

  if (
    !isFiniteNonNegativeNumber(value.lcpMs) ||
    !isFiniteNonNegativeNumber(value.inpMs) ||
    !isFiniteNonNegativeNumber(value.clsScore) ||
    !isFiniteNonNegativeNumber(value.ttfbMs) ||
    !isFiniteNonNegativeNumber(value.fcpMs)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message:
        "snapshot metrics (lcpMs, inpMs, clsScore, ttfbMs, fcpMs) must be finite non-negative numbers.",
      status: 400,
    };
  }

  if (
    !isNonEmptyString(value.capturedAt) ||
    !isNonEmptyString(value.routePath)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message:
        "snapshot.capturedAt and snapshot.routePath must be non-empty strings.",
      status: 400,
    };
  }

  if (value.deviceClass !== "mobile" && value.deviceClass !== "desktop") {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: 'snapshot.deviceClass must be "mobile" or "desktop".',
      status: 400,
    };
  }

  return {
    ok: true,
    value: {
      lcpMs: value.lcpMs,
      inpMs: value.inpMs,
      clsScore: value.clsScore,
      ttfbMs: value.ttfbMs,
      fcpMs: value.fcpMs,
      capturedAt: value.capturedAt,
      routePath: value.routePath,
      deviceClass: value.deviceClass,
    },
  };
};

const validateCandidate = (
  value: unknown,
  index: number
): ValidationResult<CwvActionCandidate> => {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}] must be an object.`,
      status: 400,
    };
  }

  if (
    !isNonEmptyString(value.actionId) ||
    !isNonEmptyString(value.title) ||
    !isNonEmptyString(value.description)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}] requires non-empty actionId, title, and description.`,
      status: 400,
    };
  }

  if (
    typeof value.targetVital !== "string" ||
    !VITAL_SET.has(value.targetVital)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}].targetVital must be one of LCP, INP, CLS, TTFB, FCP.`,
      status: 400,
    };
  }

  if (
    !isFiniteNonNegativeNumber(value.estimatedImpactScore) ||
    !isFiniteNonNegativeNumber(value.estimatedEffortScore) ||
    !isFiniteNonNegativeNumber(value.estimatedRiskScore)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}] scores must be finite non-negative numbers.`,
      status: 400,
    };
  }

  if (typeof value.effort !== "string" || !EFFORT_SET.has(value.effort)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}].effort must be LOW, MEDIUM, or HIGH.`,
      status: 400,
    };
  }

  if (typeof value.risk !== "string" || !RISK_SET.has(value.risk)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}].risk must be LOW, MEDIUM, or HIGH.`,
      status: 400,
    };
  }

  if (
    typeof value.permissionBit !== "number" ||
    !Number.isInteger(value.permissionBit) ||
    value.permissionBit < 0 ||
    value.permissionBit > 1023
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `candidates[${index}].permissionBit must be an integer between 0 and 1023.`,
      status: 400,
    };
  }

  return {
    ok: true,
    value: {
      actionId: value.actionId,
      title: value.title,
      description: value.description,
      targetVital: value.targetVital as CwvVitalKey,
      estimatedImpactScore: value.estimatedImpactScore,
      estimatedEffortScore: value.estimatedEffortScore,
      estimatedRiskScore: value.estimatedRiskScore,
      effort: value.effort as CwvEffortLevel,
      risk: value.risk as CwvRiskLevel,
      permissionBit: value.permissionBit,
      astTag: typeof value.astTag === "string" ? value.astTag : undefined,
      designTokenRef:
        typeof value.designTokenRef === "string"
          ? value.designTokenRef
          : undefined,
      estimatedSavingsMs:
        typeof value.estimatedSavingsMs === "number" &&
        Number.isFinite(value.estimatedSavingsMs)
          ? value.estimatedSavingsMs
          : undefined,
      estimatedClsDelta:
        typeof value.estimatedClsDelta === "number" &&
        Number.isFinite(value.estimatedClsDelta)
          ? value.estimatedClsDelta
          : undefined,
    },
  };
};

const validateBitmapArray = (
  value: unknown,
  fieldName: string
): ValidationResult<readonly number[]> => {
  if (!Array.isArray(value) || value.length === 0 || value.length > 32) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: `${fieldName} must be a non-empty array of up to 32 uint32 integers.`,
      status: 400,
    };
  }

  const words: number[] = [];
  for (const word of value) {
    if (
      typeof word !== "number" ||
      !Number.isInteger(word) ||
      word < 0 ||
      word > 0xffffffff
    ) {
      return {
        ok: false,
        code: CWV_ERROR_CODES.INVALID_PAYLOAD,
        message: `${fieldName} elements must be uint32 integers (0..4294967295).`,
        status: 400,
      };
    }
    words.push(word >>> 0);
  }
  return { ok: true, value: words };
};

const validateFilter = (
  value: unknown
): ValidationResult<CwvPredicateFilter> => {
  if (!isRecord(value)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "filter must be an object.",
      status: 400,
    };
  }

  let targetVitals: CwvVitalKey[] | undefined;
  if (value.targetVitals !== undefined) {
    if (!Array.isArray(value.targetVitals)) {
      return {
        ok: false,
        code: CWV_ERROR_CODES.INVALID_PAYLOAD,
        message: "filter.targetVitals must be an array.",
        status: 400,
      };
    }
    targetVitals = [];
    for (const vital of value.targetVitals) {
      if (typeof vital !== "string" || !VITAL_SET.has(vital)) {
        return {
          ok: false,
          code: CWV_ERROR_CODES.INVALID_PAYLOAD,
          message: "filter.targetVitals contains an unsupported vital.",
          status: 400,
        };
      }
      targetVitals.push(vital as CwvVitalKey);
    }
  }

  if (
    value.maxRisk !== undefined &&
    (typeof value.maxRisk !== "string" || !RISK_SET.has(value.maxRisk))
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "filter.maxRisk must be LOW, MEDIUM, or HIGH.",
      status: 400,
    };
  }

  if (
    value.maxEffort !== undefined &&
    (typeof value.maxEffort !== "string" || !EFFORT_SET.has(value.maxEffort))
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "filter.maxEffort must be LOW, MEDIUM, or HIGH.",
      status: 400,
    };
  }

  if (
    value.minImpactScore !== undefined &&
    !isFiniteNonNegativeNumber(value.minImpactScore)
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "filter.minImpactScore must be a finite non-negative number.",
      status: 400,
    };
  }

  if (
    value.astTagPrefix !== undefined &&
    typeof value.astTagPrefix !== "string"
  ) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "filter.astTagPrefix must be a string.",
      status: 400,
    };
  }

  return {
    ok: true,
    value: {
      targetVitals,
      maxRisk: value.maxRisk as CwvRiskLevel | undefined,
      maxEffort: value.maxEffort as CwvEffortLevel | undefined,
      minImpactScore: value.minImpactScore,
      astTagPrefix: value.astTagPrefix,
    },
  };
};

export const validateCwvOptimizeRequest = (
  input: unknown,
  rawByteLength?: number
): ValidationResult<CwvOptimizeRequest> => {
  if (rawByteLength !== undefined) {
    const sizeCheck = validatePayloadSize(rawByteLength);
    if (!sizeCheck.ok) {
      return sizeCheck;
    }
  }

  if (hasPrototypePollution(input)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.PROTOTYPE_POLLUTION,
      message: "Payload rejected due to forbidden prototype keys.",
      status: 400,
    };
  }

  if (!isRecord(input)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "Request body must be a JSON object.",
      status: 400,
    };
  }

  if (!isNonEmptyString(input.tenantId) || !isNonEmptyString(input.projectId)) {
    return {
      ok: false,
      code: CWV_ERROR_CODES.INVALID_PAYLOAD,
      message: "tenantId and projectId must be non-empty strings.",
      status: 400,
    };
  }

  const snapshotResult = validateSnapshot(input.snapshot);
  if (!snapshotResult.ok) {
    return snapshotResult;
  }

  let candidates: CwvActionCandidate[] | undefined;
  if (input.candidates !== undefined) {
    if (!Array.isArray(input.candidates)) {
      return {
        ok: false,
        code: CWV_ERROR_CODES.INVALID_PAYLOAD,
        message: "candidates must be an array.",
        status: 400,
      };
    }
    candidates = [];
    for (let i = 0; i < input.candidates.length; i += 1) {
      const candidateResult = validateCandidate(input.candidates[i], i);
      if (!candidateResult.ok) {
        return candidateResult;
      }
      candidates.push(candidateResult.value);
    }
  }

  let filter: CwvPredicateFilter | undefined;
  if (input.filter !== undefined) {
    const filterResult = validateFilter(input.filter);
    if (!filterResult.ok) {
      return filterResult;
    }
    filter = filterResult.value;
  }

  let tenantPermissionBitmap: readonly number[] | undefined;
  if (input.tenantPermissionBitmap !== undefined) {
    const bitmapResult = validateBitmapArray(
      input.tenantPermissionBitmap,
      "tenantPermissionBitmap"
    );
    if (!bitmapResult.ok) {
      return bitmapResult;
    }
    tenantPermissionBitmap = bitmapResult.value;
  }

  let resourcePermissionBitmap: readonly number[] | undefined;
  if (input.resourcePermissionBitmap !== undefined) {
    const bitmapResult = validateBitmapArray(
      input.resourcePermissionBitmap,
      "resourcePermissionBitmap"
    );
    if (!bitmapResult.ok) {
      return bitmapResult;
    }
    resourcePermissionBitmap = bitmapResult.value;
  }

  let cursor: string | undefined;
  if (input.cursor !== undefined) {
    if (typeof input.cursor !== "string") {
      return {
        ok: false,
        code: CWV_ERROR_CODES.INVALID_CURSOR,
        message: "cursor must be a string.",
        status: 400,
      };
    }
    const decoded = decodeCursor(input.cursor);
    if (!decoded.ok) {
      return decoded;
    }
    if (decoded.value.tenantId !== input.tenantId) {
      return {
        ok: false,
        code: CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
        message: "Cursor tenant does not match authenticated request tenant.",
        status: 403,
      };
    }
    cursor = input.cursor;
  }

  let limit: number | undefined;
  if (input.limit !== undefined) {
    if (
      typeof input.limit !== "number" ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > CWV_MAX_PAGE_SIZE
    ) {
      return {
        ok: false,
        code: CWV_ERROR_CODES.INVALID_PAYLOAD,
        message: `limit must be an integer between 1 and ${CWV_MAX_PAGE_SIZE}.`,
        status: 400,
      };
    }
    limit = input.limit;
  }

  return {
    ok: true,
    value: {
      tenantId: input.tenantId,
      projectId: input.projectId,
      snapshot: snapshotResult.value,
      candidates,
      filter,
      tenantPermissionBitmap,
      resourcePermissionBitmap,
      cursor,
      limit,
    },
  };
};

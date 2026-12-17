export const EDGE_PUBLISH_OWNER = "OWN-13" as const;
export const EDGE_PUBLISH_CANONICAL_OWNER = "CANONICAL-OWNER" as const;
export const EDGE_PUBLISH_RELEASE = "R05" as const;
export const EDGE_PUBLISH_FROZEN_WINDOW = "Q2-27" as const;
export const EDGE_PUBLISH_EVENT_TYPE =
  "com.atelier.r05.edge_ssr_static_publishing.v1" as const;
export const EDGE_PUBLISH_ENDPOINT =
  "/api/v2/rj_webstudio/edge-ssr-static-publishing" as const;
export const EDGE_PUBLISH_ENTITY_TABLE =
  "rj_webstudio_core_f03_state_f03" as const;
export const EDGE_PUBLISH_CONTRACTS = [
  "contracts.design.tokens.dtcg.v1",
  "contracts.ast.tagger.v1",
] as const;

export const MAX_PAYLOAD_BYTES = 1_048_576 as const;
export const MAX_OPS_PER_REQUEST = 500 as const;
export const MAX_ROUTE_PATH_LENGTH = 512 as const;
export const MAX_IDENTIFIER_LENGTH = 128 as const;
export const MAX_HEADERS_PER_OP = 32 as const;

export const EDGE_PUBLISH_STATUS = {
  QUEUED: "QUEUED",
  RECONCILING: "RECONCILING",
  COMPACTED: "COMPACTED",
  PUBLISHED: "PUBLISHED",
  OFFLINE_FALLBACK: "OFFLINE_FALLBACK",
  FAILED: "FAILED",
} as const;

export type EdgePublishStatus =
  (typeof EDGE_PUBLISH_STATUS)[keyof typeof EDGE_PUBLISH_STATUS];

export const EDGE_PUBLISH_OP_KIND = {
  UPSERT_ROUTE: "UPSERT_ROUTE",
  DELETE_ROUTE: "DELETE_ROUTE",
  UPDATE_TOKENS: "UPDATE_TOKENS",
  UPDATE_AST_TAG: "UPDATE_AST_TAG",
} as const;

export type EdgePublishOpKind =
  (typeof EDGE_PUBLISH_OP_KIND)[keyof typeof EDGE_PUBLISH_OP_KIND];

export const EDGE_RENDER_MODE = {
  SSR: "SSR",
  STATIC: "STATIC",
  ISR: "ISR",
} as const;

export type EdgeRenderMode =
  (typeof EDGE_RENDER_MODE)[keyof typeof EDGE_RENDER_MODE];

export const EDGE_ERROR_CODE = {
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  VALIDATION_ERROR: "OWN13_VALIDATION_ERROR",
  NOT_FOUND: "OWN13_NOT_FOUND",
  TIMEOUT: "OWN13_TIMEOUT",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
} as const;

export type EdgeErrorCode =
  (typeof EDGE_ERROR_CODE)[keyof typeof EDGE_ERROR_CODE];

export type VectorClock = Readonly<Record<string, number>>;
export type MutableVectorClock = Record<string, number>;

export interface PublishDeltaOp {
  readonly opId: string;
  readonly kind: EdgePublishOpKind;
  readonly path: string;
  readonly replicaId: string;
  readonly lamportClock: number;
  readonly vectorClock: VectorClock;
  readonly renderMode: EdgeRenderMode;
  readonly contentHash?: string;
  readonly htmlBody?: string;
  readonly designTokenRef?: string;
  readonly astTagDigest?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly ttlSeconds?: number;
  readonly timestampIso: string;
}

export interface EdgeRouteManifestEntry {
  readonly path: string;
  readonly renderMode: EdgeRenderMode;
  readonly contentDigest: string;
  readonly etag: string;
  readonly lamportClock: number;
  readonly replicaId: string;
  readonly opId: string;
  readonly designTokenRef?: string;
  readonly astTagDigest?: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly ttlSeconds: number;
  readonly updatedAt: string;
}

export interface EdgeSnapshotManifest {
  readonly manifestId: string;
  readonly tenantId: string;
  readonly siteId: string;
  readonly version: number;
  readonly lamportClock: number;
  readonly vectorClock: VectorClock;
  readonly routes: readonly EdgeRouteManifestEntry[];
  readonly contentDigest: string;
  readonly etag: string;
  readonly contracts: readonly string[];
  readonly compactedAt: string;
  readonly offlineFallback: boolean;
}

export interface PersistedF03StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: EdgePublishStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface PublishRequest {
  readonly tenantId: string;
  readonly siteId: string;
  readonly idempotencyKey: string;
  readonly operations: readonly PublishDeltaOp[];
  readonly traceId?: string;
  readonly correlationId?: string;
}

export interface PublishResponse {
  readonly record: PersistedF03StateRecord;
  readonly manifest: EdgeSnapshotManifest;
  readonly appliedOps: number;
  readonly supersededOps: number;
  readonly deduplicated: boolean;
  readonly offlineFallback: boolean;
  readonly propagationMs: number;
  readonly eventType: typeof EDGE_PUBLISH_EVENT_TYPE;
}

export interface DeltaCatchupResponse {
  readonly tenantId: string;
  readonly sinceLamportClock: number;
  readonly currentLamportClock: number;
  readonly vectorClock: VectorClock;
  readonly deltas: readonly PublishDeltaOp[];
  readonly manifestEtag: string | null;
  readonly catchupMs: number;
}

export interface EdgeErrorEnvelope {
  readonly error: {
    readonly code: EdgeErrorCode;
    readonly message: string;
    readonly status: number;
    readonly retryable: boolean;
    readonly traceId: string;
    readonly correlationId: string;
    readonly timestamp: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: string; readonly field?: string };

const FORBIDDEN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const VALID_OP_KINDS = new Set<string>(Object.values(EDGE_PUBLISH_OP_KIND));
const VALID_RENDER_MODES = new Set<string>(Object.values(EDGE_RENDER_MODE));
const IDENTIFIER_PATTERN = /^[a-zA-Z0-9._:@/-]{1,128}$/;
const SAFE_ROUTE_PATH_PATTERN = /^\/[a-zA-Z0-9/_\-.~:%]*$/;
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
const HEADER_NAME_PATTERN = /^[a-zA-Z0-9-]{1,64}$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const containsPrototypePollution = (
  value: unknown,
  depth = 0
): boolean => {
  if (depth > 32) {
    return true;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsPrototypePollution(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  if (typeof value === "object" && value !== null) {
    const ownKeys = Object.getOwnPropertyNames(value);
    for (const key of ownKeys) {
      if (FORBIDDEN_KEYS.has(key)) {
        return true;
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (
        descriptor !== undefined &&
        containsPrototypePollution(descriptor.value, depth + 1)
      ) {
        return true;
      }
    }
  }
  return false;
};

export const safeJsonParse = (rawJson: string): ValidationResult<unknown> => {
  const byteLength = Buffer.byteLength(rawJson, "utf8");
  if (byteLength > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      error: `Payload exceeds maximum size of ${MAX_PAYLOAD_BYTES} bytes`,
      field: "body",
    };
  }
  if (rawJson.trim().length === 0) {
    return {
      ok: false,
      error: "Request body must not be empty",
      field: "body",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson, (key, value: unknown) => {
      if (FORBIDDEN_KEYS.has(key)) {
        throw new Error(`Forbidden property key: ${key}`);
      }
      return value;
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Invalid JSON payload";
    return { ok: false, error: message, field: "body" };
  }
  if (containsPrototypePollution(parsed)) {
    return {
      ok: false,
      error: "Prototype pollution key detected in payload",
      field: "body",
    };
  }
  return { ok: true, value: parsed };
};

export const isSafeRoutePath = (path: string): boolean => {
  if (
    path.length === 0 ||
    path.length > MAX_ROUTE_PATH_LENGTH ||
    !path.startsWith("/")
  ) {
    return false;
  }
  if (CONTROL_CHAR_PATTERN.test(path)) {
    return false;
  }
  if (path.includes("\\") || path.includes("//") || path.includes("..")) {
    return false;
  }
  const lower = path.toLowerCase();
  if (
    lower.includes("javascript:") ||
    lower.includes("data:") ||
    lower.includes("http://") ||
    lower.includes("https://") ||
    lower.includes("%2e%2e") ||
    lower.includes("%2f%2f") ||
    lower.includes("%00")
  ) {
    return false;
  }
  return SAFE_ROUTE_PATH_PATTERN.test(path);
};

const isValidIdentifier = (value: unknown): value is string => {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH &&
    IDENTIFIER_PATTERN.test(value)
  );
};

const isNonNegativeSafeInteger = (value: unknown): value is number => {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    Number.isSafeInteger(value) &&
    value >= 0
  );
};

const validateVectorClock = (
  input: unknown,
  fieldPrefix: string
): ValidationResult<VectorClock> => {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      error: "vectorClock must be a plain object",
      field: `${fieldPrefix}.vectorClock`,
    };
  }
  const keys = Object.keys(input).sort();
  if (keys.length === 0 || keys.length > 128) {
    return {
      ok: false,
      error: "vectorClock must have between 1 and 128 replica entries",
      field: `${fieldPrefix}.vectorClock`,
    };
  }
  const normalized: MutableVectorClock = {};
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || !isValidIdentifier(key)) {
      return {
        ok: false,
        error: `Invalid replica key in vectorClock: ${key}`,
        field: `${fieldPrefix}.vectorClock.${key}`,
      };
    }
    const clockVal = input[key];
    if (!isNonNegativeSafeInteger(clockVal)) {
      return {
        ok: false,
        error: `vectorClock value for ${key} must be a non-negative integer`,
        field: `${fieldPrefix}.vectorClock.${key}`,
      };
    }
    normalized[key] = clockVal;
  }
  return { ok: true, value: normalized };
};

const validateHeaders = (
  input: unknown,
  fieldPrefix: string
): ValidationResult<Readonly<Record<string, string>>> => {
  if (input === undefined) {
    return { ok: true, value: {} };
  }
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      error: "headers must be a plain string map",
      field: `${fieldPrefix}.headers`,
    };
  }
  const keys = Object.keys(input).sort();
  if (keys.length > MAX_HEADERS_PER_OP) {
    return {
      ok: false,
      error: `headers cannot exceed ${MAX_HEADERS_PER_OP} entries`,
      field: `${fieldPrefix}.headers`,
    };
  }
  const normalized: Record<string, string> = {};
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key) || !HEADER_NAME_PATTERN.test(key)) {
      return {
        ok: false,
        error: `Invalid header name: ${key}`,
        field: `${fieldPrefix}.headers.${key}`,
      };
    }
    const val = input[key];
    if (
      typeof val !== "string" ||
      val.length > 1024 ||
      CONTROL_CHAR_PATTERN.test(val)
    ) {
      return {
        ok: false,
        error: `Invalid header value for ${key}`,
        field: `${fieldPrefix}.headers.${key}`,
      };
    }
    normalized[key.toLowerCase()] = val;
  }
  return { ok: true, value: normalized };
};

const validateDeltaOp = (
  input: unknown,
  index: number
): ValidationResult<PublishDeltaOp> => {
  const prefix = `operations[${index}]`;
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      error: "Operation must be a plain object",
      field: prefix,
    };
  }
  if (!isValidIdentifier(input.opId)) {
    return {
      ok: false,
      error: "opId must be a valid non-empty identifier",
      field: `${prefix}.opId`,
    };
  }
  if (typeof input.kind !== "string" || !VALID_OP_KINDS.has(input.kind)) {
    return {
      ok: false,
      error: "kind must be a valid EdgePublishOpKind",
      field: `${prefix}.kind`,
    };
  }
  if (typeof input.path !== "string" || !isSafeRoutePath(input.path)) {
    return {
      ok: false,
      error: "path must be a safe normalized route starting with '/'",
      field: `${prefix}.path`,
    };
  }
  if (!isValidIdentifier(input.replicaId)) {
    return {
      ok: false,
      error: "replicaId must be a valid non-empty identifier",
      field: `${prefix}.replicaId`,
    };
  }
  if (!isNonNegativeSafeInteger(input.lamportClock)) {
    return {
      ok: false,
      error: "lamportClock must be a non-negative integer",
      field: `${prefix}.lamportClock`,
    };
  }
  const vcResult = validateVectorClock(input.vectorClock, prefix);
  if (!vcResult.ok) {
    return vcResult;
  }
  if (
    typeof input.renderMode !== "string" ||
    !VALID_RENDER_MODES.has(input.renderMode)
  ) {
    return {
      ok: false,
      error: "renderMode must be SSR, STATIC, or ISR",
      field: `${prefix}.renderMode`,
    };
  }
  if (
    input.contentHash !== undefined &&
    (typeof input.contentHash !== "string" || input.contentHash.length > 128)
  ) {
    return {
      ok: false,
      error: "contentHash must be a string <= 128 chars",
      field: `${prefix}.contentHash`,
    };
  }
  if (input.htmlBody !== undefined && typeof input.htmlBody !== "string") {
    return {
      ok: false,
      error: "htmlBody must be a string",
      field: `${prefix}.htmlBody`,
    };
  }
  if (
    input.designTokenRef !== undefined &&
    (typeof input.designTokenRef !== "string" ||
      input.designTokenRef.length > 256)
  ) {
    return {
      ok: false,
      error: "designTokenRef must be a string <= 256 chars",
      field: `${prefix}.designTokenRef`,
    };
  }
  if (
    input.astTagDigest !== undefined &&
    (typeof input.astTagDigest !== "string" || input.astTagDigest.length > 128)
  ) {
    return {
      ok: false,
      error: "astTagDigest must be a string <= 128 chars",
      field: `${prefix}.astTagDigest`,
    };
  }
  const headersResult = validateHeaders(input.headers, prefix);
  if (!headersResult.ok) {
    return headersResult;
  }
  if (
    input.ttlSeconds !== undefined &&
    !isNonNegativeSafeInteger(input.ttlSeconds)
  ) {
    return {
      ok: false,
      error: "ttlSeconds must be a non-negative integer",
      field: `${prefix}.ttlSeconds`,
    };
  }
  if (
    typeof input.timestampIso !== "string" ||
    Number.isNaN(Date.parse(input.timestampIso))
  ) {
    return {
      ok: false,
      error: "timestampIso must be a valid ISO-8601 timestamp",
      field: `${prefix}.timestampIso`,
    };
  }

  return {
    ok: true,
    value: {
      opId: input.opId,
      kind: input.kind as EdgePublishOpKind,
      path: input.path,
      replicaId: input.replicaId,
      lamportClock: input.lamportClock,
      vectorClock: vcResult.value,
      renderMode: input.renderMode as EdgeRenderMode,
      contentHash: input.contentHash,
      htmlBody: input.htmlBody,
      designTokenRef: input.designTokenRef,
      astTagDigest: input.astTagDigest,
      headers: headersResult.value,
      ttlSeconds: input.ttlSeconds,
      timestampIso: input.timestampIso,
    },
  };
};

export const validatePublishRequest = (
  input: unknown,
  overrideIdempotencyKey?: string
): ValidationResult<PublishRequest> => {
  if (containsPrototypePollution(input)) {
    return {
      ok: false,
      error: "Prototype pollution key detected in request",
      field: "body",
    };
  }
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      error: "Request body must be a JSON object",
      field: "body",
    };
  }

  const serializedBytes = Buffer.byteLength(JSON.stringify(input), "utf8");
  if (serializedBytes > MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      error: `Payload exceeds maximum size of ${MAX_PAYLOAD_BYTES} bytes`,
      field: "body",
    };
  }

  if (!isValidIdentifier(input.tenantId)) {
    return {
      ok: false,
      error: "tenantId must be a valid non-empty identifier",
      field: "tenantId",
    };
  }
  if (!isValidIdentifier(input.siteId)) {
    return {
      ok: false,
      error: "siteId must be a valid non-empty identifier",
      field: "siteId",
    };
  }

  const rawIdempotencyKey =
    overrideIdempotencyKey !== undefined && overrideIdempotencyKey.length > 0
      ? overrideIdempotencyKey
      : input.idempotencyKey;
  if (!isValidIdentifier(rawIdempotencyKey)) {
    return {
      ok: false,
      error: "idempotencyKey must be a valid non-empty identifier",
      field: "idempotencyKey",
    };
  }

  if (
    !Array.isArray(input.operations) ||
    input.operations.length === 0 ||
    input.operations.length > MAX_OPS_PER_REQUEST
  ) {
    return {
      ok: false,
      error: `operations must be an array with 1 to ${MAX_OPS_PER_REQUEST} items`,
      field: "operations",
    };
  }

  const validatedOps: PublishDeltaOp[] = [];
  for (let i = 0; i < input.operations.length; i += 1) {
    const opResult = validateDeltaOp(input.operations[i], i);
    if (!opResult.ok) {
      return opResult;
    }
    validatedOps.push(opResult.value);
  }

  if (input.traceId !== undefined && !isValidIdentifier(input.traceId)) {
    return {
      ok: false,
      error: "traceId must be a valid identifier",
      field: "traceId",
    };
  }
  if (
    input.correlationId !== undefined &&
    !isValidIdentifier(input.correlationId)
  ) {
    return {
      ok: false,
      error: "correlationId must be a valid identifier",
      field: "correlationId",
    };
  }

  return {
    ok: true,
    value: {
      tenantId: input.tenantId,
      siteId: input.siteId,
      idempotencyKey: rawIdempotencyKey,
      operations: validatedOps,
      traceId: input.traceId,
      correlationId: input.correlationId,
    },
  };
};

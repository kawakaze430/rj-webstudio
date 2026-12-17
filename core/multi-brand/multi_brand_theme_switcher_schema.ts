export const F07_OWNER = "OWN-13" as const;
export const F07_CANONICAL_ROLE = "CANONICAL-OWNER" as const;
export const F07_RELEASE_TRAIN = "R05" as const;
export const F07_FROZEN_WINDOW = "Q2-27" as const;
export const F07_EVENT_TYPE =
  "com.atelier.r05.multi_brand_theme_switcher.v1" as const;
export const F07_ENDPOINT =
  "/api/v2/rj_webstudio/multi-brand-theme-switcher" as const;
export const F07_ENTITY_TABLE = "rj_webstudio_core_f07_state_f07" as const;
export const F07_CONTRACTS = [
  "contracts.design.tokens.dtcg.v1",
  "contracts.ast.tagger.v1",
] as const;
export const F07_MAX_PAYLOAD_BYTES = 1_048_576 as const;

export const F07_TIMEOUTS = {
  connectMs: 1500,
  requestMs: 5000,
  maxMs: 30_000,
} as const;

export const F07_CIRCUIT_BREAKER_DEFAULTS = {
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
  maxRetries: 3,
} as const;

export const THEME_MODES = {
  LIGHT: "light",
  DARK: "dark",
  HIGH_CONTRAST: "high-contrast",
  SYSTEM: "system",
} as const;

export type ThemeMode = (typeof THEME_MODES)[keyof typeof THEME_MODES];

export const F07_RECORD_STATUS = {
  QUEUED: "QUEUED",
  PROCESSING: "PROCESSING",
  COMPLETED: "COMPLETED",
  FALLBACK: "FALLBACK",
  FAILED: "FAILED",
} as const;

export type F07RecordStatus =
  (typeof F07_RECORD_STATUS)[keyof typeof F07_RECORD_STATUS];

export const F07_ERROR_CODES = {
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  INVALID_PAYLOAD: "OWN13_INVALID_PAYLOAD",
  PAYLOAD_TOO_LARGE: "OWN13_PAYLOAD_TOO_LARGE",
  NOT_FOUND: "OWN13_NOT_FOUND",
  CONFLICT: "OWN13_CONFLICT",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
  FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
} as const;

export type F07ErrorCode =
  (typeof F07_ERROR_CODES)[keyof typeof F07_ERROR_CODES];

export type ThemeTokenValue = string | number;
export type ThemeTokenMap = Readonly<Record<string, ThemeTokenValue>>;

export interface BrandThemeLayer {
  readonly brandId: string;
  readonly parentBrandId?: string;
  readonly layerOrder: number;
  readonly mode: ThemeMode;
  readonly locale?: string;
  readonly tokens: ThemeTokenMap;
}

export interface ThemeSwitchTrigger {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly brandId: string;
  readonly mode: ThemeMode;
  readonly locale: string;
  readonly targetId: string;
  readonly layers: readonly BrandThemeLayer[];
  readonly overrideTokens: ThemeTokenMap;
  readonly correlationId: string;
  readonly traceId: string;
  readonly scheduledAt: string;
  readonly allowOfflineFallback: boolean;
}

export interface ResolvedBrandTheme {
  readonly brandId: string;
  readonly mode: ThemeMode;
  readonly locale: string;
  readonly inheritanceChain: readonly string[];
  readonly layersApplied: readonly string[];
  readonly resolvedTokens: Readonly<Record<string, string>>;
  readonly cssCustomProperties: string;
  readonly dtcgTokenCount: number;
  readonly astTaggerSelector: string;
  readonly tokenDigest: string;
  readonly fallbackApplied: boolean;
}

export interface PersistedF07StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F07RecordStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CloudEventEnvelope<TData = ThemeSwitchEventData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof F07_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly tenantid: string;
  readonly traceid: string;
  readonly correlationid: string;
  readonly idempotencykey: string;
  readonly auditchecksum: string;
  readonly data: TData;
}

export interface ThemeSwitchEventData {
  readonly recordId: string;
  readonly tenantId: string;
  readonly targetId: string;
  readonly status: F07RecordStatus;
  readonly replayed: boolean;
  readonly fallbackApplied: boolean;
  readonly fallbackReason?: F07ErrorCode;
  readonly dispatchLagMs: number;
  readonly theme: ResolvedBrandTheme;
}

export interface F07ErrorEnvelope {
  readonly error: {
    readonly code: F07ErrorCode;
    readonly message: string;
    readonly owner: typeof F07_OWNER;
    readonly correlationId: string;
    readonly traceId: string;
    readonly retryable: boolean;
    readonly timestamp: string;
  };
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: F07ErrorCode;
      readonly status: number;
      readonly message: string;
    };

const FORBIDDEN_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const VALID_THEME_MODES = new Set<string>([
  THEME_MODES.LIGHT,
  THEME_MODES.DARK,
  THEME_MODES.HIGH_CONTRAST,
  THEME_MODES.SYSTEM,
]);

const BRAND_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TARGET_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const LOCALE_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const TOKEN_KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const UNSAFE_CSS_VALUE_PATTERN =
  /(?:<\/style>|javascript:|expression\s*\(|@import\b|url\s*\(\s*["']?\s*data:text\/html)/i;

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
  if (depth > 32 || value === null || typeof value !== "object") {
    return false;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      if (containsPrototypePollution(item, depth + 1)) {
        return true;
      }
    }
    return false;
  }
  const keys = Object.getOwnPropertyNames(value);
  for (const key of keys) {
    if (FORBIDDEN_KEYS.has(key)) {
      return true;
    }
    const next = (value as Record<string, unknown>)[key];
    if (containsPrototypePollution(next, depth + 1)) {
      return true;
    }
  }
  return false;
};

export const validatePayloadSize = (
  rawPayload: string | Uint8Array
): ValidationResult<number> => {
  const byteLength =
    typeof rawPayload === "string"
      ? Buffer.byteLength(rawPayload, "utf8")
      : rawPayload.byteLength;
  if (byteLength > F07_MAX_PAYLOAD_BYTES) {
    return {
      ok: false,
      code: F07_ERROR_CODES.PAYLOAD_TOO_LARGE,
      status: 413,
      message: `Payload size ${String(byteLength)} bytes exceeds maximum limit of ${String(F07_MAX_PAYLOAD_BYTES)} bytes.`,
    };
  }
  return { ok: true, value: byteLength };
};

const validateTokenMap = (
  raw: unknown,
  fieldPath: string
): ValidationResult<Record<string, ThemeTokenValue>> => {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `${fieldPath} must be a plain object.`,
    };
  }
  const result: Record<string, ThemeTokenValue> = Object.create(null) as Record<
    string,
    ThemeTokenValue
  >;
  const entries = Object.entries(raw);
  if (entries.length > 2048) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `${fieldPath} exceeds maximum token count of 2048.`,
    };
  }
  for (const [key, val] of entries) {
    if (FORBIDDEN_KEYS.has(key) || !TOKEN_KEY_PATTERN.test(key)) {
      return {
        ok: false,
        code: F07_ERROR_CODES.INVALID_PAYLOAD,
        status: 400,
        message: `Invalid token key "${key}" in ${fieldPath}.`,
      };
    }
    if (typeof val === "number") {
      if (!Number.isFinite(val)) {
        return {
          ok: false,
          code: F07_ERROR_CODES.INVALID_PAYLOAD,
          status: 400,
          message: `Token "${key}" in ${fieldPath} must be a finite number.`,
        };
      }
      result[key] = val;
      continue;
    }
    if (typeof val === "string") {
      if (val.length > 512 || UNSAFE_CSS_VALUE_PATTERN.test(val)) {
        return {
          ok: false,
          code: F07_ERROR_CODES.INVALID_PAYLOAD,
          status: 400,
          message: `Unsafe or oversized token value for "${key}" in ${fieldPath}.`,
        };
      }
      result[key] = val;
      continue;
    }
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `Token "${key}" in ${fieldPath} must be a string or finite number.`,
    };
  }
  return { ok: true, value: result };
};

export const validateBrandThemeLayer = (
  raw: unknown,
  index: number
): ValidationResult<BrandThemeLayer> => {
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}] must be an object.`,
    };
  }
  const brandId = raw.brandId;
  if (typeof brandId !== "string" || !BRAND_SLUG_PATTERN.test(brandId)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}].brandId must match ${BRAND_SLUG_PATTERN.source}.`,
    };
  }
  const parentBrandId = raw.parentBrandId;
  if (
    parentBrandId !== undefined &&
    (typeof parentBrandId !== "string" ||
      !BRAND_SLUG_PATTERN.test(parentBrandId))
  ) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}].parentBrandId must be a valid brand slug.`,
    };
  }
  const mode = raw.mode;
  if (typeof mode !== "string" || !VALID_THEME_MODES.has(mode)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}].mode must be one of light, dark, high-contrast, system.`,
    };
  }
  const layerOrder = raw.layerOrder;
  if (
    typeof layerOrder !== "number" ||
    !Number.isInteger(layerOrder) ||
    layerOrder < 0 ||
    layerOrder > 10_000
  ) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}].layerOrder must be an integer between 0 and 10000.`,
    };
  }
  const locale = raw.locale;
  if (
    locale !== undefined &&
    (typeof locale !== "string" || !LOCALE_PATTERN.test(locale))
  ) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `layers[${String(index)}].locale must be a valid BCP-47 locale tag.`,
    };
  }
  const tokensResult = validateTokenMap(
    raw.tokens,
    `layers[${String(index)}].tokens`
  );
  if (!tokensResult.ok) {
    return tokensResult;
  }

  return {
    ok: true,
    value: {
      brandId,
      parentBrandId,
      layerOrder,
      mode: mode as ThemeMode,
      locale,
      tokens: tokensResult.value,
    },
  };
};

export interface TriggerValidationOptions {
  readonly headerIdempotencyKey?: string;
  readonly headerTenantId?: string;
  readonly headerTraceId?: string;
  readonly headerCorrelationId?: string;
  readonly nowIso?: string;
}

export const validateThemeSwitchTrigger = (
  raw: unknown,
  options: TriggerValidationOptions = {}
): ValidationResult<ThemeSwitchTrigger> => {
  if (containsPrototypePollution(raw)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "Prototype pollution keys are forbidden in request payload.",
    };
  }
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "Request body must be a JSON object.",
    };
  }

  const tenantId =
    typeof raw.tenantId === "string" ? raw.tenantId : options.headerTenantId;
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "tenantId is required and must be a valid tenant identifier.",
    };
  }

  const idempotencyKey =
    options.headerIdempotencyKey ??
    (typeof raw.idempotencyKey === "string" ? raw.idempotencyKey : undefined);
  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length === 0 ||
    idempotencyKey.length > 128
  ) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message:
        "Idempotency-Key header or idempotencyKey field (1..128 chars) is required.",
    };
  }

  const brandId = raw.brandId;
  if (typeof brandId !== "string" || !BRAND_SLUG_PATTERN.test(brandId)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: `brandId must match ${BRAND_SLUG_PATTERN.source}.`,
    };
  }

  const mode = raw.mode;
  if (typeof mode !== "string" || !VALID_THEME_MODES.has(mode)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "mode must be one of light, dark, high-contrast, system.",
    };
  }

  const locale = typeof raw.locale === "string" ? raw.locale : "en-US";
  if (!LOCALE_PATTERN.test(locale)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "locale must be a valid BCP-47 locale tag.",
    };
  }

  const targetId =
    typeof raw.targetId === "string" ? raw.targetId : "primary-cdn";
  if (!TARGET_ID_PATTERN.test(targetId)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "targetId must be a valid downstream target identifier.",
    };
  }

  const rawLayers = raw.layers ?? [];
  if (!Array.isArray(rawLayers) || rawLayers.length > 128) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "layers must be an array with at most 128 entries.",
    };
  }

  const validatedLayers: BrandThemeLayer[] = [];
  for (let i = 0; i < rawLayers.length; i += 1) {
    const layerCheck = validateBrandThemeLayer(rawLayers[i], i);
    if (!layerCheck.ok) {
      return layerCheck;
    }
    validatedLayers.push(layerCheck.value);
  }

  const rawOverrides = raw.overrideTokens ?? {};
  const overridesCheck = validateTokenMap(rawOverrides, "overrideTokens");
  if (!overridesCheck.ok) {
    return overridesCheck;
  }

  const nowIso = options.nowIso ?? new Date().toISOString();
  const scheduledAt =
    typeof raw.scheduledAt === "string" && raw.scheduledAt.length > 0
      ? raw.scheduledAt
      : nowIso;
  if (Number.isNaN(Date.parse(scheduledAt))) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "scheduledAt must be a valid ISO-8601 timestamp.",
    };
  }

  const correlationId =
    options.headerCorrelationId ??
    (typeof raw.correlationId === "string" && raw.correlationId.length > 0
      ? raw.correlationId
      : `corr_${idempotencyKey}`);
  const traceId =
    options.headerTraceId ??
    (typeof raw.traceId === "string" && raw.traceId.length > 0
      ? raw.traceId
      : `trace_${idempotencyKey}`);

  const allowOfflineFallback =
    typeof raw.allowOfflineFallback === "boolean"
      ? raw.allowOfflineFallback
      : true;

  return {
    ok: true,
    value: {
      tenantId,
      idempotencyKey,
      brandId,
      mode: mode as ThemeMode,
      locale,
      targetId,
      layers: validatedLayers,
      overrideTokens: overridesCheck.value,
      correlationId,
      traceId,
      scheduledAt,
      allowOfflineFallback,
    },
  };
};

export const parseAndValidateTriggerJson = (
  rawJson: string,
  options: TriggerValidationOptions = {}
): ValidationResult<ThemeSwitchTrigger> => {
  const sizeCheck = validatePayloadSize(rawJson);
  if (!sizeCheck.ok) {
    return sizeCheck;
  }
  if (/"(?:__proto__|constructor|prototype)"\s*:/.test(rawJson)) {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "Prototype pollution keys are forbidden in JSON payload.",
    };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson) as unknown;
  } catch {
    return {
      ok: false,
      code: F07_ERROR_CODES.INVALID_PAYLOAD,
      status: 400,
      message: "Malformed JSON request payload.",
    };
  }
  return validateThemeSwitchTrigger(parsed, options);
};

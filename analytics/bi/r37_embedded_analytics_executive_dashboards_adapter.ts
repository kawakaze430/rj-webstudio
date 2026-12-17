import {
  createHash,
  generateKeyPairSync,
  randomUUID,
  sign as cryptoSign,
  verify as cryptoVerify,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const R37_CONTRACT_ID = "contracts.bi.embed.jwt.v1" as const;
export const R37_OWNER_ID = "OWN-15" as const;
export const R37_ENTITY_NAME = "rj_webstudio_report_schedules_f23" as const;
export const R37_EVENT_TYPE =
  "com.atelier.r05.r37_embedded_analytics_executive_dashboards.v1" as const;
export const R37_ROUTE_PATH =
  "/api/v2/rj_webstudio/r37-embedded-analytics-executive-dashboards" as const;
export const MAX_EMBED_JWT_TTL_SECONDS = 900 as const;
export const DEFAULT_EMBED_JWT_TTL_SECONDS = 300 as const;
export const MAX_WIDGET_IDS = 25 as const;

export type BiActorRole = "viewer" | "analyst" | "admin" | "owner";

export type BiFilterValue = string | number | boolean | readonly string[];
export type BiFilterMap = Readonly<Record<string, BiFilterValue>>;

export type RlsPredicate = {
  readonly tenantId: string;
  readonly expression: string;
  readonly filters: BiFilterMap;
};

export type EmbedJwtHeader = {
  readonly alg: "RS256";
  readonly typ: "JWT";
  readonly kid: string;
};

export type EmbedJwtClaims = {
  readonly sub: string;
  readonly tenantId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly rlsFilter: RlsPredicate;
  readonly contract: typeof R37_CONTRACT_ID;
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
};

export type MintEmbedJwtRequest = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly ttlSeconds?: number;
  readonly filters?: BiFilterMap;
  readonly idempotencyKey: string;
};

export type MintEmbedJwtResult = {
  readonly token: string;
  readonly claims: EmbedJwtClaims;
  readonly keyId: string;
  readonly expiresAt: string;
};

export type VerifyEmbedJwtOptions = {
  readonly publicKeyPem?: string;
  readonly nowMs?: number;
  readonly expectedTenantId?: string;
  readonly expectedDashboardId?: string;
};

export type VerifyEmbedJwtResult =
  | {
      readonly valid: true;
      readonly header: EmbedJwtHeader;
      readonly claims: EmbedJwtClaims;
    }
  | {
      readonly valid: false;
      readonly errorCode:
        | "MALFORMED_TOKEN"
        | "UNSUPPORTED_ALG"
        | "INVALID_SIGNATURE"
        | "TOKEN_EXPIRED"
        | "TTL_POLICY_VIOLATION"
        | "TENANT_ACCESS_DENIED"
        | "RLS_VIOLATION"
        | "DASHBOARD_MISMATCH";
      readonly message: string;
    };

export type ExecutiveWidgetMetric = {
  readonly widgetId: string;
  readonly title: string;
  readonly value: number;
  readonly unit: string;
  readonly deltaPercent: number;
  readonly rlsApplied: true;
  readonly filterCount: number;
};

export type DashboardRenderSnapshot = {
  readonly tenantId: string;
  readonly dashboardId: string;
  readonly widgets: readonly ExecutiveWidgetMetric[];
  readonly rlsFilter: RlsPredicate;
  readonly generatedAt: string;
  readonly renderLatencyMs: number;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly snapshotAgeMs: number;
};

export type ReportScheduleRecord = {
  readonly id: string;
  readonly entity: typeof R37_ENTITY_NAME;
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly cronExpression: string;
  readonly filters: BiFilterMap;
  readonly enabled: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
};

export type CreateReportScheduleInput = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly cronExpression: string;
  readonly filters?: BiFilterMap;
  readonly enabled?: boolean;
  readonly idempotencyKey: string;
};

export type UpdateReportScheduleInput = {
  readonly scheduleId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId?: string;
  readonly widgetIds?: readonly string[];
  readonly cronExpression?: string;
  readonly filters?: BiFilterMap;
  readonly enabled?: boolean;
  readonly idempotencyKey: string;
};

export type CloudEventEnvelope<TData = Record<string, unknown>> = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof R37_ROUTE_PATH;
  readonly type: typeof R37_EVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly tenantid: string;
  readonly data: TData;
};

export type AuthContext = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly role: BiActorRole;
};

export type BiUpstreamEngine = {
  readonly fetchWidgets: (input: {
    readonly tenantId: string;
    readonly dashboardId: string;
    readonly widgetIds: readonly string[];
    readonly filters: BiFilterMap;
    readonly rlsFilter: RlsPredicate;
  }) => readonly ExecutiveWidgetMetric[];
};

export type RsaKeyPairMaterial = {
  readonly keyId: string;
  readonly publicKeyPem: string;
  readonly privateKeyPem: string;
};

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: string; readonly message: string };

export type AdapterErrorCode =
  | "SCHEMA_VALIDATION_ERROR"
  | "TTL_EXCEEDS_MAX"
  | "UNAUTHENTICATED"
  | "TENANT_ACCESS_DENIED"
  | "NOT_FOUND"
  | "IDEMPOTENCY_CONFLICT"
  | "METHOD_NOT_ALLOWED";

export type AdapterResult<T> =
  | {
      readonly ok: true;
      readonly status: number;
      readonly data: T;
      readonly idempotentReplay?: boolean;
      readonly degraded?: boolean;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: AdapterErrorCode;
      readonly message: string;
    };

export type Own15ValidatedPayload = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly dashboardId: string;
  readonly widgetIds: readonly string[];
  readonly ttlSeconds: number;
  readonly cronExpression?: string;
  readonly filters: BiFilterMap;
  readonly idempotencyKey: string;
};

const FORBIDDEN_FILTER_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

const SAFE_IDENTIFIER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

const VALID_ROLES = new Set<string>(["viewer", "analyst", "admin", "owner"]);

const WRITE_ROLES = new Set<string>(["analyst", "admin", "owner"]);

const CRON_FIELD_PATTERNS: readonly RegExp[] = [
  /^(\*|([0-5]?\d)(-[0-5]?\d)?(\/\d+)?)(,(\*|([0-5]?\d)(-[0-5]?\d)?(\/\d+)?))*$/,
  /^(\*|([01]?\d|2[0-3])(-([01]?\d|2[0-3]))?(\/\d+)?)(,(\*|([01]?\d|2[0-3])(-([01]?\d|2[0-3]))?(\/\d+)?))*$/,
  /^(\*|([1-9]|[12]\d|3[01])(-([1-9]|[12]\d|3[01]))?(\/\d+)?)(,(\*|([1-9]|[12]\d|3[01])(-([1-9]|[12]\d|3[01]))?(\/\d+)?))*$/,
  /^(\*|([1-9]|1[0-2])(-([1-9]|1[0-2]))?(\/\d+)?)(,(\*|([1-9]|1[0-2])(-([1-9]|1[0-2]))?(\/\d+)?))*$/,
  /^(\*|[0-7](-[0-7])?(\/\d+)?)(,(\*|[0-7](-[0-7])?(\/\d+)?))*$/,
];

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isSafeIdentifier = (value: unknown): value is string => {
  return typeof value === "string" && SAFE_IDENTIFIER_PATTERN.test(value);
};

export const isValidCronExpression = (
  expression: unknown
): expression is string => {
  if (typeof expression !== "string") {
    return false;
  }
  const trimmed = expression.trim();
  const parts = trimmed.split(/\s+/);
  if (parts.length !== 5) {
    return false;
  }
  for (let i = 0; i < 5; i += 1) {
    const part = parts[i];
    const pattern = CRON_FIELD_PATTERNS[i];
    if (part === undefined || pattern === undefined || !pattern.test(part)) {
      return false;
    }
  }
  return true;
};

export const validateBiFilters = (
  rawFilters: unknown
): ValidationResult<BiFilterMap> => {
  if (rawFilters === undefined) {
    return { ok: true, value: {} };
  }
  if (!isPlainRecord(rawFilters)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "filters must be a plain object",
    };
  }
  const sanitized: Record<string, BiFilterValue> = {};
  for (const [key, val] of Object.entries(rawFilters)) {
    if (FORBIDDEN_FILTER_KEYS.has(key) || !SAFE_IDENTIFIER_PATTERN.test(key)) {
      return {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: `Invalid filter key: ${key}`,
      };
    }
    if (
      typeof val === "string" ||
      (typeof val === "number" && Number.isFinite(val)) ||
      typeof val === "boolean"
    ) {
      sanitized[key] = val;
      continue;
    }
    if (
      Array.isArray(val) &&
      val.every(
        (item): item is string => typeof item === "string" && item.length > 0
      )
    ) {
      sanitized[key] = [...val];
      continue;
    }
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: `Unsupported filter value for key: ${key}`,
    };
  }
  return { ok: true, value: sanitized };
};

export const validateOwn15Payload = (
  input: unknown,
  options?: { readonly requireCron?: boolean }
): ValidationResult<Own15ValidatedPayload> => {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message:
        "Payload must be a JSON object conforming to contracts.bi.embed.jwt.v1",
    };
  }

  if (!isSafeIdentifier(input.tenantId)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "tenantId is required and must be a valid identifier",
    };
  }

  if (!isSafeIdentifier(input.actorId)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "actorId is required and must be a valid identifier",
    };
  }

  if (!isSafeIdentifier(input.dashboardId)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "dashboardId is required and must be a valid identifier",
    };
  }

  if (!Array.isArray(input.widgetIds) || input.widgetIds.length === 0) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "widgetIds must be a non-empty array of widget identifiers",
    };
  }

  if (input.widgetIds.length > MAX_WIDGET_IDS) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: `widgetIds cannot exceed ${String(MAX_WIDGET_IDS)} entries`,
    };
  }

  const seenWidgets = new Set<string>();
  const validatedWidgetIds: string[] = [];
  for (const item of input.widgetIds) {
    if (!isSafeIdentifier(item)) {
      return {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Every widgetId must be a valid non-empty identifier",
      };
    }
    if (seenWidgets.has(item)) {
      return {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: `Duplicate widgetId detected: ${item}`,
      };
    }
    seenWidgets.add(item);
    validatedWidgetIds.push(item);
  }

  let ttlSeconds: number = DEFAULT_EMBED_JWT_TTL_SECONDS;
  if (input.ttlSeconds !== undefined) {
    if (
      typeof input.ttlSeconds !== "number" ||
      !Number.isInteger(input.ttlSeconds) ||
      input.ttlSeconds <= 0
    ) {
      return {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "ttlSeconds must be a positive integer",
      };
    }
    if (input.ttlSeconds > MAX_EMBED_JWT_TTL_SECONDS) {
      return {
        ok: false,
        code: "TTL_EXCEEDS_MAX",
        message: `ttlSeconds must be <= ${String(MAX_EMBED_JWT_TTL_SECONDS)}`,
      };
    }
    ttlSeconds = input.ttlSeconds;
  }

  const requireCron = options?.requireCron === true;
  let cronExpression: string | undefined;
  if (requireCron || input.cronExpression !== undefined) {
    if (!isValidCronExpression(input.cronExpression)) {
      return {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "cronExpression must be a valid 5-field cron expression",
      };
    }
    cronExpression = input.cronExpression.trim();
  }

  const filterValidation = validateBiFilters(input.filters);
  if (!filterValidation.ok) {
    return filterValidation;
  }

  if (
    typeof input.idempotencyKey !== "string" ||
    input.idempotencyKey.trim().length < 4 ||
    input.idempotencyKey.trim().length > 128
  ) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "idempotencyKey is required and must be 4-128 characters",
    };
  }

  return {
    ok: true,
    value: {
      tenantId: input.tenantId,
      actorId: input.actorId,
      dashboardId: input.dashboardId,
      widgetIds: validatedWidgetIds,
      ttlSeconds,
      ...(cronExpression !== undefined ? { cronExpression } : {}),
      filters: filterValidation.value,
      idempotencyKey: input.idempotencyKey.trim(),
    },
  };
};

export const buildRlsPredicate = (
  tenantId: string,
  filters: BiFilterMap
): RlsPredicate => {
  const clauses: string[] = [`tenant_id = '${tenantId}'`];
  const sortedKeys = Object.keys(filters).sort();
  for (const key of sortedKeys) {
    const val = filters[key];
    if (val === undefined) {
      continue;
    }
    if (Array.isArray(val)) {
      const escaped = val
        .map((item) => `'${item.replaceAll("'", "''")}'`)
        .join(", ");
      clauses.push(`${key} IN (${escaped})`);
    } else if (typeof val === "string") {
      clauses.push(`${key} = '${val.replaceAll("'", "''")}'`);
    } else {
      clauses.push(`${key} = ${String(val)}`);
    }
  }
  return {
    tenantId,
    expression: clauses.join(" AND "),
    filters,
  };
};

export const generateR37RsaKeyPair = (keyId?: string): RsaKeyPairMaterial => {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return {
    keyId: keyId ?? `r37-rs256-${randomUUID().slice(0, 8)}`,
    publicKeyPem: publicKey,
    privateKeyPem: privateKey,
  };
};

let defaultKeyPairCache: RsaKeyPairMaterial | null = null;

export const getDefaultRsaKeyPair = (): RsaKeyPairMaterial => {
  if (defaultKeyPairCache === null) {
    defaultKeyPairCache = generateR37RsaKeyPair("r37-rs256-default");
  }
  return defaultKeyPairCache;
};

const toBase64Url = (input: string | Buffer): string => {
  const buf = typeof input === "string" ? Buffer.from(input, "utf8") : input;
  return buf.toString("base64url");
};

const fromBase64Url = (input: string): string => {
  return Buffer.from(input, "base64url").toString("utf8");
};

export const mintEmbedJwt = (
  request: MintEmbedJwtRequest,
  options?: {
    readonly keyPair?: RsaKeyPairMaterial;
    readonly nowMs?: number;
  }
): MintEmbedJwtResult => {
  const validation = validateOwn15Payload(request);
  if (!validation.ok) {
    throw new Error(`${validation.code}: ${validation.message}`);
  }
  const validated = validation.value;
  const keyPair = options?.keyPair ?? getDefaultRsaKeyPair();
  const nowMs = options?.nowMs ?? Date.now();
  const iat = Math.floor(nowMs / 1000);
  const exp = iat + validated.ttlSeconds;
  const rlsFilter = buildRlsPredicate(validated.tenantId, validated.filters);

  const header: EmbedJwtHeader = {
    alg: "RS256",
    typ: "JWT",
    kid: keyPair.keyId,
  };

  const claims: EmbedJwtClaims = {
    sub: validated.actorId,
    tenantId: validated.tenantId,
    dashboardId: validated.dashboardId,
    widgetIds: validated.widgetIds,
    rlsFilter,
    contract: R37_CONTRACT_ID,
    iat,
    exp,
    jti: randomUUID(),
  };

  const encodedHeader = toBase64Url(JSON.stringify(header));
  const encodedPayload = toBase64Url(JSON.stringify(claims));
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signatureBuffer = cryptoSign(
    "RSA-SHA256",
    Buffer.from(signingInput, "utf8"),
    keyPair.privateKeyPem
  );
  const encodedSignature = toBase64Url(signatureBuffer);

  return {
    token: `${signingInput}.${encodedSignature}`,
    claims,
    keyId: keyPair.keyId,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
};

export const verifyEmbedJwt = (
  token: string,
  options?: VerifyEmbedJwtOptions
): VerifyEmbedJwtResult => {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return {
      valid: false,
      errorCode: "MALFORMED_TOKEN",
      message: "JWT must contain 3 dot-separated segments",
    };
  }
  const [encodedHeader, encodedPayload, encodedSignature] = parts;
  if (
    encodedHeader === undefined ||
    encodedPayload === undefined ||
    encodedSignature === undefined ||
    encodedHeader.length === 0 ||
    encodedPayload.length === 0 ||
    encodedSignature.length === 0
  ) {
    return {
      valid: false,
      errorCode: "MALFORMED_TOKEN",
      message: "JWT segments must be non-empty",
    };
  }

  let parsedHeader: unknown;
  let parsedPayload: unknown;
  try {
    parsedHeader = JSON.parse(fromBase64Url(encodedHeader));
    parsedPayload = JSON.parse(fromBase64Url(encodedPayload));
  } catch {
    return {
      valid: false,
      errorCode: "MALFORMED_TOKEN",
      message: "Unable to decode JWT header or payload",
    };
  }

  if (
    !isPlainRecord(parsedHeader) ||
    parsedHeader.alg !== "RS256" ||
    parsedHeader.typ !== "JWT" ||
    typeof parsedHeader.kid !== "string"
  ) {
    return {
      valid: false,
      errorCode: "UNSUPPORTED_ALG",
      message: "Only RS256 JWT tokens are accepted",
    };
  }

  const publicKeyPem =
    options?.publicKeyPem ?? getDefaultRsaKeyPair().publicKeyPem;
  const signingInput = `${encodedHeader}.${encodedPayload}`;
  const signatureBuffer = Buffer.from(encodedSignature, "base64url");
  const isSignatureValid = cryptoVerify(
    "RSA-SHA256",
    Buffer.from(signingInput, "utf8"),
    publicKeyPem,
    signatureBuffer
  );

  if (!isSignatureValid) {
    return {
      valid: false,
      errorCode: "INVALID_SIGNATURE",
      message: "RS256 signature verification failed",
    };
  }

  if (
    !isPlainRecord(parsedPayload) ||
    typeof parsedPayload.sub !== "string" ||
    typeof parsedPayload.tenantId !== "string" ||
    typeof parsedPayload.dashboardId !== "string" ||
    !Array.isArray(parsedPayload.widgetIds) ||
    typeof parsedPayload.iat !== "number" ||
    typeof parsedPayload.exp !== "number" ||
    typeof parsedPayload.jti !== "string" ||
    parsedPayload.contract !== R37_CONTRACT_ID ||
    !isPlainRecord(parsedPayload.rlsFilter) ||
    typeof parsedPayload.rlsFilter.tenantId !== "string" ||
    typeof parsedPayload.rlsFilter.expression !== "string"
  ) {
    return {
      valid: false,
      errorCode: "MALFORMED_TOKEN",
      message: "JWT payload does not match contracts.bi.embed.jwt.v1 claims",
    };
  }

  const lifetimeSeconds = parsedPayload.exp - parsedPayload.iat;
  if (lifetimeSeconds <= 0 || lifetimeSeconds > MAX_EMBED_JWT_TTL_SECONDS) {
    return {
      valid: false,
      errorCode: "TTL_POLICY_VIOLATION",
      message: `JWT lifetime must be between 1 and ${String(MAX_EMBED_JWT_TTL_SECONDS)} seconds`,
    };
  }

  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  if (nowSeconds >= parsedPayload.exp) {
    return {
      valid: false,
      errorCode: "TOKEN_EXPIRED",
      message: "Embed JWT has expired",
    };
  }

  if (
    parsedPayload.rlsFilter.tenantId !== parsedPayload.tenantId ||
    !parsedPayload.rlsFilter.expression.includes(
      `tenant_id = '${parsedPayload.tenantId}'`
    )
  ) {
    return {
      valid: false,
      errorCode: "RLS_VIOLATION",
      message: "JWT rlsFilter does not match tenantId",
    };
  }

  if (
    options?.expectedTenantId !== undefined &&
    parsedPayload.tenantId !== options.expectedTenantId
  ) {
    return {
      valid: false,
      errorCode: "TENANT_ACCESS_DENIED",
      message: "Embed JWT tenantId does not match requested tenant",
    };
  }

  if (
    options?.expectedDashboardId !== undefined &&
    parsedPayload.dashboardId !== options.expectedDashboardId
  ) {
    return {
      valid: false,
      errorCode: "DASHBOARD_MISMATCH",
      message: "Embed JWT dashboardId does not match requested dashboard",
    };
  }

  const header: EmbedJwtHeader = {
    alg: "RS256",
    typ: "JWT",
    kid: parsedHeader.kid,
  };

  const claims: EmbedJwtClaims = {
    sub: parsedPayload.sub,
    tenantId: parsedPayload.tenantId,
    dashboardId: parsedPayload.dashboardId,
    widgetIds: parsedPayload.widgetIds.map((id) => String(id)),
    rlsFilter: {
      tenantId: parsedPayload.rlsFilter.tenantId,
      expression: parsedPayload.rlsFilter.expression,
      filters: isPlainRecord(parsedPayload.rlsFilter.filters)
        ? (parsedPayload.rlsFilter.filters as BiFilterMap)
        : {},
    },
    contract: R37_CONTRACT_ID,
    iat: parsedPayload.iat,
    exp: parsedPayload.exp,
    jti: parsedPayload.jti,
  };

  return {
    valid: true,
    header,
    claims,
  };
};

const WIDGET_CATALOG: Readonly<
  Record<
    string,
    { readonly title: string; readonly unit: string; readonly base: number }
  >
> = {
  revenue_mrr: {
    title: "Monthly Recurring Revenue",
    unit: "USD",
    base: 148500,
  },
  active_workspaces: { title: "Active Workspaces", unit: "count", base: 1240 },
  conversion_rate: { title: "Trial-to-Paid Conversion", unit: "%", base: 18.4 },
  churn_rate: { title: "Net Logo Churn", unit: "%", base: 2.1 },
  avg_session_duration: {
    title: "Avg Session Duration",
    unit: "sec",
    base: 412,
  },
};

const computeDeterministicWidgetMetric = (
  tenantId: string,
  dashboardId: string,
  widgetId: string,
  filters: BiFilterMap
): ExecutiveWidgetMetric => {
  const catalogEntry = WIDGET_CATALOG[widgetId] ?? {
    title: `KPI: ${widgetId}`,
    unit: "count",
    base: 100,
  };
  const digest = createHash("sha256")
    .update(`${tenantId}:${dashboardId}:${widgetId}:${JSON.stringify(filters)}`)
    .digest();
  const byteA = digest[0] ?? 0;
  const byteB = digest[1] ?? 0;
  const varianceFactor = 0.85 + (byteA / 255) * 0.3;
  const value = Math.round(catalogEntry.base * varianceFactor * 100) / 100;
  const deltaPercent = Math.round(((byteB / 255) * 24 - 8) * 10) / 10;

  return {
    widgetId,
    title: catalogEntry.title,
    value,
    unit: catalogEntry.unit,
    deltaPercent,
    rlsApplied: true,
    filterCount: Object.keys(filters).length,
  };
};

export const createDefaultBiUpstreamEngine = (): BiUpstreamEngine => {
  return {
    fetchWidgets: ({ tenantId, dashboardId, widgetIds, filters }) => {
      return widgetIds.map((widgetId) =>
        computeDeterministicWidgetMetric(
          tenantId,
          dashboardId,
          widgetId,
          filters
        )
      );
    },
  };
};

type IdempotencyEntry = {
  readonly fingerprint: string;
  readonly status: number;
  readonly data: unknown;
};

type CachedSnapshotEntry = {
  readonly snapshot: DashboardRenderSnapshot;
  readonly cachedAtMs: number;
};

const canonicalFingerprint = (payload: unknown): string => {
  const serialize = (val: unknown): string => {
    if (Array.isArray(val)) {
      return `[${val.map((item) => serialize(item)).join(",")}]`;
    }
    if (isPlainRecord(val)) {
      const keys = Object.keys(val).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${serialize(val[k])}`).join(",")}}`;
    }
    return JSON.stringify(val);
  };
  return createHash("sha256").update(serialize(payload)).digest("hex");
};

export type R37AdapterOptions = {
  readonly keyPair?: RsaKeyPairMaterial;
  readonly biEngine?: BiUpstreamEngine;
  readonly onEvent?: (event: CloudEventEnvelope) => void;
};

export class R37EmbeddedAnalyticsAdapter {
  private readonly keyPair: RsaKeyPairMaterial;
  private biEngine: BiUpstreamEngine;
  private readonly onEvent?: (event: CloudEventEnvelope) => void;
  private readonly schedules = new Map<string, ReportScheduleRecord>();
  private readonly idempotencyStore = new Map<string, IdempotencyEntry>();
  private readonly snapshotCache = new Map<string, CachedSnapshotEntry>();
  private readonly emittedEvents: CloudEventEnvelope[] = [];

  constructor(options?: R37AdapterOptions) {
    this.keyPair = options?.keyPair ?? getDefaultRsaKeyPair();
    this.biEngine = options?.biEngine ?? createDefaultBiUpstreamEngine();
    this.onEvent = options?.onEvent;
  }

  public readonly getPublicKeyPem = (): string => {
    return this.keyPair.publicKeyPem;
  };

  public readonly setBiEngine = (engine: BiUpstreamEngine): void => {
    this.biEngine = engine;
  };

  public readonly getEmittedEvents = (): readonly CloudEventEnvelope[] => {
    return [...this.emittedEvents];
  };

  public readonly clearEmittedEvents = (): void => {
    this.emittedEvents.length = 0;
  };

  private readonly emitEvent = (
    tenantId: string,
    subject: string,
    data: Record<string, unknown>
  ): CloudEventEnvelope => {
    const envelope: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      source: R37_ROUTE_PATH,
      type: R37_EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject,
      tenantid: tenantId,
      data: {
        contract: R37_CONTRACT_ID,
        owner: R37_OWNER_ID,
        entity: R37_ENTITY_NAME,
        ...data,
      },
    };
    this.emittedEvents.push(envelope);
    if (this.onEvent !== undefined) {
      this.onEvent(envelope);
    }
    return envelope;
  };

  private readonly enforceTenantRebac = (
    auth: AuthContext,
    targetTenantId: string,
    requireWrite: boolean
  ): AdapterResult<never> | null => {
    if (!VALID_ROLES.has(auth.role)) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: "Actor role is not authorized for BI analytics access",
      };
    }
    if (auth.tenantId !== targetTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Cross-tenant access denied for tenant ${targetTenantId}`,
      };
    }
    if (requireWrite && !WRITE_ROLES.has(auth.role)) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Role ${auth.role} lacks write permissions for BI report schedules`,
      };
    }
    return null;
  };

  private readonly checkIdempotency = <T>(
    tenantId: string,
    operation: string,
    idempotencyKey: string,
    fingerprintPayload: unknown
  ):
    | {
        readonly hit: false;
        readonly storeKey: string;
        readonly fingerprint: string;
      }
    | { readonly hit: true; readonly result: AdapterResult<T> } => {
    const storeKey = `${tenantId}:${operation}:${idempotencyKey}`;
    const fingerprint = canonicalFingerprint(fingerprintPayload);
    const existing = this.idempotencyStore.get(storeKey);
    if (existing === undefined) {
      return { hit: false, storeKey, fingerprint };
    }
    if (existing.fingerprint !== fingerprint) {
      return {
        hit: true,
        result: {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key '${idempotencyKey}' was already used with a different payload`,
        },
      };
    }
    return {
      hit: true,
      result: {
        ok: true,
        status: existing.status,
        data: existing.data as T,
        idempotentReplay: true,
      },
    };
  };

  public readonly renderExecutiveDashboardWidgets = (
    auth: AuthContext,
    input: {
      readonly tenantId: string;
      readonly dashboardId: string;
      readonly widgetIds: readonly string[];
      readonly filters?: BiFilterMap;
    }
  ): AdapterResult<DashboardRenderSnapshot> => {
    const startMs = performance.now();
    const rebacFailure = this.enforceTenantRebac(auth, input.tenantId, false);
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    const validation = validateOwn15Payload({
      tenantId: input.tenantId,
      actorId: auth.actorId,
      dashboardId: input.dashboardId,
      widgetIds: input.widgetIds,
      filters: input.filters ?? {},
      idempotencyKey: "render-read-only",
    });

    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code:
          validation.code === "TTL_EXCEEDS_MAX"
            ? "TTL_EXCEEDS_MAX"
            : "SCHEMA_VALIDATION_ERROR",
        message: validation.message,
      };
    }

    const rlsFilter = buildRlsPredicate(
      validation.value.tenantId,
      validation.value.filters
    );
    const cacheKey = `${validation.value.tenantId}:${validation.value.dashboardId}`;

    try {
      const widgets = this.biEngine.fetchWidgets({
        tenantId: validation.value.tenantId,
        dashboardId: validation.value.dashboardId,
        widgetIds: validation.value.widgetIds,
        filters: validation.value.filters,
        rlsFilter,
      });
      const renderLatencyMs =
        Math.round((performance.now() - startMs) * 100) / 100;
      const nowMs = Date.now();
      const snapshot: DashboardRenderSnapshot = {
        tenantId: validation.value.tenantId,
        dashboardId: validation.value.dashboardId,
        widgets,
        rlsFilter,
        generatedAt: new Date(nowMs).toISOString(),
        renderLatencyMs,
        degraded: false,
        fallbackReason: null,
        snapshotAgeMs: 0,
      };
      this.snapshotCache.set(cacheKey, { snapshot, cachedAtMs: nowMs });
      this.emitEvent(
        validation.value.tenantId,
        `dashboard/${validation.value.dashboardId}/rendered`,
        {
          action: "dashboard.rendered",
          dashboardId: validation.value.dashboardId,
          widgetCount: widgets.length,
          degraded: false,
          renderLatencyMs,
        }
      );
      return { ok: true, status: 200, data: snapshot, degraded: false };
    } catch (error) {
      const fallbackReason =
        error instanceof Error && error.message.length > 0
          ? error.message
          : "Upstream R37 BI engine unavailable";
      const cached = this.snapshotCache.get(cacheKey);
      const nowMs = Date.now();
      const renderLatencyMs =
        Math.round((performance.now() - startMs) * 100) / 100;

      const degradedWidgets =
        cached !== undefined
          ? cached.snapshot.widgets
          : validation.value.widgetIds.map((widgetId) =>
              computeDeterministicWidgetMetric(
                validation.value.tenantId,
                validation.value.dashboardId,
                widgetId,
                validation.value.filters
              )
            );

      const degradedSnapshot: DashboardRenderSnapshot = {
        tenantId: validation.value.tenantId,
        dashboardId: validation.value.dashboardId,
        widgets: degradedWidgets,
        rlsFilter,
        generatedAt:
          cached !== undefined
            ? cached.snapshot.generatedAt
            : new Date(nowMs).toISOString(),
        renderLatencyMs,
        degraded: true,
        fallbackReason,
        snapshotAgeMs:
          cached !== undefined ? Math.max(0, nowMs - cached.cachedAtMs) : 0,
      };

      this.emitEvent(
        validation.value.tenantId,
        `dashboard/${validation.value.dashboardId}/degraded`,
        {
          action: "dashboard.degraded_fallback",
          dashboardId: validation.value.dashboardId,
          widgetCount: degradedWidgets.length,
          degraded: true,
          fallbackReason,
          snapshotAgeMs: degradedSnapshot.snapshotAgeMs,
        }
      );

      return { ok: true, status: 200, data: degradedSnapshot, degraded: true };
    }
  };

  public readonly mintEmbedSession = (
    auth: AuthContext,
    rawInput: unknown,
    options?: { readonly nowMs?: number }
  ): AdapterResult<{
    readonly embedJwt: MintEmbedJwtResult;
    readonly dashboard: DashboardRenderSnapshot;
  }> => {
    const validation = validateOwn15Payload(rawInput);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code:
          validation.code === "TTL_EXCEEDS_MAX"
            ? "TTL_EXCEEDS_MAX"
            : "SCHEMA_VALIDATION_ERROR",
        message: validation.message,
      };
    }

    const payload = validation.value;
    const rebacFailure = this.enforceTenantRebac(auth, payload.tenantId, false);
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    const idemCheck = this.checkIdempotency<{
      readonly embedJwt: MintEmbedJwtResult;
      readonly dashboard: DashboardRenderSnapshot;
    }>(payload.tenantId, "mint_embed_jwt", payload.idempotencyKey, {
      actorId: payload.actorId,
      dashboardId: payload.dashboardId,
      widgetIds: payload.widgetIds,
      ttlSeconds: payload.ttlSeconds,
      filters: payload.filters,
    });

    if (idemCheck.hit) {
      return idemCheck.result;
    }

    const embedJwt = mintEmbedJwt(
      {
        tenantId: payload.tenantId,
        actorId: payload.actorId,
        dashboardId: payload.dashboardId,
        widgetIds: payload.widgetIds,
        ttlSeconds: payload.ttlSeconds,
        filters: payload.filters,
        idempotencyKey: payload.idempotencyKey,
      },
      { keyPair: this.keyPair, nowMs: options?.nowMs }
    );

    const dashboardResult = this.renderExecutiveDashboardWidgets(auth, {
      tenantId: payload.tenantId,
      dashboardId: payload.dashboardId,
      widgetIds: payload.widgetIds,
      filters: payload.filters,
    });

    if (!dashboardResult.ok) {
      return dashboardResult;
    }

    const responseData = {
      embedJwt,
      dashboard: dashboardResult.data,
    };

    this.idempotencyStore.set(idemCheck.storeKey, {
      fingerprint: idemCheck.fingerprint,
      status: 201,
      data: responseData,
    });

    this.emitEvent(payload.tenantId, `embed-jwt/${embedJwt.claims.jti}`, {
      action: "embed_jwt.minted",
      actorId: payload.actorId,
      dashboardId: payload.dashboardId,
      jti: embedJwt.claims.jti,
      ttlSeconds: payload.ttlSeconds,
      degraded: dashboardResult.data.degraded,
    });

    return {
      ok: true,
      status: 201,
      data: responseData,
      degraded: dashboardResult.data.degraded,
    };
  };

  public readonly createReportSchedule = (
    auth: AuthContext,
    rawInput: unknown
  ): AdapterResult<ReportScheduleRecord> => {
    const validation = validateOwn15Payload(rawInput, { requireCron: true });
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code:
          validation.code === "TTL_EXCEEDS_MAX"
            ? "TTL_EXCEEDS_MAX"
            : "SCHEMA_VALIDATION_ERROR",
        message: validation.message,
      };
    }

    const payload = validation.value;
    const rebacFailure = this.enforceTenantRebac(auth, payload.tenantId, true);
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    const enabled =
      isPlainRecord(rawInput) && typeof rawInput.enabled === "boolean"
        ? rawInput.enabled
        : true;

    const idemCheck = this.checkIdempotency<ReportScheduleRecord>(
      payload.tenantId,
      "create_schedule",
      payload.idempotencyKey,
      {
        actorId: payload.actorId,
        dashboardId: payload.dashboardId,
        widgetIds: payload.widgetIds,
        cronExpression: payload.cronExpression,
        filters: payload.filters,
        enabled,
      }
    );

    if (idemCheck.hit) {
      return idemCheck.result;
    }

    const nowIso = new Date().toISOString();
    const record: ReportScheduleRecord = {
      id: `sched_${randomUUID().slice(0, 12)}`,
      entity: R37_ENTITY_NAME,
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      dashboardId: payload.dashboardId,
      widgetIds: payload.widgetIds,
      cronExpression: payload.cronExpression ?? "0 8 * * 1",
      filters: payload.filters,
      enabled,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    this.schedules.set(record.id, record);
    this.idempotencyStore.set(idemCheck.storeKey, {
      fingerprint: idemCheck.fingerprint,
      status: 201,
      data: record,
    });

    this.emitEvent(record.tenantId, `schedule/${record.id}`, {
      action: "report_schedule.created",
      scheduleId: record.id,
      dashboardId: record.dashboardId,
      cronExpression: record.cronExpression,
    });

    return { ok: true, status: 201, data: record };
  };

  public readonly listReportSchedules = (
    auth: AuthContext,
    tenantId: string
  ): AdapterResult<readonly ReportScheduleRecord[]> => {
    const rebacFailure = this.enforceTenantRebac(auth, tenantId, false);
    if (rebacFailure !== null) {
      return rebacFailure;
    }
    const records: ReportScheduleRecord[] = [];
    for (const schedule of this.schedules.values()) {
      if (schedule.tenantId === tenantId) {
        records.push(schedule);
      }
    }
    return { ok: true, status: 200, data: records };
  };

  public readonly getReportSchedule = (
    auth: AuthContext,
    scheduleId: string
  ): AdapterResult<ReportScheduleRecord> => {
    const existing = this.schedules.get(scheduleId);
    if (existing === undefined) {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: `Report schedule ${scheduleId} not found`,
      };
    }
    const rebacFailure = this.enforceTenantRebac(
      auth,
      existing.tenantId,
      false
    );
    if (rebacFailure !== null) {
      return rebacFailure;
    }
    return { ok: true, status: 200, data: existing };
  };

  public readonly updateReportSchedule = (
    auth: AuthContext,
    rawInput: unknown
  ): AdapterResult<ReportScheduleRecord> => {
    if (!isPlainRecord(rawInput) || !isSafeIdentifier(rawInput.scheduleId)) {
      return {
        ok: false,
        status: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "scheduleId is required for report schedule updates",
      };
    }

    const existing = this.schedules.get(rawInput.scheduleId);
    if (existing === undefined) {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: `Report schedule ${rawInput.scheduleId} not found`,
      };
    }

    const rebacFailure = this.enforceTenantRebac(auth, existing.tenantId, true);
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    const merged = {
      tenantId: existing.tenantId,
      actorId:
        typeof rawInput.actorId === "string" ? rawInput.actorId : auth.actorId,
      dashboardId:
        rawInput.dashboardId !== undefined
          ? rawInput.dashboardId
          : existing.dashboardId,
      widgetIds:
        rawInput.widgetIds !== undefined
          ? rawInput.widgetIds
          : existing.widgetIds,
      cronExpression:
        rawInput.cronExpression !== undefined
          ? rawInput.cronExpression
          : existing.cronExpression,
      filters:
        rawInput.filters !== undefined ? rawInput.filters : existing.filters,
      idempotencyKey: rawInput.idempotencyKey,
    };

    const validation = validateOwn15Payload(merged, { requireCron: true });
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code:
          validation.code === "TTL_EXCEEDS_MAX"
            ? "TTL_EXCEEDS_MAX"
            : "SCHEMA_VALIDATION_ERROR",
        message: validation.message,
      };
    }

    const enabled =
      typeof rawInput.enabled === "boolean"
        ? rawInput.enabled
        : existing.enabled;

    const idemCheck = this.checkIdempotency<ReportScheduleRecord>(
      existing.tenantId,
      `update_schedule:${existing.id}`,
      validation.value.idempotencyKey,
      {
        dashboardId: validation.value.dashboardId,
        widgetIds: validation.value.widgetIds,
        cronExpression: validation.value.cronExpression,
        filters: validation.value.filters,
        enabled,
      }
    );

    if (idemCheck.hit) {
      return idemCheck.result;
    }

    const updated: ReportScheduleRecord = {
      ...existing,
      actorId: validation.value.actorId,
      dashboardId: validation.value.dashboardId,
      widgetIds: validation.value.widgetIds,
      cronExpression:
        validation.value.cronExpression ?? existing.cronExpression,
      filters: validation.value.filters,
      enabled,
      updatedAt: new Date().toISOString(),
    };

    this.schedules.set(updated.id, updated);
    this.idempotencyStore.set(idemCheck.storeKey, {
      fingerprint: idemCheck.fingerprint,
      status: 200,
      data: updated,
    });

    this.emitEvent(updated.tenantId, `schedule/${updated.id}`, {
      action: "report_schedule.updated",
      scheduleId: updated.id,
      dashboardId: updated.dashboardId,
      cronExpression: updated.cronExpression,
      enabled: updated.enabled,
    });

    return { ok: true, status: 200, data: updated };
  };

  public readonly deleteReportSchedule = (
    auth: AuthContext,
    scheduleId: string
  ): AdapterResult<{ readonly deleted: true; readonly scheduleId: string }> => {
    const existing = this.schedules.get(scheduleId);
    if (existing === undefined) {
      return {
        ok: false,
        status: 404,
        code: "NOT_FOUND",
        message: `Report schedule ${scheduleId} not found`,
      };
    }

    const rebacFailure = this.enforceTenantRebac(auth, existing.tenantId, true);
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    this.schedules.delete(scheduleId);
    this.emitEvent(existing.tenantId, `schedule/${scheduleId}`, {
      action: "report_schedule.deleted",
      scheduleId,
    });

    return {
      ok: true,
      status: 200,
      data: { deleted: true, scheduleId },
    };
  };
}

let defaultAdapterInstance: R37EmbeddedAnalyticsAdapter | null = null;

export const getDefaultR37Adapter = (): R37EmbeddedAnalyticsAdapter => {
  if (defaultAdapterInstance === null) {
    defaultAdapterInstance = new R37EmbeddedAnalyticsAdapter();
  }
  return defaultAdapterInstance;
};

export const resetDefaultR37Adapter = (
  options?: R37AdapterOptions
): R37EmbeddedAnalyticsAdapter => {
  defaultAdapterInstance = new R37EmbeddedAnalyticsAdapter(options);
  return defaultAdapterInstance;
};

const extractAuthContext = (request: Request): AuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  const rawRole = request.headers.get("x-actor-role")?.trim() ?? "analyst";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }
  const role: BiActorRole = VALID_ROLES.has(rawRole)
    ? (rawRole as BiActorRole)
    : "viewer";
  return { tenantId, actorId, role };
};

const jsonResponse = (
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "X-Contract-Id": R37_CONTRACT_ID,
      ...(extraHeaders ?? {}),
    },
  });
};

const adapterResultToResponse = <T>(result: AdapterResult<T>): Response => {
  if (!result.ok) {
    return jsonResponse(result.status, {
      ok: false,
      code: result.code,
      message: result.message,
      contract: R37_CONTRACT_ID,
    });
  }
  const headers: Record<string, string> = {};
  if (result.idempotentReplay === true) {
    headers["X-Idempotent-Replay"] = "true";
  }
  if (result.degraded === true) {
    headers["X-BI-Degraded"] = "true";
  }
  return jsonResponse(
    result.status,
    {
      ok: true,
      contract: R37_CONTRACT_ID,
      idempotentReplay: result.idempotentReplay === true,
      data: result.data,
    },
    headers
  );
};

export const handleR37Loader = async (
  { request }: { readonly request: Request },
  adapter: R37EmbeddedAnalyticsAdapter = getDefaultR37Adapter()
): Promise<Response> => {
  const auth = extractAuthContext(request);
  if (auth === null) {
    return jsonResponse(401, {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Headers x-tenant-id and x-actor-id are required",
      contract: R37_CONTRACT_ID,
    });
  }

  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") ?? "widgets";
  const scheduleId = url.searchParams.get("scheduleId");

  if (scheduleId !== null && scheduleId.length > 0) {
    return adapterResultToResponse(adapter.getReportSchedule(auth, scheduleId));
  }

  if (mode === "schedules") {
    const requestedTenantId = url.searchParams.get("tenantId") ?? auth.tenantId;
    return adapterResultToResponse(
      adapter.listReportSchedules(auth, requestedTenantId)
    );
  }

  if (mode === "verify") {
    const token = url.searchParams.get("token") ?? "";
    const expectedDashboardId =
      url.searchParams.get("dashboardId") ?? undefined;
    const verification = verifyEmbedJwt(token, {
      publicKeyPem: adapter.getPublicKeyPem(),
      expectedTenantId: auth.tenantId,
      expectedDashboardId,
    });
    if (!verification.valid) {
      const status =
        verification.errorCode === "TENANT_ACCESS_DENIED" ? 403 : 401;
      return jsonResponse(status, {
        ok: false,
        code: verification.errorCode,
        message: verification.message,
        contract: R37_CONTRACT_ID,
      });
    }
    return jsonResponse(200, {
      ok: true,
      contract: R37_CONTRACT_ID,
      data: verification,
    });
  }

  const requestedTenantId = url.searchParams.get("tenantId") ?? auth.tenantId;
  const dashboardId = url.searchParams.get("dashboardId") ?? "exec-overview";
  const widgetIdsParam = url.searchParams.get("widgetIds");
  const widgetIds =
    widgetIdsParam !== null && widgetIdsParam.trim().length > 0
      ? widgetIdsParam
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : ["revenue_mrr", "active_workspaces", "conversion_rate"];

  return adapterResultToResponse(
    adapter.renderExecutiveDashboardWidgets(auth, {
      tenantId: requestedTenantId,
      dashboardId,
      widgetIds,
    })
  );
};

export const handleR37Action = async (
  { request }: { readonly request: Request },
  adapter: R37EmbeddedAnalyticsAdapter = getDefaultR37Adapter()
): Promise<Response> => {
  const auth = extractAuthContext(request);
  if (auth === null) {
    return jsonResponse(401, {
      ok: false,
      code: "UNAUTHENTICATED",
      message: "Headers x-tenant-id and x-actor-id are required",
      contract: R37_CONTRACT_ID,
    });
  }

  const method = request.method.toUpperCase();
  if (method === "DELETE") {
    const url = new URL(request.url);
    const scheduleId = url.searchParams.get("scheduleId") ?? "";
    if (scheduleId.length === 0) {
      return jsonResponse(400, {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "scheduleId query parameter is required for DELETE",
        contract: R37_CONTRACT_ID,
      });
    }
    return adapterResultToResponse(
      adapter.deleteReportSchedule(auth, scheduleId)
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: "Request body must be valid JSON",
      contract: R37_CONTRACT_ID,
    });
  }

  if (method === "PUT" || method === "PATCH") {
    return adapterResultToResponse(adapter.updateReportSchedule(auth, body));
  }

  if (method === "POST") {
    const intent =
      isPlainRecord(body) && typeof body.intent === "string"
        ? body.intent
        : isPlainRecord(body) && body.cronExpression !== undefined
          ? "create_schedule"
          : "mint_embed_jwt";

    if (intent === "create_schedule") {
      return adapterResultToResponse(adapter.createReportSchedule(auth, body));
    }

    return adapterResultToResponse(adapter.mintEmbedSession(auth, body));
  }

  return jsonResponse(405, {
    ok: false,
    code: "METHOD_NOT_ALLOWED",
    message: `Unsupported HTTP method: ${method}`,
    contract: R37_CONTRACT_ID,
  });
};

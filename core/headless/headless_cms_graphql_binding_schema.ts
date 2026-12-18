export const R05_F04_METADATA = {
  featureId: "R05-F04",
  owner: "OWN-13",
  ownerRole: "CANONICAL-OWNER",
  release: "R05",
  frozenWindow: "Q2-27",
  eventType: "com.atelier.r05.headless_cms_graphql_binding.v1",
  endpoint: "/api/v2/rj_webstudio/headless-cms-graphql-binding",
  entity: "rj_webstudio_core_f04_state_f04",
  contracts: [
    "contracts.design.tokens.dtcg.v1",
    "contracts.ast.tagger.v1",
  ] as const,
} as const;

export const F04_ERROR_CODES = {
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  INVALID_REQUEST: "OWN13_INVALID_REQUEST",
  SSRF_BLOCKED: "OWN13_SSRF_BLOCKED",
  NOT_FOUND: "OWN13_NOT_FOUND",
  FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
} as const;

export type F04ErrorCode =
  (typeof F04_ERROR_CODES)[keyof typeof F04_ERROR_CODES];

export const F04_STATE_STATUSES = {
  PENDING: "PENDING",
  EXTRACTING: "EXTRACTING",
  BOUND: "BOUND",
  DEGRADED_FALLBACK: "DEGRADED_FALLBACK",
  FAILED: "FAILED",
} as const;

export type F04StateStatus =
  (typeof F04_STATE_STATUSES)[keyof typeof F04_STATE_STATUSES];

export const CMS_PROVIDERS = [
  "contentful",
  "sanity",
  "strapi",
  "hygraph",
  "custom",
] as const;

export type CmsProvider = (typeof CMS_PROVIDERS)[number];

export const CMS_FIELD_TYPES = [
  "string",
  "number",
  "boolean",
  "richtext",
  "asset",
  "reference",
  "date",
  "json",
  "list",
] as const;

export type CmsFieldType = (typeof CMS_FIELD_TYPES)[number];

export const GRAPHQL_SCALAR_TYPES = [
  "String",
  "Float",
  "Boolean",
  "JSON",
  "ID",
  "DateTime",
  "Asset",
  "Reference",
  "List",
] as const;

export type GraphQlScalarType = (typeof GRAPHQL_SCALAR_TYPES)[number];

export type BindingExecutionMode = "hybrid-r38" | "deterministic-heuristic";

export interface CmsFieldSchema {
  readonly name: string;
  readonly type: CmsFieldType;
  readonly required: boolean;
  readonly description?: string;
  readonly astTag?: string;
  readonly designTokenRef?: string;
}

export interface SourceSpanGround {
  readonly sourceField: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly exactSlice: string;
  readonly sha256: string;
}

export interface GraphQlBindingMapping {
  readonly cmsFieldName: string;
  readonly graphqlFieldPath: string;
  readonly graphqlType: GraphQlScalarType;
  readonly nullable: boolean;
  readonly astTag: string;
  readonly designTokenRef: string | null;
  readonly rawConfidence: number;
  readonly calibratedConfidence: number;
  readonly extractionMode: BindingExecutionMode;
  readonly grounding: SourceSpanGround;
}

export interface SchemaComplianceReport {
  readonly totalFields: number;
  readonly compliantFields: number;
  readonly complianceScore: number;
  readonly meetsSla: boolean;
  readonly violations: readonly string[];
}

export interface HeadlessCmsBindingRequest {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly cmsProvider: CmsProvider;
  readonly cmsEndpointUrl: string;
  readonly webhookCallbackUrl?: string;
  readonly operationName: string;
  readonly rootTypeName: string;
  readonly sourceDocument: string;
  readonly fields: readonly CmsFieldSchema[];
  readonly dtcgTokenRefs?: readonly string[];
  readonly forceOfflineFallback?: boolean;
  readonly stream?: boolean;
}

export interface PersistedF04StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F04StateStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly previous_checksum: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface HeadlessCmsBindingPayload {
  readonly bindingId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly eventType: typeof R05_F04_METADATA.eventType;
  readonly owner: typeof R05_F04_METADATA.owner;
  readonly contracts: typeof R05_F04_METADATA.contracts;
  readonly status: F04StateStatus;
  readonly executionMode: BindingExecutionMode;
  readonly graphqlQuery: string;
  readonly mappings: readonly GraphQlBindingMapping[];
  readonly compliance: SchemaComplianceReport;
  readonly latencyMs: number;
  readonly deduplicated: boolean;
  readonly auditChecksum: string;
  readonly previousChecksum: string | null;
  readonly webhookDispatched: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: F04ErrorCode;
      readonly message: string;
      readonly details: readonly string[];
    };

export type SsrfValidationResult =
  | { readonly safe: true; readonly normalizedUrl: string }
  | {
      readonly safe: false;
      readonly reason: string;
      readonly code: typeof F04_ERROR_CODES.SSRF_BLOCKED;
    };

const TENANT_ID_PATTERN = /^[a-zA-Z0-9._-]{2,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{4,128}$/;
const GRAPHQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ALLOWED_PROTOCOLS = new Set(["https:", "http:"]);

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const parseIpv4Octets = (hostname: string): readonly number[] | null => {
  const parts = hostname.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) {
      return null;
    }
    const parsed = parseInt(part, 10);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 255) {
      return null;
    }
    octets.push(parsed);
  }
  return octets;
};

const isPrivateOrReservedIpv4 = (octets: readonly number[]): boolean => {
  const a = octets[0] ?? 0;
  const b = octets[1] ?? 0;

  if (a === 0 || a === 10 || a === 127) {
    return true;
  }
  if (a === 169 && b === 254) {
    return true;
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true;
  }
  if (a === 192 && b === 168) {
    return true;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true;
  }
  if (a >= 224) {
    return true;
  }
  return false;
};

const isPrivateOrReservedIpv6 = (rawHost: string): boolean => {
  const host =
    rawHost.startsWith("[") && rawHost.endsWith("]")
      ? rawHost.slice(1, -1).toLowerCase()
      : rawHost.toLowerCase();

  if (!host.includes(":")) {
    return false;
  }

  if (host === "::" || host === "::1" || host === "0:0:0:0:0:0:0:1") {
    return true;
  }

  if (
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe8") ||
    host.startsWith("fe9") ||
    host.startsWith("fea") ||
    host.startsWith("feb")
  ) {
    return true;
  }

  if (host.startsWith("::ffff:")) {
    const mapped = host.slice("::ffff:".length);
    const octets = parseIpv4Octets(mapped);
    if (octets !== null) {
      return isPrivateOrReservedIpv4(octets);
    }
    const hexParts = mapped.split(":");
    if (hexParts.length === 2) {
      const hi = parseInt(hexParts[0] ?? "", 16);
      const lo = parseInt(hexParts[1] ?? "", 16);
      if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
        return isPrivateOrReservedIpv4([
          (hi >> 8) & 0xff,
          hi & 0xff,
          (lo >> 8) & 0xff,
          lo & 0xff,
        ]);
      }
    }
  }

  return false;
};

export const validateSsrfSafeUrl = (rawUrl: string): SsrfValidationResult => {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) {
    return {
      safe: false,
      reason: "URL must be a non-empty string.",
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      safe: false,
      reason: "URL is malformed and cannot be parsed.",
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    return {
      safe: false,
      reason: `Disallowed URL protocol "${parsed.protocol}". Only http/https endpoints are permitted.`,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return {
      safe: false,
      reason: "URLs containing embedded credentials are forbidden.",
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname.length === 0) {
    return {
      safe: false,
      reason: "URL hostname is empty.",
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  if (
    BLOCKED_HOSTNAMES.has(hostname) ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal")
  ) {
    return {
      safe: false,
      reason: `Host "${hostname}" is blocked by SSRF policy.`,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/i.test(hostname)) {
    return {
      safe: false,
      reason: `Numeric IP literal "${hostname}" is blocked by SSRF policy.`,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  const ipv4Octets = parseIpv4Octets(hostname);
  if (ipv4Octets !== null && isPrivateOrReservedIpv4(ipv4Octets)) {
    return {
      safe: false,
      reason: `Private or link-local IPv4 address "${hostname}" is blocked by SSRF policy.`,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  if (isPrivateOrReservedIpv6(hostname)) {
    return {
      safe: false,
      reason: `Private or loopback IPv6 address "${hostname}" is blocked by SSRF policy.`,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
    };
  }

  return {
    safe: true,
    normalizedUrl: parsed.toString(),
  };
};

const isCmsProvider = (value: unknown): value is CmsProvider => {
  return (
    typeof value === "string" &&
    (CMS_PROVIDERS as readonly string[]).includes(value)
  );
};

const isCmsFieldType = (value: unknown): value is CmsFieldType => {
  return (
    typeof value === "string" &&
    (CMS_FIELD_TYPES as readonly string[]).includes(value)
  );
};

export const validateHeadlessCmsBindingRequest = (
  input: unknown
): ValidationResult<HeadlessCmsBindingRequest> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      code: F04_ERROR_CODES.INVALID_REQUEST,
      message: "Request body must be a JSON object.",
      details: ["Expected an object payload."],
    };
  }

  const details: string[] = [];

  const tenantId = input["tenantId"];
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    details.push("tenantId must match ^[a-zA-Z0-9._-]{2,128}$.");
  }

  const idempotencyKey = input["idempotencyKey"];
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    details.push("idempotencyKey must match ^[a-zA-Z0-9._:-]{4,128}$.");
  }

  const cmsProvider = input["cmsProvider"];
  if (!isCmsProvider(cmsProvider)) {
    details.push(`cmsProvider must be one of: ${CMS_PROVIDERS.join(", ")}.`);
  }

  const cmsEndpointUrl = input["cmsEndpointUrl"];
  if (typeof cmsEndpointUrl !== "string") {
    details.push("cmsEndpointUrl must be a string.");
  } else {
    const ssrfCheck = validateSsrfSafeUrl(cmsEndpointUrl);
    if (!ssrfCheck.safe) {
      return {
        ok: false,
        code: F04_ERROR_CODES.SSRF_BLOCKED,
        message: `CMS endpoint URL rejected: ${ssrfCheck.reason}`,
        details: [ssrfCheck.reason],
      };
    }
  }

  const webhookCallbackUrl = input["webhookCallbackUrl"];
  let validatedWebhookUrl: string | undefined;
  if (webhookCallbackUrl !== undefined) {
    if (typeof webhookCallbackUrl !== "string") {
      details.push("webhookCallbackUrl must be a string when provided.");
    } else {
      const webhookSsrf = validateSsrfSafeUrl(webhookCallbackUrl);
      if (!webhookSsrf.safe) {
        return {
          ok: false,
          code: F04_ERROR_CODES.SSRF_BLOCKED,
          message: `Webhook callback URL rejected: ${webhookSsrf.reason}`,
          details: [webhookSsrf.reason],
        };
      }
      validatedWebhookUrl = webhookSsrf.normalizedUrl;
    }
  }

  const operationName = input["operationName"];
  if (
    typeof operationName !== "string" ||
    !GRAPHQL_IDENTIFIER_PATTERN.test(operationName)
  ) {
    details.push("operationName must be a valid GraphQL identifier.");
  }

  const rootTypeName = input["rootTypeName"];
  if (
    typeof rootTypeName !== "string" ||
    !GRAPHQL_IDENTIFIER_PATTERN.test(rootTypeName)
  ) {
    details.push("rootTypeName must be a valid GraphQL identifier.");
  }

  const sourceDocument = input["sourceDocument"];
  if (
    typeof sourceDocument !== "string" ||
    sourceDocument.trim().length === 0
  ) {
    details.push("sourceDocument must be a non-empty string.");
  }

  const rawFields = input["fields"];
  const validatedFields: CmsFieldSchema[] = [];
  if (!Array.isArray(rawFields) || rawFields.length === 0) {
    details.push("fields must be a non-empty array of CmsFieldSchema.");
  } else {
    const seenNames = new Set<string>();
    for (let index = 0; index < rawFields.length; index += 1) {
      const item: unknown = rawFields[index];
      if (!isRecord(item)) {
        details.push(`fields[${index}] must be an object.`);
        continue;
      }
      const name = item["name"];
      const type = item["type"];
      const required = item["required"];
      const description = item["description"];
      const astTag = item["astTag"];
      const designTokenRef = item["designTokenRef"];

      if (typeof name !== "string" || !GRAPHQL_IDENTIFIER_PATTERN.test(name)) {
        details.push(
          `fields[${index}].name must be a valid GraphQL identifier.`
        );
        continue;
      }
      if (seenNames.has(name)) {
        details.push(`Duplicate field name "${name}" in fields array.`);
        continue;
      }
      if (!isCmsFieldType(type)) {
        details.push(
          `fields[${index}].type must be one of: ${CMS_FIELD_TYPES.join(", ")}.`
        );
        continue;
      }
      if (typeof required !== "boolean") {
        details.push(`fields[${index}].required must be a boolean.`);
        continue;
      }
      if (description !== undefined && typeof description !== "string") {
        details.push(`fields[${index}].description must be a string.`);
        continue;
      }
      if (astTag !== undefined && typeof astTag !== "string") {
        details.push(`fields[${index}].astTag must be a string.`);
        continue;
      }
      if (designTokenRef !== undefined && typeof designTokenRef !== "string") {
        details.push(`fields[${index}].designTokenRef must be a string.`);
        continue;
      }

      seenNames.add(name);
      validatedFields.push({
        name,
        type,
        required,
        description,
        astTag,
        designTokenRef,
      });
    }
  }

  const rawTokenRefs = input["dtcgTokenRefs"];
  let validatedTokenRefs: readonly string[] | undefined;
  if (rawTokenRefs !== undefined) {
    if (
      !Array.isArray(rawTokenRefs) ||
      !rawTokenRefs.every((item) => typeof item === "string")
    ) {
      details.push("dtcgTokenRefs must be an array of strings when provided.");
    } else {
      validatedTokenRefs = rawTokenRefs;
    }
  }

  const forceOfflineFallback = input["forceOfflineFallback"];
  if (
    forceOfflineFallback !== undefined &&
    typeof forceOfflineFallback !== "boolean"
  ) {
    details.push("forceOfflineFallback must be a boolean when provided.");
  }

  const stream = input["stream"];
  if (stream !== undefined && typeof stream !== "boolean") {
    details.push("stream must be a boolean when provided.");
  }

  if (details.length > 0) {
    return {
      ok: false,
      code: F04_ERROR_CODES.INVALID_REQUEST,
      message: "Headless CMS GraphQL binding request failed schema validation.",
      details,
    };
  }

  const normalizedEndpoint = validateSsrfSafeUrl(cmsEndpointUrl as string);
  if (!normalizedEndpoint.safe) {
    return {
      ok: false,
      code: F04_ERROR_CODES.SSRF_BLOCKED,
      message: normalizedEndpoint.reason,
      details: [normalizedEndpoint.reason],
    };
  }

  return {
    ok: true,
    value: {
      tenantId: tenantId as string,
      idempotencyKey: idempotencyKey as string,
      cmsProvider: cmsProvider as CmsProvider,
      cmsEndpointUrl: normalizedEndpoint.normalizedUrl,
      webhookCallbackUrl: validatedWebhookUrl,
      operationName: operationName as string,
      rootTypeName: rootTypeName as string,
      sourceDocument: sourceDocument as string,
      fields: validatedFields,
      dtcgTokenRefs: validatedTokenRefs,
      forceOfflineFallback: forceOfflineFallback as boolean | undefined,
      stream: stream as boolean | undefined,
    },
  };
};

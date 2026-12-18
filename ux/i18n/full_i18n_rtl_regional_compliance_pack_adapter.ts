import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";

export const FEATURE_ID = "R05-F33" as const;
export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;
export const ENTITY_NAME = "rj_webstudio_i18n_override_bundles_f33" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/full-i18n-rtl-regional-compliance-pack" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.full_i18n_rtl_regional_compliance_pack.v1" as const;
export const MAX_GZIPPED_BUNDLE_BYTES = 15 * 1024;
export const DEFAULT_FALLBACK_LOCALE = "en-US" as const;

export const RTL_LANGUAGE_CODES = ["ar", "he", "fa", "ur"] as const;
export type TextDirection = "rtl" | "ltr";

export const COMPLIANCE_FRAMEWORKS = [
  "GDPR",
  "DPDP",
  "CCPA",
  "LGPD",
  "NONE",
] as const;
export type ComplianceFramework = (typeof COMPLIANCE_FRAMEWORKS)[number];

export interface CompliancePackInput {
  framework: ComplianceFramework;
  consentVersion?: string;
  customCookieBanner?: string;
  privacyPolicyUrl?: string;
  requireExplicitOptIn?: boolean;
}

export interface PublishI18nBundlePayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  tenantId: string;
  actorId: string;
  locale: string;
  regionCode: string;
  messages: Record<string, string>;
  compliancePack: ComplianceFramework | CompliancePackInput;
  idempotencyKey: string;
  simulateUpstreamOutage?: boolean;
}

export interface AuthContext {
  tenantId: string;
  actorId: string;
  roles?: readonly string[];
}

export interface IcuBlockDescriptor {
  variable: string;
  kind: "plural" | "select" | "selectordinal";
  clauses: readonly string[];
  nestedPlaceholders: readonly string[];
}

export interface CompiledIcuMessage {
  key: string;
  raw: string;
  placeholders: readonly string[];
  blocks: readonly IcuBlockDescriptor[];
  messageHash: string;
}

export interface CompliancePolicyBundle {
  framework: ComplianceFramework;
  regionCode: string;
  consentVersion: string;
  requireExplicitOptIn: boolean;
  cookieBannerText: string;
  consentAcceptLabel: string;
  consentRejectLabel: string;
  dataRightsNotice: string;
  privacyPolicyUrl: string;
}

export interface CompiledIcuBundleResult {
  ok: true;
  locale: string;
  direction: TextDirection;
  messageCount: number;
  compiledMessages: Record<string, CompiledIcuMessage>;
  extractedPlaceholders: readonly string[];
  compliancePolicy: CompliancePolicyBundle;
  uncompressedBytes: number;
  gzippedBytes: number;
  slaBudgetBytes: number;
  withinSla: boolean;
  bundleChecksum: string;
}

export interface CompileIcuBundleError {
  ok: false;
  errorCode: "INVALID_ICU_SYNTAX" | "BUNDLE_SLA_EXCEEDED";
  message: string;
  details: Record<string, unknown>;
}

export type CompileIcuBundleOutcome =
  | CompiledIcuBundleResult
  | CompileIcuBundleError;

export interface StoredI18nOverrideBundle {
  entity: typeof ENTITY_NAME;
  bundleId: string;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  tenantId: string;
  actorId: string;
  locale: string;
  regionCode: string;
  direction: TextDirection;
  messages: Record<string, string>;
  compiledMessages: Record<string, CompiledIcuMessage>;
  extractedPlaceholders: readonly string[];
  compliancePolicy: CompliancePolicyBundle;
  uncompressedBytes: number;
  gzippedBytes: number;
  slaBudgetBytes: number;
  bundleChecksum: string;
  idempotencyKey: string;
  createdAt: string;
}

export interface CloudEventEnvelope {
  specversion: "1.0";
  id: string;
  source: typeof ROUTE_PATH;
  type: typeof CLOUD_EVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: {
    entity: typeof ENTITY_NAME;
    tenantId: string;
    actorId: string;
    bundleId: string;
    locale: string;
    regionCode: string;
    direction: TextDirection;
    complianceFramework: ComplianceFramework;
    gzippedBytes: number;
    slaBudgetBytes: number;
    degraded: boolean;
    fallbackReason?: string;
  };
}

export interface AdapterSuccessResponse<TData> {
  ok: true;
  status: number;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  entity: typeof ENTITY_NAME;
  degraded: boolean;
  replayed?: boolean;
  fallbackReason?: string;
  fallbackLocale?: typeof DEFAULT_FALLBACK_LOCALE;
  latencyMs: number;
  data: TData;
  event?: CloudEventEnvelope;
}

export interface AdapterErrorResponse {
  ok: false;
  status: number;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  entity: typeof ENTITY_NAME;
  errorCode:
    | "SCHEMA_VALIDATION_ERROR"
    | "INVALID_ICU_SYNTAX"
    | "BUNDLE_SLA_EXCEEDED"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "BUNDLE_NOT_FOUND"
    | "METHOD_NOT_ALLOWED"
    | "INVALID_JSON";
  message: string;
  details?: Record<string, unknown>;
  latencyMs: number;
}

export type AdapterResponse<TData> =
  | AdapterSuccessResponse<TData>
  | AdapterErrorResponse;

export interface I18nComplianceAdapterOptions {
  upstreamHealthy?: boolean;
  onEvent?: (event: CloudEventEnvelope) => void;
  clock?: () => Date;
}

interface IdempotencyRecord {
  requestHash: string;
  bundle: StoredI18nOverrideBundle;
}

const TENANT_ID_PATTERN = /^[a-zA-Z0-9_-]{2,128}$/;
const ACTOR_ID_PATTERN = /^[a-zA-Z0-9_.:@-]{2,128}$/;
const LOCALE_PATTERN = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const REGION_CODE_PATTERN = /^[A-Z]{2,3}$/;
const MESSAGE_KEY_PATTERN = /^[a-zA-Z0-9_.-]{1,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{4,128}$/;
const IDENTIFIER_PATTERN = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const RTL_SET: ReadonlySet<string> = new Set(RTL_LANGUAGE_CODES);
const COMPLIANCE_SET: ReadonlySet<string> = new Set(COMPLIANCE_FRAMEWORKS);

export const BUILTIN_DEFAULT_EN_US_MESSAGES: Readonly<Record<string, string>> =
  Object.freeze({
    "app.title": "RJ Webstudio",
    "app.welcome": "Welcome, {name}!",
    "items.count": "{count, plural, one {# item} other {# items}}",
    "nav.save": "Save changes",
    "nav.publish": "Publish site",
    "consent.banner":
      "We use essential cookies to keep your workspace secure and reliable.",
  });

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const resolveTextDirection = (locale: string): TextDirection => {
  const primarySubtag = locale.trim().split(/[-_]/)[0]?.toLowerCase() ?? "";
  if (RTL_SET.has(primarySubtag)) {
    return "rtl";
  }
  return "ltr";
};

export const resolveCompliancePolicy = (
  compliancePack: ComplianceFramework | CompliancePackInput,
  regionCode: string,
  locale: string
): CompliancePolicyBundle => {
  const normalized: CompliancePackInput =
    typeof compliancePack === "string"
      ? { framework: compliancePack }
      : compliancePack;

  const framework = normalized.framework;
  const consentVersion = normalized.consentVersion ?? "2026.1";
  const privacyPolicyUrl =
    normalized.privacyPolicyUrl ??
    `https://legal.rjwebstudio.example/${locale.toLowerCase()}/privacy`;

  switch (framework) {
    case "GDPR": {
      return {
        framework,
        regionCode,
        consentVersion,
        requireExplicitOptIn: normalized.requireExplicitOptIn ?? true,
        cookieBannerText:
          normalized.customCookieBanner ??
          "Under EU GDPR, we request your explicit consent before enabling analytics or personalization cookies.",
        consentAcceptLabel: "Accept all cookies",
        consentRejectLabel: "Reject non-essential",
        dataRightsNotice:
          "You may exercise access, rectification, portability, and erasure rights under Articles 15-20 of the GDPR.",
        privacyPolicyUrl,
      };
    }
    case "DPDP": {
      return {
        framework,
        regionCode,
        consentVersion,
        requireExplicitOptIn: normalized.requireExplicitOptIn ?? true,
        cookieBannerText:
          normalized.customCookieBanner ??
          "Under India's Digital Personal Data Protection (DPDP) Act, please provide clear affirmative consent for data processing.",
        consentAcceptLabel: "Give consent",
        consentRejectLabel: "Decline optional",
        dataRightsNotice:
          "Data Principals may withdraw consent, request correction, or contact our Grievance Officer at any time.",
        privacyPolicyUrl,
      };
    }
    case "CCPA": {
      return {
        framework,
        regionCode,
        consentVersion,
        requireExplicitOptIn: normalized.requireExplicitOptIn ?? false,
        cookieBannerText:
          normalized.customCookieBanner ??
          "California residents: we respect your right to opt out of the sale or sharing of personal information under CCPA/CPRA.",
        consentAcceptLabel: "Continue",
        consentRejectLabel: "Do Not Sell or Share My Personal Information",
        dataRightsNotice:
          "You have the right to know, delete, correct, and opt out of personal data sharing without discrimination.",
        privacyPolicyUrl,
      };
    }
    case "LGPD": {
      return {
        framework,
        regionCode,
        consentVersion,
        requireExplicitOptIn: normalized.requireExplicitOptIn ?? true,
        cookieBannerText:
          normalized.customCookieBanner ??
          "Under Brazil's LGPD, we ask for your informed consent prior to processing optional cookies.",
        consentAcceptLabel: "Accept",
        consentRejectLabel: "Reject optional",
        dataRightsNotice:
          "You may confirm, access, anonymize, or revoke consent for your personal data under LGPD.",
        privacyPolicyUrl,
      };
    }
    case "NONE": {
      return {
        framework,
        regionCode,
        consentVersion,
        requireExplicitOptIn: normalized.requireExplicitOptIn ?? false,
        cookieBannerText:
          normalized.customCookieBanner ??
          "Essential cookies are active to support core workspace functionality.",
        consentAcceptLabel: "OK",
        consentRejectLabel: "Manage preferences",
        dataRightsNotice:
          "Standard workspace privacy protections apply to all sessions.",
        privacyPolicyUrl,
      };
    }
  }
};

export interface SchemaValidationSuccess {
  ok: true;
  value: PublishI18nBundlePayload;
}

export interface SchemaValidationFailure {
  ok: false;
  errors: readonly string[];
}

export type SchemaValidationResult =
  | SchemaValidationSuccess
  | SchemaValidationFailure;

export const validateCoreUniquePayload = (
  input: unknown
): SchemaValidationResult => {
  const errors: string[] = [];

  if (!isPlainRecord(input)) {
    return {
      ok: false,
      errors: ["Payload must be a JSON object conforming to internal.core.v1"],
    };
  }

  const schemaVersion = input["schemaVersion"];
  if (schemaVersion !== CORE_UNIQUE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be "${CORE_UNIQUE_SCHEMA_VERSION}"`);
  }

  const tenantId = input["tenantId"];
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    errors.push(
      "tenantId must be a non-empty alphanumeric/hyphen/underscore string (2-128 chars)"
    );
  }

  const actorId = input["actorId"];
  if (typeof actorId !== "string" || !ACTOR_ID_PATTERN.test(actorId)) {
    errors.push("actorId must be a valid non-empty identifier (2-128 chars)");
  }

  const locale = input["locale"];
  if (typeof locale !== "string" || !LOCALE_PATTERN.test(locale)) {
    errors.push("locale must be a valid BCP-47 locale tag (e.g. en-US, ar-SA)");
  }

  const regionCode = input["regionCode"];
  if (typeof regionCode !== "string" || !REGION_CODE_PATTERN.test(regionCode)) {
    errors.push(
      "regionCode must be an uppercase 2-3 letter region code (e.g. EU, IN, US)"
    );
  }

  const idempotencyKey = input["idempotencyKey"];
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    errors.push("idempotencyKey must be a non-empty string (4-128 chars)");
  }

  const rawMessages = input["messages"];
  const validatedMessages: Record<string, string> = {};
  if (!isPlainRecord(rawMessages)) {
    errors.push("messages must be a non-empty key-value map of ICU strings");
  } else {
    const entries = Object.entries(rawMessages);
    if (entries.length === 0) {
      errors.push("messages must contain at least one message entry");
    }
    for (const [key, val] of entries) {
      if (!MESSAGE_KEY_PATTERN.test(key)) {
        errors.push(`messages key "${key}" has invalid format`);
      }
      if (typeof val !== "string" || val.trim().length === 0) {
        errors.push(`messages["${key}"] must be a non-empty string`);
      } else {
        validatedMessages[key] = val;
      }
    }
  }

  const rawCompliance = input["compliancePack"];
  let validatedCompliance: ComplianceFramework | CompliancePackInput | null =
    null;

  if (typeof rawCompliance === "string") {
    if (!COMPLIANCE_SET.has(rawCompliance)) {
      errors.push(
        `compliancePack must be one of: ${COMPLIANCE_FRAMEWORKS.join(", ")}`
      );
    } else {
      validatedCompliance = rawCompliance as ComplianceFramework;
    }
  } else if (isPlainRecord(rawCompliance)) {
    const fw = rawCompliance["framework"];
    if (typeof fw !== "string" || !COMPLIANCE_SET.has(fw)) {
      errors.push(
        `compliancePack.framework must be one of: ${COMPLIANCE_FRAMEWORKS.join(", ")}`
      );
    } else {
      const packObj: CompliancePackInput = {
        framework: fw as ComplianceFramework,
      };
      const consentVersion = rawCompliance["consentVersion"];
      if (consentVersion !== undefined) {
        if (
          typeof consentVersion !== "string" ||
          consentVersion.trim().length === 0
        ) {
          errors.push(
            "compliancePack.consentVersion must be a non-empty string"
          );
        } else {
          packObj.consentVersion = consentVersion;
        }
      }
      const customCookieBanner = rawCompliance["customCookieBanner"];
      if (customCookieBanner !== undefined) {
        if (
          typeof customCookieBanner !== "string" ||
          customCookieBanner.trim().length === 0
        ) {
          errors.push(
            "compliancePack.customCookieBanner must be a non-empty string"
          );
        } else {
          packObj.customCookieBanner = customCookieBanner;
        }
      }
      const privacyPolicyUrl = rawCompliance["privacyPolicyUrl"];
      if (privacyPolicyUrl !== undefined) {
        if (
          typeof privacyPolicyUrl !== "string" ||
          !privacyPolicyUrl.startsWith("https://")
        ) {
          errors.push(
            "compliancePack.privacyPolicyUrl must be an https:// URL"
          );
        } else {
          packObj.privacyPolicyUrl = privacyPolicyUrl;
        }
      }
      const requireExplicitOptIn = rawCompliance["requireExplicitOptIn"];
      if (requireExplicitOptIn !== undefined) {
        if (typeof requireExplicitOptIn !== "boolean") {
          errors.push("compliancePack.requireExplicitOptIn must be a boolean");
        } else {
          packObj.requireExplicitOptIn = requireExplicitOptIn;
        }
      }
      validatedCompliance = packObj;
    }
  } else {
    errors.push(
      "compliancePack must be a valid framework string or configuration object"
    );
  }

  const simulateUpstreamOutage = input["simulateUpstreamOutage"];
  if (
    simulateUpstreamOutage !== undefined &&
    typeof simulateUpstreamOutage !== "boolean"
  ) {
    errors.push("simulateUpstreamOutage must be a boolean when provided");
  }

  if (errors.length > 0 || validatedCompliance === null) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: tenantId as string,
      actorId: actorId as string,
      locale: locale as string,
      regionCode: regionCode as string,
      messages: validatedMessages,
      compliancePack: validatedCompliance,
      idempotencyKey: idempotencyKey as string,
      simulateUpstreamOutage:
        typeof simulateUpstreamOutage === "boolean"
          ? simulateUpstreamOutage
          : undefined,
    },
  };
};

interface ParsedIcuResult {
  ok: true;
  placeholders: readonly string[];
  blocks: readonly IcuBlockDescriptor[];
}

interface ParsedIcuError {
  ok: false;
  reason: string;
}

const findMatchingBrace = (text: string, openIndex: number): number => {
  let depth = 0;
  for (let i = openIndex; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
};

const parseIcuClauses = (
  clauseSource: string
):
  | { ok: true; clauses: string[]; nestedPlaceholders: string[] }
  | { ok: false; reason: string } => {
  const clauses: string[] = [];
  const nestedPlaceholders: string[] = [];
  let cursor = 0;

  while (cursor < clauseSource.length) {
    while (
      cursor < clauseSource.length &&
      /\s/.test(clauseSource[cursor] ?? "")
    ) {
      cursor += 1;
    }
    if (cursor >= clauseSource.length) {
      break;
    }

    const selectorStart = cursor;
    while (
      cursor < clauseSource.length &&
      !/[\s{]/.test(clauseSource[cursor] ?? "")
    ) {
      cursor += 1;
    }
    const selector = clauseSource.slice(selectorStart, cursor).trim();
    if (selector.length === 0) {
      return { ok: false, reason: "Missing ICU clause selector" };
    }

    while (
      cursor < clauseSource.length &&
      /\s/.test(clauseSource[cursor] ?? "")
    ) {
      cursor += 1;
    }

    if (clauseSource[cursor] !== "{") {
      return {
        ok: false,
        reason: `Expected '{' after ICU selector "${selector}"`,
      };
    }

    const closeIdx = findMatchingBrace(clauseSource, cursor);
    if (closeIdx === -1) {
      return {
        ok: false,
        reason: `Unclosed '{' in ICU clause "${selector}"`,
      };
    }

    const body = clauseSource.slice(cursor + 1, closeIdx);
    const nested = parseIcuMessage(body);
    if (!nested.ok) {
      return nested;
    }
    for (const placeholder of nested.placeholders) {
      if (!nestedPlaceholders.includes(placeholder)) {
        nestedPlaceholders.push(placeholder);
      }
    }

    clauses.push(selector);
    cursor = closeIdx + 1;
  }

  if (clauses.length === 0) {
    return { ok: false, reason: "ICU block must define at least one clause" };
  }
  if (!clauses.includes("other")) {
    return {
      ok: false,
      reason: 'ICU plural/select block must include an "other" fallback clause',
    };
  }

  return { ok: true, clauses, nestedPlaceholders };
};

export const parseIcuMessage = (
  raw: string
): ParsedIcuResult | ParsedIcuError => {
  const placeholders: string[] = [];
  const blocks: IcuBlockDescriptor[] = [];

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "}") {
      return {
        ok: false,
        reason: `Unexpected closing brace '}' at index ${i}`,
      };
    }
    if (ch !== "{") {
      i += 1;
      continue;
    }

    const closeIdx = findMatchingBrace(raw, i);
    if (closeIdx === -1) {
      return { ok: false, reason: `Unclosed opening brace '{' at index ${i}` };
    }

    const inner = raw.slice(i + 1, closeIdx).trim();
    if (inner.length === 0) {
      return { ok: false, reason: `Empty ICU placeholder '{}' at index ${i}` };
    }

    const firstComma = inner.indexOf(",");
    if (firstComma === -1) {
      if (!IDENTIFIER_PATTERN.test(inner)) {
        return {
          ok: false,
          reason: `Invalid ICU placeholder identifier "${inner}"`,
        };
      }
      if (!placeholders.includes(inner)) {
        placeholders.push(inner);
      }
    } else {
      const variable = inner.slice(0, firstComma).trim();
      if (!IDENTIFIER_PATTERN.test(variable)) {
        return {
          ok: false,
          reason: `Invalid ICU variable identifier "${variable}"`,
        };
      }
      const rest = inner.slice(firstComma + 1).trim();
      const secondComma = rest.indexOf(",");
      if (secondComma === -1) {
        const simpleType = rest.trim();
        if (
          simpleType !== "number" &&
          simpleType !== "date" &&
          simpleType !== "time"
        ) {
          return {
            ok: false,
            reason: `Unsupported ICU argument format "${simpleType}" for "${variable}"`,
          };
        }
        if (!placeholders.includes(variable)) {
          placeholders.push(variable);
        }
      } else {
        const blockType = rest.slice(0, secondComma).trim();
        const clauseBody = rest.slice(secondComma + 1).trim();

        if (
          blockType === "plural" ||
          blockType === "select" ||
          blockType === "selectordinal"
        ) {
          const parsedClauses = parseIcuClauses(clauseBody);
          if (!parsedClauses.ok) {
            return parsedClauses;
          }
          if (!placeholders.includes(variable)) {
            placeholders.push(variable);
          }
          for (const nestedVar of parsedClauses.nestedPlaceholders) {
            if (!placeholders.includes(nestedVar)) {
              placeholders.push(nestedVar);
            }
          }
          blocks.push({
            variable,
            kind: blockType,
            clauses: parsedClauses.clauses,
            nestedPlaceholders: parsedClauses.nestedPlaceholders,
          });
        } else if (
          blockType === "number" ||
          blockType === "date" ||
          blockType === "time"
        ) {
          if (!placeholders.includes(variable)) {
            placeholders.push(variable);
          }
        } else {
          return {
            ok: false,
            reason: `Unsupported ICU block type "${blockType}" for "${variable}"`,
          };
        }
      }
    }

    i = closeIdx + 1;
  }

  return { ok: true, placeholders, blocks };
};

export const compileIcuBundle = (params: {
  locale: string;
  regionCode: string;
  messages: Record<string, string>;
  compliancePack: ComplianceFramework | CompliancePackInput;
  slaBudgetBytes?: number;
}): CompileIcuBundleOutcome => {
  const budgetBytes = params.slaBudgetBytes ?? MAX_GZIPPED_BUNDLE_BYTES;
  const direction = resolveTextDirection(params.locale);
  const compliancePolicy = resolveCompliancePolicy(
    params.compliancePack,
    params.regionCode,
    params.locale
  );

  const compiledMessages: Record<string, CompiledIcuMessage> = {};
  const allPlaceholders = new Set<string>();

  const sortedKeys = Object.keys(params.messages).sort();
  for (const key of sortedKeys) {
    const raw = params.messages[key] ?? "";
    const parsed = parseIcuMessage(raw);
    if (!parsed.ok) {
      return {
        ok: false,
        errorCode: "INVALID_ICU_SYNTAX",
        message: `Invalid ICU message syntax in key "${key}": ${parsed.reason}`,
        details: { key, reason: parsed.reason },
      };
    }

    for (const placeholder of parsed.placeholders) {
      allPlaceholders.add(placeholder);
    }

    const messageHash = createHash("sha256")
      .update(`${key}:${raw}`)
      .digest("hex")
      .slice(0, 16);

    compiledMessages[key] = {
      key,
      raw,
      placeholders: parsed.placeholders,
      blocks: parsed.blocks,
      messageHash,
    };
  }

  const serializableArtifact = {
    locale: params.locale,
    direction,
    regionCode: params.regionCode,
    messages: params.messages,
    compliancePolicy,
  };

  const serializedJson = JSON.stringify(serializableArtifact);
  const uncompressedBuffer = Buffer.from(serializedJson, "utf8");
  const gzippedBuffer = gzipSync(uncompressedBuffer, { level: 9 });
  const gzippedBytes = gzippedBuffer.byteLength;
  const withinSla = gzippedBytes < budgetBytes;

  if (!withinSla) {
    return {
      ok: false,
      errorCode: "BUNDLE_SLA_EXCEEDED",
      message: `Compiled locale bundle for "${params.locale}" is ${gzippedBytes} bytes gzipped, exceeding the < ${budgetBytes} byte SLA budget`,
      details: {
        locale: params.locale,
        gzippedBytes,
        uncompressedBytes: uncompressedBuffer.byteLength,
        slaBudgetBytes: budgetBytes,
      },
    };
  }

  const bundleChecksum = createHash("sha256")
    .update(uncompressedBuffer)
    .digest("hex");

  return {
    ok: true,
    locale: params.locale,
    direction,
    messageCount: sortedKeys.length,
    compiledMessages,
    extractedPlaceholders: Array.from(allPlaceholders).sort(),
    compliancePolicy,
    uncompressedBytes: uncompressedBuffer.byteLength,
    gzippedBytes,
    slaBudgetBytes: budgetBytes,
    withinSla: true,
    bundleChecksum,
  };
};

const computeCanonicalRequestHash = (
  payload: PublishI18nBundlePayload
): string => {
  const sortedMessages: Record<string, string> = {};
  for (const key of Object.keys(payload.messages).sort()) {
    sortedMessages[key] = payload.messages[key] ?? "";
  }
  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    tenantId: payload.tenantId,
    locale: payload.locale,
    regionCode: payload.regionCode,
    messages: sortedMessages,
    compliancePack: payload.compliancePack,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

const buildFallbackEnUsBundle = (
  tenantId: string,
  actorId: string,
  nowIso: string
): StoredI18nOverrideBundle => {
  const fallbackMessages: Record<string, string> = {
    ...BUILTIN_DEFAULT_EN_US_MESSAGES,
  };
  const compiled = compileIcuBundle({
    locale: DEFAULT_FALLBACK_LOCALE,
    regionCode: "US",
    messages: fallbackMessages,
    compliancePack: "NONE",
  });

  if (!compiled.ok) {
    throw new Error("Built-in en-US fallback bundle failed compilation");
  }

  return {
    entity: ENTITY_NAME,
    bundleId: `fallback-en-us-${tenantId}`,
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    tenantId,
    actorId,
    locale: DEFAULT_FALLBACK_LOCALE,
    regionCode: "US",
    direction: "ltr",
    messages: fallbackMessages,
    compiledMessages: compiled.compiledMessages,
    extractedPlaceholders: compiled.extractedPlaceholders,
    compliancePolicy: compiled.compliancePolicy,
    uncompressedBytes: compiled.uncompressedBytes,
    gzippedBytes: compiled.gzippedBytes,
    slaBudgetBytes: compiled.slaBudgetBytes,
    bundleChecksum: compiled.bundleChecksum,
    idempotencyKey: "builtin-fallback-en-us",
    createdAt: nowIso,
  };
};

export interface I18nComplianceAdapter {
  publishBundle: (
    payload: unknown,
    auth: AuthContext
  ) => AdapterResponse<StoredI18nOverrideBundle>;
  getBundles: (
    query: {
      tenantId: string;
      locale?: string;
      bundleId?: string;
      simulateUpstreamOutage?: boolean;
    },
    auth: AuthContext
  ) => AdapterResponse<{
    bundles: readonly StoredI18nOverrideBundle[];
    total: number;
  }>;
  setUpstreamHealthy: (healthy: boolean) => void;
  getEmittedEvents: () => readonly CloudEventEnvelope[];
  resetStore: () => void;
}

export const createI18nComplianceAdapter = (
  options: I18nComplianceAdapterOptions = {}
): I18nComplianceAdapter => {
  let upstreamHealthy = options.upstreamHealthy ?? true;
  const clock = options.clock ?? (() => new Date());

  const bundlesById = new Map<string, StoredI18nOverrideBundle>();
  const tenantLocaleIndex = new Map<string, string>();
  const idempotencyStore = new Map<string, IdempotencyRecord>();
  const emittedEvents: CloudEventEnvelope[] = [];

  const emitCloudEvent = (
    bundle: StoredI18nOverrideBundle,
    degraded: boolean,
    fallbackReason?: string
  ): CloudEventEnvelope => {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      source: ROUTE_PATH,
      type: CLOUD_EVENT_TYPE,
      subject: `${bundle.tenantId}/${bundle.locale}/${bundle.bundleId}`,
      time: clock().toISOString(),
      datacontenttype: "application/json",
      data: {
        entity: ENTITY_NAME,
        tenantId: bundle.tenantId,
        actorId: bundle.actorId,
        bundleId: bundle.bundleId,
        locale: bundle.locale,
        regionCode: bundle.regionCode,
        direction: bundle.direction,
        complianceFramework: bundle.compliancePolicy.framework,
        gzippedBytes: bundle.gzippedBytes,
        slaBudgetBytes: bundle.slaBudgetBytes,
        degraded,
        ...(fallbackReason !== undefined ? { fallbackReason } : {}),
      },
    };
    emittedEvents.push(event);
    if (options.onEvent !== undefined) {
      options.onEvent(event);
    }
    return event;
  };

  const publishBundle = (
    payload: unknown,
    auth: AuthContext
  ): AdapterResponse<StoredI18nOverrideBundle> => {
    const startMs = performance.now();

    const validation = validateCoreUniquePayload(payload);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message:
          "Payload failed Core-Unique (internal.core.v1) schema validation",
        details: { errors: validation.errors },
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const valid = validation.value;

    // [SES-1] ReBAC tenant isolation & IDOR 403 denial
    if (auth.tenantId !== valid.tenantId) {
      return {
        ok: false,
        status: 403,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" in tenant "${auth.tenantId}" cannot publish bundles for tenant "${valid.tenantId}"`,
        details: {
          authenticatedTenantId: auth.tenantId,
          requestedTenantId: valid.tenantId,
        },
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    // [SES-2] Degraded fallback mode when upstream localization service is unavailable
    if (!upstreamHealthy || valid.simulateUpstreamOutage === true) {
      const fallbackReason = "UPSTREAM_LOCALIZATION_UNAVAILABLE";
      const fallbackBundle = buildFallbackEnUsBundle(
        valid.tenantId,
        valid.actorId,
        clock().toISOString()
      );
      const event = emitCloudEvent(fallbackBundle, true, fallbackReason);
      return {
        ok: true,
        status: 200,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        degraded: true,
        fallbackReason,
        fallbackLocale: DEFAULT_FALLBACK_LOCALE,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
        data: fallbackBundle,
        event,
      };
    }

    // Idempotency replay & 409 conflict detection
    const idempotencyScopeKey = `${valid.tenantId}::${valid.idempotencyKey}`;
    const requestHash = computeCanonicalRequestHash(valid);
    const existingRecord = idempotencyStore.get(idempotencyScopeKey);

    if (existingRecord !== undefined) {
      if (existingRecord.requestHash !== requestHash) {
        return {
          ok: false,
          status: 409,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: ENTITY_NAME,
          errorCode: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${valid.idempotencyKey}" was already used with a different payload`,
          details: {
            idempotencyKey: valid.idempotencyKey,
            existingBundleId: existingRecord.bundle.bundleId,
          },
          latencyMs: Number((performance.now() - startMs).toFixed(3)),
        };
      }

      return {
        ok: true,
        status: 200,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        degraded: false,
        replayed: true,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
        data: existingRecord.bundle,
      };
    }

    // Compile ICU messages & enforce < 15KB gzipped SLA
    const compiled = compileIcuBundle({
      locale: valid.locale,
      regionCode: valid.regionCode,
      messages: valid.messages,
      compliancePack: valid.compliancePack,
    });

    if (!compiled.ok) {
      return {
        ok: false,
        status: 422,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        errorCode: compiled.errorCode,
        message: compiled.message,
        details: compiled.details,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    const bundle: StoredI18nOverrideBundle = {
      entity: ENTITY_NAME,
      bundleId: `i18n_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: valid.tenantId,
      actorId: valid.actorId,
      locale: valid.locale,
      regionCode: valid.regionCode,
      direction: compiled.direction,
      messages: { ...valid.messages },
      compiledMessages: compiled.compiledMessages,
      extractedPlaceholders: compiled.extractedPlaceholders,
      compliancePolicy: compiled.compliancePolicy,
      uncompressedBytes: compiled.uncompressedBytes,
      gzippedBytes: compiled.gzippedBytes,
      slaBudgetBytes: compiled.slaBudgetBytes,
      bundleChecksum: compiled.bundleChecksum,
      idempotencyKey: valid.idempotencyKey,
      createdAt: clock().toISOString(),
    };

    bundlesById.set(bundle.bundleId, bundle);
    tenantLocaleIndex.set(
      `${bundle.tenantId}::${bundle.locale}`,
      bundle.bundleId
    );
    idempotencyStore.set(idempotencyScopeKey, { requestHash, bundle });

    const event = emitCloudEvent(bundle, false);

    return {
      ok: true,
      status: 201,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: ENTITY_NAME,
      degraded: false,
      replayed: false,
      latencyMs: Number((performance.now() - startMs).toFixed(3)),
      data: bundle,
      event,
    };
  };

  const getBundles = (
    query: {
      tenantId: string;
      locale?: string;
      bundleId?: string;
      simulateUpstreamOutage?: boolean;
    },
    auth: AuthContext
  ): AdapterResponse<{
    bundles: readonly StoredI18nOverrideBundle[];
    total: number;
  }> => {
    const startMs = performance.now();

    if (!TENANT_ID_PATTERN.test(query.tenantId)) {
      return {
        ok: false,
        status: 400,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message: "tenantId query parameter is required and must be valid",
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    // [SES-1] ReBAC tenant isolation & IDOR 403 denial
    if (auth.tenantId !== query.tenantId) {
      return {
        ok: false,
        status: 403,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" in tenant "${auth.tenantId}" cannot read bundles for tenant "${query.tenantId}"`,
        details: {
          authenticatedTenantId: auth.tenantId,
          requestedTenantId: query.tenantId,
        },
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
      };
    }

    // [SES-2] Degraded fallback mode
    if (!upstreamHealthy || query.simulateUpstreamOutage === true) {
      const fallbackReason = "UPSTREAM_LOCALIZATION_UNAVAILABLE";
      const fallbackBundle = buildFallbackEnUsBundle(
        query.tenantId,
        auth.actorId,
        clock().toISOString()
      );
      return {
        ok: true,
        status: 200,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        degraded: true,
        fallbackReason,
        fallbackLocale: DEFAULT_FALLBACK_LOCALE,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
        data: {
          bundles: [fallbackBundle],
          total: 1,
        },
      };
    }

    if (query.bundleId !== undefined && query.bundleId.length > 0) {
      const found = bundlesById.get(query.bundleId);
      if (found === undefined) {
        return {
          ok: false,
          status: 404,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: ENTITY_NAME,
          errorCode: "BUNDLE_NOT_FOUND",
          message: `Bundle "${query.bundleId}" was not found`,
          latencyMs: Number((performance.now() - startMs).toFixed(3)),
        };
      }
      if (found.tenantId !== auth.tenantId) {
        return {
          ok: false,
          status: 403,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: ENTITY_NAME,
          errorCode: "TENANT_ACCESS_DENIED",
          message: `Bundle "${query.bundleId}" belongs to a different tenant`,
          latencyMs: Number((performance.now() - startMs).toFixed(3)),
        };
      }
      return {
        ok: true,
        status: 200,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        degraded: false,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
        data: {
          bundles: [found],
          total: 1,
        },
      };
    }

    if (query.locale !== undefined && query.locale.length > 0) {
      const id = tenantLocaleIndex.get(`${query.tenantId}::${query.locale}`);
      const matched = id !== undefined ? bundlesById.get(id) : undefined;
      const list = matched !== undefined ? [matched] : [];
      return {
        ok: true,
        status: 200,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: ENTITY_NAME,
        degraded: false,
        latencyMs: Number((performance.now() - startMs).toFixed(3)),
        data: {
          bundles: list,
          total: list.length,
        },
      };
    }

    const tenantBundles: StoredI18nOverrideBundle[] = [];
    for (const bundle of bundlesById.values()) {
      if (bundle.tenantId === query.tenantId) {
        tenantBundles.push(bundle);
      }
    }

    return {
      ok: true,
      status: 200,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: ENTITY_NAME,
      degraded: false,
      latencyMs: Number((performance.now() - startMs).toFixed(3)),
      data: {
        bundles: tenantBundles,
        total: tenantBundles.length,
      },
    };
  };

  const setUpstreamHealthy = (healthy: boolean): void => {
    upstreamHealthy = healthy;
  };

  const getEmittedEvents = (): readonly CloudEventEnvelope[] => {
    return [...emittedEvents];
  };

  const resetStore = (): void => {
    bundlesById.clear();
    tenantLocaleIndex.clear();
    idempotencyStore.clear();
    emittedEvents.length = 0;
    upstreamHealthy = options.upstreamHealthy ?? true;
  };

  return {
    publishBundle,
    getBundles,
    setUpstreamHealthy,
    getEmittedEvents,
    resetStore,
  };
};

export const defaultI18nComplianceAdapter = createI18nComplianceAdapter();

const extractAuthFromRequest = (request: Request): AuthContext => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "anonymous";
  const rolesHeader = request.headers.get("x-actor-roles")?.trim() ?? "";
  const roles =
    rolesHeader.length > 0
      ? rolesHeader
          .split(",")
          .map((role) => role.trim())
          .filter((role) => role.length > 0)
      : undefined;

  return { tenantId, actorId, roles };
};

const toJsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-core-schema": CORE_UNIQUE_SCHEMA_VERSION,
      "x-feature-id": FEATURE_ID,
    },
  });
};

export const handleFullI18nRtlRegionalCompliancePackLoader = async (
  request: Request,
  adapter: I18nComplianceAdapter = defaultI18nComplianceAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const auth = extractAuthFromRequest(request);
  const tenantId = url.searchParams.get("tenantId") ?? auth.tenantId;
  const locale = url.searchParams.get("locale") ?? undefined;
  const bundleId = url.searchParams.get("bundleId") ?? undefined;
  const simulateOutage =
    url.searchParams.get("simulateUpstreamOutage") === "true" ||
    request.headers.get("x-simulate-upstream-outage") === "true";

  const result = adapter.getBundles(
    {
      tenantId,
      locale,
      bundleId,
      simulateUpstreamOutage: simulateOutage,
    },
    auth
  );

  return toJsonResponse(result, result.status);
};

export const handleFullI18nRtlRegionalCompliancePackAction = async (
  request: Request,
  adapter: I18nComplianceAdapter = defaultI18nComplianceAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    const methodError: AdapterErrorResponse = {
      ok: false,
      status: 405,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: ENTITY_NAME,
      errorCode: "METHOD_NOT_ALLOWED",
      message: `Method ${request.method} is not allowed; use POST`,
      latencyMs: 0,
    };
    return toJsonResponse(methodError, 405);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    const jsonError: AdapterErrorResponse = {
      ok: false,
      status: 400,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: ENTITY_NAME,
      errorCode: "INVALID_JSON",
      message: "Request body must be valid JSON",
      latencyMs: 0,
    };
    return toJsonResponse(jsonError, 400);
  }

  const auth = extractAuthFromRequest(request);
  const headerOutage =
    request.headers.get("x-simulate-upstream-outage") === "true";

  const enrichedBody =
    headerOutage && isPlainRecord(parsedBody)
      ? { ...parsedBody, simulateUpstreamOutage: true }
      : parsedBody;

  const result = adapter.publishBundle(enrichedBody, auth);
  return toJsonResponse(result, result.status);
};

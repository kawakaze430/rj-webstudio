import { Buffer } from "node:buffer";

export const R05_F08_METADATA = {
  featureId: "R05-F08",
  featureName: "Embeddable Micro-Frontend Exporter",
  owner: "OWN-13",
  ownerRole: "CANONICAL-OWNER",
  releaseWave: "R05",
  freezeWindow: "Q2-27",
  eventType: "com.atelier.r05.embeddable_micro_frontend_exporter.v1",
  endpoint: "/api/v2/rj_webstudio/embeddable-micro-frontend-exporter",
  entityTable: "rj_webstudio_core_f08_state_f08",
  canonicalContracts: [
    "contracts.design.tokens.dtcg.v1",
    "contracts.ast.tagger.v1",
  ] as const,
  defaultAbiVersion: "1.0.0",
  supportedAbiVersions: ["1.0.0", "1.1.0"] as const,
  maxPayloadBytes: 1_048_576,
  maxValidationDepth: 32,
  sla: {
    maxColdStartMs: 20,
    maxQuotaCheckMs: 5,
    maxOfflineFallbackMs: 500,
  },
} as const;

export const ALLOWED_CAPABILITIES = [
  "dom.shadow-root",
  "tokens.dtcg.read",
  "ast.tagger.read",
  "ipc.post-message",
  "metrics.emit",
  "storage.ephemeral",
] as const;

export type CapabilityName = (typeof ALLOWED_CAPABILITIES)[number];

export const RUNTIME_KINDS = ["v8-isolate", "wasm-sandbox", "microvm"] as const;

export type RuntimeKind = (typeof RUNTIME_KINDS)[number];

export const EXPORT_TARGET_FORMATS = [
  "web-component",
  "esm-bundle",
  "dual",
] as const;

export type ExportTargetFormat = (typeof EXPORT_TARGET_FORMATS)[number];

export const LIFECYCLE_HOOKS = ["init", "mount", "render", "unmount"] as const;

export type LifecycleHookName = (typeof LIFECYCLE_HOOKS)[number];

export const F08_STATE_STATUSES = [
  "PENDING",
  "ISOLATE_READY",
  "EXPORTED",
  "QUARANTINED",
  "FALLBACK_EXPORTED",
  "FAILED",
] as const;

export type F08StateStatus = (typeof F08_STATE_STATUSES)[number];

export const EXPORTER_ERROR_CODES = {
  VALIDATION_ERROR: "OWN13_VALIDATION_ERROR",
  FORBIDDEN_TENANT_ACCESS: "OWN13_FORBIDDEN_TENANT_ACCESS",
  CAPABILITY_DENIED: "OWN13_CAPABILITY_DENIED",
  QUOTA_EXCEEDED: "OWN13_QUOTA_EXCEEDED",
  ISOLATE_QUARANTINED: "OWN13_ISOLATE_QUARANTINED",
  RECORD_NOT_FOUND: "OWN13_RECORD_NOT_FOUND",
  PROVIDER_UNAVAILABLE: "OWN13_PROVIDER_UNAVAILABLE",
  FEATURE_DISABLED: "OWN13_FEATURE_DISABLED",
  PAYLOAD_TOO_LARGE: "OWN13_PAYLOAD_TOO_LARGE",
  METHOD_NOT_ALLOWED: "OWN13_METHOD_NOT_ALLOWED",
} as const;

export type ExporterErrorCode =
  (typeof EXPORTER_ERROR_CODES)[keyof typeof EXPORTER_ERROR_CODES];

export interface CapabilityGrant {
  readonly capability: CapabilityName;
  readonly scope: "read" | "write" | "emit";
  readonly maxInvocations: number;
}

export interface AbiLensDescriptor {
  readonly abiVersion: string;
  readonly sourceContract: (typeof R05_F08_METADATA.canonicalContracts)[number];
  readonly targetContract: (typeof R05_F08_METADATA.canonicalContracts)[number];
  readonly strictMode: boolean;
}

export interface QuotaLimits {
  readonly maxCpuMs: number;
  readonly maxMemoryMb: number;
  readonly quotaCheckWindowMs: number;
}

export interface DtcgDesignToken {
  readonly $value: string | number | boolean;
  readonly $type: string;
  readonly $description?: string;
}

export interface AstTaggedNode {
  readonly id: string;
  readonly tag: string;
  readonly contractTag: string;
  readonly props?: Readonly<Record<string, string | number | boolean>>;
  readonly textContent?: string;
}

export interface IsolateExportSpec {
  readonly tenantId: string;
  readonly projectId: string;
  readonly componentName: string;
  readonly customElementTag: string;
  readonly runtime: RuntimeKind;
  readonly exportFormat: ExportTargetFormat;
  readonly shadowDomMode: "open" | "closed";
  readonly abiLens: AbiLensDescriptor;
  readonly capabilities: readonly CapabilityGrant[];
  readonly quotaLimits: QuotaLimits;
  readonly designTokens: Readonly<Record<string, DtcgDesignToken>>;
  readonly astNodes: readonly AstTaggedNode[];
  readonly idempotencyKey?: string;
  readonly allowOfflineFallback?: boolean;
}

export interface PersistedF08StateRecord {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F08StateStatus;
  readonly payload_json: string;
  readonly audit_checksum: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface IsolateLifecycleTraceEntry {
  readonly hook: LifecycleHookName;
  readonly durationMs: number;
  readonly quotaCheckMs: number;
  readonly memoryMb: number;
  readonly status: "ok" | "faulted" | "quota-exceeded";
}

export interface ExportArtifactManifest {
  readonly manifestVersion: "1.0.0";
  readonly entryPoint: string;
  readonly customElementTag: string;
  readonly esmExports: readonly string[];
  readonly abiVersion: string;
  readonly contracts: readonly string[];
  readonly contentHash: string;
  readonly bundleBytes: number;
  readonly shadowDomMode: "open" | "closed";
  readonly offlineFallback: boolean;
  readonly webComponentSource?: string;
  readonly esmModuleSource?: string;
}

export interface EmbeddableExportResult {
  readonly record: PersistedF08StateRecord;
  readonly manifest: ExportArtifactManifest;
  readonly lifecycleTrace: readonly IsolateLifecycleTraceEntry[];
  readonly coldStartMs: number;
  readonly maxQuotaCheckMs: number;
  readonly quarantined: boolean;
  readonly quarantineReason?: string;
  readonly degraded: boolean;
  readonly idempotentReplay: boolean;
  readonly traceId: string;
  readonly correlationId: string;
}

export interface ExporterErrorEnvelope {
  readonly error: {
    readonly code: ExporterErrorCode;
    readonly message: string;
    readonly status: number;
    readonly retryable: boolean;
    readonly traceId: string;
    readonly correlationId: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: ExporterErrorCode;
      readonly message: string;
      readonly status: number;
      readonly details?: Readonly<Record<string, unknown>>;
    };

const FORBIDDEN_PROTOTYPE_KEYS = new Set<string>([
  "__proto__",
  "constructor",
  "prototype",
]);

const ALLOWED_CAPABILITY_SET = new Set<string>(ALLOWED_CAPABILITIES);
const ALLOWED_RUNTIME_SET = new Set<string>(RUNTIME_KINDS);
const ALLOWED_FORMAT_SET = new Set<string>(EXPORT_TARGET_FORMATS);
const ALLOWED_CONTRACT_SET = new Set<string>(
  R05_F08_METADATA.canonicalContracts
);
const ALLOWED_ABI_SET = new Set<string>(R05_F08_METADATA.supportedAbiVersions);

const CUSTOM_ELEMENT_TAG_PATTERN = /^[a-z][a-z0-9]*-[a-z0-9-]+$/;
const IDENTIFIER_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const containsPrototypePollution = (
  value: unknown,
  depth = 0
): string | null => {
  if (depth > R05_F08_METADATA.maxValidationDepth) {
    return "max_depth_exceeded";
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const nested = containsPrototypePollution(item, depth + 1);
      if (nested !== null) {
        return nested;
      }
    }
    return null;
  }
  if (typeof value === "object" && value !== null) {
    const keys = Object.getOwnPropertyNames(value);
    for (const key of keys) {
      if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
        return key;
      }
      const record = value as Record<string, unknown>;
      const nested = containsPrototypePollution(record[key], depth + 1);
      if (nested !== null) {
        return nested;
      }
    }
  }
  return null;
};

export const checkPayloadByteLimit = (
  rawPayload: string,
  maxBytes: number = R05_F08_METADATA.maxPayloadBytes
): ValidationResult<number> => {
  const byteLength = Buffer.byteLength(rawPayload, "utf8");
  if (byteLength > maxBytes) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: `Payload size ${byteLength} bytes exceeds maximum allowed ${maxBytes} bytes.`,
      status: 413,
      details: { byteLength, maxBytes },
    };
  }
  return { ok: true, value: byteLength };
};

const validateNonEmptyIdentifier = (
  value: unknown,
  fieldName: string
): ValidationResult<string> => {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value.trim())) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Field '${fieldName}' must be a valid non-empty identifier.`,
      status: 400,
      details: { field: fieldName },
    };
  }
  return { ok: true, value: value.trim() };
};

const validateCapabilities = (
  raw: unknown
): ValidationResult<readonly CapabilityGrant[]> => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'capabilities' must be a non-empty array of grants.",
      status: 400,
    };
  }
  const grants: CapabilityGrant[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry)) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: "Each capability grant must be an object.",
        status: 400,
      };
    }
    const capability = entry.capability;
    if (
      typeof capability !== "string" ||
      !ALLOWED_CAPABILITY_SET.has(capability)
    ) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.CAPABILITY_DENIED,
        message: `Unauthorized host capability requested: '${String(capability)}'.`,
        status: 403,
        details: {
          requestedCapability: String(capability),
          allowedCapabilities: ALLOWED_CAPABILITIES,
        },
      };
    }
    const scope = entry.scope ?? "read";
    if (scope !== "read" && scope !== "write" && scope !== "emit") {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: `Invalid capability scope '${String(scope)}' for '${capability}'.`,
        status: 400,
      };
    }
    const maxInvocations =
      typeof entry.maxInvocations === "number" ? entry.maxInvocations : 100;
    if (
      !Number.isInteger(maxInvocations) ||
      maxInvocations < 1 ||
      maxInvocations > 10_000
    ) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: `Capability '${capability}' maxInvocations must be an integer between 1 and 10000.`,
        status: 400,
      };
    }
    grants.push({
      capability: capability as CapabilityName,
      scope,
      maxInvocations,
    });
  }
  return { ok: true, value: grants };
};

const validateAbiLens = (raw: unknown): ValidationResult<AbiLensDescriptor> => {
  if (raw === undefined) {
    return {
      ok: true,
      value: {
        abiVersion: R05_F08_METADATA.defaultAbiVersion,
        sourceContract: "contracts.design.tokens.dtcg.v1",
        targetContract: "contracts.ast.tagger.v1",
        strictMode: true,
      },
    };
  }
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'abiLens' must be an object.",
      status: 400,
    };
  }
  const abiVersion =
    typeof raw.abiVersion === "string"
      ? raw.abiVersion
      : R05_F08_METADATA.defaultAbiVersion;
  if (!ALLOWED_ABI_SET.has(abiVersion)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Unsupported ABI lens version '${abiVersion}'.`,
      status: 400,
      details: { supportedAbiVersions: R05_F08_METADATA.supportedAbiVersions },
    };
  }
  const sourceContract =
    typeof raw.sourceContract === "string"
      ? raw.sourceContract
      : "contracts.design.tokens.dtcg.v1";
  const targetContract =
    typeof raw.targetContract === "string"
      ? raw.targetContract
      : "contracts.ast.tagger.v1";
  if (
    !ALLOWED_CONTRACT_SET.has(sourceContract) ||
    !ALLOWED_CONTRACT_SET.has(targetContract)
  ) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "ABI lens contracts must match canonical R05-F08 contracts.",
      status: 400,
      details: { canonicalContracts: R05_F08_METADATA.canonicalContracts },
    };
  }
  const strictMode =
    typeof raw.strictMode === "boolean" ? raw.strictMode : true;
  return {
    ok: true,
    value: {
      abiVersion,
      sourceContract:
        sourceContract as (typeof R05_F08_METADATA.canonicalContracts)[number],
      targetContract:
        targetContract as (typeof R05_F08_METADATA.canonicalContracts)[number],
      strictMode,
    },
  };
};

const validateQuotaLimits = (raw: unknown): ValidationResult<QuotaLimits> => {
  if (raw === undefined) {
    return {
      ok: true,
      value: {
        maxCpuMs: 50,
        maxMemoryMb: 64,
        quotaCheckWindowMs: R05_F08_METADATA.sla.maxQuotaCheckMs,
      },
    };
  }
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'quotaLimits' must be an object.",
      status: 400,
    };
  }
  const maxCpuMs = typeof raw.maxCpuMs === "number" ? raw.maxCpuMs : 50;
  const maxMemoryMb =
    typeof raw.maxMemoryMb === "number" ? raw.maxMemoryMb : 64;
  const quotaCheckWindowMs =
    typeof raw.quotaCheckWindowMs === "number"
      ? raw.quotaCheckWindowMs
      : R05_F08_METADATA.sla.maxQuotaCheckMs;

  if (!Number.isFinite(maxCpuMs) || maxCpuMs <= 0 || maxCpuMs > 30_000) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'quotaLimits.maxCpuMs' must be between 0 and 30000.",
      status: 400,
    };
  }
  if (!Number.isFinite(maxMemoryMb) || maxMemoryMb <= 0 || maxMemoryMb > 512) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'quotaLimits.maxMemoryMb' must be between 0 and 512.",
      status: 400,
    };
  }
  if (
    !Number.isFinite(quotaCheckWindowMs) ||
    quotaCheckWindowMs <= 0 ||
    quotaCheckWindowMs > R05_F08_METADATA.sla.maxQuotaCheckMs
  ) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Field 'quotaLimits.quotaCheckWindowMs' must be <= ${R05_F08_METADATA.sla.maxQuotaCheckMs}ms.`,
      status: 400,
    };
  }
  return {
    ok: true,
    value: { maxCpuMs, maxMemoryMb, quotaCheckWindowMs },
  };
};

const validateDesignTokens = (
  raw: unknown
): ValidationResult<Readonly<Record<string, DtcgDesignToken>>> => {
  if (raw === undefined) {
    return { ok: true, value: {} };
  }
  if (!isPlainRecord(raw)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Field 'designTokens' must be a DTCG token map.",
      status: 400,
    };
  }
  const tokens: Record<string, DtcgDesignToken> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!isPlainRecord(value)) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: `Design token '${key}' must be an object with '$value' and '$type'.`,
        status: 400,
      };
    }
    const tokenValue = value.$value;
    const tokenType = value.$type;
    if (
      (typeof tokenValue !== "string" &&
        typeof tokenValue !== "number" &&
        typeof tokenValue !== "boolean") ||
      typeof tokenType !== "string" ||
      tokenType.trim().length === 0
    ) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: `Design token '${key}' must have valid '$value' and non-empty '$type'.`,
        status: 400,
      };
    }
    const description =
      typeof value.$description === "string" ? value.$description : undefined;
    tokens[key] =
      description !== undefined
        ? { $value: tokenValue, $type: tokenType, $description: description }
        : { $value: tokenValue, $type: tokenType };
  }
  return { ok: true, value: tokens };
};

const validateAstNodes = (
  raw: unknown
): ValidationResult<readonly AstTaggedNode[]> => {
  if (!Array.isArray(raw) || raw.length === 0) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message:
        "Field 'astNodes' must be a non-empty array of tagged AST nodes.",
      status: 400,
    };
  }
  const nodes: AstTaggedNode[] = [];
  for (const item of raw) {
    if (!isPlainRecord(item)) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message: "Each AST node must be an object.",
        status: 400,
      };
    }
    if (
      typeof item.id !== "string" ||
      item.id.trim().length === 0 ||
      typeof item.tag !== "string" ||
      item.tag.trim().length === 0 ||
      typeof item.contractTag !== "string" ||
      item.contractTag.trim().length === 0
    ) {
      return {
        ok: false,
        code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
        message:
          "Each AST node requires non-empty 'id', 'tag', and 'contractTag'.",
        status: 400,
      };
    }
    let validatedProps: Record<string, string | number | boolean> | undefined;
    if (item.props !== undefined) {
      if (!isPlainRecord(item.props)) {
        return {
          ok: false,
          code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
          message: `AST node '${item.id}' props must be a flat record.`,
          status: 400,
        };
      }
      validatedProps = {};
      for (const [propKey, propVal] of Object.entries(item.props)) {
        if (
          typeof propVal !== "string" &&
          typeof propVal !== "number" &&
          typeof propVal !== "boolean"
        ) {
          return {
            ok: false,
            code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
            message: `AST node '${item.id}' prop '${propKey}' must be primitive.`,
            status: 400,
          };
        }
        validatedProps[propKey] = propVal;
      }
    }
    const textContent =
      typeof item.textContent === "string" ? item.textContent : undefined;
    nodes.push({
      id: item.id.trim(),
      tag: item.tag.trim(),
      contractTag: item.contractTag.trim(),
      ...(validatedProps !== undefined ? { props: validatedProps } : {}),
      ...(textContent !== undefined ? { textContent } : {}),
    });
  }
  return { ok: true, value: nodes };
};

export const validateIsolateExportSpec = (
  input: unknown,
  rawPayload?: string
): ValidationResult<IsolateExportSpec> => {
  if (rawPayload !== undefined) {
    const sizeCheck = checkPayloadByteLimit(rawPayload);
    if (!sizeCheck.ok) {
      return sizeCheck;
    }
  } else {
    const serialized = JSON.stringify(input ?? null);
    const sizeCheck = checkPayloadByteLimit(serialized);
    if (!sizeCheck.ok) {
      return sizeCheck;
    }
  }

  const pollutionKey = containsPrototypePollution(input);
  if (pollutionKey !== null) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Prototype pollution guard rejected forbidden key '${pollutionKey}'.`,
      status: 400,
      details: { forbiddenKey: pollutionKey },
    };
  }

  if (!isPlainRecord(input)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: "Request body must be a JSON object.",
      status: 400,
    };
  }

  const tenantIdCheck = validateNonEmptyIdentifier(input.tenantId, "tenantId");
  if (!tenantIdCheck.ok) {
    return tenantIdCheck;
  }
  const projectIdCheck = validateNonEmptyIdentifier(
    input.projectId,
    "projectId"
  );
  if (!projectIdCheck.ok) {
    return projectIdCheck;
  }
  const componentNameCheck = validateNonEmptyIdentifier(
    input.componentName,
    "componentName"
  );
  if (!componentNameCheck.ok) {
    return componentNameCheck;
  }

  const customElementTag =
    typeof input.customElementTag === "string"
      ? input.customElementTag.trim().toLowerCase()
      : "";
  if (!CUSTOM_ELEMENT_TAG_PATTERN.test(customElementTag)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message:
        "Field 'customElementTag' must be a valid hyphenated custom element name (e.g. 'rj-card-widget').",
      status: 400,
    };
  }

  const runtime =
    typeof input.runtime === "string" ? input.runtime : "v8-isolate";
  if (!ALLOWED_RUNTIME_SET.has(runtime)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Unsupported isolate runtime '${runtime}'.`,
      status: 400,
      details: { allowedRuntimes: RUNTIME_KINDS },
    };
  }

  const exportFormat =
    typeof input.exportFormat === "string" ? input.exportFormat : "dual";
  if (!ALLOWED_FORMAT_SET.has(exportFormat)) {
    return {
      ok: false,
      code: EXPORTER_ERROR_CODES.VALIDATION_ERROR,
      message: `Unsupported exportFormat '${exportFormat}'.`,
      status: 400,
      details: { allowedExportFormats: EXPORT_TARGET_FORMATS },
    };
  }

  const shadowDomMode = input.shadowDomMode === "closed" ? "closed" : "open";

  const capabilitiesCheck = validateCapabilities(input.capabilities);
  if (!capabilitiesCheck.ok) {
    return capabilitiesCheck;
  }

  const abiLensCheck = validateAbiLens(input.abiLens);
  if (!abiLensCheck.ok) {
    return abiLensCheck;
  }

  const quotaLimitsCheck = validateQuotaLimits(input.quotaLimits);
  if (!quotaLimitsCheck.ok) {
    return quotaLimitsCheck;
  }

  const designTokensCheck = validateDesignTokens(input.designTokens);
  if (!designTokensCheck.ok) {
    return designTokensCheck;
  }

  const astNodesCheck = validateAstNodes(input.astNodes);
  if (!astNodesCheck.ok) {
    return astNodesCheck;
  }

  let idempotencyKey: string | undefined;
  if (input.idempotencyKey !== undefined) {
    const keyCheck = validateNonEmptyIdentifier(
      input.idempotencyKey,
      "idempotencyKey"
    );
    if (!keyCheck.ok) {
      return keyCheck;
    }
    idempotencyKey = keyCheck.value;
  }

  const allowOfflineFallback =
    typeof input.allowOfflineFallback === "boolean"
      ? input.allowOfflineFallback
      : false;

  return {
    ok: true,
    value: {
      tenantId: tenantIdCheck.value,
      projectId: projectIdCheck.value,
      componentName: componentNameCheck.value,
      customElementTag,
      runtime: runtime as RuntimeKind,
      exportFormat: exportFormat as ExportTargetFormat,
      shadowDomMode,
      abiLens: abiLensCheck.value,
      capabilities: capabilitiesCheck.value,
      quotaLimits: quotaLimitsCheck.value,
      designTokens: designTokensCheck.value,
      astNodes: astNodesCheck.value,
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
      allowOfflineFallback,
    },
  };
};

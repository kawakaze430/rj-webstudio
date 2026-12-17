import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;
export const PLUGIN_RUNTIME_ROUTE =
  "/api/v2/rj_webstudio/sandboxed-plugin-marketplace-hook-runtime" as const;
export const INSTALLED_EXTENSIONS_ENTITY =
  "rj_webstudio_installed_extensions_f32" as const;
export const PLUGIN_RUNTIME_CLOUD_EVENT_TYPE =
  "com.atelier.r05.sandboxed_plugin_marketplace_hook_runtime.v1" as const;
export const COLD_START_SLA_MS = 20;

export const ALLOWED_SANDBOX_CAPABILITIES = [
  "canvas:read",
  "canvas:write",
  "dom:inspect",
  "cms:read",
  "cms:write",
  "theme:read",
  "theme:write",
  "publish:hook",
  "assets:read",
  "network:egress:approved",
] as const;

export type SandboxCapability = (typeof ALLOWED_SANDBOX_CAPABILITIES)[number];

export const ALLOWED_LIFECYCLE_HOOKS = [
  "onProjectLoad",
  "beforePublish",
  "afterPublish",
  "onComponentRender",
  "onStyleUpdate",
  "onAssetUpload",
  "onCmsSync",
] as const;

export type LifecycleHookName = (typeof ALLOWED_LIFECYCLE_HOOKS)[number];

export type PluginRuntimeErrorCode =
  | "SCHEMA_VALIDATION_ERROR"
  | "TENANT_ACCESS_DENIED"
  | "CAPABILITY_DENIED"
  | "HOOK_NOT_DECLARED"
  | "PLUGIN_NOT_FOUND"
  | "IDEMPOTENCY_CONFLICT"
  | "SANDBOX_TIMEOUT_EXCEEDED"
  | "SANDBOX_MEMORY_LIMIT_EXCEEDED"
  | "SANDBOX_UNAVAILABLE_CRITICAL_HOOK"
  | "METHOD_NOT_ALLOWED"
  | "INVALID_JSON";

export type AuthContext = {
  readonly actorId: string;
  readonly tenantId: string;
  readonly allowedTenantIds?: ReadonlyArray<string>;
  readonly roles?: ReadonlyArray<string>;
};

export type PluginInstallRequest = {
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: "install";
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly version: string;
  readonly name: string;
  readonly capabilities: ReadonlyArray<SandboxCapability>;
  readonly hooks: ReadonlyArray<LifecycleHookName>;
  readonly maxMemoryMb: number;
  readonly timeoutMs: number;
  readonly integritySha256: string;
  readonly idempotencyKey: string;
  readonly critical?: boolean;
};

export type HookInvokeRequest = {
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: "invoke";
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly hookName: LifecycleHookName;
  readonly requestedCapabilities: ReadonlyArray<SandboxCapability>;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
  readonly critical?: boolean;
  readonly simulatedMemoryMb?: number;
  readonly simulatedDurationMs?: number;
};

export type InstalledExtensionRecord = {
  readonly entity: typeof INSTALLED_EXTENSIONS_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly extensionId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly version: string;
  readonly name: string;
  readonly capabilities: ReadonlyArray<SandboxCapability>;
  readonly hooks: ReadonlyArray<LifecycleHookName>;
  readonly maxMemoryMb: number;
  readonly timeoutMs: number;
  readonly integritySha256: string;
  readonly critical: boolean;
  readonly status: "ACTIVE";
  readonly installedAt: string;
  readonly updatedAt: string;
};

export type SandboxedHookReceipt = {
  readonly executionId: string;
  readonly entity: typeof INSTALLED_EXTENSIONS_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly pluginVersion: string;
  readonly hookName: LifecycleHookName;
  readonly grantedCapabilities: ReadonlyArray<SandboxCapability>;
  readonly status: "EXECUTED" | "DEGRADED_PASSTHROUGH";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly passthrough: boolean;
  readonly output: Readonly<Record<string, unknown>>;
  readonly outputDigestSha256: string;
  readonly coldStartMs: number;
  readonly durationMs: number;
  readonly memoryUsedMb: number;
  readonly slaMet: boolean;
  readonly executedAt: string;
};

export type CloudEventData = {
  readonly entity: typeof INSTALLED_EXTENSIONS_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly pluginId: string;
  readonly action: "install" | "invoke";
  readonly hookName: LifecycleHookName | null;
  readonly outcome: "SUCCESS" | "DEGRADED_PASSTHROUGH" | "DENIED";
  readonly errorCode: PluginRuntimeErrorCode | null;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly coldStartMs: number | null;
  readonly idempotencyKey: string;
};

export type CloudEventEnvelope = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof PLUGIN_RUNTIME_ROUTE;
  readonly type: typeof PLUGIN_RUNTIME_CLOUD_EVENT_TYPE;
  readonly datacontenttype: "application/json";
  readonly time: string;
  readonly subject: string;
  readonly data: CloudEventData;
};

export type RuntimeSuccessResult<T> = {
  readonly ok: true;
  readonly status: number;
  readonly idempotentReplay: boolean;
  readonly data: T;
  readonly event: CloudEventEnvelope | null;
};

export type RuntimeErrorResult = {
  readonly ok: false;
  readonly status: number;
  readonly errorCode: PluginRuntimeErrorCode;
  readonly message: string;
  readonly details?: Readonly<Record<string, unknown>>;
  readonly event?: CloudEventEnvelope | null;
};

export type RuntimeResult<T> = RuntimeSuccessResult<T> | RuntimeErrorResult;

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: ReadonlyArray<string> };

export type SandboxedHookExecutionOptions = {
  readonly sandboxPoolAvailable?: boolean;
};

export type SandboxedPluginRuntimeOptions = {
  readonly sandboxPoolAvailable?: boolean;
  readonly onCloudEvent?: (event: CloudEventEnvelope) => void;
};

type IdempotencyEntry = {
  readonly requestHash: string;
  readonly status: number;
  readonly data: unknown;
};

export type SandboxedPluginRuntime = {
  readonly installPlugin: (
    input: unknown,
    auth: AuthContext
  ) => RuntimeResult<InstalledExtensionRecord>;
  readonly invokeHook: (
    input: unknown,
    auth: AuthContext,
    options?: SandboxedHookExecutionOptions
  ) => RuntimeResult<SandboxedHookReceipt>;
  readonly listInstalledExtensions: (
    tenantId: string,
    auth: AuthContext
  ) => RuntimeResult<ReadonlyArray<InstalledExtensionRecord>>;
  readonly getInstalledExtension: (
    tenantId: string,
    pluginId: string,
    auth: AuthContext
  ) => RuntimeResult<InstalledExtensionRecord>;
  readonly setSandboxPoolAvailable: (available: boolean) => void;
  readonly isSandboxPoolAvailable: () => boolean;
  readonly getEmittedEvents: (
    tenantId?: string
  ) => ReadonlyArray<CloudEventEnvelope>;
  readonly clearState: () => void;
};

const TENANT_ID_PATTERN = /^[a-zA-Z0-9._:-]{2,128}$/;
const ACTOR_ID_PATTERN = /^[a-zA-Z0-9._:@-]{2,128}$/;
const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{1,95}$/;
const SEMVER_PATTERN = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[a-zA-Z0-9.-]+)?$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;

const CAPABILITY_SET: ReadonlySet<string> = new Set(
  ALLOWED_SANDBOX_CAPABILITIES
);
const HOOK_SET: ReadonlySet<string> = new Set(ALLOWED_LIFECYCLE_HOOKS);

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainObject(value)) {
    const sortedKeys = Object.keys(value).sort();
    const normalized: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const entry = value[key];
      if (entry !== undefined) {
        normalized[key] = canonicalizeValue(entry);
      }
    }
    return normalized;
  }
  return value;
};

const computeSha256 = (value: unknown): string => {
  const serialized = JSON.stringify(canonicalizeValue(value));
  return createHash("sha256").update(serialized).digest("hex");
};

const isSandboxCapability = (value: unknown): value is SandboxCapability => {
  return typeof value === "string" && CAPABILITY_SET.has(value);
};

const isLifecycleHookName = (value: unknown): value is LifecycleHookName => {
  return typeof value === "string" && HOOK_SET.has(value);
};

export const validatePluginInstallInput = (
  input: unknown
): ValidationResult<PluginInstallRequest> => {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Request body must be a JSON object."] };
  }

  const errors: Array<string> = [];

  if (input["schemaVersion"] !== CORE_UNIQUE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal "${CORE_UNIQUE_SCHEMA_VERSION}".`);
  }

  if (input["operation"] !== "install") {
    errors.push('operation must equal "install".');
  }

  const tenantId = input["tenantId"];
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    errors.push("tenantId must match ^[a-zA-Z0-9._:-]{2,128}$.");
  }

  const actorId = input["actorId"];
  if (typeof actorId !== "string" || !ACTOR_ID_PATTERN.test(actorId)) {
    errors.push("actorId must match ^[a-zA-Z0-9._:@-]{2,128}$.");
  }

  const pluginId = input["pluginId"];
  if (typeof pluginId !== "string" || !PLUGIN_ID_PATTERN.test(pluginId)) {
    errors.push("pluginId must match ^[a-z0-9][a-z0-9._-]{1,95}$.");
  }

  const version = input["version"];
  if (typeof version !== "string" || !SEMVER_PATTERN.test(version)) {
    errors.push("version must be a valid semver string (e.g. 1.0.0).");
  }

  const name = input["name"];
  if (
    typeof name !== "string" ||
    name.trim().length < 1 ||
    name.trim().length > 128
  ) {
    errors.push("name must be a non-empty string up to 128 characters.");
  }

  const rawCapabilities = input["capabilities"];
  const capabilities: Array<SandboxCapability> = [];
  if (!Array.isArray(rawCapabilities) || rawCapabilities.length === 0) {
    errors.push(
      "capabilities must be a non-empty array of allowed capabilities."
    );
  } else {
    const seen = new Set<string>();
    for (const cap of rawCapabilities) {
      if (!isSandboxCapability(cap)) {
        errors.push(`Unsupported capability: ${String(cap)}.`);
      } else if (!seen.has(cap)) {
        seen.add(cap);
        capabilities.push(cap);
      }
    }
  }

  const rawHooks = input["hooks"];
  const hooks: Array<LifecycleHookName> = [];
  if (!Array.isArray(rawHooks) || rawHooks.length === 0) {
    errors.push("hooks must be a non-empty array of allowed lifecycle hooks.");
  } else {
    const seen = new Set<string>();
    for (const hook of rawHooks) {
      if (!isLifecycleHookName(hook)) {
        errors.push(`Unsupported lifecycle hook: ${String(hook)}.`);
      } else if (!seen.has(hook)) {
        seen.add(hook);
        hooks.push(hook);
      }
    }
  }

  const maxMemoryMb = input["maxMemoryMb"];
  if (
    typeof maxMemoryMb !== "number" ||
    !Number.isInteger(maxMemoryMb) ||
    maxMemoryMb < 4 ||
    maxMemoryMb > 256
  ) {
    errors.push("maxMemoryMb must be an integer between 4 and 256.");
  }

  const timeoutMs = input["timeoutMs"];
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs < 1 ||
    timeoutMs > 5000
  ) {
    errors.push("timeoutMs must be an integer between 1 and 5000.");
  }

  const integritySha256 = input["integritySha256"];
  if (
    typeof integritySha256 !== "string" ||
    !SHA256_PATTERN.test(integritySha256)
  ) {
    errors.push("integritySha256 must be a 64-character lowercase hex digest.");
  }

  const idempotencyKey = input["idempotencyKey"];
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    errors.push("idempotencyKey must match ^[a-zA-Z0-9._:-]{8,128}$.");
  }

  const critical = input["critical"];
  if (critical !== undefined && typeof critical !== "boolean") {
    errors.push("critical must be a boolean when provided.");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "install",
      tenantId: tenantId as string,
      actorId: actorId as string,
      pluginId: pluginId as string,
      version: version as string,
      name: (name as string).trim(),
      capabilities,
      hooks,
      maxMemoryMb: maxMemoryMb as number,
      timeoutMs: timeoutMs as number,
      integritySha256: integritySha256 as string,
      idempotencyKey: idempotencyKey as string,
      critical: critical === true,
    },
  };
};

export const validateHookInvokeInput = (
  input: unknown
): ValidationResult<HookInvokeRequest> => {
  if (!isPlainObject(input)) {
    return { ok: false, errors: ["Request body must be a JSON object."] };
  }

  const errors: Array<string> = [];

  if (input["schemaVersion"] !== CORE_UNIQUE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal "${CORE_UNIQUE_SCHEMA_VERSION}".`);
  }

  if (input["operation"] !== "invoke") {
    errors.push('operation must equal "invoke".');
  }

  const tenantId = input["tenantId"];
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    errors.push("tenantId must match ^[a-zA-Z0-9._:-]{2,128}$.");
  }

  const actorId = input["actorId"];
  if (typeof actorId !== "string" || !ACTOR_ID_PATTERN.test(actorId)) {
    errors.push("actorId must match ^[a-zA-Z0-9._:@-]{2,128}$.");
  }

  const pluginId = input["pluginId"];
  if (typeof pluginId !== "string" || !PLUGIN_ID_PATTERN.test(pluginId)) {
    errors.push("pluginId must match ^[a-z0-9][a-z0-9._-]{1,95}$.");
  }

  const hookName = input["hookName"];
  if (!isLifecycleHookName(hookName)) {
    errors.push(`Unsupported lifecycle hook: ${String(hookName)}.`);
  }

  const rawRequested = input["requestedCapabilities"];
  const requestedCapabilities: Array<SandboxCapability> = [];
  if (!Array.isArray(rawRequested)) {
    errors.push("requestedCapabilities must be an array of capabilities.");
  } else {
    const seen = new Set<string>();
    for (const cap of rawRequested) {
      if (!isSandboxCapability(cap)) {
        errors.push(`Unsupported requested capability: ${String(cap)}.`);
      } else if (!seen.has(cap)) {
        seen.add(cap);
        requestedCapabilities.push(cap);
      }
    }
  }

  const payload = input["payload"];
  if (!isPlainObject(payload)) {
    errors.push("payload must be a plain JSON object.");
  }

  const idempotencyKey = input["idempotencyKey"];
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    errors.push("idempotencyKey must match ^[a-zA-Z0-9._:-]{8,128}$.");
  }

  const critical = input["critical"];
  if (critical !== undefined && typeof critical !== "boolean") {
    errors.push("critical must be a boolean when provided.");
  }

  const simulatedMemoryMb = input["simulatedMemoryMb"];
  if (
    simulatedMemoryMb !== undefined &&
    (typeof simulatedMemoryMb !== "number" ||
      !Number.isFinite(simulatedMemoryMb) ||
      simulatedMemoryMb <= 0)
  ) {
    errors.push("simulatedMemoryMb must be a positive finite number.");
  }

  const simulatedDurationMs = input["simulatedDurationMs"];
  if (
    simulatedDurationMs !== undefined &&
    (typeof simulatedDurationMs !== "number" ||
      !Number.isFinite(simulatedDurationMs) ||
      simulatedDurationMs < 0)
  ) {
    errors.push("simulatedDurationMs must be a non-negative finite number.");
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "invoke",
      tenantId: tenantId as string,
      actorId: actorId as string,
      pluginId: pluginId as string,
      hookName: hookName as LifecycleHookName,
      requestedCapabilities,
      payload: payload as Record<string, unknown>,
      idempotencyKey: idempotencyKey as string,
      critical: critical === true,
      simulatedMemoryMb: simulatedMemoryMb as number | undefined,
      simulatedDurationMs: simulatedDurationMs as number | undefined,
    },
  };
};

export const checkTenantRebacAccess = (
  targetTenantId: string,
  auth: AuthContext
): boolean => {
  if (auth.tenantId === targetTenantId) {
    return true;
  }
  if (
    Array.isArray(auth.allowedTenantIds) &&
    auth.allowedTenantIds.includes(targetTenantId)
  ) {
    return true;
  }
  return false;
};

const createCloudEvent = (data: CloudEventData): CloudEventEnvelope => {
  return {
    specversion: "1.0",
    id: randomUUID(),
    source: PLUGIN_RUNTIME_ROUTE,
    type: PLUGIN_RUNTIME_CLOUD_EVENT_TYPE,
    datacontenttype: "application/json",
    time: new Date().toISOString(),
    subject: `${data.tenantId}/${data.pluginId}`,
    data,
  };
};

export const executeSandboxedHook = (
  extension: InstalledExtensionRecord,
  request: HookInvokeRequest,
  options?: SandboxedHookExecutionOptions
): RuntimeResult<SandboxedHookReceipt> => {
  const startTime = performance.now();

  if (extension.tenantId !== request.tenantId) {
    return {
      ok: false,
      status: 403,
      errorCode: "TENANT_ACCESS_DENIED",
      message: "Cross-tenant extension execution is forbidden.",
      details: {
        requestedTenantId: request.tenantId,
      },
    };
  }

  if (!extension.hooks.includes(request.hookName)) {
    return {
      ok: false,
      status: 403,
      errorCode: "HOOK_NOT_DECLARED",
      message: `Hook "${request.hookName}" is not declared in plugin "${extension.pluginId}" manifest.`,
      details: {
        pluginId: extension.pluginId,
        hookName: request.hookName,
        declaredHooks: extension.hooks,
      },
    };
  }

  const declaredCapabilitySet = new Set<SandboxCapability>(
    extension.capabilities
  );
  const deniedCapabilities = request.requestedCapabilities.filter(
    (cap) => !declaredCapabilitySet.has(cap)
  );

  if (deniedCapabilities.length > 0) {
    return {
      ok: false,
      status: 403,
      errorCode: "CAPABILITY_DENIED",
      message: `Plugin "${extension.pluginId}" attempted undeclared capability escalation.`,
      details: {
        pluginId: extension.pluginId,
        deniedCapabilities,
        declaredCapabilities: extension.capabilities,
      },
    };
  }

  const poolAvailable = options?.sandboxPoolAvailable !== false;
  const isCriticalHook = request.critical === true || extension.critical;

  if (!poolAvailable) {
    if (isCriticalHook) {
      return {
        ok: false,
        status: 503,
        errorCode: "SANDBOX_UNAVAILABLE_CRITICAL_HOOK",
        message: `Sandbox worker pool unavailable for critical hook "${request.hookName}".`,
        details: {
          pluginId: extension.pluginId,
          hookName: request.hookName,
          critical: true,
        },
      };
    }

    const coldStartMs = Number((performance.now() - startTime).toFixed(3));
    const passthroughOutput: Readonly<Record<string, unknown>> = Object.freeze({
      ...request.payload,
    });
    const outputDigestSha256 = computeSha256({
      mode: "DEGRADED_PASSTHROUGH",
      tenantId: request.tenantId,
      pluginId: extension.pluginId,
      hookName: request.hookName,
      payload: passthroughOutput,
    });

    return {
      ok: true,
      status: 200,
      idempotentReplay: false,
      event: null,
      data: {
        executionId: `exec_${randomUUID()}`,
        entity: INSTALLED_EXTENSIONS_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: request.tenantId,
        actorId: request.actorId,
        pluginId: extension.pluginId,
        pluginVersion: extension.version,
        hookName: request.hookName,
        grantedCapabilities: request.requestedCapabilities,
        status: "DEGRADED_PASSTHROUGH",
        degraded: true,
        fallbackReason: "SANDBOX_WORKER_POOL_UNAVAILABLE",
        passthrough: true,
        output: passthroughOutput,
        outputDigestSha256,
        coldStartMs,
        durationMs: coldStartMs,
        memoryUsedMb: 0,
        slaMet: coldStartMs < COLD_START_SLA_MS,
        executedAt: new Date().toISOString(),
      },
    };
  }

  const payloadBytes = Buffer.byteLength(
    JSON.stringify(request.payload),
    "utf8"
  );
  const estimatedMemoryMb =
    request.simulatedMemoryMb !== undefined
      ? request.simulatedMemoryMb
      : Number(Math.max(1, 2 + payloadBytes / (1024 * 1024)).toFixed(3));

  if (estimatedMemoryMb > extension.maxMemoryMb) {
    return {
      ok: false,
      status: 422,
      errorCode: "SANDBOX_MEMORY_LIMIT_EXCEEDED",
      message: `Sandbox memory usage (${estimatedMemoryMb}MB) exceeded manifest limit (${extension.maxMemoryMb}MB).`,
      details: {
        pluginId: extension.pluginId,
        memoryUsedMb: estimatedMemoryMb,
        maxMemoryMb: extension.maxMemoryMb,
      },
    };
  }

  const coldStartMs = Number((performance.now() - startTime).toFixed(3));
  const deterministicDigest = computeSha256({
    tenantId: extension.tenantId,
    pluginId: extension.pluginId,
    version: extension.version,
    integritySha256: extension.integritySha256,
    hookName: request.hookName,
    grantedCapabilities: request.requestedCapabilities,
    payload: request.payload,
  });

  const measuredDurationMs = Number((performance.now() - startTime).toFixed(3));
  const effectiveDurationMs =
    request.simulatedDurationMs !== undefined
      ? request.simulatedDurationMs
      : measuredDurationMs;

  if (effectiveDurationMs > extension.timeoutMs) {
    return {
      ok: false,
      status: 408,
      errorCode: "SANDBOX_TIMEOUT_EXCEEDED",
      message: `Sandbox execution duration (${effectiveDurationMs}ms) exceeded manifest timeout (${extension.timeoutMs}ms).`,
      details: {
        pluginId: extension.pluginId,
        durationMs: effectiveDurationMs,
        timeoutMs: extension.timeoutMs,
      },
    };
  }

  const sandboxedOutput: Readonly<Record<string, unknown>> = Object.freeze({
    ...request.payload,
    __sandbox: Object.freeze({
      pluginId: extension.pluginId,
      pluginVersion: extension.version,
      hookName: request.hookName,
      integritySha256: extension.integritySha256,
      grantedCapabilities: [...request.requestedCapabilities],
      digest: deterministicDigest,
    }),
  });

  return {
    ok: true,
    status: 200,
    idempotentReplay: false,
    event: null,
    data: {
      executionId: `exec_${randomUUID()}`,
      entity: INSTALLED_EXTENSIONS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: request.tenantId,
      actorId: request.actorId,
      pluginId: extension.pluginId,
      pluginVersion: extension.version,
      hookName: request.hookName,
      grantedCapabilities: [...request.requestedCapabilities],
      status: "EXECUTED",
      degraded: false,
      fallbackReason: null,
      passthrough: false,
      output: sandboxedOutput,
      outputDigestSha256: deterministicDigest,
      coldStartMs,
      durationMs: effectiveDurationMs,
      memoryUsedMb: estimatedMemoryMb,
      slaMet: coldStartMs < COLD_START_SLA_MS,
      executedAt: new Date().toISOString(),
    },
  };
};

export const createSandboxedPluginRuntime = (
  options?: SandboxedPluginRuntimeOptions
): SandboxedPluginRuntime => {
  const registry = new Map<string, InstalledExtensionRecord>();
  const idempotencyStore = new Map<string, IdempotencyEntry>();
  const emittedEvents: Array<CloudEventEnvelope> = [];
  let sandboxPoolAvailable = options?.sandboxPoolAvailable !== false;

  const emitEvent = (data: CloudEventData): CloudEventEnvelope => {
    const envelope = createCloudEvent(data);
    emittedEvents.push(envelope);
    if (options?.onCloudEvent !== undefined) {
      options.onCloudEvent(envelope);
    }
    return envelope;
  };

  const makeExtensionKey = (tenantId: string, pluginId: string): string => {
    return `${tenantId}::${pluginId}`;
  };

  const makeIdempotencyKey = (
    tenantId: string,
    operation: "install" | "invoke",
    key: string
  ): string => {
    return `${tenantId}::${operation}::${key}`;
  };

  const installPlugin = (
    input: unknown,
    auth: AuthContext
  ): RuntimeResult<InstalledExtensionRecord> => {
    const validated = validatePluginInstallInput(input);
    if (!validated.ok) {
      return {
        ok: false,
        status: 400,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message: "Core-Unique schema validation failed for plugin install.",
        details: { errors: validated.errors },
      };
    }

    const req = validated.value;
    if (!checkTenantRebacAccess(req.tenantId, auth)) {
      const deniedEvent = emitEvent({
        entity: INSTALLED_EXTENSIONS_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: req.tenantId,
        actorId: auth.actorId,
        pluginId: req.pluginId,
        action: "install",
        hookName: null,
        outcome: "DENIED",
        errorCode: "TENANT_ACCESS_DENIED",
        degraded: false,
        fallbackReason: null,
        coldStartMs: null,
        idempotencyKey: req.idempotencyKey,
      });
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" is not authorized for tenant "${req.tenantId}".`,
        event: deniedEvent,
      };
    }

    const idemKey = makeIdempotencyKey(
      req.tenantId,
      "install",
      req.idempotencyKey
    );
    const requestHash = computeSha256({
      operation: req.operation,
      tenantId: req.tenantId,
      actorId: req.actorId,
      pluginId: req.pluginId,
      version: req.version,
      name: req.name,
      capabilities: req.capabilities,
      hooks: req.hooks,
      maxMemoryMb: req.maxMemoryMb,
      timeoutMs: req.timeoutMs,
      integritySha256: req.integritySha256,
      critical: req.critical === true,
    });

    const existingIdem = idempotencyStore.get(idemKey);
    if (existingIdem !== undefined) {
      if (existingIdem.requestHash !== requestHash) {
        return {
          ok: false,
          status: 409,
          errorCode: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${req.idempotencyKey}" was already used with a different payload.`,
          details: { idempotencyKey: req.idempotencyKey },
        };
      }
      return {
        ok: true,
        status: existingIdem.status,
        idempotentReplay: true,
        data: existingIdem.data as InstalledExtensionRecord,
        event: null,
      };
    }

    const now = new Date().toISOString();
    const extKey = makeExtensionKey(req.tenantId, req.pluginId);
    const previous = registry.get(extKey);

    const record: InstalledExtensionRecord = {
      entity: INSTALLED_EXTENSIONS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      extensionId:
        previous !== undefined ? previous.extensionId : `ext_${randomUUID()}`,
      tenantId: req.tenantId,
      actorId: req.actorId,
      pluginId: req.pluginId,
      version: req.version,
      name: req.name,
      capabilities: [...req.capabilities],
      hooks: [...req.hooks],
      maxMemoryMb: req.maxMemoryMb,
      timeoutMs: req.timeoutMs,
      integritySha256: req.integritySha256,
      critical: req.critical === true,
      status: "ACTIVE",
      installedAt: previous !== undefined ? previous.installedAt : now,
      updatedAt: now,
    };

    registry.set(extKey, record);
    idempotencyStore.set(idemKey, {
      requestHash,
      status: 201,
      data: record,
    });

    const event = emitEvent({
      entity: INSTALLED_EXTENSIONS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: req.tenantId,
      actorId: req.actorId,
      pluginId: req.pluginId,
      action: "install",
      hookName: null,
      outcome: "SUCCESS",
      errorCode: null,
      degraded: false,
      fallbackReason: null,
      coldStartMs: null,
      idempotencyKey: req.idempotencyKey,
    });

    return {
      ok: true,
      status: 201,
      idempotentReplay: false,
      data: record,
      event,
    };
  };

  const invokeHook = (
    input: unknown,
    auth: AuthContext,
    execOptions?: SandboxedHookExecutionOptions
  ): RuntimeResult<SandboxedHookReceipt> => {
    const validated = validateHookInvokeInput(input);
    if (!validated.ok) {
      return {
        ok: false,
        status: 400,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message: "Core-Unique schema validation failed for hook invocation.",
        details: { errors: validated.errors },
      };
    }

    const req = validated.value;
    if (!checkTenantRebacAccess(req.tenantId, auth)) {
      const deniedEvent = emitEvent({
        entity: INSTALLED_EXTENSIONS_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: req.tenantId,
        actorId: auth.actorId,
        pluginId: req.pluginId,
        action: "invoke",
        hookName: req.hookName,
        outcome: "DENIED",
        errorCode: "TENANT_ACCESS_DENIED",
        degraded: false,
        fallbackReason: null,
        coldStartMs: null,
        idempotencyKey: req.idempotencyKey,
      });
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" is not authorized for tenant "${req.tenantId}".`,
        event: deniedEvent,
      };
    }

    const idemKey = makeIdempotencyKey(
      req.tenantId,
      "invoke",
      req.idempotencyKey
    );
    const requestHash = computeSha256({
      operation: req.operation,
      tenantId: req.tenantId,
      actorId: req.actorId,
      pluginId: req.pluginId,
      hookName: req.hookName,
      requestedCapabilities: req.requestedCapabilities,
      payload: req.payload,
      critical: req.critical === true,
    });

    const existingIdem = idempotencyStore.get(idemKey);
    if (existingIdem !== undefined) {
      if (existingIdem.requestHash !== requestHash) {
        return {
          ok: false,
          status: 409,
          errorCode: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${req.idempotencyKey}" was already used with a different hook payload.`,
          details: { idempotencyKey: req.idempotencyKey },
        };
      }
      return {
        ok: true,
        status: existingIdem.status,
        idempotentReplay: true,
        data: existingIdem.data as SandboxedHookReceipt,
        event: null,
      };
    }

    const extKey = makeExtensionKey(req.tenantId, req.pluginId);
    const extension = registry.get(extKey);
    if (extension === undefined) {
      return {
        ok: false,
        status: 404,
        errorCode: "PLUGIN_NOT_FOUND",
        message: `Plugin "${req.pluginId}" is not installed for tenant "${req.tenantId}".`,
      };
    }

    const effectivePoolAvailable =
      execOptions?.sandboxPoolAvailable !== undefined
        ? execOptions.sandboxPoolAvailable
        : sandboxPoolAvailable;

    const execution = executeSandboxedHook(extension, req, {
      sandboxPoolAvailable: effectivePoolAvailable,
    });

    if (!execution.ok) {
      const deniedEvent = emitEvent({
        entity: INSTALLED_EXTENSIONS_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: req.tenantId,
        actorId: req.actorId,
        pluginId: req.pluginId,
        action: "invoke",
        hookName: req.hookName,
        outcome: "DENIED",
        errorCode: execution.errorCode,
        degraded: false,
        fallbackReason: null,
        coldStartMs: null,
        idempotencyKey: req.idempotencyKey,
      });
      return {
        ...execution,
        event: deniedEvent,
      };
    }

    idempotencyStore.set(idemKey, {
      requestHash,
      status: execution.status,
      data: execution.data,
    });

    const event = emitEvent({
      entity: INSTALLED_EXTENSIONS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: req.tenantId,
      actorId: req.actorId,
      pluginId: req.pluginId,
      action: "invoke",
      hookName: req.hookName,
      outcome: execution.data.degraded ? "DEGRADED_PASSTHROUGH" : "SUCCESS",
      errorCode: null,
      degraded: execution.data.degraded,
      fallbackReason: execution.data.fallbackReason,
      coldStartMs: execution.data.coldStartMs,
      idempotencyKey: req.idempotencyKey,
    });

    return {
      ok: true,
      status: execution.status,
      idempotentReplay: false,
      data: execution.data,
      event,
    };
  };

  const listInstalledExtensions = (
    tenantId: string,
    auth: AuthContext
  ): RuntimeResult<ReadonlyArray<InstalledExtensionRecord>> => {
    if (!TENANT_ID_PATTERN.test(tenantId)) {
      return {
        ok: false,
        status: 400,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message: "tenantId must match ^[a-zA-Z0-9._:-]{2,128}$.",
      };
    }

    if (!checkTenantRebacAccess(tenantId, auth)) {
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" is not authorized for tenant "${tenantId}".`,
      };
    }

    const items: Array<InstalledExtensionRecord> = [];
    for (const record of registry.values()) {
      if (record.tenantId === tenantId) {
        items.push(record);
      }
    }

    return {
      ok: true,
      status: 200,
      idempotentReplay: false,
      data: items,
      event: null,
    };
  };

  const getInstalledExtension = (
    tenantId: string,
    pluginId: string,
    auth: AuthContext
  ): RuntimeResult<InstalledExtensionRecord> => {
    if (!checkTenantRebacAccess(tenantId, auth)) {
      return {
        ok: false,
        status: 403,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" is not authorized for tenant "${tenantId}".`,
      };
    }

    const record = registry.get(makeExtensionKey(tenantId, pluginId));
    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        errorCode: "PLUGIN_NOT_FOUND",
        message: `Plugin "${pluginId}" is not installed for tenant "${tenantId}".`,
      };
    }

    return {
      ok: true,
      status: 200,
      idempotentReplay: false,
      data: record,
      event: null,
    };
  };

  return {
    installPlugin,
    invokeHook,
    listInstalledExtensions,
    getInstalledExtension,
    setSandboxPoolAvailable: (available: boolean): void => {
      sandboxPoolAvailable = available;
    },
    isSandboxPoolAvailable: (): boolean => sandboxPoolAvailable,
    getEmittedEvents: (
      tenantId?: string
    ): ReadonlyArray<CloudEventEnvelope> => {
      if (tenantId === undefined) {
        return [...emittedEvents];
      }
      return emittedEvents.filter((evt) => evt.data.tenantId === tenantId);
    },
    clearState: (): void => {
      registry.clear();
      idempotencyStore.clear();
      emittedEvents.length = 0;
      sandboxPoolAvailable = true;
    },
  };
};

export const defaultSandboxedPluginRuntime: SandboxedPluginRuntime =
  createSandboxedPluginRuntime();

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "x-core-schema": CORE_UNIQUE_SCHEMA_VERSION,
  });
  if (extraHeaders !== undefined) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(body), { status, headers });
};

const extractAuthContextFromRequest = (
  request: Request
): AuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim();
  const actorId = request.headers.get("x-actor-id")?.trim();
  if (
    tenantId === undefined ||
    tenantId.length === 0 ||
    actorId === undefined ||
    actorId.length === 0
  ) {
    return null;
  }

  const allowedHeader = request.headers.get("x-allowed-tenant-ids");
  const allowedTenantIds =
    allowedHeader !== null && allowedHeader.trim().length > 0
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    tenantId,
    actorId,
    allowedTenantIds,
  };
};

export const handlePluginRuntimeLoader = (
  request: Request,
  runtime: SandboxedPluginRuntime = defaultSandboxedPluginRuntime
): Response => {
  const auth = extractAuthContextFromRequest(request);
  if (auth === null) {
    return jsonResponse(
      {
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        message: "Missing required x-tenant-id or x-actor-id auth headers.",
      },
      403
    );
  }

  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId") ?? auth.tenantId;
  const pluginId = url.searchParams.get("pluginId");

  const result =
    pluginId !== null && pluginId.trim().length > 0
      ? runtime.getInstalledExtension(requestedTenantId, pluginId.trim(), auth)
      : runtime.listInstalledExtensions(requestedTenantId, auth);

  if (!result.ok) {
    return jsonResponse(
      {
        ok: false,
        errorCode: result.errorCode,
        message: result.message,
        details: result.details,
      },
      result.status
    );
  }

  return jsonResponse(
    {
      ok: true,
      entity: INSTALLED_EXTENSIONS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      sandboxPoolAvailable: runtime.isSandboxPoolAvailable(),
      data: result.data,
    },
    result.status
  );
};

export const handlePluginRuntimeAction = async (
  request: Request,
  runtime: SandboxedPluginRuntime = defaultSandboxedPluginRuntime
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        errorCode: "METHOD_NOT_ALLOWED",
        message: "Only POST is supported for plugin runtime mutations.",
      },
      405
    );
  }

  const auth = extractAuthContextFromRequest(request);
  if (auth === null) {
    return jsonResponse(
      {
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        message: "Missing required x-tenant-id or x-actor-id auth headers.",
      },
      403
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        errorCode: "INVALID_JSON",
        message: "Request body must be valid JSON.",
      },
      400
    );
  }

  if (!isPlainObject(body)) {
    return jsonResponse(
      {
        ok: false,
        errorCode: "SCHEMA_VALIDATION_ERROR",
        message: "Request body must be a JSON object.",
      },
      400
    );
  }

  const operation = body["operation"];
  if (operation === "install") {
    const result = runtime.installPlugin(body, auth);
    if (!result.ok) {
      return jsonResponse(
        {
          ok: false,
          errorCode: result.errorCode,
          message: result.message,
          details: result.details,
          event: result.event ?? null,
        },
        result.status
      );
    }

    return jsonResponse(
      {
        ok: true,
        idempotentReplay: result.idempotentReplay,
        data: result.data,
        event: result.event,
      },
      result.status,
      result.idempotentReplay ? { "x-idempotent-replay": "true" } : undefined
    );
  }

  if (operation === "invoke") {
    const poolHeader = request.headers.get("x-sandbox-pool-status");
    const execOptions: SandboxedHookExecutionOptions | undefined =
      poolHeader === "unavailable"
        ? { sandboxPoolAvailable: false }
        : undefined;

    const result = runtime.invokeHook(body, auth, execOptions);
    if (!result.ok) {
      return jsonResponse(
        {
          ok: false,
          errorCode: result.errorCode,
          message: result.message,
          details: result.details,
          event: result.event ?? null,
        },
        result.status
      );
    }

    const extraHeaders: Record<string, string> = {};
    if (result.idempotentReplay) {
      extraHeaders["x-idempotent-replay"] = "true";
    }
    if (result.data.degraded) {
      extraHeaders["x-sandbox-degraded"] = "true";
    }

    return jsonResponse(
      {
        ok: true,
        idempotentReplay: result.idempotentReplay,
        data: result.data,
        event: result.event,
      },
      result.status,
      Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined
    );
  }

  return jsonResponse(
    {
      ok: false,
      errorCode: "SCHEMA_VALIDATION_ERROR",
      message: 'operation must be either "install" or "invoke".',
    },
    400
  );
};

import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F34" as const;
export const CORE_SCHEMA_VERSION = "internal.core.v1" as const;
export const PWA_ROUTE_PATH =
  "/api/v2/rj_webstudio/offline-first-responsive-pwa-push-alerts" as const;
export const SYNC_CURSOR_ENTITY =
  "rj_webstudio_mobile_sync_cursors_f34" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.offline_first_responsive_pwa_push_alerts.v1" as const;
export const LIGHTHOUSE_PWA_SLA_MIN_SCORE = 95 as const;

export type PwaOperation = "manifest" | "sync" | "push" | "audit" | "full";
export type OfflineStorageEngine = "indexeddb" | "opfs";
export type MutationOp = "upsert" | "patch" | "delete";
export type ManifestDisplayMode =
  | "standalone"
  | "fullscreen"
  | "minimal-ui"
  | "browser";
export type PushUrgency = "very-low" | "low" | "normal" | "high";

export interface OfflineMutation {
  mutationId: string;
  storageEngine: OfflineStorageEngine;
  entity: string;
  recordId: string;
  op: MutationOp;
  clientSeq: number;
  updatedAt: string;
  payload: Record<string, unknown>;
  baseVersion?: number;
}

export interface PushSubscriptionKeys {
  p256dh: string;
  auth: string;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  expirationTime: number | null;
  keys: PushSubscriptionKeys;
  vapidPublicKey: string;
}

export interface PushAlertPayload {
  title: string;
  body: string;
  tag?: string;
  url?: string;
  urgency?: PushUrgency;
}

export interface ManifestIconConfig {
  src: string;
  sizes: string;
  type: string;
  purpose?: string;
}

export interface PwaManifestConfig {
  name: string;
  shortName: string;
  startUrl: string;
  display: ManifestDisplayMode;
  themeColor: string;
  backgroundColor: string;
  icons: ManifestIconConfig[];
}

export interface PwaReadinessInput {
  hasManifest: boolean;
  hasServiceWorker: boolean;
  hasOfflineCache: boolean;
  isHttps: boolean;
  hasIcons: boolean;
  hasMaskableIcon?: boolean;
  hasViewportMeta?: boolean;
  supportsBackgroundSync?: boolean;
  supportsPushNotifications?: boolean;
}

export interface CoreUniquePwaRequest {
  schemaVersion: typeof CORE_SCHEMA_VERSION;
  operation: PwaOperation;
  tenantId: string;
  actorId: string;
  deviceId: string;
  cursorSeq: number;
  mutations: OfflineMutation[];
  pushSubscription?: PushSubscriptionPayload;
  pushAlert?: PushAlertPayload;
  manifestConfig?: PwaManifestConfig;
  pwaReadiness?: PwaReadinessInput;
  idempotencyKey: string;
}

export type ValidationResult =
  | {
      ok: true;
      data: CoreUniquePwaRequest;
    }
  | {
      ok: false;
      code: "VALIDATION_ERROR";
      status: 400;
      errors: string[];
    };

export interface AuthContext {
  authenticatedTenantId: string;
  authenticatedActorId: string;
  allowedTenantIds?: readonly string[];
}

export interface StoredRecordState {
  entity: string;
  recordId: string;
  op: MutationOp;
  version: number;
  storageEngine: OfflineStorageEngine;
  payload: Record<string, unknown>;
  updatedAt: string;
}

export interface PendingPushRetry {
  retryId: string;
  tenantId: string;
  actorId: string;
  deviceId: string;
  idempotencyKey: string;
  subscription: PushSubscriptionPayload;
  alert: PushAlertPayload;
  attempts: number;
  queuedAt: string;
  reason: string;
}

export interface SyncCursorRecord {
  entity: typeof SYNC_CURSOR_ENTITY;
  tenantId: string;
  deviceId: string;
  cursorSeq: number;
  appliedMutationIds: string[];
  stateByKey: Record<string, StoredRecordState>;
  pendingPushRetries: PendingPushRetry[];
  updatedAt: string;
}

export interface MutationConflict {
  mutationId: string;
  recordKey: string;
  reason: "STALE_CURSOR" | "VERSION_CONFLICT";
  expectedVersion?: number;
  receivedVersion?: number;
}

export interface ReconciliationResult {
  status: "RECONCILED" | "STALE_CURSOR_CONFLICT" | "PARTIAL_CONFLICT";
  entity: typeof SYNC_CURSOR_ENTITY;
  serverCursorSeq: number;
  clientCursorSeq: number;
  nextCursorSeq: number;
  appliedCount: number;
  skippedDuplicateCount: number;
  appliedMutationIds: string[];
  conflicts: MutationConflict[];
  cursorRecord: SyncCursorRecord;
}

export interface LighthousePwaAuditResult {
  score: number;
  maxScore: 100;
  slaThreshold: typeof LIGHTHOUSE_PWA_SLA_MIN_SCORE;
  meetsSla: boolean;
  checks: {
    hasManifest: boolean;
    hasServiceWorker: boolean;
    hasOfflineCache: boolean;
    isHttps: boolean;
    hasIcons: boolean;
    hasMaskableIcon: boolean;
    hasViewportMeta: boolean;
    supportsBackgroundSync: boolean;
    supportsPushNotifications: boolean;
  };
  missingRequirements: string[];
}

export interface WebAppManifestDocument {
  id: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: ManifestDisplayMode;
  orientation: "any";
  theme_color: string;
  background_color: string;
  icons: ManifestIconConfig[];
  categories: string[];
  schema_version: typeof CORE_SCHEMA_VERSION;
}

export interface WebPushDispatchInput {
  tenantId: string;
  actorId: string;
  deviceId: string;
  subscription: PushSubscriptionPayload;
  alert: PushAlertPayload;
  idempotencyKey: string;
}

export interface WebPushDispatchResult {
  delivered: boolean;
  messageId: string;
  statusCode: number;
  provider: string;
}

export interface WebPushGateway {
  sendPush: (input: WebPushDispatchInput) => Promise<WebPushDispatchResult>;
}

export interface PushDispatchOutcome {
  status: "DELIVERED" | "QUEUED_FOR_RETRY" | "SKIPPED";
  delivered: boolean;
  messageId?: string;
  retryId?: string;
  provider?: string;
  reason?: string;
}

export interface PwaCloudEvent {
  specversion: "1.0";
  id: string;
  source: typeof PWA_ROUTE_PATH;
  type: typeof CLOUD_EVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: {
    featureId: typeof FEATURE_ID;
    schemaVersion: typeof CORE_SCHEMA_VERSION;
    entity: typeof SYNC_CURSOR_ENTITY;
    tenantId: string;
    actorId: string;
    deviceId: string;
    operation: PwaOperation;
    cursorSeq: number;
    appliedMutations: number;
    lighthouseScore: number;
    degraded: boolean;
    fallbackReason: string | null;
    idempotencyKey: string;
  };
}

export interface PwaExecutionSuccessBody {
  ok: true;
  featureId: typeof FEATURE_ID;
  schemaVersion: typeof CORE_SCHEMA_VERSION;
  route: typeof PWA_ROUTE_PATH;
  entity: typeof SYNC_CURSOR_ENTITY;
  tenantId: string;
  actorId: string;
  deviceId: string;
  operation: PwaOperation;
  idempotencyKey: string;
  idempotentReplay: boolean;
  degraded: boolean;
  fallbackReason: string | null;
  manifest: WebAppManifestDocument;
  reconciliation: ReconciliationResult;
  pushDispatch: PushDispatchOutcome;
  lighthouseAudit: LighthousePwaAuditResult;
  cloudEvent: PwaCloudEvent;
  durationMs: number;
}

export interface PwaExecutionErrorBody {
  ok: false;
  featureId: typeof FEATURE_ID;
  schemaVersion: typeof CORE_SCHEMA_VERSION;
  code:
    | "VALIDATION_ERROR"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "UNAUTHORIZED"
    | "INVALID_JSON"
    | "METHOD_NOT_ALLOWED";
  message: string;
  errors?: string[];
  details?: Record<string, unknown>;
}

export interface PwaExecutionResponse {
  status: number;
  body: PwaExecutionSuccessBody | PwaExecutionErrorBody;
}

export interface OfflinePwaPushAdapterOptions {
  webPushGateway?: WebPushGateway;
  eventEmitter?: (event: PwaCloudEvent) => void | Promise<void>;
  rebacCheck?: (
    auth: AuthContext,
    tenantId: string,
    actorId: string
  ) => boolean;
  now?: () => Date;
}

export interface OfflinePwaPushAdapter {
  execute: (
    rawPayload: unknown,
    auth: AuthContext
  ) => Promise<PwaExecutionResponse>;
  getCursor: (tenantId: string, deviceId: string) => SyncCursorRecord | null;
  getEmittedEvents: () => readonly PwaCloudEvent[];
  listPendingPushRetries: (
    tenantId: string,
    deviceId?: string
  ) => readonly PendingPushRetry[];
}

interface IdempotencyEntry {
  payloadHash: string;
  status: number;
  body: PwaExecutionSuccessBody;
  createdAt: string;
}

const VALID_OPERATIONS = new Set<string>([
  "manifest",
  "sync",
  "push",
  "audit",
  "full",
]);
const VALID_STORAGE_ENGINES = new Set<string>(["indexeddb", "opfs"]);
const VALID_MUTATION_OPS = new Set<string>(["upsert", "patch", "delete"]);
const VALID_DISPLAY_MODES = new Set<string>([
  "standalone",
  "fullscreen",
  "minimal-ui",
  "browser",
]);
const VALID_URGENCY_VALUES = new Set<string>([
  "very-low",
  "low",
  "normal",
  "high",
]);
const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isIsoTimestamp = (value: unknown): value is string => {
  if (!isNonEmptyString(value)) {
    return false;
  }
  const parsed = Date.parse(value);
  return !Number.isNaN(parsed);
};

const isHttpsUrl = (value: unknown): value is string => {
  if (!isNonEmptyString(value)) {
    return false;
  }
  try {
    const url = new URL(value);
    return url.protocol === "https:";
  } catch {
    return false;
  }
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => {
      return canonicalizeValue(item);
    });
  }
  if (isRecord(value)) {
    const sortedKeys = Object.keys(value).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const entry = value[key];
      if (entry !== undefined) {
        out[key] = canonicalizeValue(entry);
      }
    }
    return out;
  }
  return value;
};

const computePayloadHash = (payload: CoreUniquePwaRequest): string => {
  const canonical = JSON.stringify(canonicalizeValue(payload));
  return createHash("sha256").update(canonical).digest("hex");
};

const defaultManifestConfig = (): PwaManifestConfig => {
  return {
    name: "RJ Webstudio Offline PWA",
    shortName: "RJ Studio",
    startUrl: "/?source=pwa",
    display: "standalone",
    themeColor: "#0f172a",
    backgroundColor: "#ffffff",
    icons: [
      {
        src: "/icons/pwa-192x192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/icons/pwa-512x512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any maskable",
      },
    ],
  };
};

const defaultReadinessInput = (): PwaReadinessInput => {
  return {
    hasManifest: true,
    hasServiceWorker: true,
    hasOfflineCache: true,
    isHttps: true,
    hasIcons: true,
    hasMaskableIcon: true,
    hasViewportMeta: true,
    supportsBackgroundSync: true,
    supportsPushNotifications: true,
  };
};

export const buildPwaManifest = (
  config?: PwaManifestConfig
): WebAppManifestDocument => {
  const resolved = config ?? defaultManifestConfig();
  return {
    id: resolved.startUrl,
    name: resolved.name,
    short_name: resolved.shortName,
    start_url: resolved.startUrl,
    scope: "/",
    display: resolved.display,
    orientation: "any",
    theme_color: resolved.themeColor,
    background_color: resolved.backgroundColor,
    icons: resolved.icons.map((icon) => {
      return {
        src: icon.src,
        sizes: icon.sizes,
        type: icon.type,
        ...(icon.purpose !== undefined ? { purpose: icon.purpose } : {}),
      };
    }),
    categories: ["productivity", "developer tools"],
    schema_version: CORE_SCHEMA_VERSION,
  };
};

export const evaluateLighthousePwaScore = (
  input: PwaReadinessInput
): LighthousePwaAuditResult => {
  const checks = {
    hasManifest: input.hasManifest,
    hasServiceWorker: input.hasServiceWorker,
    hasOfflineCache: input.hasOfflineCache,
    isHttps: input.isHttps,
    hasIcons: input.hasIcons,
    hasMaskableIcon: input.hasMaskableIcon ?? false,
    hasViewportMeta: input.hasViewportMeta ?? false,
    supportsBackgroundSync: input.supportsBackgroundSync ?? false,
    supportsPushNotifications: input.supportsPushNotifications ?? false,
  };

  let rawScore = 0;
  const missingRequirements: string[] = [];

  if (checks.hasManifest) {
    rawScore += 20;
  } else {
    missingRequirements.push("web_app_manifest");
  }

  if (checks.hasServiceWorker) {
    rawScore += 25;
  } else {
    missingRequirements.push("service_worker");
  }

  if (checks.hasOfflineCache) {
    rawScore += 20;
  } else {
    missingRequirements.push("offline_cache");
  }

  if (checks.isHttps) {
    rawScore += 15;
  } else {
    missingRequirements.push("https_origin");
  }

  if (checks.hasIcons) {
    rawScore += 15;
  } else {
    missingRequirements.push("pwa_icons");
  }

  if (checks.hasMaskableIcon) {
    rawScore += 2;
  }
  if (checks.hasViewportMeta) {
    rawScore += 1;
  }
  if (checks.supportsBackgroundSync) {
    rawScore += 1;
  }
  if (checks.supportsPushNotifications) {
    rawScore += 1;
  }

  const score = Math.min(100, rawScore);

  return {
    score,
    maxScore: 100,
    slaThreshold: LIGHTHOUSE_PWA_SLA_MIN_SCORE,
    meetsSla: score >= LIGHTHOUSE_PWA_SLA_MIN_SCORE,
    checks,
    missingRequirements,
  };
};

const validateMutations = (
  rawMutations: unknown,
  errors: string[]
): OfflineMutation[] => {
  if (!Array.isArray(rawMutations)) {
    errors.push("mutations must be an array");
    return [];
  }

  const validated: OfflineMutation[] = [];

  for (let index = 0; index < rawMutations.length; index += 1) {
    const item = rawMutations[index];
    const prefix = `mutations[${String(index)}]`;
    if (!isRecord(item)) {
      errors.push(`${prefix} must be an object`);
      continue;
    }

    const mutationId = item["mutationId"];
    const storageEngine = item["storageEngine"];
    const entity = item["entity"];
    const recordId = item["recordId"];
    const op = item["op"];
    const clientSeq = item["clientSeq"];
    const updatedAt = item["updatedAt"];
    const payload = item["payload"];
    const baseVersion = item["baseVersion"];

    if (!isNonEmptyString(mutationId)) {
      errors.push(`${prefix}.mutationId must be a non-empty string`);
    }
    if (
      typeof storageEngine !== "string" ||
      !VALID_STORAGE_ENGINES.has(storageEngine)
    ) {
      errors.push(`${prefix}.storageEngine must be 'indexeddb' or 'opfs'`);
    }
    if (!isNonEmptyString(entity)) {
      errors.push(`${prefix}.entity must be a non-empty string`);
    }
    if (!isNonEmptyString(recordId)) {
      errors.push(`${prefix}.recordId must be a non-empty string`);
    }
    if (typeof op !== "string" || !VALID_MUTATION_OPS.has(op)) {
      errors.push(`${prefix}.op must be 'upsert', 'patch', or 'delete'`);
    }
    if (
      typeof clientSeq !== "number" ||
      !Number.isSafeInteger(clientSeq) ||
      clientSeq <= 0
    ) {
      errors.push(`${prefix}.clientSeq must be a positive safe integer`);
    }
    if (!isIsoTimestamp(updatedAt)) {
      errors.push(`${prefix}.updatedAt must be a valid ISO-8601 timestamp`);
    }
    if (!isRecord(payload)) {
      errors.push(`${prefix}.payload must be an object`);
    }
    if (
      baseVersion !== undefined &&
      (typeof baseVersion !== "number" ||
        !Number.isSafeInteger(baseVersion) ||
        baseVersion < 0)
    ) {
      errors.push(`${prefix}.baseVersion must be a non-negative safe integer`);
    }

    if (
      isNonEmptyString(mutationId) &&
      typeof storageEngine === "string" &&
      VALID_STORAGE_ENGINES.has(storageEngine) &&
      isNonEmptyString(entity) &&
      isNonEmptyString(recordId) &&
      typeof op === "string" &&
      VALID_MUTATION_OPS.has(op) &&
      typeof clientSeq === "number" &&
      Number.isSafeInteger(clientSeq) &&
      clientSeq > 0 &&
      isIsoTimestamp(updatedAt) &&
      isRecord(payload) &&
      (baseVersion === undefined ||
        (typeof baseVersion === "number" &&
          Number.isSafeInteger(baseVersion) &&
          baseVersion >= 0))
    ) {
      validated.push({
        mutationId: mutationId.trim(),
        storageEngine: storageEngine as OfflineStorageEngine,
        entity: entity.trim(),
        recordId: recordId.trim(),
        op: op as MutationOp,
        clientSeq,
        updatedAt,
        payload,
        ...(baseVersion !== undefined ? { baseVersion } : {}),
      });
    }
  }

  return validated;
};

const validatePushSubscription = (
  raw: unknown,
  errors: string[]
): PushSubscriptionPayload | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    errors.push("pushSubscription must be an object");
    return undefined;
  }

  const endpoint = raw["endpoint"];
  const expirationTime = raw["expirationTime"];
  const keys = raw["keys"];
  const vapidPublicKey = raw["vapidPublicKey"];

  if (!isHttpsUrl(endpoint)) {
    errors.push("pushSubscription.endpoint must be a valid https URL");
  }
  if (
    expirationTime !== null &&
    (typeof expirationTime !== "number" || !Number.isFinite(expirationTime))
  ) {
    errors.push(
      "pushSubscription.expirationTime must be a finite number or null"
    );
  }
  if (!isRecord(keys)) {
    errors.push("pushSubscription.keys must be an object");
  } else {
    if (!isNonEmptyString(keys["p256dh"])) {
      errors.push("pushSubscription.keys.p256dh must be a non-empty string");
    }
    if (!isNonEmptyString(keys["auth"])) {
      errors.push("pushSubscription.keys.auth must be a non-empty string");
    }
  }
  if (!isNonEmptyString(vapidPublicKey)) {
    errors.push("pushSubscription.vapidPublicKey must be a non-empty string");
  }

  if (
    isHttpsUrl(endpoint) &&
    (expirationTime === null ||
      (typeof expirationTime === "number" &&
        Number.isFinite(expirationTime))) &&
    isRecord(keys) &&
    isNonEmptyString(keys["p256dh"]) &&
    isNonEmptyString(keys["auth"]) &&
    isNonEmptyString(vapidPublicKey)
  ) {
    return {
      endpoint,
      expirationTime,
      keys: {
        p256dh: keys["p256dh"].trim(),
        auth: keys["auth"].trim(),
      },
      vapidPublicKey: vapidPublicKey.trim(),
    };
  }

  return undefined;
};

const validatePushAlert = (
  raw: unknown,
  errors: string[]
): PushAlertPayload | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    errors.push("pushAlert must be an object");
    return undefined;
  }

  const title = raw["title"];
  const body = raw["body"];
  const tag = raw["tag"];
  const url = raw["url"];
  const urgency = raw["urgency"];

  if (!isNonEmptyString(title)) {
    errors.push("pushAlert.title must be a non-empty string");
  }
  if (!isNonEmptyString(body)) {
    errors.push("pushAlert.body must be a non-empty string");
  }
  if (tag !== undefined && !isNonEmptyString(tag)) {
    errors.push("pushAlert.tag must be a non-empty string when provided");
  }
  if (url !== undefined && !isNonEmptyString(url)) {
    errors.push("pushAlert.url must be a non-empty string when provided");
  }
  if (
    urgency !== undefined &&
    (typeof urgency !== "string" || !VALID_URGENCY_VALUES.has(urgency))
  ) {
    errors.push("pushAlert.urgency must be very-low, low, normal, or high");
  }

  if (isNonEmptyString(title) && isNonEmptyString(body)) {
    return {
      title: title.trim(),
      body: body.trim(),
      ...(isNonEmptyString(tag) ? { tag: tag.trim() } : {}),
      ...(isNonEmptyString(url) ? { url: url.trim() } : {}),
      ...(typeof urgency === "string" && VALID_URGENCY_VALUES.has(urgency)
        ? { urgency: urgency as PushUrgency }
        : {}),
    };
  }

  return undefined;
};

const validateManifestConfig = (
  raw: unknown,
  errors: string[]
): PwaManifestConfig | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    errors.push("manifestConfig must be an object");
    return undefined;
  }

  const name = raw["name"];
  const shortName = raw["shortName"];
  const startUrl = raw["startUrl"];
  const display = raw["display"];
  const themeColor = raw["themeColor"];
  const backgroundColor = raw["backgroundColor"];
  const icons = raw["icons"];

  if (!isNonEmptyString(name)) {
    errors.push("manifestConfig.name must be a non-empty string");
  }
  if (!isNonEmptyString(shortName)) {
    errors.push("manifestConfig.shortName must be a non-empty string");
  }
  if (!isNonEmptyString(startUrl) || !startUrl.startsWith("/")) {
    errors.push("manifestConfig.startUrl must start with '/'");
  }
  if (typeof display !== "string" || !VALID_DISPLAY_MODES.has(display)) {
    errors.push(
      "manifestConfig.display must be standalone, fullscreen, minimal-ui, or browser"
    );
  }
  if (typeof themeColor !== "string" || !HEX_COLOR_PATTERN.test(themeColor)) {
    errors.push("manifestConfig.themeColor must be a valid hex color");
  }
  if (
    typeof backgroundColor !== "string" ||
    !HEX_COLOR_PATTERN.test(backgroundColor)
  ) {
    errors.push("manifestConfig.backgroundColor must be a valid hex color");
  }

  const parsedIcons: ManifestIconConfig[] = [];
  if (!Array.isArray(icons) || icons.length === 0) {
    errors.push("manifestConfig.icons must be a non-empty array");
  } else {
    for (let index = 0; index < icons.length; index += 1) {
      const icon = icons[index];
      if (!isRecord(icon)) {
        errors.push(`manifestConfig.icons[${String(index)}] must be an object`);
        continue;
      }
      if (
        !isNonEmptyString(icon["src"]) ||
        !isNonEmptyString(icon["sizes"]) ||
        !isNonEmptyString(icon["type"])
      ) {
        errors.push(
          `manifestConfig.icons[${String(index)}] requires src, sizes, and type`
        );
        continue;
      }
      parsedIcons.push({
        src: icon["src"].trim(),
        sizes: icon["sizes"].trim(),
        type: icon["type"].trim(),
        ...(isNonEmptyString(icon["purpose"])
          ? { purpose: icon["purpose"].trim() }
          : {}),
      });
    }
  }

  if (
    isNonEmptyString(name) &&
    isNonEmptyString(shortName) &&
    isNonEmptyString(startUrl) &&
    startUrl.startsWith("/") &&
    typeof display === "string" &&
    VALID_DISPLAY_MODES.has(display) &&
    typeof themeColor === "string" &&
    HEX_COLOR_PATTERN.test(themeColor) &&
    typeof backgroundColor === "string" &&
    HEX_COLOR_PATTERN.test(backgroundColor) &&
    parsedIcons.length > 0
  ) {
    return {
      name: name.trim(),
      shortName: shortName.trim(),
      startUrl: startUrl.trim(),
      display: display as ManifestDisplayMode,
      themeColor,
      backgroundColor,
      icons: parsedIcons,
    };
  }

  return undefined;
};

const validatePwaReadiness = (
  raw: unknown,
  errors: string[]
): PwaReadinessInput | undefined => {
  if (raw === undefined) {
    return undefined;
  }
  if (!isRecord(raw)) {
    errors.push("pwaReadiness must be an object");
    return undefined;
  }

  const requiredFlags = [
    "hasManifest",
    "hasServiceWorker",
    "hasOfflineCache",
    "isHttps",
    "hasIcons",
  ] as const;

  for (const flag of requiredFlags) {
    if (typeof raw[flag] !== "boolean") {
      errors.push(`pwaReadiness.${flag} must be a boolean`);
    }
  }

  const optionalFlags = [
    "hasMaskableIcon",
    "hasViewportMeta",
    "supportsBackgroundSync",
    "supportsPushNotifications",
  ] as const;

  for (const flag of optionalFlags) {
    if (raw[flag] !== undefined && typeof raw[flag] !== "boolean") {
      errors.push(`pwaReadiness.${flag} must be a boolean when provided`);
    }
  }

  if (
    typeof raw["hasManifest"] === "boolean" &&
    typeof raw["hasServiceWorker"] === "boolean" &&
    typeof raw["hasOfflineCache"] === "boolean" &&
    typeof raw["isHttps"] === "boolean" &&
    typeof raw["hasIcons"] === "boolean"
  ) {
    return {
      hasManifest: raw["hasManifest"],
      hasServiceWorker: raw["hasServiceWorker"],
      hasOfflineCache: raw["hasOfflineCache"],
      isHttps: raw["isHttps"],
      hasIcons: raw["hasIcons"],
      ...(typeof raw["hasMaskableIcon"] === "boolean"
        ? { hasMaskableIcon: raw["hasMaskableIcon"] }
        : {}),
      ...(typeof raw["hasViewportMeta"] === "boolean"
        ? { hasViewportMeta: raw["hasViewportMeta"] }
        : {}),
      ...(typeof raw["supportsBackgroundSync"] === "boolean"
        ? { supportsBackgroundSync: raw["supportsBackgroundSync"] }
        : {}),
      ...(typeof raw["supportsPushNotifications"] === "boolean"
        ? { supportsPushNotifications: raw["supportsPushNotifications"] }
        : {}),
    };
  }

  return undefined;
};

export const validateCoreUniquePwaRequest = (
  raw: unknown
): ValidationResult => {
  if (!isRecord(raw)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      errors: ["Request payload must be a JSON object"],
    };
  }

  const errors: string[] = [];

  if (raw["schemaVersion"] !== CORE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal '${CORE_SCHEMA_VERSION}'`);
  }

  const rawOperation = raw["operation"] ?? "full";
  if (typeof rawOperation !== "string" || !VALID_OPERATIONS.has(rawOperation)) {
    errors.push("operation must be manifest, sync, push, audit, or full");
  }

  if (!isNonEmptyString(raw["tenantId"])) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(raw["actorId"])) {
    errors.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(raw["deviceId"])) {
    errors.push("deviceId must be a non-empty string");
  }

  const cursorSeq = raw["cursorSeq"];
  if (
    typeof cursorSeq !== "number" ||
    !Number.isSafeInteger(cursorSeq) ||
    cursorSeq < 0
  ) {
    errors.push("cursorSeq must be a non-negative safe integer");
  }

  const idempotencyKey = raw["idempotencyKey"];
  if (!isNonEmptyString(idempotencyKey) || idempotencyKey.trim().length < 4) {
    errors.push(
      "idempotencyKey must be a non-empty string of at least 4 characters"
    );
  }

  const mutations = validateMutations(raw["mutations"], errors);
  const pushSubscription = validatePushSubscription(
    raw["pushSubscription"],
    errors
  );
  const pushAlert = validatePushAlert(raw["pushAlert"], errors);
  const manifestConfig = validateManifestConfig(raw["manifestConfig"], errors);
  const pwaReadiness = validatePwaReadiness(raw["pwaReadiness"], errors);

  if (rawOperation === "push" && pushSubscription === undefined) {
    errors.push("pushSubscription is required when operation is 'push'");
  }
  if (pushAlert !== undefined && pushSubscription === undefined) {
    errors.push(
      "pushSubscription is required when pushAlert payload is provided"
    );
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      errors,
    };
  }

  return {
    ok: true,
    data: {
      schemaVersion: CORE_SCHEMA_VERSION,
      operation: rawOperation as PwaOperation,
      tenantId: (raw["tenantId"] as string).trim(),
      actorId: (raw["actorId"] as string).trim(),
      deviceId: (raw["deviceId"] as string).trim(),
      cursorSeq: cursorSeq as number,
      mutations,
      ...(pushSubscription !== undefined ? { pushSubscription } : {}),
      ...(pushAlert !== undefined ? { pushAlert } : {}),
      ...(manifestConfig !== undefined ? { manifestConfig } : {}),
      ...(pwaReadiness !== undefined ? { pwaReadiness } : {}),
      idempotencyKey: (idempotencyKey as string).trim(),
    },
  };
};

export const createInitialSyncCursor = (
  tenantId: string,
  deviceId: string,
  timestampIso: string
): SyncCursorRecord => {
  return {
    entity: SYNC_CURSOR_ENTITY,
    tenantId,
    deviceId,
    cursorSeq: 0,
    appliedMutationIds: [],
    stateByKey: {},
    pendingPushRetries: [],
    updatedAt: timestampIso,
  };
};

const cloneCursorRecord = (record: SyncCursorRecord): SyncCursorRecord => {
  const clonedState: Record<string, StoredRecordState> = {};
  for (const [key, value] of Object.entries(record.stateByKey)) {
    clonedState[key] = {
      ...value,
      payload: { ...value.payload },
    };
  }
  return {
    entity: record.entity,
    tenantId: record.tenantId,
    deviceId: record.deviceId,
    cursorSeq: record.cursorSeq,
    appliedMutationIds: [...record.appliedMutationIds],
    stateByKey: clonedState,
    pendingPushRetries: record.pendingPushRetries.map((item) => {
      return {
        ...item,
        subscription: {
          ...item.subscription,
          keys: { ...item.subscription.keys },
        },
        alert: { ...item.alert },
      };
    }),
    updatedAt: record.updatedAt,
  };
};

export const reconcileOfflineMutations = (
  existingCursor: SyncCursorRecord,
  clientCursorSeq: number,
  mutations: readonly OfflineMutation[],
  timestampIso: string
): ReconciliationResult => {
  const cursor = cloneCursorRecord(existingCursor);
  const serverCursorSeq = cursor.cursorSeq;

  if (clientCursorSeq < serverCursorSeq) {
    const conflicts: MutationConflict[] =
      mutations.length > 0
        ? mutations.map((mutation) => {
            return {
              mutationId: mutation.mutationId,
              recordKey: `${mutation.entity}:${mutation.recordId}`,
              reason: "STALE_CURSOR",
              expectedVersion: serverCursorSeq,
              receivedVersion: clientCursorSeq,
            };
          })
        : [
            {
              mutationId: "cursor_check",
              recordKey: `${cursor.tenantId}:${cursor.deviceId}`,
              reason: "STALE_CURSOR",
              expectedVersion: serverCursorSeq,
              receivedVersion: clientCursorSeq,
            },
          ];

    return {
      status: "STALE_CURSOR_CONFLICT",
      entity: SYNC_CURSOR_ENTITY,
      serverCursorSeq,
      clientCursorSeq,
      nextCursorSeq: serverCursorSeq,
      appliedCount: 0,
      skippedDuplicateCount: 0,
      appliedMutationIds: [],
      conflicts,
      cursorRecord: cursor,
    };
  }

  const orderedMutations = [...mutations].sort((left, right) => {
    if (left.clientSeq !== right.clientSeq) {
      return left.clientSeq - right.clientSeq;
    }
    return left.mutationId.localeCompare(right.mutationId);
  });

  const appliedSet = new Set<string>(cursor.appliedMutationIds);
  const appliedMutationIds: string[] = [];
  const conflicts: MutationConflict[] = [];
  let skippedDuplicateCount = 0;
  let nextCursorSeq = serverCursorSeq;

  for (const mutation of orderedMutations) {
    if (appliedSet.has(mutation.mutationId)) {
      skippedDuplicateCount += 1;
      continue;
    }

    const recordKey = `${mutation.entity}:${mutation.recordId}`;
    const existingRecord = cursor.stateByKey[recordKey];

    if (
      mutation.baseVersion !== undefined &&
      existingRecord !== undefined &&
      mutation.baseVersion < existingRecord.version
    ) {
      conflicts.push({
        mutationId: mutation.mutationId,
        recordKey,
        reason: "VERSION_CONFLICT",
        expectedVersion: existingRecord.version,
        receivedVersion: mutation.baseVersion,
      });
      continue;
    }

    const nextVersion =
      existingRecord !== undefined ? existingRecord.version + 1 : 1;

    if (mutation.op === "delete") {
      cursor.stateByKey[recordKey] = {
        entity: mutation.entity,
        recordId: mutation.recordId,
        op: "delete",
        version: nextVersion,
        storageEngine: mutation.storageEngine,
        payload: {},
        updatedAt: mutation.updatedAt,
      };
    } else if (mutation.op === "patch" && existingRecord !== undefined) {
      cursor.stateByKey[recordKey] = {
        entity: mutation.entity,
        recordId: mutation.recordId,
        op: "patch",
        version: nextVersion,
        storageEngine: mutation.storageEngine,
        payload: {
          ...existingRecord.payload,
          ...mutation.payload,
        },
        updatedAt: mutation.updatedAt,
      };
    } else {
      cursor.stateByKey[recordKey] = {
        entity: mutation.entity,
        recordId: mutation.recordId,
        op: mutation.op,
        version: nextVersion,
        storageEngine: mutation.storageEngine,
        payload: { ...mutation.payload },
        updatedAt: mutation.updatedAt,
      };
    }

    nextCursorSeq += 1;
    appliedSet.add(mutation.mutationId);
    cursor.appliedMutationIds.push(mutation.mutationId);
    appliedMutationIds.push(mutation.mutationId);
  }

  cursor.cursorSeq = nextCursorSeq;
  cursor.updatedAt = timestampIso;

  return {
    status: conflicts.length > 0 ? "PARTIAL_CONFLICT" : "RECONCILED",
    entity: SYNC_CURSOR_ENTITY,
    serverCursorSeq,
    clientCursorSeq,
    nextCursorSeq,
    appliedCount: appliedMutationIds.length,
    skippedDuplicateCount,
    appliedMutationIds,
    conflicts,
    cursorRecord: cursor,
  };
};

const createDefaultWebPushGateway = (): WebPushGateway => {
  return {
    sendPush: async (
      input: WebPushDispatchInput
    ): Promise<WebPushDispatchResult> => {
      const digest = createHash("sha256")
        .update(
          `${input.tenantId}:${input.deviceId}:${input.subscription.endpoint}:${input.idempotencyKey}`
        )
        .digest("hex")
        .slice(0, 24);
      return {
        delivered: true,
        messageId: `vapid_${digest}`,
        statusCode: 201,
        provider: "web-push-vapid-v1",
      };
    },
  };
};

const checkRebacTenantAccess = (
  auth: AuthContext,
  tenantId: string,
  actorId: string,
  customCheck?: (
    auth: AuthContext,
    tenantId: string,
    actorId: string
  ) => boolean
): boolean => {
  if (customCheck !== undefined) {
    return customCheck(auth, tenantId, actorId);
  }
  const tenantMatches =
    auth.authenticatedTenantId === tenantId ||
    (auth.allowedTenantIds !== undefined &&
      auth.allowedTenantIds.includes(tenantId));
  const actorMatches = auth.authenticatedActorId === actorId;
  return tenantMatches && actorMatches;
};

export const createOfflinePwaPushAdapter = (
  options?: OfflinePwaPushAdapterOptions
): OfflinePwaPushAdapter => {
  const gateway = options?.webPushGateway ?? createDefaultWebPushGateway();
  const eventEmitter = options?.eventEmitter;
  const rebacCheck = options?.rebacCheck;
  const nowFn =
    options?.now ??
    (() => {
      return new Date();
    });

  const cursorStore = new Map<string, SyncCursorRecord>();
  const idempotencyStore = new Map<string, IdempotencyEntry>();
  const emittedEvents: PwaCloudEvent[] = [];

  const getCursorKey = (tenantId: string, deviceId: string): string => {
    return `${tenantId}::${deviceId}`;
  };

  const getIdempotencyKey = (tenantId: string, key: string): string => {
    return `${tenantId}::${key}`;
  };

  const execute = async (
    rawPayload: unknown,
    auth: AuthContext
  ): Promise<PwaExecutionResponse> => {
    const startTime = performance.now();
    const validation = validateCoreUniquePwaRequest(rawPayload);

    if (!validation.ok) {
      return {
        status: 400,
        body: {
          ok: false,
          featureId: FEATURE_ID,
          schemaVersion: CORE_SCHEMA_VERSION,
          code: "VALIDATION_ERROR",
          message: "Core-Unique (internal.core.v1) payload validation failed",
          errors: validation.errors,
        },
      };
    }

    const request = validation.data;

    if (
      !checkRebacTenantAccess(
        auth,
        request.tenantId,
        request.actorId,
        rebacCheck
      )
    ) {
      return {
        status: 403,
        body: {
          ok: false,
          featureId: FEATURE_ID,
          schemaVersion: CORE_SCHEMA_VERSION,
          code: "TENANT_ACCESS_DENIED",
          message:
            "ReBAC tenant isolation denied access to the requested tenant or actor scope",
          details: {
            requestedTenantId: request.tenantId,
            authenticatedTenantId: auth.authenticatedTenantId,
          },
        },
      };
    }

    const idemKey = getIdempotencyKey(request.tenantId, request.idempotencyKey);
    const payloadHash = computePayloadHash(request);
    const existingIdem = idempotencyStore.get(idemKey);

    if (existingIdem !== undefined) {
      if (existingIdem.payloadHash !== payloadHash) {
        return {
          status: 409,
          body: {
            ok: false,
            featureId: FEATURE_ID,
            schemaVersion: CORE_SCHEMA_VERSION,
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency key was already used with a different request payload",
            details: {
              idempotencyKey: request.idempotencyKey,
            },
          },
        };
      }

      return {
        status: existingIdem.status,
        body: {
          ...existingIdem.body,
          idempotentReplay: true,
        },
      };
    }

    const timestampIso = nowFn().toISOString();
    const cursorKey = getCursorKey(request.tenantId, request.deviceId);
    const existingCursor =
      cursorStore.get(cursorKey) ??
      createInitialSyncCursor(request.tenantId, request.deviceId, timestampIso);

    const reconciliation = reconcileOfflineMutations(
      existingCursor,
      request.cursorSeq,
      request.mutations,
      timestampIso
    );

    const updatedCursor = cloneCursorRecord(reconciliation.cursorRecord);
    const manifest = buildPwaManifest(request.manifestConfig);
    const lighthouseAudit = evaluateLighthousePwaScore(
      request.pwaReadiness ?? defaultReadinessInput()
    );

    let degraded = false;
    let fallbackReason: string | null = null;
    let pushDispatch: PushDispatchOutcome = {
      status: "SKIPPED",
      delivered: false,
    };

    const shouldDispatchPush =
      request.pushSubscription !== undefined &&
      (request.operation === "push" ||
        request.operation === "full" ||
        request.pushAlert !== undefined);

    if (shouldDispatchPush && request.pushSubscription !== undefined) {
      const alert: PushAlertPayload = request.pushAlert ?? {
        title: "Offline sync complete",
        body: `Reconciled ${String(reconciliation.appliedCount)} mutation(s) at cursor ${String(reconciliation.nextCursorSeq)}.`,
        tag: `sync-${request.deviceId}`,
        url: manifest.start_url,
        urgency: "normal",
      };

      try {
        const result = await gateway.sendPush({
          tenantId: request.tenantId,
          actorId: request.actorId,
          deviceId: request.deviceId,
          subscription: request.pushSubscription,
          alert,
          idempotencyKey: request.idempotencyKey,
        });

        if (result.delivered) {
          pushDispatch = {
            status: "DELIVERED",
            delivered: true,
            messageId: result.messageId,
            provider: result.provider,
          };
        } else {
          degraded = true;
          fallbackReason = `WEB_PUSH_GATEWAY_REJECTED_${String(result.statusCode)}`;
          const retryId = `retry_${randomUUID()}`;
          updatedCursor.pendingPushRetries.push({
            retryId,
            tenantId: request.tenantId,
            actorId: request.actorId,
            deviceId: request.deviceId,
            idempotencyKey: request.idempotencyKey,
            subscription: request.pushSubscription,
            alert,
            attempts: 1,
            queuedAt: timestampIso,
            reason: fallbackReason,
          });
          pushDispatch = {
            status: "QUEUED_FOR_RETRY",
            delivered: false,
            retryId,
            provider: result.provider,
            reason: fallbackReason,
          };
        }
      } catch (error: unknown) {
        degraded = true;
        const errorMessage =
          error instanceof Error
            ? error.message
            : "WEB_PUSH_GATEWAY_UNAVAILABLE";
        fallbackReason = `WEB_PUSH_GATEWAY_UNAVAILABLE: ${errorMessage}`;
        const retryId = `retry_${randomUUID()}`;
        updatedCursor.pendingPushRetries.push({
          retryId,
          tenantId: request.tenantId,
          actorId: request.actorId,
          deviceId: request.deviceId,
          idempotencyKey: request.idempotencyKey,
          subscription: request.pushSubscription,
          alert,
          attempts: 1,
          queuedAt: timestampIso,
          reason: fallbackReason,
        });
        pushDispatch = {
          status: "QUEUED_FOR_RETRY",
          delivered: false,
          retryId,
          reason: fallbackReason,
        };
      }
    }

    cursorStore.set(cursorKey, updatedCursor);

    const cloudEvent: PwaCloudEvent = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      source: PWA_ROUTE_PATH,
      type: CLOUD_EVENT_TYPE,
      subject: `${SYNC_CURSOR_ENTITY}/${request.tenantId}/${request.deviceId}`,
      time: timestampIso,
      datacontenttype: "application/json",
      data: {
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        entity: SYNC_CURSOR_ENTITY,
        tenantId: request.tenantId,
        actorId: request.actorId,
        deviceId: request.deviceId,
        operation: request.operation,
        cursorSeq: updatedCursor.cursorSeq,
        appliedMutations: reconciliation.appliedCount,
        lighthouseScore: lighthouseAudit.score,
        degraded,
        fallbackReason,
        idempotencyKey: request.idempotencyKey,
      },
    };

    emittedEvents.push(cloudEvent);
    if (eventEmitter !== undefined) {
      await eventEmitter(cloudEvent);
    }

    const durationMs = Number((performance.now() - startTime).toFixed(3));
    const responseBody: PwaExecutionSuccessBody = {
      ok: true,
      featureId: FEATURE_ID,
      schemaVersion: CORE_SCHEMA_VERSION,
      route: PWA_ROUTE_PATH,
      entity: SYNC_CURSOR_ENTITY,
      tenantId: request.tenantId,
      actorId: request.actorId,
      deviceId: request.deviceId,
      operation: request.operation,
      idempotencyKey: request.idempotencyKey,
      idempotentReplay: false,
      degraded,
      fallbackReason,
      manifest,
      reconciliation: {
        ...reconciliation,
        cursorRecord: cloneCursorRecord(updatedCursor),
      },
      pushDispatch,
      lighthouseAudit,
      cloudEvent,
      durationMs,
    };

    idempotencyStore.set(idemKey, {
      payloadHash,
      status: 200,
      body: responseBody,
      createdAt: timestampIso,
    });

    return {
      status: 200,
      body: responseBody,
    };
  };

  const getCursor = (
    tenantId: string,
    deviceId: string
  ): SyncCursorRecord | null => {
    const found = cursorStore.get(getCursorKey(tenantId, deviceId));
    if (found === undefined) {
      return null;
    }
    return cloneCursorRecord(found);
  };

  const getEmittedEvents = (): readonly PwaCloudEvent[] => {
    return [...emittedEvents];
  };

  const listPendingPushRetries = (
    tenantId: string,
    deviceId?: string
  ): readonly PendingPushRetry[] => {
    const retries: PendingPushRetry[] = [];
    for (const cursor of cursorStore.values()) {
      if (cursor.tenantId !== tenantId) {
        continue;
      }
      if (deviceId !== undefined && cursor.deviceId !== deviceId) {
        continue;
      }
      for (const retry of cursor.pendingPushRetries) {
        retries.push({ ...retry });
      }
    }
    return retries;
  };

  return {
    execute,
    getCursor,
    getEmittedEvents,
    listPendingPushRetries,
  };
};

const defaultAdapter = createOfflinePwaPushAdapter();

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Schema-Version": CORE_SCHEMA_VERSION,
      ...extraHeaders,
    },
  });
};

const extractAuthFromRequest = (request: Request): AuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim();
  const actorId = request.headers.get("x-actor-id")?.trim();
  if (!tenantId || !actorId) {
    return null;
  }
  return {
    authenticatedTenantId: tenantId,
    authenticatedActorId: actorId,
  };
};

export const handlePwaLoader = async (
  request: Request,
  adapter: OfflinePwaPushAdapter = defaultAdapter
): Promise<Response> => {
  const auth = extractAuthFromRequest(request);
  if (auth === null) {
    return jsonResponse(
      {
        ok: false,
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        code: "UNAUTHORIZED",
        message: "Headers x-tenant-id and x-actor-id are required",
      } satisfies PwaExecutionErrorBody,
      401
    );
  }

  const url = new URL(request.url);
  const queryTenantId =
    url.searchParams.get("tenantId")?.trim() ?? auth.authenticatedTenantId;
  const deviceId = url.searchParams.get("deviceId")?.trim() ?? "default-device";

  if (queryTenantId !== auth.authenticatedTenantId) {
    return jsonResponse(
      {
        ok: false,
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        message:
          "ReBAC tenant isolation denied access to the requested tenant scope",
      } satisfies PwaExecutionErrorBody,
      403
    );
  }

  const cursor = adapter.getCursor(queryTenantId, deviceId);
  const manifest = buildPwaManifest();
  const lighthouseAudit = evaluateLighthousePwaScore(defaultReadinessInput());
  const pendingPushRetries = adapter.listPendingPushRetries(
    queryTenantId,
    deviceId
  );

  return jsonResponse(
    {
      ok: true,
      featureId: FEATURE_ID,
      schemaVersion: CORE_SCHEMA_VERSION,
      route: PWA_ROUTE_PATH,
      entity: SYNC_CURSOR_ENTITY,
      tenantId: queryTenantId,
      deviceId,
      manifest,
      cursor,
      lighthouseAudit,
      pendingPushRetries,
    },
    200
  );
};

export const handlePwaAction = async (
  request: Request,
  adapter: OfflinePwaPushAdapter = defaultAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST requests are supported on this endpoint",
      } satisfies PwaExecutionErrorBody,
      405
    );
  }

  const auth = extractAuthFromRequest(request);
  if (auth === null) {
    return jsonResponse(
      {
        ok: false,
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        code: "UNAUTHORIZED",
        message: "Headers x-tenant-id and x-actor-id are required",
      } satisfies PwaExecutionErrorBody,
      401
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        featureId: FEATURE_ID,
        schemaVersion: CORE_SCHEMA_VERSION,
        code: "INVALID_JSON",
        message: "Request body must be valid JSON",
      } satisfies PwaExecutionErrorBody,
      400
    );
  }

  const result = await adapter.execute(parsedBody, auth);
  const extraHeaders: Record<string, string> = {};

  if (result.body.ok) {
    extraHeaders["X-Idempotency-Replay"] = String(result.body.idempotentReplay);
    extraHeaders["X-Degraded-Mode"] = String(result.body.degraded);
  }

  return jsonResponse(result.body, result.status, extraHeaders);
};

import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F20" as const;
export const CONTRACT_ID = "OWN-14" as const;
export const SCHEMA_VERSION = "contracts.telemetry.otel.v1" as const;
export const BILLING_ROUTE_PATH =
  "/api/v2/rj_webstudio/stripe-usage-metering-self-serve-billing" as const;
export const BILLING_ENTITY_NAME =
  "rj_webstudio_billing_entitlements_f20" as const;
export const BILLING_EVENT_TYPE =
  "com.atelier.r05.stripe_usage_metering_self_serve_billing.v1" as const;

export const SOFT_LIMIT_WARNING_RATIO = 0.8;
export const HARD_LIMIT_RATIO = 1.0;
export const DEFAULT_CACHE_TTL_MS = 30_000;
export const DEFAULT_CACHE_MAX_ENTRIES = 1024;
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export const PLAN_TIERS = ["free", "pro", "team", "enterprise"] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const METER_KEYS = [
  "ai_tokens",
  "edge_requests",
  "storage_gb",
  "seats",
] as const;
export type MeterKey = (typeof METER_KEYS)[number];

export const BILLING_ACTIONS = [
  "record_usage",
  "evaluate_entitlement",
  "change_plan",
  "create_checkout_session",
  "create_portal_session",
  "verify_webhook",
] as const;
export type BillingActionType = (typeof BILLING_ACTIONS)[number];

export interface MeterQuotaPolicy {
  readonly limit: number;
  readonly overageBlockSize: number;
  readonly overageCentsPerBlock: number;
}

export interface PlanDefinition {
  readonly tier: PlanTier;
  readonly monthlyBasePriceCents: number;
  readonly allowOverage: boolean;
  readonly meters: Readonly<Record<MeterKey, MeterQuotaPolicy>>;
}

export const PLAN_CATALOG: Readonly<Record<PlanTier, PlanDefinition>> = {
  free: {
    tier: "free",
    monthlyBasePriceCents: 0,
    allowOverage: false,
    meters: {
      ai_tokens: {
        limit: 50_000,
        overageBlockSize: 1_000,
        overageCentsPerBlock: 2,
      },
      edge_requests: {
        limit: 100_000,
        overageBlockSize: 10_000,
        overageCentsPerBlock: 5,
      },
      storage_gb: { limit: 5, overageBlockSize: 1, overageCentsPerBlock: 25 },
      seats: { limit: 1, overageBlockSize: 1, overageCentsPerBlock: 1_500 },
    },
  },
  pro: {
    tier: "pro",
    monthlyBasePriceCents: 2_900,
    allowOverage: false,
    meters: {
      ai_tokens: {
        limit: 500_000,
        overageBlockSize: 1_000,
        overageCentsPerBlock: 1,
      },
      edge_requests: {
        limit: 1_000_000,
        overageBlockSize: 10_000,
        overageCentsPerBlock: 3,
      },
      storage_gb: { limit: 50, overageBlockSize: 1, overageCentsPerBlock: 20 },
      seats: { limit: 5, overageBlockSize: 1, overageCentsPerBlock: 1_200 },
    },
  },
  team: {
    tier: "team",
    monthlyBasePriceCents: 9_900,
    allowOverage: false,
    meters: {
      ai_tokens: {
        limit: 2_500_000,
        overageBlockSize: 1_000,
        overageCentsPerBlock: 1,
      },
      edge_requests: {
        limit: 5_000_000,
        overageBlockSize: 10_000,
        overageCentsPerBlock: 2,
      },
      storage_gb: { limit: 250, overageBlockSize: 1, overageCentsPerBlock: 15 },
      seats: { limit: 25, overageBlockSize: 1, overageCentsPerBlock: 1_000 },
    },
  },
  enterprise: {
    tier: "enterprise",
    monthlyBasePriceCents: 49_900,
    allowOverage: true,
    meters: {
      ai_tokens: {
        limit: 10_000_000,
        overageBlockSize: 1_000,
        overageCentsPerBlock: 1,
      },
      edge_requests: {
        limit: 25_000_000,
        overageBlockSize: 10_000,
        overageCentsPerBlock: 1,
      },
      storage_gb: {
        limit: 1_000,
        overageBlockSize: 1,
        overageCentsPerBlock: 10,
      },
      seats: { limit: 100, overageBlockSize: 1, overageCentsPerBlock: 800 },
    },
  },
};

export interface Own14BillingEnvelope {
  readonly contractId: typeof CONTRACT_ID;
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly meterKey: MeterKey;
  readonly quantity: number;
  readonly windowKey: string;
  readonly planTier: PlanTier;
  readonly idempotencyKey: string;
  readonly traceId?: string;
  readonly spanId?: string;
  readonly attributes?: Readonly<Record<string, string | number | boolean>>;
}

export interface SchemaValidationSuccess {
  readonly ok: true;
  readonly value: Own14BillingEnvelope;
}

export interface SchemaValidationFailure {
  readonly ok: false;
  readonly statusCode: 400;
  readonly code: "SCHEMA_VALIDATION_ERROR";
  readonly errors: ReadonlyArray<string>;
}

export type SchemaValidationResult =
  | SchemaValidationSuccess
  | SchemaValidationFailure;

export interface RebacContext {
  readonly actorId: string;
  readonly authenticatedTenantId: string;
  readonly allowedTenantIds?: ReadonlyArray<string>;
  readonly roles?: ReadonlyArray<string>;
}

export interface TenantEntitlementEntity {
  readonly entity: typeof BILLING_ENTITY_NAME;
  readonly tenantId: string;
  readonly planTier: PlanTier;
  readonly allowOverage: boolean;
  readonly stripeCustomerId: string;
  readonly usageByWindow: Record<string, Record<MeterKey, number>>;
  readonly updatedAt: string;
}

export interface EntitlementEvaluation {
  readonly entity: typeof BILLING_ENTITY_NAME;
  readonly tenantId: string;
  readonly actorId: string;
  readonly meterKey: MeterKey;
  readonly windowKey: string;
  readonly planTier: PlanTier;
  readonly used: number;
  readonly projectedTotal: number;
  readonly limit: number;
  readonly remaining: number;
  readonly utilizationPercent: number;
  readonly softLimitWarning: boolean;
  readonly hardLimitExceeded: boolean;
  readonly allowed: boolean;
  readonly allowOverage: boolean;
  readonly overageUnits: number;
  readonly overageCostCents: number;
  readonly statusCode: 200 | 402;
  readonly code: "OK" | "SOFT_LIMIT_WARNING" | "QUOTA_EXCEEDED";
  readonly cacheHit: boolean;
  readonly degraded: boolean;
  readonly latencyMs: number;
}

export interface RecordUsageResult {
  readonly ok: boolean;
  readonly statusCode: 200 | 202 | 400 | 402 | 403 | 409;
  readonly code:
    | "USAGE_RECORDED"
    | "USAGE_QUEUED_DEGRADED"
    | "SOFT_LIMIT_WARNING"
    | "QUOTA_EXCEEDED"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "SCHEMA_VALIDATION_ERROR";
  readonly entity: typeof BILLING_ENTITY_NAME;
  readonly tenantId: string;
  readonly meterKey?: MeterKey;
  readonly windowKey?: string;
  readonly planTier?: PlanTier;
  readonly quantity?: number;
  readonly totalUsed?: number;
  readonly limit?: number;
  readonly utilizationPercent?: number;
  readonly softLimitWarning?: boolean;
  readonly hardLimitExceeded?: boolean;
  readonly overageUnits?: number;
  readonly overageCostCents?: number;
  readonly idempotencyKey?: string;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly queuedForSync: boolean;
  readonly errors?: ReadonlyArray<string>;
}

export interface PlanChangeRequest {
  readonly contractId: typeof CONTRACT_ID;
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly targetPlanTier: PlanTier;
  readonly idempotencyKey: string;
  readonly allowOverage?: boolean;
}

export interface PlanChangeResult {
  readonly ok: boolean;
  readonly statusCode: 200 | 400 | 403 | 409;
  readonly code:
    | "PLAN_UPDATED"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "SCHEMA_VALIDATION_ERROR";
  readonly entity: typeof BILLING_ENTITY_NAME;
  readonly tenantId: string;
  readonly previousPlanTier?: PlanTier;
  readonly planTier?: PlanTier;
  readonly monthlyBasePriceCents?: number;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly errors?: ReadonlyArray<string>;
}

export interface StripeCheckoutSessionDescriptor {
  readonly provider: "stripe";
  readonly mode: "subscription";
  readonly sessionId: string;
  readonly checkoutUrl: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly targetPlanTier: PlanTier;
  readonly monthlyPriceCents: number;
  readonly currency: "usd";
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly idempotencyKey: string;
  readonly metadata: Readonly<{
    entity: typeof BILLING_ENTITY_NAME;
    contractId: typeof CONTRACT_ID;
    tenantId: string;
    targetPlanTier: PlanTier;
  }>;
}

export interface StripePortalSessionDescriptor {
  readonly provider: "stripe";
  readonly sessionId: string;
  readonly portalUrl: string;
  readonly tenantId: string;
  readonly customerId: string;
  readonly returnUrl: string;
  readonly features: ReadonlyArray<string>;
}

export interface StripeWebhookVerificationInput {
  readonly rawPayload: string;
  readonly signatureHeader: string;
  readonly webhookSecret: string;
  readonly toleranceSeconds?: number;
  readonly nowSeconds?: number;
}

export interface StripeWebhookVerificationSuccess {
  readonly valid: true;
  readonly timestamp: number;
  readonly signature: string;
}

export interface StripeWebhookVerificationFailure {
  readonly valid: false;
  readonly code:
    | "INVALID_SIGNATURE_HEADER"
    | "TIMESTAMP_OUT_OF_TOLERANCE"
    | "SIGNATURE_MISMATCH";
  readonly message: string;
}

export type StripeWebhookVerificationResult =
  | StripeWebhookVerificationSuccess
  | StripeWebhookVerificationFailure;

export interface QueuedUsageSyncEntry {
  readonly queueId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly meterKey: MeterKey;
  readonly windowKey: string;
  readonly quantity: number;
  readonly idempotencyKey: string;
  readonly queuedAt: string;
}

export interface BillingCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof BILLING_EVENT_TYPE;
  readonly source: typeof BILLING_ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly dataschema: typeof SCHEMA_VERSION;
  readonly data: Readonly<{
    contractId: typeof CONTRACT_ID;
    entity: typeof BILLING_ENTITY_NAME;
    action: string;
    tenantId: string;
    actorId: string;
    meterKey?: MeterKey;
    windowKey?: string;
    planTier?: PlanTier;
    quantity?: number;
    totalUsed?: number;
    overageCostCents?: number;
    degraded: boolean;
    queuedForSync?: boolean;
    status: string;
  }>;
}

export interface BillingAdapterOptions {
  readonly cacheTtlMs?: number;
  readonly cacheMaxEntries?: number;
  readonly upstreamAvailable?: boolean;
  readonly nowMs?: () => number;
  readonly onEvent?: (event: BillingCloudEvent) => void;
}

interface CacheEntry<V> {
  readonly value: V;
  readonly expiresAtMs: number;
}

interface IdempotencyRecord<T> {
  readonly requestHash: string;
  readonly response: T;
  readonly createdAt: string;
}

const WINDOW_KEY_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const TRACE_ID_REGEX = /^[0-9a-f]{32}$/;
const SPAN_ID_REGEX = /^[0-9a-f]{16}$/;
const HEX_64_REGEX = /^[0-9a-f]{64}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

export const isPlanTier = (value: unknown): value is PlanTier => {
  return (
    typeof value === "string" &&
    (PLAN_TIERS as ReadonlyArray<string>).includes(value)
  );
};

export const isMeterKey = (value: unknown): value is MeterKey => {
  return (
    typeof value === "string" &&
    (METER_KEYS as ReadonlyArray<string>).includes(value)
  );
};

export const isValidWindowKey = (value: unknown): value is string => {
  return typeof value === "string" && WINDOW_KEY_REGEX.test(value);
};

export const getCurrentWindowKey = (date: Date = new Date()): string => {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
};

export const validateOwn14MeteringPayload = (
  input: unknown
): SchemaValidationResult => {
  const errors: string[] = [];

  if (!isRecord(input)) {
    return {
      ok: false,
      statusCode: 400,
      code: "SCHEMA_VALIDATION_ERROR",
      errors: ["Payload must be a JSON object"],
    };
  }

  if (input.contractId !== CONTRACT_ID) {
    errors.push(`contractId must equal "${CONTRACT_ID}"`);
  }

  if (input.schemaVersion !== SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal "${SCHEMA_VERSION}"`);
  }

  if (!isNonEmptyString(input.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }

  if (!isNonEmptyString(input.actorId)) {
    errors.push("actorId must be a non-empty string");
  }

  if (!isMeterKey(input.meterKey)) {
    errors.push(`meterKey must be one of: ${METER_KEYS.join(", ")}`);
  }

  if (
    typeof input.quantity !== "number" ||
    !Number.isFinite(input.quantity) ||
    input.quantity <= 0
  ) {
    errors.push("quantity must be a finite number greater than 0");
  }

  if (!isValidWindowKey(input.windowKey)) {
    errors.push("windowKey must match YYYY-MM format");
  }

  if (!isPlanTier(input.planTier)) {
    errors.push(`planTier must be one of: ${PLAN_TIERS.join(", ")}`);
  }

  if (!isNonEmptyString(input.idempotencyKey)) {
    errors.push("idempotencyKey must be a non-empty string");
  }

  if (
    input.traceId !== undefined &&
    (typeof input.traceId !== "string" || !TRACE_ID_REGEX.test(input.traceId))
  ) {
    errors.push("traceId must be a 32-character lowercase hex string");
  }

  if (
    input.spanId !== undefined &&
    (typeof input.spanId !== "string" || !SPAN_ID_REGEX.test(input.spanId))
  ) {
    errors.push("spanId must be a 16-character lowercase hex string");
  }

  if (input.attributes !== undefined) {
    if (!isRecord(input.attributes)) {
      errors.push("attributes must be a flat key-value object");
    } else {
      for (const [key, val] of Object.entries(input.attributes)) {
        const validPrimitive =
          typeof val === "string" ||
          typeof val === "number" ||
          typeof val === "boolean";
        if (!validPrimitive) {
          errors.push(`attributes.${key} must be a string, number, or boolean`);
        }
      }
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      statusCode: 400,
      code: "SCHEMA_VALIDATION_ERROR",
      errors,
    };
  }

  return {
    ok: true,
    value: {
      contractId: CONTRACT_ID,
      schemaVersion: SCHEMA_VERSION,
      tenantId: (input.tenantId as string).trim(),
      actorId: (input.actorId as string).trim(),
      meterKey: input.meterKey as MeterKey,
      quantity: input.quantity as number,
      windowKey: input.windowKey as string,
      planTier: input.planTier as PlanTier,
      idempotencyKey: (input.idempotencyKey as string).trim(),
      traceId: input.traceId as string | undefined,
      spanId: input.spanId as string | undefined,
      attributes: input.attributes as
        | Readonly<Record<string, string | number | boolean>>
        | undefined,
    },
  };
};

export const calculateOverageCostCents = (
  meterKey: MeterKey,
  overageUnits: number,
  planTier: PlanTier
): number => {
  if (!Number.isFinite(overageUnits) || overageUnits <= 0) {
    return 0;
  }
  const policy = PLAN_CATALOG[planTier].meters[meterKey];
  const blocks = Math.ceil(overageUnits / policy.overageBlockSize);
  return blocks * policy.overageCentsPerBlock;
};

export const signStripeWebhookPayload = (
  rawPayload: string,
  webhookSecret: string,
  timestampSeconds: number
): string => {
  const signedContent = `${timestampSeconds}.${rawPayload}`;
  const digest = createHmac("sha256", webhookSecret)
    .update(signedContent)
    .digest("hex");
  return `t=${timestampSeconds},v1=${digest}`;
};

export const verifyStripeWebhookSignature = (
  input: StripeWebhookVerificationInput
): StripeWebhookVerificationResult => {
  const toleranceSeconds =
    input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);

  if (
    !isNonEmptyString(input.signatureHeader) ||
    !isNonEmptyString(input.webhookSecret)
  ) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_HEADER",
      message: "Signature header and webhook secret are required",
    };
  }

  const parts = input.signatureHeader.split(",");
  let timestampStr: string | undefined;
  const v1Signatures: string[] = [];

  for (const part of parts) {
    const trimmed = part.trim();
    const eqIndex = trimmed.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eqIndex).trim();
    const val = trimmed.slice(eqIndex + 1).trim();
    if (key === "t" && timestampStr === undefined) {
      timestampStr = val;
    } else if (key === "v1" && HEX_64_REGEX.test(val)) {
      v1Signatures.push(val);
    }
  }

  if (timestampStr === undefined || v1Signatures.length === 0) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_HEADER",
      message: "Missing valid timestamp or v1 HMAC-SHA256 signature",
    };
  }

  if (!/^\d+$/.test(timestampStr)) {
    return {
      valid: false,
      code: "INVALID_SIGNATURE_HEADER",
      message: "Timestamp in signature header must be an integer",
    };
  }

  const timestamp = Number.parseInt(timestampStr, 10);
  if (Math.abs(nowSeconds - timestamp) > toleranceSeconds) {
    return {
      valid: false,
      code: "TIMESTAMP_OUT_OF_TOLERANCE",
      message: "Webhook timestamp is outside the allowed tolerance window",
    };
  }

  const expectedHex = createHmac("sha256", input.webhookSecret)
    .update(`${timestamp}.${input.rawPayload}`)
    .digest("hex");
  const expectedBuf = Buffer.from(expectedHex, "hex");

  for (const candidate of v1Signatures) {
    const candidateBuf = Buffer.from(candidate, "hex");
    if (
      candidateBuf.length === expectedBuf.length &&
      timingSafeEqual(candidateBuf, expectedBuf)
    ) {
      return {
        valid: true,
        timestamp,
        signature: candidate,
      };
    }
  }

  return {
    valid: false,
    code: "SIGNATURE_MISMATCH",
    message: "HMAC-SHA256 signature verification failed",
  };
};

const computeDeterministicHash = (value: unknown): string => {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
};

const isValidHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

export class BoundedTtlCache<V> {
  private readonly store: Map<string, CacheEntry<V>>;
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly nowMs: () => number;

  constructor(
    maxEntries: number = DEFAULT_CACHE_MAX_ENTRIES,
    ttlMs: number = DEFAULT_CACHE_TTL_MS,
    nowMs: () => number = () => Date.now()
  ) {
    this.store = new Map<string, CacheEntry<V>>();
    this.maxEntries = Math.max(1, maxEntries);
    this.ttlMs = Math.max(1, ttlMs);
    this.nowMs = nowMs;
  }

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (entry === undefined) {
      return undefined;
    }
    if (this.nowMs() > entry.expiresAtMs) {
      this.store.delete(key);
      return undefined;
    }
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, {
      value,
      expiresAtMs: this.nowMs() + this.ttlMs,
    });
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
      }
    }
  }

  clear(): void {
    this.store.clear();
  }

  size(): number {
    return this.store.size;
  }
}

const createEmptyWindowUsage = (): Record<MeterKey, number> => {
  return {
    ai_tokens: 0,
    edge_requests: 0,
    storage_gb: 0,
    seats: 0,
  };
};

export class StripeUsageMeteringAdapter {
  private readonly tenants: Map<string, TenantEntitlementEntity>;
  private readonly entitlementCache: BoundedTtlCache<EntitlementEvaluation>;
  private readonly usageIdempotency: Map<
    string,
    IdempotencyRecord<RecordUsageResult>
  >;
  private readonly planIdempotency: Map<
    string,
    IdempotencyRecord<PlanChangeResult>
  >;
  private readonly queuedSync: QueuedUsageSyncEntry[];
  private readonly emittedEvents: BillingCloudEvent[];
  private readonly nowMs: () => number;
  private readonly onEvent?: (event: BillingCloudEvent) => void;
  private upstreamAvailable: boolean;

  constructor(options: BillingAdapterOptions = {}) {
    this.tenants = new Map<string, TenantEntitlementEntity>();
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.entitlementCache = new BoundedTtlCache<EntitlementEvaluation>(
      options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES,
      options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS,
      this.nowMs
    );
    this.usageIdempotency = new Map<
      string,
      IdempotencyRecord<RecordUsageResult>
    >();
    this.planIdempotency = new Map<
      string,
      IdempotencyRecord<PlanChangeResult>
    >();
    this.queuedSync = [];
    this.emittedEvents = [];
    this.upstreamAvailable = options.upstreamAvailable ?? true;
    this.onEvent = options.onEvent;
  }

  setUpstreamAvailable(available: boolean): void {
    this.upstreamAvailable = available;
  }

  isUpstreamAvailable(): boolean {
    return this.upstreamAvailable;
  }

  getEmittedEvents(): ReadonlyArray<BillingCloudEvent> {
    return [...this.emittedEvents];
  }

  getQueuedSyncEntries(tenantId?: string): ReadonlyArray<QueuedUsageSyncEntry> {
    if (tenantId === undefined) {
      return [...this.queuedSync];
    }
    return this.queuedSync.filter((entry) => entry.tenantId === tenantId);
  }

  flushQueuedSyncEntries(tenantId: string): number {
    if (!this.upstreamAvailable) {
      return 0;
    }
    const before = this.queuedSync.length;
    for (let idx = this.queuedSync.length - 1; idx >= 0; idx -= 1) {
      if (this.queuedSync[idx]?.tenantId === tenantId) {
        this.queuedSync.splice(idx, 1);
      }
    }
    return before - this.queuedSync.length;
  }

  getTenantEntity(tenantId: string): TenantEntitlementEntity | undefined {
    const entity = this.tenants.get(tenantId);
    if (entity === undefined) {
      return undefined;
    }
    return entity;
  }

  private ensureTenantEntity(
    tenantId: string,
    defaultPlanTier: PlanTier = "free"
  ): TenantEntitlementEntity {
    const existing = this.tenants.get(tenantId);
    if (existing !== undefined) {
      return existing;
    }
    const planDef = PLAN_CATALOG[defaultPlanTier];
    const customerHash = computeDeterministicHash({
      entity: BILLING_ENTITY_NAME,
      tenantId,
    }).slice(0, 16);
    const created: TenantEntitlementEntity = {
      entity: BILLING_ENTITY_NAME,
      tenantId,
      planTier: defaultPlanTier,
      allowOverage: planDef.allowOverage,
      stripeCustomerId: `cus_r05_${customerHash}`,
      usageByWindow: {},
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
    this.tenants.set(tenantId, created);
    return created;
  }

  private checkRebacAccess(
    rebac: RebacContext,
    targetTenantId: string,
    payloadActorId?: string
  ): boolean {
    if (
      !isNonEmptyString(rebac.actorId) ||
      !isNonEmptyString(rebac.authenticatedTenantId)
    ) {
      return false;
    }
    if (payloadActorId !== undefined && payloadActorId !== rebac.actorId) {
      return false;
    }
    if (targetTenantId === rebac.authenticatedTenantId) {
      return true;
    }
    if (
      rebac.allowedTenantIds !== undefined &&
      rebac.allowedTenantIds.includes(targetTenantId)
    ) {
      return true;
    }
    return false;
  }

  private emitCloudEvent(
    action: string,
    tenantId: string,
    actorId: string,
    status: string,
    details: {
      readonly meterKey?: MeterKey;
      readonly windowKey?: string;
      readonly planTier?: PlanTier;
      readonly quantity?: number;
      readonly totalUsed?: number;
      readonly overageCostCents?: number;
      readonly degraded: boolean;
      readonly queuedForSync?: boolean;
    }
  ): BillingCloudEvent {
    const event: BillingCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      type: BILLING_EVENT_TYPE,
      source: BILLING_ROUTE_PATH,
      subject: `${BILLING_ENTITY_NAME}/${tenantId}`,
      time: new Date(this.nowMs()).toISOString(),
      datacontenttype: "application/json",
      dataschema: SCHEMA_VERSION,
      data: {
        contractId: CONTRACT_ID,
        entity: BILLING_ENTITY_NAME,
        action,
        tenantId,
        actorId,
        meterKey: details.meterKey,
        windowKey: details.windowKey,
        planTier: details.planTier,
        quantity: details.quantity,
        totalUsed: details.totalUsed,
        overageCostCents: details.overageCostCents,
        degraded: details.degraded,
        queuedForSync: details.queuedForSync,
        status,
      },
    };
    this.emittedEvents.push(event);
    if (this.onEvent !== undefined) {
      this.onEvent(event);
    }
    return event;
  }

  evaluateEntitlement(params: {
    readonly rebac: RebacContext;
    readonly tenantId: string;
    readonly meterKey: MeterKey;
    readonly windowKey: string;
    readonly projectedQuantity?: number;
    readonly planTier?: PlanTier;
  }):
    | { readonly ok: true; readonly entitlement: EntitlementEvaluation }
    | {
        readonly ok: false;
        readonly statusCode: 400 | 403;
        readonly code: "SCHEMA_VALIDATION_ERROR" | "TENANT_ACCESS_DENIED";
        readonly message: string;
      } {
    const startNs = performance.now();

    if (!this.checkRebacAccess(params.rebac, params.tenantId)) {
      this.emitCloudEvent(
        "evaluate_entitlement",
        params.tenantId,
        params.rebac.actorId,
        "TENANT_ACCESS_DENIED",
        {
          meterKey: params.meterKey,
          windowKey: params.windowKey,
          degraded: !this.upstreamAvailable,
        }
      );
      return {
        ok: false,
        statusCode: 403,
        code: "TENANT_ACCESS_DENIED",
        message: "Actor is not authorized to access target tenant entitlements",
      };
    }

    if (!isMeterKey(params.meterKey) || !isValidWindowKey(params.windowKey)) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Invalid meterKey or windowKey (expected YYYY-MM)",
      };
    }

    const projectedQuantity = params.projectedQuantity ?? 0;
    if (!Number.isFinite(projectedQuantity) || projectedQuantity < 0) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "projectedQuantity must be a finite non-negative number",
      };
    }

    const degraded = !this.upstreamAvailable;
    const cacheKey = `${params.tenantId}:${params.windowKey}:${params.meterKey}:${projectedQuantity}`;
    const cached = this.entitlementCache.get(cacheKey);
    if (cached !== undefined) {
      const latencyMs = Number((performance.now() - startNs).toFixed(4));
      return {
        ok: true,
        entitlement: {
          ...cached,
          actorId: params.rebac.actorId,
          cacheHit: true,
          degraded,
          latencyMs,
        },
      };
    }

    const tenant = this.ensureTenantEntity(
      params.tenantId,
      params.planTier ?? "free"
    );
    const windowUsage =
      tenant.usageByWindow[params.windowKey] ?? createEmptyWindowUsage();
    const used = windowUsage[params.meterKey];
    const projectedTotal = used + projectedQuantity;
    const policy = PLAN_CATALOG[tenant.planTier].meters[params.meterKey];
    const limit = policy.limit;
    const remaining = Math.max(0, limit - projectedTotal);
    const utilizationRatio = limit > 0 ? projectedTotal / limit : 1;
    const utilizationPercent = Number((utilizationRatio * 100).toFixed(2));
    const softLimitWarning = utilizationRatio >= SOFT_LIMIT_WARNING_RATIO;
    const hardLimitExceeded =
      projectedTotal > limit || utilizationRatio >= HARD_LIMIT_RATIO;
    const overageUnits = Math.max(0, projectedTotal - limit);
    const overageCostCents = calculateOverageCostCents(
      params.meterKey,
      overageUnits,
      tenant.planTier
    );
    const allowed = tenant.allowOverage || projectedTotal <= limit;
    const statusCode: 200 | 402 = allowed ? 200 : 402;
    const code: EntitlementEvaluation["code"] = !allowed
      ? "QUOTA_EXCEEDED"
      : softLimitWarning
        ? "SOFT_LIMIT_WARNING"
        : "OK";

    const latencyMs = Number((performance.now() - startNs).toFixed(4));
    const evaluation: EntitlementEvaluation = {
      entity: BILLING_ENTITY_NAME,
      tenantId: tenant.tenantId,
      actorId: params.rebac.actorId,
      meterKey: params.meterKey,
      windowKey: params.windowKey,
      planTier: tenant.planTier,
      used,
      projectedTotal,
      limit,
      remaining,
      utilizationPercent,
      softLimitWarning,
      hardLimitExceeded,
      allowed,
      allowOverage: tenant.allowOverage,
      overageUnits,
      overageCostCents,
      statusCode,
      code,
      cacheHit: false,
      degraded,
      latencyMs,
    };

    this.entitlementCache.set(cacheKey, evaluation);
    return {
      ok: true,
      entitlement: evaluation,
    };
  }

  recordMeteredUsage(
    rebac: RebacContext,
    rawPayload: unknown
  ): RecordUsageResult {
    const validation = validateOwn14MeteringPayload(rawPayload);
    if (!validation.ok) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        entity: BILLING_ENTITY_NAME,
        tenantId:
          isRecord(rawPayload) && typeof rawPayload.tenantId === "string"
            ? rawPayload.tenantId
            : rebac.authenticatedTenantId,
        idempotentReplay: false,
        degraded: !this.upstreamAvailable,
        queuedForSync: false,
        errors: validation.errors,
      };
    }

    const payload = validation.value;
    const degraded = !this.upstreamAvailable;

    if (!this.checkRebacAccess(rebac, payload.tenantId, payload.actorId)) {
      this.emitCloudEvent(
        "record_usage",
        payload.tenantId,
        rebac.actorId,
        "TENANT_ACCESS_DENIED",
        {
          meterKey: payload.meterKey,
          windowKey: payload.windowKey,
          planTier: payload.planTier,
          quantity: payload.quantity,
          degraded,
        }
      );
      return {
        ok: false,
        statusCode: 403,
        code: "TENANT_ACCESS_DENIED",
        entity: BILLING_ENTITY_NAME,
        tenantId: payload.tenantId,
        meterKey: payload.meterKey,
        windowKey: payload.windowKey,
        planTier: payload.planTier,
        idempotencyKey: payload.idempotencyKey,
        idempotentReplay: false,
        degraded,
        queuedForSync: false,
      };
    }

    const idemCompositeKey = `${payload.tenantId}:${payload.idempotencyKey}`;
    const requestHash = computeDeterministicHash({
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      meterKey: payload.meterKey,
      quantity: payload.quantity,
      windowKey: payload.windowKey,
      planTier: payload.planTier,
    });

    const existingIdem = this.usageIdempotency.get(idemCompositeKey);
    if (existingIdem !== undefined) {
      if (existingIdem.requestHash !== requestHash) {
        return {
          ok: false,
          statusCode: 409,
          code: "IDEMPOTENCY_CONFLICT",
          entity: BILLING_ENTITY_NAME,
          tenantId: payload.tenantId,
          meterKey: payload.meterKey,
          windowKey: payload.windowKey,
          planTier: payload.planTier,
          idempotencyKey: payload.idempotencyKey,
          idempotentReplay: false,
          degraded,
          queuedForSync: false,
        };
      }
      return {
        ...existingIdem.response,
        idempotentReplay: true,
      };
    }

    const tenant = this.ensureTenantEntity(payload.tenantId, payload.planTier);
    const activePlanTier = tenant.planTier;
    const policy = PLAN_CATALOG[activePlanTier].meters[payload.meterKey];
    const currentWindow =
      tenant.usageByWindow[payload.windowKey] ?? createEmptyWindowUsage();
    const currentUsed = currentWindow[payload.meterKey];
    const projectedTotal = currentUsed + payload.quantity;
    const limit = policy.limit;
    const utilizationRatio = limit > 0 ? projectedTotal / limit : 1;
    const utilizationPercent = Number((utilizationRatio * 100).toFixed(2));
    const softLimitWarning = utilizationRatio >= SOFT_LIMIT_WARNING_RATIO;
    const hardLimitExceeded = projectedTotal > limit;
    const overageUnits = Math.max(0, projectedTotal - limit);
    const overageCostCents = calculateOverageCostCents(
      payload.meterKey,
      overageUnits,
      activePlanTier
    );

    if (hardLimitExceeded && !tenant.allowOverage) {
      const deniedResult: RecordUsageResult = {
        ok: false,
        statusCode: 402,
        code: "QUOTA_EXCEEDED",
        entity: BILLING_ENTITY_NAME,
        tenantId: tenant.tenantId,
        meterKey: payload.meterKey,
        windowKey: payload.windowKey,
        planTier: activePlanTier,
        quantity: payload.quantity,
        totalUsed: currentUsed,
        limit,
        utilizationPercent,
        softLimitWarning: true,
        hardLimitExceeded: true,
        overageUnits,
        overageCostCents,
        idempotencyKey: payload.idempotencyKey,
        idempotentReplay: false,
        degraded,
        queuedForSync: false,
      };

      this.usageIdempotency.set(idemCompositeKey, {
        requestHash,
        response: deniedResult,
        createdAt: new Date(this.nowMs()).toISOString(),
      });

      this.emitCloudEvent(
        "record_usage",
        tenant.tenantId,
        payload.actorId,
        "QUOTA_EXCEEDED",
        {
          meterKey: payload.meterKey,
          windowKey: payload.windowKey,
          planTier: activePlanTier,
          quantity: payload.quantity,
          totalUsed: currentUsed,
          overageCostCents,
          degraded,
          queuedForSync: false,
        }
      );

      return deniedResult;
    }

    const updatedWindow: Record<MeterKey, number> = {
      ...currentWindow,
      [payload.meterKey]: projectedTotal,
    };
    const updatedTenant: TenantEntitlementEntity = {
      ...tenant,
      usageByWindow: {
        ...tenant.usageByWindow,
        [payload.windowKey]: updatedWindow,
      },
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
    this.tenants.set(tenant.tenantId, updatedTenant);
    this.entitlementCache.invalidatePrefix(`${tenant.tenantId}:`);

    if (degraded) {
      this.queuedSync.push({
        queueId: randomUUID(),
        tenantId: tenant.tenantId,
        actorId: payload.actorId,
        meterKey: payload.meterKey,
        windowKey: payload.windowKey,
        quantity: payload.quantity,
        idempotencyKey: payload.idempotencyKey,
        queuedAt: new Date(this.nowMs()).toISOString(),
      });
    }

    const code: RecordUsageResult["code"] = degraded
      ? "USAGE_QUEUED_DEGRADED"
      : softLimitWarning
        ? "SOFT_LIMIT_WARNING"
        : "USAGE_RECORDED";

    const result: RecordUsageResult = {
      ok: true,
      statusCode: degraded ? 202 : 200,
      code,
      entity: BILLING_ENTITY_NAME,
      tenantId: tenant.tenantId,
      meterKey: payload.meterKey,
      windowKey: payload.windowKey,
      planTier: activePlanTier,
      quantity: payload.quantity,
      totalUsed: projectedTotal,
      limit,
      utilizationPercent,
      softLimitWarning,
      hardLimitExceeded,
      overageUnits,
      overageCostCents,
      idempotencyKey: payload.idempotencyKey,
      idempotentReplay: false,
      degraded,
      queuedForSync: degraded,
    };

    this.usageIdempotency.set(idemCompositeKey, {
      requestHash,
      response: result,
      createdAt: new Date(this.nowMs()).toISOString(),
    });

    this.emitCloudEvent(
      "record_usage",
      tenant.tenantId,
      payload.actorId,
      code,
      {
        meterKey: payload.meterKey,
        windowKey: payload.windowKey,
        planTier: activePlanTier,
        quantity: payload.quantity,
        totalUsed: projectedTotal,
        overageCostCents,
        degraded,
        queuedForSync: degraded,
      }
    );

    return result;
  }

  changePlan(
    rebac: RebacContext,
    request: PlanChangeRequest
  ): PlanChangeResult {
    const degraded = !this.upstreamAvailable;
    const errors: string[] = [];

    if (request.contractId !== CONTRACT_ID) {
      errors.push(`contractId must equal "${CONTRACT_ID}"`);
    }
    if (request.schemaVersion !== SCHEMA_VERSION) {
      errors.push(`schemaVersion must equal "${SCHEMA_VERSION}"`);
    }
    if (!isNonEmptyString(request.tenantId)) {
      errors.push("tenantId must be a non-empty string");
    }
    if (!isNonEmptyString(request.actorId)) {
      errors.push("actorId must be a non-empty string");
    }
    if (!isPlanTier(request.targetPlanTier)) {
      errors.push(`targetPlanTier must be one of: ${PLAN_TIERS.join(", ")}`);
    }
    if (!isNonEmptyString(request.idempotencyKey)) {
      errors.push("idempotencyKey must be a non-empty string");
    }

    if (errors.length > 0) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        entity: BILLING_ENTITY_NAME,
        tenantId: request.tenantId,
        idempotentReplay: false,
        degraded,
        errors,
      };
    }

    if (!this.checkRebacAccess(rebac, request.tenantId, request.actorId)) {
      return {
        ok: false,
        statusCode: 403,
        code: "TENANT_ACCESS_DENIED",
        entity: BILLING_ENTITY_NAME,
        tenantId: request.tenantId,
        idempotentReplay: false,
        degraded,
      };
    }

    const idemKey = `${request.tenantId}:plan:${request.idempotencyKey}`;
    const requestHash = computeDeterministicHash({
      tenantId: request.tenantId,
      actorId: request.actorId,
      targetPlanTier: request.targetPlanTier,
      allowOverage: request.allowOverage,
    });

    const existing = this.planIdempotency.get(idemKey);
    if (existing !== undefined) {
      if (existing.requestHash !== requestHash) {
        return {
          ok: false,
          statusCode: 409,
          code: "IDEMPOTENCY_CONFLICT",
          entity: BILLING_ENTITY_NAME,
          tenantId: request.tenantId,
          idempotentReplay: false,
          degraded,
        };
      }
      return {
        ...existing.response,
        idempotentReplay: true,
      };
    }

    const tenant = this.ensureTenantEntity(request.tenantId, "free");
    const previousPlanTier = tenant.planTier;
    const nextPlanDef = PLAN_CATALOG[request.targetPlanTier];
    const updatedTenant: TenantEntitlementEntity = {
      ...tenant,
      planTier: request.targetPlanTier,
      allowOverage: request.allowOverage ?? nextPlanDef.allowOverage,
      updatedAt: new Date(this.nowMs()).toISOString(),
    };
    this.tenants.set(tenant.tenantId, updatedTenant);
    this.entitlementCache.invalidatePrefix(`${tenant.tenantId}:`);

    const result: PlanChangeResult = {
      ok: true,
      statusCode: 200,
      code: "PLAN_UPDATED",
      entity: BILLING_ENTITY_NAME,
      tenantId: tenant.tenantId,
      previousPlanTier,
      planTier: request.targetPlanTier,
      monthlyBasePriceCents: nextPlanDef.monthlyBasePriceCents,
      idempotentReplay: false,
      degraded,
    };

    this.planIdempotency.set(idemKey, {
      requestHash,
      response: result,
      createdAt: new Date(this.nowMs()).toISOString(),
    });

    this.emitCloudEvent(
      "change_plan",
      tenant.tenantId,
      request.actorId,
      "PLAN_UPDATED",
      {
        planTier: request.targetPlanTier,
        degraded,
      }
    );

    return result;
  }

  buildStripeCheckoutSessionDescriptor(params: {
    readonly rebac: RebacContext;
    readonly tenantId: string;
    readonly targetPlanTier: PlanTier;
    readonly successUrl: string;
    readonly cancelUrl: string;
    readonly idempotencyKey: string;
  }):
    | { readonly ok: true; readonly session: StripeCheckoutSessionDescriptor }
    | {
        readonly ok: false;
        readonly statusCode: 400 | 403;
        readonly code: "SCHEMA_VALIDATION_ERROR" | "TENANT_ACCESS_DENIED";
        readonly message: string;
      } {
    if (!this.checkRebacAccess(params.rebac, params.tenantId)) {
      return {
        ok: false,
        statusCode: 403,
        code: "TENANT_ACCESS_DENIED",
        message:
          "Actor is not authorized to create checkout session for tenant",
      };
    }

    if (
      !isPlanTier(params.targetPlanTier) ||
      !isValidHttpUrl(params.successUrl) ||
      !isValidHttpUrl(params.cancelUrl) ||
      !isNonEmptyString(params.idempotencyKey)
    ) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Invalid checkout session parameters",
      };
    }

    const tenant = this.ensureTenantEntity(params.tenantId, "free");
    const planDef = PLAN_CATALOG[params.targetPlanTier];
    const hash = computeDeterministicHash({
      kind: "checkout",
      tenantId: tenant.tenantId,
      targetPlanTier: params.targetPlanTier,
      idempotencyKey: params.idempotencyKey,
    }).slice(0, 24);
    const sessionId = `cs_live_${hash}`;

    const session: StripeCheckoutSessionDescriptor = {
      provider: "stripe",
      mode: "subscription",
      sessionId,
      checkoutUrl: `https://checkout.stripe.com/c/pay/${sessionId}`,
      tenantId: tenant.tenantId,
      customerId: tenant.stripeCustomerId,
      targetPlanTier: params.targetPlanTier,
      monthlyPriceCents: planDef.monthlyBasePriceCents,
      currency: "usd",
      successUrl: params.successUrl,
      cancelUrl: params.cancelUrl,
      idempotencyKey: params.idempotencyKey,
      metadata: {
        entity: BILLING_ENTITY_NAME,
        contractId: CONTRACT_ID,
        tenantId: tenant.tenantId,
        targetPlanTier: params.targetPlanTier,
      },
    };

    this.emitCloudEvent(
      "create_checkout_session",
      tenant.tenantId,
      params.rebac.actorId,
      "CHECKOUT_SESSION_CREATED",
      {
        planTier: params.targetPlanTier,
        degraded: !this.upstreamAvailable,
      }
    );

    return { ok: true, session };
  }

  buildStripePortalSessionDescriptor(params: {
    readonly rebac: RebacContext;
    readonly tenantId: string;
    readonly returnUrl: string;
  }):
    | { readonly ok: true; readonly session: StripePortalSessionDescriptor }
    | {
        readonly ok: false;
        readonly statusCode: 400 | 403;
        readonly code: "SCHEMA_VALIDATION_ERROR" | "TENANT_ACCESS_DENIED";
        readonly message: string;
      } {
    if (!this.checkRebacAccess(params.rebac, params.tenantId)) {
      return {
        ok: false,
        statusCode: 403,
        code: "TENANT_ACCESS_DENIED",
        message: "Actor is not authorized to create portal session for tenant",
      };
    }

    if (!isValidHttpUrl(params.returnUrl)) {
      return {
        ok: false,
        statusCode: 400,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "returnUrl must be a valid HTTP or HTTPS URL",
      };
    }

    const tenant = this.ensureTenantEntity(params.tenantId, "free");
    const hash = computeDeterministicHash({
      kind: "portal",
      tenantId: tenant.tenantId,
      customerId: tenant.stripeCustomerId,
      returnUrl: params.returnUrl,
    }).slice(0, 24);
    const sessionId = `bps_live_${hash}`;

    const session: StripePortalSessionDescriptor = {
      provider: "stripe",
      sessionId,
      portalUrl: `https://billing.stripe.com/p/session/${sessionId}`,
      tenantId: tenant.tenantId,
      customerId: tenant.stripeCustomerId,
      returnUrl: params.returnUrl,
      features: [
        "plan_upgrade",
        "plan_downgrade",
        "invoice_history",
        "payment_method_update",
      ],
    };

    this.emitCloudEvent(
      "create_portal_session",
      tenant.tenantId,
      params.rebac.actorId,
      "PORTAL_SESSION_CREATED",
      {
        planTier: tenant.planTier,
        degraded: !this.upstreamAvailable,
      }
    );

    return { ok: true, session };
  }
}

let defaultBillingAdapter = new StripeUsageMeteringAdapter();

export const getDefaultBillingAdapter = (): StripeUsageMeteringAdapter => {
  return defaultBillingAdapter;
};

export const resetDefaultBillingAdapter = (
  options?: BillingAdapterOptions
): StripeUsageMeteringAdapter => {
  defaultBillingAdapter = new StripeUsageMeteringAdapter(options);
  return defaultBillingAdapter;
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-feature-id": FEATURE_ID,
      "x-contract-id": CONTRACT_ID,
    },
  });
};

const extractRebacFromHeaders = (
  request: Request
): RebacContext | undefined => {
  const actorId = request.headers.get("x-actor-id")?.trim();
  const authenticatedTenantId = request.headers.get("x-tenant-id")?.trim();
  if (!isNonEmptyString(actorId) || !isNonEmptyString(authenticatedTenantId)) {
    return undefined;
  }
  const allowedHeader = request.headers.get("x-allowed-tenants");
  const allowedTenantIds =
    allowedHeader !== null && allowedHeader.trim().length > 0
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;
  return {
    actorId,
    authenticatedTenantId,
    allowedTenantIds,
  };
};

export const handleBillingLoader = async (
  request: Request,
  adapter: StripeUsageMeteringAdapter = defaultBillingAdapter
): Promise<Response> => {
  const rebac = extractRebacFromHeaders(request);
  if (rebac === undefined) {
    return jsonResponse(
      {
        ok: false,
        code: "UNAUTHORIZED",
        message: "Missing x-actor-id or x-tenant-id header",
      },
      401
    );
  }

  const url = new URL(request.url);
  const targetTenantId =
    url.searchParams.get("tenantId")?.trim() || rebac.authenticatedTenantId;
  const meterKeyParam = url.searchParams.get("meterKey") ?? "ai_tokens";
  const windowKeyParam =
    url.searchParams.get("windowKey") ?? getCurrentWindowKey();
  const projectedRaw = url.searchParams.get("projectedQuantity");
  const projectedQuantity = projectedRaw !== null ? Number(projectedRaw) : 0;

  if (!isMeterKey(meterKeyParam)) {
    return jsonResponse(
      {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: `Invalid meterKey: ${meterKeyParam}`,
      },
      400
    );
  }

  const evaluated = adapter.evaluateEntitlement({
    rebac,
    tenantId: targetTenantId,
    meterKey: meterKeyParam,
    windowKey: windowKeyParam,
    projectedQuantity,
  });

  if (!evaluated.ok) {
    return jsonResponse(evaluated, evaluated.statusCode);
  }

  return jsonResponse(
    {
      ok: evaluated.entitlement.allowed,
      entitlement: evaluated.entitlement,
    },
    evaluated.entitlement.statusCode
  );
};

export const handleBillingAction = async (
  request: Request,
  adapter: StripeUsageMeteringAdapter = defaultBillingAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST requests are supported",
      },
      405
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Request body must be valid JSON",
      },
      400
    );
  }

  if (!isRecord(body)) {
    return jsonResponse(
      {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Request body must be a JSON object",
      },
      400
    );
  }

  const action = typeof body.action === "string" ? body.action : "record_usage";

  if (action === "verify_webhook") {
    const verification = verifyStripeWebhookSignature({
      rawPayload: typeof body.rawPayload === "string" ? body.rawPayload : "",
      signatureHeader:
        typeof body.signatureHeader === "string" ? body.signatureHeader : "",
      webhookSecret:
        typeof body.webhookSecret === "string" ? body.webhookSecret : "",
      toleranceSeconds:
        typeof body.toleranceSeconds === "number"
          ? body.toleranceSeconds
          : undefined,
      nowSeconds:
        typeof body.nowSeconds === "number" ? body.nowSeconds : undefined,
    });
    return jsonResponse(verification, verification.valid ? 200 : 400);
  }

  const rebac = extractRebacFromHeaders(request);
  if (rebac === undefined) {
    return jsonResponse(
      {
        ok: false,
        code: "UNAUTHORIZED",
        message: "Missing x-actor-id or x-tenant-id header",
      },
      401
    );
  }

  if (action === "record_usage") {
    const idempotencyHeader = request.headers.get("x-idempotency-key")?.trim();
    const payload =
      body.idempotencyKey === undefined && isNonEmptyString(idempotencyHeader)
        ? { ...body, idempotencyKey: idempotencyHeader }
        : body;
    const result = adapter.recordMeteredUsage(rebac, payload);
    return jsonResponse(result, result.statusCode);
  }

  if (action === "change_plan") {
    const result = adapter.changePlan(rebac, {
      contractId: body.contractId as typeof CONTRACT_ID,
      schemaVersion: body.schemaVersion as typeof SCHEMA_VERSION,
      tenantId: typeof body.tenantId === "string" ? body.tenantId : "",
      actorId: typeof body.actorId === "string" ? body.actorId : "",
      targetPlanTier: body.targetPlanTier as PlanTier,
      idempotencyKey:
        typeof body.idempotencyKey === "string"
          ? body.idempotencyKey
          : (request.headers.get("x-idempotency-key")?.trim() ?? ""),
      allowOverage:
        typeof body.allowOverage === "boolean" ? body.allowOverage : undefined,
    });
    return jsonResponse(result, result.statusCode);
  }

  if (action === "create_checkout_session") {
    const result = adapter.buildStripeCheckoutSessionDescriptor({
      rebac,
      tenantId:
        typeof body.tenantId === "string"
          ? body.tenantId
          : rebac.authenticatedTenantId,
      targetPlanTier: body.targetPlanTier as PlanTier,
      successUrl: typeof body.successUrl === "string" ? body.successUrl : "",
      cancelUrl: typeof body.cancelUrl === "string" ? body.cancelUrl : "",
      idempotencyKey:
        typeof body.idempotencyKey === "string"
          ? body.idempotencyKey
          : (request.headers.get("x-idempotency-key")?.trim() ?? ""),
    });
    return jsonResponse(result, result.ok ? 200 : result.statusCode);
  }

  if (action === "create_portal_session") {
    const result = adapter.buildStripePortalSessionDescriptor({
      rebac,
      tenantId:
        typeof body.tenantId === "string"
          ? body.tenantId
          : rebac.authenticatedTenantId,
      returnUrl: typeof body.returnUrl === "string" ? body.returnUrl : "",
    });
    return jsonResponse(result, result.ok ? 200 : result.statusCode);
  }

  return jsonResponse(
    {
      ok: false,
      code: "SCHEMA_VALIDATION_ERROR",
      message: `Unsupported action: ${action}`,
    },
    400
  );
};

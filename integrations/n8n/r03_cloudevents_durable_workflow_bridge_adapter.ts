import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEATURE_ID = "R05-F13" as const;
export const OWNERSHIP_CONTRACT = "OWN-05" as const;
export const CONTRACT_ID = "contracts.workflow.cloudevents.v1" as const;
export const ROUTE_PATH =
  "/api/v2/rj_webstudio/r03-cloudevents-durable-workflow-bridge" as const;
export const OUTBOX_ENTITY = "rj_webstudio_cloudevents_outbox_f13" as const;
export const BRIDGE_EVENT_TYPE =
  "com.atelier.r05.r03_cloudevents_durable_workflow_bridge.v1" as const;
export const CLOUDEVENTS_SPEC_VERSION = "1.0" as const;
export const DEFAULT_DATACONTENTTYPE = "application/json" as const;
export const ENQUEUE_SLA_MS = 50 as const;

export const HMAC_SIGNATURE_HEADER = "x-r03-cloudevents-signature-256" as const;
export const HMAC_TIMESTAMP_HEADER = "x-r03-cloudevents-timestamp" as const;
export const IDEMPOTENCY_KEY_HEADER = "x-idempotency-key" as const;
export const TENANT_HEADER = "x-tenant-id" as const;
export const ACTOR_HEADER = "x-actor-id" as const;
export const ALLOWED_TENANTS_HEADER = "x-allowed-tenants" as const;
export const ROLE_HEADER = "x-actor-role" as const;

export type OutboxStatus =
  | "pending"
  | "dispatched"
  | "retry_scheduled"
  | "dead_lettered";

export interface CloudEventV1Envelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: string;
  readonly time: string;
  readonly datacontenttype: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly workflowKey: string;
  readonly data: Record<string, unknown>;
  readonly idempotencyKey: string;
  readonly subject?: string;
  readonly correlationId?: string;
}

export type CloudEventValidationResult =
  | {
      readonly valid: true;
      readonly envelope: CloudEventV1Envelope;
    }
  | {
      readonly valid: false;
      readonly errors: ReadonlyArray<string>;
    };

export interface RebacPrincipal {
  readonly actorId: string;
  readonly tenantId: string;
  readonly allowedTenants?: ReadonlyArray<string>;
  readonly roles?: ReadonlyArray<string>;
}

export type TenantAccessDecision =
  | {
      readonly allowed: true;
    }
  | {
      readonly allowed: false;
      readonly code: "TENANT_ACCESS_DENIED";
      readonly status: 403;
      readonly message: string;
    };

export interface RetryPolicy {
  readonly maxAttempts: number;
  readonly baseDelayMs: number;
  readonly maxDelayMs: number;
  readonly backoffMultiplier: number;
}

export interface OutboxRecord {
  readonly entity: typeof OUTBOX_ENTITY;
  readonly outboxId: string;
  readonly eventId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly workflowKey: string;
  readonly idempotencyKey: string;
  readonly payloadHash: string;
  readonly envelope: CloudEventV1Envelope;
  readonly status: OutboxStatus;
  readonly attempts: number;
  readonly maxAttempts: number;
  readonly nextAttemptAt: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly dispatchedAt: string | null;
  readonly deadLetteredAt: string | null;
  readonly lastError: string | null;
  readonly lastSignature: string | null;
  readonly lastDeliveryId: string | null;
  readonly degraded: boolean;
  readonly queuedInOutbox: boolean;
}

export interface WorkflowDispatchRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  readonly envelope: CloudEventV1Envelope;
  readonly outboxId: string;
  readonly attempt: number;
}

export interface WorkflowDispatchResult {
  readonly ok: boolean;
  readonly statusCode: number;
  readonly deliveryId?: string;
  readonly error?: string;
  readonly unreachable?: boolean;
}

export interface WorkflowBusSink {
  readonly dispatch: (
    request: WorkflowDispatchRequest
  ) => Promise<WorkflowDispatchResult>;
}

export interface BridgeEmittedEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof ROUTE_PATH;
  readonly type: typeof BRIDGE_EVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: typeof DEFAULT_DATACONTENTTYPE;
  readonly tenantId: string;
  readonly actorId: string;
  readonly workflowKey: string;
  readonly idempotencyKey: string;
  readonly data: {
    readonly contract: typeof CONTRACT_ID;
    readonly ownership: typeof OWNERSHIP_CONTRACT;
    readonly entity: typeof OUTBOX_ENTITY;
    readonly outboxId: string;
    readonly eventId: string;
    readonly status: OutboxStatus;
    readonly attempts: number;
    readonly degraded: boolean;
    readonly queuedInOutbox: boolean;
    readonly replayed: boolean;
    readonly deliveryId: string | null;
    readonly lastError: string | null;
  };
}

export interface EnqueueOptions {
  readonly deferDispatch?: boolean;
}

export type EnqueueBridgeResult =
  | {
      readonly ok: true;
      readonly status: 200 | 201 | 202;
      readonly replayed: boolean;
      readonly degraded: boolean;
      readonly queuedInOutbox: boolean;
      readonly enqueueLatencyMs: number;
      readonly record: OutboxRecord;
      readonly emittedEvent: BridgeEmittedEvent;
    }
  | {
      readonly ok: false;
      readonly status: 400;
      readonly code: "INVALID_CLOUDEVENT_ENVELOPE";
      readonly errors: ReadonlyArray<string>;
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly code: "TENANT_ACCESS_DENIED";
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 409;
      readonly code: "IDEMPOTENCY_CONFLICT";
      readonly existingOutboxId: string;
      readonly message: string;
    };

export interface PollOutboxOptions {
  readonly tenantId?: string;
  readonly limit?: number;
  readonly nowMs?: number;
}

export interface PollOutboxBatchResult {
  readonly entity: typeof OUTBOX_ENTITY;
  readonly processed: number;
  readonly dispatched: number;
  readonly retryScheduled: number;
  readonly deadLettered: number;
  readonly records: ReadonlyArray<OutboxRecord>;
  readonly emittedEvents: ReadonlyArray<BridgeEmittedEvent>;
}

export type OutboxLookupResult =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly record: OutboxRecord;
    }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly code: "TENANT_ACCESS_DENIED";
      readonly message: string;
    }
  | {
      readonly ok: false;
      readonly status: 404;
      readonly code: "OUTBOX_RECORD_NOT_FOUND";
      readonly message: string;
    };

export type OutboxListResult =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly entity: typeof OUTBOX_ENTITY;
      readonly records: ReadonlyArray<OutboxRecord>;
    }
  | {
      readonly ok: false;
      readonly status: 403;
      readonly code: "TENANT_ACCESS_DENIED";
      readonly message: string;
    };

export interface BridgeHealthStatus {
  readonly feature: typeof FEATURE_ID;
  readonly ownership: typeof OWNERSHIP_CONTRACT;
  readonly contract: typeof CONTRACT_ID;
  readonly entity: typeof OUTBOX_ENTITY;
  readonly route: typeof ROUTE_PATH;
  readonly eventType: typeof BRIDGE_EVENT_TYPE;
  readonly counts: {
    readonly total: number;
    readonly pending: number;
    readonly dispatched: number;
    readonly retry_scheduled: number;
    readonly dead_lettered: number;
  };
}

export interface BridgeAdapterConfig {
  readonly webhookUrl?: string;
  readonly hmacSecret?: string;
  readonly retryPolicy?: Partial<RetryPolicy>;
  readonly sink?: WorkflowBusSink;
  readonly clock?: () => number;
  readonly onEventEmitted?: (event: BridgeEmittedEvent) => void;
}

export interface R03CloudEventsDurableWorkflowBridgeAdapter {
  readonly enqueueAndDispatch: (
    envelopeInput: unknown,
    principal: RebacPrincipal,
    options?: EnqueueOptions
  ) => Promise<EnqueueBridgeResult>;
  readonly pollOutboxBatch: (
    options?: PollOutboxOptions
  ) => Promise<PollOutboxBatchResult>;
  readonly getOutboxRecord: (
    outboxId: string,
    principal: RebacPrincipal
  ) => OutboxLookupResult;
  readonly listOutboxRecords: (
    principal: RebacPrincipal,
    filter?: {
      readonly status?: OutboxStatus;
      readonly tenantId?: string;
    }
  ) => OutboxListResult;
  readonly getEmittedEvents: (
    tenantId?: string
  ) => ReadonlyArray<BridgeEmittedEvent>;
  readonly getHealthStatus: () => BridgeHealthStatus;
  readonly reset: () => void;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 5,
  baseDelayMs: 500,
  maxDelayMs: 30_000,
  backoffMultiplier: 2,
};

const WORKFLOW_KEY_PATTERN = /^[a-zA-Z0-9._:-]+$/;
const VALID_OUTBOX_STATUSES: ReadonlySet<string> = new Set([
  "pending",
  "dispatched",
  "retry_scheduled",
  "dead_lettered",
]);

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isIsoTimestamp = (value: unknown): value is string => {
  if (!isNonEmptyString(value)) {
    return false;
  }
  if (!value.includes("T")) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainRecord(value)) {
    const sortedKeys = Object.keys(value).sort();
    const sortedObject: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      sortedObject[key] = canonicalizeValue(value[key]);
    }
    return sortedObject;
  }
  return value;
};

export const computePayloadFingerprint = (
  envelope: CloudEventV1Envelope
): string => {
  const canonicalPayload = JSON.stringify(
    canonicalizeValue({
      specversion: envelope.specversion,
      source: envelope.source,
      type: envelope.type,
      datacontenttype: envelope.datacontenttype,
      tenantId: envelope.tenantId,
      actorId: envelope.actorId,
      workflowKey: envelope.workflowKey,
      data: envelope.data,
      subject: envelope.subject ?? null,
      correlationId: envelope.correlationId ?? null,
    })
  );
  return createHash("sha256").update(canonicalPayload).digest("hex");
};

export const validateCloudEventEnvelope = (
  input: unknown
): CloudEventValidationResult => {
  if (!isPlainRecord(input)) {
    return {
      valid: false,
      errors: ["CloudEvents payload must be a JSON object."],
    };
  }

  const errors: string[] = [];

  if (input.specversion !== CLOUDEVENTS_SPEC_VERSION) {
    errors.push('Field "specversion" must equal "1.0".');
  }

  if (!isNonEmptyString(input.id)) {
    errors.push('Field "id" must be a non-empty string.');
  }

  if (!isNonEmptyString(input.source)) {
    errors.push('Field "source" must be a non-empty string.');
  }

  if (!isNonEmptyString(input.type)) {
    errors.push('Field "type" must be a non-empty string.');
  }

  if (!isIsoTimestamp(input.time)) {
    errors.push('Field "time" must be a valid ISO-8601 timestamp string.');
  }

  if (
    !isNonEmptyString(input.datacontenttype) ||
    !input.datacontenttype.includes("/")
  ) {
    errors.push(
      'Field "datacontenttype" must be a valid media type (e.g. "application/json").'
    );
  }

  if (!isNonEmptyString(input.tenantId)) {
    errors.push('Field "tenantId" must be a non-empty string.');
  }

  if (!isNonEmptyString(input.actorId)) {
    errors.push('Field "actorId" must be a non-empty string.');
  }

  if (
    !isNonEmptyString(input.workflowKey) ||
    !WORKFLOW_KEY_PATTERN.test(input.workflowKey.trim())
  ) {
    errors.push(
      'Field "workflowKey" must be a non-empty string matching /^[a-zA-Z0-9._:-]+$/.'
    );
  }

  if (!isPlainRecord(input.data)) {
    errors.push('Field "data" must be a non-null JSON object.');
  }

  if (!isNonEmptyString(input.idempotencyKey)) {
    errors.push('Field "idempotencyKey" must be a non-empty string.');
  }

  if (input.subject !== undefined && !isNonEmptyString(input.subject)) {
    errors.push('Optional field "subject" must be a non-empty string.');
  }

  if (
    input.correlationId !== undefined &&
    !isNonEmptyString(input.correlationId)
  ) {
    errors.push('Optional field "correlationId" must be a non-empty string.');
  }

  if (errors.length > 0) {
    return {
      valid: false,
      errors,
    };
  }

  const envelope: CloudEventV1Envelope = {
    specversion: CLOUDEVENTS_SPEC_VERSION,
    id: (input.id as string).trim(),
    source: (input.source as string).trim(),
    type: (input.type as string).trim(),
    time: (input.time as string).trim(),
    datacontenttype: (input.datacontenttype as string).trim(),
    tenantId: (input.tenantId as string).trim(),
    actorId: (input.actorId as string).trim(),
    workflowKey: (input.workflowKey as string).trim(),
    data: input.data as Record<string, unknown>,
    idempotencyKey: (input.idempotencyKey as string).trim(),
    ...(isNonEmptyString(input.subject)
      ? { subject: input.subject.trim() }
      : {}),
    ...(isNonEmptyString(input.correlationId)
      ? { correlationId: input.correlationId.trim() }
      : {}),
  };

  return {
    valid: true,
    envelope,
  };
};

export const assertTenantAccess = (
  principal: RebacPrincipal,
  targetTenantId: string
): TenantAccessDecision => {
  if (!isNonEmptyString(principal.actorId)) {
    return {
      allowed: false,
      code: "TENANT_ACCESS_DENIED",
      status: 403,
      message: "Authenticated actor identity is required for tenant access.",
    };
  }

  if (
    !isNonEmptyString(principal.tenantId) ||
    !isNonEmptyString(targetTenantId)
  ) {
    return {
      allowed: false,
      code: "TENANT_ACCESS_DENIED",
      status: 403,
      message: "Tenant scope is missing or invalid.",
    };
  }

  const normalizedPrincipalTenant = principal.tenantId.trim();
  const normalizedTargetTenant = targetTenantId.trim();

  if (normalizedPrincipalTenant === normalizedTargetTenant) {
    return { allowed: true };
  }

  if (
    principal.allowedTenants !== undefined &&
    principal.allowedTenants.some(
      (allowed) => allowed.trim() === normalizedTargetTenant
    )
  ) {
    return { allowed: true };
  }

  return {
    allowed: false,
    code: "TENANT_ACCESS_DENIED",
    status: 403,
    message: `Actor "${principal.actorId}" in tenant "${normalizedPrincipalTenant}" is not authorized to access tenant "${normalizedTargetTenant}".`,
  };
};

export const computeNextRetryDelayMs = (
  attempt: number,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY
): number => {
  const safeAttempt = Math.max(1, attempt);
  const rawDelay =
    policy.baseDelayMs * policy.backoffMultiplier ** (safeAttempt - 1);
  return Math.min(policy.maxDelayMs, Math.round(rawDelay));
};

export const computeHmacSha256Signature = (
  payload: string,
  secret: string,
  timestamp: string
): string => {
  const digest = createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`)
    .digest("hex");
  return `sha256=${digest}`;
};

export const verifyHmacSha256Signature = (
  payload: string,
  secret: string,
  timestamp: string,
  signatureHeader: string
): boolean => {
  if (!isNonEmptyString(signatureHeader)) {
    return false;
  }
  const expected = computeHmacSha256Signature(payload, secret, timestamp);
  const expectedBuffer = Buffer.from(expected, "utf8");
  const actualBuffer = Buffer.from(signatureHeader, "utf8");
  if (expectedBuffer.length !== actualBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, actualBuffer);
};

export const buildWebhookDispatchHeaders = (
  envelope: CloudEventV1Envelope,
  payload: string,
  secret: string,
  timestamp: string
): Record<string, string> => {
  const signature = computeHmacSha256Signature(payload, secret, timestamp);
  return {
    "content-type": "application/cloudevents+json; charset=utf-8",
    [HMAC_SIGNATURE_HEADER]: signature,
    [HMAC_TIMESTAMP_HEADER]: timestamp,
    [IDEMPOTENCY_KEY_HEADER]: envelope.idempotencyKey,
    [TENANT_HEADER]: envelope.tenantId,
    "x-workflow-key": envelope.workflowKey,
    "ce-specversion": envelope.specversion,
    "ce-id": envelope.id,
    "ce-source": envelope.source,
    "ce-type": envelope.type,
    "ce-time": envelope.time,
  };
};

const createDefaultInMemorySink = (): WorkflowBusSink => {
  return {
    dispatch: async (
      request: WorkflowDispatchRequest
    ): Promise<WorkflowDispatchResult> => {
      return {
        ok: true,
        statusCode: 202,
        deliveryId: `r03_del_${request.outboxId}_${request.attempt}`,
      };
    },
  };
};

export const createR03CloudEventsBridgeAdapter = (
  config: BridgeAdapterConfig = {}
): R03CloudEventsDurableWorkflowBridgeAdapter => {
  const webhookUrl =
    config.webhookUrl ?? "https://r03-bus.internal/webhooks/n8n/cloudevents";
  const hmacSecret = config.hmacSecret ?? "r03-dev-hmac-secret-f13";
  const retryPolicy: RetryPolicy = {
    maxAttempts:
      config.retryPolicy?.maxAttempts ?? DEFAULT_RETRY_POLICY.maxAttempts,
    baseDelayMs:
      config.retryPolicy?.baseDelayMs ?? DEFAULT_RETRY_POLICY.baseDelayMs,
    maxDelayMs:
      config.retryPolicy?.maxDelayMs ?? DEFAULT_RETRY_POLICY.maxDelayMs,
    backoffMultiplier:
      config.retryPolicy?.backoffMultiplier ??
      DEFAULT_RETRY_POLICY.backoffMultiplier,
  };
  const sink: WorkflowBusSink = config.sink ?? createDefaultInMemorySink();
  const clock: () => number = config.clock ?? (() => Date.now());
  const onEventEmitted = config.onEventEmitted;

  const outboxById = new Map<string, OutboxRecord>();
  const outboxIdByTenantIdempotency = new Map<string, string>();
  const emittedEvents: BridgeEmittedEvent[] = [];

  const makeIdempotencyCompositeKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => `${tenantId}::${idempotencyKey}`;

  const emitBridgeEvent = (
    record: OutboxRecord,
    replayed: boolean
  ): BridgeEmittedEvent => {
    const nowIso = new Date(clock()).toISOString();
    const emitted: BridgeEmittedEvent = {
      specversion: CLOUDEVENTS_SPEC_VERSION,
      id: `ce_f13_${randomUUID()}`,
      source: ROUTE_PATH,
      type: BRIDGE_EVENT_TYPE,
      time: nowIso,
      datacontenttype: DEFAULT_DATACONTENTTYPE,
      tenantId: record.tenantId,
      actorId: record.actorId,
      workflowKey: record.workflowKey,
      idempotencyKey: record.idempotencyKey,
      data: {
        contract: CONTRACT_ID,
        ownership: OWNERSHIP_CONTRACT,
        entity: OUTBOX_ENTITY,
        outboxId: record.outboxId,
        eventId: record.eventId,
        status: record.status,
        attempts: record.attempts,
        degraded: record.degraded,
        queuedInOutbox: record.queuedInOutbox,
        replayed,
        deliveryId: record.lastDeliveryId,
        lastError: record.lastError,
      },
    };
    emittedEvents.push(emitted);
    if (onEventEmitted !== undefined) {
      onEventEmitted(emitted);
    }
    return emitted;
  };

  const attemptSinkDispatch = async (
    record: OutboxRecord,
    nowMs: number
  ): Promise<OutboxRecord> => {
    const attemptNumber = record.attempts + 1;
    const timestamp = String(Math.floor(nowMs / 1000));
    const serializedBody = JSON.stringify(record.envelope);
    const headers = buildWebhookDispatchHeaders(
      record.envelope,
      serializedBody,
      hmacSecret,
      timestamp
    );
    const signature = headers[HMAC_SIGNATURE_HEADER] ?? null;

    let dispatchResult: WorkflowDispatchResult;
    try {
      dispatchResult = await sink.dispatch({
        url: webhookUrl,
        headers,
        body: serializedBody,
        envelope: record.envelope,
        outboxId: record.outboxId,
        attempt: attemptNumber,
      });
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error
          ? error.message
          : "R03 workflow bus unreachable.";
      dispatchResult = {
        ok: false,
        statusCode: 503,
        error: errorMessage,
        unreachable: true,
      };
    }

    const updatedIso = new Date(nowMs).toISOString();

    if (dispatchResult.ok) {
      const dispatchedRecord: OutboxRecord = {
        ...record,
        status: "dispatched",
        attempts: attemptNumber,
        updatedAt: updatedIso,
        dispatchedAt: updatedIso,
        deadLetteredAt: null,
        lastError: null,
        lastSignature: signature,
        lastDeliveryId:
          dispatchResult.deliveryId ??
          `r03_del_${record.outboxId}_${attemptNumber}`,
        degraded: false,
        queuedInOutbox: false,
      };
      outboxById.set(dispatchedRecord.outboxId, dispatchedRecord);
      return dispatchedRecord;
    }

    const failureReason =
      dispatchResult.error ??
      `Workflow bus dispatch failed with HTTP ${dispatchResult.statusCode}.`;

    if (attemptNumber >= record.maxAttempts) {
      const deadLetteredRecord: OutboxRecord = {
        ...record,
        status: "dead_lettered",
        attempts: attemptNumber,
        updatedAt: updatedIso,
        deadLetteredAt: updatedIso,
        lastError: failureReason,
        lastSignature: signature,
        degraded: true,
        queuedInOutbox: true,
      };
      outboxById.set(deadLetteredRecord.outboxId, deadLetteredRecord);
      return deadLetteredRecord;
    }

    const delayMs = computeNextRetryDelayMs(attemptNumber, retryPolicy);
    const nextAttemptIso = new Date(nowMs + delayMs).toISOString();
    const retryRecord: OutboxRecord = {
      ...record,
      status: "retry_scheduled",
      attempts: attemptNumber,
      nextAttemptAt: nextAttemptIso,
      updatedAt: updatedIso,
      lastError: failureReason,
      lastSignature: signature,
      degraded: true,
      queuedInOutbox: true,
    };
    outboxById.set(retryRecord.outboxId, retryRecord);
    return retryRecord;
  };

  const enqueueAndDispatch = async (
    envelopeInput: unknown,
    principal: RebacPrincipal,
    options: EnqueueOptions = {}
  ): Promise<EnqueueBridgeResult> => {
    const startMs = performance.now();
    const validation = validateCloudEventEnvelope(envelopeInput);
    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_CLOUDEVENT_ENVELOPE",
        errors: validation.errors,
        message: `OWN-05 (${CONTRACT_ID}) validation failed: ${validation.errors.join(" ")}`,
      };
    }

    const { envelope } = validation;
    const accessDecision = assertTenantAccess(principal, envelope.tenantId);
    if (!accessDecision.allowed) {
      return {
        ok: false,
        status: accessDecision.status,
        code: accessDecision.code,
        message: accessDecision.message,
      };
    }

    const payloadHash = computePayloadFingerprint(envelope);
    const compositeKey = makeIdempotencyCompositeKey(
      envelope.tenantId,
      envelope.idempotencyKey
    );
    const existingOutboxId = outboxIdByTenantIdempotency.get(compositeKey);

    if (existingOutboxId !== undefined) {
      const existingRecord = outboxById.get(existingOutboxId);
      if (existingRecord !== undefined) {
        if (existingRecord.payloadHash !== payloadHash) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            existingOutboxId: existingRecord.outboxId,
            message: `Idempotency key "${envelope.idempotencyKey}" was already used with a different CloudEvent payload.`,
          };
        }

        const enqueueLatencyMs = performance.now() - startMs;
        const emittedEvent = emitBridgeEvent(existingRecord, true);
        return {
          ok: true,
          status: 200,
          replayed: true,
          degraded: existingRecord.degraded,
          queuedInOutbox: existingRecord.queuedInOutbox,
          enqueueLatencyMs,
          record: existingRecord,
          emittedEvent,
        };
      }
    }

    const nowMs = clock();
    const nowIso = new Date(nowMs).toISOString();
    const outboxId = `obx_f13_${randomUUID()}`;

    const pendingRecord: OutboxRecord = {
      entity: OUTBOX_ENTITY,
      outboxId,
      eventId: envelope.id,
      tenantId: envelope.tenantId,
      actorId: envelope.actorId,
      workflowKey: envelope.workflowKey,
      idempotencyKey: envelope.idempotencyKey,
      payloadHash,
      envelope,
      status: "pending",
      attempts: 0,
      maxAttempts: retryPolicy.maxAttempts,
      nextAttemptAt: nowIso,
      createdAt: nowIso,
      updatedAt: nowIso,
      dispatchedAt: null,
      deadLetteredAt: null,
      lastError: null,
      lastSignature: null,
      lastDeliveryId: null,
      degraded: false,
      queuedInOutbox: true,
    };

    outboxById.set(outboxId, pendingRecord);
    outboxIdByTenantIdempotency.set(compositeKey, outboxId);
    const enqueueLatencyMs = performance.now() - startMs;

    if (options.deferDispatch === true) {
      const emittedEvent = emitBridgeEvent(pendingRecord, false);
      return {
        ok: true,
        status: 202,
        replayed: false,
        degraded: false,
        queuedInOutbox: true,
        enqueueLatencyMs,
        record: pendingRecord,
        emittedEvent,
      };
    }

    const finalRecord = await attemptSinkDispatch(pendingRecord, nowMs);
    const emittedEvent = emitBridgeEvent(finalRecord, false);

    return {
      ok: true,
      status: finalRecord.status === "dispatched" ? 201 : 202,
      replayed: false,
      degraded: finalRecord.degraded,
      queuedInOutbox: finalRecord.queuedInOutbox,
      enqueueLatencyMs,
      record: finalRecord,
      emittedEvent,
    };
  };

  const pollOutboxBatch = async (
    options: PollOutboxOptions = {}
  ): Promise<PollOutboxBatchResult> => {
    const nowMs = options.nowMs ?? clock();
    const limit = Math.max(1, options.limit ?? 25);

    const dueRecords = Array.from(outboxById.values())
      .filter((record) => {
        if (
          record.status !== "pending" &&
          record.status !== "retry_scheduled"
        ) {
          return false;
        }
        if (
          options.tenantId !== undefined &&
          record.tenantId !== options.tenantId
        ) {
          return false;
        }
        return Date.parse(record.nextAttemptAt) <= nowMs;
      })
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      .slice(0, limit);

    const processedRecords: OutboxRecord[] = [];
    const batchEmittedEvents: BridgeEmittedEvent[] = [];
    let dispatched = 0;
    let retryScheduled = 0;
    let deadLettered = 0;

    for (const record of dueRecords) {
      const updatedRecord = await attemptSinkDispatch(record, nowMs);
      processedRecords.push(updatedRecord);
      batchEmittedEvents.push(emitBridgeEvent(updatedRecord, false));

      if (updatedRecord.status === "dispatched") {
        dispatched += 1;
      } else if (updatedRecord.status === "retry_scheduled") {
        retryScheduled += 1;
      } else if (updatedRecord.status === "dead_lettered") {
        deadLettered += 1;
      }
    }

    return {
      entity: OUTBOX_ENTITY,
      processed: processedRecords.length,
      dispatched,
      retryScheduled,
      deadLettered,
      records: processedRecords,
      emittedEvents: batchEmittedEvents,
    };
  };

  const getOutboxRecord = (
    outboxId: string,
    principal: RebacPrincipal
  ): OutboxLookupResult => {
    const record = outboxById.get(outboxId);
    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        code: "OUTBOX_RECORD_NOT_FOUND",
        message: `Outbox record "${outboxId}" was not found.`,
      };
    }

    const accessDecision = assertTenantAccess(principal, record.tenantId);
    if (!accessDecision.allowed) {
      return {
        ok: false,
        status: accessDecision.status,
        code: accessDecision.code,
        message: accessDecision.message,
      };
    }

    return {
      ok: true,
      status: 200,
      record,
    };
  };

  const listOutboxRecords = (
    principal: RebacPrincipal,
    filter: {
      readonly status?: OutboxStatus;
      readonly tenantId?: string;
    } = {}
  ): OutboxListResult => {
    const targetTenantId = filter.tenantId ?? principal.tenantId;
    const accessDecision = assertTenantAccess(principal, targetTenantId);
    if (!accessDecision.allowed) {
      return {
        ok: false,
        status: accessDecision.status,
        code: accessDecision.code,
        message: accessDecision.message,
      };
    }

    const matching = Array.from(outboxById.values())
      .filter((record) => {
        if (record.tenantId !== targetTenantId.trim()) {
          return false;
        }
        if (filter.status !== undefined && record.status !== filter.status) {
          return false;
        }
        return true;
      })
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));

    return {
      ok: true,
      status: 200,
      entity: OUTBOX_ENTITY,
      records: matching,
    };
  };

  const getEmittedEvents = (
    tenantId?: string
  ): ReadonlyArray<BridgeEmittedEvent> => {
    if (tenantId === undefined) {
      return [...emittedEvents];
    }
    return emittedEvents.filter((event) => event.tenantId === tenantId);
  };

  const getHealthStatus = (): BridgeHealthStatus => {
    let pending = 0;
    let dispatched = 0;
    let retryScheduled = 0;
    let deadLettered = 0;

    for (const record of outboxById.values()) {
      switch (record.status) {
        case "pending": {
          pending += 1;
          break;
        }
        case "dispatched": {
          dispatched += 1;
          break;
        }
        case "retry_scheduled": {
          retryScheduled += 1;
          break;
        }
        case "dead_lettered": {
          deadLettered += 1;
          break;
        }
      }
    }

    return {
      feature: FEATURE_ID,
      ownership: OWNERSHIP_CONTRACT,
      contract: CONTRACT_ID,
      entity: OUTBOX_ENTITY,
      route: ROUTE_PATH,
      eventType: BRIDGE_EVENT_TYPE,
      counts: {
        total: outboxById.size,
        pending,
        dispatched,
        retry_scheduled: retryScheduled,
        dead_lettered: deadLettered,
      },
    };
  };

  const reset = (): void => {
    outboxById.clear();
    outboxIdByTenantIdempotency.clear();
    emittedEvents.length = 0;
  };

  return {
    enqueueAndDispatch,
    pollOutboxBatch,
    getOutboxRecord,
    listOutboxRecords,
    getEmittedEvents,
    getHealthStatus,
    reset,
  };
};

export const defaultR03CloudEventsBridgeAdapter: R03CloudEventsDurableWorkflowBridgeAdapter =
  createR03CloudEventsBridgeAdapter();

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-rj-feature": FEATURE_ID,
      "x-rj-contract": CONTRACT_ID,
    },
  });
};

const extractPrincipalFromRequest = (request: Request): RebacPrincipal => {
  const tenantId = request.headers.get(TENANT_HEADER)?.trim() ?? "";
  const actorId = request.headers.get(ACTOR_HEADER)?.trim() ?? "";
  const allowedHeader = request.headers.get(ALLOWED_TENANTS_HEADER);
  const roleHeader = request.headers.get(ROLE_HEADER);

  const allowedTenants =
    allowedHeader !== null
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  const roles =
    roleHeader !== null
      ? roleHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    actorId,
    tenantId,
    ...(allowedTenants !== undefined ? { allowedTenants } : {}),
    ...(roles !== undefined ? { roles } : {}),
  };
};

export interface BridgeRouteHandlerArgs {
  readonly request: Request;
  readonly adapter?: R03CloudEventsDurableWorkflowBridgeAdapter;
}

export const handleR03CloudEventsBridgeLoader = async ({
  request,
  adapter = defaultR03CloudEventsBridgeAdapter,
}: BridgeRouteHandlerArgs): Promise<Response> => {
  const url = new URL(request.url);
  const view = url.searchParams.get("view");

  if (view === "health") {
    return jsonResponse(adapter.getHealthStatus(), 200);
  }

  const principal = extractPrincipalFromRequest(request);
  const outboxId = url.searchParams.get("outboxId");

  if (outboxId !== null && outboxId.trim().length > 0) {
    const lookup = adapter.getOutboxRecord(outboxId.trim(), principal);
    return jsonResponse(lookup, lookup.status);
  }

  const statusParam = url.searchParams.get("status");
  if (statusParam !== null && !VALID_OUTBOX_STATUSES.has(statusParam)) {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        code: "INVALID_OUTBOX_STATUS",
        message: `Unsupported outbox status filter "${statusParam}".`,
      },
      400
    );
  }

  const tenantParam = url.searchParams.get("tenantId") ?? undefined;
  const listResult = adapter.listOutboxRecords(principal, {
    ...(statusParam !== null ? { status: statusParam as OutboxStatus } : {}),
    ...(tenantParam !== undefined ? { tenantId: tenantParam } : {}),
  });

  return jsonResponse(listResult, listResult.status);
};

export const handleR03CloudEventsBridgeAction = async ({
  request,
  adapter = defaultR03CloudEventsBridgeAdapter,
}: BridgeRouteHandlerArgs): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        status: 405,
        code: "METHOD_NOT_ALLOWED",
        message: `Method "${request.method}" is not allowed on ${ROUTE_PATH}.`,
      },
      405
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        code: "INVALID_JSON_BODY",
        message: "Request body must be valid JSON.",
      },
      400
    );
  }

  const principal = extractPrincipalFromRequest(request);

  if (isPlainRecord(parsedBody) && parsedBody.operation === "poll") {
    const requestedTenant = isNonEmptyString(parsedBody.tenantId)
      ? parsedBody.tenantId.trim()
      : principal.tenantId;
    const accessDecision = assertTenantAccess(principal, requestedTenant);
    if (!accessDecision.allowed) {
      return jsonResponse(
        {
          ok: false,
          status: accessDecision.status,
          code: accessDecision.code,
          message: accessDecision.message,
        },
        accessDecision.status
      );
    }

    const limit =
      typeof parsedBody.limit === "number" && Number.isFinite(parsedBody.limit)
        ? Math.floor(parsedBody.limit)
        : undefined;
    const nowMs =
      typeof parsedBody.nowMs === "number" && Number.isFinite(parsedBody.nowMs)
        ? parsedBody.nowMs
        : undefined;

    const batch = await adapter.pollOutboxBatch({
      tenantId: requestedTenant,
      ...(limit !== undefined ? { limit } : {}),
      ...(nowMs !== undefined ? { nowMs } : {}),
    });
    return jsonResponse({ ok: true, status: 200, ...batch }, 200);
  }

  const headerIdempotencyKey = request.headers.get(IDEMPOTENCY_KEY_HEADER);
  let envelopeCandidate: unknown = parsedBody;
  let deferDispatch = false;

  if (isPlainRecord(parsedBody) && isPlainRecord(parsedBody.envelope)) {
    envelopeCandidate = parsedBody.envelope;
    deferDispatch = parsedBody.deferDispatch === true;
  }

  if (
    isPlainRecord(envelopeCandidate) &&
    !isNonEmptyString(envelopeCandidate.idempotencyKey) &&
    isNonEmptyString(headerIdempotencyKey)
  ) {
    envelopeCandidate = {
      ...envelopeCandidate,
      idempotencyKey: headerIdempotencyKey.trim(),
    };
  }

  const result = await adapter.enqueueAndDispatch(
    envelopeCandidate,
    principal,
    { deferDispatch }
  );

  return jsonResponse(result, result.status);
};

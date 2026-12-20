import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
  type CloudEventEnvelope,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch3StateRecord } from "./prisma-repositories.server";
import type { Batch3RuntimeDeps } from "./runtime-composition.server";

const MODEL_KEY = "r05CloudEventsOutboxF13" as const;
const FEATURE_ID = "R05-F13" as const;
const CONTRACT_ID = "contracts.workflow.cloudevents.v1" as const;
const EVENT_TYPE =
  "com.atelier.r05.r03_cloudevents_durable_workflow_bridge.v1" as const;
const EVENT_SOURCE = "/api/v2/cloudevents-bridge" as const;

const W3C_TRACEPARENT_REGEX =
  /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const ZERO_TRACE_ID = "00000000000000000000000000000000";
const ZERO_PARENT_ID = "0000000000000000";

export const CloudEventsDispatchSchema = z.object({
  workflowId: z.string().trim().min(1).max(128),
  targetEventType: z.string().trim().min(1).max(200),
  eventPayload: z.record(z.string(), z.unknown()),
  traceparent: z.string().trim().min(1).max(128).optional(),
  maxRetries: z.number().int().min(0).max(10).default(3),
  expectedVersion: z.number().int().min(1).optional(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
});

export type CloudEventsDispatchInput = z.infer<
  typeof CloudEventsDispatchSchema
>;

const CloudEventsUpdateSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  workflowId: z.string().trim().min(1).max(128).optional(),
  targetEventType: z.string().trim().min(1).max(200).optional(),
  eventPayload: z.record(z.string(), z.unknown()).optional(),
  traceparent: z.string().trim().min(1).max(128).optional(),
  maxRetries: z.number().int().min(0).max(10).optional(),
  status: z
    .enum([
      "ENQUEUED",
      "DISPATCHING",
      "DELIVERED",
      "DEGRADED_QUEUED",
      "CIRCUIT_OPEN_QUEUED",
      "DEAD_LETTERED",
    ])
    .optional(),
  expectedVersion: z.number().int().min(1),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
});

interface RetryScheduleSlot {
  readonly attempt: number;
  readonly delayMs: number;
  readonly cumulativeDelayMs: number;
  readonly backoffStrategy: "exponential_deterministic";
}

interface OutboxStoredPayload {
  readonly contract: typeof CONTRACT_ID;
  readonly workflowId: string;
  readonly targetEventType: string;
  readonly eventPayload: Record<string, unknown>;
  readonly traceparent: string;
  readonly maxRetries: number;
  readonly retrySchedule: readonly RetryScheduleSlot[];
  readonly outboxEnvelope: CloudEventEnvelope<Record<string, unknown>>;
}

export const isValidW3cTraceparent = (value: string): boolean => {
  const match = W3C_TRACEPARENT_REGEX.exec(value);
  if (!match) {
    return false;
  }
  const version = match[1];
  const traceId = match[2];
  const parentId = match[3];
  if (version === "ff") {
    return false;
  }
  if (traceId === ZERO_TRACE_ID || parentId === ZERO_PARENT_ID) {
    return false;
  }
  return true;
};

export const buildDeterministicRetrySchedule = (
  maxRetries: number
): readonly RetryScheduleSlot[] => {
  const schedule: RetryScheduleSlot[] = [];
  let cumulativeDelayMs = 0;
  for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
    const delayMs = Math.min(1000 * 2 ** (attempt - 1), 60_000);
    cumulativeDelayMs += delayMs;
    schedule.push({
      attempt,
      delayMs,
      cumulativeDelayMs,
      backoffStrategy: "exponential_deterministic",
    });
  }
  return schedule;
};

const parseLimitParam = (raw: string | null): number => {
  if (!raw) {
    return 50;
  }
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return 50;
  }
  return Math.min(parsed, 100);
};

const isSseRequested = (request: Request, url: URL): boolean => {
  if (url.searchParams.get("stream") === "sse") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.toLowerCase().includes("text/event-stream");
};

const parseJsonObject = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const text = await request.text();
    if (text.trim().length === 0) {
      return { ok: true, data: {} };
    }
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

const extractStoredFingerprint = (record: Batch3StateRecord): string | null => {
  if (!record.extraMetaJson || typeof record.extraMetaJson !== "object") {
    return null;
  }
  const meta = record.extraMetaJson as Record<string, unknown>;
  return typeof meta.requestFingerprint === "string"
    ? meta.requestFingerprint
    : null;
};

const extractStoredOutboxPayload = (
  record: Batch3StateRecord
): Partial<OutboxStoredPayload> => {
  if (!record.payloadJson || typeof record.payloadJson !== "object") {
    return {};
  }
  return record.payloadJson as Partial<OutboxStoredPayload>;
};

export const handleF13Loader = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const { principal } = auth;
  const rateCheck = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateCheck.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant rate limit exceeded for CloudEvents bridge.",
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        rateLimitRemaining: rateCheck.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const url = new URL(request.url);
  const recordId = url.searchParams.get("id")?.trim() ?? "";
  const limit = parseLimitParam(url.searchParams.get("limit"));
  const wantsSse = isSseRequested(request, url);

  if (recordId.length > 0) {
    const record = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `CloudEvents outbox record '${recordId}' was not found.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const serverMs = measureServerMs(startMs);
    if (wantsSse) {
      return createSseProgressResponse([
        {
          id: `${record.id}-1`,
          event: "outbox.snapshot",
          data: {
            featureId: FEATURE_ID,
            contract: CONTRACT_ID,
            record,
          },
        },
        {
          id: `${record.id}-2`,
          event: "complete",
          data: {
            featureId: FEATURE_ID,
            serverMs,
            rateLimitRemaining: rateCheck.remaining,
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        record,
        circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
        rateLimitRemaining: rateCheck.remaining,
        serverMs,
      },
      200
    );
  }

  const [records, ledger] = await Promise.all([
    deps.repository.listByTenant(MODEL_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(principal.tenantId, FEATURE_ID, limit),
  ]);
  const serverMs = measureServerMs(startMs);

  if (wantsSse) {
    return createSseProgressResponse([
      {
        id: `${FEATURE_ID}-list-1`,
        event: "outbox.list",
        data: {
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          count: records.length,
          records,
        },
      },
      {
        id: `${FEATURE_ID}-list-2`,
        event: "complete",
        data: {
          featureId: FEATURE_ID,
          ledgerCount: ledger.length,
          serverMs,
          rateLimitRemaining: rateCheck.remaining,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      count: records.length,
      items: records,
      records,
      ledger,
      circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
      rateLimitRemaining: rateCheck.remaining,
      serverMs,
    },
    200
  );
};

export const handleF13Action = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const { principal } = auth;
  const rateCheck = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateCheck.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant rate limit exceeded for CloudEvents bridge.",
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        rateLimitRemaining: rateCheck.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const method = request.method.toUpperCase();
  const url = new URL(request.url);

  if (method === "POST") {
    const parsedJson = await parseJsonObject(request);
    if (!parsedJson.ok) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const validation = CloudEventsDispatchSchema.safeParse(parsedJson.data);
    if (!validation.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "CloudEvents dispatch payload failed schema validation.",
            issues: validation.error.issues,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const input = validation.data;
    if (
      input.traceparent !== undefined &&
      !isValidW3cTraceparent(input.traceparent)
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_TRACEPARENT",
            message:
              "traceparent must conform to W3C Trace Context format (version-traceId-parentId-traceFlags).",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const requestFingerprint = sha256Canonical({
      workflowId: input.workflowId,
      targetEventType: input.targetEventType,
      eventPayload: input.eventPayload,
      traceparent: input.traceparent ?? null,
      maxRetries: input.maxRetries,
    });

    const idempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      requestFingerprint;

    const existing = await deps.repository.findByIdempotencyKey(
      MODEL_KEY,
      principal.tenantId,
      idempotencyKey
    );
    if (existing) {
      const existingFingerprint = extractStoredFingerprint(existing);
      if (
        existingFingerprint !== null &&
        existingFingerprint !== requestFingerprint
      ) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different CloudEvents dispatch payload.",
            },
            featureId: FEATURE_ID,
            contract: CONTRACT_ID,
            idempotencyKey,
            serverMs: measureServerMs(startMs),
          },
          409
        );
      }
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          idempotentReplay: true,
          record: existing,
          rateLimitRemaining: rateCheck.remaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    let degraded = false;
    let status = "ENQUEUED";
    if (input.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(principal.tenantId);
      degraded = true;
      status = "DEGRADED_QUEUED";
    } else if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      degraded = true;
      status = "CIRCUIT_OPEN_QUEUED";
    } else {
      deps.circuitBreaker.recordSuccess(principal.tenantId);
    }

    const recordId = randomUUID();
    const retrySchedule = buildDeterministicRetrySchedule(input.maxRetries);
    const outboxEnvelope = buildCloudEvent<Record<string, unknown>>({
      type: input.targetEventType,
      source: `${EVENT_SOURCE}/workflows/${input.workflowId}`,
      subject: recordId,
      traceparent: input.traceparent,
      data: input.eventPayload,
    });

    const payloadJson: OutboxStoredPayload = {
      contract: CONTRACT_ID,
      workflowId: input.workflowId,
      targetEventType: input.targetEventType,
      eventPayload: input.eventPayload,
      traceparent: outboxEnvelope.traceparent,
      maxRetries: input.maxRetries,
      retrySchedule,
      outboxEnvelope,
    };

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: recordId,
      traceparent: outboxEnvelope.traceparent,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        workflowId: input.workflowId,
        targetEventType: input.targetEventType,
        status,
        degraded,
        maxRetries: input.maxRetries,
        outboxEventId: outboxEnvelope.id,
      },
    });

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      recordId,
      tenantId: principal.tenantId,
      workflowId: input.workflowId,
      targetEventType: input.targetEventType,
      status,
      degraded,
      requestFingerprint,
    });

    const record = await deps.repository.createRecord(MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status,
      payloadJson,
      auditChecksum,
      degraded,
      extraMetaJson: {
        contract: CONTRACT_ID,
        requestFingerprint,
        retrySchedule,
        cloudEvent,
      },
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: degraded ? "ENQUEUE_OUTBOX_DEGRADED" : "ENQUEUE_OUTBOX",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const serverMs = measureServerMs(startMs);
    if (input.streamSse || isSseRequested(request, url)) {
      return createSseProgressResponse([
        {
          id: `${record.id}-validated`,
          event: "outbox.validated",
          data: {
            featureId: FEATURE_ID,
            workflowId: input.workflowId,
            traceparent: outboxEnvelope.traceparent,
          },
        },
        {
          id: `${record.id}-enqueued`,
          event: "outbox.enqueued",
          data: {
            featureId: FEATURE_ID,
            record,
            retrySchedule,
            outboxEnvelope,
            cloudEvent,
          },
        },
        {
          id: `${record.id}-complete`,
          event: "complete",
          data: {
            featureId: FEATURE_ID,
            degraded,
            serverMs,
            rateLimitRemaining: rateCheck.remaining,
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        idempotentReplay: false,
        degraded,
        circuitBreakerOpen: deps.circuitBreaker.isOpen(principal.tenantId),
        record,
        retrySchedule,
        outboxEnvelope,
        cloudEvent,
        ledgerEntry,
        rateLimitRemaining: rateCheck.remaining,
        serverMs,
      },
      201
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsedJson = await parseJsonObject(request);
    if (!parsedJson.ok) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const validation = CloudEventsUpdateSchema.safeParse(parsedJson.data);
    if (!validation.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "CloudEvents update payload failed schema validation.",
            issues: validation.error.issues,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const input = validation.data;
    const recordId = url.searchParams.get("id")?.trim() || input.id || "";
    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message:
              "Record id is required via query parameter or request body.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    if (
      input.traceparent !== undefined &&
      !isValidW3cTraceparent(input.traceparent)
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_TRACEPARENT",
            message:
              "traceparent must conform to W3C Trace Context format (version-traceId-parentId-traceFlags).",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `CloudEvents outbox record '${recordId}' was not found.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const prevPayload = extractStoredOutboxPayload(existing);
    const workflowId = input.workflowId ?? prevPayload.workflowId ?? "unknown";
    const targetEventType =
      input.targetEventType ?? prevPayload.targetEventType ?? EVENT_TYPE;
    const eventPayload = input.eventPayload ?? prevPayload.eventPayload ?? {};
    const maxRetries = input.maxRetries ?? prevPayload.maxRetries ?? 3;
    const retrySchedule = buildDeterministicRetrySchedule(maxRetries);
    const outboxEnvelope = buildCloudEvent<Record<string, unknown>>({
      type: targetEventType,
      source: `${EVENT_SOURCE}/workflows/${workflowId}`,
      subject: recordId,
      traceparent: input.traceparent ?? prevPayload.traceparent,
      data: eventPayload,
    });

    let degraded = existing.degraded;
    let nextStatus = input.status ?? existing.status;
    if (input.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(principal.tenantId);
      degraded = true;
      nextStatus = "DEGRADED_QUEUED";
    } else if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      degraded = true;
      nextStatus = input.status ?? "CIRCUIT_OPEN_QUEUED";
    } else {
      deps.circuitBreaker.recordSuccess(principal.tenantId);
      degraded = false;
    }

    const nextPayload: OutboxStoredPayload = {
      contract: CONTRACT_ID,
      workflowId,
      targetEventType,
      eventPayload,
      traceparent: outboxEnvelope.traceparent,
      maxRetries,
      retrySchedule,
      outboxEnvelope,
    };

    const requestFingerprint = sha256Canonical({
      workflowId,
      targetEventType,
      eventPayload,
      traceparent: input.traceparent ?? prevPayload.traceparent ?? null,
      maxRetries,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: recordId,
      traceparent: outboxEnvelope.traceparent,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        workflowId,
        targetEventType,
        status: nextStatus,
        degraded,
        version: input.expectedVersion + 1,
      },
    });

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      recordId,
      tenantId: principal.tenantId,
      expectedVersion: input.expectedVersion,
      nextStatus,
      requestFingerprint,
    });

    const updatedResult = await deps.repository.updateOptimistic(MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      expectedVersion: input.expectedVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      auditChecksum,
      degraded,
      extraMetaJson: {
        contract: CONTRACT_ID,
        requestFingerprint,
        retrySchedule,
        cloudEvent,
      },
    });

    if (!updatedResult.updated || !updatedResult.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "OPTIMISTIC_LOCK_CONFLICT",
            message: `Record '${recordId}' version mismatch; expected version ${String(input.expectedVersion)}.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "UPDATE_OUTBOX",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        degraded,
        record: updatedResult.record,
        retrySchedule,
        outboxEnvelope,
        cloudEvent,
        ledgerEntry,
        rateLimitRemaining: rateCheck.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  if (method === "DELETE") {
    let recordId = url.searchParams.get("id")?.trim() ?? "";
    if (recordId.length === 0) {
      const parsedJson = await parseJsonObject(request);
      if (
        parsedJson.ok &&
        parsedJson.data &&
        typeof parsedJson.data === "object"
      ) {
        const bodyObj = parsedJson.data as Record<string, unknown>;
        if (typeof bodyObj.id === "string") {
          recordId = bodyObj.id.trim();
        }
      }
    }

    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "Record id is required for soft-delete.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `CloudEvents outbox record '${recordId}' was not found.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      recordId,
      tenantId: principal.tenantId,
      action: "SOFT_DELETE_OUTBOX",
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "SOFT_DELETE_OUTBOX",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: recordId,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        action: "SOFT_DELETE_OUTBOX",
        deleted: true,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        deleted: true,
        id: recordId,
        cloudEvent,
        ledgerEntry,
        rateLimitRemaining: rateCheck.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  return buildNoStoreJsonResponse(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not supported.`,
      },
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      serverMs: measureServerMs(startMs),
    },
    405
  );
};

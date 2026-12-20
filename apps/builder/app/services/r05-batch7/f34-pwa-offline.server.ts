import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch7RuntimeDeps } from "./runtime-composition.server";

export const F34_FEATURE_ID = "R05-F34" as const;
export const F34_CONTRACT_ID = "internal.core.v1" as const;
export const F34_MODEL_KEY = "r05MobileSyncCursorsF34" as const;
export const F34_EVENT_TYPE =
  "com.atelier.r05.offline_first_responsive_pwa_push_alerts.v1" as const;
export const F34_ROUTE_SOURCE = "/api/v2/pwa-offline" as const;
export const F34_LIGHTHOUSE_SLA_MIN = 95;

export const f34MutationSchema = z.object({
  opId: z.string().min(1).max(120),
  entityType: z.string().min(1).max(80),
  op: z.enum(["upsert", "delete"]),
  seq: z.number().int().min(0),
});

export type F34Mutation = z.infer<typeof f34MutationSchema>;

export const f34PwaRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  deviceId: z.string().min(1).max(120),
  previousCursor: z.number().int().min(0).default(0),
  mutations: z.array(f34MutationSchema).min(1).max(100),
  pushEndpoint: z.string().url().optional(),
  manifestReady: z.boolean().default(true),
  serviceWorkerReady: z.boolean().default(true),
  httpsEnabled: z.boolean().default(true),
  offlineCacheReady: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F34PwaRequest = z.infer<typeof f34PwaRequestSchema>;

export interface LighthousePwaFlags {
  readonly manifestReady: boolean;
  readonly serviceWorkerReady: boolean;
  readonly httpsEnabled: boolean;
  readonly offlineCacheReady: boolean;
}

export interface F34ReconcileSuccess {
  readonly ok: true;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly nextCursor: number;
  readonly appliedCount: number;
  readonly pushEndpointHash: string | null;
  readonly lighthouseScore: number;
  readonly slaWithinBudget: boolean;
  readonly syncMs: number;
}

export interface F34ReconcileFailure {
  readonly ok: false;
  readonly reason: "STALE_SYNC_CURSOR";
}

export type F34ReconcileResult = F34ReconcileSuccess | F34ReconcileFailure;

export const evaluateLighthousePwaScore = (
  flags: LighthousePwaFlags
): number => {
  let score = 100;
  if (!flags.manifestReady) {
    score -= 25;
  }
  if (!flags.serviceWorkerReady) {
    score -= 25;
  }
  if (!flags.httpsEnabled) {
    score -= 25;
  }
  if (!flags.offlineCacheReady) {
    score -= 25;
  }
  return score;
};

export const reconcileOfflineSyncCursor = (
  tenantId: string,
  input: F34PwaRequest
): F34ReconcileResult => {
  const startMs = performance.now();
  let cursor = input.previousCursor;
  for (const mutation of input.mutations) {
    if (mutation.seq <= cursor) {
      return { ok: false, reason: "STALE_SYNC_CURSOR" };
    }
    cursor = mutation.seq;
  }

  const lighthouseScore = evaluateLighthousePwaScore({
    manifestReady: input.manifestReady,
    serviceWorkerReady: input.serviceWorkerReady,
    httpsEnabled: input.httpsEnabled,
    offlineCacheReady: input.offlineCacheReady,
  });

  const pushEndpointHash = input.pushEndpoint
    ? sha256Canonical({ pushEndpoint: input.pushEndpoint })
    : null;

  return {
    ok: true,
    tenantId,
    deviceId: input.deviceId,
    nextCursor: cursor,
    appliedCount: input.mutations.length,
    pushEndpointHash,
    lighthouseScore,
    slaWithinBudget: lighthouseScore >= F34_LIGHTHOUSE_SLA_MIN,
    syncMs: measureServerMs(startMs),
  };
};

export const signSyncCursorReceipt = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifySyncCursorReceipt = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF34Audit = async (
  deps: Batch7RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F34_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

const sanitizePayloadForStorage = (
  payload: F34PwaRequest,
  pushEndpointHash: string | null
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  deviceId: payload.deviceId,
  previousCursor: payload.previousCursor,
  mutations: payload.mutations,
  pushEndpointHash,
  manifestReady: payload.manifestReady,
  serviceWorkerReady: payload.serviceWorkerReady,
  httpsEnabled: payload.httpsEnabled,
  offlineCacheReady: payload.offlineCacheReady,
});

export const handleF34Loader = async (
  request: Request,
  deps: Batch7RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F34.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F34_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F34_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Mobile sync cursor record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F34_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "pwa_offline.snapshot",
        data: {
          featureId: F34_FEATURE_ID,
          contract: F34_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "pwa_offline.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F34_FEATURE_ID,
      contract: F34_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF34Action = async (
  request: Request,
  deps: Batch7RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F34.",
        },
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F34_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF34Audit(
      deps,
      auth.principal,
      "DELETE_MOBILE_SYNC_CURSOR",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F34_FEATURE_ID,
        contract: F34_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return buildNoStoreJsonResponse(
      {
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f34PwaRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid offline PWA sync payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const result = reconcileOfflineSyncCursor(auth.principal.tenantId, payload);
  if (!result.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: result.reason,
          message:
            "Offline mutation sequences must be strictly monotonic and greater than previousCursor.",
        },
      },
      409
    );
  }

  const signature = signSyncCursorReceipt(result, deps.signingSecret);
  const storedPayload = sanitizePayloadForStorage(
    payload,
    result.pushEndpointHash
  );
  const payloadHash = sha256Canonical(storedPayload);

  let degraded = false;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF34Audit(
      deps,
      auth.principal,
      "UPDATE_MOBILE_SYNC_CURSOR",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F34_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: storedPayload,
      extraMetaJson: { payloadHash, result, signature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F34 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F34_FEATURE_ID,
        contract: F34_CONTRACT_ID,
        record: updated.record,
        result,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F34_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F34_FEATURE_ID,
        contract: F34_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF34Audit(
    deps,
    auth.principal,
    "CREATE_MOBILE_SYNC_CURSOR",
    payloadHash
  );
  const created = await deps.repository.createRecord(F34_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: storedPayload,
    extraMetaJson: { payloadHash, result, signature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F34_EVENT_TYPE,
    source: F34_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      deviceId: result.deviceId,
      nextCursor: result.nextCursor,
      appliedCount: result.appliedCount,
      pushEndpointHash: result.pushEndpointHash,
      lighthouseScore: result.lighthouseScore,
      slaWithinBudget: result.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "pwa_offline.synced",
        data: {
          recordId: created.id,
          deviceId: result.deviceId,
          nextCursor: result.nextCursor,
          appliedCount: result.appliedCount,
          lighthouseScore: result.lighthouseScore,
          slaWithinBudget: result.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "pwa_offline.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F34_FEATURE_ID,
      contract: F34_CONTRACT_ID,
      record: created,
      result,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

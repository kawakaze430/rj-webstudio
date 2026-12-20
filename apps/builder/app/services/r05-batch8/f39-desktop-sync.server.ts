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
import type { Batch8RuntimeDeps } from "./runtime-composition.server";

export const F39_FEATURE_ID = "R05-F39" as const;
export const F39_CONTRACT_ID = "contracts.desktop.shell.v1" as const;
export const F39_MODEL_KEY = "r05DesktopSyncStateF39" as const;
export const F39_EVENT_TYPE =
  "com.atelier.r05.standalone_desktop_app_webstudio.v1" as const;
export const F39_ROUTE_SOURCE = "/api/v2/desktop-sync" as const;

export const f39PendingOpSchema = z.object({
  opId: z.string().min(1).max(120),
  kind: z.enum(["git-commit", "token-import", "canvas-save"]),
  seq: z.number().int().min(0),
});

export type F39PendingOp = z.infer<typeof f39PendingOpSchema>;

export const f39DesktopSyncRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  deviceId: z.string().min(1).max(120),
  platform: z.enum(["macos", "windows", "linux"]),
  lastSeq: z.number().int().min(0).default(0),
  pendingOps: z.array(f39PendingOpSchema).min(1).max(100),
  airGappedMode: z.boolean().default(false),
  keychainBacked: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F39DesktopSyncRequest = z.infer<typeof f39DesktopSyncRequestSchema>;

export interface F39ReconcileSuccess {
  readonly ok: true;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly platform: F39DesktopSyncRequest["platform"];
  readonly nextSeq: number;
  readonly appliedOpsCount: number;
  readonly airGappedMode: boolean;
  readonly keychainBacked: boolean;
  readonly syncMs: number;
  readonly stateDigest: string;
}

export interface F39ReconcileFailure {
  readonly ok: false;
  readonly reason: "STALE_DESKTOP_CURSOR";
}

export type F39ReconcileResult = F39ReconcileSuccess | F39ReconcileFailure;

export const reconcileDesktopDeltaSync = (
  tenantId: string,
  input: F39DesktopSyncRequest
): F39ReconcileResult => {
  const startMs = performance.now();
  let cursor = input.lastSeq;
  for (const op of input.pendingOps) {
    if (op.seq <= cursor) {
      return { ok: false, reason: "STALE_DESKTOP_CURSOR" };
    }
    cursor = op.seq;
  }

  const stateDigest = sha256Canonical({
    tenantId,
    deviceId: input.deviceId,
    platform: input.platform,
    nextSeq: cursor,
    pendingOps: input.pendingOps,
    airGappedMode: input.airGappedMode,
    keychainBacked: input.keychainBacked,
  });

  return {
    ok: true,
    tenantId,
    deviceId: input.deviceId,
    platform: input.platform,
    nextSeq: cursor,
    appliedOpsCount: input.pendingOps.length,
    airGappedMode: input.airGappedMode,
    keychainBacked: input.keychainBacked,
    syncMs: measureServerMs(startMs),
    stateDigest,
  };
};

export const signDesktopSyncState = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyDesktopSyncState = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF39Audit = async (
  deps: Batch8RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F39_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

const sanitizePayloadForStorage = (
  payload: F39DesktopSyncRequest
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  deviceId: payload.deviceId,
  platform: payload.platform,
  lastSeq: payload.lastSeq,
  pendingOps: payload.pendingOps,
  airGappedMode: payload.airGappedMode,
  keychainBacked: payload.keychainBacked,
});

export const handleF39Loader = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F39.",
          remaining: rate.remaining,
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
          F39_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F39_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Desktop sync state record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F39_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "desktop_sync.snapshot",
        data: {
          featureId: F39_FEATURE_ID,
          contract: F39_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "desktop_sync.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F39_FEATURE_ID,
      contract: F39_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF39Action = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F39.",
          remaining: rate.remaining,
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
      F39_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF39Audit(
      deps,
      auth.principal,
      "DELETE_DESKTOP_SYNC_STATE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F39_FEATURE_ID,
        contract: F39_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        remaining: rate.remaining,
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

  const parsed = f39DesktopSyncRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid desktop sync payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const result = reconcileDesktopDeltaSync(auth.principal.tenantId, payload);
  if (!result.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: result.reason,
          message:
            "Desktop pending op sequences must be strictly monotonic and greater than lastSeq.",
        },
      },
      409
    );
  }

  const signature = signDesktopSyncState(result, deps.signingSecret);
  const storedPayload = sanitizePayloadForStorage(payload);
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
    const auditChecksum = await appendF39Audit(
      deps,
      auth.principal,
      "UPDATE_DESKTOP_SYNC_STATE",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F39_MODEL_KEY, {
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
            message: "Optimistic lock conflict on R05-F39 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F39_FEATURE_ID,
        contract: F39_CONTRACT_ID,
        record: updated.record,
        result,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F39_MODEL_KEY,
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
        featureId: F39_FEATURE_ID,
        contract: F39_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF39Audit(
    deps,
    auth.principal,
    "CREATE_DESKTOP_SYNC_STATE",
    payloadHash
  );
  const created = await deps.repository.createRecord(F39_MODEL_KEY, {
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
    type: F39_EVENT_TYPE,
    source: F39_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      deviceId: result.deviceId,
      platform: result.platform,
      nextSeq: result.nextSeq,
      appliedOpsCount: result.appliedOpsCount,
      airGappedMode: result.airGappedMode,
      keychainBacked: result.keychainBacked,
      stateDigest: result.stateDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "desktop_sync.synced",
        data: {
          recordId: created.id,
          deviceId: result.deviceId,
          platform: result.platform,
          nextSeq: result.nextSeq,
          appliedOpsCount: result.appliedOpsCount,
          airGappedMode: result.airGappedMode,
          keychainBacked: result.keychainBacked,
          stateDigest: result.stateDigest,
        },
      },
      {
        id: randomUUID(),
        event: "desktop_sync.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
          remaining: rate.remaining,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F39_FEATURE_ID,
      contract: F39_CONTRACT_ID,
      record: created,
      result,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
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
import type { Batch9RuntimeDeps } from "./runtime-composition.server";

export const F45_FEATURE_ID = "R05-F45" as const;
export const F45_CONTRACT_ID = "internal.core.v1" as const;
export const F45_MODEL_KEY = "r05FigmaTailwindSyncF45" as const;
export const F45_EVENT_TYPE =
  "com.atelier.r05.bidirectional_figma_variables_tailwind_v4_sync.v1" as const;
export const F45_ROUTE_SOURCE = "/api/v2/figma-tailwind-sync" as const;

export const f45SyncRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  figmaFileKey: z.string().min(1).max(120),
  baseTokens: z.record(z.string(), z.string()).default({}),
  figmaVariables: z.record(z.string(), z.string()),
  tailwindThemeTokens: z.record(z.string(), z.string()),
  conflictStrategy: z
    .enum(["fail-on-conflict", "figma-wins", "tailwind-wins"])
    .default("fail-on-conflict"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F45SyncRequest = z.infer<typeof f45SyncRequestSchema>;

export type F45SyncDiffResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly figmaFileKey: string;
      readonly mergedTokens: Record<string, string>;
      readonly tailwindThemeCss: string;
      readonly updatedKeys: readonly string[];
      readonly syncMs: number;
      readonly diffDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "TOKEN_SYNC_CONFLICT";
      readonly conflictingKeys: readonly string[];
    };

export const reconcileFigmaTailwindDiff = (
  tenantId: string,
  input: F45SyncRequest
): F45SyncDiffResult => {
  const startMs = performance.now();
  const keySet = new Set<string>([
    ...Object.keys(input.baseTokens),
    ...Object.keys(input.figmaVariables),
    ...Object.keys(input.tailwindThemeTokens),
  ]);
  const sortedKeys = Array.from(keySet).sort((a, b) => a.localeCompare(b));

  const conflictingKeys: string[] = [];
  const updatedKeys: string[] = [];
  const mergedTokens: Record<string, string> = {};

  for (const key of sortedKeys) {
    const baseVal = Object.prototype.hasOwnProperty.call(input.baseTokens, key)
      ? input.baseTokens[key]
      : undefined;
    const figmaVal = Object.prototype.hasOwnProperty.call(
      input.figmaVariables,
      key
    )
      ? input.figmaVariables[key]
      : undefined;
    const twVal = Object.prototype.hasOwnProperty.call(
      input.tailwindThemeTokens,
      key
    )
      ? input.tailwindThemeTokens[key]
      : undefined;

    const figmaChanged = figmaVal !== baseVal;
    const twChanged = twVal !== baseVal;

    let resolved: string | undefined;
    if (figmaChanged && twChanged && figmaVal !== twVal) {
      if (input.conflictStrategy === "fail-on-conflict") {
        conflictingKeys.push(key);
        continue;
      }
      resolved = input.conflictStrategy === "figma-wins" ? figmaVal : twVal;
    } else if (figmaChanged) {
      resolved = figmaVal;
    } else if (twChanged) {
      resolved = twVal;
    } else {
      resolved = baseVal;
    }

    if (resolved !== undefined) {
      mergedTokens[key] = resolved;
    }
    if (resolved !== baseVal) {
      updatedKeys.push(key);
    }
  }

  if (conflictingKeys.length > 0) {
    return {
      ok: false,
      reason: "TOKEN_SYNC_CONFLICT",
      conflictingKeys,
    };
  }

  const cssLines = Object.entries(mergedTokens).map(
    ([key, value]) => `  --${key}: ${value};`
  );
  const tailwindThemeCss =
    cssLines.length > 0 ? `@theme {\n${cssLines.join("\n")}\n}` : "@theme {}";

  const syncMs = measureServerMs(startMs);
  const diffDigest = sha256Canonical({
    tenantId,
    figmaFileKey: input.figmaFileKey,
    mergedTokens,
    updatedKeys,
  });

  return {
    ok: true,
    tenantId,
    figmaFileKey: input.figmaFileKey,
    mergedTokens,
    tailwindThemeCss,
    updatedKeys,
    syncMs,
    diffDigest,
  };
};

export const signFigmaTailwindSync = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyFigmaTailwindSync = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF45Loader = async (
  request: Request,
  deps: Batch9RuntimeDeps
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
          message: "Rate limit exceeded for R05-F45.",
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
          F45_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F45_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Figma/Tailwind sync record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F45_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "figma_tailwind_sync.snapshot",
        data: {
          featureId: F45_FEATURE_ID,
          contract: F45_CONTRACT_ID,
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
        event: "figma_tailwind_sync.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F45_FEATURE_ID,
      contract: F45_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      remaining: rate.remaining,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF45Action = async (
  request: Request,
  deps: Batch9RuntimeDeps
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
          message: "Rate limit exceeded for R05-F45.",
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
      F45_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F45_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_FIGMA_TAILWIND_SYNC",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id: idParam }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F45_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum: auditEntry.auditChecksum,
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

  const parsed = f45SyncRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid Figma/Tailwind sync request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    figmaFileKey: payload.figmaFileKey,
    baseTokens: payload.baseTokens,
    figmaVariables: payload.figmaVariables,
    tailwindThemeTokens: payload.tailwindThemeTokens,
    conflictStrategy: payload.conflictStrategy,
  });

  const syncResult = reconcileFigmaTailwindDiff(
    auth.principal.tenantId,
    payload
  );
  if (!syncResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: syncResult.reason,
          message:
            "Conflicting edits detected in both Figma variables and Tailwind theme tokens.",
          conflictingKeys: syncResult.conflictingKeys,
        },
        remaining: rate.remaining,
      },
      409
    );
  }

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
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F45_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_FIGMA_TAILWIND_SYNC",
      costUnits: 1,
      payloadDigest: payloadHash,
    });
    const syncSignature = signFigmaTailwindSync(
      {
        tenantId: auth.principal.tenantId,
        figmaFileKey: syncResult.figmaFileKey,
        diffDigest: syncResult.diffDigest,
        updatedKeys: syncResult.updatedKeys,
        auditChecksum: auditEntry.auditChecksum,
      },
      deps.signingSecret
    );
    const updated = await deps.repository.updateOptimistic(F45_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        syncResult,
        syncSignature,
      },
      auditChecksum: auditEntry.auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message:
              updated.reason === "NOT_FOUND"
                ? "R05-F45 record not found."
                : "Optimistic lock conflict on R05-F45 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F45_FEATURE_ID,
        contract: F45_CONTRACT_ID,
        record: updated.record,
        syncResult,
        syncSignature,
        degraded,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F45_MODEL_KEY,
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
        featureId: F45_FEATURE_ID,
        contract: F45_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditEntry = await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F45_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_FIGMA_TAILWIND_SYNC",
    costUnits: 1,
    payloadDigest: payloadHash,
  });
  const syncSignature = signFigmaTailwindSync(
    {
      tenantId: auth.principal.tenantId,
      figmaFileKey: syncResult.figmaFileKey,
      diffDigest: syncResult.diffDigest,
      updatedKeys: syncResult.updatedKeys,
      auditChecksum: auditEntry.auditChecksum,
    },
    deps.signingSecret
  );
  const created = await deps.repository.createRecord(F45_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      syncResult,
      syncSignature,
    },
    auditChecksum: auditEntry.auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F45_EVENT_TYPE,
    source: F45_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      figmaFileKey: syncResult.figmaFileKey,
      updatedKeys: syncResult.updatedKeys,
      diffDigest: syncResult.diffDigest,
      syncMs: syncResult.syncMs,
      conflictStrategy: payload.conflictStrategy,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "figma_tailwind_sync.reconciled",
        data: {
          recordId: created.id,
          figmaFileKey: syncResult.figmaFileKey,
          updatedKeys: syncResult.updatedKeys,
          syncMs: syncResult.syncMs,
        },
      },
      {
        id: randomUUID(),
        event: "figma_tailwind_sync.completed",
        data: {
          eventId: event.id,
          diffDigest: syncResult.diffDigest,
          syncSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F45_FEATURE_ID,
      contract: F45_CONTRACT_ID,
      record: created,
      syncResult,
      syncSignature,
      degraded,
      circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
        ? "OPEN"
        : "CLOSED",
      remaining: rate.remaining,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

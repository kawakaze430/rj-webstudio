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
import type { Batch9RuntimeDeps } from "./runtime-composition.server";

export const F42_FEATURE_ID = "R05-F42" as const;
export const F42_CONTRACT_ID = "internal.core.v1" as const;
export const F42_MODEL_KEY = "r05AnchorPopoversF42" as const;
export const F42_EVENT_TYPE =
  "com.atelier.r05.css_anchor_positioning_popover_api_author.v1" as const;
export const F42_ROUTE_SOURCE = "/api/v2/anchor-popovers" as const;

const ANCHOR_DASHED_IDENT_REGEX = /^--[a-zA-Z0-9_-]{1,60}$/;

export const f42AnchorPopoverRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  anchorName: z.string().min(1).max(64),
  popoverMode: z.enum(["auto", "manual"]).default("auto"),
  positionArea: z
    .enum([
      "top",
      "bottom",
      "left",
      "right",
      "top span-right",
      "bottom span-right",
    ])
    .default("bottom"),
  flipFallbacks: z
    .array(z.enum(["flip-block", "flip-inline", "flip-start"]))
    .default(["flip-block"]),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F42AnchorPopoverRequest = z.infer<
  typeof f42AnchorPopoverRequestSchema
>;

export type AnchorPopoverCompileResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly anchorName: string;
      readonly popoverAttr: string;
      readonly compiledCss: string;
      readonly jsBundleDeltaBytes: 0;
      readonly compileMs: number;
      readonly ruleDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "INVALID_ANCHOR_IDENT";
    };

export const compileAnchorPopoverRule = (
  tenantId: string,
  input: F42AnchorPopoverRequest
): AnchorPopoverCompileResult => {
  const startMs = performance.now();
  if (!ANCHOR_DASHED_IDENT_REGEX.test(input.anchorName)) {
    return {
      ok: false,
      reason: "INVALID_ANCHOR_IDENT",
    };
  }

  const fallbacks =
    input.flipFallbacks.length > 0 ? input.flipFallbacks.join(", ") : "none";
  const popoverAttr = `popover="${input.popoverMode}"`;
  const compiledCss = [
    `[data-anchor="${input.anchorName}"] { anchor-name: ${input.anchorName}; }`,
    `[data-popover-for="${input.anchorName}"] { position-anchor: ${input.anchorName}; position-area: ${input.positionArea}; position-try-fallbacks: ${fallbacks}; }`,
  ].join("\n");
  const compileMs = measureServerMs(startMs);
  const ruleDigest = sha256Canonical({
    tenantId,
    anchorName: input.anchorName,
    popoverMode: input.popoverMode,
    positionArea: input.positionArea,
    flipFallbacks: input.flipFallbacks,
    compiledCss,
    popoverAttr,
    jsBundleDeltaBytes: 0,
  });

  return {
    ok: true,
    tenantId,
    anchorName: input.anchorName,
    popoverAttr,
    compiledCss,
    jsBundleDeltaBytes: 0,
    compileMs,
    ruleDigest,
  };
};

export const signAnchorPopoverRule = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyAnchorPopoverRule = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF42Audit = async (
  deps: Batch9RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F42_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF42Loader = async (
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
          message: "Rate limit exceeded for R05-F42.",
        },
        remaining: rate.remaining,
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
          F42_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F42_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Anchor popover rule not found for tenant.",
        },
        remaining: rate.remaining,
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F42_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "anchor_popovers.snapshot",
        data: {
          featureId: F42_FEATURE_ID,
          contract: F42_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "anchor_popovers.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F42_FEATURE_ID,
      contract: F42_CONTRACT_ID,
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

export const handleF42Action = async (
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
          message: "Rate limit exceeded for R05-F42.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const streamQuery =
    url.searchParams.get("stream") === "sse" ||
    url.searchParams.get("stream") === "1";

  if (method === "DELETE") {
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Query param 'id' required.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F42_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Anchor popover rule not found.",
          },
          remaining: rate.remaining,
        },
        404
      );
    }
    const auditChecksum = await appendF42Audit(
      deps,
      auth.principal,
      "DELETE_ANCHOR_POPOVER_RULE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F42_FEATURE_ID,
        contract: F42_CONTRACT_ID,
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
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const parsed = f42AnchorPopoverRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid anchor popover request payload.",
          issues: parsed.error.issues,
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payload = parsed.data;
  const compiled = compileAnchorPopoverRule(auth.principal.tenantId, payload);
  if (!compiled.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: compiled.reason,
          message:
            "anchorName must be a valid CSS dashed-ident matching /^--[a-zA-Z0-9_-]{1,60}$/.",
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    anchorName: payload.anchorName,
    popoverMode: payload.popoverMode,
    positionArea: payload.positionArea,
    flipFallbacks: payload.flipFallbacks,
  });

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

  const shouldStreamSse = Boolean(payload.streamSse || streamQuery);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }

    const auditChecksum = await appendF42Audit(
      deps,
      auth.principal,
      "UPDATE_ANCHOR_POPOVER_RULE",
      payloadHash
    );
    const ruleSignature = signAnchorPopoverRule(
      {
        tenantId: auth.principal.tenantId,
        anchorName: compiled.anchorName,
        popoverAttr: compiled.popoverAttr,
        compiledCss: compiled.compiledCss,
        jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
        ruleDigest: compiled.ruleDigest,
        auditChecksum,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F42_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_RULE" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        compiled,
        ruleSignature,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      if (updated.reason === "NOT_FOUND") {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Anchor popover rule not found.",
            },
            remaining: rate.remaining,
          },
          404
        );
      }
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F42 record.",
          },
          remaining: rate.remaining,
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F42_EVENT_TYPE,
      source: F42_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        anchorName: compiled.anchorName,
        popoverAttr: compiled.popoverAttr,
        jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
        compileMs: compiled.compileMs,
        ruleDigest: compiled.ruleDigest,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "anchor_popovers.updated",
          data: {
            recordId: updated.record.id,
            ruleDigest: compiled.ruleDigest,
            compileMs: compiled.compileMs,
            jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
            remaining: rate.remaining,
          },
        },
        {
          id: randomUUID(),
          event: "anchor_popovers.completed",
          data: { eventId: event.id, ruleSignature, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F42_FEATURE_ID,
        contract: F42_CONTRACT_ID,
        record: updated.record,
        compiled,
        ruleSignature,
        event,
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F42_MODEL_KEY,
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
          remaining: rate.remaining,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F42_FEATURE_ID,
        contract: F42_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF42Audit(
    deps,
    auth.principal,
    "CREATE_ANCHOR_POPOVER_RULE",
    payloadHash
  );
  const ruleSignature = signAnchorPopoverRule(
    {
      tenantId: auth.principal.tenantId,
      anchorName: compiled.anchorName,
      popoverAttr: compiled.popoverAttr,
      compiledCss: compiled.compiledCss,
      jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
      ruleDigest: compiled.ruleDigest,
      auditChecksum,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F42_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_RULE" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      compiled,
      ruleSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F42_EVENT_TYPE,
    source: F42_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      anchorName: compiled.anchorName,
      popoverAttr: compiled.popoverAttr,
      jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
      compileMs: compiled.compileMs,
      ruleDigest: compiled.ruleDigest,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "anchor_popovers.compiled",
        data: {
          recordId: created.id,
          ruleDigest: compiled.ruleDigest,
          compileMs: compiled.compileMs,
          jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
          remaining: rate.remaining,
        },
      },
      {
        id: randomUUID(),
        event: "anchor_popovers.completed",
        data: { eventId: event.id, ruleSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F42_FEATURE_ID,
      contract: F42_CONTRACT_ID,
      record: created,
      compiled,
      ruleSignature,
      event,
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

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

export const F43_FEATURE_ID = "R05-F43" as const;
export const F43_CONTRACT_ID = "internal.core.v1" as const;
export const F43_MODEL_KEY = "r05ScrollAnimationsF43" as const;
export const F43_EVENT_TYPE =
  "com.atelier.r05.scroll_driven_css_animations_view_transitions.v1" as const;
export const F43_ROUTE_SOURCE = "/api/v2/scroll-animations" as const;
export const COMPOSITOR_ONLY_PROPS = [
  "transform",
  "opacity",
  "clip-path",
  "filter",
] as const;

const COMPOSITOR_ONLY_PROP_SET: ReadonlySet<string> = new Set(
  COMPOSITOR_ONLY_PROPS
);
const CSS_IDENTIFIER_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]{0,60}$/;

export const f43KeyframeSchema = z.object({
  offset: z.number().min(0).max(100),
  properties: z.record(z.string(), z.string()),
});

export type F43Keyframe = z.infer<typeof f43KeyframeSchema>;

export const f43ScrollAnimationRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  animationName: z.string().regex(CSS_IDENTIFIER_REGEX),
  timeline: z.enum(["scroll()", "view()"]).default("view()"),
  viewTransitionName: z.string().regex(CSS_IDENTIFIER_REGEX).optional(),
  keyframes: z.array(f43KeyframeSchema).min(2).max(10),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F43ScrollAnimationRequest = z.infer<
  typeof f43ScrollAnimationRequestSchema
>;

export type CompileScrollDrivenAnimationResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly animationName: string;
      readonly timeline: "scroll()" | "view()";
      readonly compiledCss: string;
      readonly compositorSafe: true;
      readonly jsBundleDeltaBytes: 0;
      readonly compileMs: number;
      readonly astDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "NON_COMPOSITOR_PROPERTY";
      readonly offendingProps: readonly string[];
    };

export const compileScrollDrivenAnimation = (
  tenantId: string,
  input: F43ScrollAnimationRequest
): CompileScrollDrivenAnimationResult => {
  const startMs = performance.now();
  const offendingSet = new Set<string>();

  for (const frame of input.keyframes) {
    for (const rawProp of Object.keys(frame.properties)) {
      const normalized = rawProp.trim().toLowerCase();
      if (!COMPOSITOR_ONLY_PROP_SET.has(normalized)) {
        offendingSet.add(normalized);
      }
    }
  }

  if (offendingSet.size > 0) {
    return {
      ok: false,
      reason: "NON_COMPOSITOR_PROPERTY",
      offendingProps: Array.from(offendingSet),
    };
  }

  const sortedKeyframes = [...input.keyframes].sort(
    (a, b) => a.offset - b.offset
  );
  const keyframeBlocks = sortedKeyframes.map((frame) => {
    const declarations = Object.entries(frame.properties)
      .map(
        ([rawProp, value]) => `    ${rawProp.trim().toLowerCase()}: ${value};`
      )
      .join("\n");
    return `  ${frame.offset}% {\n${declarations}\n  }`;
  });

  const classDeclarations = [
    `  animation-name: ${input.animationName};`,
    `  animation-timeline: ${input.timeline};`,
    "  animation-fill-mode: both;",
  ];
  if (input.viewTransitionName) {
    classDeclarations.push(
      `  view-transition-name: ${input.viewTransitionName};`
    );
  }

  const compiledCss = [
    `@keyframes ${input.animationName} {`,
    ...keyframeBlocks,
    "}",
    `.${input.animationName} {`,
    ...classDeclarations,
    "}",
  ].join("\n");

  const astDigest = sha256Canonical({
    tenantId,
    animationName: input.animationName,
    timeline: input.timeline,
    viewTransitionName: input.viewTransitionName ?? null,
    keyframes: sortedKeyframes,
    compositorSafe: true,
    jsBundleDeltaBytes: 0,
  });
  const compileMs = measureServerMs(startMs);

  return {
    ok: true,
    tenantId,
    animationName: input.animationName,
    timeline: input.timeline,
    compiledCss,
    compositorSafe: true,
    jsBundleDeltaBytes: 0,
    compileMs,
    astDigest,
  };
};

export const signScrollAnimationAst = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyScrollAnimationAst = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF43Audit = async (
  deps: Batch9RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F43_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF43Loader = async (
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
          message: "Rate limit exceeded for R05-F43.",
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
          F43_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F43_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Scroll animation record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F43_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "scroll_animation.snapshot",
        data: {
          featureId: F43_FEATURE_ID,
          contract: F43_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          compositorOnlyProps: COMPOSITOR_ONLY_PROPS,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "scroll_animation.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F43_FEATURE_ID,
      contract: F43_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      compositorOnlyProps: COMPOSITOR_ONLY_PROPS,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF43Action = async (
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
          message: "Rate limit exceeded for R05-F43.",
        },
        remaining: rate.remaining,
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
      F43_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF43Audit(
      deps,
      auth.principal,
      "DELETE_SCROLL_ANIMATION",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F43_FEATURE_ID,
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

  const parsed = f43ScrollAnimationRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid scroll animation request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const compiled = compileScrollDrivenAnimation(
    auth.principal.tenantId,
    payload
  );
  if (!compiled.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: compiled.reason,
          message:
            "Keyframes may only animate compositor-safe properties (transform, opacity, clip-path, filter).",
          offendingProps: compiled.offendingProps,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    animationName: payload.animationName,
    timeline: payload.timeline,
    viewTransitionName: payload.viewTransitionName ?? null,
    keyframes: payload.keyframes,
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

  const astSignature = signScrollAnimationAst(compiled, deps.signingSecret);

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
    const auditChecksum = await appendF43Audit(
      deps,
      auth.principal,
      "UPDATE_SCROLL_ANIMATION",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F43_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, compiled, astSignature },
      auditChecksum,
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
                ? "R05-F43 record not found for tenant."
                : "Optimistic lock conflict on R05-F43 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F43_FEATURE_ID,
        contract: F43_CONTRACT_ID,
        record: updated.record,
        compiled,
        astSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F43_MODEL_KEY,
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
        featureId: F43_FEATURE_ID,
        contract: F43_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF43Audit(
    deps,
    auth.principal,
    "CREATE_SCROLL_ANIMATION",
    payloadHash
  );
  const created = await deps.repository.createRecord(F43_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, compiled, astSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F43_EVENT_TYPE,
    source: F43_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      animationName: compiled.animationName,
      timeline: compiled.timeline,
      compositorSafe: compiled.compositorSafe,
      jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
      astDigest: compiled.astDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "scroll_animation.compiled",
        data: {
          recordId: created.id,
          animationName: compiled.animationName,
          timeline: compiled.timeline,
          compositorSafe: compiled.compositorSafe,
          jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
          astDigest: compiled.astDigest,
        },
      },
      {
        id: randomUUID(),
        event: "scroll_animation.completed",
        data: { eventId: event.id, astSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F43_FEATURE_ID,
      contract: F43_CONTRACT_ID,
      record: created,
      compiled,
      astSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

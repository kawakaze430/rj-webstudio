import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  authenticateR05Request,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  hmacSha256Hex,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch14RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F69" as const;
const MODEL_KEY = "r05WebglRiveCanvasF69" as const;
const EVENT_TYPE =
  "com.atelier.r05.visual_webgl_css_3d_rive_interactive_canvas.v1";

const ROLE_LEVEL: Record<R05Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const hasRequiredRole = (
  principal: VerifiedPrincipal,
  required: R05Role
): boolean =>
  principal.roles.some((r) => ROLE_LEVEL[r] >= ROLE_LEVEL[required]);

const StateMachineBindingSchema = z.object({
  domToken: z.string().min(1),
  trigger: z.enum(["scroll", "hover", "click", "viewport"]),
  targetInput: z.string().min(1),
});

const WebglRiveCanvasCreateSchema = z.object({
  sceneName: z.string().min(2).max(120),
  runtimeEngine: z
    .enum(["rive-wasm", "three-webgl", "spline", "css-3d"])
    .default("rive-wasm"),
  placement: z.enum(["above-fold", "below-fold"]).default("below-fold"),
  lazyHydrate: z.boolean().default(true),
  r17StaticFallbackUrl: z.string().url().optional(),
  stateMachineBindings: z.array(StateMachineBindingSchema).min(1),
  estimatedFrameTimeMs: z.number().positive().default(11.5),
  estimatedLcpDeltaMs: z.number().default(0),
});

const WebglRiveCanvasUpdateSchema =
  WebglRiveCanvasCreateSchema.partial().extend({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
  });

const DeleteSchema = z.object({
  id: z.string().min(1),
});

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const evaluateCanvasMetrics = (
  input: z.infer<typeof WebglRiveCanvasCreateSchema>
) => {
  const fpsTargetMet = input.estimatedFrameTimeMs <= 16.67;
  const zeroLcpRegression = input.estimatedLcpDeltaMs <= 0;
  const estimatedFps = Math.min(
    120,
    Math.round(1000 / input.estimatedFrameTimeMs)
  );
  const intersectionObserverConfig = {
    rootMargin: "200px 0px",
    threshold: 0.1,
  };

  return {
    fpsTargetMet,
    zeroLcpRegression,
    estimatedFps,
    intersectionObserverConfig,
    bindingCount: input.stateMachineBindings.length,
  };
};

const passesHydrationGuard = (input: {
  readonly placement: "above-fold" | "below-fold";
  readonly lazyHydrate: boolean;
  readonly r17StaticFallbackUrl?: string;
}): boolean => {
  if (
    input.placement === "below-fold" &&
    (!input.lazyHydrate || !input.r17StaticFallbackUrl)
  ) {
    return false;
  }
  return true;
};

export const handleF69Loader = async (
  request: Request,
  deps: Batch14RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }
  if (!hasRequiredRole(auth.principal, "viewer")) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  const url = new URL(request.url);
  const degraded = deps.circuitBreaker.isOpen(tenantId);

  if (url.searchParams.get("stream") === "sse") {
    const items = await deps.repository.listActive(MODEL_KEY, tenantId, 20);
    const payload = [
      `event: ${EVENT_TYPE}`,
      `data: ${JSON.stringify({ featureId: FEATURE_ID, tenantId, degraded, count: items.length })}`,
      "",
      "",
    ].join("\n");
    return new Response(payload, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  const id = url.searchParams.get("id");
  if (id) {
    const record = await deps.repository.findById(MODEL_KEY, tenantId, id);
    if (!record) {
      return jsonResponse({ error: "NOT_FOUND", degraded }, 404);
    }
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record,
        circuitState: degraded ? "OPEN" : "CLOSED",
        degraded,
      },
      200
    );
  }

  const items = await deps.repository.listActive(MODEL_KEY, tenantId, 50);
  return jsonResponse(
    {
      featureId: FEATURE_ID,
      items,
      circuitState: degraded ? "OPEN" : "CLOSED",
      degraded,
    },
    200
  );
};

export const handleF69Action = async (
  request: Request,
  deps: Batch14RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }

  const method = request.method.toUpperCase();
  const requiredRole: R05Role = method === "DELETE" ? "admin" : "editor";
  if (!hasRequiredRole(auth.principal, requiredRole)) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  let rawBody: unknown = {};
  try {
    rawBody = await request.json();
  } catch {
    const urlId = new URL(request.url).searchParams.get("id");
    rawBody = urlId ? { id: urlId } : {};
  }

  if (method === "DELETE") {
    const parsed = DeleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_DELETE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const deleted = await deps.repository.softDeleteCascade(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!deleted) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      entityId: parsed.data.id,
      detailJson: { deleted: true },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: true,
        id: parsed.data.id,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsed = WebglRiveCanvasUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_UPDATE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const existing = await deps.repository.findById(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!existing) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    const mergedRaw = {
      ...(existing.payloadJson as Record<string, unknown>),
      ...parsed.data,
    };
    const mergedParsed = WebglRiveCanvasCreateSchema.safeParse(mergedRaw);
    if (!mergedParsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          issues: mergedParsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    if (!passesHydrationGuard(mergedParsed.data)) {
      return jsonResponse(
        {
          error: "LCP_HYDRATION_GUARD_FAILED",
          message:
            "Below-fold interactive canvases require lazyHydrate=true and an R17 static fallback URL.",
          degraded: false,
        },
        400
      );
    }
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const metrics = evaluateCanvasMetrics(mergedParsed.data);
    const auditChecksum = sha256Canonical({
      payload: mergedParsed.data,
      metrics,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
    const cloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      source: "/api/v2/webgl-rive-canvas",
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        tenantId,
        sceneName: mergedParsed.data.sceneName,
        runtimeEngine: mergedParsed.data.runtimeEngine,
        placement: mergedParsed.data.placement,
        fpsTargetMet: metrics.fpsTargetMet,
        zeroLcpRegression: metrics.zeroLcpRegression,
      },
    };
    const extraMetaJson = {
      ...metrics,
      signature,
      cloudEvent,
    };
    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: mergedParsed.data,
      extraMetaJson,
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return jsonResponse(
        {
          error:
            updated.reason === "CONFLICT"
              ? "OPTIMISTIC_LOCK_CONFLICT"
              : "NOT_FOUND",
          degraded,
        },
        updated.reason === "CONFLICT" ? 409 : 404
      );
    }
    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      entityId: updated.record.id,
      detailJson: {
        version: updated.record.version,
        fpsTargetMet: metrics.fpsTargetMet,
        zeroLcpRegression: metrics.zeroLcpRegression,
      },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        ...metrics,
        auditChecksum,
        signature,
        cloudEvent,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = WebglRiveCanvasCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        degraded: false,
      },
      400
    );
  }

  if (!passesHydrationGuard(parsed.data)) {
    return jsonResponse(
      {
        error: "LCP_HYDRATION_GUARD_FAILED",
        message:
          "Below-fold interactive canvases require lazyHydrate=true and an R17 static fallback URL.",
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f69-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

  const existingIdem = await deps.repository.findByIdempotencyKey(
    MODEL_KEY,
    tenantId,
    idempotencyKey
  );
  if (existingIdem) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deduplicated: true,
        record: existingIdem,
        degraded: existingIdem.degraded,
      },
      200
    );
  }

  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const metrics = evaluateCanvasMetrics(parsed.data);
  const id = randomUUID();
  const auditChecksum = sha256Canonical({
    payload: parsed.data,
    metrics,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/webgl-rive-canvas",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      sceneName: parsed.data.sceneName,
      runtimeEngine: parsed.data.runtimeEngine,
      placement: parsed.data.placement,
      fpsTargetMet: metrics.fpsTargetMet,
      zeroLcpRegression: metrics.zeroLcpRegression,
    },
  };

  const extraMetaJson = {
    ...metrics,
    signature,
    cloudEvent,
  };

  const record = await deps.repository.createRecord(MODEL_KEY, {
    id,
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: parsed.data,
    extraMetaJson,
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: record.id,
    detailJson: {
      runtimeEngine: parsed.data.runtimeEngine,
      placement: parsed.data.placement,
      fpsTargetMet: metrics.fpsTargetMet,
      zeroLcpRegression: metrics.zeroLcpRegression,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      ...metrics,
      auditChecksum,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

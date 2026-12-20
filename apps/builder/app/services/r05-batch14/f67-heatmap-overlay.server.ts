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

const FEATURE_ID = "R05-F67" as const;
const MODEL_KEY = "r05HeatmapOverlayF67" as const;
const EVENT_TYPE =
  "com.atelier.r05.r07_privacy_first_heatmaps_funnel_telemetry_overlay.v1";

const MAX_BEACON_BYTES = 1024;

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

const CanvasNodeSchema = z.object({
  nodeId: z.string().min(1),
  selector: z.string().min(1),
});

const HotspotSchema = z.object({
  selector: z.string().min(1),
  clicks: z.number().int().min(0),
  rageClicks: z.number().int().min(0),
  scrollDepthPct: z.number().min(0).max(100),
});

const HeatmapOverlayCreateSchema = z.object({
  overlayName: z.string().min(2).max(120),
  pageRoute: z.string().min(1),
  deviceFilter: z.enum(["desktop", "tablet", "mobile", "all"]).default("all"),
  experimentId: z.string().optional(),
  campaignId: z.string().optional(),
  beaconBytes: z.number().int().min(1),
  canvasNodes: z.array(CanvasNodeSchema).min(1),
  hotspots: z.array(HotspotSchema).min(1),
  piiFields: z.array(z.string()).default([]),
});

const HeatmapOverlayUpdateSchema = HeatmapOverlayCreateSchema.partial().extend({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
});

const DeleteSchema = z.object({
  id: z.string().min(1),
});

type HeatmapOverlayInput = z.infer<typeof HeatmapOverlayCreateSchema>;

interface HeatmapTelemetryMetrics {
  readonly matchedSelectorCount: number;
  readonly selectorMatchPct: number;
  readonly fullSelectorMatch: boolean;
  readonly totalClicks: number;
  readonly totalRageClicks: number;
  readonly rageClickRatePct: number;
  readonly avgScrollDepthPct: number;
  readonly beaconSlaMet: boolean;
}

const round2 = (value: number): number => Math.round(value * 100) / 100;

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const computeHeatmapTelemetry = (
  input: HeatmapOverlayInput
): HeatmapTelemetryMetrics => {
  const nodeSelectors = new Set(input.canvasNodes.map((node) => node.selector));
  let matchedSelectorCount = 0;
  let totalClicks = 0;
  let totalRageClicks = 0;
  let totalScrollDepth = 0;

  for (const hotspot of input.hotspots) {
    if (nodeSelectors.has(hotspot.selector)) {
      matchedSelectorCount += 1;
    }
    totalClicks += hotspot.clicks;
    totalRageClicks += hotspot.rageClicks;
    totalScrollDepth += hotspot.scrollDepthPct;
  }

  const hotspotCount = input.hotspots.length;
  const selectorMatchPct = round2((matchedSelectorCount / hotspotCount) * 100);
  const fullSelectorMatch = matchedSelectorCount === hotspotCount;
  const rageClickRatePct =
    totalClicks === 0 ? 0 : round2((totalRageClicks / totalClicks) * 100);
  const avgScrollDepthPct = round2(totalScrollDepth / hotspotCount);
  const beaconSlaMet = input.beaconBytes <= MAX_BEACON_BYTES;

  return {
    matchedSelectorCount,
    selectorMatchPct,
    fullSelectorMatch,
    totalClicks,
    totalRageClicks,
    rageClickRatePct,
    avgScrollDepthPct,
    beaconSlaMet,
  };
};

export const handleF67Loader = async (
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

export const handleF67Action = async (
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
    const parsed = HeatmapOverlayUpdateSchema.safeParse(rawBody);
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
    if (
      parsed.data.piiFields !== undefined &&
      parsed.data.piiFields.length > 0
    ) {
      return jsonResponse(
        {
          error: "PRIVACY_PII_REJECTED",
          piiFields: parsed.data.piiFields,
          degraded: false,
        },
        400
      );
    }
    if (
      parsed.data.beaconBytes !== undefined &&
      parsed.data.beaconBytes > MAX_BEACON_BYTES
    ) {
      return jsonResponse(
        {
          error: "BEACON_BUDGET_EXCEEDED",
          beaconBytes: parsed.data.beaconBytes,
          maxBeaconBytes: MAX_BEACON_BYTES,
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

    const existingPayload = existing.payloadJson as Record<string, unknown>;
    const mergedPayload = {
      ...existingPayload,
      ...parsed.data,
    };
    const mergedParsed = HeatmapOverlayCreateSchema.safeParse(mergedPayload);
    const metrics = mergedParsed.success
      ? computeHeatmapTelemetry(mergedParsed.data)
      : undefined;
    const auditChecksum = sha256Canonical(
      metrics ? { payload: mergedPayload, metrics } : mergedPayload
    );
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
    const extraMeta = metrics ? { metrics, signature } : { signature };

    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: mergedPayload,
      extraMetaJson: extraMeta,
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
      detailJson: { version: updated.record.version, degraded },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        metrics,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = HeatmapOverlayCreateSchema.safeParse(rawBody);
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

  if (parsed.data.piiFields.length > 0) {
    return jsonResponse(
      {
        error: "PRIVACY_PII_REJECTED",
        piiFields: parsed.data.piiFields,
        degraded: false,
      },
      400
    );
  }

  if (parsed.data.beaconBytes > MAX_BEACON_BYTES) {
    return jsonResponse(
      {
        error: "BEACON_BUDGET_EXCEEDED",
        beaconBytes: parsed.data.beaconBytes,
        maxBeaconBytes: MAX_BEACON_BYTES,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f67-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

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

  const id = randomUUID();
  const metrics = computeHeatmapTelemetry(parsed.data);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({ payload: parsed.data, metrics });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/heatmap-overlay",
    subject: id,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      overlayName: parsed.data.overlayName,
      pageRoute: parsed.data.pageRoute,
      deviceFilter: parsed.data.deviceFilter,
      matchedSelectorCount: metrics.matchedSelectorCount,
      selectorMatchPct: metrics.selectorMatchPct,
      fullSelectorMatch: metrics.fullSelectorMatch,
      totalClicks: metrics.totalClicks,
      totalRageClicks: metrics.totalRageClicks,
      rageClickRatePct: metrics.rageClickRatePct,
      avgScrollDepthPct: metrics.avgScrollDepthPct,
      beaconSlaMet: metrics.beaconSlaMet,
    },
  };

  const extraMeta = {
    metrics,
    signature,
    cloudEvent,
  };

  const record = await deps.repository.createRecord(MODEL_KEY, {
    id,
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: parsed.data,
    extraMetaJson: extraMeta,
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
      pageRoute: parsed.data.pageRoute,
      deviceFilter: parsed.data.deviceFilter,
      selectorMatchPct: metrics.selectorMatchPct,
      beaconSlaMet: metrics.beaconSlaMet,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      metrics,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

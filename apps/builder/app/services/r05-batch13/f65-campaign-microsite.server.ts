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
import type { Batch13RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F65";
const MODEL_KEY = "r05CampaignMicrositeF65" as const;
const EVENT_TYPE =
  "com.atelier.r05.r12_campaign_microsite_bio_link_auto_spawner.v1";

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

const UtmParamsSchema = z.object({
  utm_source: z.string().min(1),
  utm_medium: z.string().min(1),
  utm_campaign: z.string().min(1),
  utm_content: z.string().min(1).optional(),
});

const SocialLinkSchema = z.object({
  label: z.string().min(1),
  url: z.string().min(1),
});

const CampaignMicrositeCreateSchema = z.object({
  campaignSlug: z.string().min(2).max(120),
  postizLaunchId: z.string().min(2).max(120),
  templateId: z.string().min(2).max(120),
  designTokens: z.record(z.string(), z.string()).default({}),
  utmParams: UtmParamsSchema,
  socialLinks: z.array(SocialLinkSchema).min(1),
  expectedDeploySeconds: z.number().min(0).default(4.2),
});

const CampaignMicrositeUpdateSchema =
  CampaignMicrositeCreateSchema.partial().extend({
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

const compileMicrositeManifest = (
  input: z.infer<typeof CampaignMicrositeCreateSchema>
) => {
  const safeSlug = input.campaignSlug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-");

  const searchParams = new URLSearchParams({
    utm_source: input.utmParams.utm_source,
    utm_medium: input.utmParams.utm_medium,
    utm_campaign: input.utmParams.utm_campaign,
  });
  if (input.utmParams.utm_content !== undefined) {
    searchParams.set("utm_content", input.utmParams.utm_content);
  }

  const liveUrl = `https://launches.atelier.studio/${safeSlug}?${searchParams.toString()}`;

  const requiredUtmValues = [
    input.utmParams.utm_source,
    input.utmParams.utm_medium,
    input.utmParams.utm_campaign,
  ];
  const presentUtmCount = requiredUtmValues.filter(
    (value) => value.trim().length > 0
  ).length;
  const utmCaptureRatio = presentUtmCount / requiredUtmValues.length;
  const deploySlaMet = input.expectedDeploySeconds < 10;

  return {
    campaignSlug: safeSlug,
    postizLaunchId: input.postizLaunchId,
    templateId: input.templateId,
    designTokens: input.designTokens,
    tokenCount: Object.keys(input.designTokens).length,
    utmParams: input.utmParams,
    socialLinks: input.socialLinks,
    bioLinkCount: input.socialLinks.length,
    liveUrl,
    utmCaptureRatio,
    expectedDeploySeconds: input.expectedDeploySeconds,
    deploySlaMet,
  };
};

export const handleF65Loader = async (
  request: Request,
  deps: Batch13RuntimeDeps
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

export const handleF65Action = async (
  request: Request,
  deps: Batch13RuntimeDeps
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
    const parsed = CampaignMicrositeUpdateSchema.safeParse(rawBody);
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
    const mergedPayload = {
      ...(existing.payloadJson as Record<string, unknown>),
      ...parsed.data,
    };
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: degraded ? "DEGRADED_UPDATED" : "ACTIVE",
      payloadJson: mergedPayload,
      auditChecksum: sha256Canonical(mergedPayload),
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
      detailJson: { version: updated.record.version },
    });
    return jsonResponse(
      { featureId: FEATURE_ID, record: updated.record, degraded },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = CampaignMicrositeCreateSchema.safeParse(rawBody);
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

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f65-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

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

  const manifest = compileMicrositeManifest(parsed.data);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const webhookReceipt = hmacSha256Hex(
    `${tenantId}:${manifest.postizLaunchId}:${manifest.campaignSlug}:${manifest.liveUrl}`,
    deps.signingSecret
  );
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/campaign-microsite",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      campaignSlug: manifest.campaignSlug,
      postizLaunchId: manifest.postizLaunchId,
      templateId: manifest.templateId,
      liveUrl: manifest.liveUrl,
      utmCaptureRatio: manifest.utmCaptureRatio,
      deploySlaMet: manifest.deploySlaMet,
      expectedDeploySeconds: manifest.expectedDeploySeconds,
    },
  };

  const extraMeta = { manifest, webhookReceipt, cloudEvent };
  const record = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_ACTIVE" : "ACTIVE",
    payloadJson: parsed.data,
    extraMetaJson: extraMeta,
    auditChecksum: sha256Canonical({ payload: parsed.data, extraMeta }),
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: record.id,
    detailJson: {
      campaignSlug: manifest.campaignSlug,
      postizLaunchId: manifest.postizLaunchId,
      liveUrl: manifest.liveUrl,
      utmCaptureRatio: manifest.utmCaptureRatio,
      deploySlaMet: manifest.deploySlaMet,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      manifest,
      liveUrl: manifest.liveUrl,
      utmCaptureRatio: manifest.utmCaptureRatio,
      deploySlaMet: manifest.deploySlaMet,
      webhookReceipt,
      cloudEvent,
      degraded,
    },
    201
  );
};

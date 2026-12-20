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
import type { Batch15RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F74" as const;
const MODEL_KEY = "r05WhiteLabelAgencyF74" as const;
const EVENT_TYPE =
  "com.atelier.r05.multi_tenant_white_label_agency_client_portal.v1";
const SSL_SLA_SECONDS = 60;
const CNAME_TARGET = "edge-whitelabel.custom-dns.internal";
const FORBIDDEN_BRAND_TOKENS = ["rj-webstudio", "webstudio", "r05"] as const;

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

const ClientSeatSchema = z.object({
  clientEmail: z.string().email(),
  role: z.enum(["client_editor", "client_reviewer"]),
});

const WhiteLabelAgencyCreateSchema = z.object({
  agencyName: z.string().min(2).max(120),
  customDomain: z.string().min(4),
  editorChromeTitle: z.string().min(2).max(120),
  footerPoweredBy: z.string().default(""),
  strictWhiteLabel: z.boolean().default(true),
  stripeConnectAccountId: z.string().min(4),
  monthlyRetainerCents: z.number().int().nonnegative().default(250000),
  clientSeats: z.array(ClientSeatSchema).min(1),
  expectedSslSeconds: z.number().positive().default(18),
});

const WhiteLabelAgencyUpdateSchema =
  WhiteLabelAgencyCreateSchema.partial().extend({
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

const countBrandingLeaks = (
  input: z.infer<typeof WhiteLabelAgencyCreateSchema>
): number => {
  const fields = [
    input.agencyName,
    input.editorChromeTitle,
    input.footerPoweredBy,
    input.customDomain,
  ];
  let leaks = 0;
  for (const field of fields) {
    const normalized = field.toLowerCase();
    if (FORBIDDEN_BRAND_TOKENS.some((token) => normalized.includes(token))) {
      leaks += 1;
    }
  }
  return leaks;
};

const buildPortalProvisioning = (
  input: z.infer<typeof WhiteLabelAgencyCreateSchema>,
  brandingLeaks: number
) => {
  const sslSlaMet = input.expectedSslSeconds < SSL_SLA_SECONDS;
  return {
    sslSlaMet,
    brandingLeaks,
    cnameTarget: CNAME_TARGET,
    seatCount: input.clientSeats.length,
    customDomain: input.customDomain,
    stripeConnectAccountId: input.stripeConnectAccountId,
    monthlyRetainerCents: input.monthlyRetainerCents,
    strictWhiteLabel: input.strictWhiteLabel,
  };
};

export const handleF74Loader = async (
  request: Request,
  deps: Batch15RuntimeDeps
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

export const handleF74Action = async (
  request: Request,
  deps: Batch15RuntimeDeps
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
    const parsed = WhiteLabelAgencyUpdateSchema.safeParse(rawBody);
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
    const prevInput = (existing.payloadJson as { input?: unknown })?.input;
    const merged = WhiteLabelAgencyCreateSchema.safeParse({
      ...(typeof prevInput === "object" && prevInput !== null ? prevInput : {}),
      ...parsed.data,
    });
    if (!merged.success) {
      return jsonResponse(
        {
          error: "INVALID_MERGED_PAYLOAD",
          issues: merged.error.issues,
          degraded: false,
        },
        400
      );
    }

    const brandingLeaks = countBrandingLeaks(merged.data);
    if (merged.data.strictWhiteLabel && brandingLeaks > 0) {
      return jsonResponse(
        {
          error: "BRANDING_LEAK_DETECTED",
          message:
            "White-label portal configuration contains R05/Webstudio branding.",
          degraded: false,
        },
        400
      );
    }

    const portal = buildPortalProvisioning(merged.data, brandingLeaks);
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      input: merged.data,
      portal,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, portal, signature },
      extraMetaJson: {
        agencyName: merged.data.agencyName,
        customDomain: merged.data.customDomain,
        seatCount: portal.seatCount,
        sslSlaMet: portal.sslSlaMet,
        brandingLeaks: portal.brandingLeaks,
      },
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
        customDomain: merged.data.customDomain,
        seatCount: portal.seatCount,
        sslSlaMet: portal.sslSlaMet,
        brandingLeaks: portal.brandingLeaks,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        portal,
        sslSlaMet: portal.sslSlaMet,
        brandingLeaks: portal.brandingLeaks,
        cnameTarget: portal.cnameTarget,
        seatCount: portal.seatCount,
        auditChecksum,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = WhiteLabelAgencyCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "INVALID_CREATE_PAYLOAD",
        issues: parsed.error.issues,
        degraded: false,
      },
      400
    );
  }

  const brandingLeaks = countBrandingLeaks(parsed.data);
  if (parsed.data.strictWhiteLabel && brandingLeaks > 0) {
    return jsonResponse(
      {
        error: "BRANDING_LEAK_DETECTED",
        message:
          "White-label portal configuration contains R05/Webstudio branding.",
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f74-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    MODEL_KEY,
    tenantId,
    idempotencyKey
  );
  if (existing) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: existing,
        deduplicated: true,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  const portal = buildPortalProvisioning(parsed.data, brandingLeaks);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input: parsed.data,
    portal,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/white-label-agency",
    subject: `${tenantId}/${parsed.data.customDomain}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      agencyName: parsed.data.agencyName,
      customDomain: parsed.data.customDomain,
      cnameTarget: portal.cnameTarget,
      seatCount: portal.seatCount,
      sslSlaMet: portal.sslSlaMet,
      brandingLeaks: portal.brandingLeaks,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, portal, signature, cloudEvent },
    extraMetaJson: {
      agencyName: parsed.data.agencyName,
      customDomain: parsed.data.customDomain,
      seatCount: portal.seatCount,
      sslSlaMet: portal.sslSlaMet,
      brandingLeaks: portal.brandingLeaks,
    },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: created.id,
    detailJson: {
      agencyName: parsed.data.agencyName,
      customDomain: parsed.data.customDomain,
      seatCount: portal.seatCount,
      sslSlaMet: portal.sslSlaMet,
      brandingLeaks: portal.brandingLeaks,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      portal,
      sslSlaMet: portal.sslSlaMet,
      brandingLeaks: portal.brandingLeaks,
      cnameTarget: portal.cnameTarget,
      seatCount: portal.seatCount,
      auditChecksum,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

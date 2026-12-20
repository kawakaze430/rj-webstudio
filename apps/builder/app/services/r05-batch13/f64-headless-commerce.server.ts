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

const FEATURE_ID = "R05-F64";
const MODEL_KEY = "r05HeadlessCommerceF64" as const;
const EVENT_TYPE = "com.atelier.r05.headless_commerce_visual_storefront_kit.v1";
const CHECKOUT_HANDOFF_SLA_MS = 300;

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

const CartItemSchema = z.object({
  sku: z.string().min(1),
  title: z.string().min(1),
  unitPriceCents: z.number().int().min(0),
  quantity: z.number().int().min(1),
  availableStock: z.number().int().min(0),
});

const StorefrontCreateSchema = z.object({
  storefrontSlug: z.string().min(2).max(120),
  provider: z.enum(["shopify-storefront", "medusa", "stripe-checkout"]),
  currency: z
    .string()
    .length(3)
    .regex(/^[A-Z]{3}$/)
    .default("USD"),
  items: z.array(CartItemSchema).min(1),
  expectedCheckoutHandoffMs: z.number().min(0).default(180),
});

const StorefrontUpdateSchema = StorefrontCreateSchema.partial().extend({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
});

const DeleteSchema = z.object({
  id: z.string().min(1),
});

type CartItem = z.infer<typeof CartItemSchema>;

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const findOversoldItems = (items: readonly CartItem[]) =>
  items
    .filter((item) => item.quantity > item.availableStock)
    .map((item) => ({
      sku: item.sku,
      title: item.title,
      requested: item.quantity,
      availableStock: item.availableStock,
    }));

const computeCartSummary = (input: z.infer<typeof StorefrontCreateSchema>) => {
  const subtotalCents = input.items.reduce(
    (sum, item) => sum + item.unitPriceCents * item.quantity,
    0
  );
  const totalUnits = input.items.reduce((sum, item) => sum + item.quantity, 0);
  const checkoutHandoffSlaMet =
    input.expectedCheckoutHandoffMs < CHECKOUT_HANDOFF_SLA_MS;

  return {
    storefrontSlug: input.storefrontSlug,
    provider: input.provider,
    currency: input.currency,
    subtotalCents,
    totalUnits,
    itemCount: input.items.length,
    expectedCheckoutHandoffMs: input.expectedCheckoutHandoffMs,
    checkoutHandoffSlaMet,
  };
};

export const handleF64Loader = async (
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

export const handleF64Action = async (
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
    const parsed = StorefrontUpdateSchema.safeParse(rawBody);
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
    if (parsed.data.items) {
      const oversoldItems = findOversoldItems(parsed.data.items);
      if (oversoldItems.length > 0) {
        return jsonResponse(
          {
            error: "INSUFFICIENT_INVENTORY",
            oversoldItems,
            degraded: false,
          },
          400
        );
      }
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

  const parsed = StorefrontCreateSchema.safeParse(rawBody);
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

  const oversoldItems = findOversoldItems(parsed.data.items);
  if (oversoldItems.length > 0) {
    return jsonResponse(
      {
        error: "INSUFFICIENT_INVENTORY",
        oversoldItems,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f64-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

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

  const summary = computeCartSummary(parsed.data);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const edgeCartToken = hmacSha256Hex(
    `${tenantId}:${parsed.data.storefrontSlug}:${parsed.data.provider}:${summary.subtotalCents}:${summary.totalUnits}:${parsed.data.currency}`,
    deps.signingSecret
  );
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/headless-commerce",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      storefrontSlug: parsed.data.storefrontSlug,
      provider: parsed.data.provider,
      currency: parsed.data.currency,
      subtotalCents: summary.subtotalCents,
      totalUnits: summary.totalUnits,
      checkoutHandoffSlaMet: summary.checkoutHandoffSlaMet,
    },
  };

  const extraMeta = { summary, edgeCartToken, cloudEvent };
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
      storefrontSlug: parsed.data.storefrontSlug,
      provider: parsed.data.provider,
      subtotalCents: summary.subtotalCents,
      totalUnits: summary.totalUnits,
      checkoutHandoffSlaMet: summary.checkoutHandoffSlaMet,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      summary,
      subtotalCents: summary.subtotalCents,
      totalUnits: summary.totalUnits,
      checkoutHandoffSlaMet: summary.checkoutHandoffSlaMet,
      edgeCartToken,
      cloudEvent,
      degraded,
    },
    201
  );
};

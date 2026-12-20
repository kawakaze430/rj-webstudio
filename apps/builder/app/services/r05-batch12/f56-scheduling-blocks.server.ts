import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  authenticateR05Request,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";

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
import {
  hmacSha256Hex,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import { dispatchSignedUpstream } from "../r05-upstream-adapter.server";
import type { Batch12RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F56";
const MODEL_KEY = "r05SchedulingBlocksF56" as const;
const EVENT_TYPE =
  "com.atelier.r05.r18_conversion_optimized_scheduling_routing_blocks.v1";

const SchedulingCreateSchema = z.object({
  blockSlug: z.string().min(2).max(120),
  calendarProvider: z
    .enum(["calcom-r18", "atelier-native"])
    .default("calcom-r18"),
  eventTypeSlug: z.string().min(2).max(120),
  routingRule: z
    .enum(["round-robin", "territory-weighted", "account-owner"])
    .default("round-robin"),
  assignees: z
    .array(
      z.object({
        repId: z.string().min(1),
        weight: z.number().int().min(1).max(100).default(1),
        territory: z.string().min(1).default("global"),
      })
    )
    .min(1),
  designTokens: z
    .record(z.string().min(1), z.string().min(1))
    .default({ "--color-primary": "#2563eb", "--radius-md": "8px" }),
  utmParams: z
    .object({
      utm_source: z.string().optional(),
      utm_medium: z.string().optional(),
      utm_campaign: z.string().optional(),
      utm_term: z.string().optional(),
      utm_content: z.string().optional(),
    })
    .default({}),
  leadEmail: z.string().email().optional(),
  leadTerritory: z.string().min(1).default("global"),
  expectedSlotLoadMs: z.number().min(1).max(2000).default(110),
});

const SchedulingUpdateSchema = SchedulingCreateSchema.partial().extend({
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

const selectAssignee = (
  assignees: readonly {
    readonly repId: string;
    readonly weight: number;
    readonly territory: string;
  }[],
  routingRule: string,
  territory: string,
  seed: string
): string => {
  const territoryPool =
    routingRule === "territory-weighted"
      ? assignees.filter((a) => a.territory === territory)
      : assignees;
  const pool = territoryPool.length > 0 ? territoryPool : assignees;
  const expanded: string[] = [];
  for (const rep of pool) {
    const slots = routingRule === "territory-weighted" ? rep.weight : 1;
    for (let i = 0; i < slots; i += 1) {
      expanded.push(rep.repId);
    }
  }
  const digest = sha256Canonical({ seed, territory, routingRule });
  const index = Number.parseInt(digest.slice(0, 8), 16) % expanded.length;
  return expanded[index] ?? pool[0]?.repId ?? "unassigned";
};

const compileShadowDomSnippet = (
  blockSlug: string,
  eventTypeSlug: string,
  designTokens: Readonly<Record<string, string>>,
  utmParams: Readonly<Record<string, string | undefined>>
): {
  readonly shadowCss: string;
  readonly tokenInheritanceRatio: number;
  readonly customElementTag: string;
  readonly utmQuery: string;
} => {
  const tokenEntries = Object.entries(designTokens);
  const cssVars = tokenEntries
    .map(([k, v]) => `  ${k.startsWith("--") ? k : `--${k}`}: ${v};`)
    .join("\n");
  const shadowCss = `:host {\n  display: block;\n  contain: layout style;\n${cssVars}\n}`;
  const utmQuery = new URLSearchParams(
    Object.entries(utmParams).filter(
      (entry): entry is [string, string] =>
        typeof entry[1] === "string" && entry[1].length > 0
    )
  ).toString();
  const safeSlug = blockSlug.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return {
    shadowCss,
    tokenInheritanceRatio: tokenEntries.length > 0 ? 1 : 0,
    customElementTag: `r18-scheduler-${safeSlug}`,
    utmQuery:
      utmQuery.length > 0 ? `${eventTypeSlug}?${utmQuery}` : eventTypeSlug,
  };
};

export const handleF56Loader = async (
  request: Request,
  deps: Batch12RuntimeDeps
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

export const handleF56Action = async (
  request: Request,
  deps: Batch12RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }

  const method = request.method.toUpperCase();
  const requiredRole = method === "DELETE" ? "admin" : "editor";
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
    const parsed = SchedulingUpdateSchema.safeParse(rawBody);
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
      {
        featureId: FEATURE_ID,
        record: updated.record,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = SchedulingCreateSchema.safeParse(rawBody);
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
    `f56-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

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

  const compiled = compileShadowDomSnippet(
    parsed.data.blockSlug,
    parsed.data.eventTypeSlug,
    parsed.data.designTokens,
    parsed.data.utmParams
  );
  const routedAssigneeId = selectAssignee(
    parsed.data.assignees,
    parsed.data.routingRule,
    parsed.data.leadTerritory,
    `${tenantId}:${parsed.data.blockSlug}:${parsed.data.leadEmail ?? "anon"}`
  );
  const slotLoadSlaMet = parsed.data.expectedSlotLoadMs < 200;

  const upstream = await dispatchSignedUpstream({
    tenantId,
    featureId: FEATURE_ID,
    operation: "register_scheduling_block",
    envVarName: "R05_R18_SCHEDULING_URL",
    payload: {
      blockSlug: parsed.data.blockSlug,
      routedAssigneeId,
      utmQuery: compiled.utmQuery,
    },
    signingSecret: deps.signingSecret,
    circuitBreaker: deps.circuitBreaker,
  });

  const degraded = deps.circuitBreaker.isOpen(tenantId) || upstream.degraded;
  const bookingTokenSig = hmacSha256Hex(
    `${tenantId}:${parsed.data.blockSlug}:${routedAssigneeId}:${compiled.utmQuery}`,
    deps.signingSecret
  );
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/scheduling-blocks",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      blockSlug: parsed.data.blockSlug,
      routedAssigneeId,
      tokenInheritanceRatio: compiled.tokenInheritanceRatio,
      slotLoadSlaMet,
      upstreamMode: upstream.mode,
    },
  };

  const extraMeta = {
    compiled,
    routedAssigneeId,
    slotLoadSlaMet,
    bookingTokenSig,
    upstreamMode: upstream.mode,
    cloudEvent,
  };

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
    detailJson: { routedAssigneeId, slotLoadSlaMet, degraded },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      compiled,
      routedAssigneeId,
      slotLoadSlaMet,
      bookingTokenSig,
      cloudEvent,
      degraded,
    },
    201
  );
};

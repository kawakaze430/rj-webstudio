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

const FEATURE_ID = "R05-F71";
const MODEL_KEY = "r05RedirectManagerF71" as const;
const EVENT_TYPE =
  "com.atelier.r05.semantic_url_redirect_manager_404_auto_healer.v1";
const LOOKUP_SLA_MS = 2;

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

const RedirectRuleSchema = z.object({
  sourcePath: z.string().trim().min(1).startsWith("/"),
  targetPath: z.string().trim().min(1).startsWith("/"),
  statusCode: z.union([
    z.literal(301),
    z.literal(302),
    z.literal(307),
    z.literal(308),
  ]),
  isRegex: z.boolean().default(false),
});

const RedirectManagerCreateSchema = z.object({
  rulesetName: z.string().min(2).max(120),
  rules: z.array(RedirectRuleSchema).min(1),
  missing404Paths: z.array(z.string().trim().min(1)).default([]),
  expectedLookupMs: z.number().positive().default(0.85),
});

const RedirectManagerUpdateSchema =
  RedirectManagerCreateSchema.partial().extend({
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

const detectRedirectLoop = (
  rules: readonly z.infer<typeof RedirectRuleSchema>[]
): readonly string[] | null => {
  const graph = new Map<string, string>();
  for (const rule of rules) {
    if (rule.sourcePath === rule.targetPath) {
      return [rule.sourcePath, rule.targetPath];
    }
    if (!rule.isRegex) {
      graph.set(rule.sourcePath, rule.targetPath);
    }
  }

  for (const start of graph.keys()) {
    const visited = new Map<string, number>();
    const path: string[] = [];
    let current: string | undefined = start;
    while (current !== undefined) {
      const seenAt = visited.get(current);
      if (seenAt !== undefined) {
        return [...path.slice(seenAt), current];
      }
      visited.set(current, path.length);
      path.push(current);
      current = graph.get(current);
    }
  }
  return null;
};

const suggest404Heals = (
  missing404Paths: readonly string[],
  rules: readonly z.infer<typeof RedirectRuleSchema>[]
) => {
  const targets = rules.map((r) => r.targetPath);
  return missing404Paths.map((missing) => {
    const missingTokens = new Set(
      missing
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
    );
    let bestTarget = targets[0] ?? "/";
    let bestScore = 0;
    for (const candidate of targets) {
      const candTokens = candidate
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean);
      const overlap = candTokens.filter((t) => missingTokens.has(t)).length;
      const score =
        candTokens.length > 0
          ? Number(
              (
                overlap / Math.max(candTokens.length, missingTokens.size)
              ).toFixed(2)
            )
          : 0;
      if (score > bestScore) {
        bestScore = score;
        bestTarget = candidate;
      }
    }
    return {
      missingPath: missing,
      suggestedTarget: bestTarget,
      confidence: bestScore,
    };
  });
};

export const handleF71Loader = async (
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

export const handleF71Action = async (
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
    const parsed = RedirectManagerUpdateSchema.safeParse(rawBody);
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
    const merged = RedirectManagerCreateSchema.safeParse({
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
    const loopPath = detectRedirectLoop(merged.data.rules);
    if (loopPath) {
      return jsonResponse(
        {
          error: "REDIRECT_LOOP_DETECTED",
          loopPath,
          degraded: false,
        },
        400
      );
    }

    const suggestions = suggest404Heals(
      merged.data.missing404Paths,
      merged.data.rules
    );
    const compiled = {
      ruleCount: merged.data.rules.length,
      loopCount: 0,
      lookupSlaMet: merged.data.expectedLookupMs < LOOKUP_SLA_MS,
      suggestions,
    };
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      input: merged.data,
      compiled,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, compiled, signature },
      extraMetaJson: {
        rulesetName: merged.data.rulesetName,
        ruleCount: compiled.ruleCount,
        lookupSlaMet: compiled.lookupSlaMet,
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
        ruleCount: compiled.ruleCount,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        compiled,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = RedirectManagerCreateSchema.safeParse(rawBody);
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

  const loopPath = detectRedirectLoop(parsed.data.rules);
  if (loopPath) {
    return jsonResponse(
      {
        error: "REDIRECT_LOOP_DETECTED",
        loopPath,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f71-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const suggestions = suggest404Heals(
    parsed.data.missing404Paths,
    parsed.data.rules
  );
  const compiled = {
    ruleCount: parsed.data.rules.length,
    loopCount: 0,
    lookupSlaMet: parsed.data.expectedLookupMs < LOOKUP_SLA_MS,
    suggestions,
  };
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input: parsed.data,
    compiled,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/redirect-manager",
    subject: `${tenantId}/${parsed.data.rulesetName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      rulesetName: parsed.data.rulesetName,
      ruleCount: compiled.ruleCount,
      loopCount: 0,
      lookupSlaMet: compiled.lookupSlaMet,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, compiled, signature, cloudEvent },
    extraMetaJson: {
      rulesetName: parsed.data.rulesetName,
      ruleCount: compiled.ruleCount,
      lookupSlaMet: compiled.lookupSlaMet,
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
      rulesetName: parsed.data.rulesetName,
      ruleCount: compiled.ruleCount,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      compiled,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

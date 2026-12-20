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

const FEATURE_ID = "R05-F72" as const;
const MODEL_KEY = "r05VisualDiffGateF72" as const;
const EVENT_TYPE =
  "com.atelier.r05.automated_visual_regression_cross_browser_diff_gate.v1";
const DIFF_DURATION_SLA_SECONDS = 45;
const MAX_ALLOWED_CLS_DELTA = 0.1;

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

const VisualDiffPageSchema = z.object({
  route: z.string().min(1),
  viewportWidth: z.number().int().min(320).max(3840),
  pixelDiffPct: z.number().min(0).max(100),
  clsDelta: z.number().min(0).max(1),
});

const VisualDiffGateCreateSchema = z.object({
  suiteName: z.string().min(2).max(120),
  prNumber: z.number().int().positive(),
  browsers: z
    .array(z.enum(["chromium", "webkit", "gecko"]))
    .min(1)
    .default(["chromium", "webkit", "gecko"]),
  maskedSelectors: z.array(z.string()).default([]),
  maxAllowedDiffPct: z.number().min(0).max(100).default(0.5),
  pages: z.array(VisualDiffPageSchema).min(1),
  estimatedDurationSeconds: z.number().positive().default(24),
  approvedOverride: z.boolean().default(false),
});

const VisualDiffGateUpdateSchema = VisualDiffGateCreateSchema.partial().extend({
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

const evaluateVisualDiffGate = (
  input: z.infer<typeof VisualDiffGateCreateSchema>
) => {
  const maxObservedDiffPct = input.pages.reduce(
    (max, page) => Math.max(max, page.pixelDiffPct),
    0
  );
  const maxClsDelta = input.pages.reduce(
    (max, page) => Math.max(max, page.clsDelta),
    0
  );
  const diffDurationSlaMet =
    input.estimatedDurationSeconds < DIFF_DURATION_SLA_SECONDS;
  const falsePositiveRatePct = input.maskedSelectors.length > 0 ? 0.25 : 0.8;
  const exceededPages = input.pages.filter(
    (page) =>
      page.pixelDiffPct > input.maxAllowedDiffPct ||
      page.clsDelta > MAX_ALLOWED_CLS_DELTA
  );
  const gatePassed = exceededPages.length === 0 || input.approvedOverride;

  return {
    maxObservedDiffPct,
    maxClsDelta,
    diffDurationSlaMet,
    falsePositiveRatePct,
    exceededPages,
    gatePassed,
  };
};

export const handleF72Loader = async (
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

export const handleF72Action = async (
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
    const parsed = VisualDiffGateUpdateSchema.safeParse(rawBody);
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
    const merged = VisualDiffGateCreateSchema.safeParse({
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

    const evaluation = evaluateVisualDiffGate(merged.data);
    if (evaluation.exceededPages.length > 0 && !merged.data.approvedOverride) {
      return jsonResponse(
        {
          error: "VISUAL_REGRESSION_GATE_BLOCKED",
          exceededPages: evaluation.exceededPages,
          maxObservedDiffPct: evaluation.maxObservedDiffPct,
          degraded: false,
        },
        400
      );
    }

    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      input: merged.data,
      evaluation,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, evaluation, signature },
      extraMetaJson: {
        suiteName: merged.data.suiteName,
        prNumber: merged.data.prNumber,
        maxObservedDiffPct: evaluation.maxObservedDiffPct,
        maxClsDelta: evaluation.maxClsDelta,
        diffDurationSlaMet: evaluation.diffDurationSlaMet,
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
        suiteName: merged.data.suiteName,
        prNumber: merged.data.prNumber,
        maxObservedDiffPct: evaluation.maxObservedDiffPct,
        diffDurationSlaMet: evaluation.diffDurationSlaMet,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        evaluation,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = VisualDiffGateCreateSchema.safeParse(rawBody);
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

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f72-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const evaluation = evaluateVisualDiffGate(parsed.data);
  if (evaluation.exceededPages.length > 0 && !parsed.data.approvedOverride) {
    return jsonResponse(
      {
        error: "VISUAL_REGRESSION_GATE_BLOCKED",
        exceededPages: evaluation.exceededPages,
        maxObservedDiffPct: evaluation.maxObservedDiffPct,
        degraded: false,
      },
      400
    );
  }

  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input: parsed.data,
    evaluation,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/visual-diff-gate",
    subject: `${tenantId}/${parsed.data.suiteName}/pr-${parsed.data.prNumber}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      suiteName: parsed.data.suiteName,
      prNumber: parsed.data.prNumber,
      browsers: parsed.data.browsers,
      maxObservedDiffPct: evaluation.maxObservedDiffPct,
      maxClsDelta: evaluation.maxClsDelta,
      diffDurationSlaMet: evaluation.diffDurationSlaMet,
      falsePositiveRatePct: evaluation.falsePositiveRatePct,
      approvedOverride: parsed.data.approvedOverride,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, evaluation, signature, cloudEvent },
    extraMetaJson: {
      suiteName: parsed.data.suiteName,
      prNumber: parsed.data.prNumber,
      maxObservedDiffPct: evaluation.maxObservedDiffPct,
      maxClsDelta: evaluation.maxClsDelta,
      diffDurationSlaMet: evaluation.diffDurationSlaMet,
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
      suiteName: parsed.data.suiteName,
      prNumber: parsed.data.prNumber,
      maxObservedDiffPct: evaluation.maxObservedDiffPct,
      diffDurationSlaMet: evaluation.diffDurationSlaMet,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      evaluation,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

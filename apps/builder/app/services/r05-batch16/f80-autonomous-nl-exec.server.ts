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
import type { Batch16RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F80" as const;
const MODEL_KEY = "r05AutonomousNlExecF80" as const;
const EVENT_TYPE =
  "com.atelier.r05.autonomous_natural_language_ai_execution.v1";
const MAX_LCP_SECONDS = 2.5;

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

const JsonPatchSchema = z.object({
  op: z.enum(["add", "replace", "remove"]),
  path: z.string().trim().min(1).startsWith("/"),
  value: z.unknown(),
});

const AutonomousNlExecCreateSchema = z.object({
  commandName: z.string().min(2).max(120),
  inputModality: z
    .enum(["text", "figma-frame", "brand-pdf-r34", "voice-r10"])
    .default("text"),
  mcpAction: z.enum([
    "webstudio.mutateTree",
    "webstudio.applyDesignTokens",
    "webstudio.bindCmsCollection",
    "webstudio.syncAstToR36",
    "webstudio.runAuditAndPublish",
  ]),
  routedViaR38: z.boolean().default(true),
  expectedLcpSeconds: z.number().positive().default(1.6),
  wcagAaPassed: z.boolean().default(true),
  xssCspClean: z.boolean().default(true),
  jsonPatches: z.array(JsonPatchSchema).min(1),
});

const AutonomousNlExecUpdateSchema =
  AutonomousNlExecCreateSchema.partial().extend({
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

const validateGuardrails = (
  input: z.infer<typeof AutonomousNlExecCreateSchema>
): Response | null => {
  if (!input.routedViaR38) {
    return jsonResponse(
      {
        error: "R38_ROUTER_REQUIRED",
        message:
          "All autonomous NL AI calls must route through R38 guardrails.",
        degraded: false,
      },
      400
    );
  }
  const lcpPassed = input.expectedLcpSeconds < MAX_LCP_SECONDS;
  if (!lcpPassed || !input.wcagAaPassed || !input.xssCspClean) {
    return jsonResponse(
      {
        error: "AUTONOMOUS_AUDIT_GATE_FAILED",
        lcpPassed,
        wcagAaPassed: input.wcagAaPassed,
        xssCspClean: input.xssCspClean,
        degraded: false,
      },
      400
    );
  }
  return null;
};

export const handleF80Loader = async (
  request: Request,
  deps: Batch16RuntimeDeps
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

export const handleF80Action = async (
  request: Request,
  deps: Batch16RuntimeDeps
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
    const parsed = AutonomousNlExecUpdateSchema.safeParse(rawBody);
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
    const merged = AutonomousNlExecCreateSchema.safeParse({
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

    const guardrailError = validateGuardrails(merged.data);
    if (guardrailError) {
      return guardrailError;
    }

    const execution = {
      commandName: merged.data.commandName,
      inputModality: merged.data.inputModality,
      mcpAction: merged.data.mcpAction,
      patchCount: merged.data.jsonPatches.length,
      auditGatesPassed: true,
      routedViaR38: merged.data.routedViaR38,
      lcpPassed: merged.data.expectedLcpSeconds < MAX_LCP_SECONDS,
      wcagAaPassed: merged.data.wcagAaPassed,
      xssCspClean: merged.data.xssCspClean,
    };
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      input: merged.data,
      execution,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, execution, signature },
      extraMetaJson: {
        commandName: merged.data.commandName,
        inputModality: merged.data.inputModality,
        mcpAction: merged.data.mcpAction,
        patchCount: execution.patchCount,
        auditGatesPassed: execution.auditGatesPassed,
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
        patchCount: execution.patchCount,
        mcpAction: merged.data.mcpAction,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        execution,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = AutonomousNlExecCreateSchema.safeParse(rawBody);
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

  const guardrailError = validateGuardrails(parsed.data);
  if (guardrailError) {
    return guardrailError;
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f80-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const execution = {
    commandName: parsed.data.commandName,
    inputModality: parsed.data.inputModality,
    mcpAction: parsed.data.mcpAction,
    patchCount: parsed.data.jsonPatches.length,
    auditGatesPassed: true,
    routedViaR38: parsed.data.routedViaR38,
    lcpPassed: parsed.data.expectedLcpSeconds < MAX_LCP_SECONDS,
    wcagAaPassed: parsed.data.wcagAaPassed,
    xssCspClean: parsed.data.xssCspClean,
  };
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input: parsed.data,
    execution,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/autonomous-nl-exec",
    subject: `${tenantId}/${parsed.data.commandName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      commandName: parsed.data.commandName,
      inputModality: parsed.data.inputModality,
      mcpAction: parsed.data.mcpAction,
      patchCount: execution.patchCount,
      auditGatesPassed: execution.auditGatesPassed,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, execution, signature, cloudEvent },
    extraMetaJson: {
      commandName: parsed.data.commandName,
      inputModality: parsed.data.inputModality,
      mcpAction: parsed.data.mcpAction,
      patchCount: execution.patchCount,
      auditGatesPassed: execution.auditGatesPassed,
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
      commandName: parsed.data.commandName,
      mcpAction: parsed.data.mcpAction,
      patchCount: execution.patchCount,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      execution,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

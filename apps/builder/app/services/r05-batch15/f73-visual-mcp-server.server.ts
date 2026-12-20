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

const FEATURE_ID = "R05-F73" as const;
const MODEL_KEY = "r05VisualMcpServerF73" as const;
const EVENT_TYPE =
  "com.atelier.r05.production_visual_web_mcp_server_for_p3_agents.v1";

const PROTECTED_PROD_BRANCHES = new Set([
  "main",
  "master",
  "prod",
  "production",
]);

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

const VisualMcpCreateSchema = z.object({
  agentId: z.string().min(2).max(120),
  toolName: z.enum([
    "inspect_tokens",
    "update_cms_slot",
    "create_draft_branch",
    "generate_preview_url",
  ]),
  targetBranch: z.string().min(1),
  directProdWrite: z.boolean().default(false),
  rebacZedToken: z.string().min(4),
  toolArguments: z.record(z.string(), z.unknown()).default({}),
});

const VisualMcpUpdateSchema = VisualMcpCreateSchema.partial().extend({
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

const isProdWriteForbidden = (
  directProdWrite: boolean,
  targetBranch: string
): boolean => {
  const normalizedBranch = targetBranch.trim().toLowerCase();
  return (
    directProdWrite === true || PROTECTED_PROD_BRANCHES.has(normalizedBranch)
  );
};

const buildMcpReceipt = (
  input: z.infer<typeof VisualMcpCreateSchema>,
  tenantId: string,
  signingSecret: string
) => {
  const normalizedBranch = input.targetBranch.trim().toLowerCase();
  const previewUrl = `https://preview.atelier.studio/${encodeURIComponent(input.targetBranch)}`;
  const receiptBody = {
    agentId: input.agentId,
    toolName: input.toolName,
    targetBranch: input.targetBranch,
    normalizedBranch,
    previewUrl,
    schemaValidated: true as const,
    directProdWrites: 0 as const,
  };
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input,
    receipt: receiptBody,
  });
  const signature = hmacSha256Hex(auditChecksum, signingSecret);

  return {
    receipt: {
      ...receiptBody,
      auditChecksum,
      signature,
    },
    auditChecksum,
    signature,
  };
};

export const handleF73Loader = async (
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

export const handleF73Action = async (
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
    const parsed = VisualMcpUpdateSchema.safeParse(rawBody);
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
    const merged = VisualMcpCreateSchema.safeParse({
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

    if (
      isProdWriteForbidden(
        merged.data.directProdWrite,
        merged.data.targetBranch
      )
    ) {
      return jsonResponse(
        {
          error: "DIRECT_PROD_WRITE_FORBIDDEN",
          message:
            "R22 draft-only guardrail forbids P3 agent writes to production branches.",
          directProdWrites: 0,
          degraded: false,
        },
        403
      );
    }

    const { receipt, auditChecksum, signature } = buildMcpReceipt(
      merged.data,
      tenantId,
      deps.signingSecret
    );
    const degraded = deps.circuitBreaker.isOpen(tenantId);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, receipt, signature },
      extraMetaJson: {
        agentId: merged.data.agentId,
        toolName: merged.data.toolName,
        targetBranch: merged.data.targetBranch,
        directProdWrites: 0,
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
        agentId: merged.data.agentId,
        toolName: merged.data.toolName,
        targetBranch: merged.data.targetBranch,
        directProdWrites: 0,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        receipt,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = VisualMcpCreateSchema.safeParse(rawBody);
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

  if (
    isProdWriteForbidden(parsed.data.directProdWrite, parsed.data.targetBranch)
  ) {
    return jsonResponse(
      {
        error: "DIRECT_PROD_WRITE_FORBIDDEN",
        message:
          "R22 draft-only guardrail forbids P3 agent writes to production branches.",
        directProdWrites: 0,
        degraded: false,
      },
      403
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f73-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const { receipt, auditChecksum, signature } = buildMcpReceipt(
    parsed.data,
    tenantId,
    deps.signingSecret
  );
  const degraded = deps.circuitBreaker.isOpen(tenantId);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/visual-mcp-server",
    subject: `${tenantId}/${parsed.data.agentId}/${parsed.data.toolName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      agentId: parsed.data.agentId,
      toolName: parsed.data.toolName,
      targetBranch: parsed.data.targetBranch,
      previewUrl: receipt.previewUrl,
      schemaValidated: true,
      directProdWrites: 0,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, receipt, signature, cloudEvent },
    extraMetaJson: {
      agentId: parsed.data.agentId,
      toolName: parsed.data.toolName,
      targetBranch: parsed.data.targetBranch,
      directProdWrites: 0,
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
      agentId: parsed.data.agentId,
      toolName: parsed.data.toolName,
      targetBranch: parsed.data.targetBranch,
      directProdWrites: 0,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      receipt,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

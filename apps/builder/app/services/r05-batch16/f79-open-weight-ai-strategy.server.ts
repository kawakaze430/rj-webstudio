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

const FEATURE_ID = "R05-F79" as const;
const MODEL_KEY = "r05OpenWeightAiStrategyF79" as const;
const EVENT_TYPE =
  "com.atelier.r05.open_weight_ai_model_research_gpu_fine_tuning_strategy.v1";

const COMMERCIAL_LICENSE_ALLOWLIST = new Set<string>([
  "apache-2.0",
  "mit",
  "bsd-3-clause",
  "bsd-2-clause",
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

const OpenWeightAiStrategyCreateSchema = z.object({
  profileName: z.string().min(2).max(120),
  modality: z.enum(["ui-vlm", "frontend-coder-moe", "component-tree-slm"]),
  modelId: z.string().min(2).max(120),
  license: z.string().min(2).max(60),
  gpuVramGb: z.number().int().min(4).max(640),
  fineTuneMethod: z
    .enum(["qlora", "lora", "full-sft", "none"])
    .default("qlora"),
  estimatedCostPer1MTokensUsd: z.number().positive(),
  imageGenDelegatedToR17: z.boolean().default(true),
});

const OpenWeightAiStrategyUpdateSchema =
  OpenWeightAiStrategyCreateSchema.partial().extend({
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

const isCommercialLicenseAllowed = (license: string): boolean =>
  COMMERCIAL_LICENSE_ALLOWLIST.has(license.trim().toLowerCase());

const computeCompiled = (
  input: z.infer<typeof OpenWeightAiStrategyCreateSchema>
) => ({
  commercialLicenseVerified: true as const,
  servingTier:
    input.gpuVramGb <= 24 ? ("single-gpu" as const) : ("multi-gpu" as const),
  modality: input.modality,
  modelId: input.modelId,
  license: input.license.trim(),
  gpuVramGb: input.gpuVramGb,
  fineTuneMethod: input.fineTuneMethod,
  estimatedCostPer1MTokensUsd: input.estimatedCostPer1MTokensUsd,
  imageGenDelegatedToR17: input.imageGenDelegatedToR17,
});

export const handleF79Loader = async (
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

export const handleF79Action = async (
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
    const parsed = OpenWeightAiStrategyUpdateSchema.safeParse(rawBody);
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
    const merged = OpenWeightAiStrategyCreateSchema.safeParse({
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
    if (!isCommercialLicenseAllowed(merged.data.license)) {
      return jsonResponse(
        {
          error: "NON_COMMERCIAL_LICENSE_BLOCKED",
          message:
            "Only verified commercial-safe open-weight licenses are allowed.",
          degraded: false,
        },
        400
      );
    }
    if (!merged.data.imageGenDelegatedToR17) {
      return jsonResponse(
        {
          error: "R17_DELEGATION_REQUIRED",
          message:
            "Generative image/illustration assets must delegate strictly to R17 (OWN-12).",
          degraded: false,
        },
        400
      );
    }

    const compiled = computeCompiled(merged.data);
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
        profileName: merged.data.profileName,
        modality: compiled.modality,
        modelId: compiled.modelId,
        servingTier: compiled.servingTier,
        commercialLicenseVerified: compiled.commercialLicenseVerified,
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
        profileName: merged.data.profileName,
        servingTier: compiled.servingTier,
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

  const parsed = OpenWeightAiStrategyCreateSchema.safeParse(rawBody);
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

  if (!isCommercialLicenseAllowed(parsed.data.license)) {
    return jsonResponse(
      {
        error: "NON_COMMERCIAL_LICENSE_BLOCKED",
        message:
          "Only verified commercial-safe open-weight licenses are allowed.",
        degraded: false,
      },
      400
    );
  }

  if (!parsed.data.imageGenDelegatedToR17) {
    return jsonResponse(
      {
        error: "R17_DELEGATION_REQUIRED",
        message:
          "Generative image/illustration assets must delegate strictly to R17 (OWN-12).",
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f79-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const compiled = computeCompiled(parsed.data);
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
    source: "/api/v2/open-weight-ai-strategy",
    subject: `${tenantId}/${parsed.data.profileName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      profileName: parsed.data.profileName,
      modality: compiled.modality,
      modelId: compiled.modelId,
      servingTier: compiled.servingTier,
      commercialLicenseVerified: compiled.commercialLicenseVerified,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, compiled, signature, cloudEvent },
    extraMetaJson: {
      profileName: parsed.data.profileName,
      modality: compiled.modality,
      modelId: compiled.modelId,
      servingTier: compiled.servingTier,
      commercialLicenseVerified: compiled.commercialLicenseVerified,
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
      profileName: parsed.data.profileName,
      modelId: compiled.modelId,
      servingTier: compiled.servingTier,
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

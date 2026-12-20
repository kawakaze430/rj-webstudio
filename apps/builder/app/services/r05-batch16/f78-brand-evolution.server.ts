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

const FEATURE_ID = "R05-F78" as const;
const MODEL_KEY = "r05BrandEvolutionF78" as const;
const EVENT_TYPE =
  "com.atelier.r05.generative_brand_system_evolution_layout_critique.v1";
const R16_MIN_CRITIQUE_SCORE = 80;
const PROTECTED_BRANCHES = new Set(["main", "master", "prod", "production"]);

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

const TokenMutationSchema = z.object({
  tokenName: z.string().min(1),
  beforeValue: z.string().min(1),
  afterValue: z.string().min(1),
});

const BrandEvolutionCreateSchema = z.object({
  proposalName: z.string().min(2).max(120),
  targetBranch: z.string().min(1),
  nonDestructive: z.boolean().default(true),
  r07EngagementDeltaPct: z.number(),
  r16WinningVariant: z.string().min(1),
  tokenMutations: z.array(TokenMutationSchema).min(1),
  critiqueScore: z.number().min(0).max(100).default(91),
});

const BrandEvolutionUpdateSchema = BrandEvolutionCreateSchema.partial().extend({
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

const normalizeBranch = (targetBranch: string): string =>
  targetBranch.trim().toLowerCase();

const isNonDestructiveProposal = (
  targetBranch: string,
  nonDestructive: boolean
): boolean => {
  const normalizedBranch = normalizeBranch(targetBranch);
  return nonDestructive && !PROTECTED_BRANCHES.has(normalizedBranch);
};

const evaluateProposal = (
  input: z.infer<typeof BrandEvolutionCreateSchema>
) => ({
  normalizedBranch: normalizeBranch(input.targetBranch),
  mutationCount: input.tokenMutations.length,
  readyForR16TestLaunch: input.critiqueScore >= R16_MIN_CRITIQUE_SCORE,
  critiqueScore: input.critiqueScore,
  r07EngagementDeltaPct: input.r07EngagementDeltaPct,
  r16WinningVariant: input.r16WinningVariant,
});

export const handleF78Loader = async (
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

export const handleF78Action = async (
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
    const parsed = BrandEvolutionUpdateSchema.safeParse(rawBody);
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
    const merged = BrandEvolutionCreateSchema.safeParse({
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
      !isNonDestructiveProposal(
        merged.data.targetBranch,
        merged.data.nonDestructive
      )
    ) {
      return jsonResponse(
        {
          error: "NON_DESTRUCTIVE_BRANCH_REQUIRED",
          message:
            "Brand evolution proposals must target a non-destructive draft branch.",
          degraded: false,
        },
        400
      );
    }

    const evaluation = evaluateProposal(merged.data);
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
        proposalName: merged.data.proposalName,
        targetBranch: evaluation.normalizedBranch,
        mutationCount: evaluation.mutationCount,
        readyForR16TestLaunch: evaluation.readyForR16TestLaunch,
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
        mutationCount: evaluation.mutationCount,
        readyForR16TestLaunch: evaluation.readyForR16TestLaunch,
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

  const parsed = BrandEvolutionCreateSchema.safeParse(rawBody);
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
    !isNonDestructiveProposal(
      parsed.data.targetBranch,
      parsed.data.nonDestructive
    )
  ) {
    return jsonResponse(
      {
        error: "NON_DESTRUCTIVE_BRANCH_REQUIRED",
        message:
          "Brand evolution proposals must target a non-destructive draft branch.",
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f78-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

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

  const evaluation = evaluateProposal(parsed.data);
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
    source: "/api/v2/brand-evolution",
    subject: `${tenantId}/${parsed.data.proposalName}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      proposalName: parsed.data.proposalName,
      targetBranch: evaluation.normalizedBranch,
      mutationCount: evaluation.mutationCount,
      critiqueScore: evaluation.critiqueScore,
      readyForR16TestLaunch: evaluation.readyForR16TestLaunch,
      r07EngagementDeltaPct: evaluation.r07EngagementDeltaPct,
      r16WinningVariant: evaluation.r16WinningVariant,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, evaluation, signature, cloudEvent },
    extraMetaJson: {
      proposalName: parsed.data.proposalName,
      targetBranch: evaluation.normalizedBranch,
      mutationCount: evaluation.mutationCount,
      readyForR16TestLaunch: evaluation.readyForR16TestLaunch,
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
      proposalName: parsed.data.proposalName,
      targetBranch: evaluation.normalizedBranch,
      mutationCount: evaluation.mutationCount,
      readyForR16TestLaunch: evaluation.readyForR16TestLaunch,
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

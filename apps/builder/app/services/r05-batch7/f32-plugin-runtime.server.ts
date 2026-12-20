import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  validateDagKahn,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch7RuntimeDeps } from "./runtime-composition.server";

export const F32_FEATURE_ID = "R05-F32" as const;
export const F32_CONTRACT_ID = "internal.core.v1" as const;
export const F32_MODEL_KEY = "r05InstalledExtensionsF32" as const;
export const F32_EVENT_TYPE =
  "com.atelier.r05.sandboxed_plugin_marketplace_hook_runtime.v1" as const;
export const F32_ROUTE_SOURCE = "/api/v2/plugin-runtime" as const;

export const SAFE_PLUGIN_CAPABILITIES = [
  "canvas:read",
  "tokens:read",
  "cms:read",
  "ui:panel",
  "webhook:emit",
] as const;

const SAFE_CAPABILITY_SET: ReadonlySet<string> = new Set(
  SAFE_PLUGIN_CAPABILITIES
);

export const f32HookDependencyEdgeSchema = z.object({
  from: z.string().min(1).max(120),
  to: z.string().min(1).max(120),
});

export const f32PluginRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  pluginId: z.string().min(1).max(120),
  version: z.string().min(1).max(32),
  hookName: z.string().min(1).max(80),
  capabilities: z.array(z.string().min(1).max(80)).min(1).max(16),
  hookDependencies: z.array(f32HookDependencyEdgeSchema).optional(),
  timeoutMs: z.number().int().min(1).max(500).default(15),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F32HookDependencyEdge = z.infer<typeof f32HookDependencyEdgeSchema>;
export type F32PluginRequest = z.infer<typeof f32PluginRequestSchema>;

export interface CapabilityEvaluationResult {
  readonly allowed: boolean;
  readonly denied: readonly string[];
}

export type PluginHookPlanResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly pluginId: string;
      readonly hookName: string;
      readonly grantedCapabilities: readonly string[];
      readonly coldStartMs: number;
      readonly slaWithinBudget: boolean;
      readonly sandboxDigest: string;
    }
  | {
      readonly ok: false;
      readonly cycleNodes: readonly string[];
    };

export const evaluatePluginCapabilities = (
  capabilities: readonly string[]
): CapabilityEvaluationResult => {
  const denied: string[] = [];
  const seenDenied = new Set<string>();
  for (const capability of capabilities) {
    if (!SAFE_CAPABILITY_SET.has(capability) && !seenDenied.has(capability)) {
      seenDenied.add(capability);
      denied.push(capability);
    }
  }
  return {
    allowed: denied.length === 0,
    denied,
  };
};

export const planSandboxedPluginHook = (
  tenantId: string,
  input: F32PluginRequest
): PluginHookPlanResult => {
  const startMs = performance.now();
  const edges = input.hookDependencies ?? [];
  const nodeSet = new Set<string>([input.hookName]);
  for (const edge of edges) {
    nodeSet.add(edge.from);
    nodeSet.add(edge.to);
  }
  const dag = validateDagKahn([...nodeSet], edges);
  if (!dag.acyclic) {
    return {
      ok: false,
      cycleNodes: dag.cycleNodes,
    };
  }

  const grantedCapabilities = [...new Set(input.capabilities)].filter((cap) =>
    SAFE_CAPABILITY_SET.has(cap)
  );
  const coldStartMs = measureServerMs(startMs);
  const sandboxDigest = sha256Canonical({
    tenantId,
    pluginId: input.pluginId,
    version: input.version,
    hookName: input.hookName,
    grantedCapabilities,
    orderedHooks: dag.order,
    timeoutMs: input.timeoutMs,
  });

  return {
    ok: true,
    tenantId,
    pluginId: input.pluginId,
    hookName: input.hookName,
    grantedCapabilities,
    coldStartMs,
    slaWithinBudget: coldStartMs < 20,
    sandboxDigest,
  };
};

export const signPluginCapability = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyPluginCapability = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF32Audit = async (
  deps: Batch7RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F32_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF32Loader = async (
  request: Request,
  deps: Batch7RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F32.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F32_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F32_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Plugin runtime record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F32_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "plugin_runtime.snapshot",
        data: {
          featureId: F32_FEATURE_ID,
          contract: F32_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "plugin_runtime.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F32_FEATURE_ID,
      contract: F32_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF32Action = async (
  request: Request,
  deps: Batch7RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F32.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const streamQuery =
    url.searchParams.get("stream") === "sse" ||
    url.searchParams.get("stream") === "1";

  if (method === "DELETE") {
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Query param 'id' required.",
          },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F32_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Plugin runtime record not found.",
          },
        },
        404
      );
    }
    const auditChecksum = await appendF32Audit(
      deps,
      auth.principal,
      "DELETE_PLUGIN_EXTENSION",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F32_FEATURE_ID,
        contract: F32_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
      },
      400
    );
  }

  const parsed = f32PluginRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid plugin runtime request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const capabilityEval = evaluatePluginCapabilities(payload.capabilities);
  if (!capabilityEval.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CAPABILITY_DENIED",
          message: "Requested plugin capability is not allowed.",
          denied: capabilityEval.denied,
        },
      },
      403
    );
  }

  const plan = planSandboxedPluginHook(auth.principal.tenantId, payload);
  if (!plan.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "HOOK_DAG_CYCLE_DETECTED",
          message: "Plugin hook dependency graph contains a cycle.",
          cycleNodes: plan.cycleNodes,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    pluginId: payload.pluginId,
    version: payload.version,
    hookName: payload.hookName,
    capabilities: payload.capabilities,
    hookDependencies: payload.hookDependencies ?? [],
    timeoutMs: payload.timeoutMs,
  });

  let degraded = false;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const shouldStreamSse = Boolean(payload.streamSse || streamQuery);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }

    const auditChecksum = await appendF32Audit(
      deps,
      auth.principal,
      "UPDATE_PLUGIN_EXTENSION",
      payloadHash
    );
    const capabilitySignature = signPluginCapability(
      {
        tenantId: auth.principal.tenantId,
        pluginId: payload.pluginId,
        version: payload.version,
        hookName: payload.hookName,
        grantedCapabilities: plan.grantedCapabilities,
        sandboxDigest: plan.sandboxDigest,
        auditChecksum,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F32_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_SANDBOX" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        plan,
        capabilitySignature,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      if (updated.reason === "NOT_FOUND") {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Plugin runtime record not found.",
            },
          },
          404
        );
      }
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F32 record.",
          },
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F32_EVENT_TYPE,
      source: F32_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        pluginId: payload.pluginId,
        version: payload.version,
        hookName: payload.hookName,
        coldStartMs: plan.coldStartMs,
        slaWithinBudget: plan.slaWithinBudget,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "plugin_runtime.updated",
          data: {
            recordId: updated.record.id,
            sandboxDigest: plan.sandboxDigest,
            coldStartMs: plan.coldStartMs,
            slaWithinBudget: plan.slaWithinBudget,
          },
        },
        {
          id: randomUUID(),
          event: "plugin_runtime.completed",
          data: { eventId: event.id, capabilitySignature, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F32_FEATURE_ID,
        contract: F32_CONTRACT_ID,
        record: updated.record,
        plan,
        capabilitySignature,
        event,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F32_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F32_FEATURE_ID,
        contract: F32_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF32Audit(
    deps,
    auth.principal,
    "CREATE_PLUGIN_EXTENSION",
    payloadHash
  );
  const capabilitySignature = signPluginCapability(
    {
      tenantId: auth.principal.tenantId,
      pluginId: payload.pluginId,
      version: payload.version,
      hookName: payload.hookName,
      grantedCapabilities: plan.grantedCapabilities,
      sandboxDigest: plan.sandboxDigest,
      auditChecksum,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F32_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_SANDBOX" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      plan,
      capabilitySignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F32_EVENT_TYPE,
    source: F32_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      pluginId: payload.pluginId,
      version: payload.version,
      hookName: payload.hookName,
      coldStartMs: plan.coldStartMs,
      slaWithinBudget: plan.slaWithinBudget,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "plugin_runtime.planned",
        data: {
          recordId: created.id,
          sandboxDigest: plan.sandboxDigest,
          coldStartMs: plan.coldStartMs,
          slaWithinBudget: plan.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "plugin_runtime.completed",
        data: { eventId: event.id, capabilitySignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F32_FEATURE_ID,
      contract: F32_CONTRACT_ID,
      record: created,
      plan,
      capabilitySignature,
      event,
      degraded,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

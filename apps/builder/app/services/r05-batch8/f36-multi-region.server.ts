import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import {
  getBatch8RuntimeDeps,
  type Batch8RuntimeDeps,
} from "./runtime-composition.server";

export const F36_FEATURE_ID = "R05-F36" as const;
export const F36_CONTRACT_ID = "internal.core.v1" as const;
export const F36_MODEL_KEY = "r05RegionalShardDirectoryF36" as const;
export const F36_EVENT_TYPE =
  "com.atelier.r05.active_active_multi_region_geo_replication.v1" as const;
export const F36_ROUTE_SOURCE = "/api/v2/multi-region" as const;
export const F36_GLOBAL_TTFB_SLA_MS = 80;

export const ALLOWED_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-central-1",
  "ap-south-1",
  "ap-southeast-1",
] as const;

export type AllowedRegion = (typeof ALLOWED_REGIONS)[number];

export const f36MultiRegionRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  homeRegion: z.enum(ALLOWED_REGIONS),
  replicaRegions: z.array(z.enum(ALLOWED_REGIONS)).min(1).max(4),
  replicationMode: z
    .enum(["active-active", "active-passive"])
    .default("active-active"),
  dataResidencyStrict: z.boolean().default(true),
  expectedTtfbMs: z.number().int().min(1).max(500).default(45),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F36MultiRegionRequest = z.infer<typeof f36MultiRegionRequestSchema>;

export interface MultiRegionShardPlan {
  readonly tenantId: string;
  readonly homeRegion: AllowedRegion;
  readonly replicaRegions: readonly AllowedRegion[];
  readonly replicationMode: "active-active" | "active-passive";
  readonly dataResidencyStrict: boolean;
  readonly expectedTtfbMs: number;
  readonly shardKeyDigest: string;
  readonly routeComputeMs: number;
  readonly slaWithinBudget: boolean;
}

export const planMultiRegionShard = (
  tenantId: string,
  input: F36MultiRegionRequest
):
  | { readonly ok: false; readonly reason: "REPLICA_EQUALS_HOME" }
  | { readonly ok: true; readonly plan: MultiRegionShardPlan } => {
  const startMs = performance.now();
  const uniqueReplicas = Array.from(new Set(input.replicaRegions));
  if (uniqueReplicas.includes(input.homeRegion)) {
    return { ok: false, reason: "REPLICA_EQUALS_HOME" };
  }
  const shardKeyDigest = sha256Canonical({
    tenantId,
    homeRegion: input.homeRegion,
    replicaRegions: uniqueReplicas,
    replicationMode: input.replicationMode,
  });
  const routeComputeMs = measureServerMs(startMs);
  return {
    ok: true,
    plan: {
      tenantId,
      homeRegion: input.homeRegion,
      replicaRegions: uniqueReplicas,
      replicationMode: input.replicationMode,
      dataResidencyStrict: input.dataResidencyStrict,
      expectedTtfbMs: input.expectedTtfbMs,
      shardKeyDigest,
      routeComputeMs,
      slaWithinBudget: input.expectedTtfbMs < F36_GLOBAL_TTFB_SLA_MS,
    },
  };
};

export const signShardDirectory = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyShardDirectory = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        { error: "INVALID_JSON", message: "Request body must be valid JSON." },
        400
      ),
    };
  }
};

export const handleF36Loader = async (
  request: Request,
  deps: Batch8RuntimeDeps = getBatch8RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      { error: "RATE_LIMIT_EXCEEDED", remaining: rate.remaining },
      429
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const streamSse = url.searchParams.get("stream") === "sse";

  if (id) {
    const record = await deps.repository.findById(
      F36_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Regional shard record not found." },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F36_FEATURE_ID,
        contract: F36_CONTRACT_ID,
        record,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const records = await deps.repository.listActive(
    F36_MODEL_KEY,
    auth.principal.tenantId,
    50
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F36_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "multi_region.snapshot",
        data: {
          featureId: F36_FEATURE_ID,
          contract: F36_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "multi_region.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F36_FEATURE_ID,
      contract: F36_CONTRACT_ID,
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

export const handleF36Action = async (
  request: Request,
  deps: Batch8RuntimeDeps = getBatch8RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      { error: "RATE_LIMIT_EXCEEDED", remaining: rate.remaining },
      429
    );
  }

  const method = request.method.toUpperCase();
  if (method === "DELETE") {
    const url = new URL(request.url);
    const id = url.searchParams.get("id");
    if (!id) {
      return buildNoStoreJsonResponse(
        { error: "MISSING_ID", message: "Query parameter id is required." },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F36_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Record not found for deletion." },
        404
      );
    }
    await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F36_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id, deleted: true }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F36_FEATURE_ID,
        deleted: true,
        id,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  if (method !== "POST" && method !== "PUT") {
    return buildNoStoreJsonResponse({ error: "METHOD_NOT_ALLOWED" }, 405);
  }

  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return parsedBody.response;
  }

  const validation = f36MultiRegionRequestSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return buildNoStoreJsonResponse(
      {
        error: "VALIDATION_ERROR",
        issues: validation.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
      400
    );
  }

  const payload = validation.data;
  const planned = planMultiRegionShard(auth.principal.tenantId, payload);
  if (!planned.ok) {
    return buildNoStoreJsonResponse(
      {
        error: planned.reason,
        message: "replicaRegions must not contain homeRegion.",
      },
      400
    );
  }

  const shardPlan = planned.plan;
  const directorySignature = signShardDirectory(shardPlan, deps.signingSecret);
  const auditChecksum = sha256Canonical({
    tenantId: auth.principal.tenantId,
    homeRegion: payload.homeRegion,
    replicaRegions: shardPlan.replicaRegions,
    replicationMode: payload.replicationMode,
    dataResidencyStrict: payload.dataResidencyStrict,
  });

  let degraded = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  if (payload.simulateUpstreamFailure) {
    deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    degraded = true;
  } else if (!degraded) {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  if (method === "PUT") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: "MISSING_VERSION_OR_ID",
          message: "PUT requires id and expectedVersion for optimistic lock.",
        },
        400
      );
    }
    const updateRes = await deps.repository.updateOptimistic(F36_MODEL_KEY, {
      tenantId: auth.principal.tenantId,
      id: payload.id,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_SINGLE_REGION" : "REPLICATING",
      payloadJson: payload,
      extraMetaJson: { shardPlan, directorySignature },
      auditChecksum,
      degraded,
    });
    if (!updateRes.updated) {
      return buildNoStoreJsonResponse(
        {
          error:
            updateRes.reason === "CONFLICT"
              ? "OPTIMISTIC_LOCK_CONFLICT"
              : "NOT_FOUND",
        },
        updateRes.reason === "CONFLICT" ? 409 : 404
      );
    }
    await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F36_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      costUnits: shardPlan.replicaRegions.length,
      payloadDigest: auditChecksum,
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F36_FEATURE_ID,
        contract: F36_CONTRACT_ID,
        record: updateRes.record,
        shardPlan,
        directorySignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F36_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    if (existing.auditChecksum !== auditChecksum) {
      return buildNoStoreJsonResponse(
        {
          error: "IDEMPOTENCY_CONFLICT",
          message: "Idempotency-Key reused with different payload.",
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F36_FEATURE_ID,
        contract: F36_CONTRACT_ID,
        replayed: true,
        record: existing,
        shardPlan,
        directorySignature,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const created = await deps.repository.createRecord(F36_MODEL_KEY, {
    id: payload.id,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_SINGLE_REGION" : "REPLICATING",
    payloadJson: payload,
    extraMetaJson: { shardPlan, directorySignature },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F36_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    costUnits: shardPlan.replicaRegions.length,
    payloadDigest: auditChecksum,
  });

  const event = buildCloudEvent({
    type: F36_EVENT_TYPE,
    source: F36_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      homeRegion: shardPlan.homeRegion,
      replicaRegions: shardPlan.replicaRegions,
      expectedTtfbMs: shardPlan.expectedTtfbMs,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "multi_region.sharded",
        data: {
          recordId: created.id,
          homeRegion: shardPlan.homeRegion,
          replicaRegions: shardPlan.replicaRegions,
        },
      },
      {
        id: randomUUID(),
        event: "multi_region.completed",
        data: { eventId: event.id, directorySignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F36_FEATURE_ID,
      contract: F36_CONTRACT_ID,
      record: created,
      shardPlan,
      directorySignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

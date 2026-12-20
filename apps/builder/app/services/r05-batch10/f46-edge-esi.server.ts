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
  getBatch10RuntimeDeps,
  type Batch10RuntimeDeps,
} from "./runtime-composition.server";

export const F46_FEATURE_ID = "R05-F46" as const;
export const F46_CONTRACT_ID = "internal.core.v1" as const;
export const F46_MODEL_KEY = "r05EdgeEsiFragmentsF46" as const;
export const F46_EVENT_TYPE =
  "com.atelier.r05.edge_esi_fragment_caching_stale_while_revalidate.v1" as const;
export const F46_ROUTE_SOURCE = "/api/v2/edge-esi" as const;
export const F46_TTFB_P99_SLA_MS = 35;
export const F46_PURGE_SLA_MS = 500;

export const f46EdgeEsiRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  fragmentKey: z.string().min(1).max(80),
  ttlSec: z.number().int().min(1).max(86_400).default(300),
  staleWhileRevalidateSec: z.number().int().min(0).max(86_400).default(60),
  surrogateKeys: z.array(z.string().min(1).max(64)).min(1).max(20),
  expectedTtfbMs: z.number().min(1).max(500).default(18),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F46EdgeEsiRequest = z.infer<typeof f46EdgeEsiRequestSchema>;

export type EdgeEsiCompileResult =
  | {
      readonly ok: false;
      readonly reason: "INVALID_SURROGATE_KEY";
      readonly offendingKeys: readonly string[];
    }
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly fragmentKey: string;
      readonly cacheControlHeader: string;
      readonly surrogateKeyHeader: string;
      readonly expectedTtfbMs: number;
      readonly ttfbWithinSla: boolean;
      readonly purgeMs: number;
      readonly purgeWithinSla: boolean;
      readonly manifestDigest: string;
    };

const SAFE_SURROGATE_KEY = /^[a-zA-Z0-9:_-]{1,64}$/;

export const compileEdgeEsiManifest = (
  tenantId: string,
  input: F46EdgeEsiRequest
): EdgeEsiCompileResult => {
  const startMs = performance.now();
  const offendingKeys = input.surrogateKeys.filter(
    (key) => !SAFE_SURROGATE_KEY.test(key)
  );
  if (offendingKeys.length > 0) {
    return { ok: false, reason: "INVALID_SURROGATE_KEY", offendingKeys };
  }

  const cacheControlHeader = `public, max-age=${input.ttlSec}, stale-while-revalidate=${input.staleWhileRevalidateSec}`;
  const surrogateKeyHeader = input.surrogateKeys.join(" ");
  const purgeMs = measureServerMs(startMs);
  const manifestDigest = sha256Canonical({
    tenantId,
    fragmentKey: input.fragmentKey,
    cacheControlHeader,
    surrogateKeyHeader,
  });

  return {
    ok: true,
    tenantId,
    fragmentKey: input.fragmentKey,
    cacheControlHeader,
    surrogateKeyHeader,
    expectedTtfbMs: input.expectedTtfbMs,
    ttfbWithinSla: input.expectedTtfbMs < F46_TTFB_P99_SLA_MS,
    purgeMs,
    purgeWithinSla: purgeMs < F46_PURGE_SLA_MS,
    manifestDigest,
  };
};

export const signEdgeEsiManifest = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyEdgeEsiManifest = (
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

export const handleF46Loader = async (
  request: Request,
  deps: Batch10RuntimeDeps = getBatch10RuntimeDeps()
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
      F46_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Edge ESI fragment not found." },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F46_FEATURE_ID,
        contract: F46_CONTRACT_ID,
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
    F46_MODEL_KEY,
    auth.principal.tenantId,
    50
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F46_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_esi.snapshot",
        data: {
          featureId: F46_FEATURE_ID,
          contract: F46_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "edge_esi.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F46_FEATURE_ID,
      contract: F46_CONTRACT_ID,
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

export const handleF46Action = async (
  request: Request,
  deps: Batch10RuntimeDeps = getBatch10RuntimeDeps()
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
      F46_MODEL_KEY,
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
      featureId: F46_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id, deleted: true }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F46_FEATURE_ID,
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

  const validation = f46EdgeEsiRequestSchema.safeParse(parsedBody.data);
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
  const manifest = compileEdgeEsiManifest(auth.principal.tenantId, payload);
  if (!manifest.ok) {
    return buildNoStoreJsonResponse(
      {
        error: manifest.reason,
        offendingKeys: manifest.offendingKeys,
      },
      400
    );
  }

  const manifestSignature = signEdgeEsiManifest(manifest, deps.signingSecret);
  const auditChecksum = sha256Canonical({
    tenantId: auth.principal.tenantId,
    fragmentKey: payload.fragmentKey,
    surrogateKeyHeader: manifest.surrogateKeyHeader,
    cacheControlHeader: manifest.cacheControlHeader,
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
    const updateRes = await deps.repository.updateOptimistic(F46_MODEL_KEY, {
      tenantId: auth.principal.tenantId,
      id: payload.id,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_ORIGIN_BYPASS" : "CACHED",
      payloadJson: payload,
      extraMetaJson: { manifest, manifestSignature },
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
      featureId: F46_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      costUnits: 1,
      payloadDigest: auditChecksum,
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F46_FEATURE_ID,
        contract: F46_CONTRACT_ID,
        record: updateRes.record,
        manifest,
        manifestSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F46_MODEL_KEY,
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
        featureId: F46_FEATURE_ID,
        contract: F46_CONTRACT_ID,
        replayed: true,
        record: existing,
        manifest,
        manifestSignature,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const created = await deps.repository.createRecord(F46_MODEL_KEY, {
    id: payload.id,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_ORIGIN_BYPASS" : "CACHED",
    payloadJson: payload,
    extraMetaJson: { manifest, manifestSignature },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F46_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    costUnits: 1,
    payloadDigest: auditChecksum,
  });

  const event = buildCloudEvent({
    type: F46_EVENT_TYPE,
    source: F46_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      fragmentKey: manifest.fragmentKey,
      surrogateKeyHeader: manifest.surrogateKeyHeader,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "edge_esi.manifest_compiled",
        data: {
          recordId: created.id,
          fragmentKey: manifest.fragmentKey,
          manifestDigest: manifest.manifestDigest,
        },
      },
      {
        id: randomUUID(),
        event: "edge_esi.completed",
        data: { eventId: event.id, manifestSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F46_FEATURE_ID,
      contract: F46_CONTRACT_ID,
      record: created,
      manifest,
      manifestSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

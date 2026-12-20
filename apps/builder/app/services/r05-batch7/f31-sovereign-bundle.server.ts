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
  getBatch7RuntimeDeps,
  type Batch7RuntimeDeps,
} from "./runtime-composition.server";

export const F31_FEATURE_ID = "R05-F31" as const;
export const F31_CONTRACT_ID = "internal.core.v1" as const;
export const F31_MODEL_KEY = "r05DeploymentReleaseMetaF31" as const;
export const F31_EVENT_TYPE =
  "com.atelier.r05.air_gapped_sovereign_docker_helm_bundle.v1" as const;
export const F31_ROUTE_SOURCE = "/api/v2/sovereign-bundle" as const;
export const F31_COLD_BOOT_SLA_MS = 90_000;

export const f31ImagePinSchema = z.object({
  name: z.string().min(1).max(160),
  digest: z.string().min(1).max(160),
});

export const f31SovereignBundleRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  releaseTag: z.string().min(1).max(64),
  helmChartVersion: z.string().min(1).max(32),
  clusterNamespace: z.string().min(1).max(80).default("atelier-sovereign"),
  gitOpsCommitSha: z.string().regex(/^[a-f0-9]{7,40}$/i),
  airGapped: z.boolean().default(true),
  images: z.array(f31ImagePinSchema).min(1).max(32),
  estimatedBootMs: z.number().int().min(1_000).max(180_000).default(42_000),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F31ImagePin = z.infer<typeof f31ImagePinSchema>;
export type F31SovereignBundleRequest = z.infer<
  typeof f31SovereignBundleRequestSchema
>;

export interface SovereignReleasePlan {
  readonly tenantId: string;
  readonly releaseTag: string;
  readonly helmChartVersion: string;
  readonly clusterNamespace: string;
  readonly gitOpsCommitSha: string;
  readonly airGapped: boolean;
  readonly imageCount: number;
  readonly manifestSha256: string;
  readonly estimatedBootMs: number;
  readonly reconcileMs: number;
  readonly slaWithinBudget: boolean;
}

const SHA256_DIGEST_REGEX = /^sha256:[a-f0-9]{64}$/;

export const detectUnpinnedOciImages = (
  images: readonly F31ImagePin[]
): readonly string[] => {
  const unpinned: string[] = [];
  for (const image of images) {
    if (
      !SHA256_DIGEST_REGEX.test(image.digest) ||
      image.name.endsWith(":latest")
    ) {
      unpinned.push(image.name);
    }
  }
  return unpinned;
};

export const planSovereignReleaseBundle = (
  tenantId: string,
  input: F31SovereignBundleRequest
): SovereignReleasePlan => {
  const startMs = performance.now();
  const manifestSha256 = sha256Canonical({
    tenantId,
    releaseTag: input.releaseTag,
    helmChartVersion: input.helmChartVersion,
    clusterNamespace: input.clusterNamespace,
    gitOpsCommitSha: input.gitOpsCommitSha,
    images: input.images,
  });
  const reconcileMs = measureServerMs(startMs);
  return {
    tenantId,
    releaseTag: input.releaseTag,
    helmChartVersion: input.helmChartVersion,
    clusterNamespace: input.clusterNamespace,
    gitOpsCommitSha: input.gitOpsCommitSha,
    airGapped: input.airGapped,
    imageCount: input.images.length,
    manifestSha256,
    estimatedBootMs: input.estimatedBootMs,
    reconcileMs,
    slaWithinBudget: input.estimatedBootMs < F31_COLD_BOOT_SLA_MS,
  };
};

export const signReleaseBundle = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyReleaseBundle = (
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

export const handleF31Loader = async (
  request: Request,
  deps: Batch7RuntimeDeps = getBatch7RuntimeDeps()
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
      {
        error: "RATE_LIMIT_EXCEEDED",
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id");
  const streamSse = url.searchParams.get("stream") === "sse";

  if (id) {
    const record = await deps.repository.findById(
      F31_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Sovereign bundle record not found." },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F31_FEATURE_ID,
        contract: F31_CONTRACT_ID,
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
    F31_MODEL_KEY,
    auth.principal.tenantId,
    50
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F31_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sovereign_bundle.snapshot",
        data: {
          featureId: F31_FEATURE_ID,
          contract: F31_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "sovereign_bundle.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F31_FEATURE_ID,
      contract: F31_CONTRACT_ID,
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

export const handleF31Action = async (
  request: Request,
  deps: Batch7RuntimeDeps = getBatch7RuntimeDeps()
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
      F31_MODEL_KEY,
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
      featureId: F31_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id, deleted: true }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F31_FEATURE_ID,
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

  const validation = f31SovereignBundleRequestSchema.safeParse(parsedBody.data);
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
  const unpinned = detectUnpinnedOciImages(payload.images);
  if (unpinned.length > 0) {
    return buildNoStoreJsonResponse(
      {
        error: "UNPINNED_OCI_IMAGE",
        message:
          "Air-gapped sovereign bundles require immutable sha256 image digests.",
        images: unpinned,
      },
      400
    );
  }

  const releasePlan = planSovereignReleaseBundle(
    auth.principal.tenantId,
    payload
  );
  const bundleSignature = signReleaseBundle(releasePlan, deps.signingSecret);
  const auditChecksum = sha256Canonical({
    tenantId: auth.principal.tenantId,
    releaseTag: payload.releaseTag,
    helmChartVersion: payload.helmChartVersion,
    gitOpsCommitSha: payload.gitOpsCommitSha,
    images: payload.images,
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
    const updateRes = await deps.repository.updateOptimistic(F31_MODEL_KEY, {
      tenantId: auth.principal.tenantId,
      id: payload.id,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_OFFLINE_ARCHIVE" : "RECONCILED",
      payloadJson: payload,
      extraMetaJson: { releasePlan, bundleSignature },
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
      featureId: F31_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      costUnits: 1,
      payloadDigest: auditChecksum,
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F31_FEATURE_ID,
        contract: F31_CONTRACT_ID,
        record: updateRes.record,
        releasePlan,
        bundleSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F31_MODEL_KEY,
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
        featureId: F31_FEATURE_ID,
        contract: F31_CONTRACT_ID,
        replayed: true,
        record: existing,
        releasePlan,
        bundleSignature,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const created = await deps.repository.createRecord(F31_MODEL_KEY, {
    id: payload.id,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_OFFLINE_ARCHIVE" : "RECONCILED",
    payloadJson: payload,
    extraMetaJson: { releasePlan, bundleSignature },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F31_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    costUnits: payload.images.length,
    payloadDigest: auditChecksum,
  });

  const event = buildCloudEvent({
    type: F31_EVENT_TYPE,
    source: F31_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      releaseTag: releasePlan.releaseTag,
      helmChartVersion: releasePlan.helmChartVersion,
      imageCount: releasePlan.imageCount,
      estimatedBootMs: releasePlan.estimatedBootMs,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sovereign_bundle.reconciled",
        data: {
          recordId: created.id,
          manifestSha256: releasePlan.manifestSha256,
          estimatedBootMs: releasePlan.estimatedBootMs,
        },
      },
      {
        id: randomUUID(),
        event: "sovereign_bundle.completed",
        data: { eventId: event.id, bundleSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F31_FEATURE_ID,
      contract: F31_CONTRACT_ID,
      record: created,
      releasePlan,
      bundleSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

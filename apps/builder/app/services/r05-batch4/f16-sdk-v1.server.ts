import { randomBytes, randomUUID } from "node:crypto";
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
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch4RuntimeDeps } from "./runtime-composition.server";

export const F16_FEATURE_ID = "R05-F16" as const;
export const F16_CONTRACT_ID = "internal.core.v1" as const;
export const F16_MODEL_KEY = "r05ApiKeyGrantsF16" as const;
export const F16_EVENT_TYPE =
  "com.atelier.r05.frozen_v1_0_openapi_grpc_typed_client_sdks.v1" as const;
export const F16_ROUTE_SOURCE = "/api/v2/sdk-v1" as const;

export const f16SdkGrantRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  grantName: z.string().min(1).max(80),
  sdkLanguage: z.enum(["typescript", "python", "go", "rust"]),
  protocol: z.enum(["openapi-3.1", "grpc-v1", "dual"]).default("dual"),
  scopes: z
    .array(z.enum(["read", "write", "admin", "publish", "telemetry"]))
    .min(1)
    .max(10),
  frozenVersion: z.literal("1.0.0").default("1.0.0"),
  expiresInDays: z.number().int().min(1).max(365).default(90),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F16SdkGrantRequest = z.infer<typeof f16SdkGrantRequestSchema>;

export interface FrozenSdkBundleMetadata {
  readonly frozenVersion: "1.0.0";
  readonly protocol: "openapi-3.1" | "grpc-v1" | "dual";
  readonly sdkLanguage: "typescript" | "python" | "go" | "rust";
  readonly packageName: string;
  readonly openApiHash: string;
  readonly protoDescriptorHash: string;
  readonly keyPrefix: string;
  readonly keySha256: string;
  readonly validationMs: number;
}

/**
 * Schema-first frozen v1.0 OpenAPI/gRPC client SDK bundle metadata generator.
 * Generates a one-time API key hash (never persisted in plaintext) and deterministic
 * OpenAPI 3.1 / gRPC v1.0 contract checksums in < 15ms.
 */
export const generateFrozenSdkBundle = (
  tenantId: string,
  input: F16SdkGrantRequest
): FrozenSdkBundleMetadata => {
  const start = performance.now();
  const normalizedScopes = [...new Set(input.scopes)].sort();
  const rawEntropy = randomBytes(24).toString("base64url");
  const syntheticKey = `ws_v1_${rawEntropy}`;
  const keyPrefix = syntheticKey.slice(0, 12);
  const keySha256 = sha256Canonical({ key: syntheticKey });

  const openApiHash = sha256Canonical({
    openapi: "3.1.0",
    version: input.frozenVersion,
    tenantId,
    scopes: normalizedScopes,
    paths: [
      "/api/v2/sdk-v1",
      "/api/v2/rj_webstudio/frozen-v1-0-openapi-grpc-typed-client-sdks",
    ],
  });
  const protoDescriptorHash = sha256Canonical({
    syntax: "proto3",
    package: "atelier.r05.v1",
    version: input.frozenVersion,
    scopes: normalizedScopes,
  });

  const pkgPrefix: Readonly<Record<F16SdkGrantRequest["sdkLanguage"], string>> =
    {
      typescript: "@atelier/r05-webstudio-sdk",
      python: "atelier-r05-webstudio-sdk",
      go: "github.com/atelier/r05-webstudio-sdk-go/v1",
      rust: "atelier-r05-webstudio-sdk",
    };

  return {
    frozenVersion: input.frozenVersion,
    protocol: input.protocol,
    sdkLanguage: input.sdkLanguage,
    packageName: pkgPrefix[input.sdkLanguage],
    openApiHash,
    protoDescriptorHash,
    keyPrefix,
    keySha256,
    validationMs: measureServerMs(start),
  };
};

export const signApiKeyGrant = (
  params: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly keySha256: string;
    readonly openApiHash: string;
    readonly auditChecksum: string;
  },
  signingSecret: string
): string => hmacSha256Hex(canonicalJson(params), signingSecret);

export const verifyApiKeyGrant = (
  params: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly keySha256: string;
    readonly openApiHash: string;
    readonly auditChecksum: string;
  },
  signatureHex: string,
  signingSecret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(params), signatureHex, signingSecret);

const appendF16Audit = async (
  deps: Batch4RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F16_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F16_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F16_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF16Loader = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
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
          message: "Rate limit exceeded for R05-F16.",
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
          F16_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F16_MODEL_KEY,
        auth.principal.tenantId,
        50
      );
  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "SDK grant record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F16_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sdk.snapshot",
        data: {
          featureId: F16_FEATURE_ID,
          contract: F16_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "sdk.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F16_FEATURE_ID,
      contract: F16_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF16Action = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: method === "DELETE" ? "admin" : "editor",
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
          message: "Rate limit exceeded for R05-F16.",
        },
      },
      429
    );
  }

  if (method === "DELETE") {
    const id = new URL(request.url).searchParams.get("id")?.trim();
    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_REQUEST",
            message: "Query param 'id' required.",
          },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F16_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "API key grant not found for tenant.",
          },
        },
        404
      );
    }
    const auditChecksum = await appendF16Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F16_FEATURE_ID,
        contract: F16_CONTRACT_ID,
        id,
        status: "DELETED",
        auditChecksum,
        ledgerRefunded: false,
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
  const parsed = f16SdkGrantRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid Frozen v1.0 SDK grant payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const sdkBundle = generateFrozenSdkBundle(auth.principal.tenantId, payload);
  const payloadHash = sha256Canonical({
    grantName: payload.grantName,
    sdkLanguage: payload.sdkLanguage,
    protocol: payload.protocol,
    scopes: [...new Set(payload.scopes)].sort(),
    frozenVersion: payload.frozenVersion,
    expiresInDays: payload.expiresInDays,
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
    const auditChecksum = await appendF16Audit(
      deps,
      auth.principal,
      "UPDATE_SDK_GRANT",
      payloadHash
    );
    const grantSignature = signApiKeyGrant(
      {
        tenantId: auth.principal.tenantId,
        recordId: payload.id,
        keySha256: sdkBundle.keySha256,
        openApiHash: sdkBundle.openApiHash,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F16_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, sdkBundle, grantSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock mismatch or cross-tenant record.",
          },
        },
        409
      );
    }
    const event = buildCloudEvent({
      type: F16_EVENT_TYPE,
      source: F16_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        sdkLanguage: payload.sdkLanguage,
        protocol: payload.protocol,
        degraded,
      },
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F16_FEATURE_ID,
        contract: F16_CONTRACT_ID,
        record: updated.record,
        sdkBundle,
        grantSignature,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f16-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F16_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const meta = existing.extraMetaJson as
      | {
          payloadHash?: string;
          sdkBundle?: FrozenSdkBundleMetadata;
          grantSignature?: string;
        }
      | undefined;
    if (meta?.payloadHash && meta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message: "Idempotency-Key reused with different SDK grant payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F16_FEATURE_ID,
        contract: F16_CONTRACT_ID,
        idempotentReplay: true,
        record: existing,
        sdkBundle: meta?.sdkBundle ?? sdkBundle,
        grantSignature: meta?.grantSignature ?? null,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f16_${randomUUID()}`;
  const auditChecksum = await appendF16Audit(
    deps,
    auth.principal,
    "CREATE_SDK_GRANT",
    payloadHash
  );
  const grantSignature = signApiKeyGrant(
    {
      tenantId: auth.principal.tenantId,
      recordId,
      keySha256: sdkBundle.keySha256,
      openApiHash: sdkBundle.openApiHash,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F16_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, sdkBundle, grantSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F16_EVENT_TYPE,
    source: F16_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      sdkLanguage: payload.sdkLanguage,
      protocol: payload.protocol,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "sdk.generated",
        data: {
          recordId: created.id,
          packageName: sdkBundle.packageName,
          openApiHash: sdkBundle.openApiHash,
        },
      },
      {
        id: randomUUID(),
        event: "sdk.completed",
        data: { eventId: event.id, grantSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F16_FEATURE_ID,
      contract: F16_CONTRACT_ID,
      record: created,
      sdkBundle,
      grantSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

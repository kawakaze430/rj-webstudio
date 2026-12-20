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
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch11RuntimeDeps } from "./runtime-composition.server";

export const F53_FEATURE_ID = "R05-F53" as const;
export const F53_CONTRACT_ID = "internal.core.v1" as const;
export const F53_MODEL_KEY = "r05CodeIslandSlotsF53" as const;
export const F53_EVENT_TYPE =
  "com.atelier.r05.bidirectional_r36_interactive_code_island_slots.v1" as const;
export const F53_ROUTE_SOURCE = "/api/v2/code-island-slots" as const;
export const F53_HYDRATE_SLA_MS = 50;

export const f53CodeIslandRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  slotId: z.string().min(1).max(80),
  framework: z.enum(["react", "astro"]).default("react"),
  esmManifestUrl: z.string().min(1).max(256),
  propSchema: z.record(z.string(), z.enum(["string", "number", "boolean"])),
  propValues: z.record(
    z.string(),
    z.union([z.string(), z.number(), z.boolean()])
  ),
  expectedHydrateMs: z.number().min(0).max(500).default(22),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F53CodeIslandRequest = z.infer<typeof f53CodeIslandRequestSchema>;

export type CompileCodeIslandSlotResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly slotId: string;
      readonly framework: "react" | "astro";
      readonly esmManifestUrl: string;
      readonly typedPropCount: number;
      readonly hydrateWithinSla: boolean;
      readonly compileMs: number;
      readonly islandDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "UNSAFE_ISLAND_URL";
    }
  | {
      readonly ok: false;
      readonly reason: "PROP_TYPE_MISMATCH";
      readonly mismatchedKeys: readonly string[];
    };

export const compileCodeIslandSlot = (
  tenantId: string,
  input: F53CodeIslandRequest
): CompileCodeIslandSlotResult => {
  const startMs = performance.now();

  if (
    !input.esmManifestUrl.startsWith("https://") &&
    !input.esmManifestUrl.startsWith("/islands/")
  ) {
    return {
      ok: false,
      reason: "UNSAFE_ISLAND_URL",
    };
  }

  const schemaEntries = Object.entries(input.propSchema);
  const mismatchedKeys: string[] = [];

  for (const [key, expectedType] of schemaEntries) {
    if (
      !Object.prototype.hasOwnProperty.call(input.propValues, key) ||
      typeof input.propValues[key] !== expectedType
    ) {
      mismatchedKeys.push(key);
    }
  }

  if (mismatchedKeys.length > 0) {
    return {
      ok: false,
      reason: "PROP_TYPE_MISMATCH",
      mismatchedKeys,
    };
  }

  const typedPropCount = schemaEntries.length;
  const hydrateWithinSla = input.expectedHydrateMs < F53_HYDRATE_SLA_MS;
  const islandDigest = sha256Canonical({
    tenantId,
    slotId: input.slotId,
    framework: input.framework,
    esmManifestUrl: input.esmManifestUrl,
    propSchema: input.propSchema,
    propValues: input.propValues,
    expectedHydrateMs: input.expectedHydrateMs,
    hydrateWithinSla,
  });
  const compileMs = measureServerMs(startMs);

  return {
    ok: true,
    tenantId,
    slotId: input.slotId,
    framework: input.framework,
    esmManifestUrl: input.esmManifestUrl,
    typedPropCount,
    hydrateWithinSla,
    compileMs,
    islandDigest,
  };
};

export const signCodeIslandManifest = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyCodeIslandManifest = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF53Audit = async (
  deps: Batch11RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F53_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF53Loader = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F53.",
        },
        remaining: rate.remaining,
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
          F53_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F53_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Code-island slot record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F53_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "code_island_slot.snapshot",
        data: {
          featureId: F53_FEATURE_ID,
          contract: F53_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          hydrateSlaMs: F53_HYDRATE_SLA_MS,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "code_island_slot.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F53_FEATURE_ID,
      contract: F53_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      hydrateSlaMs: F53_HYDRATE_SLA_MS,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF53Action = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F53.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F53_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF53Audit(
      deps,
      auth.principal,
      "DELETE_CODE_ISLAND_SLOT",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F53_FEATURE_ID,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f53CodeIslandRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid code-island slot request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const compiled = compileCodeIslandSlot(auth.principal.tenantId, payload);
  if (!compiled.ok) {
    if (compiled.reason === "UNSAFE_ISLAND_URL") {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: compiled.reason,
            message:
              "Island ESM manifest URL must start with 'https://' or '/islands/'.",
          },
        },
        400
      );
    }
    return buildNoStoreJsonResponse(
      {
        error: {
          code: compiled.reason,
          message: "One or more island prop values do not match propSchema.",
          mismatchedKeys: compiled.mismatchedKeys,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    slotId: payload.slotId,
    framework: payload.framework,
    esmManifestUrl: payload.esmManifestUrl,
    propSchema: payload.propSchema,
    propValues: payload.propValues,
    expectedHydrateMs: payload.expectedHydrateMs,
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

  const manifestSignature = signCodeIslandManifest(
    compiled,
    deps.signingSecret
  );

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
    const auditChecksum = await appendF53Audit(
      deps,
      auth.principal,
      "UPDATE_CODE_ISLAND_SLOT",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F53_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, compiled, manifestSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message:
              updated.reason === "NOT_FOUND"
                ? "R05-F53 record not found for tenant."
                : "Optimistic lock conflict on R05-F53 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F53_FEATURE_ID,
        contract: F53_CONTRACT_ID,
        record: updated.record,
        compiled,
        manifestSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F53_MODEL_KEY,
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
        featureId: F53_FEATURE_ID,
        contract: F53_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF53Audit(
    deps,
    auth.principal,
    "CREATE_CODE_ISLAND_SLOT",
    payloadHash
  );
  const created = await deps.repository.createRecord(F53_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, compiled, manifestSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F53_EVENT_TYPE,
    source: F53_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      slotId: compiled.slotId,
      framework: compiled.framework,
      esmManifestUrl: compiled.esmManifestUrl,
      typedPropCount: compiled.typedPropCount,
      hydrateWithinSla: compiled.hydrateWithinSla,
      islandDigest: compiled.islandDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "code_island_slot.compiled",
        data: {
          recordId: created.id,
          slotId: compiled.slotId,
          framework: compiled.framework,
          esmManifestUrl: compiled.esmManifestUrl,
          typedPropCount: compiled.typedPropCount,
          hydrateWithinSla: compiled.hydrateWithinSla,
          islandDigest: compiled.islandDigest,
        },
      },
      {
        id: randomUUID(),
        event: "code_island_slot.completed",
        data: { eventId: event.id, manifestSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F53_FEATURE_ID,
      contract: F53_CONTRACT_ID,
      record: created,
      compiled,
      manifestSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

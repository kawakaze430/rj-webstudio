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
import type { Batch10RuntimeDeps } from "./runtime-composition.server";

export const F49_FEATURE_ID = "R05-F49" as const;
export const F49_CONTRACT_ID = "internal.core.v1" as const;
export const F49_MODEL_KEY = "r05LocaleMatrixF49" as const;
export const F49_EVENT_TYPE =
  "com.atelier.r05.visual_multi_locale_pseudo_localization_matrix.v1" as const;
export const F49_ROUTE_SOURCE = "/api/v2/locale-matrix" as const;

export const f49LocaleEntrySchema = z.object({
  locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
  urlPrefix: z.string().min(1).max(32),
  fallbackLocale: z
    .string()
    .regex(/^[a-z]{2}(-[A-Z]{2})?$/)
    .optional(),
});

export type F49LocaleEntry = z.infer<typeof f49LocaleEntrySchema>;

export const f49LocaleMatrixRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  pageSlug: z.string().min(1).max(120),
  locales: z.array(f49LocaleEntrySchema).min(1).max(30),
  sampleCopy: z.string().min(1).max(200).default("Launch your studio"),
  pseudoExpansionPct: z.number().min(0).max(100).default(30),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F49LocaleMatrixRequest = z.infer<
  typeof f49LocaleMatrixRequestSchema
>;

export interface F49BuildSuccess {
  readonly ok: true;
  readonly tenantId: string;
  readonly pageSlug: string;
  readonly localeCount: number;
  readonly hreflangLinks: readonly string[];
  readonly pseudoLocalizedSample: string;
  readonly buildMs: number;
  readonly matrixDigest: string;
}

export interface F49BuildFailure {
  readonly ok: false;
  readonly reason: "LOCALE_FALLBACK_CYCLE";
  readonly cycleNodes: readonly string[];
}

export type F49BuildResult = F49BuildSuccess | F49BuildFailure;

export const buildLocaleMatrix = (
  tenantId: string,
  input: F49LocaleMatrixRequest
): F49BuildResult => {
  const startMs = performance.now();
  const nodes: string[] = [];
  const edges: { readonly from: string; readonly to: string }[] = [];

  for (const entry of input.locales) {
    nodes.push(entry.locale);
    if (entry.fallbackLocale !== undefined) {
      edges.push({ from: entry.locale, to: entry.fallbackLocale });
    }
  }

  const dag = validateDagKahn(nodes, edges);
  if (!dag.acyclic) {
    return {
      ok: false,
      reason: "LOCALE_FALLBACK_CYCLE",
      cycleNodes: dag.cycleNodes,
    };
  }

  const padLen = Math.max(
    0,
    Math.ceil((input.sampleCopy.length * input.pseudoExpansionPct) / 100)
  );
  const pseudoLocalizedSample = `[!! ${input.sampleCopy} ${"~".repeat(padLen)} !!]`;

  const slug = input.pageSlug.replace(/^\/+/, "");
  const hreflangLinks = input.locales.map((entry) => {
    const prefix = entry.urlPrefix.replace(/\/+$/, "");
    const href = slug.length > 0 ? `${prefix}/${slug}` : `${prefix}/`;
    return `<link rel="alternate" hreflang="${entry.locale}" href="${href}" />`;
  });

  const buildMs = measureServerMs(startMs);
  const matrixDigest = sha256Canonical({
    tenantId,
    pageSlug: input.pageSlug,
    locales: input.locales,
    hreflangLinks,
    pseudoLocalizedSample,
  });

  return {
    ok: true,
    tenantId,
    pageSlug: input.pageSlug,
    localeCount: input.locales.length,
    hreflangLinks,
    pseudoLocalizedSample,
    buildMs,
    matrixDigest,
  };
};

export const signLocaleMatrix = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyLocaleMatrix = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF49Audit = async (
  deps: Batch10RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F49_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

const sanitizePayloadForStorage = (
  payload: F49LocaleMatrixRequest
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  pageSlug: payload.pageSlug,
  locales: payload.locales,
  sampleCopy: payload.sampleCopy,
  pseudoExpansionPct: payload.pseudoExpansionPct,
});

export const handleF49Loader = async (
  request: Request,
  deps: Batch10RuntimeDeps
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
          message: "Rate limit exceeded for R05-F49.",
          remaining: rate.remaining,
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
          F49_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F49_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Locale matrix record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F49_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "locale_matrix.snapshot",
        data: {
          featureId: F49_FEATURE_ID,
          contract: F49_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "locale_matrix.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F49_FEATURE_ID,
      contract: F49_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF49Action = async (
  request: Request,
  deps: Batch10RuntimeDeps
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
          message: "Rate limit exceeded for R05-F49.",
          remaining: rate.remaining,
        },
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
      F49_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF49Audit(
      deps,
      auth.principal,
      "DELETE_LOCALE_MATRIX",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F49_FEATURE_ID,
        contract: F49_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        remaining: rate.remaining,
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

  const parsed = f49LocaleMatrixRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid locale matrix payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const result = buildLocaleMatrix(auth.principal.tenantId, payload);
  if (!result.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: result.reason,
          message: "Cyclic fallback reference detected in locale matrix graph.",
          cycleNodes: result.cycleNodes,
        },
      },
      400
    );
  }

  const signature = signLocaleMatrix(result, deps.signingSecret);
  const storedPayload = sanitizePayloadForStorage(payload);
  const payloadHash = sha256Canonical(storedPayload);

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

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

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
    const auditChecksum = await appendF49Audit(
      deps,
      auth.principal,
      "UPDATE_LOCALE_MATRIX",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F49_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: storedPayload,
      extraMetaJson: { payloadHash, result, signature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F49 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F49_FEATURE_ID,
        contract: F49_CONTRACT_ID,
        record: updated.record,
        result,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F49_MODEL_KEY,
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
        featureId: F49_FEATURE_ID,
        contract: F49_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF49Audit(
    deps,
    auth.principal,
    "CREATE_LOCALE_MATRIX",
    payloadHash
  );
  const created = await deps.repository.createRecord(F49_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: storedPayload,
    extraMetaJson: { payloadHash, result, signature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F49_EVENT_TYPE,
    source: F49_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      pageSlug: result.pageSlug,
      localeCount: result.localeCount,
      buildMs: result.buildMs,
      matrixDigest: result.matrixDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "locale_matrix.built",
        data: {
          recordId: created.id,
          pageSlug: result.pageSlug,
          localeCount: result.localeCount,
          buildMs: result.buildMs,
          matrixDigest: result.matrixDigest,
        },
      },
      {
        id: randomUUID(),
        event: "locale_matrix.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
          remaining: rate.remaining,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F49_FEATURE_ID,
      contract: F49_CONTRACT_ID,
      record: created,
      result,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

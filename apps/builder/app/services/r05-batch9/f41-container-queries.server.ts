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
  getBatch9RuntimeDeps,
  type Batch9RuntimeDeps,
} from "./runtime-composition.server";

export const F41_FEATURE_ID = "R05-F41" as const;
export const F41_CONTRACT_ID = "internal.core.v1" as const;
export const F41_MODEL_KEY = "r05ContainerQueriesF41" as const;
export const F41_EVENT_TYPE =
  "com.atelier.r05.visual_css_container_queries_style_queries.v1" as const;
export const F41_ROUTE_SOURCE = "/api/v2/container-queries" as const;

export const f41ContainerQueryRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  containerName: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,60}$/),
  containerType: z
    .enum(["inline-size", "size", "normal"])
    .default("inline-size"),
  minWidthPx: z.number().int().min(100).max(4000).optional(),
  maxWidthPx: z.number().int().min(100).max(4000).optional(),
  styleQuery: z
    .object({
      customProperty: z.string().regex(/^--[a-zA-Z0-9_-]{1,60}$/),
      value: z.string().min(1).max(80),
    })
    .optional(),
  declarations: z.record(z.string().min(1).max(60), z.string().min(1).max(120)),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F41ContainerQueryRequest = z.infer<
  typeof f41ContainerQueryRequestSchema
>;

export type ContainerQueryCompileResult =
  | {
      readonly ok: false;
      readonly reason: "UNSAFE_CSS_INJECTION" | "EMPTY_DECLARATIONS";
    }
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly containerName: string;
      readonly compiledCss: string;
      readonly jsBundleDeltaBytes: 0;
      readonly compileMs: number;
      readonly astDigest: string;
    };

const UNSAFE_CSS_PATTERN = /expression\s*\(|@import|javascript:|<\/style/i;

export const compileContainerQueryCss = (
  tenantId: string,
  input: F41ContainerQueryRequest
): ContainerQueryCompileResult => {
  const startMs = performance.now();
  const entries = Object.entries(input.declarations);
  if (entries.length === 0) {
    return { ok: false, reason: "EMPTY_DECLARATIONS" };
  }
  for (const [prop, val] of entries) {
    if (UNSAFE_CSS_PATTERN.test(prop) || UNSAFE_CSS_PATTERN.test(val)) {
      return { ok: false, reason: "UNSAFE_CSS_INJECTION" };
    }
  }
  if (input.styleQuery && UNSAFE_CSS_PATTERN.test(input.styleQuery.value)) {
    return { ok: false, reason: "UNSAFE_CSS_INJECTION" };
  }

  const conditions: string[] = [];
  if (input.minWidthPx !== undefined) {
    conditions.push(`(min-width: ${input.minWidthPx}px)`);
  }
  if (input.maxWidthPx !== undefined) {
    conditions.push(`(max-width: ${input.maxWidthPx}px)`);
  }
  if (input.styleQuery) {
    conditions.push(
      `style(${input.styleQuery.customProperty}: ${input.styleQuery.value})`
    );
  }
  const conditionExpr =
    conditions.length > 0 ? conditions.join(" and ") : "(min-width: 320px)";
  const decls = entries.map(([k, v]) => `  ${k}: ${v};`).join("\n");
  const compiledCss = [
    `[data-container="${input.containerName}"] { container-name: ${input.containerName}; container-type: ${input.containerType}; }`,
    `@container ${input.containerName} ${conditionExpr} {\n${decls}\n}`,
  ].join("\n");

  const astDigest = sha256Canonical({
    tenantId,
    containerName: input.containerName,
    compiledCss,
  });

  return {
    ok: true,
    tenantId,
    containerName: input.containerName,
    compiledCss,
    jsBundleDeltaBytes: 0,
    compileMs: measureServerMs(startMs),
    astDigest,
  };
};

export const signContainerQueryAst = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyContainerQueryAst = (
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

export const handleF41Loader = async (
  request: Request,
  deps: Batch9RuntimeDeps = getBatch9RuntimeDeps()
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
      F41_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        { error: "NOT_FOUND", message: "Container query record not found." },
        404
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F41_FEATURE_ID,
        contract: F41_CONTRACT_ID,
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
    F41_MODEL_KEY,
    auth.principal.tenantId,
    50
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F41_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "container_queries.snapshot",
        data: {
          featureId: F41_FEATURE_ID,
          contract: F41_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "container_queries.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F41_FEATURE_ID,
      contract: F41_CONTRACT_ID,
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

export const handleF41Action = async (
  request: Request,
  deps: Batch9RuntimeDeps = getBatch9RuntimeDeps()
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
      F41_MODEL_KEY,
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
      featureId: F41_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id, deleted: true }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F41_FEATURE_ID,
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

  const validation = f41ContainerQueryRequestSchema.safeParse(parsedBody.data);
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
  const compiled = compileContainerQueryCss(auth.principal.tenantId, payload);
  if (!compiled.ok) {
    return buildNoStoreJsonResponse(
      {
        error: compiled.reason,
        message: "Container query declarations failed CSS safety validation.",
      },
      400
    );
  }

  const astSignature = signContainerQueryAst(compiled, deps.signingSecret);
  const auditChecksum = sha256Canonical({
    tenantId: auth.principal.tenantId,
    containerName: payload.containerName,
    compiledCss: compiled.compiledCss,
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
    const updateRes = await deps.repository.updateOptimistic(F41_MODEL_KEY, {
      tenantId: auth.principal.tenantId,
      id: payload.id,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CSS_FALLBACK" : "COMPILED",
      payloadJson: payload,
      extraMetaJson: { compiled, astSignature },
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
      featureId: F41_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      costUnits: 1,
      payloadDigest: auditChecksum,
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F41_FEATURE_ID,
        contract: F41_CONTRACT_ID,
        record: updateRes.record,
        compiled,
        astSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F41_MODEL_KEY,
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
        featureId: F41_FEATURE_ID,
        contract: F41_CONTRACT_ID,
        replayed: true,
        record: existing,
        compiled,
        astSignature,
        degraded: existing.degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const created = await deps.repository.createRecord(F41_MODEL_KEY, {
    id: payload.id,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CSS_FALLBACK" : "COMPILED",
    payloadJson: payload,
    extraMetaJson: { compiled, astSignature },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F41_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    costUnits: 1,
    payloadDigest: auditChecksum,
  });

  const event = buildCloudEvent({
    type: F41_EVENT_TYPE,
    source: F41_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      containerName: compiled.containerName,
      jsBundleDeltaBytes: compiled.jsBundleDeltaBytes,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "container_queries.compiled",
        data: {
          recordId: created.id,
          containerName: compiled.containerName,
          astDigest: compiled.astDigest,
        },
      },
      {
        id: randomUUID(),
        event: "container_queries.completed",
        data: { eventId: event.id, astSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F41_FEATURE_ID,
      contract: F41_CONTRACT_ID,
      record: created,
      compiled,
      astSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

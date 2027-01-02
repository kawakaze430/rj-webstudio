import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import type { Batch1RuntimeDeps } from "./runtime-composition.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
  validateDagKahn,
} from "./resilience-and-crypto.server";

export const F01_FEATURE_ID = "R05-F01";
export const F01_EVENT_TYPE = "com.atelier.r05.w3c_design_token_system.v1";
export const F01_ROUTE_SOURCE = "/api/v2/w3c-tokens";

const ALIAS_REF_REGEX = /^\{([a-zA-Z0-9._-]+)\}$/;
const isTokenValue = (value: string) =>
  ALIAS_REF_REGEX.test(value.trim()) || !/[;{}<>]/.test(value);

const TokenEntrySchema = z.object({
  $value: z.union([z.string().min(1).refine(isTokenValue), z.number()]),
  $type: z.enum([
    "color",
    "dimension",
    "fontFamily",
    "fontWeight",
    "duration",
    "cubicBezier",
    "number",
    "shadow",
    "typography",
  ]),
  $description: z.string().max(240).optional(),
});

export const F01TokenPayloadSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  id: z.string().min(1).max(120).optional(),
  namespace: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/i),
  layerName: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/i)
    .default("tokens"),
  tokens: z
    .record(
      z
        .string()
        .min(1)
        .max(120)
        .regex(/^[a-zA-Z0-9_.-]+$/),
      TokenEntrySchema
    )
    .refine((tokens) => {
      const keys = Object.keys(tokens);
      if (keys.length === 0 || keys.length > 4096) {
        return false;
      }
      const names = keys.map((key) => key.replaceAll(".", "-"));
      return new Set(names).size === names.length;
    }),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F01TokenPayload = z.infer<typeof F01TokenPayloadSchema>;

export interface CompiledCssResult {
  readonly css: string;
  readonly tokenCount: number;
  readonly resolutionOrder: readonly string[];
}

/**
 * Validates alias dependency DAG with Kahn's algorithm and compiles W3C DTCG
 * design tokens into a deterministic CSS `@layer` variable stylesheet.
 */
export const compileW3cTokensToCssLayer = (
  payload: F01TokenPayload
):
  | { readonly ok: true; readonly compiled: CompiledCssResult }
  | { readonly ok: false; readonly cycleNodes: readonly string[] } => {
  const tokenKeys = Object.keys(payload.tokens).sort();
  const edges: { from: string; to: string }[] = [];

  for (const key of tokenKeys) {
    const rawVal = payload.tokens[key]?.$value;
    if (typeof rawVal === "string") {
      const match = ALIAS_REF_REGEX.exec(rawVal.trim());
      if (match && match[1]) {
        if (
          !Object.hasOwn(payload.tokens, match[1]) ||
          payload.tokens[match[1]].$type !== payload.tokens[key].$type
        ) {
          return { ok: false, cycleNodes: [key, match[1]] };
        }
        edges.push({ from: match[1], to: key });
      }
    }
  }

  const dag = validateDagKahn(tokenKeys, edges);
  if (!dag.acyclic) {
    return { ok: false, cycleNodes: dag.cycleNodes };
  }

  const lines: string[] = [];
  for (const key of dag.order) {
    const entry = payload.tokens[key];
    if (!entry) {
      continue;
    }
    const cssVar = `--${payload.namespace}-${key.replaceAll(".", "-")}`;
    const rawVal = entry.$value;
    let rendered = String(rawVal);
    if (typeof rawVal === "string") {
      const match = ALIAS_REF_REGEX.exec(rawVal.trim());
      if (match && match[1]) {
        const refVar = `--${payload.namespace}-${match[1].replaceAll(".", "-")}`;
        rendered = `var(${refVar})`;
      }
    }
    lines.push(`  ${cssVar}: ${rendered};`);
  }

  const css = `@layer ${payload.layerName} {\n  :root {\n${lines.join("\n")}\n  }\n}`;
  return {
    ok: true,
    compiled: {
      css,
      tokenCount: tokenKeys.length,
      resolutionOrder: dag.order,
    },
  };
};

const appendF01Audit = async (
  deps: Batch1RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F01_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F01_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F01_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF01Loader = async (
  request: Request,
  deps: Batch1RuntimeDeps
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
          message: "Tenant rate limit exceeded for R05-F01.",
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const acceptSse =
    url.searchParams.get("stream") === "1" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          "r05CoreF01State",
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        "r05CoreF01State",
        auth.principal.tenantId,
        50
      );

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F01_FEATURE_ID,
    25
  );

  if (acceptSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "tokens.snapshot",
        data: {
          featureId: F01_FEATURE_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "tokens.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F01_FEATURE_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF01Action = async (
  request: Request,
  deps: Batch1RuntimeDeps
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
          message: "Tenant rate limit exceeded for R05-F01.",
        },
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const id = url.searchParams.get("id")?.trim();
    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_REQUEST",
            message: "Query parameter 'id' is required for DELETE.",
          },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      "r05CoreF01State",
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Design token state record not found for tenant.",
          },
        },
        404
      );
    }
    const checksum = await appendF01Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F01_FEATURE_ID,
        id,
        status: "DELETED",
        auditChecksum: checksum,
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

  const parsed = F01TokenPayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid W3C design token payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const compiledResult = compileW3cTokensToCssLayer(payload);
  if (!compiledResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "TOKEN_ALIAS_CYCLE",
          message: "Token aliases must resolve without cycles or type changes.",
          cycleNodes: compiledResult.cycleNodes,
        },
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    namespace: payload.namespace,
    layerName: payload.layerName,
    tokens: payload.tokens,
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
            message:
              "PUT/PATCH requires both 'id' and 'expectedVersion' for optimistic locking.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF01Audit(
      deps,
      auth.principal,
      "UPDATE_TOKENS",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic("r05CoreF01State", {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED" : "COMPILED",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        css: compiledResult.compiled.css,
        tokenCount: compiledResult.compiled.tokenCount,
      },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message:
              "Optimistic lock version mismatch or record does not belong to tenant.",
          },
        },
        409
      );
    }
    const event = buildCloudEvent({
      type: F01_EVENT_TYPE,
      source: F01_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        version: updated.record.version,
        tokenCount: compiledResult.compiled.tokenCount,
        degraded,
      },
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F01_FEATURE_ID,
        record: updated.record,
        compiledCss: compiledResult.compiled.css,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  // POST create with strict Idempotency-Key deduplication & 409 mismatch detection
  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f01-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    "r05CoreF01State",
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingMeta = existing.extraMetaJson as
      | { payloadHash?: string; css?: string }
      | undefined;
    if (existingMeta?.payloadHash && existingMeta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key was already used with a different token payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F01_FEATURE_ID,
        idempotentReplay: true,
        record: existing,
        compiledCss: existingMeta?.css ?? compiledResult.compiled.css,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f01_${randomUUID()}`;
  const auditChecksum = await appendF01Audit(
    deps,
    auth.principal,
    "CREATE_TOKENS",
    payloadHash
  );
  const created = await deps.repository.createRecord("r05CoreF01State", {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED" : "COMPILED",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      css: compiledResult.compiled.css,
      tokenCount: compiledResult.compiled.tokenCount,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F01_EVENT_TYPE,
    source: F01_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      version: created.version,
      tokenCount: compiledResult.compiled.tokenCount,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "tokens.validated",
        data: { tokenCount: compiledResult.compiled.tokenCount },
      },
      {
        id: randomUUID(),
        event: "tokens.compiled",
        data: {
          recordId: created.id,
          cssBytes: compiledResult.compiled.css.length,
          eventId: event.id,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F01_FEATURE_ID,
      record: created,
      compiledCss: compiledResult.compiled.css,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

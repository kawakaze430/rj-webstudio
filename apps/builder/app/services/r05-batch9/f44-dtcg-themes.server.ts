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
import type { Batch9RuntimeDeps } from "./runtime-composition.server";

export const F44_FEATURE_ID = "R05-F44" as const;
export const F44_CONTRACT_ID = "internal.core.v1" as const;
export const F44_MODEL_KEY = "r05DtcgThemesF44" as const;
export const F44_EVENT_TYPE =
  "com.atelier.r05.w3c_dtcg_token_compiler_multi_brand_themes.v1" as const;
export const F44_ROUTE_SOURCE = "/api/v2/dtcg-themes" as const;
export const F44_THEME_SWITCH_SLA_MS = 20;

const ALIAS_REF_PATTERN = /\{([^{}]+)\}/g;

export const f44DtcgTokenSchema = z.object({
  name: z.string().min(1).max(80),
  $type: z.enum(["color", "dimension", "fontFamily", "number", "duration"]),
  $value: z.string().min(1).max(120),
});

export type F44DtcgToken = z.infer<typeof f44DtcgTokenSchema>;

export const f44DtcgThemeRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  brandId: z.string().min(1).max(80),
  mode: z.enum(["light", "dark", "high-contrast"]).default("light"),
  tokens: z.array(f44DtcgTokenSchema).min(1).max(200),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F44DtcgThemeRequest = z.infer<typeof f44DtcgThemeRequestSchema>;

export interface F44CompileSuccess {
  readonly ok: true;
  readonly tenantId: string;
  readonly brandId: string;
  readonly mode: F44DtcgThemeRequest["mode"];
  readonly tokenCount: number;
  readonly compiledCss: string;
  readonly switchMs: number;
  readonly slaWithinBudget: boolean;
  readonly themeDigest: string;
}

export interface F44CompileFailure {
  readonly ok: false;
  readonly reason: "DTCG_ALIAS_CYCLE";
  readonly cycleNodes: readonly string[];
}

export type F44CompileResult = F44CompileSuccess | F44CompileFailure;

const toCssVarName = (tokenName: string): string =>
  tokenName.replace(/[^a-zA-Z0-9_-]/g, "-");

const extractAliasReferences = (value: string): readonly string[] => {
  const refs: string[] = [];
  ALIAS_REF_PATTERN.lastIndex = 0;
  let match = ALIAS_REF_PATTERN.exec(value);
  while (match !== null) {
    const rawRef = match[1]?.trim();
    if (rawRef && rawRef.length > 0) {
      refs.push(rawRef);
    }
    match = ALIAS_REF_PATTERN.exec(value);
  }
  return refs;
};

const formatTokenCssValue = (value: string): string =>
  value.replace(ALIAS_REF_PATTERN, (_fullMatch, ref: string) => {
    const trimmed = ref.trim();
    return `var(--${toCssVarName(trimmed)})`;
  });

export const compileDtcgThemeLayer = (
  tenantId: string,
  input: F44DtcgThemeRequest
): F44CompileResult => {
  const startMs = performance.now();
  const nodes: string[] = [];
  const edges: { readonly from: string; readonly to: string }[] = [];

  for (const token of input.tokens) {
    nodes.push(token.name);
    const refs = extractAliasReferences(token.$value);
    for (const ref of refs) {
      edges.push({ from: token.name, to: ref });
    }
  }

  const dag = validateDagKahn(nodes, edges);
  if (!dag.acyclic) {
    return {
      ok: false,
      reason: "DTCG_ALIAS_CYCLE",
      cycleNodes: dag.cycleNodes,
    };
  }

  const declarations = input.tokens
    .map(
      (token) =>
        `  --${toCssVarName(token.name)}: ${formatTokenCssValue(token.$value)};`
    )
    .join("\n");

  const compiledCss = `@layer tokens {\n  [data-brand="${input.brandId}"][data-mode="${input.mode}"] {\n${declarations}\n  }\n}`;
  const switchMs = measureServerMs(startMs);
  const slaWithinBudget = switchMs < F44_THEME_SWITCH_SLA_MS;

  const themeDigest = sha256Canonical({
    tenantId,
    brandId: input.brandId,
    mode: input.mode,
    tokens: input.tokens,
    compiledCss,
  });

  return {
    ok: true,
    tenantId,
    brandId: input.brandId,
    mode: input.mode,
    tokenCount: input.tokens.length,
    compiledCss,
    switchMs,
    slaWithinBudget,
    themeDigest,
  };
};

export const signDtcgThemeBundle = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyDtcgThemeBundle = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF44Audit = async (
  deps: Batch9RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F44_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

const sanitizePayloadForStorage = (
  payload: F44DtcgThemeRequest
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  brandId: payload.brandId,
  mode: payload.mode,
  tokens: payload.tokens,
});

export const handleF44Loader = async (
  request: Request,
  deps: Batch9RuntimeDeps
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
          message: "Rate limit exceeded for R05-F44.",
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
          F44_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F44_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "DTCG theme record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F44_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "dtcg_themes.snapshot",
        data: {
          featureId: F44_FEATURE_ID,
          contract: F44_CONTRACT_ID,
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
        event: "dtcg_themes.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F44_FEATURE_ID,
      contract: F44_CONTRACT_ID,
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

export const handleF44Action = async (
  request: Request,
  deps: Batch9RuntimeDeps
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
          message: "Rate limit exceeded for R05-F44.",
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
      F44_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF44Audit(
      deps,
      auth.principal,
      "DELETE_DTCG_THEME",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F44_FEATURE_ID,
        contract: F44_CONTRACT_ID,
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

  const parsed = f44DtcgThemeRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid DTCG theme payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const result = compileDtcgThemeLayer(auth.principal.tenantId, payload);
  if (!result.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: result.reason,
          message: "Cyclic alias reference detected in DTCG token graph.",
          cycleNodes: result.cycleNodes,
        },
      },
      400
    );
  }

  const signature = signDtcgThemeBundle(result, deps.signingSecret);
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
    const auditChecksum = await appendF44Audit(
      deps,
      auth.principal,
      "UPDATE_DTCG_THEME",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F44_MODEL_KEY, {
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
            message: "Optimistic lock conflict on R05-F44 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F44_FEATURE_ID,
        contract: F44_CONTRACT_ID,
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
    F44_MODEL_KEY,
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
        featureId: F44_FEATURE_ID,
        contract: F44_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF44Audit(
    deps,
    auth.principal,
    "CREATE_DTCG_THEME",
    payloadHash
  );
  const created = await deps.repository.createRecord(F44_MODEL_KEY, {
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
    type: F44_EVENT_TYPE,
    source: F44_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      brandId: result.brandId,
      mode: result.mode,
      tokenCount: result.tokenCount,
      switchMs: result.switchMs,
      slaWithinBudget: result.slaWithinBudget,
      themeDigest: result.themeDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "dtcg_themes.compiled",
        data: {
          recordId: created.id,
          brandId: result.brandId,
          mode: result.mode,
          tokenCount: result.tokenCount,
          switchMs: result.switchMs,
          slaWithinBudget: result.slaWithinBudget,
          themeDigest: result.themeDigest,
        },
      },
      {
        id: randomUUID(),
        event: "dtcg_themes.completed",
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
      featureId: F44_FEATURE_ID,
      contract: F44_CONTRACT_ID,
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

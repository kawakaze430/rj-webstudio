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
import type { Batch2RuntimeDeps } from "./runtime-composition.server";

export const F07_FEATURE_ID = "R05-F07";
export const F07_CONTRACT_ID =
  "contracts.design.tokens.dtcg.v1+contracts.ast.tagger.v1" as const;
export const F07_MODEL_KEY = "r05CoreF07State" as const;
export const F07_EVENT_TYPE = "com.atelier.r05.multi_brand_theme_switcher.v1";
export const F07_ROUTE_SOURCE = "/api/v2/multi-brand-themes";

export const F07ThemeModeSchema = z.enum([
  "light",
  "dark",
  "high-contrast",
  "system",
]);

export type F07ThemeMode = z.infer<typeof F07ThemeModeSchema>;

export const F07MultiBrandThemePayloadSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  brandSlug: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/i),
  themeMode: F07ThemeModeSchema,
  tokenOverrides: z
    .record(
      z.string().min(1).max(120),
      z.union([z.string().min(1).max(240), z.number()])
    )
    .default({}),
  scheduleCron: z
    .string()
    .min(5)
    .max(100)
    .regex(/^(\S+\s+){4}\S+$/)
    .optional(),
  targetChannels: z
    .array(z.string().min(1).max(64))
    .min(1)
    .max(16)
    .default(["web"]),
  failedChannels: z.array(z.string().min(1).max(64)).max(16).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F07MultiBrandThemePayload = z.infer<
  typeof F07MultiBrandThemePayloadSchema
>;

export interface CompiledBrandThemeResult {
  readonly selector: string;
  readonly css: string;
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly variableCount: number;
  readonly overrideCount: number;
}

export interface DispatchBackoffMetadata {
  readonly scheduled: boolean;
  readonly scheduleCron: string | null;
  readonly targetChannels: readonly string[];
  readonly channelHealth: Readonly<Record<string, "healthy" | "degraded">>;
  readonly strategy: "exponential-jitter";
  readonly baseDelayMs: number;
  readonly maxAttempts: number;
  readonly retryDelaysMs: readonly number[];
  readonly nextDispatchDigest: string;
}

const MODE_BASE_TOKENS: Readonly<
  Record<F07ThemeMode, Readonly<Record<string, string>>>
> = {
  light: {
    "surface.bg": "#ffffff",
    "surface.fg": "#111827",
    "accent.primary": "#2563eb",
    "border.subtle": "#e5e7eb",
  },
  dark: {
    "surface.bg": "#0b1120",
    "surface.fg": "#f8fafc",
    "accent.primary": "#60a5fa",
    "border.subtle": "#1e293b",
  },
  "high-contrast": {
    "surface.bg": "#000000",
    "surface.fg": "#ffffff",
    "accent.primary": "#ffff00",
    "border.subtle": "#ffffff",
  },
  system: {
    "surface.bg": "Canvas",
    "surface.fg": "CanvasText",
    "accent.primary": "AccentColor",
    "border.subtle": "GrayText",
  },
};

const normalizeCssTokenKey = (key: string): string =>
  key
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]/g, "-")
    .replaceAll(".", "-");

/**
 * Validates that CSS var(--...) token override aliases form an acyclic DAG
 * using Kahn's topological sort.
 */
export const validateTokenOverrideDag = (
  tokenOverrides: Readonly<Record<string, string | number>>
):
  | { readonly acyclic: true; readonly order: readonly string[] }
  | { readonly acyclic: false; readonly cycleNodes: readonly string[] } => {
  const nodes = Object.keys(tokenOverrides).map((k) => k.trim());
  const nodeSet = new Set(nodes);
  const edges: { readonly from: string; readonly to: string }[] = [];
  const varRefPattern = /var\(\s*(--[a-z0-9._-]+)\s*(?:,[^)]*)?\)/gi;

  for (const key of nodes) {
    const rawVal = tokenOverrides[key];
    if (typeof rawVal !== "string") {
      continue;
    }
    const matches = rawVal.matchAll(varRefPattern);
    for (const match of matches) {
      const refToken = match[1]?.trim();
      if (refToken && nodeSet.has(refToken)) {
        edges.push({ from: key, to: refToken });
      }
    }
  }

  return validateDagKahn(nodes, edges);
};

export const signThemeWebhookEnvelope = (
  envelope: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly brandSlug: string;
    readonly themeMode: F07ThemeMode;
    readonly auditChecksum: string;
  },
  signingSecret: string
): string => hmacSha256Hex(canonicalJson(envelope), signingSecret);

export const verifyThemeWebhookEnvelope = (
  envelope: {
    readonly tenantId: string;
    readonly recordId: string;
    readonly brandSlug: string;
    readonly themeMode: F07ThemeMode;
    readonly auditChecksum: string;
  },
  signatureHex: string,
  signingSecret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(envelope), signatureHex, signingSecret);

/**
 * Compiles a deterministic CSS brand-theme variable map and scoped stylesheet
 * for a given brandSlug, themeMode, and sorted tokenOverrides.
 */
export const compileBrandThemeCssVariables = (
  payload: F07MultiBrandThemePayload
): CompiledBrandThemeResult => {
  const brand = payload.brandSlug.toLowerCase();
  const baseTokens = MODE_BASE_TOKENS[payload.themeMode];
  const mergedEntries = new Map<string, string>();

  for (const key of Object.keys(baseTokens).sort()) {
    const val = baseTokens[key];
    if (val !== undefined) {
      mergedEntries.set(key, val);
    }
  }

  const overrideKeys = Object.keys(payload.tokenOverrides).sort();
  for (const key of overrideKeys) {
    const rawVal = payload.tokenOverrides[key];
    if (rawVal !== undefined) {
      mergedEntries.set(key, String(rawVal));
    }
  }

  const sortedKeys = [...mergedEntries.keys()].sort();
  const cssVariables: Record<string, string> = {};
  const lines: string[] = [];

  for (const key of sortedKeys) {
    const value = mergedEntries.get(key);
    if (value === undefined) {
      continue;
    }
    const varName = `--brand-${brand}-${normalizeCssTokenKey(key)}`;
    cssVariables[varName] = value;
    lines.push(`  ${varName}: ${value};`);
  }

  const selector = `[data-brand="${brand}"][data-theme="${payload.themeMode}"]`;
  const css = `${selector} {\n${lines.join("\n")}\n}`;

  return {
    selector,
    css,
    cssVariables,
    variableCount: sortedKeys.length,
    overrideCount: overrideKeys.length,
  };
};

/**
 * Calculates deterministic jittered exponential backoff dispatch metadata
 * for scheduled or immediate multi-channel brand theme rollouts.
 */
export const computeDispatchBackoffMetadata = (params: {
  readonly tenantId: string;
  readonly brandSlug: string;
  readonly themeMode: F07ThemeMode;
  readonly scheduleCron?: string;
  readonly targetChannels: readonly string[];
  readonly degraded: boolean;
  readonly channelHealth?: Readonly<Record<string, "healthy" | "degraded">>;
}): DispatchBackoffMetadata => {
  const normalizedChannels = [...new Set(params.targetChannels)].sort();
  const resolvedHealth: Record<string, "healthy" | "degraded"> = {};
  for (const ch of normalizedChannels) {
    resolvedHealth[ch] =
      params.channelHealth?.[ch] ?? (params.degraded ? "degraded" : "healthy");
  }
  const baseDelayMs = params.degraded ? 500 : 250;
  const maxAttempts = params.degraded ? 5 : 4;
  const digest = sha256Canonical({
    tenantId: params.tenantId,
    brandSlug: params.brandSlug.toLowerCase(),
    themeMode: params.themeMode,
    scheduleCron: params.scheduleCron ?? null,
    targetChannels: normalizedChannels,
  });

  const retryDelaysMs: number[] = [];
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const expDelay = baseDelayMs * 2 ** attempt;
    const hexSlice = digest.slice(attempt * 4, attempt * 4 + 4);
    const seedInt = Number.parseInt(hexSlice, 16);
    const jitterBound = Math.max(1, Math.floor(expDelay * 0.25));
    const jitterMs = seedInt % jitterBound;
    retryDelaysMs.push(expDelay + jitterMs);
  }

  return {
    scheduled: Boolean(params.scheduleCron),
    scheduleCron: params.scheduleCron ?? null,
    targetChannels: normalizedChannels,
    channelHealth: resolvedHealth,
    strategy: "exponential-jitter",
    baseDelayMs,
    maxAttempts,
    retryDelaysMs,
    nextDispatchDigest: digest.slice(0, 16),
  };
};

const appendF07Audit = async (
  deps: Batch2RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F07_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F07_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F07_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF07Loader = async (
  request: Request,
  deps: Batch2RuntimeDeps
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
          message: "Tenant rate limit exceeded for R05-F07.",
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
          F07_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F07_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F07_FEATURE_ID,
    25
  );

  if (acceptSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "themes.snapshot",
        data: {
          featureId: F07_FEATURE_ID,
          contract: F07_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "themes.complete",
        data: {
          status: "ok",
          ledgerCount: ledger.length,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F07_FEATURE_ID,
      contract: F07_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF07Action = async (
  request: Request,
  deps: Batch2RuntimeDeps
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
          message: "Tenant rate limit exceeded for R05-F07.",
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
      F07_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Multi-brand theme record not found for tenant.",
          },
        },
        404
      );
    }
    const checksum = await appendF07Audit(
      deps,
      auth.principal,
      "SOFT_DELETE",
      sha256Canonical({ id, deleted: true })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F07_FEATURE_ID,
        contract: F07_CONTRACT_ID,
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

  const parsed = F07MultiBrandThemePayloadSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid multi-brand theme switcher payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const dagCheck = validateTokenOverrideDag(payload.tokenOverrides);
  if (!dagCheck.acyclic) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CYCLIC_TOKEN_REFERENCE",
          message: "Token overrides contain a circular CSS var() reference.",
          cycleNodes: dagCheck.cycleNodes,
        },
      },
      400
    );
  }

  const compiled = compileBrandThemeCssVariables(payload);

  const payloadHash = sha256Canonical({
    brandSlug: payload.brandSlug.toLowerCase(),
    themeMode: payload.themeMode,
    tokenOverrides: payload.tokenOverrides,
    scheduleCron: payload.scheduleCron ?? null,
    targetChannels: [...new Set(payload.targetChannels)].sort(),
  });

  // Per-downstream-target circuit-breaker isolation + tenant-level breaker
  const failedChannelSet = new Set(payload.failedChannels ?? []);
  const channelHealth: Record<string, "healthy" | "degraded"> = {};
  let anyChannelDegraded = false;

  for (const channel of [...new Set(payload.targetChannels)].sort()) {
    const channelBreakerKey = `${auth.principal.tenantId}:channel:${channel}`;
    const channelFailed =
      Boolean(payload.simulateUpstreamFailure) || failedChannelSet.has(channel);
    if (channelFailed || deps.circuitBreaker.isOpen(channelBreakerKey)) {
      if (channelFailed) {
        deps.circuitBreaker.recordFailure(channelBreakerKey);
      }
      channelHealth[channel] = "degraded";
      anyChannelDegraded = true;
    } else {
      deps.circuitBreaker.recordSuccess(channelBreakerKey);
      channelHealth[channel] = "healthy";
    }
  }

  let degraded = anyChannelDegraded;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else if (!anyChannelDegraded) {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const dispatchMetadata = computeDispatchBackoffMetadata({
    tenantId: auth.principal.tenantId,
    brandSlug: payload.brandSlug,
    themeMode: payload.themeMode,
    scheduleCron: payload.scheduleCron,
    targetChannels: payload.targetChannels,
    degraded,
    channelHealth,
  });

  const recordStatus = degraded ? "DEGRADED_FALLBACK" : "ACTIVE";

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

    const auditChecksum = await appendF07Audit(
      deps,
      auth.principal,
      "UPDATE_BRAND_THEME",
      payloadHash
    );
    const webhookSignature = signThemeWebhookEnvelope(
      {
        tenantId: auth.principal.tenantId,
        recordId: payload.id,
        brandSlug: payload.brandSlug.toLowerCase(),
        themeMode: payload.themeMode,
        auditChecksum,
      },
      deps.encryptionSecret
    );
    const updated = await deps.repository.updateOptimistic(F07_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: recordStatus,
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        selector: compiled.selector,
        css: compiled.css,
        cssVariables: compiled.cssVariables,
        variableCount: compiled.variableCount,
        overrideCount: compiled.overrideCount,
        dispatchMetadata,
        webhookSignature,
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
      type: F07_EVENT_TYPE,
      source: F07_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        brandSlug: payload.brandSlug.toLowerCase(),
        themeMode: payload.themeMode,
        version: updated.record.version,
        variableCount: compiled.variableCount,
        scheduled: dispatchMetadata.scheduled,
        webhookSignature,
        degraded,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F07_FEATURE_ID,
        contract: F07_CONTRACT_ID,
        record: updated.record,
        themeCss: compiled.css,
        cssVariables: compiled.cssVariables,
        dispatchMetadata,
        webhookSignature,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  // POST create with strict Idempotency-Key deduplication & 409 mismatch detection
  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f07-${sha256Canonical({ tenantId: auth.principal.tenantId, payloadHash }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    F07_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingMeta = existing.extraMetaJson as
      | {
          payloadHash?: string;
          css?: string;
          cssVariables?: Readonly<Record<string, string>>;
          dispatchMetadata?: DispatchBackoffMetadata;
          webhookSignature?: string;
        }
      | undefined;
    if (existingMeta?.payloadHash && existingMeta.payloadHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key was already used with a different brand theme payload.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F07_FEATURE_ID,
        contract: F07_CONTRACT_ID,
        idempotentReplay: true,
        record: existing,
        themeCss: existingMeta?.css ?? compiled.css,
        cssVariables: existingMeta?.cssVariables ?? compiled.cssVariables,
        dispatchMetadata: existingMeta?.dispatchMetadata ?? dispatchMetadata,
        webhookSignature: existingMeta?.webhookSignature ?? null,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = payload.id ?? `f07_${randomUUID()}`;
  const auditChecksum = await appendF07Audit(
    deps,
    auth.principal,
    "CREATE_BRAND_THEME",
    payloadHash
  );
  const webhookSignature = signThemeWebhookEnvelope(
    {
      tenantId: auth.principal.tenantId,
      recordId,
      brandSlug: payload.brandSlug.toLowerCase(),
      themeMode: payload.themeMode,
      auditChecksum,
    },
    deps.encryptionSecret
  );
  const created = await deps.repository.createRecord(F07_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: recordStatus,
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      selector: compiled.selector,
      css: compiled.css,
      cssVariables: compiled.cssVariables,
      variableCount: compiled.variableCount,
      overrideCount: compiled.overrideCount,
      dispatchMetadata,
      webhookSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F07_EVENT_TYPE,
    source: F07_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      brandSlug: payload.brandSlug.toLowerCase(),
      themeMode: payload.themeMode,
      version: created.version,
      variableCount: compiled.variableCount,
      scheduled: dispatchMetadata.scheduled,
      webhookSignature,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "theme.validated",
        data: {
          brandSlug: payload.brandSlug.toLowerCase(),
          themeMode: payload.themeMode,
          variableCount: compiled.variableCount,
        },
      },
      {
        id: randomUUID(),
        event: "theme.compiled",
        data: {
          recordId: created.id,
          selector: compiled.selector,
          cssBytes: compiled.css.length,
          degraded,
        },
      },
      {
        id: randomUUID(),
        event: "theme.dispatched",
        data: {
          eventId: event.id,
          status: recordStatus,
          webhookSignature,
          dispatchMetadata,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F07_FEATURE_ID,
      contract: F07_CONTRACT_ID,
      record: created,
      themeCss: compiled.css,
      cssVariables: compiled.cssVariables,
      dispatchMetadata,
      webhookSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

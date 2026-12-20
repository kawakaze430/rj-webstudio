import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { gzipSync } from "node:zlib";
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
import type { Batch7RuntimeDeps } from "./runtime-composition.server";

export const F33_FEATURE_ID = "R05-F33" as const;
export const F33_CONTRACT_ID = "internal.core.v1" as const;
export const F33_MODEL_KEY = "r05I18nOverrideBundlesF33" as const;
export const F33_EVENT_TYPE =
  "com.atelier.r05.full_i18n_rtl_regional_compliance_pack.v1" as const;
export const F33_ROUTE_SOURCE = "/api/v2/i18n-pack" as const;
export const F33_MAX_GZIP_BYTES = 15_360;

const RTL_PRIMARY_LANGUAGE_TAGS: ReadonlySet<string> = new Set([
  "ar",
  "he",
  "fa",
  "ur",
]);

const UNSAFE_XSS_PATTERNS: readonly string[] = [
  "<script",
  "javascript:",
  "onerror=",
];

export const f33I18nRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  locale: z.string().min(2).max(16),
  complianceRegimes: z
    .array(z.enum(["GDPR", "DPDP", "CCPA", "LGPD"]))
    .default(["GDPR"]),
  messages: z
    .record(z.string(), z.string())
    .refine((value) => Object.keys(value).length >= 1, {
      message: "messages must contain at least 1 key.",
    }),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F33I18nRequest = z.infer<typeof f33I18nRequestSchema>;

export interface CompiledI18nLocaleBundle {
  readonly tenantId: string;
  readonly locale: string;
  readonly direction: "rtl" | "ltr";
  readonly complianceRegimes: readonly ("GDPR" | "DPDP" | "CCPA" | "LGPD")[];
  readonly messageCount: number;
  readonly rawBytes: number;
  readonly gzipBytes: number;
  readonly slaWithinBudget: boolean;
  readonly bundleChecksum: string;
  readonly compileMs: number;
}

const hasUnbalancedBraces = (value: string): boolean => {
  let depth = 0;
  for (let index = 0; index < value.length; index += 1) {
    const ch = value.charAt(index);
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth < 0) {
        return true;
      }
    }
  }
  return depth !== 0;
};

export const detectInvalidIcuMessages = (
  messages: Readonly<Record<string, string>>
): readonly string[] => {
  const invalidKeys: string[] = [];
  for (const [key, value] of Object.entries(messages)) {
    const lower = value.toLowerCase();
    const hasUnsafeXss = UNSAFE_XSS_PATTERNS.some((pattern) =>
      lower.includes(pattern)
    );
    if (hasUnbalancedBraces(value) || hasUnsafeXss) {
      invalidKeys.push(key);
    }
  }
  return invalidKeys;
};

export const resolveLocaleDirection = (locale: string): "rtl" | "ltr" => {
  const primaryTag = locale.trim().split(/[-_]/)[0]?.toLowerCase() ?? "";
  return RTL_PRIMARY_LANGUAGE_TAGS.has(primaryTag) ? "rtl" : "ltr";
};

export const compileI18nLocaleBundle = (
  tenantId: string,
  input: F33I18nRequest
): CompiledI18nLocaleBundle => {
  const startMs = performance.now();
  const serializedBuffer = Buffer.from(JSON.stringify(input.messages), "utf8");
  const rawBytes = serializedBuffer.byteLength;
  const gzipBytes = gzipSync(serializedBuffer).byteLength;
  const direction = resolveLocaleDirection(input.locale);
  const messageCount = Object.keys(input.messages).length;

  const bundleChecksum = sha256Canonical({
    tenantId,
    locale: input.locale,
    direction,
    complianceRegimes: input.complianceRegimes,
    messages: input.messages,
    rawBytes,
    gzipBytes,
  });

  const compileMs = measureServerMs(startMs);
  return {
    tenantId,
    locale: input.locale,
    direction,
    complianceRegimes: input.complianceRegimes,
    messageCount,
    rawBytes,
    gzipBytes,
    slaWithinBudget: gzipBytes < F33_MAX_GZIP_BYTES,
    bundleChecksum,
    compileMs,
  };
};

export const signLocaleBundle = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyLocaleBundle = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF33Audit = async (
  deps: Batch7RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F33_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF33Loader = async (
  request: Request,
  deps: Batch7RuntimeDeps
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
          message: "Rate limit exceeded for R05-F33.",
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
          F33_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F33_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "i18n override bundle not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F33_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "i18n_bundle.snapshot",
        data: {
          featureId: F33_FEATURE_ID,
          contract: F33_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "i18n_bundle.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F33_FEATURE_ID,
      contract: F33_CONTRACT_ID,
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

export const handleF33Action = async (
  request: Request,
  deps: Batch7RuntimeDeps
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
          message: "Rate limit exceeded for R05-F33.",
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
      F33_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF33Audit(
      deps,
      auth.principal,
      "DELETE_I18N_BUNDLE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F33_FEATURE_ID,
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

  const parsed = f33I18nRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid i18n pack request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const invalidKeys = detectInvalidIcuMessages(payload.messages);
  if (invalidKeys.length > 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_ICU_MESSAGE",
          message: "Unbalanced ICU braces or unsafe XSS pattern detected.",
          invalidKeys,
        },
      },
      400
    );
  }

  const compiledBundle = compileI18nLocaleBundle(
    auth.principal.tenantId,
    payload
  );
  const payloadHash = sha256Canonical({
    locale: payload.locale,
    complianceRegimes: payload.complianceRegimes,
    messages: payload.messages,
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

  const bundleSignature = signLocaleBundle(compiledBundle, deps.signingSecret);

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
    const auditChecksum = await appendF33Audit(
      deps,
      auth.principal,
      "UPDATE_I18N_BUNDLE",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F33_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, compiledBundle, bundleSignature },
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
                ? "R05-F33 record not found for tenant."
                : "Optimistic lock conflict on R05-F33 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F33_FEATURE_ID,
        contract: F33_CONTRACT_ID,
        record: updated.record,
        compiledBundle,
        bundleSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F33_MODEL_KEY,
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
        featureId: F33_FEATURE_ID,
        contract: F33_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF33Audit(
    deps,
    auth.principal,
    "CREATE_I18N_BUNDLE",
    payloadHash
  );
  const created = await deps.repository.createRecord(F33_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, compiledBundle, bundleSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F33_EVENT_TYPE,
    source: F33_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      locale: compiledBundle.locale,
      direction: compiledBundle.direction,
      complianceRegimes: compiledBundle.complianceRegimes,
      messageCount: compiledBundle.messageCount,
      gzipBytes: compiledBundle.gzipBytes,
      slaWithinBudget: compiledBundle.slaWithinBudget,
      bundleChecksum: compiledBundle.bundleChecksum,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "i18n_bundle.compiled",
        data: {
          recordId: created.id,
          locale: compiledBundle.locale,
          direction: compiledBundle.direction,
          gzipBytes: compiledBundle.gzipBytes,
          slaWithinBudget: compiledBundle.slaWithinBudget,
          bundleChecksum: compiledBundle.bundleChecksum,
        },
      },
      {
        id: randomUUID(),
        event: "i18n_bundle.completed",
        data: { eventId: event.id, bundleSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F33_FEATURE_ID,
      contract: F33_CONTRACT_ID,
      record: created,
      compiledBundle,
      bundleSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

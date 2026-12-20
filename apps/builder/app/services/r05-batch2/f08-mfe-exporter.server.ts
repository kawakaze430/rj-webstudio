import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch2StateRecord } from "./prisma-repositories.server";
import type { Batch2RuntimeDeps } from "./runtime-composition.server";

const MODEL_KEY = "r05CoreF08State" as const;
const FEATURE_ID = "R05-F08" as const;
const OWN13_CONTRACT_TAG =
  "contracts.design.tokens.dtcg.v1+contracts.ast.tagger.v1" as const;
const EVENT_TYPE =
  "com.atelier.r05.embeddable_micro_frontend_exporter.v1" as const;
const EVENT_SOURCE = "/api/v2/mfe-exporter" as const;
const MAX_CPU_QUOTA_MS = 500;
const MAX_MEMORY_LIMIT_MB = 256;

const isHttpsUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
};

export const mfeTargetFormatSchema = z.enum([
  "web-component",
  "esm",
  "iframe-sandbox",
  "wasm-widget",
]);

const mfeAbiVersionSchema = z.enum(["1.0", "1.1"]);

const bundleSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(
    /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/,
    "bundleSlug must start with an alphanumeric character and contain only letters, digits, dots, underscores, or hyphens."
  );

const allowedOriginsSchema = z
  .array(
    z.string().trim().refine(isHttpsUrl, {
      message: "Each allowedOrigin must be a valid https:// URL.",
    })
  )
  .min(1)
  .max(32);

const capabilitiesSchema = z.array(z.string().trim().min(1).max(64)).max(32);

export const mfeExportInputSchema = z.object({
  bundleSlug: bundleSlugSchema,
  targetFormat: mfeTargetFormatSchema,
  allowedOrigins: allowedOriginsSchema,
  cpuQuotaMs: z.number().int().min(1).max(MAX_CPU_QUOTA_MS),
  memoryLimitMb: z.number().int().min(16).max(MAX_MEMORY_LIMIT_MB),
  capabilities: capabilitiesSchema.default([]),
  abiVersion: mfeAbiVersionSchema.default("1.0"),
  entryCode: z.string().min(1).max(65_536),
  expectedVersion: z.number().int().min(1).optional(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
});

export type MfeExportInput = z.infer<typeof mfeExportInputSchema>;

const mfePatchInputSchema = z.object({
  id: z.string().trim().min(1).optional(),
  bundleSlug: bundleSlugSchema.optional(),
  targetFormat: mfeTargetFormatSchema.optional(),
  allowedOrigins: allowedOriginsSchema.optional(),
  cpuQuotaMs: z.number().int().min(1).max(MAX_CPU_QUOTA_MS).optional(),
  memoryLimitMb: z.number().int().min(16).max(MAX_MEMORY_LIMIT_MB).optional(),
  capabilities: capabilitiesSchema.optional(),
  abiVersion: mfeAbiVersionSchema.optional(),
  entryCode: z.string().min(1).max(65_536).optional(),
  expectedVersion: z.number().int().min(1).optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

const UNSAFE_CODE_PATTERNS: readonly {
  readonly label: string;
  readonly regex: RegExp;
}[] = [
  { label: "eval(", regex: /\beval\s*\(/i },
  { label: "Function(", regex: /\bFunction\s*\(/ },
  { label: "javascript:", regex: /javascript\s*:/i },
];

export const detectUnsafeEntryCode = (entryCode: string): readonly string[] => {
  const matched: string[] = [];
  for (const rule of UNSAFE_CODE_PATTERNS) {
    if (rule.regex.test(entryCode)) {
      matched.push(rule.label);
    }
  }
  return matched;
};

export interface CapabilityManifestCore {
  readonly schemaVersion: "1.0";
  readonly featureId: typeof FEATURE_ID;
  readonly bundleSlug: string;
  readonly targetFormat: MfeExportInput["targetFormat"];
  readonly allowedOrigins: readonly string[];
  readonly capabilities: readonly string[];
  readonly sandboxPolicy: {
    readonly cpuQuotaMs: number;
    readonly memoryLimitMb: number;
    readonly isolatedContext: true;
    readonly allowEval: false;
  };
  readonly entrySizeBytes: number;
  readonly integrity: `sha256-${string}`;
}

export interface SignedCapabilityManifest {
  readonly manifest: CapabilityManifestCore;
  readonly integrity: `sha256-${string}`;
  readonly manifestDigest: string;
  readonly hmacSignature: string;
  readonly signatureAlgorithm: "HMAC-SHA256";
}

export interface MfeIsolateScheduleResult {
  readonly isolateId: string;
  readonly abiVersion: "1.0" | "1.1";
  readonly coldStartMs: number;
  readonly cpuQuotaMs: number;
  readonly memoryLimitMb: number;
  readonly quotaEnforcedWithinMs: number;
  readonly crashIsolated: true;
  readonly capabilities: readonly string[];
}

export class MfeIsolateQuotaError extends Error {
  readonly code: "ISOLATE_QUOTA_EXCEEDED";
  readonly cpuQuotaMs: number;
  readonly memoryLimitMb: number;

  constructor(message: string, cpuQuotaMs: number, memoryLimitMb: number) {
    super(message);
    this.name = "MfeIsolateQuotaError";
    this.code = "ISOLATE_QUOTA_EXCEEDED";
    this.cpuQuotaMs = cpuQuotaMs;
    this.memoryLimitMb = memoryLimitMb;
  }
}

interface StoredF08Payload {
  readonly input: {
    readonly bundleSlug: string;
    readonly targetFormat: MfeExportInput["targetFormat"];
    readonly allowedOrigins: readonly string[];
    readonly cpuQuotaMs: number;
    readonly memoryLimitMb: number;
    readonly capabilities: readonly string[];
    readonly abiVersion: "1.0" | "1.1";
    readonly entryCode: string;
  };
  readonly signedManifest: SignedCapabilityManifest;
}

const normalizeUniqueSorted = (values: readonly string[]): readonly string[] =>
  [...new Set(values.map((v) => v.trim()))].sort((a, b) => a.localeCompare(b));

export const scheduleMfeIsolate = (params: {
  readonly bundleSlug: string;
  readonly cpuQuotaMs: number;
  readonly memoryLimitMb: number;
  readonly capabilities: readonly string[];
  readonly abiVersion?: "1.0" | "1.1";
}): MfeIsolateScheduleResult => {
  const coldStartBegin = performance.now();
  const abiVersion: "1.0" | "1.1" = params.abiVersion ?? "1.0";

  const quotaCheckBegin = performance.now();
  if (
    !Number.isFinite(params.cpuQuotaMs) ||
    params.cpuQuotaMs < 1 ||
    params.cpuQuotaMs > MAX_CPU_QUOTA_MS
  ) {
    throw new MfeIsolateQuotaError(
      `Isolate cpuQuotaMs (${params.cpuQuotaMs}) must be between 1 and ${MAX_CPU_QUOTA_MS}.`,
      params.cpuQuotaMs,
      params.memoryLimitMb
    );
  }
  if (
    !Number.isFinite(params.memoryLimitMb) ||
    params.memoryLimitMb < 16 ||
    params.memoryLimitMb > MAX_MEMORY_LIMIT_MB
  ) {
    throw new MfeIsolateQuotaError(
      `Isolate memoryLimitMb (${params.memoryLimitMb}) must be between 16 and ${MAX_MEMORY_LIMIT_MB}.`,
      params.cpuQuotaMs,
      params.memoryLimitMb
    );
  }
  const quotaEnforcedWithinMs = Number(
    Math.max(0.001, performance.now() - quotaCheckBegin).toFixed(3)
  );

  const normalizedCapabilities = normalizeUniqueSorted(params.capabilities);
  const isolateSeed = `${params.bundleSlug}:${abiVersion}:${params.cpuQuotaMs}:${params.memoryLimitMb}:${randomUUID()}`;
  const isolateId = `iso_${createHash("sha256")
    .update(isolateSeed, "utf8")
    .digest("hex")
    .slice(0, 16)}`;
  const coldStartMs = Number(
    Math.max(0.001, performance.now() - coldStartBegin).toFixed(3)
  );

  return {
    isolateId,
    abiVersion,
    coldStartMs,
    cpuQuotaMs: params.cpuQuotaMs,
    memoryLimitMb: params.memoryLimitMb,
    quotaEnforcedWithinMs,
    crashIsolated: true,
    capabilities: normalizedCapabilities,
  };
};

export const buildDeterministicCapabilityManifest = (
  input: Pick<
    MfeExportInput,
    | "bundleSlug"
    | "targetFormat"
    | "allowedOrigins"
    | "cpuQuotaMs"
    | "memoryLimitMb"
    | "capabilities"
    | "entryCode"
  >,
  encryptionSecret: string
): SignedCapabilityManifest => {
  const normalizedOrigins = normalizeUniqueSorted(
    input.allowedOrigins.map((origin) => new URL(origin).origin)
  );
  const normalizedCapabilities = normalizeUniqueSorted(input.capabilities);
  const entrySha256Base64 = createHash("sha256")
    .update(input.entryCode, "utf8")
    .digest("base64");
  const integrity: `sha256-${string}` = `sha256-${entrySha256Base64}`;

  const manifest: CapabilityManifestCore = {
    schemaVersion: "1.0",
    featureId: FEATURE_ID,
    bundleSlug: input.bundleSlug,
    targetFormat: input.targetFormat,
    allowedOrigins: normalizedOrigins,
    capabilities: normalizedCapabilities,
    sandboxPolicy: {
      cpuQuotaMs: input.cpuQuotaMs,
      memoryLimitMb: input.memoryLimitMb,
      isolatedContext: true,
      allowEval: false,
    },
    entrySizeBytes: Buffer.byteLength(input.entryCode, "utf8"),
    integrity,
  };

  const manifestDigest = sha256Canonical(manifest);
  const hmacSignature = hmacSha256Hex(manifestDigest, encryptionSecret);

  return {
    manifest,
    integrity,
    manifestDigest,
    hmacSignature,
    signatureAlgorithm: "HMAC-SHA256",
  };
};

const extractRequestHash = (record: Batch2StateRecord): string | null => {
  if (!record.extraMetaJson || typeof record.extraMetaJson !== "object") {
    return null;
  }
  const meta = record.extraMetaJson as Record<string, unknown>;
  return typeof meta.requestHash === "string" ? meta.requestHash : null;
};

const extractStoredIsolateSchedule = (
  record: Batch2StateRecord
): MfeIsolateScheduleResult | null => {
  if (!record.extraMetaJson || typeof record.extraMetaJson !== "object") {
    return null;
  }
  const meta = record.extraMetaJson as Record<string, unknown>;
  if (!meta.isolateSchedule || typeof meta.isolateSchedule !== "object") {
    return null;
  }
  return meta.isolateSchedule as MfeIsolateScheduleResult;
};

const extractStoredInput = (
  record: Batch2StateRecord
): StoredF08Payload["input"] | null => {
  if (!record.payloadJson || typeof record.payloadJson !== "object") {
    return null;
  }
  const payload = record.payloadJson as Record<string, unknown>;
  if (!payload.input || typeof payload.input !== "object") {
    return null;
  }
  const parsed = mfeExportInputSchema.safeParse(payload.input);
  if (!parsed.success) {
    return null;
  }
  return {
    bundleSlug: parsed.data.bundleSlug,
    targetFormat: parsed.data.targetFormat,
    allowedOrigins: parsed.data.allowedOrigins,
    cpuQuotaMs: parsed.data.cpuQuotaMs,
    memoryLimitMb: parsed.data.memoryLimitMb,
    capabilities: parsed.data.capabilities,
    abiVersion: parsed.data.abiVersion,
    entryCode: parsed.data.entryCode,
  };
};

const stripUndefinedEntries = (
  obj: Record<string, unknown>
): Record<string, unknown> => {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result;
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {
        ok: false,
        response: buildNoStoreJsonResponse(
          {
            error: {
              code: "INVALID_JSON",
              message: "Request body must be a JSON object.",
            },
            meta: {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
            },
          },
          400
        ),
      };
    }
    return { ok: true, data: raw as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Malformed JSON request body.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
          },
        },
        400
      ),
    };
  }
};

const parseOptionalJsonBody = async (
  request: Request
): Promise<Record<string, unknown>> => {
  try {
    const text = await request.text();
    if (text.trim().length === 0) {
      return {};
    }
    const raw: unknown = JSON.parse(text);
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Record<string, unknown>;
    }
    return {};
  } catch {
    return {};
  }
};

const resolveExpectedVersion = (
  request: Request,
  bodyVersion: number | undefined
): number | null => {
  if (
    typeof bodyVersion === "number" &&
    Number.isInteger(bodyVersion) &&
    bodyVersion >= 1
  ) {
    return bodyVersion;
  }
  const ifMatch = request.headers.get("if-match")?.trim();
  if (!ifMatch) {
    return null;
  }
  const cleaned = ifMatch.replace(/^W\//i, "").replace(/^"|"$/g, "");
  const parsed = Number.parseInt(cleaned, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return null;
  }
  return parsed;
};

const computeInputHash = (
  input: Pick<
    MfeExportInput,
    | "bundleSlug"
    | "targetFormat"
    | "allowedOrigins"
    | "cpuQuotaMs"
    | "memoryLimitMb"
    | "capabilities"
    | "abiVersion"
    | "entryCode"
  >
): string =>
  sha256Canonical({
    bundleSlug: input.bundleSlug,
    targetFormat: input.targetFormat,
    allowedOrigins: input.allowedOrigins,
    cpuQuotaMs: input.cpuQuotaMs,
    memoryLimitMb: input.memoryLimitMb,
    capabilities: input.capabilities,
    abiVersion: input.abiVersion,
    entryCode: input.entryCode,
  });

export const handleF08Loader = async (
  request: Request,
  deps: Batch2RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const { principal } = auth;

  const rateLimit = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateLimit.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Tenant rate limit exceeded for micro-frontend exporter.",
        },
        meta: {
          featureId: FEATURE_ID,
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          remaining: rateLimit.remaining,
          serverMs: measureServerMs(startedAt),
        },
      },
      429
    );
  }

  const url = new URL(request.url);
  const recordId = url.searchParams.get("id")?.trim() ?? "";
  const rawLimit = url.searchParams.get("limit")?.trim() ?? "50";
  const parsedLimit = Number.parseInt(rawLimit, 10);
  const limit = Number.isNaN(parsedLimit)
    ? 50
    : Math.min(100, Math.max(1, parsedLimit));
  const wantsSse =
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept") ?? "").includes("text/event-stream");

  if (recordId.length > 0) {
    const record = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Micro-frontend export '${recordId}' not found.`,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        404
      );
    }

    if (wantsSse) {
      return createSseProgressResponse([
        {
          id: `${record.id}:1`,
          event: "export.snapshot",
          data: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            record,
            tenantId: principal.tenantId,
          },
        },
        {
          id: `${record.id}:2`,
          event: "export.complete",
          data: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            id: record.id,
            version: record.version,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        record,
        meta: {
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          actorId: principal.actorId,
          serverMs: measureServerMs(startedAt),
        },
      },
      200
    );
  }

  const [records, ledger] = await Promise.all([
    deps.repository.listByTenant(MODEL_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(principal.tenantId, FEATURE_ID, limit),
  ]);

  if (wantsSse) {
    return createSseProgressResponse([
      {
        id: `${principal.tenantId}:init`,
        event: "export.list.start",
        data: {
          featureId: FEATURE_ID,
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          count: records.length,
        },
      },
      {
        id: `${principal.tenantId}:snapshot`,
        event: "export.list.snapshot",
        data: {
          featureId: FEATURE_ID,
          contract: OWN13_CONTRACT_TAG,
          items: records,
          records,
          ledgerCount: ledger.length,
        },
      },
      {
        id: `${principal.tenantId}:done`,
        event: "export.list.complete",
        data: {
          featureId: FEATURE_ID,
          contract: OWN13_CONTRACT_TAG,
          serverMs: measureServerMs(startedAt),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contract: OWN13_CONTRACT_TAG,
      items: records,
      records,
      ledger,
      meta: {
        contract: OWN13_CONTRACT_TAG,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        count: records.length,
        ledgerCount: ledger.length,
        serverMs: measureServerMs(startedAt),
      },
    },
    200
  );
};

export const handleF08Action = async (
  request: Request,
  deps: Batch2RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const { principal } = auth;

  const rateLimit = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rateLimit.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Tenant rate limit exceeded for micro-frontend exporter.",
        },
        meta: {
          featureId: FEATURE_ID,
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          remaining: rateLimit.remaining,
          serverMs: measureServerMs(startedAt),
        },
      },
      429
    );
  }

  const method = request.method.toUpperCase();
  const url = new URL(request.url);
  const traceparent = request.headers.get("traceparent") ?? undefined;

  if (method === "POST") {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const parsed = mfeExportInputSchema.safeParse(bodyResult.data);
    if (!parsed.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid micro-frontend export payload.",
            issues: parsed.error.issues,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const input = parsed.data;
    const unsafePatterns = detectUnsafeEntryCode(input.entryCode);
    if (unsafePatterns.length > 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "UNSAFE_ENTRY_CODE",
            message:
              "entryCode contains prohibited dynamic execution or unsafe URI patterns.",
            matchedPatterns: unsafePatterns,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const rawIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      "";
    const idempotencyKey =
      rawIdempotencyKey.length > 0 ? rawIdempotencyKey : randomUUID();
    const requestHash = computeInputHash(input);

    if (rawIdempotencyKey.length > 0) {
      const existing = await deps.repository.findByIdempotencyKey(
        MODEL_KEY,
        principal.tenantId,
        idempotencyKey
      );
      if (existing) {
        const existingHash = extractRequestHash(existing);
        if (existingHash === requestHash) {
          const replaySchedule = extractStoredIsolateSchedule(existing);
          const replayEvent = buildCloudEvent({
            type: EVENT_TYPE,
            source: EVENT_SOURCE,
            subject: `${principal.tenantId}/${existing.id}`,
            traceparent,
            data: {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
              action: "EXPORT_IDEMPOTENT_REPLAY",
              recordId: existing.id,
              version: existing.version,
              bundleSlug: input.bundleSlug,
            },
          });
          return buildNoStoreJsonResponse(
            {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
              idempotentReplay: true,
              record: existing,
              ...(replaySchedule ? { isolateSchedule: replaySchedule } : {}),
              cloudEvent: replayEvent,
              meta: {
                contract: OWN13_CONTRACT_TAG,
                tenantId: principal.tenantId,
                actorId: principal.actorId,
                idempotencyKey,
                serverMs: measureServerMs(startedAt),
              },
            },
            200
          );
        }
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different export payload.",
            },
            meta: {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
              tenantId: principal.tenantId,
              idempotencyKey,
              serverMs: measureServerMs(startedAt),
            },
          },
          409
        );
      }
    }

    if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CIRCUIT_BREAKER_OPEN",
            message:
              "Micro-frontend export circuit breaker is open for this tenant.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            circuitOpen: true,
            serverMs: measureServerMs(startedAt),
          },
        },
        503
      );
    }

    if (input.simulateUpstreamFailure) {
      const opened = deps.circuitBreaker.recordFailure(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          error: {
            code: opened ? "CIRCUIT_BREAKER_OPEN" : "UPSTREAM_EXPORT_FAILURE",
            message: opened
              ? "Upstream bundler failure threshold reached; tenant circuit breaker is now open."
              : "Simulated upstream bundler failure during micro-frontend export.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            circuitOpen: opened,
            serverMs: measureServerMs(startedAt),
          },
        },
        503
      );
    }

    const signedManifest = buildDeterministicCapabilityManifest(
      input,
      deps.encryptionSecret
    );
    const isolateSchedule = scheduleMfeIsolate({
      bundleSlug: input.bundleSlug,
      cpuQuotaMs: input.cpuQuotaMs,
      memoryLimitMb: input.memoryLimitMb,
      capabilities: signedManifest.manifest.capabilities,
      abiVersion: input.abiVersion,
    });
    const recordId = randomUUID();
    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      featureId: FEATURE_ID,
      action: "EXPORT_CREATE",
      recordId,
      manifestDigest: signedManifest.manifestDigest,
      hmacSignature: signedManifest.hmacSignature,
    });

    const storedPayload: StoredF08Payload = {
      input: {
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        allowedOrigins: input.allowedOrigins,
        cpuQuotaMs: input.cpuQuotaMs,
        memoryLimitMb: input.memoryLimitMb,
        capabilities: input.capabilities,
        abiVersion: input.abiVersion,
        entryCode: input.entryCode,
      },
      signedManifest,
    };

    const created = await deps.repository.createRecord(MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status: "EXPORTED",
      payloadJson: storedPayload,
      auditChecksum,
      degraded: false,
      extraMetaJson: {
        requestHash,
        contract: OWN13_CONTRACT_TAG,
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        abiVersion: input.abiVersion,
        integrity: signedManifest.integrity,
        hmacSignature: signedManifest.hmacSignature,
        isolateSchedule,
      },
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "EXPORT_CREATE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    deps.circuitBreaker.recordSuccess(principal.tenantId);

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${created.id}`,
      traceparent,
      data: {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        action: "EXPORT_CREATE",
        recordId: created.id,
        version: created.version,
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        integrity: signedManifest.integrity,
        hmacSignature: signedManifest.hmacSignature,
      },
    });

    if (input.streamSse) {
      return createSseProgressResponse([
        {
          id: `${created.id}:1`,
          event: "export.validated",
          data: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            bundleSlug: input.bundleSlug,
            targetFormat: input.targetFormat,
          },
        },
        {
          id: `${created.id}:2`,
          event: "export.manifest_signed",
          data: {
            integrity: signedManifest.integrity,
            manifestDigest: signedManifest.manifestDigest,
            hmacSignature: signedManifest.hmacSignature,
          },
        },
        {
          id: `${created.id}:3`,
          event: "export.completed",
          data: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            record: created,
            manifest: signedManifest,
            isolateSchedule,
            cloudEvent,
            ledgerEntry,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        record: created,
        manifest: signedManifest,
        isolateSchedule,
        cloudEvent,
        ledgerEntry,
        meta: {
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          actorId: principal.actorId,
          idempotencyKey,
          serverMs: measureServerMs(startedAt),
        },
      },
      201
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const bodyResult = await parseJsonBody(request);
    if (!bodyResult.ok) {
      return bodyResult.response;
    }

    const bodyObj = bodyResult.data;
    const rawId =
      (typeof bodyObj.id === "string" ? bodyObj.id.trim() : "") ||
      (url.searchParams.get("id")?.trim() ?? "");
    if (rawId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message:
              "Record id is required in request body or ?id= query param.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      rawId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Micro-frontend export '${rawId}' not found.`,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        404
      );
    }

    let mergedCandidate: unknown = bodyObj;
    let bodyExpectedVersion: number | undefined;

    if (method === "PATCH") {
      const patchParsed = mfePatchInputSchema.safeParse(bodyObj);
      if (!patchParsed.success) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Invalid micro-frontend patch payload.",
              issues: patchParsed.error.issues,
            },
            meta: {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
              tenantId: principal.tenantId,
              serverMs: measureServerMs(startedAt),
            },
          },
          400
        );
      }
      bodyExpectedVersion = patchParsed.data.expectedVersion;
      const previousInput = extractStoredInput(existing);
      if (!previousInput) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "CORRUPT_STATE",
              message: "Existing export state cannot be merged for PATCH.",
            },
            meta: {
              featureId: FEATURE_ID,
              contract: OWN13_CONTRACT_TAG,
              tenantId: principal.tenantId,
              serverMs: measureServerMs(startedAt),
            },
          },
          500
        );
      }
      mergedCandidate = {
        ...previousInput,
        ...stripUndefinedEntries(patchParsed.data as Record<string, unknown>),
      };
    } else if (typeof bodyObj.expectedVersion === "number") {
      bodyExpectedVersion = bodyObj.expectedVersion;
    }

    const expectedVersion = resolveExpectedVersion(
      request,
      bodyExpectedVersion
    );
    if (expectedVersion === null) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_EXPECTED_VERSION",
            message:
              "expectedVersion (body) or If-Match header is required for optimistic locking.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const validated = mfeExportInputSchema.safeParse(mergedCandidate);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid micro-frontend export update payload.",
            issues: validated.error.issues,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const input = validated.data;
    const unsafePatterns = detectUnsafeEntryCode(input.entryCode);
    if (unsafePatterns.length > 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "UNSAFE_ENTRY_CODE",
            message:
              "entryCode contains prohibited dynamic execution or unsafe URI patterns.",
            matchedPatterns: unsafePatterns,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    if (existing.version !== expectedVersion) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: `Optimistic lock conflict: expected version ${expectedVersion}, actual version ${existing.version}.`,
            expectedVersion,
            currentVersion: existing.version,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        409
      );
    }

    const signedManifest = buildDeterministicCapabilityManifest(
      input,
      deps.encryptionSecret
    );
    const isolateSchedule = scheduleMfeIsolate({
      bundleSlug: input.bundleSlug,
      cpuQuotaMs: input.cpuQuotaMs,
      memoryLimitMb: input.memoryLimitMb,
      capabilities: signedManifest.manifest.capabilities,
      abiVersion: input.abiVersion,
    });
    const requestHash = computeInputHash(input);
    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      featureId: FEATURE_ID,
      action: "EXPORT_UPDATE",
      recordId: existing.id,
      expectedVersion,
      manifestDigest: signedManifest.manifestDigest,
      hmacSignature: signedManifest.hmacSignature,
    });

    const storedPayload: StoredF08Payload = {
      input: {
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        allowedOrigins: input.allowedOrigins,
        cpuQuotaMs: input.cpuQuotaMs,
        memoryLimitMb: input.memoryLimitMb,
        capabilities: input.capabilities,
        abiVersion: input.abiVersion,
        entryCode: input.entryCode,
      },
      signedManifest,
    };

    const updateResult = await deps.repository.updateOptimistic(MODEL_KEY, {
      id: existing.id,
      tenantId: principal.tenantId,
      expectedVersion,
      status: "EXPORTED",
      payloadJson: storedPayload,
      auditChecksum,
      degraded: false,
      extraMetaJson: {
        requestHash,
        contract: OWN13_CONTRACT_TAG,
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        abiVersion: input.abiVersion,
        integrity: signedManifest.integrity,
        hmacSignature: signedManifest.hmacSignature,
        isolateSchedule,
      },
    });

    if (!updateResult.updated || !updateResult.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: `Optimistic lock conflict while updating '${existing.id}'.`,
            expectedVersion,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        409
      );
    }

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "EXPORT_UPDATE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${updateResult.record.id}`,
      traceparent,
      data: {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        action: "EXPORT_UPDATE",
        recordId: updateResult.record.id,
        version: updateResult.record.version,
        bundleSlug: input.bundleSlug,
        targetFormat: input.targetFormat,
        integrity: signedManifest.integrity,
        hmacSignature: signedManifest.hmacSignature,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        record: updateResult.record,
        manifest: signedManifest,
        isolateSchedule,
        cloudEvent,
        ledgerEntry,
        meta: {
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          actorId: principal.actorId,
          serverMs: measureServerMs(startedAt),
        },
      },
      200
    );
  }

  if (method === "DELETE") {
    const optionalBody = await parseOptionalJsonBody(request);
    const rawId =
      (url.searchParams.get("id")?.trim() ?? "") ||
      (typeof optionalBody.id === "string" ? optionalBody.id.trim() : "");
    if (rawId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "Record id is required via ?id= query param or JSON body.",
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      rawId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Micro-frontend export '${rawId}' not found.`,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        404
      );
    }

    const deleted = await deps.repository.softDelete(
      MODEL_KEY,
      principal.tenantId,
      rawId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Micro-frontend export '${rawId}' was already deleted.`,
          },
          meta: {
            featureId: FEATURE_ID,
            contract: OWN13_CONTRACT_TAG,
            tenantId: principal.tenantId,
            serverMs: measureServerMs(startedAt),
          },
        },
        404
      );
    }

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      featureId: FEATURE_ID,
      action: "EXPORT_SOFT_DELETE",
      recordId: existing.id,
      previousAuditChecksum: existing.auditChecksum,
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "EXPORT_SOFT_DELETE",
      costUnits: 0,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${existing.id}`,
      traceparent,
      data: {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        action: "EXPORT_SOFT_DELETE",
        recordId: existing.id,
        version: existing.version,
        ledgerPreserved: true,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        deleted: true,
        id: existing.id,
        ledgerPreserved: true,
        cloudEvent,
        ledgerEntry,
        meta: {
          contract: OWN13_CONTRACT_TAG,
          tenantId: principal.tenantId,
          actorId: principal.actorId,
          serverMs: measureServerMs(startedAt),
        },
      },
      200
    );
  }

  return buildNoStoreJsonResponse(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not supported on ${EVENT_SOURCE}.`,
      },
      meta: {
        featureId: FEATURE_ID,
        contract: OWN13_CONTRACT_TAG,
        tenantId: principal.tenantId,
        serverMs: measureServerMs(startedAt),
      },
    },
    405
  );
};

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import { dispatchSignedUpstream } from "../r05-upstream-adapter.server";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type AuthGuardDependencies,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaR05Batch1Repository,
} from "./prisma-repositories.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
  type TenantCircuitBreaker,
  type TenantRateLimiter,
  type CloudEventEnvelope,
  type SseProgressEvent,
} from "./resilience-and-crypto.server";

const FEATURE_KEY = "r05CoreF04State" as const;
const FEATURE_ID = "R05-F04" as const;
const CLOUD_EVENT_TYPE =
  "com.atelier.r05.headless_cms_graphql_binding.v1" as const;
const CLOUD_EVENT_SOURCE = "/api/v2/headless-cms" as const;

const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

export const f04FieldBindingSchema = z.object({
  fieldKey: z.string().trim().min(1).max(120),
  graphqlPath: z.string().trim().min(1).max(240),
  targetProp: z.string().trim().min(1).max(120),
  valueType: z
    .enum(["string", "number", "boolean", "date", "json", "rich_text"])
    .default("string"),
  required: z.boolean().default(false),
  patternHint: z.string().trim().max(240).optional(),
});

const bindingList = z
  .array(f04FieldBindingSchema)
  .min(1)
  .max(200)
  .refine((fields) => {
    const keys = new Set(fields.map((field) => field.fieldKey));
    const targets = new Set(fields.map((field) => field.targetProp));
    return keys.size === fields.length && targets.size === fields.length;
  });

export const f04HeadlessCmsSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  sourceName: z.string().trim().min(1).max(160),
  endpointUrl: z.string().trim().min(1).max(2048).refine(isHttpUrl, {
    message: "endpointUrl must be a valid http or https URL",
  }),
  graphqlQuery: z.string().trim().min(1).max(32_000),
  fieldBindings: bindingList,
  sourceDocument: z.string().min(1).max(200_000),
  expectedVersion: z.number().int().positive().optional(),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export const f04PatchHeadlessCmsSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  id: z.string().trim().min(1).max(128).optional(),
  expectedVersion: z.number().int().positive(),
  sourceName: z.string().trim().min(1).max(160).optional(),
  endpointUrl: z
    .string()
    .trim()
    .min(1)
    .max(2048)
    .refine(isHttpUrl, {
      message: "endpointUrl must be a valid http or https URL",
    })
    .optional(),
  graphqlQuery: z.string().trim().min(1).max(32_000).optional(),
  fieldBindings: bindingList.optional(),
  sourceDocument: z.string().min(1).max(200_000).optional(),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export type F04FieldBinding = z.infer<typeof f04FieldBindingSchema>;
export type F04HeadlessCmsInput = z.infer<typeof f04HeadlessCmsSchema>;
export type F04PatchHeadlessCmsInput = z.infer<
  typeof f04PatchHeadlessCmsSchema
>;

export interface F04SourceSpan {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly excerpt: string;
  readonly spanSha256: string;
}

export interface F04ExtractedField {
  readonly fieldKey: string;
  readonly graphqlPath: string;
  readonly targetProp: string;
  readonly valueType: F04FieldBinding["valueType"];
  readonly required: boolean;
  readonly found: boolean;
  readonly extractedValue: unknown;
  readonly confidence: number;
  readonly strategy:
    | "upstream_pool"
    | "json_path_exact"
    | "heuristic_kv"
    | "pattern_hint"
    | "fallback_missing";
  readonly sourceSpan: F04SourceSpan;
}

export interface F04GraphqlAnalysis {
  readonly operationType:
    | "query"
    | "mutation"
    | "subscription"
    | "fragment"
    | "unknown";
  readonly querySha256: string;
  readonly referencedSegments: readonly string[];
}

export interface F04ExtractionPayload {
  readonly sourceName: string;
  readonly endpointUrl: string;
  readonly graphqlQuery: string;
  readonly fieldBindings: readonly F04FieldBinding[];
  readonly sourceDocument: string;
  readonly graphqlAnalysis: F04GraphqlAnalysis;
  readonly extractedFields: readonly F04ExtractedField[];
  readonly overallConfidence: number;
  readonly documentSha256: string;
  readonly groundingRootSha256: string;
  readonly executionMode:
    | "hybrid_upstream_verified"
    | "hybrid_local_verified"
    | "local_deterministic_fallback";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly extractionDurationMs: number;
}

export interface F04UpstreamExtractionResult {
  readonly valuesByFieldKey: Readonly<Record<string, unknown>>;
  readonly confidenceByFieldKey?: Readonly<Record<string, number>>;
}

export interface F04CloudEventData {
  readonly featureId: typeof FEATURE_ID;
  readonly action: "CREATED" | "UPDATED" | "SOFT_DELETED";
  readonly recordId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly version: number;
  readonly degraded: boolean;
  readonly overallConfidence?: number;
  readonly groundingRootSha256?: string;
  readonly auditChecksum: string;
}

export interface F04HeadlessCmsDeps {
  readonly repo: PrismaR05Batch1Repository;
  readonly authDeps: AuthGuardDependencies;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly eventPublisher?: (
    event: CloudEventEnvelope<F04CloudEventData>
  ) => Promise<void> | void;
  readonly upstreamExtractor?: (
    input: F04HeadlessCmsInput
  ) => Promise<F04UpstreamExtractionResult>;
}

export interface F04HeadlessCmsHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly handlePatch: (request: Request) => Promise<Response>;
  readonly handleDelete: (request: Request) => Promise<Response>;
}

const clampConfidence = (value: number): number => {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const bounded = Math.min(1, Math.max(0, value));
  return Number(bounded.toFixed(4));
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const tryParseJsonDocument = (raw: string): unknown => {
  const trimmed = raw.trim();
  if (
    !(
      (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
      (trimmed.startsWith("[") && trimmed.endsWith("]"))
    )
  ) {
    return null;
  }
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return null;
  }
};

const resolvePathInJson = (
  root: unknown,
  graphqlPath: string
): { readonly found: boolean; readonly value: unknown } => {
  if (root === null || root === undefined) {
    return { found: false, value: undefined };
  }
  const rawSegments = graphqlPath
    .split(".")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  const attemptTraversal = (
    startNode: unknown,
    segments: readonly string[]
  ): { readonly found: boolean; readonly value: unknown } => {
    let cursor: unknown = startNode;
    for (const seg of segments) {
      const arrayMatch = /^([A-Za-z0-9_-]+)\[(\d+)\]$/.exec(seg);
      if (arrayMatch) {
        const key = arrayMatch[1];
        const idx = Number.parseInt(arrayMatch[2], 10);
        if (!isPlainRecord(cursor) || !Object.hasOwn(cursor, key)) {
          return { found: false, value: undefined };
        }
        const arr = cursor[key];
        if (!Array.isArray(arr) || idx < 0 || idx >= arr.length) {
          return { found: false, value: undefined };
        }
        cursor = arr[idx];
        continue;
      }
      if (Array.isArray(cursor)) {
        const idx = Number.parseInt(seg, 10);
        if (Number.isNaN(idx) || idx < 0 || idx >= cursor.length) {
          return { found: false, value: undefined };
        }
        cursor = cursor[idx];
        continue;
      }
      if (!isPlainRecord(cursor) || !Object.hasOwn(cursor, seg)) {
        return { found: false, value: undefined };
      }
      cursor = cursor[seg];
    }
    return { found: true, value: cursor };
  };

  const direct = attemptTraversal(root, rawSegments);
  if (direct.found) {
    return direct;
  }

  if (isPlainRecord(root) && "data" in root && rawSegments[0] !== "data") {
    return attemptTraversal(root.data, rawSegments);
  }
  if (
    isPlainRecord(root) &&
    rawSegments[0] === "data" &&
    rawSegments.length > 1
  ) {
    return attemptTraversal(root, rawSegments.slice(1));
  }

  return { found: false, value: undefined };
};

const coerceTypedValue = (
  raw: unknown,
  valueType: F04FieldBinding["valueType"]
): { readonly value: unknown; readonly exactTypeMatch: boolean } => {
  if (valueType === "json") {
    return {
      value: raw,
      exactTypeMatch: typeof raw === "object" && raw !== null,
    };
  }
  if (valueType === "boolean") {
    if (typeof raw === "boolean") {
      return { value: raw, exactTypeMatch: true };
    }
    if (typeof raw === "string") {
      const lower = raw.trim().toLowerCase();
      if (lower === "true") {
        return { value: true, exactTypeMatch: false };
      }
      if (lower === "false") {
        return { value: false, exactTypeMatch: false };
      }
    }
    return { value: raw, exactTypeMatch: false };
  }
  if (valueType === "number") {
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return { value: raw, exactTypeMatch: true };
    }
    if (typeof raw === "string" && raw.trim().length > 0) {
      const parsed = Number(raw.trim());
      if (Number.isFinite(parsed)) {
        return { value: parsed, exactTypeMatch: false };
      }
    }
    return { value: raw, exactTypeMatch: false };
  }
  if (valueType === "date") {
    if (typeof raw === "string" && !Number.isNaN(Date.parse(raw))) {
      return { value: raw.trim(), exactTypeMatch: true };
    }
    return { value: raw, exactTypeMatch: false };
  }
  if (typeof raw === "string") {
    return { value: raw, exactTypeMatch: true };
  }
  return {
    value: raw === null || raw === undefined ? "" : String(raw),
    exactTypeMatch: false,
  };
};

const locateSourceSpan = (
  sourceDocument: string,
  field: F04FieldBinding,
  extractedValue: unknown
): F04SourceSpan => {
  const candidates: string[] = [];
  if (typeof extractedValue === "string" && extractedValue.trim().length > 0) {
    candidates.push(extractedValue.trim());
  } else if (
    typeof extractedValue === "number" ||
    typeof extractedValue === "boolean"
  ) {
    candidates.push(String(extractedValue));
  } else if (extractedValue !== null && extractedValue !== undefined) {
    candidates.push(JSON.stringify(extractedValue));
  }

  const leafSegment =
    field.graphqlPath
      .split(".")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .at(-1) ?? field.fieldKey;
  candidates.push(leafSegment, field.fieldKey);

  let startOffset = 0;
  let endOffset = Math.min(sourceDocument.length, 64);
  for (const needle of candidates) {
    if (needle.length === 0) {
      continue;
    }
    const idx = sourceDocument.indexOf(needle);
    if (idx >= 0) {
      startOffset = idx;
      endOffset = Math.min(sourceDocument.length, idx + needle.length);
      break;
    }
  }

  const excerpt = sourceDocument.slice(startOffset, endOffset);
  const spanSha256 = sha256Canonical({
    fieldKey: field.fieldKey,
    graphqlPath: field.graphqlPath,
    startOffset,
    endOffset,
    excerpt,
  });

  return {
    startOffset,
    endOffset,
    excerpt,
    spanSha256,
  };
};

const extractHeuristicFromText = (
  sourceDocument: string,
  field: F04FieldBinding
): {
  readonly found: boolean;
  readonly value: unknown;
  readonly strategy: "heuristic_kv" | "pattern_hint" | "fallback_missing";
} => {
  const leaf =
    field.graphqlPath
      .split(".")
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .at(-1) ?? field.fieldKey;

  const keysToProbe = [leaf, field.fieldKey, field.targetProp];
  for (const key of keysToProbe) {
    const pattern = new RegExp(
      `(?:"?${escapeRegExp(key)}"?\\s*[:=]\\s*)(?:"([^"\\r\\n]+)"|'([^'\\r\\n]+)'|([^,\\r\\n}\\]]+))`,
      "i"
    );
    const match = pattern.exec(sourceDocument);
    if (match) {
      const captured = (match[1] ?? match[2] ?? match[3] ?? "").trim();
      if (captured.length > 0) {
        return { found: true, value: captured, strategy: "heuristic_kv" };
      }
    }
  }

  if (field.patternHint && field.patternHint.length > 0) {
    try {
      const hintRegex = new RegExp(field.patternHint, "i");
      const hintMatch = hintRegex.exec(sourceDocument);
      if (hintMatch) {
        const captured = (hintMatch[1] ?? hintMatch[0] ?? "").trim();
        if (captured.length > 0) {
          return { found: true, value: captured, strategy: "pattern_hint" };
        }
      }
    } catch {
      // Invalid regex patternHint is safely ignored in deterministic fallback.
    }
  }

  return { found: false, value: null, strategy: "fallback_missing" };
};

const analyzeGraphqlQuery = (graphqlQuery: string): F04GraphqlAnalysis => {
  const trimmed = graphqlQuery.trim();
  let operationType: F04GraphqlAnalysis["operationType"] = "unknown";
  if (/^mutation\b/i.test(trimmed)) {
    operationType = "mutation";
  } else if (/^subscription\b/i.test(trimmed)) {
    operationType = "subscription";
  } else if (/^fragment\b/i.test(trimmed)) {
    operationType = "fragment";
  } else if (/^query\b/i.test(trimmed) || trimmed.startsWith("{")) {
    operationType = "query";
  }

  const tokenMatches = trimmed.match(/\b[A-Za-z_][A-Za-z0-9_]*\b/g) ?? [];
  const reserved = new Set([
    "query",
    "mutation",
    "subscription",
    "fragment",
    "on",
    "true",
    "false",
    "null",
  ]);
  const uniqueSegments = Array.from(
    new Set(tokenMatches.filter((t) => !reserved.has(t)))
  ).slice(0, 64);

  return {
    operationType,
    querySha256: sha256Canonical(trimmed),
    referencedSegments: uniqueSegments,
  };
};

const inferenceSchema = z.object({
  valuesByFieldKey: z.record(z.string(), z.unknown()),
  confidenceByFieldKey: z
    .record(z.string(), z.number().min(0).max(1))
    .optional(),
});

const cmsExtractor = (deps: F04HeadlessCmsDeps, tenantId: string) => {
  if (deps.upstreamExtractor || !process.env.R05_R38_CMS_URL?.trim()) {
    return deps.upstreamExtractor;
  }
  return async (input: F04HeadlessCmsInput) => {
    const result = await dispatchSignedUpstream({
      tenantId,
      featureId: FEATURE_ID,
      operation: "extract",
      envVarName: "R05_R38_CMS_URL",
      signingSecret: deps.authDeps.signingSecret,
      circuitBreaker: deps.circuitBreaker,
      timeoutMs: 600,
      payload: {
        schemaVersion: 1,
        fieldBindings: input.fieldBindings,
        sourceDocument: input.sourceDocument,
      },
    });
    if (!result.dispatched) {
      throw new Error("CMS inference unavailable");
    }
    return inferenceSchema.parse(result.responseBody);
  };
};

export const runExtractionPipeline = async (
  input: F04HeadlessCmsInput,
  tenantId: string,
  circuitBreaker: TenantCircuitBreaker,
  upstreamExtractor?: F04HeadlessCmsDeps["upstreamExtractor"]
): Promise<F04ExtractionPayload> => {
  const startMs = performance.now();
  const graphqlAnalysis = analyzeGraphqlQuery(input.graphqlQuery);
  const parsedJson = tryParseJsonDocument(input.sourceDocument);

  let degraded = false;
  let fallbackReason: string | null = null;
  let upstreamResult: F04UpstreamExtractionResult | null = null;

  if (input.simulatePoolDegraded === true) {
    degraded = true;
    fallbackReason = "SIMULATED_R38_CMS_POOL_DEGRADED";
    circuitBreaker.recordFailure(tenantId);
  } else if (circuitBreaker.isOpen(tenantId)) {
    degraded = true;
    fallbackReason = "TENANT_CIRCUIT_BREAKER_OPEN";
  } else if (upstreamExtractor) {
    try {
      const result = inferenceSchema.parse(await upstreamExtractor(input));
      const entries = Object.entries(result.valuesByFieldKey);
      if (entries.length === 0 || entries.length > input.fieldBindings.length) {
        throw new Error("Unexpected extraction size");
      }
      for (const [key, value] of entries) {
        const binding = input.fieldBindings.find((b) => b.fieldKey === key);
        if (!binding || value == null) {
          throw new Error("Unexpected extraction field");
        }
        const exact = resolvePathInJson(parsedJson, binding.graphqlPath);
        const grounded = exact.found
          ? sha256Canonical(value) === sha256Canonical(exact.value)
          : typeof value === "string" &&
            value.trim().length > 0 &&
            input.sourceDocument.includes(value);
        if (!grounded) {
          throw new Error("Ungrounded extraction");
        }
      }
      upstreamResult = result;
      circuitBreaker.recordSuccess(tenantId);
    } catch {
      degraded = true;
      fallbackReason = "UPSTREAM_CMS_POOL_UNAVAILABLE";
      circuitBreaker.recordFailure(tenantId);
    }
  }

  const extractedFields: F04ExtractedField[] = input.fieldBindings.map(
    (field) => {
      if (
        upstreamResult &&
        Object.prototype.hasOwnProperty.call(
          upstreamResult.valuesByFieldKey,
          field.fieldKey
        )
      ) {
        const rawUpstream = upstreamResult.valuesByFieldKey[field.fieldKey];
        const coerced = coerceTypedValue(rawUpstream, field.valueType);
        const rawConf =
          upstreamResult.confidenceByFieldKey?.[field.fieldKey] ??
          (coerced.exactTypeMatch ? 0.96 : 0.88);
        const sourceSpan = locateSourceSpan(
          input.sourceDocument,
          field,
          coerced.value
        );
        return {
          fieldKey: field.fieldKey,
          graphqlPath: field.graphqlPath,
          targetProp: field.targetProp,
          valueType: field.valueType,
          required: field.required,
          found: true,
          extractedValue: coerced.value,
          confidence: clampConfidence(rawConf),
          strategy: "upstream_pool",
          sourceSpan,
        };
      }

      const jsonResolved = resolvePathInJson(parsedJson, field.graphqlPath);
      if (jsonResolved.found) {
        const coerced = coerceTypedValue(jsonResolved.value, field.valueType);
        const baseConfidence = coerced.exactTypeMatch ? 0.97 : 0.89;
        const calibrated = degraded ? baseConfidence - 0.04 : baseConfidence;
        const sourceSpan = locateSourceSpan(
          input.sourceDocument,
          field,
          coerced.value
        );
        return {
          fieldKey: field.fieldKey,
          graphqlPath: field.graphqlPath,
          targetProp: field.targetProp,
          valueType: field.valueType,
          required: field.required,
          found: true,
          extractedValue: coerced.value,
          confidence: clampConfidence(calibrated),
          strategy: "json_path_exact",
          sourceSpan,
        };
      }

      const heuristic = extractHeuristicFromText(input.sourceDocument, field);
      if (heuristic.found) {
        const coerced = coerceTypedValue(heuristic.value, field.valueType);
        const baseConfidence =
          heuristic.strategy === "heuristic_kv"
            ? coerced.exactTypeMatch
              ? 0.86
              : 0.78
            : 0.72;
        const calibrated = degraded ? baseConfidence - 0.05 : baseConfidence;
        const sourceSpan = locateSourceSpan(
          input.sourceDocument,
          field,
          coerced.value
        );
        return {
          fieldKey: field.fieldKey,
          graphqlPath: field.graphqlPath,
          targetProp: field.targetProp,
          valueType: field.valueType,
          required: field.required,
          found: true,
          extractedValue: coerced.value,
          confidence: clampConfidence(calibrated),
          strategy: heuristic.strategy,
          sourceSpan,
        };
      }

      const missingSpan = locateSourceSpan(input.sourceDocument, field, null);
      return {
        fieldKey: field.fieldKey,
        graphqlPath: field.graphqlPath,
        targetProp: field.targetProp,
        valueType: field.valueType,
        required: field.required,
        found: false,
        extractedValue: null,
        confidence: clampConfidence(field.required ? 0.05 : 0.18),
        strategy: "fallback_missing",
        sourceSpan: missingSpan,
      };
    }
  );

  const confidenceSum = extractedFields.reduce(
    (sum, item) => sum + item.confidence,
    0
  );
  const overallConfidence =
    extractedFields.length > 0
      ? clampConfidence(confidenceSum / extractedFields.length)
      : 0;

  const documentSha256 = sha256Canonical(input.sourceDocument);
  const groundingRootSha256 = sha256Canonical(
    extractedFields.map((item) => ({
      fieldKey: item.fieldKey,
      graphqlPath: item.graphqlPath,
      spanSha256: item.sourceSpan.spanSha256,
    }))
  );

  const executionMode: F04ExtractionPayload["executionMode"] = degraded
    ? "local_deterministic_fallback"
    : upstreamResult
      ? "hybrid_upstream_verified"
      : "hybrid_local_verified";

  return {
    sourceName: input.sourceName,
    endpointUrl: input.endpointUrl,
    graphqlQuery: input.graphqlQuery,
    fieldBindings: input.fieldBindings,
    sourceDocument: input.sourceDocument,
    graphqlAnalysis,
    extractedFields,
    overallConfidence,
    documentSha256,
    groundingRootSha256,
    executionMode,
    degraded,
    fallbackReason,
    extractionDurationMs: measureServerMs(startMs),
  };
};

const parseJsonRequestBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const parsed = (await request.json()) as unknown;
    return { ok: true, data: parsed };
  } catch {
    return { ok: false };
  }
};

const extractStoredRequestHash = (record: Batch1StateRecord): string | null => {
  if (!isPlainRecord(record.extraMetaJson)) {
    return null;
  }
  const hash = record.extraMetaJson.requestPayloadHash;
  return typeof hash === "string" && hash.length > 0 ? hash : null;
};

const appendChainedLedger = async (
  repo: PrismaR05Batch1Repository,
  params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadChecksum: string;
  }
): Promise<AuditLedgerEntry> => {
  const latest = await repo.getLatestLedgerEntry(params.tenantId, FEATURE_ID);
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: params.tenantId,
    featureId: FEATURE_ID,
    actorId: params.actorId,
    action: params.action,
    costUnits: params.costUnits,
    payloadChecksum: params.payloadChecksum,
  });

  return repo.appendLedgerEntry({
    id: randomUUID(),
    tenantId: params.tenantId,
    featureId: FEATURE_ID,
    actorId: params.actorId,
    action: params.action,
    costUnits: params.costUnits,
    auditChecksum,
    prevChecksum,
  });
};

const enforceTenantRateLimit = (
  rateLimiter: TenantRateLimiter,
  principal: VerifiedPrincipal
): Response | null => {
  const rate = rateLimiter.consume(principal.tenantId, 1);
  if (rate.allowed) {
    return null;
  }
  return new Response(
    JSON.stringify({
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message:
          "Tenant rate limit exceeded for Headless CMS & GraphQL Binding.",
        remaining: rate.remaining,
      },
    }),
    {
      status: 429,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Retry-After": "1",
      },
    }
  );
};

const buildSseEvents = (params: {
  readonly record: Batch1StateRecord;
  readonly extraction: F04ExtractionPayload;
  readonly ledgerEntry: AuditLedgerEntry;
  readonly cloudEvent: CloudEventEnvelope<F04CloudEventData>;
  readonly serverMs: number;
  readonly stageLabel: "created" | "updated";
}): readonly SseProgressEvent[] => [
  {
    id: `${params.record.id}-1`,
    event: "binding.validated",
    data: {
      recordId: params.record.id,
      sourceName: params.extraction.sourceName,
      fieldCount: params.extraction.fieldBindings.length,
    },
  },
  {
    id: `${params.record.id}-2`,
    event: "binding.extracted",
    data: {
      recordId: params.record.id,
      overallConfidence: params.extraction.overallConfidence,
      groundingRootSha256: params.extraction.groundingRootSha256,
      executionMode: params.extraction.executionMode,
      degraded: params.extraction.degraded,
      extractionDurationMs: params.extraction.extractionDurationMs,
    },
  },
  {
    id: `${params.record.id}-3`,
    event: "binding.persisted",
    data: {
      stage: params.stageLabel,
      record: params.record,
      auditLedger: params.ledgerEntry,
      cloudEvent: params.cloudEvent,
    },
  },
  {
    id: `${params.record.id}-4`,
    event: "binding.completed",
    data: {
      recordId: params.record.id,
      version: params.record.version,
      serverMs: params.serverMs,
    },
  },
];

export const createF04HeadlessCmsHandlers = (
  deps: F04HeadlessCmsDeps
): F04HeadlessCmsHandlers => {
  const circuitBreaker = deps.circuitBreaker;
  const rateLimiter = deps.rateLimiter;

  const handleGet = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.authDeps, {
      requiredRole: "viewer",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const rateLimited = enforceTenantRateLimit(rateLimiter, auth.principal);
    if (rateLimited) {
      return rateLimited;
    }

    const url = new URL(request.url);
    const recordId = url.searchParams.get("id")?.trim();
    const includeLedger = url.searchParams.get("includeLedger") === "true";

    if (recordId) {
      const record = await deps.repo.findById(
        FEATURE_KEY,
        auth.principal.tenantId,
        recordId
      );
      if (!record) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: `Binding record '${recordId}' was not found.`,
            },
          },
          404
        );
      }
      const ledger = includeLedger
        ? await deps.repo.listLedgerEntries(
            auth.principal.tenantId,
            FEATURE_ID,
            25
          )
        : undefined;
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          record,
          ...(ledger ? { auditLedger: ledger } : {}),
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    const rawLimit = url.searchParams.get("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
    const limit =
      Number.isNaN(parsedLimit) || parsedLimit < 1
        ? 50
        : Math.min(parsedLimit, 200);

    const records = await deps.repo.listByTenant(
      FEATURE_KEY,
      auth.principal.tenantId,
      limit
    );
    const ledger = includeLedger
      ? await deps.repo.listLedgerEntries(
          auth.principal.tenantId,
          FEATURE_ID,
          limit
        )
      : undefined;

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        count: records.length,
        records,
        ...(ledger ? { auditLedger: ledger } : {}),
        serverMs: measureServerMs(startMs),
      },
      200
    );
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.authDeps, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const rateLimited = enforceTenantRateLimit(rateLimiter, auth.principal);
    if (rateLimited) {
      return rateLimited;
    }

    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) {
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

    const validated = f04HeadlessCmsSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid Headless CMS & GraphQL Binding payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const input = validated.data;
    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ?? "";
    const idempotencyKey =
      headerIdempotencyKey.length > 0 ? headerIdempotencyKey : randomUUID();

    const requestPayloadHash = sha256Canonical({
      sourceName: input.sourceName,
      endpointUrl: input.endpointUrl,
      graphqlQuery: input.graphqlQuery,
      fieldBindings: input.fieldBindings,
      sourceDocument: input.sourceDocument,
    });

    if (headerIdempotencyKey.length > 0) {
      const existing = await deps.repo.findByIdempotencyKey(
        FEATURE_KEY,
        auth.principal.tenantId,
        idempotencyKey
      );
      if (existing) {
        const storedHash = extractStoredRequestHash(existing);
        if (storedHash !== null && storedHash !== requestPayloadHash) {
          return buildNoStoreJsonResponse(
            {
              error: {
                code: "IDEMPOTENCY_CONFLICT",
                message:
                  "Idempotency-Key was already used with a different payload.",
              },
            },
            409
          );
        }
        return buildNoStoreJsonResponse(
          {
            featureId: FEATURE_ID,
            idempotentReplay: true,
            record: existing,
            serverMs: measureServerMs(startMs),
          },
          200
        );
      }
    }

    const extraction = await runExtractionPipeline(
      input,
      auth.principal.tenantId,
      circuitBreaker,
      cmsExtractor(deps, auth.principal.tenantId)
    );

    const recordId = randomUUID();
    const auditChecksum = sha256Canonical({
      recordId,
      tenantId: auth.principal.tenantId,
      idempotencyKey,
      groundingRootSha256: extraction.groundingRootSha256,
      documentSha256: extraction.documentSha256,
      overallConfidence: extraction.overallConfidence,
      degraded: extraction.degraded,
    });

    const record = await deps.repo.createRecord(FEATURE_KEY, {
      id: recordId,
      tenantId: auth.principal.tenantId,
      idempotencyKey,
      status: extraction.degraded ? "DEGRADED_EXTRACTED" : "BOUND",
      payloadJson: extraction,
      auditChecksum,
      degraded: extraction.degraded,
      extraMetaJson: {
        requestPayloadHash,
        executionMode: extraction.executionMode,
        groundingRootSha256: extraction.groundingRootSha256,
      },
    });

    const ledgerEntry = await appendChainedLedger(deps.repo, {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      action: "CREATE_BINDING",
      costUnits: Math.max(1, input.fieldBindings.length),
      payloadChecksum: auditChecksum,
    });

    const cloudEvent = buildCloudEvent<F04CloudEventData>({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: record.id,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "CREATED",
        recordId: record.id,
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        version: record.version,
        degraded: extraction.degraded,
        overallConfidence: extraction.overallConfidence,
        groundingRootSha256: extraction.groundingRootSha256,
        auditChecksum: ledgerEntry.auditChecksum,
      },
    });

    if (deps.eventPublisher) {
      await deps.eventPublisher(cloudEvent);
    }

    const serverMs = measureServerMs(startMs);

    if (input.stream === true) {
      return createSseProgressResponse(
        buildSseEvents({
          record,
          extraction,
          ledgerEntry,
          cloudEvent,
          serverMs,
          stageLabel: "created",
        })
      );
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        record,
        auditLedger: ledgerEntry,
        cloudEvent,
        serverMs,
      },
      201
    );
  };

  const handlePatch = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.authDeps, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const rateLimited = enforceTenantRateLimit(rateLimiter, auth.principal);
    if (rateLimited) {
      return rateLimited;
    }

    const parsedBody = await parseJsonRequestBody(request);
    if (!parsedBody.ok) {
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

    const validated = f04PatchHeadlessCmsSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid Headless CMS & GraphQL Binding patch payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const patch = validated.data;
    const url = new URL(request.url);
    const targetId = patch.id ?? url.searchParams.get("id")?.trim() ?? "";
    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Binding record id is required via query param or body.",
          },
        },
        400
      );
    }

    const existing = await deps.repo.findById(
      FEATURE_KEY,
      auth.principal.tenantId,
      targetId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Binding record '${targetId}' was not found.`,
          },
        },
        404
      );
    }

    if (existing.version !== patch.expectedVersion) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic locking version mismatch.",
            expectedVersion: patch.expectedVersion,
            actualVersion: existing.version,
          },
        },
        409
      );
    }

    const existingPayload = isPlainRecord(existing.payloadJson)
      ? existing.payloadJson
      : {};

    const mergedCandidate: unknown = {
      sourceName: patch.sourceName ?? existingPayload.sourceName,
      endpointUrl: patch.endpointUrl ?? existingPayload.endpointUrl,
      graphqlQuery: patch.graphqlQuery ?? existingPayload.graphqlQuery,
      fieldBindings: patch.fieldBindings ?? existingPayload.fieldBindings,
      sourceDocument: patch.sourceDocument ?? existingPayload.sourceDocument,
      expectedVersion: patch.expectedVersion,
      simulatePoolDegraded: patch.simulatePoolDegraded,
      stream: patch.stream,
    };

    const mergedValidated = f04HeadlessCmsSchema.safeParse(mergedCandidate);
    if (!mergedValidated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Merged binding payload failed schema validation.",
            issues: mergedValidated.error.issues,
          },
        },
        400
      );
    }

    const mergedInput = mergedValidated.data;
    const extraction = await runExtractionPipeline(
      mergedInput,
      auth.principal.tenantId,
      circuitBreaker,
      cmsExtractor(deps, auth.principal.tenantId)
    );

    const requestPayloadHash = sha256Canonical({
      sourceName: mergedInput.sourceName,
      endpointUrl: mergedInput.endpointUrl,
      graphqlQuery: mergedInput.graphqlQuery,
      fieldBindings: mergedInput.fieldBindings,
      sourceDocument: mergedInput.sourceDocument,
    });

    const auditChecksum = sha256Canonical({
      recordId: existing.id,
      tenantId: auth.principal.tenantId,
      nextVersion: patch.expectedVersion + 1,
      groundingRootSha256: extraction.groundingRootSha256,
      documentSha256: extraction.documentSha256,
      overallConfidence: extraction.overallConfidence,
      degraded: extraction.degraded,
    });

    const updated = await deps.repo.updateOptimistic(FEATURE_KEY, {
      id: existing.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: patch.expectedVersion,
      status: extraction.degraded ? "DEGRADED_EXTRACTED" : "BOUND",
      payloadJson: extraction,
      auditChecksum,
      degraded: extraction.degraded,
      extraMetaJson: {
        requestPayloadHash,
        executionMode: extraction.executionMode,
        groundingRootSha256: extraction.groundingRootSha256,
      },
    });

    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message:
              "Concurrent modification detected during optimistic update.",
          },
        },
        409
      );
    }

    const ledgerEntry = await appendChainedLedger(deps.repo, {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      action: "UPDATE_BINDING",
      costUnits: Math.max(1, mergedInput.fieldBindings.length),
      payloadChecksum: auditChecksum,
    });

    const cloudEvent = buildCloudEvent<F04CloudEventData>({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: updated.record.id,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "UPDATED",
        recordId: updated.record.id,
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        version: updated.record.version,
        degraded: extraction.degraded,
        overallConfidence: extraction.overallConfidence,
        groundingRootSha256: extraction.groundingRootSha256,
        auditChecksum: ledgerEntry.auditChecksum,
      },
    });

    if (deps.eventPublisher) {
      await deps.eventPublisher(cloudEvent);
    }

    const serverMs = measureServerMs(startMs);

    if (mergedInput.stream === true) {
      return createSseProgressResponse(
        buildSseEvents({
          record: updated.record,
          extraction,
          ledgerEntry,
          cloudEvent,
          serverMs,
          stageLabel: "updated",
        })
      );
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        auditLedger: ledgerEntry,
        cloudEvent,
        serverMs,
      },
      200
    );
  };

  const handleDelete = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.authDeps, {
      requiredRole: "admin",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const rateLimited = enforceTenantRateLimit(rateLimiter, auth.principal);
    if (rateLimited) {
      return rateLimited;
    }

    const url = new URL(request.url);
    let targetId = url.searchParams.get("id")?.trim() ?? "";

    if (targetId.length === 0) {
      const parsedBody = await parseJsonRequestBody(request);
      if (
        parsedBody.ok &&
        isPlainRecord(parsedBody.data) &&
        typeof parsedBody.data.id === "string"
      ) {
        targetId = parsedBody.data.id.trim();
      }
    }

    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Binding record id is required to soft-delete.",
          },
        },
        400
      );
    }

    const existing = await deps.repo.findById(
      FEATURE_KEY,
      auth.principal.tenantId,
      targetId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Binding record '${targetId}' was not found.`,
          },
        },
        404
      );
    }

    const deleted = await deps.repo.softDelete(
      FEATURE_KEY,
      auth.principal.tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Binding record '${targetId}' was already deleted.`,
          },
        },
        404
      );
    }

    // Soft delete NEVER refunds or mutates prior ledger cost units.
    const deleteChecksum = sha256Canonical({
      recordId: existing.id,
      tenantId: auth.principal.tenantId,
      action: "SOFT_DELETE_BINDING",
      priorAuditChecksum: existing.auditChecksum,
    });

    const ledgerEntry = await appendChainedLedger(deps.repo, {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      action: "SOFT_DELETE_BINDING",
      costUnits: 0,
      payloadChecksum: deleteChecksum,
    });

    const cloudEvent = buildCloudEvent<F04CloudEventData>({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: existing.id,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "SOFT_DELETED",
        recordId: existing.id,
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        version: existing.version,
        degraded: existing.degraded,
        auditChecksum: ledgerEntry.auditChecksum,
      },
    });

    if (deps.eventPublisher) {
      await deps.eventPublisher(cloudEvent);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: true,
        recordId: existing.id,
        ledgerRefunded: false,
        auditLedger: ledgerEntry,
        cloudEvent,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  };

  return {
    handleGet,
    handlePost,
    handlePatch,
    handleDelete,
  };
};

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  aes256GcmDecrypt,
  aes256GcmEncrypt,
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch2RuntimeDeps } from "./runtime-composition.server";

export const F10_FEATURE_KEY = "r05AiRoutingTracesF10" as const;
export const F10_FEATURE_ID = "R05-F10" as const;
export const F10_CONTRACT_ID = "contracts.ai.router.openai.v1" as const;
export const F10_EVENT_TYPE =
  "com.atelier.r05.r38_unified_ai_router_dlp_guardrails.v1" as const;
export const F10_EVENT_SOURCE = "/api/v2/ai-router" as const;

export const dlpModeSchema = z.enum(["redact", "block", "audit"]);
export type DlpMode = z.infer<typeof dlpModeSchema>;

export const modelCandidateSchema = z.object({
  modelId: z.string().trim().min(1).max(128),
  provider: z.string().trim().min(1).max(64),
  costPer1kUsd: z.number().finite().min(0).max(1000),
  p95LatencyMs: z.number().finite().positive().max(300_000),
  qualityScore: z.number().finite().min(0).max(100),
});
export type ModelCandidate = z.infer<typeof modelCandidateSchema>;

export const f10AiRouterRequestSchema = z.object({
  modelCandidates: z.array(modelCandidateSchema).min(1).max(32),
  promptText: z.string().min(1).max(100_000),
  maxCostUsd: z.number().finite().min(0).max(10_000).optional(),
  maxLatencyMs: z.number().finite().positive().max(300_000).optional(),
  dlpMode: dlpModeSchema.optional().default("redact"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
});
export type F10AiRouterRequest = z.infer<typeof f10AiRouterRequestSchema>;

export const f10AiRouterUpdateSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  expectedVersion: z.number().int().positive(),
  modelCandidates: z.array(modelCandidateSchema).min(1).max(32).optional(),
  promptText: z.string().min(1).max(100_000).optional(),
  maxCostUsd: z.number().finite().min(0).max(10_000).optional(),
  maxLatencyMs: z.number().finite().positive().max(300_000).optional(),
  dlpMode: dlpModeSchema.optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type DlpFindingType = "API_KEY" | "EMAIL" | "SSN";

export interface DlpFinding {
  readonly type: DlpFindingType;
  readonly count: number;
}

export interface DlpScanResult {
  readonly mode: DlpMode;
  readonly hasFindings: boolean;
  readonly totalMatches: number;
  readonly findings: readonly DlpFinding[];
  readonly blocked: boolean;
  readonly sanitizedText: string;
  readonly redactedText: string;
  readonly redactedCount: number;
}

interface DlpRule {
  readonly type: DlpFindingType;
  readonly pattern: RegExp;
  readonly replacement: string;
}

const DLP_RULES: readonly DlpRule[] = [
  {
    type: "API_KEY",
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|AKIA[0-9A-Z]{8,})\b/g,
    replacement: "[REDACTED_API_KEY]",
  },
  {
    type: "EMAIL",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
    replacement: "[REDACTED_EMAIL]",
  },
  {
    type: "SSN",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
    replacement: "[REDACTED_SSN]",
  },
];

const redactPlaintextSecrets = (text: string): string => {
  let sanitized = text;
  for (const rule of DLP_RULES) {
    const matcher = new RegExp(rule.pattern.source, rule.pattern.flags);
    sanitized = sanitized.replace(matcher, rule.replacement);
  }
  return sanitized;
};

/**
 * Real DLP scanner detecting API keys (sk-..., ghp_..., AKIA...), emails,
 * and SSN-like patterns. Never returns or logs raw matched secret values.
 */
export const scanAndRedactDlp = (
  promptText: string,
  mode: DlpMode
): DlpScanResult => {
  const findings: DlpFinding[] = [];
  let totalMatches = 0;
  let redactedCount = 0;
  let redactedWorkingText = promptText;

  for (const rule of DLP_RULES) {
    const matcher = new RegExp(rule.pattern.source, rule.pattern.flags);
    const matches = redactedWorkingText.match(matcher);
    const count = matches ? matches.length : 0;
    if (count > 0) {
      findings.push({ type: rule.type, count });
      totalMatches += count;
      redactedWorkingText = redactedWorkingText.replace(
        matcher,
        rule.replacement
      );
      if (mode === "redact") {
        redactedCount += count;
      }
    }
  }

  const hasFindings = totalMatches > 0;
  const blocked = mode === "block" && hasFindings;

  return {
    mode,
    hasFindings,
    totalMatches,
    findings,
    blocked,
    sanitizedText: mode === "redact" ? redactedWorkingText : promptText,
    redactedText: redactedWorkingText,
    redactedCount,
  };
};

export interface RoutingTraceSignatureInput {
  readonly tenantId: string;
  readonly selectedModelId: string;
  readonly dlpMode: string;
  readonly findingsCount: number;
  readonly auditChecksum: string;
}

const serializeRoutingTrace = (trace: RoutingTraceSignatureInput): string =>
  canonicalJson({
    tenantId: trace.tenantId,
    selectedModelId: trace.selectedModelId,
    dlpMode: trace.dlpMode,
    findingsCount: trace.findingsCount,
    auditChecksum: trace.auditChecksum,
  });

export const signRoutingTrace = (
  trace: {
    readonly tenantId: string;
    readonly selectedModelId: string;
    readonly dlpMode: string;
    readonly findingsCount: number;
    readonly auditChecksum: string;
  },
  signingSecret: string
): string => hmacSha256Hex(serializeRoutingTrace(trace), signingSecret);

export const verifyRoutingTraceSignature = (
  trace: {
    readonly tenantId: string;
    readonly selectedModelId: string;
    readonly dlpMode: string;
    readonly findingsCount: number;
    readonly auditChecksum: string;
  },
  signatureHex: string,
  signingSecret: string
): boolean =>
  verifyHmacConstantTime(
    serializeRoutingTrace(trace),
    signatureHex,
    signingSecret
  );

export const decryptPromptVault = (
  encryptedPromptVault: string,
  encryptionSecret: string
): string => aes256GcmDecrypt(encryptedPromptVault, encryptionSecret);

export interface ParetoConstraints {
  readonly maxCostUsd?: number;
  readonly maxLatencyMs?: number;
}

export interface ParetoSelectionResult {
  readonly selectedModel: ModelCandidate;
  readonly paretoFrontier: readonly ModelCandidate[];
  readonly eliminatedCount: number;
  readonly withinConstraints: boolean;
  readonly paretoScore: number;
  readonly evaluatedCount: number;
}

const dominates = (a: ModelCandidate, b: ModelCandidate): boolean => {
  const noWorse =
    a.costPer1kUsd <= b.costPer1kUsd &&
    a.p95LatencyMs <= b.p95LatencyMs &&
    a.qualityScore >= b.qualityScore;
  if (!noWorse) {
    return false;
  }
  return (
    a.costPer1kUsd < b.costPer1kUsd ||
    a.p95LatencyMs < b.p95LatencyMs ||
    a.qualityScore > b.qualityScore
  );
};

const normalizeAsc = (value: number, min: number, max: number): number => {
  if (max === min) {
    return 1;
  }
  return (value - min) / (max - min);
};

const compareCandidatesDeterministic = (
  a: ModelCandidate,
  b: ModelCandidate
): number => {
  if (b.qualityScore !== a.qualityScore) {
    return b.qualityScore - a.qualityScore;
  }
  if (a.costPer1kUsd !== b.costPer1kUsd) {
    return a.costPer1kUsd - b.costPer1kUsd;
  }
  if (a.p95LatencyMs !== b.p95LatencyMs) {
    return a.p95LatencyMs - b.p95LatencyMs;
  }
  const modelCmp = a.modelId.localeCompare(b.modelId);
  if (modelCmp !== 0) {
    return modelCmp;
  }
  return a.provider.localeCompare(b.provider);
};

/**
 * Deterministic Pareto cost-latency-quality model selector.
 * Filters by optional cost/latency bounds, extracts the non-dominated Pareto
 * frontier, and selects the highest composite utility model with strict
 * deterministic tie-breaking.
 */
export const selectParetoOptimalModel = (
  candidates: readonly ModelCandidate[],
  constraints: ParetoConstraints = {}
): ParetoSelectionResult => {
  if (candidates.length === 0) {
    throw new Error("At least one model candidate is required.");
  }

  const eligible = candidates.filter((candidate) => {
    const costOk =
      constraints.maxCostUsd === undefined ||
      candidate.costPer1kUsd <= constraints.maxCostUsd;
    const latencyOk =
      constraints.maxLatencyMs === undefined ||
      candidate.p95LatencyMs <= constraints.maxLatencyMs;
    return costOk && latencyOk;
  });

  const withinConstraints = eligible.length > 0;
  const pool = withinConstraints ? eligible : candidates;

  const paretoFrontier = pool.filter(
    (candidate, idx) =>
      !pool.some(
        (other, otherIdx) => otherIdx !== idx && dominates(other, candidate)
      )
  );

  const frontier = paretoFrontier.length > 0 ? paretoFrontier : pool;

  const minCost = Math.min(...frontier.map((c) => c.costPer1kUsd));
  const maxCost = Math.max(...frontier.map((c) => c.costPer1kUsd));
  const minLatency = Math.min(...frontier.map((c) => c.p95LatencyMs));
  const maxLatency = Math.max(...frontier.map((c) => c.p95LatencyMs));
  const minQuality = Math.min(...frontier.map((c) => c.qualityScore));
  const maxQuality = Math.max(...frontier.map((c) => c.qualityScore));

  const scored = frontier.map((candidate) => {
    const qualityNorm = normalizeAsc(
      candidate.qualityScore,
      minQuality,
      maxQuality
    );
    const costEfficiency =
      maxCost === minCost
        ? 1
        : 1 - normalizeAsc(candidate.costPer1kUsd, minCost, maxCost);
    const latencyEfficiency =
      maxLatency === minLatency
        ? 1
        : 1 - normalizeAsc(candidate.p95LatencyMs, minLatency, maxLatency);
    const score = Number(
      (
        0.5 * qualityNorm +
        0.25 * costEfficiency +
        0.25 * latencyEfficiency
      ).toFixed(6)
    );
    return { candidate, score };
  });

  scored.sort((a, b) => {
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return compareCandidatesDeterministic(a.candidate, b.candidate);
  });

  const best = scored[0];
  const sortedFrontier = [...frontier].sort(compareCandidatesDeterministic);

  return {
    selectedModel: best.candidate,
    paretoFrontier: sortedFrontier,
    eliminatedCount: candidates.length - sortedFrontier.length,
    withinConstraints,
    paretoScore: best.score,
    evaluatedCount: candidates.length,
  };
};

const selectDegradedFallbackModel = (
  candidates: readonly ModelCandidate[]
): ModelCandidate => {
  const sorted = [...candidates].sort((a, b) => {
    if (a.costPer1kUsd !== b.costPer1kUsd) {
      return a.costPer1kUsd - b.costPer1kUsd;
    }
    if (a.p95LatencyMs !== b.p95LatencyMs) {
      return a.p95LatencyMs - b.p95LatencyMs;
    }
    const modelCmp = a.modelId.localeCompare(b.modelId);
    if (modelCmp !== 0) {
      return modelCmp;
    }
    return a.provider.localeCompare(b.provider);
  });
  return sorted[0];
};

const parsePositiveIntParam = (
  raw: string | null,
  fallback: number,
  max: number
): number => {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return fallback;
  }
  return Math.min(parsed, max);
};

const readJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const text = await request.text();
    if (text.trim().length === 0) {
      return { ok: true, data: {} };
    }
    return { ok: true, data: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
};

const extractStoredPayloadHash = (
  extraMetaJson: unknown,
  payloadJson: unknown
): string | null => {
  if (extraMetaJson && typeof extraMetaJson === "object") {
    const meta = extraMetaJson as Record<string, unknown>;
    if (typeof meta.payloadHash === "string" && meta.payloadHash.length > 0) {
      return meta.payloadHash;
    }
  }
  if (payloadJson && typeof payloadJson === "object") {
    const payload = payloadJson as Record<string, unknown>;
    if (
      typeof payload.payloadHash === "string" &&
      payload.payloadHash.length > 0
    ) {
      return payload.payloadHash;
    }
  }
  return null;
};

interface StoredF10Payload {
  readonly contract: typeof F10_CONTRACT_ID;
  readonly promptText?: string;
  readonly encryptedPromptVault?: string;
  readonly redactedPromptText?: string;
  readonly modelCandidates: readonly ModelCandidate[];
  readonly dlp: {
    readonly mode: DlpMode;
    readonly hasFindings: boolean;
    readonly totalMatches: number;
    readonly redactedCount: number;
    readonly findings: readonly DlpFinding[];
  };
  readonly routing: {
    readonly selectedModel: ModelCandidate;
    readonly paretoOptimalModel: ModelCandidate;
    readonly paretoFrontier: readonly ModelCandidate[];
    readonly paretoScore: number;
    readonly withinConstraints: boolean;
    readonly evaluatedCount: number;
    readonly eliminatedCount: number;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
  };
  readonly constraints: {
    readonly maxCostUsd: number | null;
    readonly maxLatencyMs: number | null;
  };
}

const resolveCryptoSecret = (deps: Batch2RuntimeDeps): string =>
  deps.encryptionSecret || deps.auth.signingSecret;

const resolveSigningSecret = (deps: Batch2RuntimeDeps): string =>
  deps.auth.signingSecret || deps.encryptionSecret;

const resolveExistingPrompt = (
  existingPayload: Partial<StoredF10Payload> | undefined,
  cryptoSecret: string
): string => {
  if (
    typeof existingPayload?.encryptedPromptVault === "string" &&
    existingPayload.encryptedPromptVault.length > 0
  ) {
    try {
      return decryptPromptVault(
        existingPayload.encryptedPromptVault,
        cryptoSecret
      );
    } catch {
      return (
        existingPayload.redactedPromptText ?? existingPayload.promptText ?? ""
      );
    }
  }
  return (
    existingPayload?.redactedPromptText ?? existingPayload?.promptText ?? ""
  );
};

const sanitizePayloadForRead = (payloadJson: unknown): unknown => {
  if (!payloadJson || typeof payloadJson !== "object") {
    return payloadJson;
  }
  const obj = payloadJson as Record<string, unknown>;
  const next: Record<string, unknown> = { ...obj };
  if (typeof next.promptText === "string") {
    next.promptText = redactPlaintextSecrets(next.promptText);
  }
  if (typeof next.redactedPromptText === "string") {
    next.redactedPromptText = redactPlaintextSecrets(next.redactedPromptText);
  }
  return next;
};

const sanitizeRecordForRead = <T extends { readonly payloadJson?: unknown }>(
  record: T
): T => ({
  ...record,
  payloadJson: sanitizePayloadForRead(record.payloadJson),
});

export const handleF10Loader = async (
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

  const { principal } = auth;
  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant rate limit exceeded for R05-F10.",
        },
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim() ?? "";
  const limit = parsePositiveIntParam(url.searchParams.get("limit"), 50, 100);
  const acceptHeader = request.headers.get("accept") ?? "";
  const wantSse =
    url.searchParams.get("stream") === "true" ||
    url.searchParams.get("sse") === "true" ||
    acceptHeader.includes("text/event-stream");

  if (id.length > 0) {
    const rawRecord = await deps.repository.findById(
      F10_FEATURE_KEY,
      principal.tenantId,
      id
    );
    if (!rawRecord) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `AI routing trace '${id}' was not found.`,
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const record = sanitizeRecordForRead(rawRecord);
    const items = [record];
    const ledger = await deps.repository.listLedgerEntries(
      principal.tenantId,
      F10_FEATURE_ID,
      limit
    );

    if (wantSse) {
      return createSseProgressResponse([
        {
          event: "routing.trace",
          id: `${record.id}:1`,
          data: {
            featureId: F10_FEATURE_ID,
            contract: F10_CONTRACT_ID,
            record,
            items,
          },
        },
        {
          event: "routing.complete",
          id: `${record.id}:2`,
          data: {
            ledgerCount: ledger.length,
            serverMs: measureServerMs(startMs),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        ok: true,
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        record,
        items,
        count: items.length,
        ledger,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const rawItems = await deps.repository.listByTenant(
    F10_FEATURE_KEY,
    principal.tenantId,
    limit
  );
  const items = rawItems.map((item) => sanitizeRecordForRead(item));
  const ledger = await deps.repository.listLedgerEntries(
    principal.tenantId,
    F10_FEATURE_ID,
    limit
  );

  if (wantSse) {
    const batchId = randomUUID();
    return createSseProgressResponse([
      {
        event: "routing.snapshot",
        id: `${batchId}:1`,
        data: {
          featureId: F10_FEATURE_ID,
          contract: F10_CONTRACT_ID,
          count: items.length,
          items,
        },
      },
      {
        event: "routing.complete",
        id: `${batchId}:2`,
        data: {
          ledgerCount: ledger.length,
          serverMs: measureServerMs(startMs),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      featureId: F10_FEATURE_ID,
      contract: F10_CONTRACT_ID,
      items,
      count: items.length,
      ledger,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF10Action = async (
  request: Request,
  deps: Batch2RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();

  if (
    method !== "POST" &&
    method !== "PUT" &&
    method !== "PATCH" &&
    method !== "DELETE"
  ) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `HTTP method '${method}' is not supported.`,
        },
        serverMs: measureServerMs(startMs),
      },
      405
    );
  }

  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const { principal } = auth;
  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Per-tenant AI router rate limit exceeded.",
        },
        remaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const url = new URL(request.url);
  const traceparent = request.headers.get("traceparent") ?? undefined;
  const cryptoSecret = resolveCryptoSecret(deps);
  const signingSecret = resolveSigningSecret(deps);

  if (method === "DELETE") {
    const bodyResult = await readJsonBody(request);
    if (!bodyResult.ok) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const bodyId =
      bodyResult.data &&
      typeof bodyResult.data === "object" &&
      typeof (bodyResult.data as Record<string, unknown>).id === "string"
        ? ((bodyResult.data as Record<string, unknown>).id as string).trim()
        : "";
    const targetId = url.searchParams.get("id")?.trim() || bodyId;

    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Record id is required for DELETE.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      F10_FEATURE_KEY,
      principal.tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `AI routing trace '${targetId}' was not found.`,
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      F10_FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      recordId: targetId,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      action: "DELETE",
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: F10_FEATURE_ID,
      actorId: principal.actorId,
      action: "AI_ROUTE_SOFT_DELETED",
      costUnits: 0,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: F10_EVENT_TYPE,
      source: F10_EVENT_SOURCE,
      subject: targetId,
      traceparent,
      data: {
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        action: "SOFT_DELETED",
        tenantId: principal.tenantId,
        recordId: targetId,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        ok: true,
        deleted: true,
        id: targetId,
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        ledgerEntry,
        cloudEvent,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const bodyResult = await readJsonBody(request);
  if (!bodyResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsedUpdate = f10AiRouterUpdateSchema.safeParse(bodyResult.data);
    if (!parsedUpdate.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid AI router update payload.",
            issues: parsedUpdate.error.issues,
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const updateInput = parsedUpdate.data;
    const targetId = updateInput.id ?? url.searchParams.get("id")?.trim() ?? "";
    if (targetId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Record id is required for update.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      F10_FEATURE_KEY,
      principal.tenantId,
      targetId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `AI routing trace '${targetId}' was not found.`,
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const existingPayload = existing.payloadJson as
      | Partial<StoredF10Payload>
      | undefined;
    const mergedCandidates =
      updateInput.modelCandidates ?? existingPayload?.modelCandidates ?? [];
    const mergedPrompt =
      updateInput.promptText ??
      resolveExistingPrompt(existingPayload, cryptoSecret);
    const mergedDlpMode: DlpMode =
      updateInput.dlpMode ?? existingPayload?.dlp?.mode ?? "redact";
    const mergedMaxCost =
      updateInput.maxCostUsd !== undefined
        ? updateInput.maxCostUsd
        : (existingPayload?.constraints?.maxCostUsd ?? undefined);
    const mergedMaxLatency =
      updateInput.maxLatencyMs !== undefined
        ? updateInput.maxLatencyMs
        : (existingPayload?.constraints?.maxLatencyMs ?? undefined);

    if (mergedCandidates.length === 0 || mergedPrompt.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Update requires valid modelCandidates and promptText.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const dlp = scanAndRedactDlp(mergedPrompt, mergedDlpMode);
    if (dlp.blocked) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "DLP_POLICY_VIOLATION",
            message:
              "Request blocked by DLP guardrail due to sensitive data detection.",
          },
          dlp: {
            mode: dlp.mode,
            totalMatches: dlp.totalMatches,
            findings: dlp.findings,
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const pareto = selectParetoOptimalModel(mergedCandidates, {
      maxCostUsd: mergedMaxCost,
      maxLatencyMs: mergedMaxLatency,
    });

    let degraded = false;
    let fallbackReason: string | null = null;
    if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      degraded = true;
      fallbackReason = "CIRCUIT_BREAKER_OPEN";
    } else if (updateInput.simulateUpstreamFailure === true) {
      const opened = deps.circuitBreaker.recordFailure(principal.tenantId);
      degraded = true;
      fallbackReason = opened
        ? "UPSTREAM_FAILURE_BREAKER_OPENED"
        : "UPSTREAM_FAILURE_DEGRADED";
    } else {
      deps.circuitBreaker.recordSuccess(principal.tenantId);
    }

    const effectiveModel = degraded
      ? selectDegradedFallbackModel(mergedCandidates)
      : pareto.selectedModel;

    const payloadHash = sha256Canonical({
      modelCandidates: mergedCandidates,
      promptText: dlp.redactedText,
      maxCostUsd: mergedMaxCost ?? null,
      maxLatencyMs: mergedMaxLatency ?? null,
      dlpMode: dlp.mode,
    });

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      F10_FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      recordId: targetId,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      action: method,
      expectedVersion: updateInput.expectedVersion,
      payloadHash,
      selectedModelId: effectiveModel.modelId,
      degraded,
    });

    const vaultEncrypted = dlp.mode === "redact" && dlp.findings.length > 0;
    const traceSignature = signRoutingTrace(
      {
        tenantId: principal.tenantId,
        selectedModelId: effectiveModel.modelId,
        dlpMode: dlp.mode,
        findingsCount: dlp.findings.length,
        auditChecksum,
      },
      signingSecret
    );

    const promptStorageFields = vaultEncrypted
      ? {
          encryptedPromptVault: aes256GcmEncrypt(mergedPrompt, cryptoSecret),
          redactedPromptText: dlp.redactedText,
        }
      : {
          promptText: dlp.redactedText,
        };

    const nextPayload: StoredF10Payload = {
      contract: F10_CONTRACT_ID,
      ...promptStorageFields,
      modelCandidates: mergedCandidates,
      dlp: {
        mode: dlp.mode,
        hasFindings: dlp.hasFindings,
        totalMatches: dlp.totalMatches,
        redactedCount: dlp.redactedCount,
        findings: dlp.findings,
      },
      routing: {
        selectedModel: effectiveModel,
        paretoOptimalModel: pareto.selectedModel,
        paretoFrontier: pareto.paretoFrontier,
        paretoScore: pareto.paretoScore,
        withinConstraints: pareto.withinConstraints,
        evaluatedCount: pareto.evaluatedCount,
        eliminatedCount: pareto.eliminatedCount,
        degraded,
        fallbackReason,
      },
      constraints: {
        maxCostUsd: mergedMaxCost ?? null,
        maxLatencyMs: mergedMaxLatency ?? null,
      },
    };

    const updateResult = await deps.repository.updateOptimistic(
      F10_FEATURE_KEY,
      {
        id: targetId,
        tenantId: principal.tenantId,
        expectedVersion: updateInput.expectedVersion,
        status: degraded ? "DEGRADED" : "ROUTED",
        payloadJson: nextPayload,
        auditChecksum,
        degraded,
        extraMetaJson: {
          payloadHash,
          contract: F10_CONTRACT_ID,
          dlpMode: dlp.mode,
          fallbackReason,
          traceSignature,
          vaultEncrypted,
        },
      }
    );

    if (!updateResult.updated || !updateResult.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "OPTIMISTIC_LOCK_CONFLICT",
            message:
              "Version conflict: record was modified by another request.",
          },
          expectedVersion: updateInput.expectedVersion,
          currentVersion: existing.version,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: F10_FEATURE_ID,
      actorId: principal.actorId,
      action: degraded ? "AI_ROUTE_UPDATED_DEGRADED" : "AI_ROUTE_UPDATED",
      costUnits: Math.max(1, Math.round(effectiveModel.costPer1kUsd * 1000)),
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: F10_EVENT_TYPE,
      source: F10_EVENT_SOURCE,
      subject: updateResult.record.id,
      traceparent,
      data: {
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        action: "UPDATED",
        tenantId: principal.tenantId,
        recordId: updateResult.record.id,
        version: updateResult.record.version,
        selectedModelId: effectiveModel.modelId,
        provider: effectiveModel.provider,
        dlpMode: dlp.mode,
        dlpFindings: dlp.totalMatches,
        degraded,
        auditChecksum,
        traceSignature,
        vaultEncrypted,
      },
    });

    const safeDlp: DlpScanResult = {
      ...dlp,
      sanitizedText: dlp.redactedText,
    };

    return buildNoStoreJsonResponse(
      {
        ok: true,
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        record: sanitizeRecordForRead(updateResult.record),
        dlp: safeDlp,
        pareto,
        degraded,
        fallbackReason,
        traceSignature,
        vaultEncrypted,
        ledgerEntry,
        cloudEvent,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  // POST: Validate, DLP scan, idempotency check, Pareto routing, circuit breaker, ledger, CloudEvent
  const parsedPost = f10AiRouterRequestSchema.safeParse(bodyResult.data);
  if (!parsedPost.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid AI router request payload.",
          issues: parsedPost.error.issues,
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const input = parsedPost.data;
  const dlp = scanAndRedactDlp(input.promptText, input.dlpMode);

  if (dlp.blocked) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "DLP_POLICY_VIOLATION",
          message:
            "Request blocked by DLP guardrail due to sensitive data detection.",
        },
        dlp: {
          mode: dlp.mode,
          totalMatches: dlp.totalMatches,
          findings: dlp.findings,
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    modelCandidates: input.modelCandidates,
    promptText: dlp.redactedText,
    maxCostUsd: input.maxCostUsd ?? null,
    maxLatencyMs: input.maxLatencyMs ?? null,
    dlpMode: dlp.mode,
  });

  const headerIdempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    "";
  const idempotencyKey =
    headerIdempotencyKey.length > 0
      ? headerIdempotencyKey
      : `f10-${payloadHash.slice(0, 24)}`;

  const existingByIdem = await deps.repository.findByIdempotencyKey(
    F10_FEATURE_KEY,
    principal.tenantId,
    idempotencyKey
  );

  if (existingByIdem) {
    const existingHash = extractStoredPayloadHash(
      existingByIdem.extraMetaJson,
      existingByIdem.payloadJson
    );
    if (existingHash !== null && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency key was already used with a different request payload.",
          },
          idempotencyKey,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    return buildNoStoreJsonResponse(
      {
        ok: true,
        idempotentReplay: true,
        featureId: F10_FEATURE_ID,
        contract: F10_CONTRACT_ID,
        record: sanitizeRecordForRead(existingByIdem),
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const pareto = selectParetoOptimalModel(input.modelCandidates, {
    maxCostUsd: input.maxCostUsd,
    maxLatencyMs: input.maxLatencyMs,
  });

  let degraded = false;
  let fallbackReason: string | null = null;
  if (deps.circuitBreaker.isOpen(principal.tenantId)) {
    degraded = true;
    fallbackReason = "CIRCUIT_BREAKER_OPEN";
  } else if (input.simulateUpstreamFailure) {
    const opened = deps.circuitBreaker.recordFailure(principal.tenantId);
    degraded = true;
    fallbackReason = opened
      ? "UPSTREAM_FAILURE_BREAKER_OPENED"
      : "UPSTREAM_FAILURE_DEGRADED";
  } else {
    deps.circuitBreaker.recordSuccess(principal.tenantId);
  }

  const effectiveModel = degraded
    ? selectDegradedFallbackModel(input.modelCandidates)
    : pareto.selectedModel;

  const recordId = randomUUID();
  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F10_FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    recordId,
    tenantId: principal.tenantId,
    actorId: principal.actorId,
    action: "POST",
    idempotencyKey,
    payloadHash,
    selectedModelId: effectiveModel.modelId,
    degraded,
  });

  const vaultEncrypted = dlp.mode === "redact" && dlp.findings.length > 0;
  const traceSignature = signRoutingTrace(
    {
      tenantId: principal.tenantId,
      selectedModelId: effectiveModel.modelId,
      dlpMode: dlp.mode,
      findingsCount: dlp.findings.length,
      auditChecksum,
    },
    signingSecret
  );

  const promptStorageFields = vaultEncrypted
    ? {
        encryptedPromptVault: aes256GcmEncrypt(input.promptText, cryptoSecret),
        redactedPromptText: dlp.redactedText,
      }
    : {
        promptText: dlp.redactedText,
      };

  const storedPayload: StoredF10Payload = {
    contract: F10_CONTRACT_ID,
    ...promptStorageFields,
    modelCandidates: input.modelCandidates,
    dlp: {
      mode: dlp.mode,
      hasFindings: dlp.hasFindings,
      totalMatches: dlp.totalMatches,
      redactedCount: dlp.redactedCount,
      findings: dlp.findings,
    },
    routing: {
      selectedModel: effectiveModel,
      paretoOptimalModel: pareto.selectedModel,
      paretoFrontier: pareto.paretoFrontier,
      paretoScore: pareto.paretoScore,
      withinConstraints: pareto.withinConstraints,
      evaluatedCount: pareto.evaluatedCount,
      eliminatedCount: pareto.eliminatedCount,
      degraded,
      fallbackReason,
    },
    constraints: {
      maxCostUsd: input.maxCostUsd ?? null,
      maxLatencyMs: input.maxLatencyMs ?? null,
    },
  };

  const record = await deps.repository.createRecord(F10_FEATURE_KEY, {
    id: recordId,
    tenantId: principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED" : "ROUTED",
    payloadJson: storedPayload,
    auditChecksum,
    degraded,
    extraMetaJson: {
      payloadHash,
      contract: F10_CONTRACT_ID,
      dlpMode: dlp.mode,
      fallbackReason,
      traceSignature,
      vaultEncrypted,
    },
  });

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F10_FEATURE_ID,
    actorId: principal.actorId,
    action: degraded ? "AI_ROUTE_DEGRADED" : "AI_ROUTE_CREATED",
    costUnits: Math.max(1, Math.round(effectiveModel.costPer1kUsd * 1000)),
    auditChecksum,
    prevChecksum,
  });

  const cloudEvent = buildCloudEvent({
    type: F10_EVENT_TYPE,
    source: F10_EVENT_SOURCE,
    subject: record.id,
    traceparent,
    data: {
      featureId: F10_FEATURE_ID,
      contract: F10_CONTRACT_ID,
      action: "CREATED",
      tenantId: principal.tenantId,
      recordId: record.id,
      selectedModelId: effectiveModel.modelId,
      provider: effectiveModel.provider,
      dlpMode: dlp.mode,
      dlpFindings: dlp.totalMatches,
      degraded,
      fallbackReason,
      auditChecksum,
      traceSignature,
      vaultEncrypted,
    },
  });

  const safeRecord = sanitizeRecordForRead(record);
  const safeDlp: DlpScanResult = {
    ...dlp,
    sanitizedText: dlp.redactedText,
  };

  if (input.streamSse) {
    return createSseProgressResponse([
      {
        event: "dlp.scanned",
        id: `${safeRecord.id}:1`,
        data: {
          mode: safeDlp.mode,
          hasFindings: safeDlp.hasFindings,
          totalMatches: safeDlp.totalMatches,
          redactedCount: safeDlp.redactedCount,
          findings: safeDlp.findings,
          vaultEncrypted,
        },
      },
      {
        event: "pareto.selected",
        id: `${safeRecord.id}:2`,
        data: {
          selectedModel: effectiveModel,
          paretoScore: pareto.paretoScore,
          withinConstraints: pareto.withinConstraints,
          degraded,
          fallbackReason,
        },
      },
      {
        event: "routing.completed",
        id: `${safeRecord.id}:3`,
        data: {
          record: safeRecord,
          traceSignature,
          vaultEncrypted,
          ledgerEntry,
          cloudEvent,
          serverMs: measureServerMs(startMs),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      ok: true,
      featureId: F10_FEATURE_ID,
      contract: F10_CONTRACT_ID,
      record: safeRecord,
      dlp: safeDlp,
      pareto,
      degraded,
      fallbackReason,
      traceSignature,
      vaultEncrypted,
      ledgerEntry,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    },
    201
  );
};

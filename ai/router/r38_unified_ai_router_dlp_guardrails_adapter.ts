import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const OWN04_CONTRACT_ID = "contracts.ai.router.openai.v1" as const;
export const R38_EVENT_TYPE =
  "com.atelier.r05.r38_unified_ai_router_dlp_guardrails.v1" as const;
export const R38_ROUTE_PATH =
  "/api/v2/rj_webstudio/r38-unified-ai-router-dlp-guardrails" as const;
export const R38_ENTITY_TABLE = "rj_webstudio_ai_routing_traces_f10" as const;

export const R38_OWNERSHIP_METADATA = {
  pattern: "THIN-ADAPTER",
  owner: "R38",
  sesTag: "SES-5",
  reuseRef: "R05-E002",
} as const;

export type DlpMode = "redact" | "block" | "audit";

export type ChatMessageRole = "system" | "user" | "assistant" | "tool";

export interface Own04ChatMessage {
  readonly role: ChatMessageRole;
  readonly content: string;
}

export interface Own04RoutingRequest {
  readonly contract: typeof OWN04_CONTRACT_ID;
  readonly tenantId: string;
  readonly actorId: string;
  readonly messages: readonly Own04ChatMessage[];
  readonly maxCostUsd: number;
  readonly maxLatencyMs: number;
  readonly minQualityScore: number;
  readonly dlpMode: DlpMode;
  readonly idempotencyKey: string;
  readonly modelHint?: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export type DlpFindingType =
  | "aws_access_key"
  | "bearer_token"
  | "api_key"
  | "ssn"
  | "credit_card"
  | "email"
  | "phone";

export type DlpSeverity = "low" | "medium" | "high" | "critical";

export interface DlpFinding {
  readonly type: DlpFindingType;
  readonly severity: DlpSeverity;
  readonly messageIndex: number;
  readonly start: number;
  readonly end: number;
  readonly redactionToken: string;
}

export interface DlpScanResult {
  readonly mode: DlpMode;
  readonly blocked: boolean;
  readonly hasFindings: boolean;
  readonly hasHighSeverityFindings: boolean;
  readonly findings: readonly DlpFinding[];
  readonly sanitizedMessages: readonly Own04ChatMessage[];
  readonly redactionCount: number;
}

export interface AiModelCandidate {
  readonly id: string;
  readonly provider: string;
  readonly model: string;
  readonly costPer1kTokensUsd: number;
  readonly p95LatencyMs: number;
  readonly qualityScore: number;
  readonly region: string;
  readonly available?: boolean;
}

export interface ParetoRoutingConstraints {
  readonly maxCostUsd: number;
  readonly maxLatencyMs: number;
  readonly minQualityScore: number;
  readonly modelHint?: string;
}

export interface ParetoSelectionResult {
  readonly selected: AiModelCandidate;
  readonly frontier: readonly AiModelCandidate[];
  readonly dominatedIds: readonly string[];
  readonly eligibleCount: number;
  readonly score: number;
  readonly constraintRelaxed: boolean;
}

export type RebacAction = "ai_router:route" | "ai_router:read_traces";

export interface RebacAuthorizationContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly targetTenantId: string;
  readonly action: RebacAction;
}

export type RebacAuthorizer = (ctx: RebacAuthorizationContext) => boolean;

export interface UpstreamR38RouteInput {
  readonly request: Own04RoutingRequest;
  readonly sanitizedMessages: readonly Own04ChatMessage[];
  readonly candidates: readonly AiModelCandidate[];
}

export interface UpstreamR38RouteOutput {
  readonly selectedModelId: string;
  readonly providerTraceId: string;
  readonly latencyMs: number;
}

export type UpstreamR38Provider = (
  input: UpstreamR38RouteInput
) => Promise<UpstreamR38RouteOutput> | UpstreamR38RouteOutput;

export interface R38RoutingTraceRecord {
  readonly traceId: string;
  readonly entity: typeof R38_ENTITY_TABLE;
  readonly contract: typeof OWN04_CONTRACT_ID;
  readonly tenantId: string;
  readonly actorId: string;
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly selectedModel: AiModelCandidate;
  readonly paretoFrontierIds: readonly string[];
  readonly dominatedModelIds: readonly string[];
  readonly dlp: DlpScanResult;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly providerTraceId: string | null;
  readonly overheadMs: number;
  readonly createdAt: string;
  readonly replayed: boolean;
}

export interface R38EventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof R38_EVENT_TYPE;
  readonly time: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly traceId: string | null;
    readonly selectedModelId: string | null;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
    readonly dlpMode: DlpMode | null;
    readonly dlpBlocked: boolean;
    readonly dlpFindingCount: number;
    readonly overheadMs: number;
    readonly status: "routed" | "replayed" | "blocked" | "denied";
  };
}

export type R38EventSink = (event: R38EventEnvelope) => void;

export interface R38AdapterOptions {
  readonly candidates?: readonly AiModelCandidate[];
  readonly authorizer?: RebacAuthorizer;
  readonly upstreamProvider?: UpstreamR38Provider;
  readonly eventSink?: R38EventSink;
  readonly maxEventBufferSize?: number;
  readonly circuitFailureThreshold?: number;
  readonly circuitResetTimeoutMs?: number;
}

export type R38RouteOutcome =
  | {
      readonly status: 200;
      readonly body: {
        readonly contract: typeof OWN04_CONTRACT_ID;
        readonly entity: typeof R38_ENTITY_TABLE;
        readonly trace: R38RoutingTraceRecord;
      };
    }
  | {
      readonly status: 400;
      readonly body: {
        readonly code: "INVALID_OWN04_PAYLOAD";
        readonly error: string;
        readonly details: readonly string[];
      };
    }
  | {
      readonly status: 403;
      readonly body: {
        readonly code: "TENANT_ACCESS_DENIED";
        readonly error: string;
      };
    }
  | {
      readonly status: 409;
      readonly body: {
        readonly code: "IDEMPOTENCY_CONFLICT";
        readonly error: string;
      };
    }
  | {
      readonly status: 422;
      readonly body: {
        readonly code: "DLP_POLICY_BLOCKED";
        readonly error: string;
        readonly dlp: DlpScanResult;
      };
    };

export const DEFAULT_AI_MODEL_CANDIDATES: readonly AiModelCandidate[] = [
  {
    id: "r38-nano-fast",
    provider: "openai-compat",
    model: "gpt-4.1-nano",
    costPer1kTokensUsd: 0.0002,
    p95LatencyMs: 180,
    qualityScore: 0.78,
    region: "us-east-1",
    available: true,
  },
  {
    id: "r38-mini-balanced",
    provider: "openai-compat",
    model: "gpt-4.1-mini",
    costPer1kTokensUsd: 0.0008,
    p95LatencyMs: 320,
    qualityScore: 0.89,
    region: "us-east-1",
    available: true,
  },
  {
    id: "r38-pro-frontier",
    provider: "openai-compat",
    model: "gpt-4.1",
    costPer1kTokensUsd: 0.005,
    p95LatencyMs: 750,
    qualityScore: 0.96,
    region: "us-east-1",
    available: true,
  },
  {
    id: "r38-legacy-dominated",
    provider: "openai-compat",
    model: "gpt-3.5-legacy",
    costPer1kTokensUsd: 0.002,
    p95LatencyMs: 520,
    qualityScore: 0.74,
    region: "us-west-2",
    available: true,
  },
];

const VALID_ROLES = new Set<string>(["system", "user", "assistant", "tool"]);
const VALID_DLP_MODES = new Set<string>(["redact", "block", "audit"]);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

export const validateOwn04RoutingRequest = (
  payload: unknown
): ValidationResult<Own04RoutingRequest> => {
  if (!isRecord(payload)) {
    return { ok: false, errors: ["Request payload must be a JSON object."] };
  }

  const errors: string[] = [];

  if (
    payload.contract !== undefined &&
    payload.contract !== OWN04_CONTRACT_ID
  ) {
    errors.push(`contract must be "${OWN04_CONTRACT_ID}".`);
  }

  if (!isNonEmptyString(payload.tenantId)) {
    errors.push("tenantId must be a non-empty string.");
  }

  if (!isNonEmptyString(payload.actorId)) {
    errors.push("actorId must be a non-empty string.");
  }

  if (
    !isNonEmptyString(payload.idempotencyKey) ||
    payload.idempotencyKey.trim().length > 128
  ) {
    errors.push("idempotencyKey must be a non-empty string (<= 128 chars).");
  }

  if (
    typeof payload.dlpMode !== "string" ||
    !VALID_DLP_MODES.has(payload.dlpMode)
  ) {
    errors.push('dlpMode must be one of "redact", "block", or "audit".');
  }

  if (
    typeof payload.maxCostUsd !== "number" ||
    !Number.isFinite(payload.maxCostUsd) ||
    payload.maxCostUsd <= 0
  ) {
    errors.push("maxCostUsd must be a positive finite number.");
  }

  if (
    typeof payload.maxLatencyMs !== "number" ||
    !Number.isFinite(payload.maxLatencyMs) ||
    payload.maxLatencyMs <= 0
  ) {
    errors.push("maxLatencyMs must be a positive finite number.");
  }

  if (
    typeof payload.minQualityScore !== "number" ||
    !Number.isFinite(payload.minQualityScore) ||
    payload.minQualityScore < 0 ||
    payload.minQualityScore > 1
  ) {
    errors.push("minQualityScore must be a finite number between 0 and 1.");
  }

  if (payload.modelHint !== undefined && !isNonEmptyString(payload.modelHint)) {
    errors.push("modelHint must be a non-empty string when provided.");
  }

  const validatedMessages: Own04ChatMessage[] = [];
  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    errors.push("messages must be a non-empty array.");
  } else {
    for (let idx = 0; idx < payload.messages.length; idx += 1) {
      const item: unknown = payload.messages[idx];
      if (!isRecord(item)) {
        errors.push(`messages[${idx}] must be an object.`);
        continue;
      }
      if (typeof item.role !== "string" || !VALID_ROLES.has(item.role)) {
        errors.push(
          `messages[${idx}].role must be one of system, user, assistant, or tool.`
        );
      }
      if (typeof item.content !== "string" || item.content.length === 0) {
        errors.push(`messages[${idx}].content must be a non-empty string.`);
      }
      if (
        typeof item.role === "string" &&
        VALID_ROLES.has(item.role) &&
        typeof item.content === "string" &&
        item.content.length > 0
      ) {
        validatedMessages.push({
          role: item.role as ChatMessageRole,
          content: item.content,
        });
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      contract: OWN04_CONTRACT_ID,
      tenantId: (payload.tenantId as string).trim(),
      actorId: (payload.actorId as string).trim(),
      messages: validatedMessages,
      maxCostUsd: payload.maxCostUsd as number,
      maxLatencyMs: payload.maxLatencyMs as number,
      minQualityScore: payload.minQualityScore as number,
      dlpMode: payload.dlpMode as DlpMode,
      idempotencyKey: (payload.idempotencyKey as string).trim(),
      ...(payload.modelHint !== undefined
        ? { modelHint: (payload.modelHint as string).trim() }
        : {}),
    },
  };
};

interface DlpRule {
  readonly type: DlpFindingType;
  readonly severity: DlpSeverity;
  readonly redactionToken: string;
  readonly pattern: RegExp;
  readonly validate?: (match: string) => boolean;
}

const SEVERITY_RANK: Readonly<Record<DlpSeverity, number>> = {
  low: 1,
  medium: 2,
  high: 3,
  critical: 4,
};

const isValidLuhn = (raw: string): boolean => {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    const digit = Number.parseInt(digits[i] ?? "0", 10);
    let value = digit;
    if (shouldDouble) {
      value *= 2;
      if (value > 9) {
        value -= 9;
      }
    }
    sum += value;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
};

const DLP_RULES: readonly DlpRule[] = [
  {
    type: "aws_access_key",
    severity: "critical",
    redactionToken: "[REDACTED:AWS_ACCESS_KEY]",
    pattern: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    type: "bearer_token",
    severity: "critical",
    redactionToken: "[REDACTED:BEARER_TOKEN]",
    pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}\b/g,
  },
  {
    type: "api_key",
    severity: "critical",
    redactionToken: "[REDACTED:API_KEY]",
    pattern:
      /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/g,
  },
  {
    type: "ssn",
    severity: "high",
    redactionToken: "[REDACTED:SSN]",
    pattern: /\b\d{3}-\d{2}-\d{4}\b/g,
  },
  {
    type: "credit_card",
    severity: "high",
    redactionToken: "[REDACTED:CREDIT_CARD]",
    pattern: /\b(?:\d[ -]?){13,19}\b/g,
    validate: isValidLuhn,
  },
  {
    type: "email",
    severity: "medium",
    redactionToken: "[REDACTED:EMAIL]",
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    type: "phone",
    severity: "low",
    redactionToken: "[REDACTED:PHONE]",
    pattern:
      /(?<!\d)(?:\+1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}(?!\d)/g,
  },
];

export const scanAndRedactDlp = (
  messages: readonly Own04ChatMessage[],
  mode: DlpMode
): DlpScanResult => {
  const allFindings: DlpFinding[] = [];
  const sanitizedMessages: Own04ChatMessage[] = [];
  let redactionCount = 0;

  for (let msgIdx = 0; msgIdx < messages.length; msgIdx += 1) {
    const message = messages[msgIdx];
    if (!message) {
      continue;
    }

    const rawMatches: DlpFinding[] = [];
    for (const rule of DLP_RULES) {
      rule.pattern.lastIndex = 0;
      let match = rule.pattern.exec(message.content);
      while (match !== null) {
        const matchedText = match[0];
        if (!rule.validate || rule.validate(matchedText)) {
          rawMatches.push({
            type: rule.type,
            severity: rule.severity,
            messageIndex: msgIdx,
            start: match.index,
            end: match.index + matchedText.length,
            redactionToken: rule.redactionToken,
          });
        }
        match = rule.pattern.exec(message.content);
      }
    }

    rawMatches.sort((a, b) => {
      if (a.start !== b.start) {
        return a.start - b.start;
      }
      return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
    });

    const resolvedMatches: DlpFinding[] = [];
    let lastEnd = -1;
    for (const finding of rawMatches) {
      if (finding.start >= lastEnd) {
        resolvedMatches.push(finding);
        lastEnd = finding.end;
      }
    }

    allFindings.push(...resolvedMatches);

    if (mode === "audit" || resolvedMatches.length === 0) {
      sanitizedMessages.push({
        role: message.role,
        content: message.content,
      });
      continue;
    }

    let cursor = 0;
    let output = "";
    for (const finding of resolvedMatches) {
      output += message.content.slice(cursor, finding.start);
      output += finding.redactionToken;
      cursor = finding.end;
      redactionCount += 1;
    }
    output += message.content.slice(cursor);

    sanitizedMessages.push({
      role: message.role,
      content: output,
    });
  }

  const hasHighSeverityFindings = allFindings.some(
    (finding) => finding.severity === "high" || finding.severity === "critical"
  );

  return {
    mode,
    blocked: mode === "block" && hasHighSeverityFindings,
    hasFindings: allFindings.length > 0,
    hasHighSeverityFindings,
    findings: allFindings,
    sanitizedMessages,
    redactionCount,
  };
};

const dominates = (a: AiModelCandidate, b: AiModelCandidate): boolean => {
  const noWorse =
    a.costPer1kTokensUsd <= b.costPer1kTokensUsd &&
    a.p95LatencyMs <= b.p95LatencyMs &&
    a.qualityScore >= b.qualityScore;
  const strictlyBetter =
    a.costPer1kTokensUsd < b.costPer1kTokensUsd ||
    a.p95LatencyMs < b.p95LatencyMs ||
    a.qualityScore > b.qualityScore;
  return noWorse && strictlyBetter;
};

const scoreCandidate = (
  candidate: AiModelCandidate,
  constraints: ParetoRoutingConstraints
): number => {
  const costRatio = candidate.costPer1kTokensUsd / constraints.maxCostUsd;
  const latencyRatio = candidate.p95LatencyMs / constraints.maxLatencyMs;
  const costScore = Math.max(0, 1 - costRatio);
  const latencyScore = Math.max(0, 1 - latencyRatio);
  const qualityScore = candidate.qualityScore;
  const hintBonus =
    constraints.modelHint !== undefined &&
    (candidate.id === constraints.modelHint ||
      candidate.model === constraints.modelHint)
      ? 0.05
      : 0;
  return Number(
    (
      0.35 * costScore +
      0.3 * latencyScore +
      0.35 * qualityScore +
      hintBonus
    ).toFixed(6)
  );
};

const constraintViolationDistance = (
  candidate: AiModelCandidate,
  constraints: ParetoRoutingConstraints
): number => {
  const costExcess = Math.max(
    0,
    (candidate.costPer1kTokensUsd - constraints.maxCostUsd) /
      constraints.maxCostUsd
  );
  const latencyExcess = Math.max(
    0,
    (candidate.p95LatencyMs - constraints.maxLatencyMs) /
      constraints.maxLatencyMs
  );
  const qualityDeficit = Math.max(
    0,
    constraints.minQualityScore - candidate.qualityScore
  );
  return costExcess + latencyExcess + qualityDeficit * 2;
};

export const selectParetoModelRoute = (
  candidates: readonly AiModelCandidate[],
  constraints: ParetoRoutingConstraints
): ParetoSelectionResult => {
  const available = candidates.filter(
    (candidate) => candidate.available !== false
  );
  if (available.length === 0) {
    throw new Error("No available AI model candidates for Pareto routing.");
  }

  const frontier: AiModelCandidate[] = [];
  const dominatedIds: string[] = [];

  for (const candidate of available) {
    const isDominated = available.some(
      (other) => other.id !== candidate.id && dominates(other, candidate)
    );
    if (isDominated) {
      dominatedIds.push(candidate.id);
    } else {
      frontier.push(candidate);
    }
  }

  const eligible = frontier.filter(
    (candidate) =>
      candidate.costPer1kTokensUsd <= constraints.maxCostUsd &&
      candidate.p95LatencyMs <= constraints.maxLatencyMs &&
      candidate.qualityScore >= constraints.minQualityScore
  );

  if (eligible.length > 0) {
    const ranked = [...eligible].sort((a, b) => {
      const diff =
        scoreCandidate(b, constraints) - scoreCandidate(a, constraints);
      if (diff !== 0) {
        return diff;
      }
      return a.id.localeCompare(b.id);
    });
    const best = ranked[0] as AiModelCandidate;
    return {
      selected: best,
      frontier,
      dominatedIds,
      eligibleCount: eligible.length,
      score: scoreCandidate(best, constraints),
      constraintRelaxed: false,
    };
  }

  const relaxedRanked = [...frontier].sort((a, b) => {
    const distDiff =
      constraintViolationDistance(a, constraints) -
      constraintViolationDistance(b, constraints);
    if (distDiff !== 0) {
      return distDiff;
    }
    return a.id.localeCompare(b.id);
  });
  const fallbackBest = relaxedRanked[0] as AiModelCandidate;
  return {
    selected: fallbackBest,
    frontier,
    dominatedIds,
    eligibleCount: 0,
    score: scoreCandidate(fallbackBest, constraints),
    constraintRelaxed: true,
  };
};

const computeRequestFingerprint = (request: Own04RoutingRequest): string => {
  const canonical = JSON.stringify({
    contract: request.contract,
    tenantId: request.tenantId,
    actorId: request.actorId,
    messages: request.messages,
    maxCostUsd: request.maxCostUsd,
    maxLatencyMs: request.maxLatencyMs,
    minQualityScore: request.minQualityScore,
    dlpMode: request.dlpMode,
    modelHint: request.modelHint ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

const defaultRebacAuthorizer: RebacAuthorizer = (ctx) => {
  if (!isNonEmptyString(ctx.tenantId) || !isNonEmptyString(ctx.actorId)) {
    return false;
  }
  if (ctx.tenantId !== ctx.targetTenantId) {
    return false;
  }
  if (ctx.actorId.startsWith("unauthorized:")) {
    return false;
  }
  return true;
};

export class R38UnifiedAiRouterDlpAdapter {
  private readonly candidates: readonly AiModelCandidate[];
  private readonly authorizer: RebacAuthorizer;
  private readonly upstreamProvider: UpstreamR38Provider | undefined;
  private readonly eventSink: R38EventSink | undefined;
  private readonly maxEventBufferSize: number;
  private readonly circuitFailureThreshold: number;
  private readonly circuitResetTimeoutMs: number;

  private readonly tracesByTenant: Map<
    string,
    Map<string, R38RoutingTraceRecord>
  >;
  private readonly idempotencyByTenant: Map<string, Map<string, string>>;
  private readonly eventRingBuffer: R38EventEnvelope[];
  private consecutiveFailures: number;
  private circuitOpenedAtMs: number | null;

  public constructor(options: R38AdapterOptions = {}) {
    this.candidates = options.candidates ?? DEFAULT_AI_MODEL_CANDIDATES;
    this.authorizer = options.authorizer ?? defaultRebacAuthorizer;
    this.upstreamProvider = options.upstreamProvider;
    this.eventSink = options.eventSink;
    this.maxEventBufferSize = options.maxEventBufferSize ?? 256;
    this.circuitFailureThreshold = options.circuitFailureThreshold ?? 2;
    this.circuitResetTimeoutMs = options.circuitResetTimeoutMs ?? 30_000;

    this.tracesByTenant = new Map();
    this.idempotencyByTenant = new Map();
    this.eventRingBuffer = [];
    this.consecutiveFailures = 0;
    this.circuitOpenedAtMs = null;
  }

  private emitEvent(event: R38EventEnvelope): void {
    this.eventRingBuffer.push(event);
    if (this.eventRingBuffer.length > this.maxEventBufferSize) {
      this.eventRingBuffer.shift();
    }
    if (this.eventSink) {
      this.eventSink(event);
    }
  }

  private getTenantTraceMap(
    tenantId: string
  ): Map<string, R38RoutingTraceRecord> {
    let map = this.tracesByTenant.get(tenantId);
    if (!map) {
      map = new Map();
      this.tracesByTenant.set(tenantId, map);
    }
    return map;
  }

  private getTenantIdempotencyMap(tenantId: string): Map<string, string> {
    let map = this.idempotencyByTenant.get(tenantId);
    if (!map) {
      map = new Map();
      this.idempotencyByTenant.set(tenantId, map);
    }
    return map;
  }

  private isCircuitOpen(nowMs: number): boolean {
    if (this.circuitOpenedAtMs === null) {
      return false;
    }
    if (nowMs - this.circuitOpenedAtMs >= this.circuitResetTimeoutMs) {
      this.circuitOpenedAtMs = null;
      this.consecutiveFailures = 0;
      return false;
    }
    return true;
  }

  public authorize(ctx: RebacAuthorizationContext): boolean {
    if (ctx.tenantId !== ctx.targetTenantId) {
      return false;
    }
    return this.authorizer(ctx);
  }

  public getEvents(): readonly R38EventEnvelope[] {
    return [...this.eventRingBuffer];
  }

  public listTenantTraces(
    authTenantId: string,
    actorId: string,
    targetTenantId: string
  ):
    | { readonly ok: true; readonly traces: readonly R38RoutingTraceRecord[] }
    | { readonly ok: false; readonly code: "TENANT_ACCESS_DENIED" } {
    if (
      !this.authorize({
        tenantId: authTenantId,
        actorId,
        targetTenantId,
        action: "ai_router:read_traces",
      })
    ) {
      return { ok: false, code: "TENANT_ACCESS_DENIED" };
    }
    const map = this.tracesByTenant.get(targetTenantId);
    return {
      ok: true,
      traces: map ? [...map.values()] : [],
    };
  }

  public getTenantTrace(
    authTenantId: string,
    actorId: string,
    targetTenantId: string,
    traceId: string
  ):
    | { readonly ok: true; readonly trace: R38RoutingTraceRecord | null }
    | { readonly ok: false; readonly code: "TENANT_ACCESS_DENIED" } {
    if (
      !this.authorize({
        tenantId: authTenantId,
        actorId,
        targetTenantId,
        action: "ai_router:read_traces",
      })
    ) {
      return { ok: false, code: "TENANT_ACCESS_DENIED" };
    }
    const map = this.tracesByTenant.get(targetTenantId);
    return {
      ok: true,
      trace: map?.get(traceId) ?? null,
    };
  }

  public async routeRequest(
    rawPayload: unknown,
    authContext?: { readonly tenantId: string; readonly actorId: string }
  ): Promise<R38RouteOutcome> {
    const startMs = performance.now();
    const validation = validateOwn04RoutingRequest(rawPayload);
    if (!validation.ok) {
      return {
        status: 400,
        body: {
          code: "INVALID_OWN04_PAYLOAD",
          error: "Request failed OWN-04 contract validation.",
          details: validation.errors,
        },
      };
    }

    const req = validation.value;
    const effectiveTenantId = authContext?.tenantId ?? req.tenantId;
    const effectiveActorId = authContext?.actorId ?? req.actorId;

    if (
      !this.authorize({
        tenantId: effectiveTenantId,
        actorId: effectiveActorId,
        targetTenantId: req.tenantId,
        action: "ai_router:route",
      })
    ) {
      const overheadMs = Number((performance.now() - startMs).toFixed(4));
      this.emitEvent({
        specversion: "1.0",
        id: randomUUID(),
        source: R38_ROUTE_PATH,
        type: R38_EVENT_TYPE,
        time: new Date().toISOString(),
        tenantId: req.tenantId,
        actorId: effectiveActorId,
        datacontenttype: "application/json",
        data: {
          traceId: null,
          selectedModelId: null,
          degraded: false,
          fallbackReason: null,
          dlpMode: req.dlpMode,
          dlpBlocked: false,
          dlpFindingCount: 0,
          overheadMs,
          status: "denied",
        },
      });
      return {
        status: 403,
        body: {
          code: "TENANT_ACCESS_DENIED",
          error: "Actor is not authorized to access the requested tenant.",
        },
      };
    }

    const fingerprint = computeRequestFingerprint(req);
    const tenantTraces = this.getTenantTraceMap(req.tenantId);
    const tenantIdempotency = this.getTenantIdempotencyMap(req.tenantId);
    const existingTraceId = tenantIdempotency.get(req.idempotencyKey);

    if (existingTraceId !== undefined) {
      const existingTrace = tenantTraces.get(existingTraceId);
      if (existingTrace) {
        if (existingTrace.requestFingerprint !== fingerprint) {
          return {
            status: 409,
            body: {
              code: "IDEMPOTENCY_CONFLICT",
              error:
                "Idempotency key was already used with a different request payload.",
            },
          };
        }

        const replayedTrace: R38RoutingTraceRecord = {
          ...existingTrace,
          replayed: true,
        };
        const overheadMs = Number((performance.now() - startMs).toFixed(4));
        this.emitEvent({
          specversion: "1.0",
          id: randomUUID(),
          source: R38_ROUTE_PATH,
          type: R38_EVENT_TYPE,
          time: new Date().toISOString(),
          tenantId: req.tenantId,
          actorId: req.actorId,
          datacontenttype: "application/json",
          data: {
            traceId: replayedTrace.traceId,
            selectedModelId: replayedTrace.selectedModel.id,
            degraded: replayedTrace.degraded,
            fallbackReason: replayedTrace.fallbackReason,
            dlpMode: req.dlpMode,
            dlpBlocked: false,
            dlpFindingCount: replayedTrace.dlp.findings.length,
            overheadMs,
            status: "replayed",
          },
        });
        return {
          status: 200,
          body: {
            contract: OWN04_CONTRACT_ID,
            entity: R38_ENTITY_TABLE,
            trace: replayedTrace,
          },
        };
      }
    }

    const dlp = scanAndRedactDlp(req.messages, req.dlpMode);
    if (dlp.blocked) {
      const overheadMs = Number((performance.now() - startMs).toFixed(4));
      this.emitEvent({
        specversion: "1.0",
        id: randomUUID(),
        source: R38_ROUTE_PATH,
        type: R38_EVENT_TYPE,
        time: new Date().toISOString(),
        tenantId: req.tenantId,
        actorId: req.actorId,
        datacontenttype: "application/json",
        data: {
          traceId: null,
          selectedModelId: null,
          degraded: false,
          fallbackReason: null,
          dlpMode: req.dlpMode,
          dlpBlocked: true,
          dlpFindingCount: dlp.findings.length,
          overheadMs,
          status: "blocked",
        },
      });
      return {
        status: 422,
        body: {
          code: "DLP_POLICY_BLOCKED",
          error:
            "Request blocked by DLP guardrail due to high-severity secrets or PII.",
          dlp,
        },
      };
    }

    const pareto = selectParetoModelRoute(this.candidates, {
      maxCostUsd: req.maxCostUsd,
      maxLatencyMs: req.maxLatencyMs,
      minQualityScore: req.minQualityScore,
      modelHint: req.modelHint,
    });

    let selectedModel = pareto.selected;
    let degraded = false;
    let fallbackReason: string | null = null;
    let providerTraceId: string | null = null;

    if (this.upstreamProvider) {
      const nowMs = Date.now();
      if (this.isCircuitOpen(nowMs)) {
        degraded = true;
        fallbackReason = "UPSTREAM_R38_CIRCUIT_OPEN";
      } else {
        try {
          const upstreamResult = await this.upstreamProvider({
            request: req,
            sanitizedMessages: dlp.sanitizedMessages,
            candidates: pareto.frontier,
          });
          const matchedCandidate = this.candidates.find(
            (candidate) => candidate.id === upstreamResult.selectedModelId
          );
          if (matchedCandidate) {
            selectedModel = matchedCandidate;
          }
          providerTraceId = upstreamResult.providerTraceId;
          this.consecutiveFailures = 0;
          this.circuitOpenedAtMs = null;
        } catch (err) {
          this.consecutiveFailures += 1;
          if (this.consecutiveFailures >= this.circuitFailureThreshold) {
            this.circuitOpenedAtMs = Date.now();
          }
          degraded = true;
          const message =
            err instanceof Error ? err.message : "unknown upstream failure";
          fallbackReason = `UPSTREAM_R38_UNAVAILABLE: ${message}`;
        }
      }
    }

    const overheadMs = Number((performance.now() - startMs).toFixed(4));
    const traceId = `tr_${randomUUID()}`;
    const trace: R38RoutingTraceRecord = {
      traceId,
      entity: R38_ENTITY_TABLE,
      contract: OWN04_CONTRACT_ID,
      tenantId: req.tenantId,
      actorId: req.actorId,
      idempotencyKey: req.idempotencyKey,
      requestFingerprint: fingerprint,
      selectedModel,
      paretoFrontierIds: pareto.frontier.map((item) => item.id),
      dominatedModelIds: pareto.dominatedIds,
      dlp,
      degraded,
      fallbackReason,
      providerTraceId,
      overheadMs,
      createdAt: new Date().toISOString(),
      replayed: false,
    };

    tenantTraces.set(traceId, trace);
    tenantIdempotency.set(req.idempotencyKey, traceId);

    this.emitEvent({
      specversion: "1.0",
      id: randomUUID(),
      source: R38_ROUTE_PATH,
      type: R38_EVENT_TYPE,
      time: trace.createdAt,
      tenantId: req.tenantId,
      actorId: req.actorId,
      datacontenttype: "application/json",
      data: {
        traceId: trace.traceId,
        selectedModelId: trace.selectedModel.id,
        degraded: trace.degraded,
        fallbackReason: trace.fallbackReason,
        dlpMode: req.dlpMode,
        dlpBlocked: false,
        dlpFindingCount: dlp.findings.length,
        overheadMs,
        status: "routed",
      },
    });

    return {
      status: 200,
      body: {
        contract: OWN04_CONTRACT_ID,
        entity: R38_ENTITY_TABLE,
        trace,
      },
    };
  }
}

export const createR38AiRouterAdapter = (
  options?: R38AdapterOptions
): R38UnifiedAiRouterDlpAdapter => {
  return new R38UnifiedAiRouterDlpAdapter(options);
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-r38-contract": OWN04_CONTRACT_ID,
      "x-r38-owner": R38_OWNERSHIP_METADATA.owner,
    },
  });
};

export const handleR38AiRouterRequest = async (
  request: Request,
  adapter: R38UnifiedAiRouterDlpAdapter
): Promise<Response> => {
  const method = request.method.toUpperCase();

  if (method === "GET") {
    const url = new URL(request.url);
    const headerTenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
    const queryTenantId = url.searchParams.get("tenantId")?.trim() ?? "";
    const targetTenantId = queryTenantId || headerTenantId;
    const authTenantId = headerTenantId || queryTenantId;
    const actorId =
      request.headers.get("x-actor-id")?.trim() ??
      url.searchParams.get("actorId")?.trim() ??
      "";
    const traceId = url.searchParams.get("traceId")?.trim() ?? "";

    if (!targetTenantId || !actorId) {
      return jsonResponse(
        {
          code: "TENANT_ACCESS_DENIED",
          error: "Missing tenantId or actorId authorization context.",
        },
        403
      );
    }

    if (traceId) {
      const singleResult = adapter.getTenantTrace(
        authTenantId,
        actorId,
        targetTenantId,
        traceId
      );
      if (!singleResult.ok) {
        return jsonResponse(
          {
            code: "TENANT_ACCESS_DENIED",
            error: "Actor is not authorized to read traces for this tenant.",
          },
          403
        );
      }
      if (!singleResult.trace) {
        return jsonResponse(
          {
            code: "TRACE_NOT_FOUND",
            error: "Routing trace not found for tenant.",
          },
          404
        );
      }
      return jsonResponse(
        {
          contract: OWN04_CONTRACT_ID,
          entity: R38_ENTITY_TABLE,
          tenantId: targetTenantId,
          trace: singleResult.trace,
        },
        200
      );
    }

    const listResult = adapter.listTenantTraces(
      authTenantId,
      actorId,
      targetTenantId
    );
    if (!listResult.ok) {
      return jsonResponse(
        {
          code: "TENANT_ACCESS_DENIED",
          error: "Actor is not authorized to list traces for this tenant.",
        },
        403
      );
    }

    return jsonResponse(
      {
        contract: OWN04_CONTRACT_ID,
        entity: R38_ENTITY_TABLE,
        tenantId: targetTenantId,
        traces: listResult.traces,
      },
      200
    );
  }

  if (method === "POST") {
    let payload: unknown;
    try {
      payload = await request.json();
    } catch {
      return jsonResponse(
        {
          code: "INVALID_OWN04_PAYLOAD",
          error: "Request body must be valid JSON.",
          details: ["Malformed JSON payload."],
        },
        400
      );
    }

    const headerTenantId = request.headers.get("x-tenant-id")?.trim();
    const headerActorId = request.headers.get("x-actor-id")?.trim();
    const authContext =
      headerTenantId && headerActorId
        ? { tenantId: headerTenantId, actorId: headerActorId }
        : undefined;

    const outcome = await adapter.routeRequest(payload, authContext);
    return jsonResponse(outcome.body, outcome.status);
  }

  return jsonResponse(
    {
      code: "METHOD_NOT_ALLOWED",
      error: `HTTP method ${method} is not supported on ${R38_ROUTE_PATH}.`,
    },
    405
  );
};

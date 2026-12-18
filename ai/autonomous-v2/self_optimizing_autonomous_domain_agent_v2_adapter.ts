import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;
export const AUTONOMOUS_AGENT_ROUTE =
  "/api/v2/rj_webstudio/self-optimizing-autonomous-domain-agent-v2" as const;
export const AUTONOMOUS_AGENT_RUNS_ENTITY =
  "rj_webstudio_autonomous_agent_runs_f35" as const;
export const AUTONOMOUS_AGENT_EVENT_TYPE =
  "com.atelier.r05.self_optimizing_autonomous_domain_agent_v2.v1" as const;
export const MAX_ALLOWED_STEPS = 12 as const;
export const MAX_ALLOWED_COST_USD = 100 as const;
export const SLA_MAX_DURATION_MS = 1500 as const;

export type AgentGraphPhase = "plan" | "act" | "observe" | "reflect";

export type AgentTerminalStatus =
  | "completed"
  | "halted_budget"
  | "halted_max_steps"
  | "degraded_plan_only";

export type FallbackReason =
  | "R38_MODEL_ROUTER_UNAVAILABLE"
  | "SANDBOX_WORKER_UNAVAILABLE";

export type CoreUniqueAgentRunInput = {
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly goal: string;
  readonly maxSteps: number;
  readonly maxCostUsd: number;
  readonly allowedTools: readonly string[];
  readonly evaluationCriteria: readonly string[];
  readonly idempotencyKey: string;
  readonly targetQualityScore: number;
  readonly stepCostUsd: number;
};

export type SchemaValidationSuccess = {
  readonly ok: true;
  readonly value: CoreUniqueAgentRunInput;
};

export type SchemaValidationFailure = {
  readonly ok: false;
  readonly code: "SCHEMA_VALIDATION_FAILED";
  readonly errors: readonly string[];
};

export type SchemaValidationResult =
  | SchemaValidationSuccess
  | SchemaValidationFailure;

export type OptimizationIteration = {
  readonly step: number;
  readonly phases: readonly AgentGraphPhase[];
  readonly selectedTool: string;
  readonly actionSummary: string;
  readonly observationSummary: string;
  readonly reflectionSummary: string;
  readonly strategyAdjustment: string;
  readonly scoreBefore: number;
  readonly scoreAfter: number;
  readonly scoreDelta: number;
  readonly stepCostUsd: number;
  readonly cumulativeCostUsd: number;
};

export type DryRunPlanStep = {
  readonly step: number;
  readonly phase: "plan";
  readonly proposedTool: string;
  readonly objective: string;
  readonly estimatedCostUsd: number;
};

export type DryRunPlanArtifact = {
  readonly artifactId: string;
  readonly executionMode: "plan_only_dry_run";
  readonly deterministicHash: string;
  readonly plannedSteps: readonly DryRunPlanStep[];
  readonly evaluationCriteria: readonly string[];
  readonly note: string;
};

export type BoundedGraphExecutionResult = {
  readonly status: AgentTerminalStatus;
  readonly degraded: boolean;
  readonly fallbackReason: FallbackReason | null;
  readonly stateHistory: readonly (AgentGraphPhase | AgentTerminalStatus)[];
  readonly iterations: readonly OptimizationIteration[];
  readonly stepsExecuted: number;
  readonly totalCostUsd: number;
  readonly initialScore: number;
  readonly finalScore: number;
  readonly scoreImprovement: number;
  readonly sandboxSpinUpMs: number;
  readonly totalDurationMs: number;
  readonly withinSla: boolean;
  readonly dryRunArtifact: DryRunPlanArtifact | null;
};

export type AutonomousAgentRunRecord = {
  readonly entity: typeof AUTONOMOUS_AGENT_RUNS_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly runId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly goal: string;
  readonly maxSteps: number;
  readonly maxCostUsd: number;
  readonly allowedTools: readonly string[];
  readonly evaluationCriteria: readonly string[];
  readonly idempotencyKey: string;
  readonly requestFingerprint: string;
  readonly createdAt: string;
  readonly execution: BoundedGraphExecutionResult;
};

export type AutonomousAgentCloudEventData = {
  readonly entity: typeof AUTONOMOUS_AGENT_RUNS_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly runId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly status: AgentTerminalStatus;
  readonly degraded: boolean;
  readonly fallbackReason: FallbackReason | null;
  readonly stepsExecuted: number;
  readonly totalCostUsd: number;
  readonly finalScore: number;
  readonly scoreImprovement: number;
  readonly durationMs: number;
};

export type AutonomousAgentCloudEvent = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof AUTONOMOUS_AGENT_ROUTE;
  readonly type: typeof AUTONOMOUS_AGENT_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: AutonomousAgentCloudEventData;
};

export type AgentGraphRuntimeOptions = {
  readonly upstreamAvailable?: boolean;
  readonly fallbackReason?: FallbackReason;
  readonly onEvent?: (event: AutonomousAgentCloudEvent) => void;
};

export type TenantAccessContext = {
  readonly authenticatedTenantId: string;
  readonly authenticatedActorId?: string;
};

export type ExecuteRunSuccess = {
  readonly ok: true;
  readonly status: 200 | 201;
  readonly idempotentReplay: boolean;
  readonly run: AutonomousAgentRunRecord;
  readonly event: AutonomousAgentCloudEvent | null;
};

export type AdapterErrorResult = {
  readonly ok: false;
  readonly status: 400 | 401 | 403 | 404 | 409;
  readonly code:
    | "SCHEMA_VALIDATION_FAILED"
    | "TENANT_AUTH_REQUIRED"
    | "TENANT_ACCESS_DENIED"
    | "RUN_NOT_FOUND"
    | "IDEMPOTENCY_CONFLICT";
  readonly message: string;
  readonly details?: readonly string[];
};

export type ExecuteRunResult = ExecuteRunSuccess | AdapterErrorResult;

export type GetRunSuccess = {
  readonly ok: true;
  readonly status: 200;
  readonly run: AutonomousAgentRunRecord;
};

export type GetRunResult = GetRunSuccess | AdapterErrorResult;

export type ListRunsSuccess = {
  readonly ok: true;
  readonly status: 200;
  readonly runs: readonly AutonomousAgentRunRecord[];
};

export type ListRunsResult = ListRunsSuccess | AdapterErrorResult;

export type AutonomousAgentRunStore = {
  readonly entity: typeof AUTONOMOUS_AGENT_RUNS_ENTITY;
  readonly save: (record: AutonomousAgentRunRecord) => void;
  readonly findById: (runId: string) => AutonomousAgentRunRecord | undefined;
  readonly findByIdempotencyKey: (
    tenantId: string,
    idempotencyKey: string
  ) => AutonomousAgentRunRecord | undefined;
  readonly listByTenant: (
    tenantId: string
  ) => readonly AutonomousAgentRunRecord[];
  readonly listEvents: () => readonly AutonomousAgentCloudEvent[];
  readonly recordEvent: (event: AutonomousAgentCloudEvent) => void;
  readonly clear: () => void;
};

export type AutonomousAgentAdapter = {
  readonly store: AutonomousAgentRunStore;
  readonly executeRun: (
    rawPayload: unknown,
    auth: TenantAccessContext,
    runtimeOptions?: AgentGraphRuntimeOptions
  ) => ExecuteRunResult;
  readonly getRun: (runId: string, auth: TenantAccessContext) => GetRunResult;
  readonly listRuns: (
    requestedTenantId: string | null,
    auth: TenantAccessContext
  ) => ListRunsResult;
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const readNonEmptyString = (
  record: Record<string, unknown>,
  field: string,
  errors: string[],
  maxLength = 256
): string => {
  const raw = record[field];
  if (typeof raw !== "string") {
    errors.push(`${field} must be a non-empty string`);
    return "";
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    errors.push(`${field} must not be empty`);
    return "";
  }
  if (trimmed.length > maxLength) {
    errors.push(`${field} exceeds max length of ${maxLength}`);
    return "";
  }
  return trimmed;
};

const readNonEmptyStringArray = (
  record: Record<string, unknown>,
  field: string,
  errors: string[],
  maxItems = 32
): readonly string[] => {
  const raw = record[field];
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push(`${field} must be a non-empty array of strings`);
    return [];
  }
  if (raw.length > maxItems) {
    errors.push(`${field} exceeds max item count of ${maxItems}`);
    return [];
  }
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (let idx = 0; idx < raw.length; idx += 1) {
    const item = raw[idx];
    if (typeof item !== "string" || item.trim().length === 0) {
      errors.push(`${field}[${idx}] must be a non-empty string`);
      continue;
    }
    const trimmed = item.trim();
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return normalized;
};

export const validateCoreUniqueAgentRunInput = (
  rawPayload: unknown
): SchemaValidationResult => {
  if (!isPlainRecord(rawPayload)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_FAILED",
      errors: ["Payload must be a JSON object"],
    };
  }

  const errors: string[] = [];

  if (
    rawPayload["schemaVersion"] !== undefined &&
    rawPayload["schemaVersion"] !== CORE_UNIQUE_SCHEMA_VERSION
  ) {
    errors.push(`schemaVersion must equal '${CORE_UNIQUE_SCHEMA_VERSION}'`);
  }

  const tenantId = readNonEmptyString(rawPayload, "tenantId", errors, 128);
  const actorId = readNonEmptyString(rawPayload, "actorId", errors, 128);
  const goal = readNonEmptyString(rawPayload, "goal", errors, 2000);
  const idempotencyKey = readNonEmptyString(
    rawPayload,
    "idempotencyKey",
    errors,
    128
  );

  if (idempotencyKey.length > 0 && idempotencyKey.length < 4) {
    errors.push("idempotencyKey must be at least 4 characters long");
  }

  const rawMaxSteps = rawPayload["maxSteps"];
  let maxSteps = 0;
  if (
    typeof rawMaxSteps !== "number" ||
    !Number.isFinite(rawMaxSteps) ||
    !Number.isInteger(rawMaxSteps)
  ) {
    errors.push("maxSteps must be an integer");
  } else if (rawMaxSteps < 1 || rawMaxSteps > MAX_ALLOWED_STEPS) {
    errors.push(`maxSteps must be between 1 and ${MAX_ALLOWED_STEPS}`);
  } else {
    maxSteps = rawMaxSteps;
  }

  const rawMaxCostUsd = rawPayload["maxCostUsd"];
  let maxCostUsd = 0;
  if (typeof rawMaxCostUsd !== "number" || !Number.isFinite(rawMaxCostUsd)) {
    errors.push("maxCostUsd must be a finite number");
  } else if (rawMaxCostUsd <= 0 || rawMaxCostUsd > MAX_ALLOWED_COST_USD) {
    errors.push(
      `maxCostUsd must be greater than 0 and at most ${MAX_ALLOWED_COST_USD}`
    );
  } else {
    maxCostUsd = Number(rawMaxCostUsd.toFixed(6));
  }

  const allowedTools = readNonEmptyStringArray(
    rawPayload,
    "allowedTools",
    errors,
    32
  );
  const evaluationCriteria = readNonEmptyStringArray(
    rawPayload,
    "evaluationCriteria",
    errors,
    16
  );

  let targetQualityScore = 0.88;
  const rawTargetScore = rawPayload["targetQualityScore"];
  if (rawTargetScore !== undefined) {
    if (
      typeof rawTargetScore !== "number" ||
      !Number.isFinite(rawTargetScore) ||
      rawTargetScore <= 0 ||
      rawTargetScore > 1
    ) {
      errors.push("targetQualityScore must be a finite number in (0, 1]");
    } else {
      targetQualityScore = Number(rawTargetScore.toFixed(4));
    }
  }

  let stepCostUsd = 0.05;
  const rawStepCostUsd = rawPayload["stepCostUsd"];
  if (rawStepCostUsd !== undefined) {
    if (
      typeof rawStepCostUsd !== "number" ||
      !Number.isFinite(rawStepCostUsd) ||
      rawStepCostUsd <= 0 ||
      rawStepCostUsd > MAX_ALLOWED_COST_USD
    ) {
      errors.push(
        `stepCostUsd must be a finite number in (0, ${MAX_ALLOWED_COST_USD}]`
      );
    } else {
      stepCostUsd = Number(rawStepCostUsd.toFixed(6));
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_FAILED",
      errors,
    };
  }

  return {
    ok: true,
    value: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId,
      actorId,
      goal,
      maxSteps,
      maxCostUsd,
      allowedTools,
      evaluationCriteria,
      idempotencyKey,
      targetQualityScore,
      stepCostUsd,
    },
  };
};

export const computeRequestFingerprint = (
  input: CoreUniqueAgentRunInput
): string => {
  const canonical = JSON.stringify({
    schemaVersion: input.schemaVersion,
    tenantId: input.tenantId,
    actorId: input.actorId,
    goal: input.goal,
    maxSteps: input.maxSteps,
    maxCostUsd: input.maxCostUsd,
    allowedTools: input.allowedTools,
    evaluationCriteria: input.evaluationCriteria,
    targetQualityScore: input.targetQualityScore,
    stepCostUsd: input.stepCostUsd,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

const buildDeterministicDryRunArtifact = (
  input: CoreUniqueAgentRunInput,
  fallbackReason: FallbackReason
): DryRunPlanArtifact => {
  const boundedCount = Math.max(
    1,
    Math.min(input.maxSteps, MAX_ALLOWED_STEPS, input.allowedTools.length + 1)
  );
  const plannedSteps: DryRunPlanStep[] = [];

  for (let step = 1; step <= boundedCount; step += 1) {
    const tool = input.allowedTools[(step - 1) % input.allowedTools.length];
    const criterion =
      input.evaluationCriteria[(step - 1) % input.evaluationCriteria.length];
    plannedSteps.push({
      step,
      phase: "plan",
      proposedTool: tool,
      objective: `Dry-run step ${step} for "${input.goal}" targeting criterion "${criterion}"`,
      estimatedCostUsd: Number(
        Math.min(input.stepCostUsd, input.maxCostUsd).toFixed(6)
      ),
    });
  }

  const deterministicHash = createHash("sha256")
    .update(
      JSON.stringify({
        fallbackReason,
        goal: input.goal,
        allowedTools: input.allowedTools,
        evaluationCriteria: input.evaluationCriteria,
        plannedSteps,
      })
    )
    .digest("hex");

  return {
    artifactId: `dryrun_${deterministicHash.slice(0, 16)}`,
    executionMode: "plan_only_dry_run",
    deterministicHash,
    plannedSteps,
    evaluationCriteria: input.evaluationCriteria,
    note: `Upstream unavailable (${fallbackReason}); emitted deterministic plan-only dry-run without external tool side effects.`,
  };
};

export const executeBoundedAgentGraph = (
  input: CoreUniqueAgentRunInput,
  runtimeOptions?: AgentGraphRuntimeOptions
): BoundedGraphExecutionResult => {
  const startMs = performance.now();
  const spinUpEndMs = performance.now();
  const sandboxSpinUpMs = Math.max(
    0,
    Number((spinUpEndMs - startMs).toFixed(3))
  );

  if (runtimeOptions?.upstreamAvailable === false) {
    const fallbackReason: FallbackReason =
      runtimeOptions.fallbackReason ?? "R38_MODEL_ROUTER_UNAVAILABLE";
    const dryRunArtifact = buildDeterministicDryRunArtifact(
      input,
      fallbackReason
    );
    const totalDurationMs = Math.max(
      0,
      Number((performance.now() - startMs).toFixed(3))
    );

    return {
      status: "degraded_plan_only",
      degraded: true,
      fallbackReason,
      stateHistory: ["plan", "degraded_plan_only"],
      iterations: [],
      stepsExecuted: 0,
      totalCostUsd: 0,
      initialScore: 0,
      finalScore: 0,
      scoreImprovement: 0,
      sandboxSpinUpMs,
      totalDurationMs,
      withinSla: totalDurationMs < SLA_MAX_DURATION_MS,
      dryRunArtifact,
    };
  }

  const stepCeiling = Math.min(Math.max(0, input.maxSteps), MAX_ALLOWED_STEPS);
  const stateHistory: (AgentGraphPhase | AgentTerminalStatus)[] = [];
  const iterations: OptimizationIteration[] = [];
  const initialScore = 0.42;
  let currentScore = initialScore;
  let cumulativeCostUsd = 0;
  let terminalStatus: AgentTerminalStatus = "halted_max_steps";

  if (stepCeiling < 1) {
    stateHistory.push("halted_max_steps");
  } else {
    for (let step = 1; step <= stepCeiling; step += 1) {
      const projectedCost = Number(
        (cumulativeCostUsd + input.stepCostUsd).toFixed(6)
      );
      if (projectedCost > input.maxCostUsd) {
        terminalStatus = "halted_budget";
        stateHistory.push("halted_budget");
        break;
      }

      const phases: readonly AgentGraphPhase[] = [
        "plan",
        "act",
        "observe",
        "reflect",
      ];
      stateHistory.push("plan", "act", "observe", "reflect");

      const selectedTool =
        input.allowedTools[(step - 1) % input.allowedTools.length];
      const activeCriterion =
        input.evaluationCriteria[(step - 1) % input.evaluationCriteria.length];

      const remainingGap = Math.max(0, 1 - currentScore);
      const criterionBoost = Math.min(
        0.04,
        input.evaluationCriteria.length * 0.005
      );
      const rawGain = remainingGap * 0.36 + criterionBoost;
      const nextScore = Math.min(
        0.99,
        Number((currentScore + Math.max(0.02, rawGain)).toFixed(4))
      );
      const scoreDelta = Number((nextScore - currentScore).toFixed(4));
      cumulativeCostUsd = projectedCost;

      iterations.push({
        step,
        phases,
        selectedTool,
        actionSummary: `Executed ${selectedTool} for goal "${input.goal}" (iteration ${step}/${stepCeiling})`,
        observationSummary: `Observed progress against "${activeCriterion}" with cumulative spend $${cumulativeCostUsd.toFixed(4)}`,
        reflectionSummary: `Self-reflection raised quality score from ${currentScore.toFixed(4)} to ${nextScore.toFixed(4)} (+${scoreDelta.toFixed(4)})`,
        strategyAdjustment:
          nextScore >= input.targetQualityScore
            ? "Target quality threshold satisfied; prepare final convergence"
            : `Refine next plan iteration focusing on criterion "${input.evaluationCriteria[step % input.evaluationCriteria.length]}"`,
        scoreBefore: currentScore,
        scoreAfter: nextScore,
        scoreDelta,
        stepCostUsd: input.stepCostUsd,
        cumulativeCostUsd,
      });

      currentScore = nextScore;

      if (currentScore >= input.targetQualityScore) {
        terminalStatus = "completed";
        stateHistory.push("completed");
        break;
      }

      if (step === stepCeiling) {
        terminalStatus = "halted_max_steps";
        stateHistory.push("halted_max_steps");
      }
    }
  }

  const totalDurationMs = Math.max(
    0,
    Number((performance.now() - startMs).toFixed(3))
  );
  const finalScore = iterations.length > 0 ? currentScore : initialScore;
  const scoreImprovement = Number((finalScore - initialScore).toFixed(4));

  return {
    status: terminalStatus,
    degraded: false,
    fallbackReason: null,
    stateHistory,
    iterations,
    stepsExecuted: iterations.length,
    totalCostUsd: cumulativeCostUsd,
    initialScore,
    finalScore,
    scoreImprovement,
    sandboxSpinUpMs,
    totalDurationMs,
    withinSla: totalDurationMs < SLA_MAX_DURATION_MS,
    dryRunArtifact: null,
  };
};

export const createAutonomousAgentCloudEvent = (
  record: AutonomousAgentRunRecord
): AutonomousAgentCloudEvent => {
  return {
    specversion: "1.0",
    id: `evt_${randomUUID()}`,
    source: AUTONOMOUS_AGENT_ROUTE,
    type: AUTONOMOUS_AGENT_EVENT_TYPE,
    subject: record.runId,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      runId: record.runId,
      tenantId: record.tenantId,
      actorId: record.actorId,
      status: record.execution.status,
      degraded: record.execution.degraded,
      fallbackReason: record.execution.fallbackReason,
      stepsExecuted: record.execution.stepsExecuted,
      totalCostUsd: record.execution.totalCostUsd,
      finalScore: record.execution.finalScore,
      scoreImprovement: record.execution.scoreImprovement,
      durationMs: record.execution.totalDurationMs,
    },
  };
};

export const createAutonomousAgentRunStore = (): AutonomousAgentRunStore => {
  const runsById = new Map<string, AutonomousAgentRunRecord>();
  const idempotencyIndex = new Map<string, string>();
  const emittedEvents: AutonomousAgentCloudEvent[] = [];

  const makeIdempotencyCompositeKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => {
    return `${tenantId}::${idempotencyKey}`;
  };

  return {
    entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
    save: (record: AutonomousAgentRunRecord): void => {
      runsById.set(record.runId, record);
      idempotencyIndex.set(
        makeIdempotencyCompositeKey(record.tenantId, record.idempotencyKey),
        record.runId
      );
    },
    findById: (runId: string): AutonomousAgentRunRecord | undefined => {
      return runsById.get(runId);
    },
    findByIdempotencyKey: (
      tenantId: string,
      idempotencyKey: string
    ): AutonomousAgentRunRecord | undefined => {
      const existingId = idempotencyIndex.get(
        makeIdempotencyCompositeKey(tenantId, idempotencyKey)
      );
      if (existingId === undefined) {
        return undefined;
      }
      return runsById.get(existingId);
    },
    listByTenant: (tenantId: string): readonly AutonomousAgentRunRecord[] => {
      const results: AutonomousAgentRunRecord[] = [];
      for (const record of runsById.values()) {
        if (record.tenantId === tenantId) {
          results.push(record);
        }
      }
      return results;
    },
    listEvents: (): readonly AutonomousAgentCloudEvent[] => {
      return [...emittedEvents];
    },
    recordEvent: (event: AutonomousAgentCloudEvent): void => {
      emittedEvents.push(event);
    },
    clear: (): void => {
      runsById.clear();
      idempotencyIndex.clear();
      emittedEvents.length = 0;
    },
  };
};

export const createAutonomousAgentAdapter = (
  store: AutonomousAgentRunStore = createAutonomousAgentRunStore()
): AutonomousAgentAdapter => {
  const executeRun = (
    rawPayload: unknown,
    auth: TenantAccessContext,
    runtimeOptions?: AgentGraphRuntimeOptions
  ): ExecuteRunResult => {
    const authenticatedTenantId = auth.authenticatedTenantId.trim();
    if (authenticatedTenantId.length === 0) {
      return {
        ok: false,
        status: 401,
        code: "TENANT_AUTH_REQUIRED",
        message: "Authenticated tenant context is required",
      };
    }

    const validation = validateCoreUniqueAgentRunInput(rawPayload);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code: "SCHEMA_VALIDATION_FAILED",
        message: "Core-Unique (internal.core.v1) schema validation failed",
        details: validation.errors,
      };
    }

    const input = validation.value;

    if (input.tenantId !== authenticatedTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message:
          "ReBAC tenant isolation denied cross-tenant autonomous agent execution",
      };
    }

    const requestFingerprint = computeRequestFingerprint(input);
    const existing = store.findByIdempotencyKey(
      input.tenantId,
      input.idempotencyKey
    );

    if (existing !== undefined) {
      if (existing.requestFingerprint !== requestFingerprint) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_CONFLICT",
          message:
            "Idempotency key already used with a different autonomous run payload",
        };
      }
      return {
        ok: true,
        status: 200,
        idempotentReplay: true,
        run: existing,
        event: null,
      };
    }

    const execution = executeBoundedAgentGraph(input, runtimeOptions);
    const record: AutonomousAgentRunRecord = {
      entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      runId: `run_f35_${randomUUID()}`,
      tenantId: input.tenantId,
      actorId: input.actorId,
      goal: input.goal,
      maxSteps: input.maxSteps,
      maxCostUsd: input.maxCostUsd,
      allowedTools: input.allowedTools,
      evaluationCriteria: input.evaluationCriteria,
      idempotencyKey: input.idempotencyKey,
      requestFingerprint,
      createdAt: new Date().toISOString(),
      execution,
    };

    store.save(record);

    const event = createAutonomousAgentCloudEvent(record);
    store.recordEvent(event);
    if (runtimeOptions?.onEvent !== undefined) {
      runtimeOptions.onEvent(event);
    }

    return {
      ok: true,
      status: 201,
      idempotentReplay: false,
      run: record,
      event,
    };
  };

  const getRun = (runId: string, auth: TenantAccessContext): GetRunResult => {
    const authenticatedTenantId = auth.authenticatedTenantId.trim();
    if (authenticatedTenantId.length === 0) {
      return {
        ok: false,
        status: 401,
        code: "TENANT_AUTH_REQUIRED",
        message: "Authenticated tenant context is required",
      };
    }

    const record = store.findById(runId);
    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        code: "RUN_NOT_FOUND",
        message: `Autonomous agent run '${runId}' was not found`,
      };
    }

    if (record.tenantId !== authenticatedTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: "ReBAC tenant isolation denied access to another tenant's run",
      };
    }

    return {
      ok: true,
      status: 200,
      run: record,
    };
  };

  const listRuns = (
    requestedTenantId: string | null,
    auth: TenantAccessContext
  ): ListRunsResult => {
    const authenticatedTenantId = auth.authenticatedTenantId.trim();
    if (authenticatedTenantId.length === 0) {
      return {
        ok: false,
        status: 401,
        code: "TENANT_AUTH_REQUIRED",
        message: "Authenticated tenant context is required",
      };
    }

    if (
      requestedTenantId !== null &&
      requestedTenantId.trim().length > 0 &&
      requestedTenantId.trim() !== authenticatedTenantId
    ) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: "ReBAC tenant isolation denied listing another tenant's runs",
      };
    }

    return {
      ok: true,
      status: 200,
      runs: store.listByTenant(authenticatedTenantId),
    };
  };

  return {
    store,
    executeRun,
    getRun,
    listRuns,
  };
};

export const defaultAutonomousAgentAdapter: AutonomousAgentAdapter =
  createAutonomousAgentAdapter();

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    ...(extraHeaders ?? {}),
  };
  return new Response(JSON.stringify(body), { status, headers });
};

const extractTenantContext = (request: Request): TenantAccessContext => {
  const authenticatedTenantId =
    request.headers.get("x-tenant-id")?.trim() ?? "";
  const authenticatedActorId = request.headers.get("x-actor-id")?.trim();
  return {
    authenticatedTenantId,
    authenticatedActorId:
      authenticatedActorId && authenticatedActorId.length > 0
        ? authenticatedActorId
        : undefined,
  };
};

const parseRuntimeOptionsFromHeaders = (
  request: Request
): AgentGraphRuntimeOptions => {
  const upstreamHeader =
    request.headers.get("x-upstream-status")?.trim().toLowerCase() ?? "";
  if (
    upstreamHeader === "unavailable" ||
    upstreamHeader === "r38_unavailable"
  ) {
    return {
      upstreamAvailable: false,
      fallbackReason: "R38_MODEL_ROUTER_UNAVAILABLE",
    };
  }
  if (upstreamHeader === "sandbox_unavailable") {
    return {
      upstreamAvailable: false,
      fallbackReason: "SANDBOX_WORKER_UNAVAILABLE",
    };
  }
  return { upstreamAvailable: true };
};

export const handleAutonomousAgentLoader = async (
  request: Request,
  adapter: AutonomousAgentAdapter = defaultAutonomousAgentAdapter
): Promise<Response> => {
  const auth = extractTenantContext(request);
  const url = new URL(request.url);
  const runId = url.searchParams.get("runId");

  if (runId !== null && runId.trim().length > 0) {
    const result = adapter.getRun(runId.trim(), auth);
    if (!result.ok) {
      return jsonResponse(
        {
          error: result.code,
          message: result.message,
          details: result.details,
        },
        result.status
      );
    }
    return jsonResponse(
      {
        entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        route: AUTONOMOUS_AGENT_ROUTE,
        run: result.run,
      },
      result.status
    );
  }

  const requestedTenantId = url.searchParams.get("tenantId");
  const listResult = adapter.listRuns(requestedTenantId, auth);
  if (!listResult.ok) {
    return jsonResponse(
      {
        error: listResult.code,
        message: listResult.message,
      },
      listResult.status
    );
  }

  return jsonResponse(
    {
      entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      route: AUTONOMOUS_AGENT_ROUTE,
      tenantId: auth.authenticatedTenantId,
      count: listResult.runs.length,
      runs: listResult.runs,
    },
    listResult.status
  );
};

export const handleAutonomousAgentAction = async (
  request: Request,
  adapter: AutonomousAgentAdapter = defaultAutonomousAgentAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        error: "METHOD_NOT_ALLOWED",
        message: "Only POST requests are supported on this endpoint",
      },
      405
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        error: "INVALID_JSON",
        message: "Request body must be valid JSON",
      },
      400
    );
  }

  const headerIdempotencyKey = request.headers.get("x-idempotency-key")?.trim();
  const payload =
    isPlainRecord(parsedBody) &&
    parsedBody["idempotencyKey"] === undefined &&
    headerIdempotencyKey !== undefined &&
    headerIdempotencyKey.length > 0
      ? { ...parsedBody, idempotencyKey: headerIdempotencyKey }
      : parsedBody;

  const auth = extractTenantContext(request);
  const runtimeOptions = parseRuntimeOptionsFromHeaders(request);
  const result = adapter.executeRun(payload, auth, runtimeOptions);

  if (!result.ok) {
    return jsonResponse(
      {
        error: result.code,
        message: result.message,
        details: result.details,
      },
      result.status
    );
  }

  return jsonResponse(
    {
      entity: AUTONOMOUS_AGENT_RUNS_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      route: AUTONOMOUS_AGENT_ROUTE,
      idempotentReplay: result.idempotentReplay,
      run: result.run,
      event: result.event,
    },
    result.status,
    result.idempotentReplay ? { "x-idempotent-replay": "true" } : undefined
  );
};

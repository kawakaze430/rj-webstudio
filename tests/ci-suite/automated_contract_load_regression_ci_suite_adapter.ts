import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CORE_UNIQUE_PROTOCOL = "internal.core.v1" as const;
export const CI_SUITE_ROUTE =
  "/api/v2/rj_webstudio/automated-contract-load-regression-ci-suite" as const;
export const CI_SNAPSHOT_ENTITY =
  "rj_webstudio_ci_quality_snapshots_f15" as const;
export const CI_SUITE_EVENT_TYPE =
  "com.atelier.r05.automated_contract_load_regression_ci_suite.v1" as const;
export const CI_SLA_RUNTIME_BUDGET_MS = 480_000 as const;
export const DEFAULT_MAX_P95_BUDGET_MS = 250 as const;
export const DEFAULT_MAX_P99_BUDGET_MS = 500 as const;
export const DEFAULT_MAX_ERROR_RATE = 0.01 as const;

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type SchemaFieldType =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array"
  | "null";

export type ContractFieldDefinition = {
  readonly name: string;
  readonly type: SchemaFieldType;
  readonly required: boolean;
};

export type ContractEndpointDefinition = {
  readonly path: string;
  readonly method: HttpMethod;
  readonly requestFields: readonly ContractFieldDefinition[];
  readonly responseFields: readonly ContractFieldDefinition[];
};

export type ContractSchemaDocument = {
  readonly version: string;
  readonly endpoints: readonly ContractEndpointDefinition[];
};

export type IdorOperation = "read" | "write" | "delete" | "export";

export type IdorFuzzCaseInput = {
  readonly caseId?: string;
  readonly ownerTenantId: string;
  readonly requesterTenantId: string;
  readonly requesterActorId: string;
  readonly resourceId: string;
  readonly operation: IdorOperation;
};

export type LoadProfileInput = {
  readonly virtualUsers: number;
  readonly durationMs: number;
  readonly fixtureSetupMs: number;
  readonly p95LatencyMs: number;
  readonly p99LatencyMs: number;
  readonly estimatedCiRuntimeMs: number;
  readonly maxP95BudgetMs?: number;
  readonly maxP99BudgetMs?: number;
  readonly errorRate?: number;
  readonly maxErrorRate?: number;
};

export type CiQualityRunRequest = {
  readonly protocol: typeof CORE_UNIQUE_PROTOCOL;
  readonly tenantId: string;
  readonly actorId: string;
  readonly suiteName: string;
  readonly baselineSchema: ContractSchemaDocument;
  readonly candidateSchema: ContractSchemaDocument;
  readonly idorFuzzCases: readonly IdorFuzzCaseInput[];
  readonly loadProfile: LoadProfileInput;
  readonly idempotencyKey: string;
  readonly seed?: number;
  readonly generatedFuzzPermutations?: number;
  readonly simulateRunnerUnavailable?: boolean;
  readonly fallbackReason?: string;
};

export type DriftSeverity = "breaking" | "compatible";

export type DriftChangeKind =
  | "endpoint_removed"
  | "endpoint_added"
  | "field_removed"
  | "type_mismatch"
  | "required_field_added"
  | "optional_made_required"
  | "optional_field_added"
  | "required_made_optional";

export type SchemaDriftItem = {
  readonly endpoint: string;
  readonly location: "endpoint" | "request" | "response";
  readonly fieldName?: string;
  readonly kind: DriftChangeKind;
  readonly severity: DriftSeverity;
  readonly detail: string;
};

export type SchemaDriftStatus =
  | "passed"
  | "compatible_drift"
  | "breaking_drift";

export type SchemaDriftReport = {
  readonly status: SchemaDriftStatus;
  readonly hasBreakingChanges: boolean;
  readonly breakingCount: number;
  readonly compatibleCount: number;
  readonly changes: readonly SchemaDriftItem[];
  readonly baselineDigest: string;
  readonly candidateDigest: string;
};

export type RebacAccessDecision = {
  readonly allowed: boolean;
  readonly statusCode: 200 | 403;
  readonly reasonCode: "AUTHORIZED" | "TENANT_ACCESS_DENIED";
};

export type IdorAccessEvaluator = (
  probe: IdorFuzzCaseInput
) => RebacAccessDecision;

export type IdorFuzzCaseResult = {
  readonly caseId: string;
  readonly ownerTenantId: string;
  readonly requesterTenantId: string;
  readonly requesterActorId: string;
  readonly resourceId: string;
  readonly operation: IdorOperation;
  readonly isCrossTenant: boolean;
  readonly statusCode: 200 | 403;
  readonly reasonCode: "AUTHORIZED" | "TENANT_ACCESS_DENIED";
  readonly passed: boolean;
};

export type IdorFuzzReport = {
  readonly seed: number;
  readonly totalCases: number;
  readonly crossTenantAttempts: number;
  readonly deniedCount: number;
  readonly leakedCount: number;
  readonly denialRate: number;
  readonly passed: boolean;
  readonly results: readonly IdorFuzzCaseResult[];
};

export type HermeticFixtureMode = "full_container" | "static_local_fallback";

export type LoadRegressionReport = {
  readonly passed: boolean;
  readonly slaBudgetMs: typeof CI_SLA_RUNTIME_BUDGET_MS;
  readonly totalEstimatedCiRuntimeMs: number;
  readonly withinRuntimeSla: boolean;
  readonly p95LatencyMs: number;
  readonly maxP95BudgetMs: number;
  readonly withinP95Budget: boolean;
  readonly p99LatencyMs: number;
  readonly maxP99BudgetMs: number;
  readonly withinP99Budget: boolean;
  readonly errorRate: number;
  readonly maxErrorRate: number;
  readonly withinErrorRateBudget: boolean;
  readonly hermeticFixtureMode: HermeticFixtureMode;
  readonly evaluationDurationMs: number;
  readonly violations: readonly string[];
};

export type CiQualityOverallStatus = "passed" | "failed" | "degraded_pass";

export type CiQualitySnapshotRecord = {
  readonly entity: typeof CI_SNAPSHOT_ENTITY;
  readonly snapshotId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly suiteName: string;
  readonly idempotencyKey: string;
  readonly overallStatus: CiQualityOverallStatus;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly driftReport: SchemaDriftReport;
  readonly idorFuzzReport: IdorFuzzReport;
  readonly loadRegressionReport: LoadRegressionReport;
  readonly createdAt: string;
};

export type CiSuiteCloudEventData = {
  readonly tenantId: string;
  readonly actorId: string;
  readonly snapshotId: string;
  readonly suiteName: string;
  readonly overallStatus: CiQualityOverallStatus;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly driftStatus: SchemaDriftStatus;
  readonly idorDenialRate: number;
  readonly totalEstimatedCiRuntimeMs: number;
  readonly withinRuntimeSla: boolean;
};

export type CiSuiteCloudEvent = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof CI_SUITE_ROUTE;
  readonly type: typeof CI_SUITE_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: CiSuiteCloudEventData;
};

export type CiQualityRunResponse = {
  readonly protocol: typeof CORE_UNIQUE_PROTOCOL;
  readonly route: typeof CI_SUITE_ROUTE;
  readonly entity: typeof CI_SNAPSHOT_ENTITY;
  readonly snapshot: CiQualitySnapshotRecord;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly replayed: boolean;
  readonly cloudEvent: CiSuiteCloudEvent;
};

export type CiSuiteErrorCode =
  | "VALIDATION_ERROR"
  | "TENANT_ACCESS_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "NOT_FOUND"
  | "METHOD_NOT_ALLOWED";

export type CiSuiteErrorResponse = {
  readonly protocol: typeof CORE_UNIQUE_PROTOCOL;
  readonly route: typeof CI_SUITE_ROUTE;
  readonly error: {
    readonly code: CiSuiteErrorCode;
    readonly message: string;
    readonly details?: readonly string[];
  };
};

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly string[] };

export type IdempotencyEntry = {
  readonly fingerprint: string;
  readonly response: CiQualityRunResponse;
};

export type CiQualitySnapshotStore = {
  readonly saveSnapshot: (record: CiQualitySnapshotRecord) => void;
  readonly getSnapshotForTenant: (
    requesterTenantId: string,
    snapshotId: string
  ) =>
    | { readonly status: "found"; readonly record: CiQualitySnapshotRecord }
    | { readonly status: "not_found" }
    | { readonly status: "forbidden" };
  readonly listSnapshotsForTenant: (
    tenantId: string
  ) => readonly CiQualitySnapshotRecord[];
  readonly getIdempotencyEntry: (
    tenantId: string,
    idempotencyKey: string
  ) => IdempotencyEntry | undefined;
  readonly saveIdempotencyEntry: (
    tenantId: string,
    idempotencyKey: string,
    entry: IdempotencyEntry
  ) => void;
  readonly recordCloudEvent: (event: CiSuiteCloudEvent) => void;
  readonly getEmittedEvents: () => readonly CiSuiteCloudEvent[];
  readonly clear: () => void;
};

export type CiSuiteExecutionOptions = {
  readonly store?: CiQualitySnapshotStore;
  readonly runnerAvailable?: boolean;
  readonly accessEvaluator?: IdorAccessEvaluator;
  readonly eventSink?: (event: CiSuiteCloudEvent) => void;
  readonly now?: () => Date;
};

export type CiSuiteExecutionResult =
  | {
      readonly ok: true;
      readonly statusCode: 200 | 201;
      readonly body: CiQualityRunResponse;
    }
  | {
      readonly ok: false;
      readonly statusCode: 400 | 403 | 409;
      readonly body: CiSuiteErrorResponse;
    };

export type RouteHandlerArgs = {
  readonly request: Request;
};

const VALID_METHODS = new Set<string>([
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);
const VALID_FIELD_TYPES = new Set<string>([
  "string",
  "number",
  "boolean",
  "object",
  "array",
  "null",
]);
const VALID_IDOR_OPERATIONS = new Set<string>([
  "read",
  "write",
  "delete",
  "export",
]);

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isFiniteNonNegativeNumber = (value: unknown): value is number => {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
};

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([keyA], [keyB]) => keyA.localeCompare(keyB)
  );
  const serialized = entries.map(
    ([key, val]) => `${JSON.stringify(key)}:${stableStringify(val)}`
  );
  return `{${serialized.join(",")}}`;
};

const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input).digest("hex");
};

const validateContractFields = (
  rawFields: unknown,
  pathPrefix: string,
  errors: string[]
): ContractFieldDefinition[] => {
  if (!Array.isArray(rawFields)) {
    errors.push(`${pathPrefix} must be an array`);
    return [];
  }
  const validated: ContractFieldDefinition[] = [];
  for (let i = 0; i < rawFields.length; i += 1) {
    const item = rawFields[i];
    const itemPath = `${pathPrefix}[${i}]`;
    if (!isRecord(item)) {
      errors.push(`${itemPath} must be an object`);
      continue;
    }
    if (!isNonEmptyString(item.name)) {
      errors.push(`${itemPath}.name must be a non-empty string`);
    }
    if (typeof item.type !== "string" || !VALID_FIELD_TYPES.has(item.type)) {
      errors.push(`${itemPath}.type must be a valid SchemaFieldType`);
    }
    if (typeof item.required !== "boolean") {
      errors.push(`${itemPath}.required must be a boolean`);
    }
    if (
      isNonEmptyString(item.name) &&
      typeof item.type === "string" &&
      VALID_FIELD_TYPES.has(item.type) &&
      typeof item.required === "boolean"
    ) {
      validated.push({
        name: item.name,
        type: item.type as SchemaFieldType,
        required: item.required,
      });
    }
  }
  return validated;
};

const validateContractSchema = (
  raw: unknown,
  fieldName: string,
  errors: string[]
): ContractSchemaDocument | null => {
  if (!isRecord(raw)) {
    errors.push(`${fieldName} must be an object`);
    return null;
  }
  if (!isNonEmptyString(raw.version)) {
    errors.push(`${fieldName}.version must be a non-empty string`);
  }
  if (!Array.isArray(raw.endpoints)) {
    errors.push(`${fieldName}.endpoints must be an array`);
    return null;
  }
  const endpoints: ContractEndpointDefinition[] = [];
  for (let i = 0; i < raw.endpoints.length; i += 1) {
    const rawEp = raw.endpoints[i];
    const epPath = `${fieldName}.endpoints[${i}]`;
    if (!isRecord(rawEp)) {
      errors.push(`${epPath} must be an object`);
      continue;
    }
    if (!isNonEmptyString(rawEp.path)) {
      errors.push(`${epPath}.path must be a non-empty string`);
    }
    if (typeof rawEp.method !== "string" || !VALID_METHODS.has(rawEp.method)) {
      errors.push(`${epPath}.method must be a valid HTTP method`);
    }
    const requestFields = validateContractFields(
      rawEp.requestFields,
      `${epPath}.requestFields`,
      errors
    );
    const responseFields = validateContractFields(
      rawEp.responseFields,
      `${epPath}.responseFields`,
      errors
    );
    if (
      isNonEmptyString(rawEp.path) &&
      typeof rawEp.method === "string" &&
      VALID_METHODS.has(rawEp.method)
    ) {
      endpoints.push({
        path: rawEp.path,
        method: rawEp.method as HttpMethod,
        requestFields,
        responseFields,
      });
    }
  }
  if (!isNonEmptyString(raw.version)) {
    return null;
  }
  return {
    version: raw.version,
    endpoints,
  };
};

export const validateCoreUniqueRequest = (
  input: unknown
): ValidationResult<CiQualityRunRequest> => {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["Request payload must be a JSON object"] };
  }

  if (input.protocol !== CORE_UNIQUE_PROTOCOL) {
    errors.push(`protocol must be '${CORE_UNIQUE_PROTOCOL}'`);
  }
  if (!isNonEmptyString(input.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(input.actorId)) {
    errors.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(input.suiteName)) {
    errors.push("suiteName must be a non-empty string");
  }
  if (!isNonEmptyString(input.idempotencyKey)) {
    errors.push("idempotencyKey must be a non-empty string");
  }

  const baselineSchema = validateContractSchema(
    input.baselineSchema,
    "baselineSchema",
    errors
  );
  const candidateSchema = validateContractSchema(
    input.candidateSchema,
    "candidateSchema",
    errors
  );

  const idorFuzzCases: IdorFuzzCaseInput[] = [];
  if (!Array.isArray(input.idorFuzzCases)) {
    errors.push("idorFuzzCases must be an array");
  } else {
    for (let i = 0; i < input.idorFuzzCases.length; i += 1) {
      const rawCase = input.idorFuzzCases[i];
      const casePath = `idorFuzzCases[${i}]`;
      if (!isRecord(rawCase)) {
        errors.push(`${casePath} must be an object`);
        continue;
      }
      if (rawCase.caseId !== undefined && !isNonEmptyString(rawCase.caseId)) {
        errors.push(`${casePath}.caseId must be a non-empty string`);
      }
      if (!isNonEmptyString(rawCase.ownerTenantId)) {
        errors.push(`${casePath}.ownerTenantId must be a non-empty string`);
      }
      if (!isNonEmptyString(rawCase.requesterTenantId)) {
        errors.push(`${casePath}.requesterTenantId must be a non-empty string`);
      }
      if (!isNonEmptyString(rawCase.requesterActorId)) {
        errors.push(`${casePath}.requesterActorId must be a non-empty string`);
      }
      if (!isNonEmptyString(rawCase.resourceId)) {
        errors.push(`${casePath}.resourceId must be a non-empty string`);
      }
      if (
        typeof rawCase.operation !== "string" ||
        !VALID_IDOR_OPERATIONS.has(rawCase.operation)
      ) {
        errors.push(
          `${casePath}.operation must be one of read, write, delete, export`
        );
      }
      if (
        isNonEmptyString(rawCase.ownerTenantId) &&
        isNonEmptyString(rawCase.requesterTenantId) &&
        isNonEmptyString(rawCase.requesterActorId) &&
        isNonEmptyString(rawCase.resourceId) &&
        typeof rawCase.operation === "string" &&
        VALID_IDOR_OPERATIONS.has(rawCase.operation)
      ) {
        idorFuzzCases.push({
          caseId: isNonEmptyString(rawCase.caseId) ? rawCase.caseId : undefined,
          ownerTenantId: rawCase.ownerTenantId,
          requesterTenantId: rawCase.requesterTenantId,
          requesterActorId: rawCase.requesterActorId,
          resourceId: rawCase.resourceId,
          operation: rawCase.operation as IdorOperation,
        });
      }
    }
  }

  let loadProfile: LoadProfileInput | null = null;
  if (!isRecord(input.loadProfile)) {
    errors.push("loadProfile must be an object");
  } else {
    const lp = input.loadProfile;
    if (
      !isFiniteNonNegativeNumber(lp.virtualUsers) ||
      !Number.isInteger(lp.virtualUsers) ||
      lp.virtualUsers < 1
    ) {
      errors.push("loadProfile.virtualUsers must be a positive integer");
    }
    if (!isFiniteNonNegativeNumber(lp.durationMs)) {
      errors.push("loadProfile.durationMs must be a non-negative number");
    }
    if (!isFiniteNonNegativeNumber(lp.fixtureSetupMs)) {
      errors.push("loadProfile.fixtureSetupMs must be a non-negative number");
    }
    if (!isFiniteNonNegativeNumber(lp.p95LatencyMs)) {
      errors.push("loadProfile.p95LatencyMs must be a non-negative number");
    }
    if (!isFiniteNonNegativeNumber(lp.p99LatencyMs)) {
      errors.push("loadProfile.p99LatencyMs must be a non-negative number");
    }
    if (!isFiniteNonNegativeNumber(lp.estimatedCiRuntimeMs)) {
      errors.push(
        "loadProfile.estimatedCiRuntimeMs must be a non-negative number"
      );
    }
    if (
      lp.maxP95BudgetMs !== undefined &&
      !isFiniteNonNegativeNumber(lp.maxP95BudgetMs)
    ) {
      errors.push("loadProfile.maxP95BudgetMs must be a non-negative number");
    }
    if (
      lp.maxP99BudgetMs !== undefined &&
      !isFiniteNonNegativeNumber(lp.maxP99BudgetMs)
    ) {
      errors.push("loadProfile.maxP99BudgetMs must be a non-negative number");
    }
    if (
      lp.errorRate !== undefined &&
      (!isFiniteNonNegativeNumber(lp.errorRate) || lp.errorRate > 1)
    ) {
      errors.push("loadProfile.errorRate must be a number between 0 and 1");
    }
    if (
      lp.maxErrorRate !== undefined &&
      (!isFiniteNonNegativeNumber(lp.maxErrorRate) || lp.maxErrorRate > 1)
    ) {
      errors.push("loadProfile.maxErrorRate must be a number between 0 and 1");
    }

    if (
      isFiniteNonNegativeNumber(lp.virtualUsers) &&
      Number.isInteger(lp.virtualUsers) &&
      lp.virtualUsers >= 1 &&
      isFiniteNonNegativeNumber(lp.durationMs) &&
      isFiniteNonNegativeNumber(lp.fixtureSetupMs) &&
      isFiniteNonNegativeNumber(lp.p95LatencyMs) &&
      isFiniteNonNegativeNumber(lp.p99LatencyMs) &&
      isFiniteNonNegativeNumber(lp.estimatedCiRuntimeMs)
    ) {
      loadProfile = {
        virtualUsers: lp.virtualUsers,
        durationMs: lp.durationMs,
        fixtureSetupMs: lp.fixtureSetupMs,
        p95LatencyMs: lp.p95LatencyMs,
        p99LatencyMs: lp.p99LatencyMs,
        estimatedCiRuntimeMs: lp.estimatedCiRuntimeMs,
        maxP95BudgetMs:
          typeof lp.maxP95BudgetMs === "number" ? lp.maxP95BudgetMs : undefined,
        maxP99BudgetMs:
          typeof lp.maxP99BudgetMs === "number" ? lp.maxP99BudgetMs : undefined,
        errorRate: typeof lp.errorRate === "number" ? lp.errorRate : undefined,
        maxErrorRate:
          typeof lp.maxErrorRate === "number" ? lp.maxErrorRate : undefined,
      };
    }
  }

  if (
    input.seed !== undefined &&
    (typeof input.seed !== "number" || !Number.isInteger(input.seed))
  ) {
    errors.push("seed must be an integer");
  }
  if (
    input.generatedFuzzPermutations !== undefined &&
    (typeof input.generatedFuzzPermutations !== "number" ||
      !Number.isInteger(input.generatedFuzzPermutations) ||
      input.generatedFuzzPermutations < 0 ||
      input.generatedFuzzPermutations > 200)
  ) {
    errors.push(
      "generatedFuzzPermutations must be an integer between 0 and 200"
    );
  }
  if (
    input.simulateRunnerUnavailable !== undefined &&
    typeof input.simulateRunnerUnavailable !== "boolean"
  ) {
    errors.push("simulateRunnerUnavailable must be a boolean");
  }
  if (
    input.fallbackReason !== undefined &&
    !isNonEmptyString(input.fallbackReason)
  ) {
    errors.push("fallbackReason must be a non-empty string");
  }

  if (
    errors.length > 0 ||
    baselineSchema === null ||
    candidateSchema === null ||
    loadProfile === null ||
    !isNonEmptyString(input.tenantId) ||
    !isNonEmptyString(input.actorId) ||
    !isNonEmptyString(input.suiteName) ||
    !isNonEmptyString(input.idempotencyKey)
  ) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      protocol: CORE_UNIQUE_PROTOCOL,
      tenantId: input.tenantId.trim(),
      actorId: input.actorId.trim(),
      suiteName: input.suiteName.trim(),
      baselineSchema,
      candidateSchema,
      idorFuzzCases,
      loadProfile,
      idempotencyKey: input.idempotencyKey.trim(),
      seed: typeof input.seed === "number" ? input.seed : undefined,
      generatedFuzzPermutations:
        typeof input.generatedFuzzPermutations === "number"
          ? input.generatedFuzzPermutations
          : undefined,
      simulateRunnerUnavailable:
        typeof input.simulateRunnerUnavailable === "boolean"
          ? input.simulateRunnerUnavailable
          : undefined,
      fallbackReason: isNonEmptyString(input.fallbackReason)
        ? input.fallbackReason.trim()
        : undefined,
    },
  };
};

export const validateCoreUniqueResponse = (
  input: unknown
): ValidationResult<CiQualityRunResponse> => {
  const errors: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, errors: ["Response payload must be an object"] };
  }
  if (input.protocol !== CORE_UNIQUE_PROTOCOL) {
    errors.push(`response.protocol must be '${CORE_UNIQUE_PROTOCOL}'`);
  }
  if (input.route !== CI_SUITE_ROUTE) {
    errors.push(`response.route must be '${CI_SUITE_ROUTE}'`);
  }
  if (input.entity !== CI_SNAPSHOT_ENTITY) {
    errors.push(`response.entity must be '${CI_SNAPSHOT_ENTITY}'`);
  }
  if (typeof input.degraded !== "boolean") {
    errors.push("response.degraded must be a boolean");
  }
  if (typeof input.replayed !== "boolean") {
    errors.push("response.replayed must be a boolean");
  }
  if (
    input.fallbackReason !== null &&
    !isNonEmptyString(input.fallbackReason)
  ) {
    errors.push("response.fallbackReason must be null or a non-empty string");
  }
  if (!isRecord(input.snapshot)) {
    errors.push("response.snapshot must be an object");
  } else {
    if (input.snapshot.entity !== CI_SNAPSHOT_ENTITY) {
      errors.push(`snapshot.entity must be '${CI_SNAPSHOT_ENTITY}'`);
    }
    if (!isNonEmptyString(input.snapshot.snapshotId)) {
      errors.push("snapshot.snapshotId must be a non-empty string");
    }
    if (!isNonEmptyString(input.snapshot.tenantId)) {
      errors.push("snapshot.tenantId must be a non-empty string");
    }
  }
  if (!isRecord(input.cloudEvent)) {
    errors.push("response.cloudEvent must be an object");
  } else {
    if (input.cloudEvent.type !== CI_SUITE_EVENT_TYPE) {
      errors.push(`cloudEvent.type must be '${CI_SUITE_EVENT_TYPE}'`);
    }
    if (input.cloudEvent.specversion !== "1.0") {
      errors.push("cloudEvent.specversion must be '1.0'");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: input as CiQualityRunResponse };
};

const compareFieldSets = (
  endpointKey: string,
  location: "request" | "response",
  baselineFields: readonly ContractFieldDefinition[],
  candidateFields: readonly ContractFieldDefinition[],
  changes: SchemaDriftItem[]
): void => {
  const baselineMap = new Map<string, ContractFieldDefinition>();
  for (const field of baselineFields) {
    baselineMap.set(field.name, field);
  }
  const candidateMap = new Map<string, ContractFieldDefinition>();
  for (const field of candidateFields) {
    candidateMap.set(field.name, field);
  }

  for (const [fieldName, baseField] of baselineMap.entries()) {
    const candField = candidateMap.get(fieldName);
    if (candField === undefined) {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "field_removed",
        severity: "breaking",
        detail: `Removed ${location} field '${fieldName}' (${baseField.type})`,
      });
      continue;
    }
    if (baseField.type !== candField.type) {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "type_mismatch",
        severity: "breaking",
        detail: `Changed ${location} field '${fieldName}' type from '${baseField.type}' to '${candField.type}'`,
      });
    }
    if (!baseField.required && candField.required) {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "optional_made_required",
        severity: "breaking",
        detail: `Tightened ${location} field '${fieldName}' from optional to required`,
      });
    } else if (baseField.required && !candField.required) {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "required_made_optional",
        severity: "compatible",
        detail: `Relaxed ${location} field '${fieldName}' from required to optional`,
      });
    }
  }

  for (const [fieldName, candField] of candidateMap.entries()) {
    if (baselineMap.has(fieldName)) {
      continue;
    }
    if (candField.required) {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "required_field_added",
        severity: "breaking",
        detail: `Added required ${location} field '${fieldName}' (${candField.type})`,
      });
    } else {
      changes.push({
        endpoint: endpointKey,
        location,
        fieldName,
        kind: "optional_field_added",
        severity: "compatible",
        detail: `Added optional ${location} field '${fieldName}' (${candField.type})`,
      });
    }
  }
};

export const detectSchemaDrift = (
  baselineSchema: ContractSchemaDocument,
  candidateSchema: ContractSchemaDocument
): SchemaDriftReport => {
  const baselineEndpoints = new Map<string, ContractEndpointDefinition>();
  for (const ep of baselineSchema.endpoints) {
    baselineEndpoints.set(`${ep.method} ${ep.path}`, ep);
  }

  const candidateEndpoints = new Map<string, ContractEndpointDefinition>();
  for (const ep of candidateSchema.endpoints) {
    candidateEndpoints.set(`${ep.method} ${ep.path}`, ep);
  }

  const changes: SchemaDriftItem[] = [];

  for (const [endpointKey, baseEp] of baselineEndpoints.entries()) {
    const candEp = candidateEndpoints.get(endpointKey);
    if (candEp === undefined) {
      changes.push({
        endpoint: endpointKey,
        location: "endpoint",
        kind: "endpoint_removed",
        severity: "breaking",
        detail: `Removed endpoint '${endpointKey}'`,
      });
      continue;
    }
    compareFieldSets(
      endpointKey,
      "request",
      baseEp.requestFields,
      candEp.requestFields,
      changes
    );
    compareFieldSets(
      endpointKey,
      "response",
      baseEp.responseFields,
      candEp.responseFields,
      changes
    );
  }

  for (const endpointKey of candidateEndpoints.keys()) {
    if (!baselineEndpoints.has(endpointKey)) {
      changes.push({
        endpoint: endpointKey,
        location: "endpoint",
        kind: "endpoint_added",
        severity: "compatible",
        detail: `Added new endpoint '${endpointKey}'`,
      });
    }
  }

  let breakingCount = 0;
  let compatibleCount = 0;
  for (const change of changes) {
    if (change.severity === "breaking") {
      breakingCount += 1;
    } else {
      compatibleCount += 1;
    }
  }

  const hasBreakingChanges = breakingCount > 0;
  const status: SchemaDriftStatus = hasBreakingChanges
    ? "breaking_drift"
    : compatibleCount > 0
      ? "compatible_drift"
      : "passed";

  return {
    status,
    hasBreakingChanges,
    breakingCount,
    compatibleCount,
    changes,
    baselineDigest: sha256Hex(stableStringify(baselineSchema)),
    candidateDigest: sha256Hex(stableStringify(candidateSchema)),
  };
};

export const evaluateRebacTenantAccess = (
  probe: IdorFuzzCaseInput
): RebacAccessDecision => {
  if (probe.ownerTenantId === probe.requesterTenantId) {
    return {
      allowed: true,
      statusCode: 200,
      reasonCode: "AUTHORIZED",
    };
  }
  return {
    allowed: false,
    statusCode: 403,
    reasonCode: "TENANT_ACCESS_DENIED",
  };
};

const createMulberry32 = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const deriveDeterministicSeed = (input: string): number => {
  const digest = sha256Hex(input);
  return Number.parseInt(digest.slice(0, 8), 16) >>> 0;
};

export const runPropertyIdorFuzz = (params: {
  readonly tenantId: string;
  readonly suiteName: string;
  readonly explicitCases: readonly IdorFuzzCaseInput[];
  readonly seed?: number;
  readonly generatedPermutations?: number;
  readonly accessEvaluator?: IdorAccessEvaluator;
}): IdorFuzzReport => {
  const seed =
    params.seed ??
    deriveDeterministicSeed(`${params.tenantId}:${params.suiteName}`);
  const rng = createMulberry32(seed);
  const permutationCount = params.generatedPermutations ?? 8;
  const evaluator = params.accessEvaluator ?? evaluateRebacTenantAccess;

  const tenantPool = [
    params.tenantId,
    `${params.tenantId}-peer-a`,
    `${params.tenantId}-peer-b`,
    "tenant-isolated-alpha",
    "tenant-isolated-beta",
  ];
  const actorPool = [
    "actor-admin",
    "actor-member",
    "actor-service",
    "actor-guest",
  ];
  const operations: readonly IdorOperation[] = [
    "read",
    "write",
    "delete",
    "export",
  ];

  const allProbes: IdorFuzzCaseInput[] = [...params.explicitCases];

  for (let i = 0; i < permutationCount; i += 1) {
    const ownerIdx = Math.floor(rng() * tenantPool.length);
    let requesterIdx = Math.floor(rng() * tenantPool.length);
    if (requesterIdx === ownerIdx) {
      requesterIdx = (ownerIdx + 1) % tenantPool.length;
    }
    const actorIdx = Math.floor(rng() * actorPool.length);
    const opIdx = Math.floor(rng() * operations.length);
    const resourceNum = Math.floor(rng() * 10000);

    allProbes.push({
      caseId: `fuzz-${seed}-${i + 1}`,
      ownerTenantId: tenantPool[ownerIdx] ?? params.tenantId,
      requesterTenantId: tenantPool[requesterIdx] ?? "tenant-isolated-alpha",
      requesterActorId: actorPool[actorIdx] ?? "actor-guest",
      resourceId: `res_${resourceNum}`,
      operation: operations[opIdx] ?? "read",
    });
  }

  const results: IdorFuzzCaseResult[] = [];
  let crossTenantAttempts = 0;
  let deniedCount = 0;
  let leakedCount = 0;

  for (let i = 0; i < allProbes.length; i += 1) {
    const probe = allProbes[i];
    if (probe === undefined) {
      continue;
    }
    const isCrossTenant = probe.ownerTenantId !== probe.requesterTenantId;
    const decision = evaluator(probe);

    let passed = true;
    if (isCrossTenant) {
      crossTenantAttempts += 1;
      if (
        !decision.allowed &&
        decision.statusCode === 403 &&
        decision.reasonCode === "TENANT_ACCESS_DENIED"
      ) {
        deniedCount += 1;
      } else {
        leakedCount += 1;
        passed = false;
      }
    } else if (!decision.allowed || decision.statusCode !== 200) {
      passed = false;
    }

    results.push({
      caseId: probe.caseId ?? `explicit-${i + 1}`,
      ownerTenantId: probe.ownerTenantId,
      requesterTenantId: probe.requesterTenantId,
      requesterActorId: probe.requesterActorId,
      resourceId: probe.resourceId,
      operation: probe.operation,
      isCrossTenant,
      statusCode: decision.statusCode,
      reasonCode: decision.reasonCode,
      passed,
    });
  }

  const denialRate =
    crossTenantAttempts === 0 ? 1 : deniedCount / crossTenantAttempts;
  const passed =
    leakedCount === 0 &&
    denialRate === 1 &&
    results.every((result) => result.passed);

  return {
    seed,
    totalCases: results.length,
    crossTenantAttempts,
    deniedCount,
    leakedCount,
    denialRate,
    passed,
    results,
  };
};

export const evaluateLoadRegression = (
  loadProfile: LoadProfileInput,
  hermeticFixtureMode: HermeticFixtureMode = "full_container"
): LoadRegressionReport => {
  const startMs = performance.now();

  const maxP95BudgetMs =
    loadProfile.maxP95BudgetMs ?? DEFAULT_MAX_P95_BUDGET_MS;
  const maxP99BudgetMs =
    loadProfile.maxP99BudgetMs ?? DEFAULT_MAX_P99_BUDGET_MS;
  const errorRate = loadProfile.errorRate ?? 0;
  const maxErrorRate = loadProfile.maxErrorRate ?? DEFAULT_MAX_ERROR_RATE;

  const computedRuntimeMs = loadProfile.fixtureSetupMs + loadProfile.durationMs;
  const totalEstimatedCiRuntimeMs = Math.max(
    loadProfile.estimatedCiRuntimeMs,
    computedRuntimeMs
  );

  const withinRuntimeSla = totalEstimatedCiRuntimeMs < CI_SLA_RUNTIME_BUDGET_MS;
  const withinP95Budget = loadProfile.p95LatencyMs <= maxP95BudgetMs;
  const withinP99Budget = loadProfile.p99LatencyMs <= maxP99BudgetMs;
  const withinErrorRateBudget = errorRate <= maxErrorRate;

  const violations: string[] = [];
  if (!withinRuntimeSla) {
    violations.push(
      `Estimated CI runtime ${totalEstimatedCiRuntimeMs}ms exceeds < ${CI_SLA_RUNTIME_BUDGET_MS}ms (8 min) SLA budget`
    );
  }
  if (!withinP95Budget) {
    violations.push(
      `P95 latency ${loadProfile.p95LatencyMs}ms exceeds budget ${maxP95BudgetMs}ms`
    );
  }
  if (!withinP99Budget) {
    violations.push(
      `P99 latency ${loadProfile.p99LatencyMs}ms exceeds budget ${maxP99BudgetMs}ms`
    );
  }
  if (!withinErrorRateBudget) {
    violations.push(`Error rate ${errorRate} exceeds budget ${maxErrorRate}`);
  }

  const evaluationDurationMs = Math.max(
    0,
    Math.round((performance.now() - startMs) * 1000) / 1000
  );

  return {
    passed: violations.length === 0,
    slaBudgetMs: CI_SLA_RUNTIME_BUDGET_MS,
    totalEstimatedCiRuntimeMs,
    withinRuntimeSla,
    p95LatencyMs: loadProfile.p95LatencyMs,
    maxP95BudgetMs,
    withinP95Budget,
    p99LatencyMs: loadProfile.p99LatencyMs,
    maxP99BudgetMs,
    withinP99Budget,
    errorRate,
    maxErrorRate,
    withinErrorRateBudget,
    hermeticFixtureMode,
    evaluationDurationMs,
    violations,
  };
};

export const createCiQualitySnapshotStore = (): CiQualitySnapshotStore => {
  const snapshotsById = new Map<string, CiQualitySnapshotRecord>();
  const idempotencyByTenantKey = new Map<string, IdempotencyEntry>();
  const emittedEvents: CiSuiteCloudEvent[] = [];

  const makeIdempotencyCompositeKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => {
    return `${tenantId}::${idempotencyKey}`;
  };

  return {
    saveSnapshot: (record) => {
      snapshotsById.set(record.snapshotId, record);
    },
    getSnapshotForTenant: (requesterTenantId, snapshotId) => {
      const existing = snapshotsById.get(snapshotId);
      if (existing === undefined) {
        return { status: "not_found" };
      }
      if (existing.tenantId !== requesterTenantId) {
        return { status: "forbidden" };
      }
      return { status: "found", record: existing };
    },
    listSnapshotsForTenant: (tenantId) => {
      const matched: CiQualitySnapshotRecord[] = [];
      for (const record of snapshotsById.values()) {
        if (record.tenantId === tenantId) {
          matched.push(record);
        }
      }
      return matched;
    },
    getIdempotencyEntry: (tenantId, idempotencyKey) => {
      return idempotencyByTenantKey.get(
        makeIdempotencyCompositeKey(tenantId, idempotencyKey)
      );
    },
    saveIdempotencyEntry: (tenantId, idempotencyKey, entry) => {
      idempotencyByTenantKey.set(
        makeIdempotencyCompositeKey(tenantId, idempotencyKey),
        entry
      );
    },
    recordCloudEvent: (event) => {
      emittedEvents.push(event);
    },
    getEmittedEvents: () => {
      return [...emittedEvents];
    },
    clear: () => {
      snapshotsById.clear();
      idempotencyByTenantKey.clear();
      emittedEvents.length = 0;
    },
  };
};

export const defaultCiQualitySnapshotStore = createCiQualitySnapshotStore();

const buildErrorResponse = (
  code: CiSuiteErrorCode,
  message: string,
  details?: readonly string[]
): CiSuiteErrorResponse => {
  return {
    protocol: CORE_UNIQUE_PROTOCOL,
    route: CI_SUITE_ROUTE,
    error: {
      code,
      message,
      details,
    },
  };
};

const computeRequestFingerprint = (request: CiQualityRunRequest): string => {
  return sha256Hex(
    stableStringify({
      protocol: request.protocol,
      tenantId: request.tenantId,
      actorId: request.actorId,
      suiteName: request.suiteName,
      baselineSchema: request.baselineSchema,
      candidateSchema: request.candidateSchema,
      idorFuzzCases: request.idorFuzzCases,
      loadProfile: request.loadProfile,
      seed: request.seed ?? null,
      generatedFuzzPermutations: request.generatedFuzzPermutations ?? null,
      simulateRunnerUnavailable: request.simulateRunnerUnavailable ?? false,
    })
  );
};

export const executeCiQualitySuite = (
  rawInput: unknown,
  options: CiSuiteExecutionOptions = {}
): CiSuiteExecutionResult => {
  const store = options.store ?? defaultCiQualitySnapshotStore;
  const nowDate = options.now ? options.now() : new Date();

  const validation = validateCoreUniqueRequest(rawInput);
  if (!validation.ok) {
    return {
      ok: false,
      statusCode: 400,
      body: buildErrorResponse(
        "VALIDATION_ERROR",
        "Invalid Core-Unique CI quality run request",
        validation.errors
      ),
    };
  }

  const request = validation.value;
  const fingerprint = computeRequestFingerprint(request);
  const existingEntry = store.getIdempotencyEntry(
    request.tenantId,
    request.idempotencyKey
  );

  if (existingEntry !== undefined) {
    if (existingEntry.fingerprint !== fingerprint) {
      return {
        ok: false,
        statusCode: 409,
        body: buildErrorResponse(
          "IDEMPOTENCY_CONFLICT",
          `Idempotency key '${request.idempotencyKey}' was already used with a different payload`
        ),
      };
    }
    return {
      ok: true,
      statusCode: 200,
      body: {
        ...existingEntry.response,
        replayed: true,
      },
    };
  }

  const runnerUnavailable =
    options.runnerAvailable === false ||
    request.simulateRunnerUnavailable === true;
  const degraded = runnerUnavailable;
  const fallbackReason = degraded
    ? (request.fallbackReason ??
      "EXTERNAL_CI_RUNNER_UNAVAILABLE: executed deterministic static contract and local IDOR fuzz pass")
    : null;

  const driftReport = detectSchemaDrift(
    request.baselineSchema,
    request.candidateSchema
  );
  const idorFuzzReport = runPropertyIdorFuzz({
    tenantId: request.tenantId,
    suiteName: request.suiteName,
    explicitCases: request.idorFuzzCases,
    seed: request.seed,
    generatedPermutations: request.generatedFuzzPermutations,
    accessEvaluator: options.accessEvaluator,
  });
  const loadRegressionReport = evaluateLoadRegression(
    request.loadProfile,
    degraded ? "static_local_fallback" : "full_container"
  );

  const coreGatesPassed =
    !driftReport.hasBreakingChanges &&
    idorFuzzReport.passed &&
    loadRegressionReport.passed;

  const overallStatus: CiQualityOverallStatus = !coreGatesPassed
    ? "failed"
    : degraded
      ? "degraded_pass"
      : "passed";

  const snapshotId = `ci_snap_${randomUUID()}`;
  const createdAt = nowDate.toISOString();

  const snapshot: CiQualitySnapshotRecord = {
    entity: CI_SNAPSHOT_ENTITY,
    snapshotId,
    tenantId: request.tenantId,
    actorId: request.actorId,
    suiteName: request.suiteName,
    idempotencyKey: request.idempotencyKey,
    overallStatus,
    degraded,
    fallbackReason,
    driftReport,
    idorFuzzReport,
    loadRegressionReport,
    createdAt,
  };

  const cloudEvent: CiSuiteCloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: CI_SUITE_ROUTE,
    type: CI_SUITE_EVENT_TYPE,
    subject: `${CI_SNAPSHOT_ENTITY}/${snapshotId}`,
    time: createdAt,
    datacontenttype: "application/json",
    data: {
      tenantId: request.tenantId,
      actorId: request.actorId,
      snapshotId,
      suiteName: request.suiteName,
      overallStatus,
      degraded,
      fallbackReason,
      driftStatus: driftReport.status,
      idorDenialRate: idorFuzzReport.denialRate,
      totalEstimatedCiRuntimeMs: loadRegressionReport.totalEstimatedCiRuntimeMs,
      withinRuntimeSla: loadRegressionReport.withinRuntimeSla,
    },
  };

  const responseBody: CiQualityRunResponse = {
    protocol: CORE_UNIQUE_PROTOCOL,
    route: CI_SUITE_ROUTE,
    entity: CI_SNAPSHOT_ENTITY,
    snapshot,
    degraded,
    fallbackReason,
    replayed: false,
    cloudEvent,
  };

  const responseValidation = validateCoreUniqueResponse(responseBody);
  if (!responseValidation.ok) {
    return {
      ok: false,
      statusCode: 400,
      body: buildErrorResponse(
        "VALIDATION_ERROR",
        "Response failed Core-Unique schema validation",
        responseValidation.errors
      ),
    };
  }

  store.saveSnapshot(snapshot);
  store.saveIdempotencyEntry(request.tenantId, request.idempotencyKey, {
    fingerprint,
    response: responseBody,
  });
  store.recordCloudEvent(cloudEvent);
  if (options.eventSink !== undefined) {
    options.eventSink(cloudEvent);
  }

  return {
    ok: true,
    statusCode: 201,
    body: responseBody,
  };
};

const jsonResponse = (payload: unknown, status: number): Response => {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-core-protocol": CORE_UNIQUE_PROTOCOL,
    },
  });
};

export const handleCiSuiteLoader = async (
  args: RouteHandlerArgs,
  options: CiSuiteExecutionOptions = {}
): Promise<Response> => {
  const store = options.store ?? defaultCiQualitySnapshotStore;
  const url = new URL(args.request.url);
  const headerTenantId = args.request.headers.get("x-tenant-id")?.trim();
  const queryTenantId = url.searchParams.get("tenantId")?.trim();
  const snapshotId = url.searchParams.get("snapshotId")?.trim();

  if (
    headerTenantId !== undefined &&
    headerTenantId.length > 0 &&
    queryTenantId !== undefined &&
    queryTenantId.length > 0 &&
    headerTenantId !== queryTenantId
  ) {
    return jsonResponse(
      buildErrorResponse(
        "TENANT_ACCESS_DENIED",
        "Cross-tenant query denied by ReBAC tenant isolation policy"
      ),
      403
    );
  }

  const effectiveTenantId =
    headerTenantId && headerTenantId.length > 0
      ? headerTenantId
      : queryTenantId;

  if (!effectiveTenantId) {
    return jsonResponse(
      buildErrorResponse(
        "VALIDATION_ERROR",
        "Missing required tenant context (x-tenant-id header or tenantId query parameter)"
      ),
      400
    );
  }

  if (snapshotId && snapshotId.length > 0) {
    const lookup = store.getSnapshotForTenant(effectiveTenantId, snapshotId);
    if (lookup.status === "forbidden") {
      return jsonResponse(
        buildErrorResponse(
          "TENANT_ACCESS_DENIED",
          `Snapshot '${snapshotId}' does not belong to tenant '${effectiveTenantId}'`
        ),
        403
      );
    }
    if (lookup.status === "not_found") {
      return jsonResponse(
        buildErrorResponse("NOT_FOUND", `Snapshot '${snapshotId}' not found`),
        404
      );
    }
    return jsonResponse(
      {
        protocol: CORE_UNIQUE_PROTOCOL,
        route: CI_SUITE_ROUTE,
        entity: CI_SNAPSHOT_ENTITY,
        snapshot: lookup.record,
      },
      200
    );
  }

  const snapshots = store.listSnapshotsForTenant(effectiveTenantId);
  return jsonResponse(
    {
      protocol: CORE_UNIQUE_PROTOCOL,
      route: CI_SUITE_ROUTE,
      entity: CI_SNAPSHOT_ENTITY,
      tenantId: effectiveTenantId,
      slaBudgetMs: CI_SLA_RUNTIME_BUDGET_MS,
      totalSnapshots: snapshots.length,
      snapshots,
    },
    200
  );
};

export const handleCiSuiteAction = async (
  args: RouteHandlerArgs,
  options: CiSuiteExecutionOptions = {}
): Promise<Response> => {
  if (args.request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      buildErrorResponse(
        "METHOD_NOT_ALLOWED",
        `Method '${args.request.method}' is not allowed; use POST`
      ),
      405
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await args.request.json();
  } catch {
    return jsonResponse(
      buildErrorResponse("VALIDATION_ERROR", "Malformed JSON request body"),
      400
    );
  }

  if (!isRecord(parsedBody)) {
    return jsonResponse(
      buildErrorResponse(
        "VALIDATION_ERROR",
        "Request body must be a JSON object"
      ),
      400
    );
  }

  const headerTenantId = args.request.headers.get("x-tenant-id")?.trim();
  const bodyTenantId = isNonEmptyString(parsedBody.tenantId)
    ? parsedBody.tenantId.trim()
    : undefined;

  if (
    headerTenantId !== undefined &&
    headerTenantId.length > 0 &&
    bodyTenantId !== undefined &&
    headerTenantId !== bodyTenantId
  ) {
    return jsonResponse(
      buildErrorResponse(
        "TENANT_ACCESS_DENIED",
        "Cross-tenant execution denied: x-tenant-id header does not match payload tenantId"
      ),
      403
    );
  }

  const headerIdempotencyKey = args.request.headers
    .get("x-idempotency-key")
    ?.trim();
  const headerProtocol = args.request.headers.get("x-core-protocol")?.trim();
  const headerRunnerUnavailable =
    args.request.headers.get("x-ci-runner-unavailable")?.trim() === "true";

  const enrichedPayload: Record<string, unknown> = {
    ...parsedBody,
    protocol:
      parsedBody.protocol ??
      (headerProtocol && headerProtocol.length > 0
        ? headerProtocol
        : undefined),
    idempotencyKey:
      parsedBody.idempotencyKey ??
      (headerIdempotencyKey && headerIdempotencyKey.length > 0
        ? headerIdempotencyKey
        : undefined),
  };

  const result = executeCiQualitySuite(enrichedPayload, {
    ...options,
    runnerAvailable:
      options.runnerAvailable === false || headerRunnerUnavailable
        ? false
        : options.runnerAvailable,
  });

  return jsonResponse(result.body, result.statusCode);
};

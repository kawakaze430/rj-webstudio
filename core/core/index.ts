export {
  CWV_DEFAULT_PAGE_SIZE,
  CWV_EFFORT_LEVEL,
  CWV_ERROR_CODES,
  CWV_MAX_PAGE_SIZE,
  CWV_MAX_PAYLOAD_BYTES,
  CWV_MEMORY_CEILING_BYTES,
  CWV_OPTIMIZER_CONTRACTS,
  CWV_OPTIMIZER_ENDPOINT,
  CWV_OPTIMIZER_ENTITY,
  CWV_OPTIMIZER_EVENT_TYPE,
  CWV_OPTIMIZER_FREEZE,
  CWV_OPTIMIZER_OWNER,
  CWV_OPTIMIZER_RELEASE,
  CWV_OPTIMIZER_ROLE,
  CWV_RISK_LEVEL,
  CWV_RRF_K,
  CWV_STATE_STATUS,
  CWV_VITAL_KEYS,
  decodeCursor,
  encodeCursor,
  hasPrototypePollution,
  validateCwvOptimizeRequest,
  validatePayloadSize,
} from "./core_web_vitals_optimizer_schema";

export type {
  CwvActionCandidate,
  CwvCursorPayload,
  CwvEffortLevel,
  CwvErrorCode,
  CwvMetricSnapshot,
  CwvOptimizationAction,
  CwvOptimizeRequest,
  CwvOptimizeResponse,
  CwvPredicateFilter,
  CwvRiskLevel,
  CwvStatePageResponse,
  CwvStateStatus,
  CwvVitalKey,
  PersistedF06StateRecord,
  QueryPlanSummary,
  ValidationResult,
} from "./core_web_vitals_optimizer_schema";

export {
  CwvOptimizerError,
  DEFAULT_CWV_CANDIDATES,
  applyPredicatePushdown,
  computeStateAuditChecksum,
  createCwvOptimizerService,
  hasPermissionBit,
  intersectPermissionBitmaps,
  rankActionsWithRrf,
  toPermissionBitmap,
  verifyStateChecksumChain,
} from "./core_web_vitals_optimizer_service";

export type {
  CwvChecksumVerificationResult,
  CwvOptimizerService,
  CwvOptimizerServiceOptions,
} from "./core_web_vitals_optimizer_service";

export {
  CWV_CIRCUIT_BREAKER_DEFAULTS,
  CWV_DEFAULT_TIMEOUTS_MS,
  CWV_RETRY_DEFAULTS,
  createCwvOptimizerAdapter,
  handleCwvOptimizerHttpRequest,
} from "./core_web_vitals_optimizer_adapter";

export type {
  CwvAuthContext,
  CwvCircuitBreakerConfig,
  CwvCircuitBreakerSnapshot,
  CwvErrorEnvelope,
  CwvOptimizerAdapter,
  CwvOptimizerAdapterOptions,
  CwvProviderExecutor,
  CwvRetryConfig,
  CwvStructuredLogEntry,
  CwvTimeoutConfig,
} from "./core_web_vitals_optimizer_adapter";

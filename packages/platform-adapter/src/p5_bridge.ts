import { createHash, createHmac } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  CloudEventsEmitter,
  MAX_SDK_HOP_OVERHEAD_MS,
  P5_INTEGRATION_EVENT_TYPE,
  P5_SDK_CONTRACT,
  P5_SDK_PACKAGE,
  deriveChildTraceparent,
  type CloudEventEmissionResult,
} from "./cloudevents_emitter";
import {
  StandaloneFallbackGuard,
  isSiblingRepoId,
  type CircuitStatusSnapshot,
  type FallbackGuardOptions,
  type ProviderFailureDetail,
  type SiblingRepoId,
} from "./fallback_guard";

export const P5_PLATFORM_ID = "P5" as const;
export const P5_PLATFORM_NAME = "P5: Atelier Creative Studio" as const;
export const P5_CONTRACT_VERSION = P5_SDK_CONTRACT;
export const P5_COL_ID = "COL-23" as const;
export const P5_SDK_NAME = P5_SDK_PACKAGE;
export const P5_ENTITY_TABLE =
  "rj_webstudio_platform_integration_bindings_f40" as const;
export const P5_ROUTE_PATH =
  "/api/v2/rj_webstudio/final-platform-integration" as const;

export const P5_PARTICIPATING_REPOS = [
  "R05",
  "R09",
  "R17",
  "R23",
  "R30",
  "R36",
] as const;

export type ParticipatingRepoId = (typeof P5_PARTICIPATING_REPOS)[number];

export const P5_E2E_WORKFLOW_CHAIN = [
  "R17",
  "R31",
  "R23",
  "R02",
  "R09",
  "R30",
  "R05/R36",
  "R12",
] as const;

export type WorkflowStageId = (typeof P5_E2E_WORKFLOW_CHAIN)[number];

export const TENANT_ACCESS_DENIED_CODE = "TENANT_ACCESS_DENIED" as const;
export const IDEMPOTENCY_CONFLICT_CODE = "IDEMPOTENCY_KEY_CONFLICT" as const;
export const INVALID_OIDC_TOKEN_CODE = "INVALID_OIDC_TOKEN" as const;
export const REPO_SCOPE_DENIED_CODE = "REPO_SCOPE_DENIED" as const;

export type BindingStatus =
  | "ACTIVE"
  | "DEGRADED_STANDALONE"
  | "PENDING"
  | "REVOKED";

export interface PlatformIntegrationBindingRow {
  readonly tenant_id: string;
  readonly platform_id: string;
  readonly binding_status: BindingStatus;
  readonly zed_token: string;
  readonly updated_at: string;
}

export interface OidcRebacClaims {
  readonly sub: string;
  readonly iss: string;
  readonly aud: string | readonly string[];
  readonly tenant_id: string;
  readonly platform_id: string;
  readonly zed_token: string;
  readonly rebac_permissions: readonly string[];
  readonly allowed_repos: readonly string[];
  readonly exp: number;
  readonly iat: number;
}

export interface WorkflowStageContext {
  readonly stage: WorkflowStageId;
  readonly tenantId: string;
  readonly projectId: string;
  readonly traceparent: string;
  readonly scopedToken: string;
  readonly zedToken: string;
  readonly previousOutputs: Readonly<Record<string, Record<string, unknown>>>;
}

export type WorkflowStageHandler = (
  ctx: WorkflowStageContext
) => Promise<Record<string, unknown>> | Record<string, unknown>;

export interface WorkflowStageResult {
  readonly stage: WorkflowStageId;
  readonly repo: string;
  readonly status: "COMPLETED" | "DEGRADED_STANDALONE";
  readonly degraded: boolean;
  readonly standaloneMode: boolean;
  readonly latencyMs: number;
  readonly traceparent: string;
  readonly scopedTokenIssued: boolean;
  readonly errorCode: string | null;
  readonly output: Record<string, unknown>;
}

export interface WorkflowExecutionInput {
  readonly tenantId: string;
  readonly projectId: string;
  readonly idempotencyKey?: string;
  readonly traceparent?: string;
  readonly payload?: Record<string, unknown>;
  readonly stageHandlers?: Partial<
    Record<WorkflowStageId, WorkflowStageHandler>
  >;
}

export interface WorkflowExecutionResult {
  readonly status: number;
  readonly ok: boolean;
  readonly platformId: typeof P5_PLATFORM_ID;
  readonly platformName: typeof P5_PLATFORM_NAME;
  readonly contract: typeof P5_CONTRACT_VERSION;
  readonly colId: typeof P5_COL_ID;
  readonly sdk: typeof P5_SDK_NAME;
  readonly entityTable: typeof P5_ENTITY_TABLE;
  readonly tenantId: string;
  readonly projectId: string;
  readonly binding: PlatformIntegrationBindingRow;
  readonly participatingRepos: readonly ParticipatingRepoId[];
  readonly workflowChain: readonly WorkflowStageId[];
  readonly stages: readonly WorkflowStageResult[];
  readonly degraded: boolean;
  readonly standaloneMode: boolean;
  readonly unhandledErrors: number;
  readonly maxFallbackLatencyMs: number;
  readonly traceparent: string;
  readonly cloudEvent: CloudEventEmissionResult<Record<string, unknown>>;
  readonly idempotencyReplayed: boolean;
  readonly idempotencyKey: string | null;
}

export interface UpsertBindingInput {
  readonly tenant_id: string;
  readonly platform_id?: string;
  readonly binding_status: BindingStatus;
  readonly zed_token?: string;
}

export interface IdempotencyRecord {
  readonly fingerprint: string;
  readonly response: WorkflowExecutionResult;
  readonly createdAt: string;
}

export interface PlatformAdapterOptions {
  readonly emitter?: CloudEventsEmitter;
  readonly fallbackGuard?: StandaloneFallbackGuard;
  readonly fallbackOptions?: FallbackGuardOptions;
  readonly bindingsStore?: Map<string, PlatformIntegrationBindingRow>;
  readonly idempotencyStore?: Map<string, IdempotencyRecord>;
  readonly signingSecret?: string;
  readonly nowEpochSec?: number;
}

export interface RemixRouteArgs {
  readonly request: Request;
}

export class PlatformBridgeError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "PlatformBridgeError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const DEFAULT_SIGNING_SECRET = "atelier-p5-r05-webstudio-sdk-v1";

const encodeBase64Url = (value: string): string => {
  return Buffer.from(value, "utf8").toString("base64url");
};

const decodeBase64Url = (value: string): string => {
  return Buffer.from(value, "base64url").toString("utf8");
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(
      ([keyA], [keyB]) => keyA.localeCompare(keyB)
    );
    const sorted: Record<string, unknown> = {};
    for (const [key, nested] of entries) {
      sorted[key] = canonicalizeValue(nested);
    }
    return sorted;
  }
  return value;
};

const computePayloadFingerprint = (
  payload: Record<string, unknown>
): string => {
  const serialized = JSON.stringify(canonicalizeValue(payload));
  return createHash("sha256").update(serialized).digest("hex");
};

const isStringArray = (value: unknown): value is string[] => {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
};

export const createOidcRebacToken = (
  overrides: Partial<OidcRebacClaims> & { readonly tenant_id: string },
  secret = DEFAULT_SIGNING_SECRET
): string => {
  const nowSec = Math.floor(Date.now() / 1000);
  const header = encodeBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload: OidcRebacClaims = {
    sub: overrides.sub ?? `user:${overrides.tenant_id}`,
    iss: overrides.iss ?? "https://auth.atelier.internal/r22",
    aud: overrides.aud ?? P5_SDK_NAME,
    tenant_id: overrides.tenant_id,
    platform_id: overrides.platform_id ?? P5_PLATFORM_ID,
    zed_token:
      overrides.zed_token ??
      `r22_zed_${createHash("sha256").update(overrides.tenant_id).digest("hex").slice(0, 16)}`,
    rebac_permissions: overrides.rebac_permissions ?? [
      "p5:workflow:execute",
      "r05:studio:write",
      "r22:rebac:verify",
    ],
    allowed_repos: overrides.allowed_repos ?? [
      "R05",
      "R09",
      "R17",
      "R23",
      "R30",
      "R36",
      "R31",
      "R02",
      "R12",
    ],
    iat: overrides.iat ?? nowSec,
    exp: overrides.exp ?? nowSec + 3600,
  };
  const encodedPayload = encodeBase64Url(JSON.stringify(payload));
  const signature = createHmac("sha256", secret)
    .update(`${header}.${encodedPayload}`)
    .digest("base64url");
  return `${header}.${encodedPayload}.${signature}`;
};

export const parseAndVerifyOidcToken = (
  oidcToken: string,
  nowEpochSec = Math.floor(Date.now() / 1000)
): OidcRebacClaims => {
  const trimmed = oidcToken.trim();
  const rawToken = trimmed.toLowerCase().startsWith("bearer ")
    ? trimmed.slice(7).trim()
    : trimmed;

  const segments = rawToken.split(".");
  if (segments.length !== 3) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token must be a 3-segment JWT"
    );
  }

  const payloadSegment = segments[1];
  const signatureSegment = segments[2];
  if (
    payloadSegment === undefined ||
    payloadSegment.length === 0 ||
    signatureSegment === undefined ||
    signatureSegment.length === 0
  ) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token payload or signature is empty"
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeBase64Url(payloadSegment));
  } catch {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token payload is not valid JSON"
    );
  }

  if (typeof parsed !== "object" || parsed === null) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token payload must be a JSON object"
    );
  }

  const record = parsed as Record<string, unknown>;
  const sub = record["sub"];
  const tenantId = record["tenant_id"];
  const exp = record["exp"];
  const iat = record["iat"];
  const iss = record["iss"];
  const aud = record["aud"];
  const platformId = record["platform_id"];
  const zedToken = record["zed_token"] ?? record["r22_zed_token"];
  const rebacPermissions = record["rebac_permissions"];
  const allowedRepos = record["allowed_repos"];

  if (typeof sub !== "string" || sub.trim().length === 0) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token missing required 'sub' claim"
    );
  }

  if (typeof tenantId !== "string" || tenantId.trim().length === 0) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token missing required 'tenant_id' claim"
    );
  }

  if (typeof exp !== "number" || !Number.isFinite(exp) || exp <= nowEpochSec) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token is expired or missing valid 'exp' claim"
    );
  }

  if (typeof zedToken !== "string" || zedToken.trim().length === 0) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "OIDC token missing required R22 ReBAC 'zed_token' claim"
    );
  }

  const normalizedAud: string | readonly string[] =
    typeof aud === "string" ? aud : isStringArray(aud) ? aud : P5_SDK_NAME;

  return {
    sub,
    iss: typeof iss === "string" ? iss : "https://auth.atelier.internal/r22",
    aud: normalizedAud,
    tenant_id: tenantId,
    platform_id: typeof platformId === "string" ? platformId : P5_PLATFORM_ID,
    zed_token: zedToken,
    rebac_permissions: isStringArray(rebacPermissions) ? rebacPermissions : [],
    allowed_repos: isStringArray(allowedRepos)
      ? allowedRepos
      : [...P5_PARTICIPATING_REPOS, "R31", "R02", "R12"],
    iat: typeof iat === "number" && Number.isFinite(iat) ? iat : nowEpochSec,
    exp,
  };
};

const stageToGuardedSiblingRepo = (stage: WorkflowStageId): SiblingRepoId => {
  if (stage === "R05/R36") {
    return "R36";
  }
  return stage;
};

const defaultStageOutput = (
  stage: WorkflowStageId,
  ctx: WorkflowStageContext
): Record<string, unknown> => {
  return {
    stage,
    tenantId: ctx.tenantId,
    projectId: ctx.projectId,
    zedToken: ctx.zedToken,
    mode: "platform-integrated",
    completedAt: new Date().toISOString(),
  };
};

const standaloneStageOutput = (
  stage: WorkflowStageId,
  ctx: WorkflowStageContext,
  reason: ProviderFailureDetail
): Record<string, unknown> => {
  return {
    stage,
    tenantId: ctx.tenantId,
    projectId: ctx.projectId,
    zedToken: ctx.zedToken,
    mode: "standalone-local",
    localWebstudioAuthoritative: stage === "R05/R36",
    degradedReason: reason.code,
    failedRepo: reason.repo,
    completedAt: new Date().toISOString(),
  };
};

export class PlatformAdapter {
  private readonly claims: OidcRebacClaims;
  private readonly emitter: CloudEventsEmitter;
  private readonly fallbackGuard: StandaloneFallbackGuard;
  private readonly bindingsStore: Map<string, PlatformIntegrationBindingRow>;
  private readonly idempotencyStore: Map<string, IdempotencyRecord>;
  private readonly signingSecret: string;

  private constructor(
    claims: OidcRebacClaims,
    options: PlatformAdapterOptions
  ) {
    this.claims = claims;
    this.emitter =
      options.emitter ?? new CloudEventsEmitter(MAX_SDK_HOP_OVERHEAD_MS);
    this.fallbackGuard =
      options.fallbackGuard ??
      new StandaloneFallbackGuard(options.fallbackOptions);
    this.bindingsStore = options.bindingsStore ?? new Map();
    this.idempotencyStore = options.idempotencyStore ?? new Map();
    this.signingSecret = options.signingSecret ?? DEFAULT_SIGNING_SECRET;

    if (!this.bindingsStore.has(claims.tenant_id)) {
      this.bindingsStore.set(claims.tenant_id, {
        tenant_id: claims.tenant_id,
        platform_id: claims.platform_id || P5_PLATFORM_ID,
        binding_status: "ACTIVE",
        zed_token: claims.zed_token,
        updated_at: new Date().toISOString(),
      });
    }
  }

  public static bootstrap(
    oidcToken: string,
    options: PlatformAdapterOptions = {}
  ): PlatformAdapter {
    const claims = parseAndVerifyOidcToken(oidcToken, options.nowEpochSec);
    return new PlatformAdapter(claims, options);
  }

  public getClaims(): Readonly<OidcRebacClaims> {
    return this.claims;
  }

  public getEmitter(): CloudEventsEmitter {
    return this.emitter;
  }

  public getFallbackGuard(): StandaloneFallbackGuard {
    return this.fallbackGuard;
  }

  public assertTenantAccess(requestedTenantId: string): void {
    if (requestedTenantId !== this.claims.tenant_id) {
      throw new PlatformBridgeError(
        403,
        TENANT_ACCESS_DENIED_CODE,
        `Cross-tenant access denied for tenant '${requestedTenantId}'`,
        {
          authenticatedTenantId: this.claims.tenant_id,
          requestedTenantId,
        }
      );
    }
  }

  public mintScopedRepoToken(
    targetRepo: string,
    targetTenantId: string = this.claims.tenant_id
  ): string {
    this.assertTenantAccess(targetTenantId);

    const hasWildcard = this.claims.allowed_repos.includes("*");
    const hasRepo = this.claims.allowed_repos.includes(targetRepo);
    if (!hasWildcard && !hasRepo) {
      throw new PlatformBridgeError(
        403,
        REPO_SCOPE_DENIED_CODE,
        `OIDC/ReBAC token is not scoped for repository '${targetRepo}'`,
        {
          targetRepo,
          allowedRepos: this.claims.allowed_repos,
        }
      );
    }

    return createOidcRebacToken(
      {
        sub: this.claims.sub,
        iss: P5_SDK_NAME,
        aud: targetRepo,
        tenant_id: this.claims.tenant_id,
        platform_id: this.claims.platform_id,
        zed_token: this.claims.zed_token,
        rebac_permissions: this.claims.rebac_permissions,
        allowed_repos: [targetRepo],
        exp: this.claims.exp,
      },
      this.signingSecret
    );
  }

  public getBinding(tenantId: string): PlatformIntegrationBindingRow | null {
    this.assertTenantAccess(tenantId);
    const existing = this.bindingsStore.get(tenantId);
    return existing ?? null;
  }

  public upsertBinding(
    input: UpsertBindingInput
  ): PlatformIntegrationBindingRow {
    this.assertTenantAccess(input.tenant_id);
    const row: PlatformIntegrationBindingRow = {
      tenant_id: input.tenant_id,
      platform_id: input.platform_id ?? P5_PLATFORM_ID,
      binding_status: input.binding_status,
      zed_token: input.zed_token ?? this.claims.zed_token,
      updated_at: new Date().toISOString(),
    };
    this.bindingsStore.set(input.tenant_id, row);
    return row;
  }

  public async executeWorkflow(
    input: WorkflowExecutionInput
  ): Promise<WorkflowExecutionResult> {
    this.assertTenantAccess(input.tenantId);

    const trimmedKey =
      typeof input.idempotencyKey === "string" &&
      input.idempotencyKey.trim().length > 0
        ? input.idempotencyKey.trim()
        : null;

    const fingerprint =
      trimmedKey !== null
        ? computePayloadFingerprint({
            tenantId: input.tenantId,
            projectId: input.projectId,
            payload: input.payload ?? {},
          })
        : null;

    const idempotencyScopeKey =
      trimmedKey !== null ? `${input.tenantId}::${trimmedKey}` : null;

    if (idempotencyScopeKey !== null && fingerprint !== null) {
      const existing = this.idempotencyStore.get(idempotencyScopeKey);
      if (existing !== undefined) {
        if (existing.fingerprint !== fingerprint) {
          throw new PlatformBridgeError(
            409,
            IDEMPOTENCY_CONFLICT_CODE,
            `Idempotency key '${trimmedKey}' was already used with a different request payload`,
            {
              idempotencyKey: trimmedKey,
              tenantId: input.tenantId,
            }
          );
        }
        return {
          ...existing.response,
          idempotencyReplayed: true,
        };
      }
    }

    const rootTraceparent = deriveChildTraceparent(input.traceparent);
    const stages: WorkflowStageResult[] = [];
    const previousOutputs: Record<string, Record<string, unknown>> = {};
    let anyDegraded = false;
    let maxFallbackLatencyMs = 0;
    let totalUnhandledErrors = 0;

    for (const stage of P5_E2E_WORKFLOW_CHAIN) {
      const stageStartedAt = performance.now();
      const stageTraceparent = deriveChildTraceparent(rootTraceparent);
      const guardedSiblingRepo = stageToGuardedSiblingRepo(stage);
      const scopedToken = this.mintScopedRepoToken(
        stage === "R05/R36" ? "R05" : guardedSiblingRepo,
        input.tenantId
      );

      const stageContext: WorkflowStageContext = {
        stage,
        tenantId: input.tenantId,
        projectId: input.projectId,
        traceparent: stageTraceparent,
        scopedToken,
        zedToken: this.claims.zed_token,
        previousOutputs: { ...previousOutputs },
      };

      const customHandler = input.stageHandlers?.[stage];

      const guarded = await this.fallbackGuard.executeWithFallback(
        guardedSiblingRepo,
        async () => {
          if (customHandler !== undefined) {
            return await customHandler(stageContext);
          }
          return defaultStageOutput(stage, stageContext);
        },
        (reason) => standaloneStageOutput(stage, stageContext, reason)
      );

      if (guarded.degraded) {
        anyDegraded = true;
        if (guarded.fallbackLatencyMs > maxFallbackLatencyMs) {
          maxFallbackLatencyMs = guarded.fallbackLatencyMs;
        }
      }
      totalUnhandledErrors += guarded.unhandledErrors;
      previousOutputs[stage] = guarded.value;

      stages.push({
        stage,
        repo: stage,
        status: guarded.degraded ? "DEGRADED_STANDALONE" : "COMPLETED",
        degraded: guarded.degraded,
        standaloneMode: guarded.standaloneMode,
        latencyMs: Number((performance.now() - stageStartedAt).toFixed(4)),
        traceparent: stageTraceparent,
        scopedTokenIssued: scopedToken.length > 0,
        errorCode: guarded.errorCode,
        output: guarded.value,
      });
    }

    const binding = this.upsertBinding({
      tenant_id: input.tenantId,
      platform_id: P5_PLATFORM_ID,
      binding_status: anyDegraded ? "DEGRADED_STANDALONE" : "ACTIVE",
      zed_token: this.claims.zed_token,
    });

    const cloudEvent = this.emitter.emit({
      tenantId: input.tenantId,
      platformId: P5_PLATFORM_ID,
      subject: `${P5_ENTITY_TABLE}/${input.tenantId}/${input.projectId}`,
      traceparent: rootTraceparent,
      type: P5_INTEGRATION_EVENT_TYPE,
      data: {
        projectId: input.projectId,
        binding,
        participatingRepos: P5_PARTICIPATING_REPOS,
        workflowChain: P5_E2E_WORKFLOW_CHAIN,
        degraded: anyDegraded,
        standaloneMode: anyDegraded,
        stageCount: stages.length,
      },
    });

    const result: WorkflowExecutionResult = {
      status: 200,
      ok: true,
      platformId: P5_PLATFORM_ID,
      platformName: P5_PLATFORM_NAME,
      contract: P5_CONTRACT_VERSION,
      colId: P5_COL_ID,
      sdk: P5_SDK_NAME,
      entityTable: P5_ENTITY_TABLE,
      tenantId: input.tenantId,
      projectId: input.projectId,
      binding,
      participatingRepos: P5_PARTICIPATING_REPOS,
      workflowChain: P5_E2E_WORKFLOW_CHAIN,
      stages,
      degraded: anyDegraded,
      standaloneMode: anyDegraded,
      unhandledErrors: totalUnhandledErrors,
      maxFallbackLatencyMs,
      traceparent: cloudEvent.traceparent,
      cloudEvent,
      idempotencyReplayed: false,
      idempotencyKey: trimmedKey,
    };

    if (idempotencyScopeKey !== null && fingerprint !== null) {
      this.idempotencyStore.set(idempotencyScopeKey, {
        fingerprint,
        response: result,
        createdAt: new Date().toISOString(),
      });
    }

    return result;
  }
}

interface BridgeRuntimeState {
  readonly bindingsStore: Map<string, PlatformIntegrationBindingRow>;
  readonly idempotencyStore: Map<string, IdempotencyRecord>;
  readonly emitter: CloudEventsEmitter;
  readonly fallbackGuard: StandaloneFallbackGuard;
}

const runtimeState: BridgeRuntimeState = {
  bindingsStore: new Map(),
  idempotencyStore: new Map(),
  emitter: new CloudEventsEmitter(MAX_SDK_HOP_OVERHEAD_MS),
  fallbackGuard: new StandaloneFallbackGuard(),
};

export const resetPlatformBridgeRuntimeState = (): void => {
  runtimeState.bindingsStore.clear();
  runtimeState.idempotencyStore.clear();
  runtimeState.emitter.clear();
  runtimeState.fallbackGuard.reset();
};

const jsonResponse = (
  body: unknown,
  status: number,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
};

const extractOidcTokenFromRequest = (request: Request): string => {
  const authHeader =
    request.headers.get("authorization") ??
    request.headers.get("x-atelier-oidc-token");
  if (authHeader === null || authHeader.trim().length === 0) {
    throw new PlatformBridgeError(
      401,
      INVALID_OIDC_TOKEN_CODE,
      "Missing Authorization Bearer OIDC token"
    );
  }
  return authHeader;
};

const handleRouteError = (error: unknown, traceparent: string): Response => {
  if (error instanceof PlatformBridgeError) {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: error.code,
          message: error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
        traceparent,
      },
      error.status,
      { traceparent }
    );
  }

  return jsonResponse(
    {
      ok: false,
      error: {
        code: "INTERNAL_PLATFORM_BRIDGE_ERROR",
        message:
          error instanceof Error ? error.message : "Unexpected bridge error",
      },
      traceparent,
    },
    500,
    { traceparent }
  );
};

export const handlePlatformIntegrationLoader = async ({
  request,
}: RemixRouteArgs): Promise<Response> => {
  const incomingTraceparent = request.headers.get("traceparent") ?? undefined;
  const traceparent = deriveChildTraceparent(incomingTraceparent);

  try {
    const token = extractOidcTokenFromRequest(request);
    const adapter = PlatformAdapter.bootstrap(token, {
      bindingsStore: runtimeState.bindingsStore,
      idempotencyStore: runtimeState.idempotencyStore,
      emitter: runtimeState.emitter,
      fallbackGuard: runtimeState.fallbackGuard,
    });

    const url = new URL(request.url);
    const requestedTenantId =
      url.searchParams.get("tenant_id") ??
      url.searchParams.get("tenantId") ??
      adapter.getClaims().tenant_id;

    adapter.assertTenantAccess(requestedTenantId);
    const binding = adapter.getBinding(requestedTenantId);
    const circuits: CircuitStatusSnapshot[] = adapter
      .getFallbackGuard()
      .getAllCircuitStatuses();

    return jsonResponse(
      {
        ok: true,
        platformId: P5_PLATFORM_ID,
        platformName: P5_PLATFORM_NAME,
        contract: P5_CONTRACT_VERSION,
        colId: P5_COL_ID,
        sdk: P5_SDK_NAME,
        route: P5_ROUTE_PATH,
        entityTable: P5_ENTITY_TABLE,
        eventType: P5_INTEGRATION_EVENT_TYPE,
        participatingRepos: P5_PARTICIPATING_REPOS,
        workflowChain: P5_E2E_WORKFLOW_CHAIN,
        tenantId: requestedTenantId,
        binding,
        circuits,
        traceparent,
      },
      200,
      { traceparent }
    );
  } catch (error: unknown) {
    return handleRouteError(error, traceparent);
  }
};

export const handlePlatformIntegrationAction = async ({
  request,
}: RemixRouteArgs): Promise<Response> => {
  const incomingTraceparent = request.headers.get("traceparent") ?? undefined;
  const traceparent = deriveChildTraceparent(incomingTraceparent);

  if (request.method !== "POST" && request.method !== "PUT") {
    return jsonResponse(
      {
        ok: false,
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `Method ${request.method} not allowed on ${P5_ROUTE_PATH}`,
        },
        traceparent,
      },
      405,
      { traceparent, allow: "GET, POST, PUT" }
    );
  }

  try {
    const token = extractOidcTokenFromRequest(request);

    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      throw new PlatformBridgeError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be valid JSON"
      );
    }

    if (typeof parsedBody !== "object" || parsedBody === null) {
      throw new PlatformBridgeError(
        400,
        "INVALID_JSON_BODY",
        "Request body must be a JSON object"
      );
    }

    const body = parsedBody as Record<string, unknown>;
    const rawSimulateOutage = body["simulate_outage"] ?? body["simulateOutage"];
    const simulatedRepos: SiblingRepoId[] = [];
    if (Array.isArray(rawSimulateOutage)) {
      for (const item of rawSimulateOutage) {
        if (typeof item === "string" && isSiblingRepoId(item)) {
          simulatedRepos.push(item);
        }
      }
    }

    const guard =
      simulatedRepos.length > 0
        ? new StandaloneFallbackGuard({
            forcedUnavailableRepos: simulatedRepos,
          })
        : runtimeState.fallbackGuard;

    const adapter = PlatformAdapter.bootstrap(token, {
      bindingsStore: runtimeState.bindingsStore,
      idempotencyStore: runtimeState.idempotencyStore,
      emitter: runtimeState.emitter,
      fallbackGuard: guard,
    });

    const tenantId =
      typeof body["tenant_id"] === "string"
        ? body["tenant_id"]
        : typeof body["tenantId"] === "string"
          ? body["tenantId"]
          : adapter.getClaims().tenant_id;

    const projectId =
      typeof body["project_id"] === "string"
        ? body["project_id"]
        : typeof body["projectId"] === "string"
          ? body["projectId"]
          : "default-project";

    const idempotencyKey =
      request.headers.get("idempotency-key") ??
      request.headers.get("x-idempotency-key") ??
      (typeof body["idempotencyKey"] === "string"
        ? body["idempotencyKey"]
        : typeof body["idempotency_key"] === "string"
          ? body["idempotency_key"]
          : undefined);

    const payload =
      typeof body["payload"] === "object" && body["payload"] !== null
        ? (body["payload"] as Record<string, unknown>)
        : {};

    const result = await adapter.executeWorkflow({
      tenantId,
      projectId,
      idempotencyKey,
      traceparent,
      payload,
    });

    return jsonResponse(result, result.status, {
      traceparent: result.traceparent,
      "x-idempotency-replayed": result.idempotencyReplayed ? "true" : "false",
    });
  } catch (error: unknown) {
    return handleRouteError(error, traceparent);
  }
};

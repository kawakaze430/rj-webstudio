import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch3StateRecord } from "./prisma-repositories.server";
import type { Batch3RuntimeDeps } from "./runtime-composition.server";

const MODEL_KEY = "r05McpToolInvocationsF12" as const;
const FEATURE_ID = "R05-F12" as const;
const CONTRACT_ID = "contracts.mcp.gateway.v1" as const;
const EVENT_TYPE =
  "com.atelier.r05.typed_mcp_server_tool_schema_contract.v1" as const;
const EVENT_SOURCE = "/api/v2/mcp-gateway" as const;

export const MCP_APPROVAL_STATES = [
  "auto",
  "pending_human",
  "approved",
  "rejected",
] as const;

export type McpApprovalState = (typeof MCP_APPROVAL_STATES)[number];

export const mcpGatewayInvocationSchema = z.object({
  toolName: z.string().trim().min(1).max(128),
  toolVersion: z.string().trim().min(1).max(64),
  inputSchemaHash: z.string().trim().min(8).max(128),
  arguments: z.record(z.string(), z.unknown()).optional().default({}),
  approvalState: z.enum(MCP_APPROVAL_STATES).optional().default("auto"),
  capabilityScope: z.string().trim().min(1).max(128),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional().default(false),
  streamSse: z.boolean().optional().default(false),
});

export type McpGatewayInvocationInput = z.infer<
  typeof mcpGatewayInvocationSchema
>;

const mcpGatewayPatchSchema = z.object({
  id: z.string().trim().min(1).max(128).optional(),
  toolName: z.string().trim().min(1).max(128).optional(),
  toolVersion: z.string().trim().min(1).max(64).optional(),
  inputSchemaHash: z.string().trim().min(8).max(128).optional(),
  arguments: z.record(z.string(), z.unknown()).optional(),
  approvalState: z.enum(MCP_APPROVAL_STATES).optional(),
  capabilityScope: z.string().trim().min(1).max(128).optional(),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

const HIGH_RISK_TOKENS: readonly string[] = [
  "admin",
  "delete",
  "destroy",
  "drop",
  "exec",
  "shell",
  "secret",
  "billing",
  "deploy",
  "prod",
  "privileged",
  "destructive",
  "high_risk",
  "high-risk",
  "system",
  "root",
];

const ADMIN_SCOPE_TOKENS: readonly string[] = [
  "admin",
  "root",
  "system",
  "secret",
];

const ROLE_RANK: Readonly<Record<R05Role, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const ALLOWED_APPROVAL_TRANSITIONS: Readonly<
  Record<McpApprovalState, readonly McpApprovalState[]>
> = {
  auto: ["auto", "pending_human", "approved", "rejected"],
  pending_human: ["pending_human", "approved", "rejected"],
  approved: ["approved", "rejected"],
  rejected: ["rejected"],
};

const isHighRiskInvocation = (
  toolName: string,
  capabilityScope: string
): boolean => {
  const haystack = `${toolName} ${capabilityScope}`.toLowerCase();
  return HIGH_RISK_TOKENS.some((token) => haystack.includes(token));
};

const hasScopeAuthority = (
  principal: VerifiedPrincipal,
  capabilityScope: string
): boolean => {
  const lowerScope = capabilityScope.toLowerCase();
  const requiresAdmin = ADMIN_SCOPE_TOKENS.some((token) =>
    lowerScope.includes(token)
  );
  const minRank = requiresAdmin ? ROLE_RANK.admin : ROLE_RANK.editor;
  return principal.roles.some((role) => ROLE_RANK[role] >= minRank);
};

const isValidApprovalTransition = (
  previousState: McpApprovalState,
  nextState: McpApprovalState
): boolean => ALLOWED_APPROVAL_TRANSITIONS[previousState].includes(nextState);

interface GovernanceDecision {
  readonly allowed: boolean;
  readonly riskTier: "standard" | "high";
  readonly statusCode?: 403;
  readonly errorCode?:
    | "INVALID_CAPABILITY_SCOPE"
    | "INSUFFICIENT_CAPABILITY_SCOPE"
    | "HIGH_RISK_APPROVAL_REQUIRED"
    | "APPROVAL_REJECTED"
    | "INVALID_APPROVAL_TRANSITION";
  readonly message?: string;
}

const evaluateMcpGovernance = (params: {
  readonly principal: VerifiedPrincipal;
  readonly toolName: string;
  readonly capabilityScope: string;
  readonly approvalState: McpApprovalState;
  readonly previousApprovalState?: McpApprovalState;
}): GovernanceDecision => {
  const scopeTrimmed = params.capabilityScope.trim();
  const riskTier = isHighRiskInvocation(params.toolName, scopeTrimmed)
    ? "high"
    : "standard";

  if (scopeTrimmed.length === 0 || !/^[a-z0-9_.:/-]+$/i.test(scopeTrimmed)) {
    return {
      allowed: false,
      riskTier,
      statusCode: 403,
      errorCode: "INVALID_CAPABILITY_SCOPE",
      message: "Capability scope must be a valid non-empty scope identifier.",
    };
  }

  if (!hasScopeAuthority(params.principal, scopeTrimmed)) {
    return {
      allowed: false,
      riskTier,
      statusCode: 403,
      errorCode: "INSUFFICIENT_CAPABILITY_SCOPE",
      message: `Principal lacks required role authority for capability scope '${scopeTrimmed}'.`,
    };
  }

  if (
    params.previousApprovalState !== undefined &&
    !isValidApprovalTransition(
      params.previousApprovalState,
      params.approvalState
    )
  ) {
    return {
      allowed: false,
      riskTier,
      statusCode: 403,
      errorCode: "INVALID_APPROVAL_TRANSITION",
      message: `Invalid HITL approval state transition from '${params.previousApprovalState}' to '${params.approvalState}'.`,
    };
  }

  if (
    params.approvalState === "rejected" &&
    params.previousApprovalState === undefined
  ) {
    return {
      allowed: false,
      riskTier,
      statusCode: 403,
      errorCode: "APPROVAL_REJECTED",
      message: "Rejected MCP tool invocations cannot be executed.",
    };
  }

  if (riskTier === "high" && params.approvalState !== "approved") {
    return {
      allowed: false,
      riskTier,
      statusCode: 403,
      errorCode: "HIGH_RISK_APPROVAL_REQUIRED",
      message: `High-risk MCP tool '${params.toolName}' with scope '${scopeTrimmed}' requires approvalState 'approved'.`,
    };
  }

  return { allowed: true, riskTier };
};

const deriveRecordStatus = (
  approvalState: McpApprovalState,
  riskTier: "standard" | "high"
): string => {
  if (approvalState === "rejected") {
    return "REJECTED";
  }
  if (approvalState === "pending_human") {
    return "PENDING_HUMAN_APPROVAL";
  }
  return riskTier === "high" ? "APPROVED_EXECUTED" : "EXECUTED";
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const extractStoredRequestHash = (record: Batch3StateRecord): string | null => {
  if (isPlainObject(record.extraMetaJson)) {
    const hash = record.extraMetaJson.requestHash;
    if (typeof hash === "string" && hash.length > 0) {
      return hash;
    }
  }
  return null;
};

const extractStoredApprovalState = (
  record: Batch3StateRecord
): McpApprovalState => {
  if (isPlainObject(record.payloadJson)) {
    const candidate = record.payloadJson.approvalState;
    if (
      typeof candidate === "string" &&
      (MCP_APPROVAL_STATES as readonly string[]).includes(candidate)
    ) {
      return candidate as McpApprovalState;
    }
  }
  return "auto";
};

const parseJsonBodySafe = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) as unknown };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      ),
    };
  }
};

const resolveExpectedVersion = (
  request: Request,
  bodyExpectedVersion?: number
): number | null => {
  if (
    typeof bodyExpectedVersion === "number" &&
    Number.isInteger(bodyExpectedVersion) &&
    bodyExpectedVersion > 0
  ) {
    return bodyExpectedVersion;
  }
  const ifMatch = request.headers.get("if-match")?.trim();
  if (ifMatch && ifMatch.length > 0) {
    const normalized = ifMatch.replace(/^W\//i, "").replace(/"/g, "");
    const parsed = Number.parseInt(normalized, 10);
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return null;
};

export const handleF12Loader = async (
  request: Request,
  deps: Batch3RuntimeDeps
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
          message: "Tenant rate limit exceeded for MCP gateway.",
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim() ?? "";
  const rawLimit = url.searchParams.get("limit")?.trim() ?? "50";
  const parsedLimit = Number.parseInt(rawLimit, 10);
  const limit = Number.isNaN(parsedLimit)
    ? 50
    : Math.max(1, Math.min(100, parsedLimit));

  const wantsSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "true" ||
    url.searchParams.get("streamSse") === "true" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  if (idParam.length > 0) {
    const record = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      idParam
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `MCP tool invocation '${idParam}' was not found.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    if (wantsSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "mcp.gateway.connected",
          data: {
            featureId: FEATURE_ID,
            contract: CONTRACT_ID,
            tenantId: principal.tenantId,
            invocationId: record.id,
          },
        },
        {
          id: randomUUID(),
          event: "mcp.gateway.record",
          data: { record },
        },
        {
          id: randomUUID(),
          event: "mcp.gateway.complete",
          data: { serverMs: measureServerMs(startMs) },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        record,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const [records, ledger] = await Promise.all([
    deps.repository.listByTenant(MODEL_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(principal.tenantId, FEATURE_ID, 20),
  ]);

  if (wantsSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "mcp.gateway.connected",
        data: {
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          tenantId: principal.tenantId,
        },
      },
      {
        id: randomUUID(),
        event: "mcp.gateway.snapshot",
        data: {
          count: records.length,
          records,
          ledgerCount: ledger.length,
        },
      },
      {
        id: randomUUID(),
        event: "mcp.gateway.complete",
        data: {
          rateLimitRemaining: rate.remaining,
          serverMs: measureServerMs(startMs),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      count: records.length,
      items: records,
      records,
      ledger,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF12Action = async (
  request: Request,
  deps: Batch3RuntimeDeps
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
          message: `HTTP method '${method}' is not supported on ${EVENT_SOURCE}.`,
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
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
          message: "Tenant rate limit exceeded for MCP gateway.",
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const bodyResult = await parseJsonBodySafe(request);
  if (!bodyResult.ok) {
    return bodyResult.response;
  }

  if (method === "POST") {
    const parsedResult = mcpGatewayInvocationSchema.safeParse(bodyResult.data);
    if (!parsedResult.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid OWN-20 MCP gateway invocation payload.",
            issues: parsedResult.error.issues,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const input = parsedResult.data;
    const governance = evaluateMcpGovernance({
      principal,
      toolName: input.toolName,
      capabilityScope: input.capabilityScope,
      approvalState: input.approvalState,
    });

    if (!governance.allowed) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: governance.errorCode ?? "FORBIDDEN",
            message:
              governance.message ?? "MCP tool invocation rejected by policy.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          riskTier: governance.riskTier,
          approvalState: input.approvalState,
          serverMs: measureServerMs(startMs),
        },
        governance.statusCode ?? 403
      );
    }

    const storedPayload = {
      contract: CONTRACT_ID,
      toolName: input.toolName,
      toolVersion: input.toolVersion,
      inputSchemaHash: input.inputSchemaHash,
      arguments: input.arguments,
      approvalState: input.approvalState,
      capabilityScope: input.capabilityScope,
      riskTier: governance.riskTier,
    };
    const requestHash = sha256Canonical(storedPayload);
    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      "";
    const idempotencyKey =
      headerIdempotencyKey.length > 0
        ? headerIdempotencyKey
        : `f12-${sha256Canonical({ tenantId: principal.tenantId, requestHash }).slice(0, 32)}`;

    const existing = await deps.repository.findByIdempotencyKey(
      MODEL_KEY,
      principal.tenantId,
      idempotencyKey
    );
    if (existing) {
      const existingHash =
        extractStoredRequestHash(existing) ??
        sha256Canonical(existing.payloadJson);
      if (existingHash !== requestHash) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different MCP invocation payload.",
            },
            featureId: FEATURE_ID,
            contract: CONTRACT_ID,
            idempotencyKey,
            serverMs: measureServerMs(startMs),
          },
          409
        );
      }

      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          replayed: true,
          record: existing,
          rateLimitRemaining: rate.remaining,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    if (deps.circuitBreaker.isOpen(principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CIRCUIT_BREAKER_OPEN",
            message:
              "MCP gateway circuit breaker is open for this tenant due to upstream failures.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          breakerOpen: true,
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    if (input.simulateUpstreamFailure) {
      const breakerOpen = deps.circuitBreaker.recordFailure(principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          error: {
            code: breakerOpen ? "CIRCUIT_BREAKER_OPEN" : "UPSTREAM_MCP_FAILURE",
            message: breakerOpen
              ? "Upstream MCP tool server failed and opened the tenant circuit breaker."
              : "Upstream MCP tool server failure simulated.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          breakerOpen,
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    deps.circuitBreaker.recordSuccess(principal.tenantId);

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const invocationId = randomUUID();
    const status = deriveRecordStatus(input.approvalState, governance.riskTier);
    const auditChecksum = sha256Canonical({
      prevChecksum,
      featureId: FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      action: "MCP_TOOL_INVOKE",
      invocationId,
      requestHash,
      status,
    });

    const record = await deps.repository.createRecord(MODEL_KEY, {
      id: invocationId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status,
      payloadJson: storedPayload,
      auditChecksum,
      degraded: false,
      extraMetaJson: {
        contract: CONTRACT_ID,
        requestHash,
        riskTier: governance.riskTier,
        actorId: principal.actorId,
      },
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "MCP_TOOL_INVOKE",
      costUnits: governance.riskTier === "high" ? 3 : 1,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${record.id}`,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        action: "CREATED",
        invocationId: record.id,
        toolName: input.toolName,
        toolVersion: input.toolVersion,
        inputSchemaHash: input.inputSchemaHash,
        capabilityScope: input.capabilityScope,
        approvalState: input.approvalState,
        riskTier: governance.riskTier,
        status: record.status,
        version: record.version,
        auditChecksum,
      },
    });

    if (input.streamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "mcp.invocation.validated",
          data: {
            invocationId: record.id,
            toolName: input.toolName,
            capabilityScope: input.capabilityScope,
            riskTier: governance.riskTier,
          },
        },
        {
          id: randomUUID(),
          event: "mcp.invocation.persisted",
          data: {
            record,
            ledgerId: ledgerEntry.id,
            auditChecksum,
          },
        },
        {
          id: randomUUID(),
          event: "mcp.invocation.cloudevent",
          data: {
            event: cloudEvent,
            serverMs: measureServerMs(startMs),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        replayed: false,
        record,
        event: cloudEvent,
        ledger: {
          id: ledgerEntry.id,
          auditChecksum: ledgerEntry.auditChecksum,
          prevChecksum: ledgerEntry.prevChecksum,
          costUnits: ledgerEntry.costUnits,
        },
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      201
    );
  }

  const url = new URL(request.url);
  const bodyObj = isPlainObject(bodyResult.data) ? bodyResult.data : {};
  const bodyId = typeof bodyObj.id === "string" ? bodyObj.id.trim() : "";
  const targetId = url.searchParams.get("id")?.trim() || bodyId;

  if (targetId.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "MISSING_ID",
          message: "Invocation 'id' is required in query string or body.",
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const existing = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      targetId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `MCP tool invocation '${targetId}' was not found.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const patchParsed = mcpGatewayPatchSchema.safeParse(bodyResult.data);
    if (!patchParsed.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid OWN-20 MCP gateway update payload.",
            issues: patchParsed.error.issues,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const patchInput = patchParsed.data;
    const expectedVersion = resolveExpectedVersion(
      request,
      patchInput.expectedVersion
    );
    if (expectedVersion === null) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_EXPECTED_VERSION",
            message:
              "Optimistic locking requires 'expectedVersion' or 'If-Match' header.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const existingPayload = isPlainObject(existing.payloadJson)
      ? existing.payloadJson
      : {};
    const mergedCandidate =
      method === "PUT"
        ? {
            toolName: patchInput.toolName,
            toolVersion: patchInput.toolVersion,
            inputSchemaHash: patchInput.inputSchemaHash,
            arguments: patchInput.arguments ?? {},
            approvalState: patchInput.approvalState ?? "auto",
            capabilityScope: patchInput.capabilityScope,
            expectedVersion,
            simulateUpstreamFailure:
              patchInput.simulateUpstreamFailure ?? false,
            streamSse: patchInput.streamSse ?? false,
          }
        : {
            toolName: patchInput.toolName ?? existingPayload.toolName,
            toolVersion: patchInput.toolVersion ?? existingPayload.toolVersion,
            inputSchemaHash:
              patchInput.inputSchemaHash ?? existingPayload.inputSchemaHash,
            arguments: patchInput.arguments ?? existingPayload.arguments ?? {},
            approvalState:
              patchInput.approvalState ??
              existingPayload.approvalState ??
              "auto",
            capabilityScope:
              patchInput.capabilityScope ?? existingPayload.capabilityScope,
            expectedVersion,
            simulateUpstreamFailure:
              patchInput.simulateUpstreamFailure ?? false,
            streamSse: patchInput.streamSse ?? false,
          };

    const validatedMerged =
      mcpGatewayInvocationSchema.safeParse(mergedCandidate);
    if (!validatedMerged.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Merged OWN-20 MCP gateway payload failed validation.",
            issues: validatedMerged.error.issues,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const nextInput = validatedMerged.data;
    const previousApprovalState = extractStoredApprovalState(existing);
    const governance = evaluateMcpGovernance({
      principal,
      toolName: nextInput.toolName,
      capabilityScope: nextInput.capabilityScope,
      approvalState: nextInput.approvalState,
      previousApprovalState,
    });

    if (!governance.allowed) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: governance.errorCode ?? "FORBIDDEN",
            message:
              governance.message ?? "MCP invocation update rejected by policy.",
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          riskTier: governance.riskTier,
          previousApprovalState,
          approvalState: nextInput.approvalState,
          serverMs: measureServerMs(startMs),
        },
        governance.statusCode ?? 403
      );
    }

    const nextPayload = {
      contract: CONTRACT_ID,
      toolName: nextInput.toolName,
      toolVersion: nextInput.toolVersion,
      inputSchemaHash: nextInput.inputSchemaHash,
      arguments: nextInput.arguments,
      approvalState: nextInput.approvalState,
      capabilityScope: nextInput.capabilityScope,
      riskTier: governance.riskTier,
    };
    const nextRequestHash = sha256Canonical(nextPayload);
    const nextStatus = deriveRecordStatus(
      nextInput.approvalState,
      governance.riskTier
    );

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      featureId: FEATURE_ID,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      action: method === "PUT" ? "MCP_TOOL_REPLACE" : "MCP_TOOL_PATCH",
      invocationId: targetId,
      expectedVersion,
      nextRequestHash,
      nextStatus,
    });

    const updateResult = await deps.repository.updateOptimistic(MODEL_KEY, {
      id: targetId,
      tenantId: principal.tenantId,
      expectedVersion,
      status: nextStatus,
      payloadJson: nextPayload,
      auditChecksum,
      degraded: false,
      extraMetaJson: {
        contract: CONTRACT_ID,
        requestHash: nextRequestHash,
        riskTier: governance.riskTier,
        actorId: principal.actorId,
      },
    });

    if (!updateResult.updated || !updateResult.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "OPTIMISTIC_LOCK_CONFLICT",
            message: `Version mismatch for MCP invocation '${targetId}'. Expected version ${expectedVersion}.`,
          },
          featureId: FEATURE_ID,
          contract: CONTRACT_ID,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: method === "PUT" ? "MCP_TOOL_REPLACE" : "MCP_TOOL_PATCH",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${principal.tenantId}/${updateResult.record.id}`,
      data: {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        action: method === "PUT" ? "REPLACED" : "PATCHED",
        invocationId: updateResult.record.id,
        toolName: nextInput.toolName,
        toolVersion: nextInput.toolVersion,
        capabilityScope: nextInput.capabilityScope,
        approvalState: nextInput.approvalState,
        riskTier: governance.riskTier,
        status: updateResult.record.status,
        version: updateResult.record.version,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        record: updateResult.record,
        event: cloudEvent,
        ledger: {
          id: ledgerEntry.id,
          auditChecksum: ledgerEntry.auditChecksum,
          prevChecksum: ledgerEntry.prevChecksum,
          costUnits: ledgerEntry.costUnits,
        },
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const deleted = await deps.repository.softDelete(
    MODEL_KEY,
    principal.tenantId,
    targetId
  );
  if (!deleted) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: `MCP tool invocation '${targetId}' was not found or already deleted.`,
        },
        featureId: FEATURE_ID,
        contract: CONTRACT_ID,
        serverMs: measureServerMs(startMs),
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
    featureId: FEATURE_ID,
    tenantId: principal.tenantId,
    actorId: principal.actorId,
    action: "MCP_TOOL_DELETE",
    invocationId: targetId,
  });

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: FEATURE_ID,
    actorId: principal.actorId,
    action: "MCP_TOOL_DELETE",
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });

  const cloudEvent = buildCloudEvent({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: `${principal.tenantId}/${targetId}`,
    data: {
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      action: "DELETED",
      invocationId: targetId,
      status: "DELETED",
      auditChecksum,
    },
  });

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contract: CONTRACT_ID,
      deleted: true,
      id: targetId,
      event: cloudEvent,
      ledger: {
        id: ledgerEntry.id,
        auditChecksum: ledgerEntry.auditChecksum,
        prevChecksum: ledgerEntry.prevChecksum,
        costUnits: ledgerEntry.costUnits,
      },
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const MCP_CONTRACT_ID = "contracts.mcp.gateway.v1" as const;
export const MCP_CONTRACT_OWNER = "OWN-20" as const;
export const MCP_ROUTE_PATH =
  "/api/v2/rj_webstudio/typed-mcp-server-tool-schema-contract" as const;
export const MCP_ENTITY_NAME = "rj_webstudio_mcp_tool_invocations_f12" as const;
export const MCP_EVENT_TYPE =
  "com.atelier.r05.typed_mcp_server_tool_schema_contract.v1" as const;
export const MCP_PROXY_SLA_MS = 8 as const;

export type JsonSchemaType =
  | "string"
  | "number"
  | "boolean"
  | "object"
  | "array";

export interface JsonSchemaNode {
  readonly type: JsonSchemaType;
  readonly description?: string;
  readonly required?: readonly string[];
  readonly properties?: Readonly<Record<string, JsonSchemaNode>>;
  readonly items?: JsonSchemaNode;
  readonly enum?: readonly (string | number | boolean)[];
  readonly minimum?: number;
  readonly maximum?: number;
  readonly minLength?: number;
  readonly maxLength?: number;
  readonly minItems?: number;
  readonly maxItems?: number;
  readonly pattern?: string;
  readonly additionalProperties?: boolean;
}

export interface SchemaValidationIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export interface SchemaValidationResult {
  readonly valid: boolean;
  readonly errors: readonly SchemaValidationIssue[];
}

export interface R22CapabilityPayload {
  readonly tokenId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly toolNames: readonly string[];
  readonly issuedAt: string;
  readonly expiresAt: string;
}

export interface R22CapabilityToken {
  readonly payload: R22CapabilityPayload;
  readonly signature: string;
}

export interface R22VerificationResult {
  readonly valid: boolean;
  readonly status: number;
  readonly code?: string;
  readonly message?: string;
}

export type McpInvocationStatus =
  | "pending_approval"
  | "approved"
  | "rejected"
  | "executed"
  | "queued";

export type HitlAuditAction =
  | "created"
  | "approved"
  | "rejected"
  | "executed"
  | "queued_degraded";

export interface HitlAuditEntry {
  readonly action: HitlAuditAction;
  readonly actorId: string;
  readonly timestamp: string;
  readonly fromState: McpInvocationStatus | null;
  readonly toState: McpInvocationStatus;
  readonly reason?: string;
}

export interface McpInvocationRecord {
  readonly entity: typeof MCP_ENTITY_NAME;
  readonly invocationId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly toolName: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly status: McpInvocationStatus;
  readonly requiresApproval: boolean;
  readonly mutating: boolean;
  readonly degraded: boolean;
  readonly idempotencyKey?: string;
  readonly payloadHash: string;
  readonly result?: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly auditTrail: readonly HitlAuditEntry[];
}

export interface McpToolExecutionContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly invocationId: string;
  readonly degraded: boolean;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly mutating: boolean;
  readonly requiresApproval: boolean;
  readonly safeForDegradedFallback: boolean;
  readonly inputSchema: JsonSchemaNode;
  readonly execute: (
    params: Readonly<Record<string, unknown>>,
    context: McpToolExecutionContext
  ) => Record<string, unknown>;
  readonly fallbackExecute?: (
    params: Readonly<Record<string, unknown>>,
    context: McpToolExecutionContext
  ) => Record<string, unknown>;
}

export interface McpToolMetadata {
  readonly name: string;
  readonly version: string;
  readonly description: string;
  readonly mutating: boolean;
  readonly requiresApproval: boolean;
  readonly safeForDegradedFallback: boolean;
  readonly inputSchema: JsonSchemaNode;
}

export interface McpCloudEventData {
  readonly entity: typeof MCP_ENTITY_NAME;
  readonly contract: typeof MCP_CONTRACT_ID;
  readonly owner: typeof MCP_CONTRACT_OWNER;
  readonly action: string;
  readonly invocationId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly toolName: string;
  readonly status: McpInvocationStatus;
  readonly degraded: boolean;
  readonly proxyOverheadMs: number;
}

export interface McpCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof MCP_EVENT_TYPE;
  readonly source: typeof MCP_ROUTE_PATH;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly data: McpCloudEventData;
}

export interface McpInvokeRequest {
  readonly tenantId: string;
  readonly actorId: string;
  readonly toolName: string;
  readonly params: unknown;
  readonly capabilityToken?: R22CapabilityToken;
  readonly idempotencyKey?: string;
  readonly queueOnDegraded?: boolean;
}

export interface McpHitlDecisionRequest {
  readonly tenantId: string;
  readonly invocationId: string;
  readonly approverId: string;
  readonly reason?: string;
}

export interface McpExecuteApprovedRequest {
  readonly tenantId: string;
  readonly invocationId: string;
  readonly actorId: string;
}

export interface McpOperationResult {
  readonly ok: boolean;
  readonly status: number;
  readonly contract: typeof MCP_CONTRACT_ID;
  readonly owner: typeof MCP_CONTRACT_OWNER;
  readonly entity: typeof MCP_ENTITY_NAME;
  readonly degraded: boolean;
  readonly idempotentReplay?: boolean;
  readonly proxyOverheadMs: number;
  readonly invocation?: McpInvocationRecord;
  readonly event?: McpCloudEvent;
  readonly error?: {
    readonly code: string;
    readonly message: string;
    readonly details?: readonly SchemaValidationIssue[];
  };
}

export interface TypedMcpServerAdapterOptions {
  readonly signingSecret?: string;
  readonly upstreamAvailable?: boolean;
  readonly clock?: () => number;
  readonly onEvent?: (event: McpCloudEvent) => void;
  readonly registerDefaultTools?: boolean;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainObject(value)) {
    const sortedKeys = Object.keys(value).sort();
    const sorted: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      sorted[key] = canonicalizeValue(value[key]);
    }
    return sorted;
  }
  return value;
};

export const computeCanonicalHash = (value: unknown): string => {
  const serialized = JSON.stringify(canonicalizeValue(value));
  return createHash("sha256").update(serialized).digest("hex");
};

const validateNode = (
  schema: JsonSchemaNode,
  value: unknown,
  path: string,
  errors: SchemaValidationIssue[]
): void => {
  if (schema.type === "string") {
    if (typeof value !== "string") {
      errors.push({
        path,
        code: "TYPE_MISMATCH",
        message: `Expected string at ${path}`,
      });
      return;
    }
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({
        path,
        code: "MIN_LENGTH",
        message: `String length at ${path} must be >= ${String(schema.minLength)}`,
      });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push({
        path,
        code: "MAX_LENGTH",
        message: `String length at ${path} must be <= ${String(schema.maxLength)}`,
      });
    }
    if (schema.pattern !== undefined) {
      const regex = new RegExp(schema.pattern);
      if (!regex.test(value)) {
        errors.push({
          path,
          code: "PATTERN_MISMATCH",
          message: `String at ${path} does not match pattern ${schema.pattern}`,
        });
      }
    }
    if (schema.enum !== undefined && !schema.enum.includes(value)) {
      errors.push({
        path,
        code: "ENUM_MISMATCH",
        message: `Value at ${path} is not in allowed enum`,
      });
    }
    return;
  }

  if (schema.type === "number") {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      errors.push({
        path,
        code: "TYPE_MISMATCH",
        message: `Expected finite number at ${path}`,
      });
      return;
    }
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push({
        path,
        code: "MINIMUM",
        message: `Number at ${path} must be >= ${String(schema.minimum)}`,
      });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push({
        path,
        code: "MAXIMUM",
        message: `Number at ${path} must be <= ${String(schema.maximum)}`,
      });
    }
    if (schema.enum !== undefined && !schema.enum.includes(value)) {
      errors.push({
        path,
        code: "ENUM_MISMATCH",
        message: `Value at ${path} is not in allowed enum`,
      });
    }
    return;
  }

  if (schema.type === "boolean") {
    if (typeof value !== "boolean") {
      errors.push({
        path,
        code: "TYPE_MISMATCH",
        message: `Expected boolean at ${path}`,
      });
      return;
    }
    if (schema.enum !== undefined && !schema.enum.includes(value)) {
      errors.push({
        path,
        code: "ENUM_MISMATCH",
        message: `Value at ${path} is not in allowed enum`,
      });
    }
    return;
  }

  if (schema.type === "array") {
    if (!Array.isArray(value)) {
      errors.push({
        path,
        code: "TYPE_MISMATCH",
        message: `Expected array at ${path}`,
      });
      return;
    }
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({
        path,
        code: "MIN_ITEMS",
        message: `Array at ${path} must have at least ${String(schema.minItems)} items`,
      });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push({
        path,
        code: "MAX_ITEMS",
        message: `Array at ${path} must have at most ${String(schema.maxItems)} items`,
      });
    }
    if (schema.items !== undefined) {
      for (let idx = 0; idx < value.length; idx += 1) {
        validateNode(
          schema.items,
          value[idx],
          `${path}[${String(idx)}]`,
          errors
        );
      }
    }
    return;
  }

  if (schema.type === "object") {
    if (!isPlainObject(value)) {
      errors.push({
        path,
        code: "TYPE_MISMATCH",
        message: `Expected object at ${path}`,
      });
      return;
    }
    const properties = schema.properties ?? {};
    const requiredKeys = schema.required ?? [];
    for (const reqKey of requiredKeys) {
      if (!(reqKey in value) || value[reqKey] === undefined) {
        errors.push({
          path: `${path}.${reqKey}`,
          code: "REQUIRED_PROPERTY",
          message: `Missing required property ${reqKey} at ${path}`,
        });
      }
    }
    const rejectAdditional = schema.additionalProperties === false;
    for (const key of Object.keys(value)) {
      const propSchema = properties[key];
      if (propSchema === undefined) {
        if (rejectAdditional) {
          errors.push({
            path: `${path}.${key}`,
            code: "ADDITIONAL_PROPERTY",
            message: `Unexpected additional property ${key} at ${path}`,
          });
        }
        continue;
      }
      if (value[key] !== undefined) {
        validateNode(propSchema, value[key], `${path}.${key}`, errors);
      }
    }
  }
};

export const validateAgainstOwn20Schema = (
  schema: JsonSchemaNode,
  value: unknown,
  rootPath = "$"
): SchemaValidationResult => {
  const errors: SchemaValidationIssue[] = [];
  validateNode(schema, value, rootPath, errors);
  return {
    valid: errors.length === 0,
    errors,
  };
};

export const signR22CapabilityToken = (
  payload: R22CapabilityPayload,
  secret: string
): R22CapabilityToken => {
  const canonicalPayload = JSON.stringify(canonicalizeValue(payload));
  const signature = createHmac("sha256", secret)
    .update(canonicalPayload)
    .digest("hex");
  return {
    payload,
    signature,
  };
};

export const verifyR22CapabilityToken = (
  token: R22CapabilityToken | undefined,
  expected: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly toolName: string;
    readonly nowMs?: number;
  },
  secret: string
): R22VerificationResult => {
  if (token === undefined) {
    return {
      valid: false,
      status: 401,
      code: "CAPABILITY_TOKEN_MISSING",
      message: "R22 capability token is required for MCP tool invocation",
    };
  }

  const canonicalPayload = JSON.stringify(canonicalizeValue(token.payload));
  const expectedSig = createHmac("sha256", secret)
    .update(canonicalPayload)
    .digest("hex");

  const sigBuffer = Buffer.from(token.signature, "utf8");
  const expectedBuffer = Buffer.from(expectedSig, "utf8");
  if (
    sigBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(sigBuffer, expectedBuffer)
  ) {
    return {
      valid: false,
      status: 401,
      code: "CAPABILITY_TOKEN_INVALID",
      message: "R22 capability token signature verification failed",
    };
  }

  if (token.payload.tenantId !== expected.tenantId) {
    return {
      valid: false,
      status: 403,
      code: "TENANT_ACCESS_DENIED",
      message: "Capability token tenant scope does not match request tenant",
    };
  }

  if (token.payload.actorId !== expected.actorId) {
    return {
      valid: false,
      status: 403,
      code: "CAPABILITY_ACTOR_MISMATCH",
      message: "Capability token actor does not match request actor",
    };
  }

  const nowMs = expected.nowMs ?? Date.now();
  const expiresAtMs = Date.parse(token.payload.expiresAt);
  if (Number.isNaN(expiresAtMs) || expiresAtMs <= nowMs) {
    return {
      valid: false,
      status: 401,
      code: "CAPABILITY_TOKEN_EXPIRED",
      message: "R22 capability token has expired",
    };
  }

  const grantsTool =
    token.payload.toolNames.includes(expected.toolName) ||
    token.payload.toolNames.includes("*");
  if (!grantsTool) {
    return {
      valid: false,
      status: 403,
      code: "CAPABILITY_TOOL_DENIED",
      message: `Capability token does not grant access to tool ${expected.toolName}`,
    };
  }

  return {
    valid: true,
    status: 200,
  };
};

interface IdempotencyEntry {
  readonly payloadHash: string;
  readonly result: McpOperationResult;
}

const createDefaultTools = (): readonly McpToolDefinition[] => {
  return [
    {
      name: "webstudio.project.inspect",
      version: "1.0.0",
      description:
        "Read-only inspection of a Webstudio project graph and metadata",
      mutating: false,
      requiresApproval: false,
      safeForDegradedFallback: true,
      inputSchema: {
        type: "object",
        required: ["projectId"],
        additionalProperties: false,
        properties: {
          projectId: {
            type: "string",
            minLength: 3,
            maxLength: 64,
            pattern: "^[a-z0-9_-]+$",
          },
          includeTokens: {
            type: "boolean",
          },
          maxDepth: {
            type: "number",
            minimum: 1,
            maximum: 10,
          },
          format: {
            type: "string",
            enum: ["summary", "full"],
          },
        },
      },
      execute: (params, context) => {
        return {
          projectId: params.projectId,
          tenantId: context.tenantId,
          format: params.format ?? "summary",
          includeTokens: params.includeTokens ?? false,
          maxDepth: params.maxDepth ?? 3,
          source: "upstream-mcp-gateway",
        };
      },
      fallbackExecute: (params, context) => {
        return {
          projectId: params.projectId,
          tenantId: context.tenantId,
          format: params.format ?? "summary",
          includeTokens: false,
          maxDepth: params.maxDepth ?? 1,
          source: "local-degraded-cache",
        };
      },
    },
    {
      name: "webstudio.site.publish",
      version: "1.0.0",
      description:
        "Mutating deployment of a Webstudio site build to an environment",
      mutating: true,
      requiresApproval: true,
      safeForDegradedFallback: false,
      inputSchema: {
        type: "object",
        required: ["projectId", "environment"],
        additionalProperties: false,
        properties: {
          projectId: {
            type: "string",
            minLength: 3,
            maxLength: 64,
            pattern: "^[a-z0-9_-]+$",
          },
          environment: {
            type: "string",
            enum: ["staging", "production"],
          },
          tags: {
            type: "array",
            minItems: 1,
            maxItems: 5,
            items: {
              type: "string",
              minLength: 1,
              maxLength: 32,
            },
          },
          metadata: {
            type: "object",
            additionalProperties: false,
            properties: {
              releaseNote: {
                type: "string",
                maxLength: 200,
              },
              dryRun: {
                type: "boolean",
              },
            },
          },
        },
      },
      execute: (params, context) => {
        return {
          published: true,
          projectId: params.projectId,
          environment: params.environment,
          tenantId: context.tenantId,
          deploymentId: `dep_${context.invocationId.slice(0, 8)}`,
        };
      },
    },
  ];
};

export class TypedMcpServerAdapter {
  private readonly signingSecret: string;
  private upstreamAvailable: boolean;
  private readonly clock: () => number;
  private readonly onEvent?: (event: McpCloudEvent) => void;
  private readonly tools: Map<string, McpToolDefinition>;
  private readonly invocations: Map<string, McpInvocationRecord>;
  private readonly idempotencyStore: Map<string, IdempotencyEntry>;
  private readonly events: McpCloudEvent[];

  constructor(options: TypedMcpServerAdapterOptions = {}) {
    this.signingSecret =
      options.signingSecret ?? "r05-f12-own20-r22-default-signing-secret";
    this.upstreamAvailable = options.upstreamAvailable ?? true;
    this.clock = options.clock ?? (() => Date.now());
    this.onEvent = options.onEvent;
    this.tools = new Map<string, McpToolDefinition>();
    this.invocations = new Map<string, McpInvocationRecord>();
    this.idempotencyStore = new Map<string, IdempotencyEntry>();
    this.events = [];

    if (options.registerDefaultTools !== false) {
      for (const tool of createDefaultTools()) {
        this.tools.set(tool.name, tool);
      }
    }
  }

  public registerTool(tool: McpToolDefinition): void {
    this.tools.set(tool.name, tool);
  }

  public listTools(): readonly McpToolMetadata[] {
    const metadata: McpToolMetadata[] = [];
    for (const tool of this.tools.values()) {
      metadata.push({
        name: tool.name,
        version: tool.version,
        description: tool.description,
        mutating: tool.mutating,
        requiresApproval: tool.requiresApproval,
        safeForDegradedFallback: tool.safeForDegradedFallback,
        inputSchema: tool.inputSchema,
      });
    }
    return metadata;
  }

  public setUpstreamAvailable(available: boolean): void {
    this.upstreamAvailable = available;
  }

  public isUpstreamAvailable(): boolean {
    return this.upstreamAvailable;
  }

  public issueCapabilityToken(input: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly toolNames: readonly string[];
    readonly ttlMs?: number;
  }): R22CapabilityToken {
    const nowMs = this.clock();
    const ttlMs = input.ttlMs ?? 300_000;
    const payload: R22CapabilityPayload = {
      tokenId: randomUUID(),
      tenantId: input.tenantId,
      actorId: input.actorId,
      toolNames: [...input.toolNames],
      issuedAt: new Date(nowMs).toISOString(),
      expiresAt: new Date(nowMs + ttlMs).toISOString(),
    };
    return signR22CapabilityToken(payload, this.signingSecret);
  }

  private emitEvent(
    action: string,
    record: McpInvocationRecord,
    proxyOverheadMs: number
  ): McpCloudEvent {
    const event: McpCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      type: MCP_EVENT_TYPE,
      source: MCP_ROUTE_PATH,
      time: new Date(this.clock()).toISOString(),
      datacontenttype: "application/json",
      subject: record.invocationId,
      data: {
        entity: MCP_ENTITY_NAME,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        action,
        invocationId: record.invocationId,
        tenantId: record.tenantId,
        actorId: record.actorId,
        toolName: record.toolName,
        status: record.status,
        degraded: record.degraded,
        proxyOverheadMs,
      },
    };
    this.events.push(event);
    if (this.onEvent !== undefined) {
      this.onEvent(event);
    }
    return event;
  }

  public invokeTool(request: McpInvokeRequest): McpOperationResult {
    const startedAt = performance.now();
    const degraded = !this.upstreamAvailable;

    const tool = this.tools.get(request.toolName);
    if (tool === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TOOL_NOT_FOUND",
          message: `MCP tool '${request.toolName}' is not registered under ${MCP_CONTRACT_ID}`,
        },
      };
    }

    const capCheck = verifyR22CapabilityToken(
      request.capabilityToken,
      {
        tenantId: request.tenantId,
        actorId: request.actorId,
        toolName: request.toolName,
        nowMs: this.clock(),
      },
      this.signingSecret
    );
    if (!capCheck.valid) {
      return {
        ok: false,
        status: capCheck.status,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: capCheck.code ?? "CAPABILITY_DENIED",
          message: capCheck.message ?? "Capability verification failed",
        },
      };
    }

    const schemaCheck = validateAgainstOwn20Schema(
      tool.inputSchema,
      request.params
    );
    if (!schemaCheck.valid) {
      return {
        ok: false,
        status: 400,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "OWN20_SCHEMA_VALIDATION_FAILED",
          message: `Parameters failed ${MCP_CONTRACT_ID} JSON-Schema validation`,
          details: schemaCheck.errors,
        },
      };
    }

    const validatedParams = isPlainObject(request.params) ? request.params : {};
    const payloadHash = computeCanonicalHash({
      tenantId: request.tenantId,
      actorId: request.actorId,
      toolName: request.toolName,
      params: validatedParams,
    });

    const scopedIdempotencyKey =
      request.idempotencyKey !== undefined && request.idempotencyKey.length > 0
        ? `${request.tenantId}::${request.idempotencyKey}`
        : undefined;

    if (scopedIdempotencyKey !== undefined) {
      const existing = this.idempotencyStore.get(scopedIdempotencyKey);
      if (existing !== undefined) {
        if (existing.payloadHash !== payloadHash) {
          return {
            ok: false,
            status: 409,
            contract: MCP_CONTRACT_ID,
            owner: MCP_CONTRACT_OWNER,
            entity: MCP_ENTITY_NAME,
            degraded,
            proxyOverheadMs: performance.now() - startedAt,
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different request payload",
            },
          };
        }
        return {
          ...existing.result,
          idempotentReplay: true,
          proxyOverheadMs: performance.now() - startedAt,
        };
      }
    }

    const nowIso = new Date(this.clock()).toISOString();
    const invocationId = randomUUID();

    if (degraded && tool.mutating) {
      if (request.queueOnDegraded === true) {
        const queuedRecord: McpInvocationRecord = {
          entity: MCP_ENTITY_NAME,
          invocationId,
          tenantId: request.tenantId,
          actorId: request.actorId,
          toolName: tool.name,
          params: validatedParams,
          status: "queued",
          requiresApproval: tool.requiresApproval,
          mutating: tool.mutating,
          degraded: true,
          idempotencyKey: request.idempotencyKey,
          payloadHash,
          createdAt: nowIso,
          updatedAt: nowIso,
          auditTrail: [
            {
              action: "queued_degraded",
              actorId: request.actorId,
              timestamp: nowIso,
              fromState: null,
              toState: "queued",
              reason:
                "Upstream MCP gateway unavailable; mutation safely queued",
            },
          ],
        };
        this.invocations.set(invocationId, queuedRecord);
        const proxyOverheadMs = performance.now() - startedAt;
        const event = this.emitEvent(
          "tool.queued_degraded",
          queuedRecord,
          proxyOverheadMs
        );
        const queuedResult: McpOperationResult = {
          ok: true,
          status: 202,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          degraded: true,
          proxyOverheadMs,
          invocation: queuedRecord,
          event,
        };
        if (scopedIdempotencyKey !== undefined) {
          this.idempotencyStore.set(scopedIdempotencyKey, {
            payloadHash,
            result: queuedResult,
          });
        }
        return queuedResult;
      }

      return {
        ok: false,
        status: 503,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded: true,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "UPSTREAM_UNAVAILABLE_MUTATION_BLOCKED",
          message:
            "Upstream MCP gateway is unavailable; mutating tools cannot execute in degraded fallback mode",
        },
      };
    }

    if (degraded && !tool.safeForDegradedFallback) {
      return {
        ok: false,
        status: 503,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded: true,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "UPSTREAM_UNAVAILABLE",
          message: `Tool '${tool.name}' is not eligible for local degraded fallback`,
        },
      };
    }

    if (tool.requiresApproval) {
      const pendingRecord: McpInvocationRecord = {
        entity: MCP_ENTITY_NAME,
        invocationId,
        tenantId: request.tenantId,
        actorId: request.actorId,
        toolName: tool.name,
        params: validatedParams,
        status: "pending_approval",
        requiresApproval: true,
        mutating: tool.mutating,
        degraded,
        idempotencyKey: request.idempotencyKey,
        payloadHash,
        createdAt: nowIso,
        updatedAt: nowIso,
        auditTrail: [
          {
            action: "created",
            actorId: request.actorId,
            timestamp: nowIso,
            fromState: null,
            toState: "pending_approval",
            reason: "Sensitive/mutating tool requires HITL approval",
          },
        ],
      };
      this.invocations.set(invocationId, pendingRecord);
      const proxyOverheadMs = performance.now() - startedAt;
      const event = this.emitEvent(
        "tool.pending_approval",
        pendingRecord,
        proxyOverheadMs
      );
      const pendingResult: McpOperationResult = {
        ok: true,
        status: 202,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs,
        invocation: pendingRecord,
        event,
      };
      if (scopedIdempotencyKey !== undefined) {
        this.idempotencyStore.set(scopedIdempotencyKey, {
          payloadHash,
          result: pendingResult,
        });
      }
      return pendingResult;
    }

    const proxyOverheadMs = performance.now() - startedAt;
    const execContext: McpToolExecutionContext = {
      tenantId: request.tenantId,
      actorId: request.actorId,
      invocationId,
      degraded,
    };
    const toolOutput =
      degraded && tool.fallbackExecute !== undefined
        ? tool.fallbackExecute(validatedParams, execContext)
        : tool.execute(validatedParams, execContext);

    const executedRecord: McpInvocationRecord = {
      entity: MCP_ENTITY_NAME,
      invocationId,
      tenantId: request.tenantId,
      actorId: request.actorId,
      toolName: tool.name,
      params: validatedParams,
      status: "executed",
      requiresApproval: false,
      mutating: tool.mutating,
      degraded,
      idempotencyKey: request.idempotencyKey,
      payloadHash,
      result: toolOutput,
      createdAt: nowIso,
      updatedAt: nowIso,
      auditTrail: [
        {
          action: "executed",
          actorId: request.actorId,
          timestamp: nowIso,
          fromState: null,
          toState: "executed",
          reason: degraded
            ? "Executed locally in degraded fallback mode"
            : undefined,
        },
      ],
    };

    this.invocations.set(invocationId, executedRecord);
    const event = this.emitEvent(
      degraded ? "tool.executed_degraded" : "tool.executed",
      executedRecord,
      proxyOverheadMs
    );
    const successResult: McpOperationResult = {
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      degraded,
      proxyOverheadMs,
      invocation: executedRecord,
      event,
    };

    if (scopedIdempotencyKey !== undefined) {
      this.idempotencyStore.set(scopedIdempotencyKey, {
        payloadHash,
        result: successResult,
      });
    }

    return successResult;
  }

  public approveInvocation(
    request: McpHitlDecisionRequest
  ): McpOperationResult {
    const startedAt = performance.now();
    const degraded = !this.upstreamAvailable;
    const record = this.invocations.get(request.invocationId);

    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVOCATION_NOT_FOUND",
          message: `Invocation '${request.invocationId}' was not found`,
        },
      };
    }

    if (record.tenantId !== request.tenantId) {
      return {
        ok: false,
        status: 403,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: "Cross-tenant HITL approval is denied by ReBAC isolation",
        },
      };
    }

    if (record.status !== "pending_approval") {
      return {
        ok: false,
        status: 409,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVALID_HITL_TRANSITION",
          message: `Cannot approve invocation in state '${record.status}'`,
        },
      };
    }

    const nowIso = new Date(this.clock()).toISOString();
    const updatedRecord: McpInvocationRecord = {
      ...record,
      status: "approved",
      updatedAt: nowIso,
      auditTrail: [
        ...record.auditTrail,
        {
          action: "approved",
          actorId: request.approverId,
          timestamp: nowIso,
          fromState: "pending_approval",
          toState: "approved",
          reason: request.reason,
        },
      ],
    };

    this.invocations.set(record.invocationId, updatedRecord);
    const proxyOverheadMs = performance.now() - startedAt;
    const event = this.emitEvent(
      "hitl.approved",
      updatedRecord,
      proxyOverheadMs
    );

    return {
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      degraded,
      proxyOverheadMs,
      invocation: updatedRecord,
      event,
    };
  }

  public rejectInvocation(request: McpHitlDecisionRequest): McpOperationResult {
    const startedAt = performance.now();
    const degraded = !this.upstreamAvailable;
    const record = this.invocations.get(request.invocationId);

    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVOCATION_NOT_FOUND",
          message: `Invocation '${request.invocationId}' was not found`,
        },
      };
    }

    if (record.tenantId !== request.tenantId) {
      return {
        ok: false,
        status: 403,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: "Cross-tenant HITL rejection is denied by ReBAC isolation",
        },
      };
    }

    if (record.status !== "pending_approval") {
      return {
        ok: false,
        status: 409,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVALID_HITL_TRANSITION",
          message: `Cannot reject invocation in state '${record.status}'`,
        },
      };
    }

    const nowIso = new Date(this.clock()).toISOString();
    const updatedRecord: McpInvocationRecord = {
      ...record,
      status: "rejected",
      updatedAt: nowIso,
      auditTrail: [
        ...record.auditTrail,
        {
          action: "rejected",
          actorId: request.approverId,
          timestamp: nowIso,
          fromState: "pending_approval",
          toState: "rejected",
          reason: request.reason,
        },
      ],
    };

    this.invocations.set(record.invocationId, updatedRecord);
    const proxyOverheadMs = performance.now() - startedAt;
    const event = this.emitEvent(
      "hitl.rejected",
      updatedRecord,
      proxyOverheadMs
    );

    return {
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      degraded,
      proxyOverheadMs,
      invocation: updatedRecord,
      event,
    };
  }

  public executeApprovedInvocation(
    request: McpExecuteApprovedRequest
  ): McpOperationResult {
    const startedAt = performance.now();
    const degraded = !this.upstreamAvailable;
    const record = this.invocations.get(request.invocationId);

    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVOCATION_NOT_FOUND",
          message: `Invocation '${request.invocationId}' was not found`,
        },
      };
    }

    if (record.tenantId !== request.tenantId) {
      return {
        ok: false,
        status: 403,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message:
            "Cross-tenant invocation execution is denied by ReBAC isolation",
        },
      };
    }

    if (record.status !== "approved") {
      return {
        ok: false,
        status: 409,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVALID_HITL_TRANSITION",
          message: `Invocation must be in 'approved' state to execute; current state is '${record.status}'`,
        },
      };
    }

    const tool = this.tools.get(record.toolName);
    if (tool === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TOOL_NOT_FOUND",
          message: `Registered tool '${record.toolName}' is no longer available`,
        },
      };
    }

    if (degraded && tool.mutating) {
      return {
        ok: false,
        status: 503,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded: true,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "UPSTREAM_UNAVAILABLE_MUTATION_BLOCKED",
          message:
            "Cannot execute approved mutating tool while upstream MCP gateway is unavailable",
        },
      };
    }

    const proxyOverheadMs = performance.now() - startedAt;
    const output = tool.execute(record.params, {
      tenantId: record.tenantId,
      actorId: request.actorId,
      invocationId: record.invocationId,
      degraded,
    });

    const nowIso = new Date(this.clock()).toISOString();
    const executedRecord: McpInvocationRecord = {
      ...record,
      status: "executed",
      degraded,
      result: output,
      updatedAt: nowIso,
      auditTrail: [
        ...record.auditTrail,
        {
          action: "executed",
          actorId: request.actorId,
          timestamp: nowIso,
          fromState: "approved",
          toState: "executed",
        },
      ],
    };

    this.invocations.set(record.invocationId, executedRecord);
    const event = this.emitEvent(
      "hitl.executed",
      executedRecord,
      proxyOverheadMs
    );

    return {
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      degraded,
      proxyOverheadMs,
      invocation: executedRecord,
      event,
    };
  }

  public getInvocation(
    tenantId: string,
    invocationId: string
  ): McpOperationResult {
    const startedAt = performance.now();
    const degraded = !this.upstreamAvailable;
    const record = this.invocations.get(invocationId);

    if (record === undefined) {
      return {
        ok: false,
        status: 404,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "INVOCATION_NOT_FOUND",
          message: `Invocation '${invocationId}' was not found`,
        },
      };
    }

    if (record.tenantId !== tenantId) {
      return {
        ok: false,
        status: 403,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        degraded,
        proxyOverheadMs: performance.now() - startedAt,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: "Cross-tenant invocation read is denied by ReBAC isolation",
        },
      };
    }

    return {
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      degraded,
      proxyOverheadMs: performance.now() - startedAt,
      invocation: record,
    };
  }

  public listInvocations(tenantId: string): readonly McpInvocationRecord[] {
    const results: McpInvocationRecord[] = [];
    for (const record of this.invocations.values()) {
      if (record.tenantId === tenantId) {
        results.push(record);
      }
    }
    return results;
  }

  public listEvents(tenantId?: string): readonly McpCloudEvent[] {
    if (tenantId === undefined) {
      return [...this.events];
    }
    return this.events.filter((event) => event.data.tenantId === tenantId);
  }
}

const jsonResponse = (body: unknown, status = 200): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-mcp-contract": MCP_CONTRACT_ID,
      "x-mcp-owner": MCP_CONTRACT_OWNER,
    },
  });
};

const readStringField = (
  obj: Record<string, unknown>,
  key: string
): string | undefined => {
  const val = obj[key];
  return typeof val === "string" && val.length > 0 ? val : undefined;
};

const parseCapabilityToken = (
  value: unknown
): R22CapabilityToken | undefined => {
  if (!isPlainObject(value)) {
    return undefined;
  }
  const signature = readStringField(value, "signature");
  const payloadRaw = value.payload;
  if (signature === undefined || !isPlainObject(payloadRaw)) {
    return undefined;
  }
  const tokenId = readStringField(payloadRaw, "tokenId");
  const tenantId = readStringField(payloadRaw, "tenantId");
  const actorId = readStringField(payloadRaw, "actorId");
  const issuedAt = readStringField(payloadRaw, "issuedAt");
  const expiresAt = readStringField(payloadRaw, "expiresAt");
  const toolNamesRaw = payloadRaw.toolNames;
  if (
    tokenId === undefined ||
    tenantId === undefined ||
    actorId === undefined ||
    issuedAt === undefined ||
    expiresAt === undefined ||
    !Array.isArray(toolNamesRaw) ||
    !toolNamesRaw.every((item) => typeof item === "string")
  ) {
    return undefined;
  }
  return {
    payload: {
      tokenId,
      tenantId,
      actorId,
      toolNames: toolNamesRaw,
      issuedAt,
      expiresAt,
    },
    signature,
  };
};

export interface McpRouteHandlers {
  readonly handleLoader: (request: Request) => Promise<Response>;
  readonly handleAction: (request: Request) => Promise<Response>;
}

export const createMcpRouteHandlers = (
  adapter: TypedMcpServerAdapter
): McpRouteHandlers => {
  const handleLoader = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const headerTenantId = request.headers.get("x-tenant-id") ?? undefined;
    const queryTenantId = url.searchParams.get("tenantId") ?? undefined;

    if (
      headerTenantId !== undefined &&
      queryTenantId !== undefined &&
      headerTenantId !== queryTenantId
    ) {
      return jsonResponse(
        {
          ok: false,
          status: 403,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "TENANT_ACCESS_DENIED",
            message: "Header tenant ID does not match query tenant ID",
          },
        },
        403
      );
    }

    const tenantId = headerTenantId ?? queryTenantId;
    if (tenantId === undefined || tenantId.length === 0) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "MISSING_TENANT_ID",
            message:
              "x-tenant-id header or tenantId query parameter is required",
          },
        },
        400
      );
    }

    const invocationId = url.searchParams.get("invocationId");
    if (invocationId !== null && invocationId.length > 0) {
      const result = adapter.getInvocation(tenantId, invocationId);
      return jsonResponse(result, result.status);
    }

    const view = url.searchParams.get("view");
    if (view === "tools") {
      return jsonResponse({
        ok: true,
        status: 200,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        route: MCP_ROUTE_PATH,
        eventType: MCP_EVENT_TYPE,
        degraded: !adapter.isUpstreamAvailable(),
        tools: adapter.listTools(),
      });
    }

    if (view === "events") {
      return jsonResponse({
        ok: true,
        status: 200,
        contract: MCP_CONTRACT_ID,
        owner: MCP_CONTRACT_OWNER,
        entity: MCP_ENTITY_NAME,
        route: MCP_ROUTE_PATH,
        eventType: MCP_EVENT_TYPE,
        degraded: !adapter.isUpstreamAvailable(),
        events: adapter.listEvents(tenantId),
      });
    }

    return jsonResponse({
      ok: true,
      status: 200,
      contract: MCP_CONTRACT_ID,
      owner: MCP_CONTRACT_OWNER,
      entity: MCP_ENTITY_NAME,
      route: MCP_ROUTE_PATH,
      eventType: MCP_EVENT_TYPE,
      degraded: !adapter.isUpstreamAvailable(),
      tools: adapter.listTools(),
      invocations: adapter.listInvocations(tenantId),
    });
  };

  const handleAction = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return jsonResponse(
        {
          ok: false,
          status: 405,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "METHOD_NOT_ALLOWED",
            message: "Only POST requests are supported on this MCP endpoint",
          },
        },
        405
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON",
          },
        },
        400
      );
    }

    if (!isPlainObject(rawBody)) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "INVALID_PAYLOAD",
            message: "Request body must be a JSON object",
          },
        },
        400
      );
    }

    const headerTenantId = request.headers.get("x-tenant-id") ?? undefined;
    const bodyTenantId = readStringField(rawBody, "tenantId");

    if (
      headerTenantId !== undefined &&
      bodyTenantId !== undefined &&
      headerTenantId !== bodyTenantId
    ) {
      return jsonResponse(
        {
          ok: false,
          status: 403,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "TENANT_ACCESS_DENIED",
            message: "Header tenant ID does not match payload tenant ID",
          },
        },
        403
      );
    }

    const tenantId = headerTenantId ?? bodyTenantId;
    if (tenantId === undefined) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "MISSING_TENANT_ID",
            message: "tenantId or x-tenant-id header is required",
          },
        },
        400
      );
    }

    const operation = readStringField(rawBody, "operation") ?? "invoke";

    if (operation === "approve" || operation === "reject") {
      const invocationId = readStringField(rawBody, "invocationId");
      const approverId =
        readStringField(rawBody, "approverId") ??
        request.headers.get("x-actor-id") ??
        undefined;
      if (invocationId === undefined || approverId === undefined) {
        return jsonResponse(
          {
            ok: false,
            status: 400,
            contract: MCP_CONTRACT_ID,
            owner: MCP_CONTRACT_OWNER,
            entity: MCP_ENTITY_NAME,
            error: {
              code: "MISSING_HITL_FIELDS",
              message:
                "invocationId and approverId are required for HITL decisions",
            },
          },
          400
        );
      }
      const decisionRequest: McpHitlDecisionRequest = {
        tenantId,
        invocationId,
        approverId,
        reason: readStringField(rawBody, "reason"),
      };
      const decisionResult =
        operation === "approve"
          ? adapter.approveInvocation(decisionRequest)
          : adapter.rejectInvocation(decisionRequest);
      return jsonResponse(decisionResult, decisionResult.status);
    }

    if (operation === "execute_approved") {
      const invocationId = readStringField(rawBody, "invocationId");
      const actorId =
        readStringField(rawBody, "actorId") ??
        request.headers.get("x-actor-id") ??
        undefined;
      if (invocationId === undefined || actorId === undefined) {
        return jsonResponse(
          {
            ok: false,
            status: 400,
            contract: MCP_CONTRACT_ID,
            owner: MCP_CONTRACT_OWNER,
            entity: MCP_ENTITY_NAME,
            error: {
              code: "MISSING_EXECUTION_FIELDS",
              message:
                "invocationId and actorId are required to execute an approved invocation",
            },
          },
          400
        );
      }
      const execResult = adapter.executeApprovedInvocation({
        tenantId,
        invocationId,
        actorId,
      });
      return jsonResponse(execResult, execResult.status);
    }

    if (operation !== "invoke") {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "UNSUPPORTED_OPERATION",
            message: `Unsupported MCP operation '${operation}'`,
          },
        },
        400
      );
    }

    const toolName = readStringField(rawBody, "toolName");
    const actorId =
      readStringField(rawBody, "actorId") ??
      request.headers.get("x-actor-id") ??
      undefined;
    if (toolName === undefined || actorId === undefined) {
      return jsonResponse(
        {
          ok: false,
          status: 400,
          contract: MCP_CONTRACT_ID,
          owner: MCP_CONTRACT_OWNER,
          entity: MCP_ENTITY_NAME,
          error: {
            code: "MISSING_INVOCATION_FIELDS",
            message: "toolName and actorId are required",
          },
        },
        400
      );
    }

    const idempotencyKey =
      request.headers.get("idempotency-key") ??
      readStringField(rawBody, "idempotencyKey");
    const capabilityToken = parseCapabilityToken(rawBody.capabilityToken);
    const queueOnDegraded = rawBody.queueOnDegraded === true;

    const invokeResult = adapter.invokeTool({
      tenantId,
      actorId,
      toolName,
      params: rawBody.params,
      capabilityToken,
      idempotencyKey,
      queueOnDegraded,
    });

    return jsonResponse(invokeResult, invokeResult.status);
  };

  return {
    handleLoader,
    handleAction,
  };
};

export const defaultMcpServerAdapter = new TypedMcpServerAdapter();

const defaultHandlers = createMcpRouteHandlers(defaultMcpServerAdapter);

export const handleMcpLoader = defaultHandlers.handleLoader;
export const handleMcpAction = defaultHandlers.handleAction;

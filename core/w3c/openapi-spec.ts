import {
  AST_TAGGER_V1_CONTRACT_DESCRIPTOR,
  DTCG_V1_CONTRACT_DESCRIPTOR,
  OWN13_GOVERNANCE_MANIFEST,
} from "./contracts-own13";
import {
  AST_TAGGER_CONTRACT_ID,
  DTCG_CONTRACT_ID,
  DTCG_TOKEN_TYPES,
  FEATURE_ID,
  OWNER_ID,
  STATE_MACHINE_STATUSES,
  W3C_EVENT_TYPE,
} from "./w3c_design_token_system_schema";

export type W3cOpenApiSpec = Readonly<Record<string, unknown>>;

export const W3C_PUBLIC_HTTP_BASE_PATH =
  "/api/v2/rj_webstudio/w3c-design-token-system";

export const createW3cDesignTokenOpenApiSpec = (): W3cOpenApiSpec => {
  return {
    openapi: "3.1.0",
    jsonSchemaDialect: "https://json-schema.org/draft/2020-12/schema",
    info: {
      title: "rj-webstudio W3C Design Token System API",
      version: DTCG_V1_CONTRACT_DESCRIPTOR.version,
      summary:
        "Deterministic W3C DTCG v1 design token compiler, AST tagger, checksum state machine, and SSE telemetry stream.",
      description:
        "Public REST and Server-Sent Events (SSE) surface for Feature R05-F01 (W3C Design Token System), owned by OWN-13.",
      "x-owner": OWNER_ID,
      "x-feature-id": FEATURE_ID,
      "x-ownership-class": OWN13_GOVERNANCE_MANIFEST.ownershipClass,
      "x-freeze-window": OWN13_GOVERNANCE_MANIFEST.freezeWindow,
      "x-contracts": [DTCG_CONTRACT_ID, AST_TAGGER_CONTRACT_ID],
      "x-event-type": W3C_EVENT_TYPE,
    },
    "x-agents-md-transport-exception": {
      status: "AUTHORIZED",
      path: W3C_PUBLIC_HTTP_BASE_PATH,
      transports: ["REST/JSON", "SSE (text/event-stream)"],
      rationale:
        "Authorized public REST + SSE transport exception for external design-tool integrations, CI/CD pipelines, and streaming compilation telemetry consumers that require standard HTTP headers (Idempotency-Key, x-tenant-id) and native EventSource/SSE framing.",
      internalTransportRule:
        "All internal Builder, CLI, and canvas JSON RPC calls MUST continue using the tRPC router procedures under w3cTokens.* (createW3cTrpcProcedures).",
      owner: OWNER_ID,
      featureId: FEATURE_ID,
    },
    servers: [
      {
        url: "http://127.0.0.1:4000",
        description: "Local development W3C HTTP/SSE server",
      },
    ],
    security: [{ BearerAuth: [], TenantHeader: [] }],
    tags: [
      {
        name: "Compilation",
        description:
          "Compile W3C DTCG v1 design tokens and AST tagger rules with deterministic checksum state tracking.",
      },
      {
        name: "Executions",
        description:
          "Inspect persisted token compilation executions and replay SSE telemetry events.",
      },
      {
        name: "Health",
        description: "Service liveness and circuit-breaker readiness.",
      },
    ],
    paths: {
      [W3C_PUBLIC_HTTP_BASE_PATH]: {
        post: {
          operationId: "compileW3cDesignTokens",
          summary:
            "Compile W3C DTCG v1 tokens and AST tags (JSON response or SSE stream)",
          description:
            "Compiles a W3C DTCG v1 token tree and optional AST tagger rules. Send Accept: application/json for a synchronous JSON response or Accept: text/event-stream for incremental SSE progress and final result.",
          tags: ["Compilation"],
          parameters: [
            { $ref: "#/components/parameters/IdempotencyKeyHeader" },
            { $ref: "#/components/parameters/TenantIdHeader" },
            { $ref: "#/components/parameters/ActorIdHeader" },
            { $ref: "#/components/parameters/TraceIdHeader" },
            { $ref: "#/components/parameters/CorrelationIdHeader" },
          ],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/CompileTokensRequest" },
              },
            },
          },
          responses: {
            "200": {
              description:
                "Compilation completed (or idempotent replay returned). Returns JSON or SSE stream based on Accept header.",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CompileTokensOutput" },
                },
                "text/event-stream": {
                  schema: { $ref: "#/components/schemas/W3cSseStream" },
                },
              },
            },
            "400": {
              description: "Malformed request or invalid W3C DTCG token input",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "401": {
              description: "Missing or invalid authentication context",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "403": {
              description: "Tenant authorization or scope check failed",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "422": {
              description:
                "DAG cycle, unresolved alias, or complexity bound violation",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "503": {
              description:
                "Circuit breaker open or downstream provider unavailable (OWN13_PROVIDER_UNAVAILABLE)",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
          },
        },
        get: {
          operationId: "listW3cExecutions",
          summary: "List persisted W3C design token compilation executions",
          tags: ["Executions"],
          parameters: [
            { $ref: "#/components/parameters/TenantIdHeader" },
            { $ref: "#/components/parameters/ActorIdHeader" },
            { $ref: "#/components/parameters/LimitQuery" },
          ],
          responses: {
            "200": {
              description: "List of persisted state records for the tenant",
              content: {
                "application/json": {
                  schema: {
                    type: "array",
                    items: {
                      $ref: "#/components/schemas/PersistedStateRecord",
                    },
                  },
                },
              },
            },
            "401": {
              description: "Unauthorized",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "403": {
              description: "Forbidden",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "503": {
              description: "Provider unavailable (OWN13_PROVIDER_UNAVAILABLE)",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
          },
        },
      },
      [`${W3C_PUBLIC_HTTP_BASE_PATH}/{executionId}`]: {
        get: {
          operationId: "getW3cExecutionById",
          summary:
            "Get a persisted W3C compilation execution by ID (JSON or SSE replay)",
          tags: ["Executions"],
          parameters: [
            { $ref: "#/components/parameters/ExecutionIdPath" },
            { $ref: "#/components/parameters/TenantIdHeader" },
            { $ref: "#/components/parameters/ActorIdHeader" },
          ],
          responses: {
            "200": {
              description:
                "Persisted compilation output (JSON) or SSE event stream replay",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/CompileTokensOutput" },
                },
                "text/event-stream": {
                  schema: { $ref: "#/components/schemas/W3cSseStream" },
                },
              },
            },
            "404": {
              description: "Execution ID not found for tenant",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
            "503": {
              description: "Provider unavailable (OWN13_PROVIDER_UNAVAILABLE)",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/W3cErrorEnvelope" },
                },
              },
            },
          },
        },
      },
      [`${W3C_PUBLIC_HTTP_BASE_PATH}/health`]: {
        get: {
          operationId: "getW3cHealth",
          summary:
            "Check W3C Design Token System health and circuit-breaker state",
          tags: ["Health"],
          security: [],
          responses: {
            "200": {
              description: "Service health and circuit-breaker status",
              content: {
                "application/json": {
                  schema: { $ref: "#/components/schemas/HealthResponse" },
                },
              },
            },
          },
        },
      },
    },
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
        TenantHeader: {
          type: "apiKey",
          in: "header",
          name: "x-tenant-id",
        },
      },
      parameters: {
        IdempotencyKeyHeader: {
          name: "Idempotency-Key",
          in: "header",
          required: true,
          description:
            "Caller-supplied idempotency key guaranteeing deterministic deduplication per tenant.",
          schema: { type: "string", minLength: 8, maxLength: 256 },
        },
        TenantIdHeader: {
          name: "x-tenant-id",
          in: "header",
          required: true,
          description: "Tenant isolation identifier.",
          schema: { type: "string", minLength: 1, maxLength: 128 },
        },
        ActorIdHeader: {
          name: "x-actor-id",
          in: "header",
          required: false,
          description: "Authenticated actor or service account identifier.",
          schema: { type: "string", minLength: 1, maxLength: 128 },
        },
        TraceIdHeader: {
          name: "x-trace-id",
          in: "header",
          required: false,
          schema: { type: "string" },
        },
        CorrelationIdHeader: {
          name: "x-correlation-id",
          in: "header",
          required: false,
          schema: { type: "string" },
        },
        ExecutionIdPath: {
          name: "executionId",
          in: "path",
          required: true,
          schema: { type: "string", minLength: 1 },
        },
        LimitQuery: {
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 500, default: 50 },
        },
      },
      schemas: {
        DtcgV1Contract: {
          ...DTCG_V1_CONTRACT_DESCRIPTOR.jsonSchema,
          "x-contract-id": DTCG_CONTRACT_ID,
        },
        AstTaggerV1Contract: {
          ...AST_TAGGER_V1_CONTRACT_DESCRIPTOR.jsonSchema,
          "x-contract-id": AST_TAGGER_CONTRACT_ID,
        },
        CompileTokensRequest: {
          type: "object",
          required: ["schemaVersion", "tenantId", "idempotencyKey", "tokens"],
          properties: {
            schemaVersion: { type: "string", const: "1.0.0" },
            contractId: { type: "string", const: DTCG_CONTRACT_ID },
            astContractId: { type: "string", const: AST_TAGGER_CONTRACT_ID },
            tenantId: { type: "string" },
            idempotencyKey: { type: "string", minLength: 8, maxLength: 256 },
            tokens: { $ref: "#/components/schemas/DtcgV1Contract" },
            astRules: {
              type: "array",
              items: {
                $ref: "#/components/schemas/AstTagRule",
              },
            },
            options: {
              type: "object",
              properties: {
                cssPrefix: { type: "string" },
                strictMode: { type: "boolean" },
                offlineFallback: { type: "boolean" },
                maxDepth: { type: "integer" },
                maxNodes: { type: "integer" },
              },
              additionalProperties: false,
            },
            traceId: { type: "string" },
            correlationId: { type: "string" },
          },
          additionalProperties: false,
        },
        AstTagRule: {
          type: "object",
          required: ["selector", "tag", "tokenBindings"],
          properties: {
            selector: { type: "string" },
            tag: { type: "string" },
            tokenBindings: {
              type: "object",
              additionalProperties: { type: "string" },
            },
            priority: { type: "integer" },
          },
          additionalProperties: false,
        },
        ResolvedToken: {
          type: "object",
          required: [
            "path",
            "cssVar",
            "type",
            "rawValue",
            "resolvedValue",
            "aliasChain",
            "depth",
          ],
          properties: {
            path: { type: "string" },
            cssVar: { type: "string" },
            type: { type: "string", enum: [...DTCG_TOKEN_TYPES] },
            rawValue: {},
            resolvedValue: {},
            aliasChain: {
              type: "array",
              items: { type: "string" },
            },
            depth: { type: "integer" },
            description: { type: "string" },
            deprecated: { oneOf: [{ type: "boolean" }, { type: "string" }] },
          },
          additionalProperties: false,
        },
        TaggedAstNode: {
          type: "object",
          required: [
            "id",
            "selector",
            "tag",
            "priority",
            "resolvedBindings",
            "deterministicHash",
          ],
          properties: {
            id: { type: "string" },
            selector: { type: "string" },
            tag: { type: "string" },
            priority: { type: "integer" },
            resolvedBindings: {
              type: "object",
              additionalProperties: {
                type: "object",
                required: ["tokenPath", "cssVar", "value"],
                properties: {
                  tokenPath: { type: "string" },
                  cssVar: { type: "string" },
                  value: {},
                },
              },
            },
            deterministicHash: { type: "string" },
          },
          additionalProperties: false,
        },
        StateTransitionRecord: {
          type: "object",
          required: [
            "from",
            "to",
            "timestamp",
            "previousChecksum",
            "nextChecksum",
            "payloadDigest",
          ],
          properties: {
            from: { type: "string", enum: [...STATE_MACHINE_STATUSES] },
            to: { type: "string", enum: [...STATE_MACHINE_STATUSES] },
            timestamp: { type: "string", format: "date-time" },
            previousChecksum: { type: "string" },
            nextChecksum: { type: "string" },
            payloadDigest: { type: "string" },
          },
          additionalProperties: false,
        },
        CompileTokensOutput: {
          type: "object",
          required: [
            "executionId",
            "tenantId",
            "idempotencyKey",
            "contractId",
            "astContractId",
            "status",
            "deduplicated",
            "fallbackUsed",
            "compiledAt",
            "tokens",
            "cssVariables",
            "cssText",
            "astTags",
            "dagStats",
            "transitions",
            "auditChecksum",
          ],
          properties: {
            executionId: { type: "string" },
            tenantId: { type: "string" },
            idempotencyKey: { type: "string" },
            contractId: { type: "string", const: DTCG_CONTRACT_ID },
            astContractId: { type: "string", const: AST_TAGGER_CONTRACT_ID },
            status: { type: "string", enum: [...STATE_MACHINE_STATUSES] },
            deduplicated: { type: "boolean" },
            fallbackUsed: { type: "boolean" },
            compiledAt: { type: "string", format: "date-time" },
            tokens: {
              type: "array",
              items: { $ref: "#/components/schemas/ResolvedToken" },
            },
            cssVariables: {
              type: "object",
              additionalProperties: { type: "string" },
            },
            cssText: { type: "string" },
            astTags: {
              type: "array",
              items: { $ref: "#/components/schemas/TaggedAstNode" },
            },
            dagStats: {
              type: "object",
              required: [
                "nodeCount",
                "edgeCount",
                "maxDepth",
                "topologicalOrder",
              ],
              properties: {
                nodeCount: { type: "integer" },
                edgeCount: { type: "integer" },
                maxDepth: { type: "integer" },
                topologicalOrder: {
                  type: "array",
                  items: { type: "string" },
                },
              },
            },
            transitions: {
              type: "array",
              items: { $ref: "#/components/schemas/StateTransitionRecord" },
            },
            auditChecksum: { type: "string" },
          },
          additionalProperties: false,
        },
        PersistedStateRecord: {
          type: "object",
          required: [
            "id",
            "tenant_id",
            "idempotency_key",
            "status",
            "payload_json",
            "audit_checksum",
            "created_at",
            "updated_at",
          ],
          properties: {
            id: { type: "string" },
            tenant_id: { type: "string" },
            idempotency_key: { type: "string" },
            status: { type: "string", enum: [...STATE_MACHINE_STATUSES] },
            payload_json: { type: "string" },
            audit_checksum: { type: "string" },
            created_at: { type: "string", format: "date-time" },
            updated_at: { type: "string", format: "date-time" },
          },
          additionalProperties: false,
        },
        W3cTelemetryEvent: {
          type: "object",
          required: ["eventType", "owner", "featureId", "timestamp"],
          properties: {
            eventType: {
              type: "string",
              const: W3C_EVENT_TYPE,
            },
            owner: { type: "string", const: OWNER_ID },
            featureId: { type: "string", const: FEATURE_ID },
            executionId: { type: "string" },
            tenantId: { type: "string" },
            phase: { type: "string" },
            status: { type: "string", enum: [...STATE_MACHINE_STATUSES] },
            checksum: { type: "string" },
            traceId: { type: "string" },
            correlationId: { type: "string" },
            timestamp: { type: "string", format: "date-time" },
            payload: { type: "object", additionalProperties: true },
          },
          additionalProperties: true,
        },
        W3cSseStream: {
          type: "string",
          description: `Server-Sent Events stream (text/event-stream) emitting framed ${W3C_EVENT_TYPE} telemetry events and a terminal result frame.`,
        },
        W3cErrorEnvelope: {
          type: "object",
          required: ["code", "message", "retryable", "owner", "featureId"],
          properties: {
            code: {
              type: "string",
              description:
                "Deterministic error code including OWN13_PROVIDER_UNAVAILABLE when the circuit breaker is open or storage/provider fails.",
              examples: [
                "OWN13_PROVIDER_UNAVAILABLE",
                "W3C_VALIDATION_FAILED",
                "W3C_DAG_CYCLE_DETECTED",
                "W3C_UNAUTHORIZED",
                "W3C_FORBIDDEN",
                "W3C_NOT_FOUND",
              ],
            },
            message: { type: "string" },
            retryable: { type: "boolean" },
            statusCode: { type: "integer" },
            owner: { type: "string", const: OWNER_ID },
            featureId: { type: "string", const: FEATURE_ID },
            traceId: { type: "string" },
            correlationId: { type: "string" },
            details: { type: "object", additionalProperties: true },
          },
          additionalProperties: true,
        },
        HealthResponse: {
          type: "object",
          required: ["status", "circuitState", "owner", "feature"],
          properties: {
            status: { type: "string", examples: ["ok", "degraded"] },
            circuitState: {
              type: "string",
              enum: ["CLOSED", "OPEN", "HALF_OPEN"],
            },
            owner: { type: "string", const: OWNER_ID },
            feature: { type: "string", const: FEATURE_ID },
          },
          additionalProperties: false,
        },
      },
    },
  };
};

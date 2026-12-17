import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const FROZEN_SDK_ROUTE =
  "/api/v2/rj_webstudio/frozen-v1-0-openapi-grpc-typed-client-sdks" as const;

export const FROZEN_SDK_ENTITY = "rj_webstudio_api_key_grants_f16" as const;

export const FROZEN_SDK_EVENT_TYPE =
  "com.atelier.r05.frozen_v1_0_openapi_grpc_typed_client_sdks.v1" as const;

export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;

export const FROZEN_CONTRACT_VERSION = "1.0.0" as const;

export const SUPPORTED_SDK_LANGUAGES = ["typescript", "python", "go"] as const;

export const SUPPORTED_GRANT_SCOPES = [
  "contracts:read",
  "sdk:generate",
  "grants:read",
  "grants:write",
  "gateway:invoke",
] as const;

export const SUPPORTED_OPERATIONS = [
  "issue_grant",
  "revoke_grant",
  "verify_auth",
  "export_contracts",
  "generate_sdk",
  "verify_contract_immutability",
] as const;

export type SdkLanguage = (typeof SUPPORTED_SDK_LANGUAGES)[number];
export type GrantScope = (typeof SUPPORTED_GRANT_SCOPES)[number];
export type CoreUniqueOperation = (typeof SUPPORTED_OPERATIONS)[number];
export type GrantStatus = "active" | "revoked" | "expired";

export interface ApiKeyGrantRecord {
  grantId: string;
  entity: typeof FROZEN_SDK_ENTITY;
  tenantId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: GrantScope[];
  status: GrantStatus;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  createdBy: string;
}

export interface OpenApi31OperationSpec {
  operationId: string;
  summary: string;
  tags: string[];
  requestSchemaRef: string;
  responseSchemaRef: string;
}

export interface OpenApi31Manifest {
  openapi: "3.1.0";
  info: {
    title: string;
    version: typeof FROZEN_CONTRACT_VERSION;
    "x-core-unique-schema": typeof CORE_UNIQUE_SCHEMA_VERSION;
    "x-frozen": true;
  };
  servers: Array<{ url: string; description: string }>;
  paths: Record<
    string,
    {
      get?: OpenApi31OperationSpec;
      post?: OpenApi31OperationSpec;
    }
  >;
  components: {
    securitySchemes: Record<
      string,
      {
        type: "apiKey";
        in: "header";
        name: string;
      }
    >;
    schemas: Record<
      string,
      {
        type: "object";
        required: string[];
        properties: Record<string, { type: string; format?: string }>;
      }
    >;
  };
}

export interface GrpcMethodDescriptor {
  name: string;
  inputType: string;
  outputType: string;
  idempotencyLevel: "NO_SIDE_EFFECTS" | "IDEMPOTENT" | "IDEMPOTENCY_UNKNOWN";
}

export interface GrpcServiceDescriptor {
  syntax: "proto3";
  packageName: "rj_webstudio.sdk.v1";
  serviceName: "FrozenSdkGatewayService";
  version: typeof FROZEN_CONTRACT_VERSION;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  methods: GrpcMethodDescriptor[];
  protoSource: string;
}

export interface FrozenV1ContractsBundle {
  version: typeof FROZEN_CONTRACT_VERSION;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  frozen: true;
  openApi: OpenApi31Manifest;
  grpc: GrpcServiceDescriptor;
  openApiDigest: string;
  grpcDigest: string;
  combinedDigest: string;
}

export interface ImmutabilityCheckResult {
  valid: boolean;
  frozenDigest: string;
  candidateDigest: string;
  breakingChanges: string[];
}

export interface GeneratedTypedSdk {
  language: SdkLanguage;
  packageName: string;
  contractVersion: typeof FROZEN_CONTRACT_VERSION;
  contractDigest: string;
  filename: string;
  sourceCode: string;
  checksum: string;
  degraded: boolean;
}

export interface CloudEventEnvelope<TData = Record<string, unknown>> {
  specversion: "1.0";
  id: string;
  source: typeof FROZEN_SDK_ROUTE;
  type: typeof FROZEN_SDK_EVENT_TYPE;
  time: string;
  datacontenttype: "application/json";
  subject: string;
  data: TData;
}

export interface IssueGrantPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "issue_grant";
  tenantId: string;
  actorTenantId: string;
  actorId: string;
  idempotencyKey?: string;
  name: string;
  scopes: GrantScope[];
  ttlSeconds?: number;
}

export interface RevokeGrantPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "revoke_grant";
  tenantId: string;
  actorTenantId: string;
  actorId: string;
  idempotencyKey?: string;
  grantId: string;
  reason?: string;
}

export interface VerifyAuthPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "verify_auth";
  tenantId: string;
  actorTenantId: string;
  apiKey: string;
  requiredScope?: GrantScope;
}

export interface ExportContractsPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "export_contracts";
  tenantId: string;
  actorTenantId: string;
}

export interface GenerateSdkPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "generate_sdk";
  tenantId: string;
  actorTenantId: string;
  language: SdkLanguage;
  idempotencyKey?: string;
}

export interface VerifyContractImmutabilityPayload {
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  operation: "verify_contract_immutability";
  tenantId: string;
  actorTenantId: string;
  candidateOpenApi?: OpenApi31Manifest;
  candidateGrpc?: GrpcServiceDescriptor;
  expectedDigest?: string;
}

export type ValidatedCoreUniquePayload =
  | IssueGrantPayload
  | RevokeGrantPayload
  | VerifyAuthPayload
  | ExportContractsPayload
  | GenerateSdkPayload
  | VerifyContractImmutabilityPayload;

export type CoreUniqueValidationResult =
  | { valid: true; payload: ValidatedCoreUniquePayload }
  | { valid: false; errors: string[] };

export interface AdapterResponse<TData = unknown> {
  ok: boolean;
  status: number;
  code: string;
  schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  entity: typeof FROZEN_SDK_ENTITY;
  degraded: boolean;
  fallbackReason?: string;
  idempotentReplay: boolean;
  latencyMs: number;
  eventId?: string;
  data?: TData;
  error?: string;
  details?: string[];
}

export interface ExecutionContext {
  nowMs?: number;
  simulateUpstreamOutage?: boolean;
}

export interface FrozenSdkAdapterOptions {
  upstreamAvailable?: boolean;
  onEvent?: (event: CloudEventEnvelope) => void;
}

export interface FrozenSdkAdapter {
  execute: (rawInput: unknown, ctx?: ExecutionContext) => AdapterResponse;
  listGrantsForTenant: (
    actorTenantId: string,
    targetTenantId: string,
    ctx?: ExecutionContext
  ) => AdapterResponse<{ grants: ApiKeyGrantRecord[] }>;
  getEmittedEvents: () => CloudEventEnvelope[];
  setUpstreamAvailable: (available: boolean) => void;
  getCachedContracts: () => FrozenV1ContractsBundle;
  reset: () => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isValidSdkLanguage = (value: unknown): value is SdkLanguage => {
  return (
    typeof value === "string" &&
    (SUPPORTED_SDK_LANGUAGES as readonly string[]).includes(value)
  );
};

const isValidGrantScope = (value: unknown): value is GrantScope => {
  return (
    typeof value === "string" &&
    (SUPPORTED_GRANT_SCOPES as readonly string[]).includes(value)
  );
};

const isValidOperation = (value: unknown): value is CoreUniqueOperation => {
  return (
    typeof value === "string" &&
    (SUPPORTED_OPERATIONS as readonly string[]).includes(value)
  );
};

export const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const serializedItems = value.map((item) => canonicalizeJson(item));
    return `[${serializedItems.join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([keyA], [keyB]) => keyA.localeCompare(keyB));
  const serializedEntries = entries.map(
    ([entryKey, entryValue]) =>
      `${JSON.stringify(entryKey)}:${canonicalizeJson(entryValue)}`
  );
  return `{${serializedEntries.join(",")}}`;
};

export const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const constantTimeEqualHex = (leftHex: string, rightHex: string): boolean => {
  const leftBuf = Buffer.from(leftHex, "utf8");
  const rightBuf = Buffer.from(rightHex, "utf8");
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return timingSafeEqual(leftBuf, rightBuf);
};

const buildProto3Source = (): string => {
  return [
    'syntax = "proto3";',
    "",
    "package rj_webstudio.sdk.v1;",
    "",
    "// Frozen v1.0 gRPC contract (internal.core.v1)",
    "service FrozenSdkGatewayService {",
    "  rpc ExportContracts (ExportContractsRequest) returns (ExportContractsResponse);",
    "  rpc GenerateTypedClientSdk (GenerateSdkRequest) returns (GenerateSdkResponse);",
    "  rpc IssueApiKeyGrant (IssueGrantRequest) returns (IssueGrantResponse);",
    "  rpc RevokeApiKeyGrant (RevokeGrantRequest) returns (RevokeGrantResponse);",
    "  rpc VerifyApiKeyAuth (VerifyAuthRequest) returns (VerifyAuthResponse);",
    "}",
    "",
    "message ExportContractsRequest {",
    "  string schema_version = 1;",
    "  string tenant_id = 2;",
    "}",
    "",
    "message ExportContractsResponse {",
    "  string contract_version = 1;",
    "  string combined_digest = 2;",
    "  string openapi_json = 3;",
    "  bool degraded = 4;",
    "}",
    "",
    "message GenerateSdkRequest {",
    "  string schema_version = 1;",
    "  string tenant_id = 2;",
    "  string language = 3;",
    "}",
    "",
    "message GenerateSdkResponse {",
    "  string language = 1;",
    "  string package_name = 2;",
    "  string contract_digest = 3;",
    "  string filename = 4;",
    "  string source_code = 5;",
    "  string checksum = 6;",
    "}",
    "",
    "message IssueGrantRequest {",
    "  string schema_version = 1;",
    "  string tenant_id = 2;",
    "  string name = 3;",
    "  repeated string scopes = 4;",
    "  int64 ttl_seconds = 5;",
    "}",
    "",
    "message IssueGrantResponse {",
    "  string grant_id = 1;",
    "  string key_prefix = 2;",
    "  string api_key = 3;",
    "  string expires_at = 4;",
    "}",
    "",
    "message RevokeGrantRequest {",
    "  string schema_version = 1;",
    "  string tenant_id = 2;",
    "  string grant_id = 3;",
    "  string reason = 4;",
    "}",
    "",
    "message RevokeGrantResponse {",
    "  string grant_id = 1;",
    "  string status = 2;",
    "  string revoked_at = 3;",
    "}",
    "",
    "message VerifyAuthRequest {",
    "  string schema_version = 1;",
    "  string tenant_id = 2;",
    "  string api_key = 3;",
    "  string required_scope = 4;",
    "}",
    "",
    "message VerifyAuthResponse {",
    "  bool authorized = 1;",
    "  string grant_id = 2;",
    "  repeated string scopes = 3;",
    "  bool degraded = 4;",
    "}",
  ].join("\n");
};

export const buildFrozenV1Contracts = (): FrozenV1ContractsBundle => {
  const openApi: OpenApi31Manifest = {
    openapi: "3.1.0",
    info: {
      title: "RJ Webstudio Frozen v1.0 API & Typed Client SDK Contract",
      version: FROZEN_CONTRACT_VERSION,
      "x-core-unique-schema": CORE_UNIQUE_SCHEMA_VERSION,
      "x-frozen": true,
    },
    servers: [
      {
        url: FROZEN_SDK_ROUTE,
        description: "RJ Webstudio Frozen v1.0 API Gateway",
      },
    ],
    paths: {
      [FROZEN_SDK_ROUTE]: {
        get: {
          operationId: "exportFrozenV1Contracts",
          summary: "Export frozen v1.0 OpenAPI/gRPC contracts or tenant grants",
          tags: ["sdk-v1", "contracts"],
          requestSchemaRef: "#/components/schemas/ExportContractsRequest",
          responseSchemaRef: "#/components/schemas/FrozenV1ContractsResponse",
        },
        post: {
          operationId: "executeFrozenV1Operation",
          summary:
            "Execute Core-Unique v1 API key grant, gateway auth, or typed SDK generation",
          tags: ["sdk-v1", "grants", "codegen"],
          requestSchemaRef: "#/components/schemas/CoreUniqueEnvelope",
          responseSchemaRef: "#/components/schemas/CoreUniqueResponse",
        },
      },
    },
    components: {
      securitySchemes: {
        ApiKeyAuth: {
          type: "apiKey",
          in: "header",
          name: "x-api-key",
        },
      },
      schemas: {
        ExportContractsRequest: {
          type: "object",
          required: ["schemaVersion", "tenantId"],
          properties: {
            schemaVersion: { type: "string" },
            tenantId: { type: "string" },
          },
        },
        FrozenV1ContractsResponse: {
          type: "object",
          required: ["version", "combinedDigest", "openApi", "grpc"],
          properties: {
            version: { type: "string" },
            combinedDigest: { type: "string" },
            openApi: { type: "object" },
            grpc: { type: "object" },
          },
        },
        CoreUniqueEnvelope: {
          type: "object",
          required: ["schemaVersion", "operation", "tenantId"],
          properties: {
            schemaVersion: { type: "string" },
            operation: { type: "string" },
            tenantId: { type: "string" },
            idempotencyKey: { type: "string" },
          },
        },
        CoreUniqueResponse: {
          type: "object",
          required: ["ok", "status", "code", "schemaVersion", "degraded"],
          properties: {
            ok: { type: "boolean" },
            status: { type: "integer" },
            code: { type: "string" },
            schemaVersion: { type: "string" },
            degraded: { type: "boolean" },
            latencyMs: { type: "number" },
          },
        },
      },
    },
  };

  const grpc: GrpcServiceDescriptor = {
    syntax: "proto3",
    packageName: "rj_webstudio.sdk.v1",
    serviceName: "FrozenSdkGatewayService",
    version: FROZEN_CONTRACT_VERSION,
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    methods: [
      {
        name: "ExportContracts",
        inputType: "ExportContractsRequest",
        outputType: "ExportContractsResponse",
        idempotencyLevel: "NO_SIDE_EFFECTS",
      },
      {
        name: "GenerateTypedClientSdk",
        inputType: "GenerateSdkRequest",
        outputType: "GenerateSdkResponse",
        idempotencyLevel: "IDEMPOTENT",
      },
      {
        name: "IssueApiKeyGrant",
        inputType: "IssueGrantRequest",
        outputType: "IssueGrantResponse",
        idempotencyLevel: "IDEMPOTENT",
      },
      {
        name: "RevokeApiKeyGrant",
        inputType: "RevokeGrantRequest",
        outputType: "RevokeGrantResponse",
        idempotencyLevel: "IDEMPOTENT",
      },
      {
        name: "VerifyApiKeyAuth",
        inputType: "VerifyAuthRequest",
        outputType: "VerifyAuthResponse",
        idempotencyLevel: "NO_SIDE_EFFECTS",
      },
    ],
    protoSource: buildProto3Source(),
  };

  const openApiDigest = sha256Hex(canonicalizeJson(openApi));
  const grpcDigest = sha256Hex(canonicalizeJson(grpc));
  const combinedDigest = sha256Hex(`${openApiDigest}:${grpcDigest}`);

  return {
    version: FROZEN_CONTRACT_VERSION,
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    frozen: true,
    openApi,
    grpc,
    openApiDigest,
    grpcDigest,
    combinedDigest,
  };
};

export const verifyFrozenV1Immutability = (candidate: {
  candidateOpenApi?: OpenApi31Manifest;
  candidateGrpc?: GrpcServiceDescriptor;
  expectedDigest?: string;
}): ImmutabilityCheckResult => {
  const frozen = buildFrozenV1Contracts();
  const effectiveOpenApi = candidate.candidateOpenApi ?? frozen.openApi;
  const effectiveGrpc = candidate.candidateGrpc ?? frozen.grpc;
  const candidateOpenApiDigest = sha256Hex(canonicalizeJson(effectiveOpenApi));
  const candidateGrpcDigest = sha256Hex(canonicalizeJson(effectiveGrpc));
  const candidateDigest = sha256Hex(
    `${candidateOpenApiDigest}:${candidateGrpcDigest}`
  );

  const breakingChanges: string[] = [];

  if (candidateOpenApiDigest !== frozen.openApiDigest) {
    breakingChanges.push("OpenAPI 3.1 frozen v1.0 manifest digest mismatch");
  }
  if (candidateGrpcDigest !== frozen.grpcDigest) {
    breakingChanges.push("gRPC v1.0 service descriptor digest mismatch");
  }
  if (
    candidate.expectedDigest !== undefined &&
    candidate.expectedDigest !== frozen.combinedDigest
  ) {
    breakingChanges.push(
      `Expected frozen v1.0 digest ${frozen.combinedDigest} but received ${candidate.expectedDigest}`
    );
  }

  return {
    valid:
      breakingChanges.length === 0 && candidateDigest === frozen.combinedDigest,
    frozenDigest: frozen.combinedDigest,
    candidateDigest,
    breakingChanges,
  };
};

const emitTypeScriptSdk = (contracts: FrozenV1ContractsBundle): string => {
  return [
    `// Auto-generated deterministic TypeScript SDK for RJ Webstudio v${contracts.version}`,
    `// Schema: ${contracts.schemaVersion}`,
    `// Frozen Contract Digest: ${contracts.combinedDigest}`,
    "",
    "export interface FrozenSdkClientConfig {",
    "  baseUrl: string;",
    "  tenantId: string;",
    "  apiKey: string;",
    "}",
    "",
    "export interface VerifyAuthResponse {",
    "  authorized: boolean;",
    "  grantId: string;",
    "  scopes: string[];",
    "  degraded: boolean;",
    "}",
    "",
    "export const createFrozenV1Client = (config: FrozenSdkClientConfig) => {",
    `  const endpoint = \`\${config.baseUrl}${FROZEN_SDK_ROUTE}\`;`,
    "  const buildHeaders = (idempotencyKey?: string): Record<string, string> => {",
    "    const headers: Record<string, string> = {",
    '      "content-type": "application/json",',
    '      "x-tenant-id": config.tenantId,',
    '      "x-api-key": config.apiKey,',
    "    };",
    "    if (idempotencyKey !== undefined) {",
    '      headers["idempotency-key"] = idempotencyKey;',
    "    }",
    "    return headers;",
    "  };",
    "  return {",
    `    contractDigest: "${contracts.combinedDigest}",`,
    "    exportContracts: async () => {",
    "      const res = await fetch(endpoint, { method: 'GET', headers: buildHeaders() });",
    "      return res.json();",
    "    },",
    "    verifyAuth: async (requiredScope?: string): Promise<VerifyAuthResponse> => {",
    "      const res = await fetch(endpoint, {",
    '        method: "POST",',
    "        headers: buildHeaders(),",
    "        body: JSON.stringify({",
    `          schemaVersion: "${contracts.schemaVersion}",`,
    '          operation: "verify_auth",',
    "          tenantId: config.tenantId,",
    "          actorTenantId: config.tenantId,",
    "          apiKey: config.apiKey,",
    "          requiredScope,",
    "        }),",
    "      });",
    "      return res.json() as Promise<VerifyAuthResponse>;",
    "    },",
    "  };",
    "};",
  ].join("\n");
};

const emitPythonSdk = (contracts: FrozenV1ContractsBundle): string => {
  return [
    `# Auto-generated deterministic Python SDK for RJ Webstudio v${contracts.version}`,
    `# Schema: ${contracts.schemaVersion}`,
    `# Frozen Contract Digest: ${contracts.combinedDigest}`,
    "",
    "from dataclasses import dataclass",
    "from typing import Any, Dict, Optional",
    "import json",
    "import urllib.request",
    "",
    `FROZEN_CONTRACT_DIGEST = "${contracts.combinedDigest}"`,
    `FROZEN_SDK_ROUTE = "${FROZEN_SDK_ROUTE}"`,
    "",
    "@dataclass(frozen=True)",
    "class FrozenSdkClient:",
    "    base_url: str",
    "    tenant_id: str",
    "    api_key: str",
    "",
    "    def _headers(self, idempotency_key: Optional[str] = None) -> Dict[str, str]:",
    "        headers = {",
    '            "content-type": "application/json",',
    '            "x-tenant-id": self.tenant_id,',
    '            "x-api-key": self.api_key,',
    "        }",
    "        if idempotency_key is not None:",
    '            headers["idempotency-key"] = idempotency_key',
    "        return headers",
    "",
    "    def verify_auth(self, required_scope: Optional[str] = None) -> Dict[str, Any]:",
    "        payload = {",
    `            "schemaVersion": "${contracts.schemaVersion}",`,
    '            "operation": "verify_auth",',
    '            "tenantId": self.tenant_id,',
    '            "actorTenantId": self.tenant_id,',
    '            "apiKey": self.api_key,',
    "        }",
    "        if required_scope is not None:",
    '            payload["requiredScope"] = required_scope',
    "        req = urllib.request.Request(",
    '            f"{self.base_url}{FROZEN_SDK_ROUTE}",',
    '            data=json.dumps(payload).encode("utf-8"),',
    "            headers=self._headers(),",
    '            method="POST",',
    "        )",
    "        with urllib.request.urlopen(req) as resp:",
    '            return json.loads(resp.read().decode("utf-8"))',
  ].join("\n");
};

const emitGoSdk = (contracts: FrozenV1ContractsBundle): string => {
  return [
    `// Auto-generated deterministic Go SDK for RJ Webstudio v${contracts.version}`,
    `// Schema: ${contracts.schemaVersion}`,
    `// Frozen Contract Digest: ${contracts.combinedDigest}`,
    "package rjwebstudiov1",
    "",
    "import (",
    '  "bytes"',
    '  "encoding/json"',
    '  "net/http"',
    ")",
    "",
    `const FrozenContractDigest = "${contracts.combinedDigest}"`,
    `const FrozenSdkRoute = "${FROZEN_SDK_ROUTE}"`,
    "",
    "type Client struct {",
    "  BaseURL    string",
    "  TenantID   string",
    "  APIKey     string",
    "  HTTPClient *http.Client",
    "}",
    "",
    "func (c *Client) VerifyAuth(requiredScope string) (*http.Response, error) {",
    "  payload := map[string]string{",
    `    "schemaVersion": "${contracts.schemaVersion}",`,
    '    "operation":     "verify_auth",',
    '    "tenantId":      c.TenantID,',
    '    "actorTenantId": c.TenantID,',
    '    "apiKey":        c.APIKey,',
    '    "requiredScope": requiredScope,',
    "  }",
    "  body, err := json.Marshal(payload)",
    "  if err != nil {",
    "    return nil, err",
    "  }",
    '  req, err := http.NewRequest("POST", c.BaseURL+FrozenSdkRoute, bytes.NewReader(body))',
    "  if err != nil {",
    "    return nil, err",
    "  }",
    '  req.Header.Set("content-type", "application/json")',
    '  req.Header.Set("x-tenant-id", c.TenantID)',
    '  req.Header.Set("x-api-key", c.APIKey)',
    "  httpClient := c.HTTPClient",
    "  if httpClient == nil {",
    "    httpClient = http.DefaultClient",
    "  }",
    "  return httpClient.Do(req)",
    "}",
  ].join("\n");
};

export const generateTypedClientSdk = (
  language: SdkLanguage,
  options?: { contracts?: FrozenV1ContractsBundle; degraded?: boolean }
): GeneratedTypedSdk => {
  const contracts = options?.contracts ?? buildFrozenV1Contracts();
  const degraded = options?.degraded ?? false;

  if (language === "typescript") {
    const sourceCode = emitTypeScriptSdk(contracts);
    return {
      language,
      packageName: "@rj-webstudio/sdk-v1",
      contractVersion: contracts.version,
      contractDigest: contracts.combinedDigest,
      filename: "rj-webstudio-sdk-v1.ts",
      sourceCode,
      checksum: sha256Hex(sourceCode),
      degraded,
    };
  }

  if (language === "python") {
    const sourceCode = emitPythonSdk(contracts);
    return {
      language,
      packageName: "rj_webstudio_sdk_v1",
      contractVersion: contracts.version,
      contractDigest: contracts.combinedDigest,
      filename: "rj_webstudio_sdk_v1.py",
      sourceCode,
      checksum: sha256Hex(sourceCode),
      degraded,
    };
  }

  const sourceCode = emitGoSdk(contracts);
  return {
    language,
    packageName: "rjwebstudiov1",
    contractVersion: contracts.version,
    contractDigest: contracts.combinedDigest,
    filename: "rj_webstudio_sdk_v1.go",
    sourceCode,
    checksum: sha256Hex(sourceCode),
    degraded,
  };
};

export const validateCoreUniqueRequest = (
  input: unknown
): CoreUniqueValidationResult => {
  if (!isRecord(input)) {
    return { valid: false, errors: ["Request payload must be a JSON object"] };
  }

  const errors: string[] = [];

  if (input.schemaVersion !== CORE_UNIQUE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must be '${CORE_UNIQUE_SCHEMA_VERSION}'`);
  }

  if (!isValidOperation(input.operation)) {
    errors.push(`operation must be one of: ${SUPPORTED_OPERATIONS.join(", ")}`);
  }

  if (!isNonEmptyString(input.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }

  if (!isNonEmptyString(input.actorTenantId)) {
    errors.push("actorTenantId must be a non-empty string");
  }

  if (
    input.idempotencyKey !== undefined &&
    !isNonEmptyString(input.idempotencyKey)
  ) {
    errors.push("idempotencyKey must be a non-empty string when provided");
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const operation = input.operation as CoreUniqueOperation;
  const tenantId = (input.tenantId as string).trim();
  const actorTenantId = (input.actorTenantId as string).trim();
  const idempotencyKey = isNonEmptyString(input.idempotencyKey)
    ? input.idempotencyKey.trim()
    : undefined;

  if (operation === "issue_grant") {
    if (!isNonEmptyString(input.actorId)) {
      errors.push("actorId must be a non-empty string for issue_grant");
    }
    if (!isNonEmptyString(input.name)) {
      errors.push("name must be a non-empty string for issue_grant");
    }
    if (!Array.isArray(input.scopes) || input.scopes.length === 0) {
      errors.push("scopes must be a non-empty array of valid grant scopes");
    } else {
      for (const scope of input.scopes) {
        if (!isValidGrantScope(scope)) {
          errors.push(`Invalid grant scope: ${String(scope)}`);
        }
      }
    }
    if (
      input.ttlSeconds !== undefined &&
      (typeof input.ttlSeconds !== "number" ||
        !Number.isFinite(input.ttlSeconds) ||
        input.ttlSeconds <= 0 ||
        input.ttlSeconds > 31_536_000)
    ) {
      errors.push(
        "ttlSeconds must be a positive number <= 31536000 when provided"
      );
    }

    if (errors.length > 0) {
      return { valid: false, errors };
    }

    return {
      valid: true,
      payload: {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "issue_grant",
        tenantId,
        actorTenantId,
        actorId: (input.actorId as string).trim(),
        idempotencyKey,
        name: (input.name as string).trim(),
        scopes: Array.from(new Set(input.scopes as GrantScope[])),
        ttlSeconds: input.ttlSeconds as number | undefined,
      },
    };
  }

  if (operation === "revoke_grant") {
    if (!isNonEmptyString(input.actorId)) {
      errors.push("actorId must be a non-empty string for revoke_grant");
    }
    if (!isNonEmptyString(input.grantId)) {
      errors.push("grantId must be a non-empty string for revoke_grant");
    }
    if (input.reason !== undefined && !isNonEmptyString(input.reason)) {
      errors.push("reason must be a non-empty string when provided");
    }
    if (errors.length > 0) {
      return { valid: false, errors };
    }
    return {
      valid: true,
      payload: {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "revoke_grant",
        tenantId,
        actorTenantId,
        actorId: (input.actorId as string).trim(),
        idempotencyKey,
        grantId: (input.grantId as string).trim(),
        reason: isNonEmptyString(input.reason)
          ? input.reason.trim()
          : undefined,
      },
    };
  }

  if (operation === "verify_auth") {
    if (!isNonEmptyString(input.apiKey)) {
      errors.push("apiKey must be a non-empty string for verify_auth");
    }
    if (
      input.requiredScope !== undefined &&
      !isValidGrantScope(input.requiredScope)
    ) {
      errors.push(`Invalid requiredScope: ${String(input.requiredScope)}`);
    }
    if (errors.length > 0) {
      return { valid: false, errors };
    }
    return {
      valid: true,
      payload: {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId,
        actorTenantId,
        apiKey: (input.apiKey as string).trim(),
        requiredScope: input.requiredScope as GrantScope | undefined,
      },
    };
  }

  if (operation === "export_contracts") {
    return {
      valid: true,
      payload: {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "export_contracts",
        tenantId,
        actorTenantId,
      },
    };
  }

  if (operation === "generate_sdk") {
    if (!isValidSdkLanguage(input.language)) {
      errors.push(
        `language must be one of: ${SUPPORTED_SDK_LANGUAGES.join(", ")}`
      );
    }
    if (errors.length > 0) {
      return { valid: false, errors };
    }
    return {
      valid: true,
      payload: {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "generate_sdk",
        tenantId,
        actorTenantId,
        language: input.language as SdkLanguage,
        idempotencyKey,
      },
    };
  }

  if (
    input.expectedDigest !== undefined &&
    !isNonEmptyString(input.expectedDigest)
  ) {
    errors.push("expectedDigest must be a non-empty string when provided");
  }
  if (
    input.candidateOpenApi !== undefined &&
    !isRecord(input.candidateOpenApi)
  ) {
    errors.push("candidateOpenApi must be an object when provided");
  }
  if (input.candidateGrpc !== undefined && !isRecord(input.candidateGrpc)) {
    errors.push("candidateGrpc must be an object when provided");
  }
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    payload: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "verify_contract_immutability",
      tenantId,
      actorTenantId,
      candidateOpenApi: input.candidateOpenApi as OpenApi31Manifest | undefined,
      candidateGrpc: input.candidateGrpc as GrpcServiceDescriptor | undefined,
      expectedDigest: isNonEmptyString(input.expectedDigest)
        ? input.expectedDigest.trim()
        : undefined,
    },
  };
};

interface IdempotencyEntry {
  requestHash: string;
  response: AdapterResponse;
}

export const createFrozenSdkAdapter = (
  options?: FrozenSdkAdapterOptions
): FrozenSdkAdapter => {
  let upstreamAvailable = options?.upstreamAvailable ?? true;
  const cachedContracts = buildFrozenV1Contracts();
  const grantsById = new Map<string, ApiKeyGrantRecord>();
  const grantIdByKeyHash = new Map<string, string>();
  const idempotencyStore = new Map<string, IdempotencyEntry>();
  const emittedEvents: CloudEventEnvelope[] = [];

  const emitCloudEvent = (
    subject: string,
    data: Record<string, unknown>,
    nowMs: number
  ): CloudEventEnvelope => {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      source: FROZEN_SDK_ROUTE,
      type: FROZEN_SDK_EVENT_TYPE,
      time: new Date(nowMs).toISOString(),
      datacontenttype: "application/json",
      subject,
      data: {
        entity: FROZEN_SDK_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        ...data,
      },
    };
    emittedEvents.push(event);
    if (options?.onEvent !== undefined) {
      options.onEvent(event);
    }
    return event;
  };

  const resolveGrantStatus = (
    grant: ApiKeyGrantRecord,
    nowMs: number
  ): GrantStatus => {
    if (grant.revokedAt !== null || grant.status === "revoked") {
      return "revoked";
    }
    if (Date.parse(grant.expiresAt) <= nowMs) {
      return "expired";
    }
    return "active";
  };

  const execute = (
    rawInput: unknown,
    ctx?: ExecutionContext
  ): AdapterResponse => {
    const startedAt = performance.now();
    const nowMs = ctx?.nowMs ?? Date.now();
    const isDegraded =
      !upstreamAvailable || ctx?.simulateUpstreamOutage === true;
    const fallbackReason = isDegraded
      ? "UPSTREAM_KEY_MGMT_CODEGEN_UNAVAILABLE"
      : undefined;

    const validation = validateCoreUniqueRequest(rawInput);
    if (!validation.valid) {
      return {
        ok: false,
        status: 400,
        code: "SCHEMA_VALIDATION_FAILED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "Core-Unique (internal.core.v1) schema validation failed",
        details: validation.errors,
      };
    }

    const payload = validation.payload;

    // [SES-1] ReBAC tenant isolation & IDOR 403 denial
    if (payload.actorTenantId !== payload.tenantId) {
      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/idor-denied`,
        {
          operation: payload.operation,
          actorTenantId: payload.actorTenantId,
          targetTenantId: payload.tenantId,
          code: "TENANT_ACCESS_DENIED",
        },
        nowMs
      );
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        error: "Cross-tenant access denied by ReBAC isolation policy",
      };
    }

    // Idempotency replay & 409 conflict detection
    const idempotencyKey =
      "idempotencyKey" in payload ? payload.idempotencyKey : undefined;
    const idempotencyScopeKey =
      idempotencyKey !== undefined
        ? `${payload.tenantId}:${payload.operation}:${idempotencyKey}`
        : undefined;
    const requestHash =
      idempotencyScopeKey !== undefined
        ? sha256Hex(canonicalizeJson(payload))
        : undefined;

    if (idempotencyScopeKey !== undefined && requestHash !== undefined) {
      const existing = idempotencyStore.get(idempotencyScopeKey);
      if (existing !== undefined) {
        if (existing.requestHash !== requestHash) {
          return {
            ok: false,
            status: 409,
            code: "IDEMPOTENCY_CONFLICT",
            schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
            entity: FROZEN_SDK_ENTITY,
            degraded: isDegraded,
            fallbackReason,
            idempotentReplay: false,
            latencyMs: Number((performance.now() - startedAt).toFixed(4)),
            error:
              "Idempotency key already used with a different request payload",
          };
        }
        return {
          ...existing.response,
          idempotentReplay: true,
          latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        };
      }
    }

    const finalizeResponse = (response: AdapterResponse): AdapterResponse => {
      if (
        idempotencyScopeKey !== undefined &&
        requestHash !== undefined &&
        response.ok
      ) {
        idempotencyStore.set(idempotencyScopeKey, {
          requestHash,
          response,
        });
      }
      return response;
    };

    if (payload.operation === "export_contracts") {
      const contracts = isDegraded ? cachedContracts : buildFrozenV1Contracts();
      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/contracts/v1.0.0`,
        {
          operation: payload.operation,
          tenantId: payload.tenantId,
          combinedDigest: contracts.combinedDigest,
          degraded: isDegraded,
        },
        nowMs
      );
      return finalizeResponse({
        ok: true,
        status: 200,
        code: isDegraded ? "CONTRACTS_SERVED_DEGRADED" : "CONTRACTS_EXPORTED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        data: contracts,
      });
    }

    if (payload.operation === "verify_contract_immutability") {
      const check = verifyFrozenV1Immutability({
        candidateOpenApi: payload.candidateOpenApi,
        candidateGrpc: payload.candidateGrpc,
        expectedDigest: payload.expectedDigest,
      });
      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/contracts/immutability`,
        {
          operation: payload.operation,
          tenantId: payload.tenantId,
          valid: check.valid,
          frozenDigest: check.frozenDigest,
          candidateDigest: check.candidateDigest,
        },
        nowMs
      );

      if (!check.valid) {
        return {
          ok: false,
          status: 409,
          code: "FROZEN_CONTRACT_IMMUTABLE",
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: FROZEN_SDK_ENTITY,
          degraded: isDegraded,
          fallbackReason,
          idempotentReplay: false,
          latencyMs: Number((performance.now() - startedAt).toFixed(4)),
          eventId: event.id,
          data: check,
          error: "Breaking mutation rejected: v1.0 contract is frozen",
          details: check.breakingChanges,
        };
      }

      return finalizeResponse({
        ok: true,
        status: 200,
        code: "FROZEN_CONTRACT_VERIFIED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        data: check,
      });
    }

    if (payload.operation === "generate_sdk") {
      const contracts = isDegraded ? cachedContracts : buildFrozenV1Contracts();
      const generated = generateTypedClientSdk(payload.language, {
        contracts,
        degraded: isDegraded,
      });
      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/sdk/${payload.language}`,
        {
          operation: payload.operation,
          tenantId: payload.tenantId,
          language: payload.language,
          contractDigest: generated.contractDigest,
          checksum: generated.checksum,
          degraded: isDegraded,
        },
        nowMs
      );
      return finalizeResponse({
        ok: true,
        status: 200,
        code: isDegraded ? "SDK_GENERATED_DEGRADED" : "SDK_GENERATED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        data: generated,
      });
    }

    if (payload.operation === "issue_grant") {
      if (isDegraded) {
        return {
          ok: false,
          status: 503,
          code: "KEY_ISSUANCE_DEGRADED_UNAVAILABLE",
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: FROZEN_SDK_ENTITY,
          degraded: true,
          fallbackReason,
          idempotentReplay: false,
          latencyMs: Number((performance.now() - startedAt).toFixed(4)),
          error:
            "Upstream key management is unavailable; new key issuance is paused in degraded mode",
        };
      }

      const grantId = `grt_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
      const keyPrefix = `rjw_v1_${randomBytes(4).toString("hex")}`;
      const secretPart = randomBytes(24).toString("hex");
      const rawApiKey = `${keyPrefix}.${secretPart}`;
      const keyHash = sha256Hex(rawApiKey);
      const ttlSeconds = payload.ttlSeconds ?? 86_400;
      const createdAt = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

      const grantRecord: ApiKeyGrantRecord = {
        grantId,
        entity: FROZEN_SDK_ENTITY,
        tenantId: payload.tenantId,
        name: payload.name,
        keyPrefix,
        keyHash,
        scopes: payload.scopes,
        status: "active",
        createdAt,
        expiresAt,
        revokedAt: null,
        revokedReason: null,
        createdBy: payload.actorId,
      };

      grantsById.set(grantId, grantRecord);
      grantIdByKeyHash.set(keyHash, grantId);

      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/grant/${grantId}`,
        {
          operation: payload.operation,
          tenantId: payload.tenantId,
          grantId,
          keyPrefix,
          scopes: grantRecord.scopes,
          expiresAt,
        },
        nowMs
      );

      return finalizeResponse({
        ok: true,
        status: 201,
        code: "API_KEY_GRANT_ISSUED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: false,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        data: {
          grant: grantRecord,
          apiKey: rawApiKey,
        },
      });
    }

    if (payload.operation === "revoke_grant") {
      const existingGrant = grantsById.get(payload.grantId);
      if (existingGrant === undefined) {
        return {
          ok: false,
          status: 404,
          code: "GRANT_NOT_FOUND",
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: FROZEN_SDK_ENTITY,
          degraded: isDegraded,
          fallbackReason,
          idempotentReplay: false,
          latencyMs: Number((performance.now() - startedAt).toFixed(4)),
          error: `API key grant '${payload.grantId}' was not found`,
        };
      }

      // [SES-1] Prevent cross-tenant revocation even if caller passes matching actorTenantId/tenantId
      if (existingGrant.tenantId !== payload.tenantId) {
        const event = emitCloudEvent(
          `tenant/${existingGrant.tenantId}/idor-denied`,
          {
            operation: payload.operation,
            actorTenantId: payload.actorTenantId,
            targetTenantId: existingGrant.tenantId,
            grantId: payload.grantId,
            code: "TENANT_ACCESS_DENIED",
          },
          nowMs
        );
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          entity: FROZEN_SDK_ENTITY,
          degraded: isDegraded,
          fallbackReason,
          idempotentReplay: false,
          latencyMs: Number((performance.now() - startedAt).toFixed(4)),
          eventId: event.id,
          error: "Cross-tenant grant revocation denied",
        };
      }

      const revokedAt =
        existingGrant.revokedAt ?? new Date(nowMs).toISOString();
      const updatedGrant: ApiKeyGrantRecord = {
        ...existingGrant,
        status: "revoked",
        revokedAt,
        revokedReason:
          payload.reason ?? existingGrant.revokedReason ?? "revoked_by_tenant",
      };
      grantsById.set(updatedGrant.grantId, updatedGrant);

      const event = emitCloudEvent(
        `tenant/${payload.tenantId}/grant/${updatedGrant.grantId}/revoked`,
        {
          operation: payload.operation,
          tenantId: payload.tenantId,
          grantId: updatedGrant.grantId,
          revokedAt,
          reason: updatedGrant.revokedReason,
        },
        nowMs
      );

      return finalizeResponse({
        ok: true,
        status: 200,
        code: "API_KEY_GRANT_REVOKED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        eventId: event.id,
        data: { grant: updatedGrant },
      });
    }

    // verify_auth: local hash-verified API key auth check (works in normal and degraded modes)
    const candidateHash = sha256Hex(payload.apiKey);
    const matchedGrantId = grantIdByKeyHash.get(candidateHash);
    const matchedGrant =
      matchedGrantId !== undefined ? grantsById.get(matchedGrantId) : undefined;

    if (
      matchedGrant === undefined ||
      !constantTimeEqualHex(matchedGrant.keyHash, candidateHash)
    ) {
      return {
        ok: false,
        status: 401,
        code: "API_KEY_INVALID",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "Invalid API key",
      };
    }

    if (matchedGrant.tenantId !== payload.tenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "API key does not belong to the requested tenant",
      };
    }

    const currentStatus = resolveGrantStatus(matchedGrant, nowMs);
    if (currentStatus === "revoked") {
      return {
        ok: false,
        status: 401,
        code: "API_KEY_REVOKED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "API key grant has been revoked",
      };
    }

    if (currentStatus === "expired") {
      return {
        ok: false,
        status: 401,
        code: "API_KEY_EXPIRED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "API key grant has expired",
      };
    }

    if (
      payload.requiredScope !== undefined &&
      !matchedGrant.scopes.includes(payload.requiredScope)
    ) {
      return {
        ok: false,
        status: 403,
        code: "INSUFFICIENT_SCOPE",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        fallbackReason,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: `API key lacks required scope '${payload.requiredScope}'`,
      };
    }

    const event = emitCloudEvent(
      `tenant/${payload.tenantId}/auth/${matchedGrant.grantId}`,
      {
        operation: payload.operation,
        tenantId: payload.tenantId,
        grantId: matchedGrant.grantId,
        keyPrefix: matchedGrant.keyPrefix,
        requiredScope: payload.requiredScope ?? null,
        degraded: isDegraded,
      },
      nowMs
    );

    return {
      ok: true,
      status: 200,
      code: isDegraded ? "API_KEY_VERIFIED_DEGRADED" : "API_KEY_VERIFIED",
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: FROZEN_SDK_ENTITY,
      degraded: isDegraded,
      fallbackReason,
      idempotentReplay: false,
      latencyMs: Number((performance.now() - startedAt).toFixed(4)),
      eventId: event.id,
      data: {
        authorized: true,
        grantId: matchedGrant.grantId,
        tenantId: matchedGrant.tenantId,
        keyPrefix: matchedGrant.keyPrefix,
        scopes: matchedGrant.scopes,
        expiresAt: matchedGrant.expiresAt,
      },
    };
  };

  const listGrantsForTenant = (
    actorTenantId: string,
    targetTenantId: string,
    ctx?: ExecutionContext
  ): AdapterResponse<{ grants: ApiKeyGrantRecord[] }> => {
    const startedAt = performance.now();
    const nowMs = ctx?.nowMs ?? Date.now();
    const isDegraded =
      !upstreamAvailable || ctx?.simulateUpstreamOutage === true;

    if (!isNonEmptyString(actorTenantId) || !isNonEmptyString(targetTenantId)) {
      return {
        ok: false,
        status: 400,
        code: "SCHEMA_VALIDATION_FAILED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "actorTenantId and targetTenantId are required",
      };
    }

    if (actorTenantId !== targetTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        entity: FROZEN_SDK_ENTITY,
        degraded: isDegraded,
        idempotentReplay: false,
        latencyMs: Number((performance.now() - startedAt).toFixed(4)),
        error: "Cross-tenant grant listing denied",
      };
    }

    const grants: ApiKeyGrantRecord[] = [];
    for (const record of grantsById.values()) {
      if (record.tenantId === targetTenantId) {
        grants.push({
          ...record,
          status: resolveGrantStatus(record, nowMs),
        });
      }
    }

    return {
      ok: true,
      status: 200,
      code: "GRANTS_LISTED",
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: FROZEN_SDK_ENTITY,
      degraded: isDegraded,
      idempotentReplay: false,
      latencyMs: Number((performance.now() - startedAt).toFixed(4)),
      data: { grants },
    };
  };

  const getEmittedEvents = (): CloudEventEnvelope[] => {
    return [...emittedEvents];
  };

  const setUpstreamAvailable = (available: boolean): void => {
    upstreamAvailable = available;
  };

  const getCachedContracts = (): FrozenV1ContractsBundle => {
    return cachedContracts;
  };

  const reset = (): void => {
    grantsById.clear();
    grantIdByKeyHash.clear();
    idempotencyStore.clear();
    emittedEvents.length = 0;
    upstreamAvailable = options?.upstreamAvailable ?? true;
  };

  return {
    execute,
    listGrantsForTenant,
    getEmittedEvents,
    setUpstreamAvailable,
    getCachedContracts,
    reset,
  };
};

export const defaultFrozenSdkAdapter = createFrozenSdkAdapter();

const toJsonResponse = (result: AdapterResponse): Response => {
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "x-core-unique-schema": result.schemaVersion,
    "x-degraded-mode": result.degraded ? "true" : "false",
    "x-gateway-latency-ms": String(result.latencyMs),
  };
  if (result.idempotentReplay) {
    headers["x-idempotent-replay"] = "true";
  }
  return new Response(JSON.stringify(result), {
    status: result.status,
    headers,
  });
};

export const handleFrozenSdkLoader = async (
  args: { request: Request },
  adapter: FrozenSdkAdapter = defaultFrozenSdkAdapter
): Promise<Response> => {
  const url = new URL(args.request.url);
  const actorTenantId = args.request.headers.get("x-tenant-id") ?? "";
  const targetTenantId = url.searchParams.get("tenantId") ?? actorTenantId;
  const view = url.searchParams.get("view") ?? "contracts";
  const simulateOutage =
    args.request.headers.get("x-simulate-upstream-outage") === "true";

  if (view === "grants") {
    const result = adapter.listGrantsForTenant(actorTenantId, targetTenantId, {
      simulateUpstreamOutage: simulateOutage,
    });
    return toJsonResponse(result);
  }

  if (view === "sdk") {
    const language = url.searchParams.get("language") ?? "typescript";
    const result = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "generate_sdk",
        tenantId: targetTenantId,
        actorTenantId,
        language,
      },
      { simulateUpstreamOutage: simulateOutage }
    );
    return toJsonResponse(result);
  }

  const result = adapter.execute(
    {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "export_contracts",
      tenantId: targetTenantId,
      actorTenantId,
    },
    { simulateUpstreamOutage: simulateOutage }
  );
  return toJsonResponse(result);
};

export const handleFrozenSdkAction = async (
  args: { request: Request },
  adapter: FrozenSdkAdapter = defaultFrozenSdkAdapter
): Promise<Response> => {
  if (args.request.method.toUpperCase() !== "POST") {
    return toJsonResponse({
      ok: false,
      status: 405,
      code: "METHOD_NOT_ALLOWED",
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: FROZEN_SDK_ENTITY,
      degraded: false,
      idempotentReplay: false,
      latencyMs: 0,
      error: "Only POST is supported on this action endpoint",
    });
  }

  let parsedBody: unknown;
  try {
    parsedBody = await args.request.json();
  } catch {
    return toJsonResponse({
      ok: false,
      status: 400,
      code: "INVALID_JSON",
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      entity: FROZEN_SDK_ENTITY,
      degraded: false,
      idempotentReplay: false,
      latencyMs: 0,
      error: "Request body must be valid JSON",
    });
  }

  const actorTenantHeader = args.request.headers.get("x-tenant-id");
  const idempotencyHeader = args.request.headers.get("idempotency-key");
  const apiKeyHeader = args.request.headers.get("x-api-key");
  const simulateOutage =
    args.request.headers.get("x-simulate-upstream-outage") === "true";

  const enrichedPayload = isRecord(parsedBody)
    ? {
        ...parsedBody,
        actorTenantId:
          parsedBody.actorTenantId ?? actorTenantHeader ?? undefined,
        idempotencyKey:
          parsedBody.idempotencyKey ?? idempotencyHeader ?? undefined,
        apiKey: parsedBody.apiKey ?? apiKeyHeader ?? undefined,
      }
    : parsedBody;

  const result = adapter.execute(enrichedPayload, {
    simulateUpstreamOutage: simulateOutage,
  });
  return toJsonResponse(result);
};

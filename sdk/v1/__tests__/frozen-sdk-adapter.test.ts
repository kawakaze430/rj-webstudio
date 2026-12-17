import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.frozen-v1-0-openapi-grpc-typed-client-sdks";
import {
  CORE_UNIQUE_SCHEMA_VERSION,
  FROZEN_CONTRACT_VERSION,
  FROZEN_SDK_ENTITY,
  FROZEN_SDK_EVENT_TYPE,
  FROZEN_SDK_ROUTE,
  buildFrozenV1Contracts,
  createFrozenSdkAdapter,
  defaultFrozenSdkAdapter,
  generateTypedClientSdk,
  sha256Hex,
  validateCoreUniqueRequest,
  verifyFrozenV1Immutability,
} from "../index";
import type {
  AdapterResponse,
  ApiKeyGrantRecord,
  FrozenV1ContractsBundle,
  GeneratedTypedSdk,
} from "../index";

describe("R05-F16 Frozen v1.0 OpenAPI/gRPC & Typed Client SDKs", () => {
  beforeEach(() => {
    defaultFrozenSdkAdapter.reset();
  });

  it("enforces strict Core-Unique (internal.core.v1) schema validation", () => {
    const missingSchema = validateCoreUniqueRequest({
      schemaVersion: "internal.core.v2",
      operation: "export_contracts",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
    });
    expect(missingSchema.valid).toBe(false);
    if (!missingSchema.valid) {
      expect(missingSchema.errors[0]).toContain(CORE_UNIQUE_SCHEMA_VERSION);
    }

    const badScope = validateCoreUniqueRequest({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      actorId: "user-1",
      name: "bad-key",
      scopes: ["root:all"],
    });
    expect(badScope.valid).toBe(false);

    const badLang = validateCoreUniqueRequest({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "generate_sdk",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      language: "rust",
    });
    expect(badLang.valid).toBe(false);

    const validPayload = validateCoreUniqueRequest({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "generate_sdk",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      language: "typescript",
    });
    expect(validPayload.valid).toBe(true);
  });

  it("builds deterministic frozen v1.0 OpenAPI 3.1 & gRPC contracts and rejects breaking mutations", () => {
    const first = buildFrozenV1Contracts();
    const second = buildFrozenV1Contracts();

    expect(first.version).toBe(FROZEN_CONTRACT_VERSION);
    expect(first.openApi.openapi).toBe("3.1.0");
    expect(first.grpc.syntax).toBe("proto3");
    expect(first.combinedDigest).toBe(second.combinedDigest);
    expect(first.openApiDigest).toBe(second.openApiDigest);
    expect(first.grpcDigest).toBe(second.grpcDigest);

    const validCheck = verifyFrozenV1Immutability({
      expectedDigest: first.combinedDigest,
    });
    expect(validCheck.valid).toBe(true);
    expect(validCheck.breakingChanges).toHaveLength(0);

    const mutatedOpenApi = {
      ...first.openApi,
      paths: {},
    };
    const mutatedCheck = verifyFrozenV1Immutability({
      candidateOpenApi: mutatedOpenApi,
    });
    expect(mutatedCheck.valid).toBe(false);
    expect(mutatedCheck.breakingChanges.length).toBeGreaterThan(0);

    const adapter = createFrozenSdkAdapter();
    const rejectResponse = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "verify_contract_immutability",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      candidateOpenApi: mutatedOpenApi,
    });
    expect(rejectResponse.ok).toBe(false);
    expect(rejectResponse.status).toBe(409);
    expect(rejectResponse.code).toBe("FROZEN_CONTRACT_IMMUTABLE");
  });

  it("generates deterministic typed client SDKs for typescript, python, and go", () => {
    const contracts = buildFrozenV1Contracts();
    const tsSdk = generateTypedClientSdk("typescript", { contracts });
    const tsSdkRepeat = generateTypedClientSdk("typescript", { contracts });
    const pySdk = generateTypedClientSdk("python", { contracts });
    const goSdk = generateTypedClientSdk("go", { contracts });

    expect(tsSdk.checksum).toBe(tsSdkRepeat.checksum);
    expect(tsSdk.filename).toBe("rj-webstudio-sdk-v1.ts");
    expect(tsSdk.sourceCode).toContain("createFrozenV1Client");
    expect(tsSdk.sourceCode).toContain(contracts.combinedDigest);

    expect(pySdk.filename).toBe("rj_webstudio_sdk_v1.py");
    expect(pySdk.sourceCode).toContain("class FrozenSdkClient:");
    expect(pySdk.sourceCode).toContain(contracts.combinedDigest);

    expect(goSdk.filename).toBe("rj_webstudio_sdk_v1.go");
    expect(goSdk.sourceCode).toContain("package rjwebstudiov1");
    expect(goSdk.sourceCode).toContain(contracts.combinedDigest);
  });

  it("manages tenant-scoped hashed API key grants: issue, verify, scope check, expiry, and revocation", () => {
    const adapter = createFrozenSdkAdapter();
    const baseTime = Date.parse("2026-12-18T00:00:00.000Z");

    const issued = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "issue_grant",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        actorId: "admin-1",
        name: "ci-pipeline-key",
        scopes: ["contracts:read", "sdk:generate"],
        ttlSeconds: 3600,
      },
      { nowMs: baseTime }
    );

    expect(issued.ok).toBe(true);
    expect(issued.status).toBe(201);
    const issuedData = issued.data as {
      grant: ApiKeyGrantRecord;
      apiKey: string;
    };
    expect(issuedData.grant.entity).toBe(FROZEN_SDK_ENTITY);
    expect(issuedData.grant.keyPrefix.startsWith("rjw_v1_")).toBe(true);
    expect(issuedData.grant.keyHash).toBe(sha256Hex(issuedData.apiKey));
    expect(issuedData.grant.keyHash).not.toBe(issuedData.apiKey);

    const authOk = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        apiKey: issuedData.apiKey,
        requiredScope: "contracts:read",
      },
      { nowMs: baseTime + 1000 }
    );
    expect(authOk.ok).toBe(true);
    expect(authOk.status).toBe(200);
    expect(authOk.code).toBe("API_KEY_VERIFIED");

    const missingScope = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        apiKey: issuedData.apiKey,
        requiredScope: "grants:write",
      },
      { nowMs: baseTime + 2000 }
    );
    expect(missingScope.ok).toBe(false);
    expect(missingScope.status).toBe(403);
    expect(missingScope.code).toBe("INSUFFICIENT_SCOPE");

    const expiredAuth = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        apiKey: issuedData.apiKey,
      },
      { nowMs: baseTime + 3601 * 1000 }
    );
    expect(expiredAuth.ok).toBe(false);
    expect(expiredAuth.status).toBe(401);
    expect(expiredAuth.code).toBe("API_KEY_EXPIRED");

    const revoked = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "revoke_grant",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        actorId: "admin-1",
        grantId: issuedData.grant.grantId,
        reason: "key_rotation",
      },
      { nowMs: baseTime + 5000 }
    );
    expect(revoked.ok).toBe(true);
    expect(revoked.code).toBe("API_KEY_GRANT_REVOKED");

    const revokedAuth = adapter.execute(
      {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId: "tenant-alpha",
        actorTenantId: "tenant-alpha",
        apiKey: issuedData.apiKey,
      },
      { nowMs: baseTime + 6000 }
    );
    expect(revokedAuth.ok).toBe(false);
    expect(revokedAuth.status).toBe(401);
    expect(revokedAuth.code).toBe("API_KEY_REVOKED");
  });

  it("enforces [SES-1] ReBAC tenant isolation and IDOR 403 TENANT_ACCESS_DENIED", () => {
    const adapter = createFrozenSdkAdapter();

    const crossTenantExport = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "export_contracts",
      tenantId: "tenant-victim",
      actorTenantId: "tenant-attacker",
    });
    expect(crossTenantExport.ok).toBe(false);
    expect(crossTenantExport.status).toBe(403);
    expect(crossTenantExport.code).toBe("TENANT_ACCESS_DENIED");

    const issued = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-victim",
      actorTenantId: "tenant-victim",
      actorId: "owner-1",
      name: "victim-key",
      scopes: ["contracts:read"],
    });
    const issuedData = issued.data as {
      grant: ApiKeyGrantRecord;
      apiKey: string;
    };

    const crossTenantRevoke = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "revoke_grant",
      tenantId: "tenant-attacker",
      actorTenantId: "tenant-attacker",
      actorId: "attacker-1",
      grantId: issuedData.grant.grantId,
    });
    expect(crossTenantRevoke.ok).toBe(false);
    expect(crossTenantRevoke.status).toBe(403);
    expect(crossTenantRevoke.code).toBe("TENANT_ACCESS_DENIED");

    const crossTenantList = adapter.listGrantsForTenant(
      "tenant-attacker",
      "tenant-victim"
    );
    expect(crossTenantList.ok).toBe(false);
    expect(crossTenantList.status).toBe(403);
    expect(crossTenantList.code).toBe("TENANT_ACCESS_DENIED");
  });

  it("supports idempotency replay and returns 409 IDEMPOTENCY_CONFLICT on payload mismatch", () => {
    const adapter = createFrozenSdkAdapter();
    const requestPayload = {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      actorId: "admin-1",
      idempotencyKey: "idem-grant-001",
      name: "service-key",
      scopes: ["contracts:read"],
      ttlSeconds: 3600,
    };

    const first = adapter.execute(requestPayload);
    const replay = adapter.execute(requestPayload);

    expect(first.ok).toBe(true);
    expect(first.idempotentReplay).toBe(false);
    expect(replay.ok).toBe(true);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.data).toEqual(first.data);

    const conflict = adapter.execute({
      ...requestPayload,
      name: "mutated-service-key",
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.status).toBe(409);
    expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("runs [SES-2] degraded fallback drill serving cached frozen contracts and local hash-verified auth", () => {
    const adapter = createFrozenSdkAdapter();
    const issued = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      actorId: "admin-1",
      name: "fallback-key",
      scopes: ["contracts:read", "sdk:generate"],
    });
    const issuedData = issued.data as {
      grant: ApiKeyGrantRecord;
      apiKey: string;
    };

    adapter.setUpstreamAvailable(false);

    const degradedContracts = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "export_contracts",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
    });
    expect(degradedContracts.ok).toBe(true);
    expect(degradedContracts.degraded).toBe(true);
    expect(degradedContracts.code).toBe("CONTRACTS_SERVED_DEGRADED");

    const degradedAuth = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "verify_auth",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      apiKey: issuedData.apiKey,
      requiredScope: "contracts:read",
    });
    expect(degradedAuth.ok).toBe(true);
    expect(degradedAuth.degraded).toBe(true);
    expect(degradedAuth.code).toBe("API_KEY_VERIFIED_DEGRADED");

    const pausedIssuance = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
      actorId: "admin-1",
      name: "should-pause",
      scopes: ["contracts:read"],
    });
    expect(pausedIssuance.ok).toBe(false);
    expect(pausedIssuance.status).toBe(503);
    expect(pausedIssuance.degraded).toBe(true);
  });

  it("emits [SES-3] CloudEvents with exact event type and envelope fields", () => {
    const capturedTypes: string[] = [];
    const adapter = createFrozenSdkAdapter({
      onEvent: (event) => {
        capturedTypes.push(event.type);
      },
    });

    const result = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "export_contracts",
      tenantId: "tenant-alpha",
      actorTenantId: "tenant-alpha",
    });

    expect(result.ok).toBe(true);
    expect(result.eventId).toBeDefined();
    const events = adapter.getEmittedEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.specversion).toBe("1.0");
    expect(events[0]?.type).toBe(FROZEN_SDK_EVENT_TYPE);
    expect(events[0]?.source).toBe(FROZEN_SDK_ROUTE);
    expect(capturedTypes).toEqual([FROZEN_SDK_EVENT_TYPE]);
  });

  it("meets < 15ms SLA for API gateway auth + schema validation overhead", () => {
    const adapter = createFrozenSdkAdapter();
    const issued = adapter.execute({
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "issue_grant",
      tenantId: "tenant-sla",
      actorTenantId: "tenant-sla",
      actorId: "bench-user",
      name: "sla-key",
      scopes: ["gateway:invoke", "contracts:read"],
    });
    const issuedData = issued.data as {
      grant: ApiKeyGrantRecord;
      apiKey: string;
    };

    const iterations = 100;
    const durations: number[] = [];

    for (let index = 0; index < iterations; index += 1) {
      const start = performance.now();
      const response = adapter.execute({
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "verify_auth",
        tenantId: "tenant-sla",
        actorTenantId: "tenant-sla",
        apiKey: issuedData.apiKey,
        requiredScope: "gateway:invoke",
      });
      const elapsed = performance.now() - start;
      expect(response.ok).toBe(true);
      durations.push(elapsed);
    }

    const sorted = [...durations].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    const avg =
      durations.reduce((acc, value) => acc + value, 0) / durations.length;

    expect(avg).toBeLessThan(15);
    expect(p95).toBeLessThan(15);
  });

  it("satisfies Remix loader and action route contract", async () => {
    const getContractsReq = new Request(
      `https://studio.local${FROZEN_SDK_ROUTE}?tenantId=tenant-route`,
      {
        method: "GET",
        headers: { "x-tenant-id": "tenant-route" },
      }
    );
    const getContractsRes = await loader({ request: getContractsReq });
    expect(getContractsRes.status).toBe(200);
    const contractsBody =
      (await getContractsRes.json()) as AdapterResponse<FrozenV1ContractsBundle>;
    expect(contractsBody.ok).toBe(true);
    expect(contractsBody.data?.version).toBe(FROZEN_CONTRACT_VERSION);

    const getSdkReq = new Request(
      `https://studio.local${FROZEN_SDK_ROUTE}?view=sdk&language=go`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-route",
          "x-simulate-upstream-outage": "true",
        },
      }
    );
    const getSdkRes = await loader({ request: getSdkReq });
    expect(getSdkRes.status).toBe(200);
    expect(getSdkRes.headers.get("x-degraded-mode")).toBe("true");
    const sdkBody =
      (await getSdkRes.json()) as AdapterResponse<GeneratedTypedSdk>;
    expect(sdkBody.degraded).toBe(true);
    expect(sdkBody.data?.language).toBe("go");

    const issueReq = new Request(`https://studio.local${FROZEN_SDK_ROUTE}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-route",
        "idempotency-key": "route-idem-1",
      },
      body: JSON.stringify({
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "issue_grant",
        tenantId: "tenant-route",
        actorId: "route-admin",
        name: "route-key",
        scopes: ["contracts:read"],
      }),
    });
    const issueRes = await action({ request: issueReq });
    expect(issueRes.status).toBe(201);

    const replayReq = new Request(`https://studio.local${FROZEN_SDK_ROUTE}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-route",
        "idempotency-key": "route-idem-1",
      },
      body: JSON.stringify({
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "issue_grant",
        tenantId: "tenant-route",
        actorId: "route-admin",
        name: "route-key",
        scopes: ["contracts:read"],
      }),
    });
    const replayRes = await action({ request: replayReq });
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");

    const badMethodReq = new Request(
      `https://studio.local${FROZEN_SDK_ROUTE}`,
      {
        method: "DELETE",
      }
    );
    const badMethodRes = await action({ request: badMethodReq });
    expect(badMethodRes.status).toBe(405);
  });
});

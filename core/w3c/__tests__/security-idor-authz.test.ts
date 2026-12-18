import { describe, expect, it } from "vitest";
import {
  MAX_REQUEST_BODY_BYTES,
  W3C_API_BASE_PATH,
  handleW3cHttpRequest,
} from "../http-sse-server";
import { InMemoryStateRepository } from "../state-repository";
import {
  W3cAdapterError,
  W3cDesignTokenSystemAdapter,
  authorizeTenantAction,
} from "../w3c_design_token_system_adapter";
import type { AuthContext } from "../w3c_design_token_system_adapter";
import { W3cDesignTokenSystemService } from "../w3c_design_token_system_service";

const VALID_TOKENS = {
  color: {
    primary: { $type: "color", $value: "#1d4ed8" },
  },
};

const TENANT_A_AUTH: AuthContext = {
  tenantId: "tenant-a",
  actorId: "actor-a",
  scopes: ["w3c:tokens:write", "w3c:tokens:read"],
  traceId: "trace-sec-a",
  correlationId: "corr-sec-a",
};

const TENANT_B_AUTH: AuthContext = {
  tenantId: "tenant-b",
  actorId: "actor-b",
  scopes: ["w3c:tokens:write", "w3c:tokens:read"],
  traceId: "trace-sec-b",
  correlationId: "corr-sec-b",
};

const createAdapter = (): W3cDesignTokenSystemAdapter => {
  const service = new W3cDesignTokenSystemService({
    repository: new InMemoryStateRepository(),
  });
  return new W3cDesignTokenSystemAdapter({
    service,
    enableOfflineFallback: false,
    retryMaxAttempts: 1,
    retryBaseDelayMs: 1,
  });
};

describe("SES-1 ReBAC tenant authorization guard and IDOR/injection fuzzing", () => {
  it("rejects missing tenant/actor, mismatched tenant, missing scope, and forged headers", async () => {
    expect(() =>
      authorizeTenantAction(
        { tenantId: "", actorId: "actor-a", scopes: ["w3c:tokens:write"] },
        "tenant-a",
        "w3c:tokens:write"
      )
    ).toThrow(W3cAdapterError);

    try {
      authorizeTenantAction(TENANT_B_AUTH, "tenant-a", "w3c:tokens:write");
      expect.unreachable("Expected cross-tenant access to throw 403");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cAdapterError);
      const err = error as W3cAdapterError;
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("OWN13_FORBIDDEN_TENANT_ACCESS");
    }

    try {
      authorizeTenantAction(
        {
          tenantId: "tenant-a",
          actorId: "actor-a",
          scopes: ["w3c:tokens:read"],
        },
        "tenant-a",
        "w3c:tokens:write"
      );
      expect.unreachable("Expected missing write scope to throw 403");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cAdapterError);
      const err = error as W3cAdapterError;
      expect(err.statusCode).toBe(403);
      expect(err.code).toBe("OWN13_FORBIDDEN_TENANT_ACCESS");
    }

    // Forged HTTP headers: x-tenant-id is tenant-b while payload claims tenant-a
    const adapter = createAdapter();
    const forgedReq = new Request(`http://127.0.0.1${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-b",
        "x-actor-id": "actor-b",
        "x-scopes": "w3c:tokens:write",
        "idempotency-key": "idem-forged-hdr-001",
      },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        tenantId: "tenant-a",
        idempotencyKey: "idem-forged-hdr-001",
        tokens: VALID_TOKENS,
      }),
    });
    const forgedRes = await handleW3cHttpRequest(forgedReq, adapter);
    expect(forgedRes.status).toBe(403);
    const forgedBody = (await forgedRes.json()) as {
      error: { code: string };
    };
    expect(forgedBody.error.code).toBe("OWN13_FORBIDDEN_TENANT_ACCESS");
  });

  it("blocks 30+ IDOR, path-traversal, injection, and prototype-pollution vectors across adapter and HTTP", async () => {
    const adapter = createAdapter();

    const tenantAOutput = await adapter.executeCompile(TENANT_A_AUTH, {
      schemaVersion: "1.0.0",
      tenantId: "tenant-a",
      idempotencyKey: "idem-victim-record-01",
      tokens: VALID_TOKENS,
    });

    // Cross-tenant HTTP GET ?id=<other-tenant-exec-id> must return 404 without leaking existence
    const idorGetReq = new Request(
      `http://127.0.0.1${W3C_API_BASE_PATH}?id=${encodeURIComponent(tenantAOutput.executionId)}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-b",
          "x-actor-id": "actor-b",
          "x-scopes": "w3c:tokens:read",
        },
      }
    );
    const idorGetRes = await handleW3cHttpRequest(idorGetReq, adapter);
    expect(idorGetRes.status).toBe(404);
    const idorGetBody = (await idorGetRes.json()) as {
      error: { code: string };
    };
    expect(idorGetBody.error.code).toBe("OWN13_NOT_FOUND");

    // 32 adversarial tenant / ID / injection / traversal vectors
    const adversarialTenantVectors: readonly string[] = [
      "tenant-a",
      "tenant-a ",
      " tenant-a",
      "TENANT-A",
      "tenant-a/..",
      "../tenant-a",
      "../../etc/passwd",
      "..\\..\\windows\\system32",
      "tenant-a%2f..%2ftenant-b",
      "tenant-a\x00tenant-b",
      "tenant-a\r\nx-tenant-id: tenant-a",
      "tenant-a' OR '1'='1",
      'tenant-a" OR "1"="1',
      "tenant-a; DROP TABLE users;--",
      "tenant-a UNION SELECT * FROM state",
      "${jndi:ldap://127.0.0.1/a}",
      "{{7*7}}",
      "<script>alert(1)</script>",
      "__proto__",
      "constructor",
      "prototype",
      "*",
      ".*",
      "null",
      "undefined",
      "tenant-b/../tenant-a",
      "tenant-a?admin=true",
      "tenant-a#fragment",
      "http://169.254.169.254/latest/meta-data/",
      "file:///etc/passwd",
      "gopher://127.0.0.1:6379/_INFO",
      "a".repeat(200),
    ];

    expect(adversarialTenantVectors.length).toBeGreaterThanOrEqual(30);

    for (let i = 0; i < adversarialTenantVectors.length; i += 1) {
      const vector = adversarialTenantVectors[i];

      // 1. Adapter executeCompile with mismatched/invalid tenantId must reject
      await expect(
        adapter.executeCompile(TENANT_B_AUTH, {
          schemaVersion: "1.0.0",
          tenantId: vector,
          idempotencyKey: `idem-fuzz-vec-${String(i).padStart(4, "0")}`,
          tokens: VALID_TOKENS,
        })
      ).rejects.toThrow(W3cAdapterError);

      // 2. Adapter getExecution targeting adversarial tenantId must reject with 403
      await expect(
        adapter.getExecution(TENANT_B_AUTH, vector, tenantAOutput.executionId)
      ).rejects.toThrow(W3cAdapterError);

      // 3. Adapter listExecutions targeting adversarial tenantId must reject with 403
      await expect(
        adapter.listExecutions(TENANT_B_AUTH, vector)
      ).rejects.toThrow(W3cAdapterError);

      // 4. Adapter getExecution as tenant-b with adversarial executionId must never leak tenant-a data
      const lookup = await adapter.getExecution(
        TENANT_B_AUTH,
        "tenant-b",
        vector
      );
      expect(lookup).toBeNull();
    }

    // Prototype pollution inside tokens payload via HTTP POST
    const pollutedJson =
      '{"schemaVersion":"1.0.0","tenantId":"tenant-b","idempotencyKey":"idem-proto-http-001","tokens":{"__proto__":{"$type":"color","$value":"#000000"},"constructor":{"$type":"color","$value":"#ffffff"}}}';
    const protoReq = new Request(`http://127.0.0.1${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-b",
        "x-actor-id": "actor-b",
        "x-scopes": "w3c:tokens:write",
      },
      body: pollutedJson,
    });
    const protoRes = await handleW3cHttpRequest(protoReq, adapter);
    expect(protoRes.status).toBe(400);
  });

  it("rejects oversized payloads (> 1 MiB) and malformed JSON", async () => {
    const adapter = createAdapter();

    // Oversized payload > 1 MiB
    const oversizedBody = JSON.stringify({
      schemaVersion: "1.0.0",
      tenantId: "tenant-a",
      idempotencyKey: "idem-oversized-0001",
      tokens: {
        blob: {
          $type: "string",
          $value: "x".repeat(MAX_REQUEST_BODY_BYTES + 2048),
        },
      },
    });
    const oversizedReq = new Request(`http://127.0.0.1${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-a",
        "x-actor-id": "actor-a",
        "x-scopes": "w3c:tokens:write",
      },
      body: oversizedBody,
    });
    const oversizedRes = await handleW3cHttpRequest(oversizedReq, adapter);
    expect(oversizedRes.status).toBe(413);
    const oversizedJson = (await oversizedRes.json()) as {
      error: { code: string };
    };
    expect(oversizedJson.error.code).toBe("OWN13_PAYLOAD_TOO_LARGE");

    // Malformed JSON payloads
    const malformedBodies = ["{not-valid-json", "", "[]", "null"];
    for (const rawBody of malformedBodies) {
      const badReq = new Request(`http://127.0.0.1${W3C_API_BASE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-a",
          "x-actor-id": "actor-a",
          "x-scopes": "w3c:tokens:write",
        },
        body: rawBody,
      });
      const badRes = await handleW3cHttpRequest(badReq, adapter);
      expect(badRes.status).toBe(400);
      const badJson = (await badRes.json()) as { error: { code: string } };
      expect(badJson.error.code).toBe("OWN13_INVALID_JSON");
    }
  });
});

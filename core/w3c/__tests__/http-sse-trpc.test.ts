import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createW3cDesignTokenClient } from "../client-sdk";
import {
  W3C_API_BASE_PATH,
  W3C_HEALTH_PATH,
  createW3cHttpServer,
} from "../http-sse-server";
import { InMemoryStateRepository } from "../state-repository";
import { createW3cTrpcProcedures } from "../trpc-bridge";
import {
  W3cAdapterError,
  W3cDesignTokenSystemAdapter,
} from "../w3c_design_token_system_adapter";
import type {
  AuthContext,
  W3cTelemetryEvent,
} from "../w3c_design_token_system_adapter";
import { W3C_EVENT_TYPE } from "../w3c_design_token_system_schema";
import { W3cDesignTokenSystemService } from "../w3c_design_token_system_service";

const SAMPLE_TOKENS = {
  color: {
    brand: { $type: "color", $value: "#2563eb" },
    cta: { $type: "color", $value: "{color.brand}" },
  },
  space: {
    md: { $type: "dimension", $value: "16px" },
  },
};

const listenEphemeral = async (
  server: Server
): Promise<{ baseUrl: string; close: () => Promise<void> }> => {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${String(address.port)}`;

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  };

  return { baseUrl, close };
};

describe("HTTP/SSE server, client SDK streaming, tRPC bridge, and SES-3 feature flag", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0, closers.length)) {
      await close();
    }
  });

  it("handles POST JSON compile with Idempotency-Key deduplication, X-Audit-Checksum, GET tenant isolation, and health", async () => {
    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({ service });
    const server = createW3cHttpServer(adapter);
    const { baseUrl, close } = await listenEphemeral(server);
    closers.push(close);

    const traceId = "trace-http-0001";
    const correlationId = "corr-http-0001";
    const idempotencyKey = "idem-http-json-0001";

    const firstRes = await fetch(`${baseUrl}${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-tenant-id": "tenant-http-a",
        "x-actor-id": "actor-http-a",
        "x-scopes": "w3c:tokens:write,w3c:tokens:read",
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        tokens: SAMPLE_TOKENS,
      }),
    });

    expect(firstRes.status).toBe(201);
    expect(firstRes.headers.get("x-trace-id")).toBe(traceId);
    expect(firstRes.headers.get("x-correlation-id")).toBe(correlationId);
    expect(firstRes.headers.get("x-idempotency-deduplicated")).toBe("false");

    const firstChecksum = firstRes.headers.get("x-audit-checksum");
    expect(firstChecksum).toMatch(/^[a-f0-9]{64}$/);

    const firstBody = (await firstRes.json()) as {
      executionId: string;
      auditChecksum: string;
      deduplicated: boolean;
    };
    expect(firstBody.auditChecksum).toBe(firstChecksum);
    expect(firstBody.deduplicated).toBe(false);

    // Second POST with identical Idempotency-Key -> deduplicated 200
    const secondRes = await fetch(`${baseUrl}${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json",
        "x-tenant-id": "tenant-http-a",
        "x-actor-id": "actor-http-a",
        "x-scopes": "w3c:tokens:write,w3c:tokens:read",
        "idempotency-key": idempotencyKey,
      },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        tokens: SAMPLE_TOKENS,
      }),
    });

    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get("x-idempotency-deduplicated")).toBe("true");
    expect(secondRes.headers.get("x-audit-checksum")).toBe(firstChecksum);
    const secondBody = (await secondRes.json()) as {
      executionId: string;
      auditChecksum: string;
      deduplicated: boolean;
    };
    expect(secondBody.executionId).toBe(firstBody.executionId);
    expect(secondBody.deduplicated).toBe(true);

    // Same-tenant GET ?id=... -> 200
    const sameTenantGet = await fetch(
      `${baseUrl}${W3C_API_BASE_PATH}?id=${encodeURIComponent(firstBody.executionId)}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-http-a",
          "x-actor-id": "actor-http-a",
          "x-scopes": "w3c:tokens:read",
        },
      }
    );
    expect(sameTenantGet.status).toBe(200);

    // Cross-tenant GET ?id=... -> 404
    const crossTenantGet = await fetch(
      `${baseUrl}${W3C_API_BASE_PATH}?id=${encodeURIComponent(firstBody.executionId)}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-http-b",
          "x-actor-id": "actor-http-b",
          "x-scopes": "w3c:tokens:read",
        },
      }
    );
    expect(crossTenantGet.status).toBe(404);

    // Health endpoint -> 200
    const healthRes = await fetch(`${baseUrl}${W3C_HEALTH_PATH}`);
    expect(healthRes.status).toBe(200);
    const healthBody = (await healthRes.json()) as {
      status: string;
      owner: string;
      feature: string;
    };
    expect(healthBody.status).toBe("ok");
    expect(healthBody.owner).toBe("OWN-13");
    expect(healthBody.feature).toBe("R05-F01");
  });

  it("streams real SSE frames via POST Accept: text/event-stream parsed by createW3cDesignTokenClient().compileStream()", async () => {
    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({ service });
    const server = createW3cHttpServer(adapter);
    const { baseUrl, close } = await listenEphemeral(server);
    closers.push(close);

    const client = createW3cDesignTokenClient({
      baseUrl,
      tenantId: "tenant-sse",
      actorId: "actor-sse",
      scopes: ["w3c:tokens:write", "w3c:tokens:read"],
    });

    const receivedEvents: W3cTelemetryEvent[] = [];
    const output = await client.compileStream(
      {
        idempotencyKey: "idem-sse-stream-0001",
        tokens: SAMPLE_TOKENS,
        traceId: "trace-sse-01",
        correlationId: "corr-sse-01",
      },
      (event) => {
        receivedEvents.push(event);
      }
    );

    expect(output.tenantId).toBe("tenant-sse");
    expect(output.status).toBe("COMPLETED");
    expect(output.auditChecksum).toMatch(/^[a-f0-9]{64}$/);
    expect(receivedEvents.length).toBeGreaterThan(0);
    expect(receivedEvents.some((e) => e.type === W3C_EVENT_TYPE)).toBe(true);
    expect(receivedEvents.some((e) => e.traceId === "trace-sse-01")).toBe(true);
    expect(receivedEvents.some((e) => e.correlationId === "corr-sse-01")).toBe(
      true
    );
  });

  it("exposes internal tRPC procedures (compile, getExecution, listExecutions, health) per AGENTS.md", async () => {
    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({ service });
    const trpc = createW3cTrpcProcedures(adapter);

    const auth: AuthContext = {
      tenantId: "tenant-trpc",
      actorId: "actor-trpc",
      scopes: ["w3c:tokens:write", "w3c:tokens:read"],
      traceId: "trace-trpc-01",
      correlationId: "corr-trpc-01",
    };

    const compiled = await trpc.compile(auth, {
      schemaVersion: "1.0.0",
      tenantId: "tenant-trpc",
      idempotencyKey: "idem-trpc-proc-0001",
      tokens: SAMPLE_TOKENS,
    });
    expect(compiled.status).toBe("COMPLETED");

    const fetched = await trpc.getExecution(auth, {
      tenantId: "tenant-trpc",
      executionId: compiled.executionId,
    });
    expect(fetched).not.toBeNull();

    const listed = await trpc.listExecutions(auth, {
      tenantId: "tenant-trpc",
      limit: 10,
    });
    expect(listed.length).toBe(1);

    const health = trpc.health();
    expect(health.status).toBe("ok");
    expect(health.owner).toBe("OWN-13");
    expect(health.feature).toBe("R05-F01");
  });

  it("enforces SES-3 feature flag disabled behavior (503 OWN13_FEATURE_DISABLED) with trace propagation", async () => {
    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({
      service,
      isFeatureEnabled: () => false,
    });
    const server = createW3cHttpServer(adapter);
    const { baseUrl, close } = await listenEphemeral(server);
    closers.push(close);

    const traceId = "trace-flag-off-01";
    const correlationId = "corr-flag-off-01";

    // Direct adapter check
    try {
      await adapter.executeCompile(
        {
          tenantId: "tenant-flag",
          actorId: "actor-flag",
          scopes: ["w3c:tokens:write"],
          traceId,
          correlationId,
        },
        {
          schemaVersion: "1.0.0",
          tenantId: "tenant-flag",
          idempotencyKey: "idem-flag-off-0001",
          tokens: SAMPLE_TOKENS,
        }
      );
      expect.unreachable("Expected feature flag disabled to throw 503");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cAdapterError);
      const err = error as W3cAdapterError;
      expect(err.statusCode).toBe(503);
      expect(err.code).toBe("OWN13_FEATURE_DISABLED");
      expect(err.traceId).toBe(traceId);
      expect(err.correlationId).toBe(correlationId);
    }

    // HTTP check
    const res = await fetch(`${baseUrl}${W3C_API_BASE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-flag",
        "x-actor-id": "actor-flag",
        "x-scopes": "w3c:tokens:write",
        "x-trace-id": traceId,
        "x-correlation-id": correlationId,
        "idempotency-key": "idem-flag-off-0002",
      },
      body: JSON.stringify({
        schemaVersion: "1.0.0",
        tokens: SAMPLE_TOKENS,
      }),
    });

    expect(res.status).toBe(503);
    expect(res.headers.get("x-trace-id")).toBe(traceId);
    expect(res.headers.get("x-correlation-id")).toBe(correlationId);
    const body = (await res.json()) as {
      error: { code: string; traceId: string; correlationId: string };
    };
    expect(body.error.code).toBe("OWN13_FEATURE_DISABLED");
    expect(body.error.traceId).toBe(traceId);
    expect(body.error.correlationId).toBe(correlationId);
  });
});

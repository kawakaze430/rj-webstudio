import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CIRCUIT_BREAKER_STATES,
  EXPORTER_ERROR_CODES,
  EmbeddableMicroFrontendExporterService,
  ExporterDomainError,
  R05_F08_METADATA,
  createEmbeddableExporterAdapter,
  handleEmbeddableExporterHttpRequest,
  validateIsolateExportSpec,
  type EmbeddableExportResult,
  type ExporterErrorEnvelope,
  type IsolateExportSpec,
  type StructuredLogEntry,
  type TelemetryEvent,
} from "../index";

const ENDPOINT_URL =
  "https://builder.rj-webstudio.local/api/v2/rj_webstudio/embeddable-micro-frontend-exporter";

const createValidSpecPayload = (
  overrides: Partial<IsolateExportSpec> = {}
): IsolateExportSpec => {
  return {
    tenantId: "tenant-alpha",
    projectId: "proj-hero-01",
    componentName: "PricingCard",
    customElementTag: "rj-pricing-card",
    runtime: "v8-isolate",
    exportFormat: "dual",
    shadowDomMode: "open",
    abiLens: {
      abiVersion: "1.0.0",
      sourceContract: "contracts.design.tokens.dtcg.v1",
      targetContract: "contracts.ast.tagger.v1",
      strictMode: true,
    },
    capabilities: [
      { capability: "dom.shadow-root", scope: "write", maxInvocations: 10 },
      { capability: "tokens.dtcg.read", scope: "read", maxInvocations: 50 },
      { capability: "ast.tagger.read", scope: "read", maxInvocations: 50 },
    ],
    quotaLimits: {
      maxCpuMs: 50,
      maxMemoryMb: 64,
      quotaCheckWindowMs: 5,
    },
    designTokens: {
      "color.surface.primary": {
        $value: "#0f172a",
        $type: "color",
      },
      "spacing.card.padding": {
        $value: "24px",
        $type: "dimension",
      },
    },
    astNodes: [
      {
        id: "node-root",
        tag: "section",
        contractTag: "contracts.ast.tagger.v1:container",
        props: { elevation: 2, interactive: true },
        textContent: "Enterprise Plan",
      },
    ],
    ...overrides,
  };
};

const createJsonPostRequest = (
  body: unknown,
  headers: Record<string, string> = {},
  query = ""
): Request => {
  return new Request(`${ENDPOINT_URL}${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-tenant-id": "tenant-alpha",
      "x-actor-id": "user-01",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
};

describe("R05-F08 Embeddable Micro-Frontend Exporter", () => {
  describe("FR01: Tenant isolation, Idempotency-Key deduplication, and concurrent race", () => {
    it("deduplicates repeated requests and coalesces concurrent in-flight requests per tenant", async () => {
      let hookExecutions = 0;
      const service = new EmbeddableMicroFrontendExporterService({
        hookExecutor: async () => {
          hookExecutions += 1;
          await new Promise((resolve) => {
            setTimeout(resolve, 10);
          });
          return { cpuMs: 1.2, memoryMb: 8 };
        },
      });
      const adapter = createEmbeddableExporterAdapter({ service });
      const specA = createValidSpecPayload({ tenantId: "tenant-alpha" });
      const specB = createValidSpecPayload({ tenantId: "tenant-beta" });

      const [resA1, resA2, resA3, resB1] = await Promise.all([
        handleEmbeddableExporterHttpRequest(
          createJsonPostRequest(specA, {
            "x-tenant-id": "tenant-alpha",
            "idempotency-key": "idem-shared-key",
          }),
          adapter
        ),
        handleEmbeddableExporterHttpRequest(
          createJsonPostRequest(specA, {
            "x-tenant-id": "tenant-alpha",
            "idempotency-key": "idem-shared-key",
          }),
          adapter
        ),
        handleEmbeddableExporterHttpRequest(
          createJsonPostRequest(specA, {
            "x-tenant-id": "tenant-alpha",
            "idempotency-key": "idem-shared-key",
          }),
          adapter
        ),
        handleEmbeddableExporterHttpRequest(
          createJsonPostRequest(specB, {
            "x-tenant-id": "tenant-beta",
            "idempotency-key": "idem-shared-key",
          }),
          adapter
        ),
      ]);

      const bodyA1 = (await resA1.json()) as EmbeddableExportResult;
      const bodyA2 = (await resA2.json()) as EmbeddableExportResult;
      const bodyA3 = (await resA3.json()) as EmbeddableExportResult;
      const bodyB1 = (await resB1.json()) as EmbeddableExportResult;

      // 4 lifecycle hooks for tenant-alpha + 4 lifecycle hooks for tenant-beta = 8 total
      expect(hookExecutions).toBe(8);
      expect(bodyA1.record.id).toBe(bodyA2.record.id);
      expect(bodyA1.record.id).toBe(bodyA3.record.id);
      expect(bodyA1.record.tenant_id).toBe("tenant-alpha");
      expect(bodyB1.record.tenant_id).toBe("tenant-beta");
      expect(bodyB1.record.id).not.toBe(bodyA1.record.id);

      const replayRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(specA, {
          "x-tenant-id": "tenant-alpha",
          "idempotency-key": "idem-shared-key",
        }),
        adapter
      );
      expect(replayRes.status).toBe(200);
      const replayBody = (await replayRes.json()) as EmbeddableExportResult;
      expect(replayBody.idempotentReplay).toBe(true);
      expect(replayBody.record.id).toBe(bodyA1.record.id);
      expect(hookExecutions).toBe(8);
    });
  });

  describe("FR02: REST + SSE streaming API", () => {
    it("exports deterministic Web Component & ESM bundle over REST and streams lifecycle frames over SSE", async () => {
      const adapter = createEmbeddableExporterAdapter();
      const spec = createValidSpecPayload();

      const sseRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          spec,
          {
            accept: "text/event-stream",
            "idempotency-key": "idem-sse-01",
            "x-trace-id": "trace-sse-001",
            "x-correlation-id": "corr-sse-001",
          },
          "?stream=1"
        ),
        adapter
      );

      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      expect(sseRes.headers.get("x-trace-id")).toBe("trace-sse-001");
      expect(sseRes.headers.get("x-correlation-id")).toBe("corr-sse-001");

      const sseText = await sseRes.text();
      expect(sseText).toContain("event: lifecycle");
      expect(sseText).toContain('"hook":"init"');
      expect(sseText).toContain('"hook":"mount"');
      expect(sseText).toContain('"hook":"render"');
      expect(sseText).toContain('"hook":"unmount"');
      expect(sseText).toContain("event: manifest");
      expect(sseText).toContain("event: complete");

      const getListRes = await handleEmbeddableExporterHttpRequest(
        new Request(`${ENDPOINT_URL}?stream=1`, {
          method: "GET",
          headers: { "x-tenant-id": "tenant-alpha" },
        }),
        adapter
      );
      expect(getListRes.status).toBe(200);
      expect(getListRes.headers.get("content-type")).toContain(
        "text/event-stream"
      );
      const snapshotText = await getListRes.text();
      expect(snapshotText).toContain("event: snapshot");
      expect(snapshotText).toContain("event: complete");
    });
  });

  describe("FR03: SHA-256 checksum chain & <500ms deterministic offline fallback", () => {
    it("verifies chained SHA-256 audit checksums across state transitions", async () => {
      const adapter = createEmbeddableExporterAdapter();
      const spec = createValidSpecPayload();

      const postRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(spec, { "idempotency-key": "idem-chain-01" }),
        adapter
      );
      expect(postRes.status).toBe(201);
      const created = (await postRes.json()) as EmbeddableExportResult;
      expect(created.record.audit_checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(created.record.status).toBe("EXPORTED");

      const getRes = await handleEmbeddableExporterHttpRequest(
        new Request(
          `${ENDPOINT_URL}?id=${encodeURIComponent(created.record.id)}&verifyChecksum=1`,
          {
            method: "GET",
            headers: { "x-tenant-id": "tenant-alpha" },
          }
        ),
        adapter
      );
      expect(getRes.status).toBe(200);
      const fetched = (await getRes.json()) as {
        readonly record: EmbeddableExportResult["record"];
        readonly checksumVerification: {
          readonly valid: boolean;
          readonly transitionsChecked: number;
        };
      };
      expect(fetched.checksumVerification.valid).toBe(true);
      expect(fetched.checksumVerification.transitionsChecked).toBe(3);
    });

    it("produces deterministic offline fallback in < 500ms", () => {
      const service = new EmbeddableMicroFrontendExporterService();
      const spec = createValidSpecPayload();
      const start = performance.now();
      const fallback1 = service.exportOfflineFallback(spec, {
        idempotencyKey: "idem-offline-1",
        traceId: "trace-1",
        correlationId: "corr-1",
      });
      const elapsedMs = performance.now() - start;

      const fallback2 = service.exportOfflineFallback(spec, {
        idempotencyKey: "idem-offline-2",
        traceId: "trace-2",
        correlationId: "corr-2",
      });

      expect(elapsedMs).toBeLessThan(R05_F08_METADATA.sla.maxOfflineFallbackMs);
      expect(fallback1.degraded).toBe(true);
      expect(fallback1.manifest.offlineFallback).toBe(true);
      expect(fallback1.record.status).toBe("FALLBACK_EXPORTED");
      expect(fallback1.manifest.contentHash).toBe(
        fallback2.manifest.contentHash
      );
      expect(
        service.verifyStateChecksumChain("tenant-alpha", fallback1.record.id)
          .valid
      ).toBe(true);
    });
  });

  describe("Isolate SLAs: cold-start <20ms, CPU/RAM quota enforcement <=5ms, and crash quarantine", () => {
    it("meets < 20ms isolate cold-start SLA and <= 5ms quota check SLA", async () => {
      const service = new EmbeddableMicroFrontendExporterService();
      const spec = createValidSpecPayload();
      const result = await service.executeExport(spec, {
        idempotencyKey: "idem-sla-01",
        traceId: "trace-sla",
        correlationId: "corr-sla",
      });

      expect(result.coldStartMs).toBeLessThan(
        R05_F08_METADATA.sla.maxColdStartMs
      );
      expect(result.maxQuotaCheckMs).toBeLessThanOrEqual(
        R05_F08_METADATA.sla.maxQuotaCheckMs
      );
      expect(result.lifecycleTrace).toHaveLength(4);
      expect(result.quarantined).toBe(false);
    });

    it("enforces CPU and RAM hard quotas within 5ms", async () => {
      const cpuViolatingService = new EmbeddableMicroFrontendExporterService({
        hookExecutor: () => ({ cpuMs: 75, memoryMb: 12 }),
      });
      const cpuAdapter = createEmbeddableExporterAdapter({
        service: cpuViolatingService,
      });

      const cpuRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({
            quotaLimits: {
              maxCpuMs: 25,
              maxMemoryMb: 64,
              quotaCheckWindowMs: 5,
            },
          })
        ),
        cpuAdapter
      );
      expect(cpuRes.status).toBe(429);
      const cpuError = (await cpuRes.json()) as ExporterErrorEnvelope;
      expect(cpuError.error.code).toBe(EXPORTER_ERROR_CODES.QUOTA_EXCEEDED);
      expect(Number(cpuError.error.details?.quotaCheckMs)).toBeLessThanOrEqual(
        5
      );

      const ramViolatingService = new EmbeddableMicroFrontendExporterService({
        hookExecutor: () => ({ cpuMs: 2, memoryMb: 128 }),
      });
      const ramAdapter = createEmbeddableExporterAdapter({
        service: ramViolatingService,
      });

      const ramRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({
            quotaLimits: {
              maxCpuMs: 50,
              maxMemoryMb: 32,
              quotaCheckWindowMs: 5,
            },
          })
        ),
        ramAdapter
      );
      expect(ramRes.status).toBe(429);
      const ramError = (await ramRes.json()) as ExporterErrorEnvelope;
      expect(ramError.error.code).toBe(EXPORTER_ERROR_CODES.QUOTA_EXCEEDED);
      expect(Number(ramError.error.details?.quotaCheckMs)).toBeLessThanOrEqual(
        5
      );
    });

    it("quarantines isolate faults with zero host-process crash propagation", async () => {
      const faultingService = new EmbeddableMicroFrontendExporterService({
        hookExecutor: (ctx) => {
          if (ctx.spec.tenantId === "tenant-alpha" && ctx.hook === "render") {
            throw new Error("WASM trap: unreachable instruction");
          }
          return { cpuMs: 1, memoryMb: 6 };
        },
      });
      const adapter = createEmbeddableExporterAdapter({
        service: faultingService,
      });

      const faultRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({ tenantId: "tenant-alpha" }),
          {
            "x-tenant-id": "tenant-alpha",
            "idempotency-key": "idem-fault-01",
          }
        ),
        adapter
      );
      expect(faultRes.status).toBe(201);
      const faultBody = (await faultRes.json()) as EmbeddableExportResult;
      expect(faultBody.quarantined).toBe(true);
      expect(faultBody.record.status).toBe("QUARANTINED");
      expect(faultBody.quarantineReason).toContain("WASM trap");

      // Host process and other tenants remain completely unaffected
      const healthyRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({ tenantId: "tenant-beta" }),
          {
            "x-tenant-id": "tenant-beta",
            "idempotency-key": "idem-healthy-01",
          }
        ),
        adapter
      );
      expect(healthyRes.status).toBe(201);
      const healthyBody = (await healthyRes.json()) as EmbeddableExportResult;
      expect(healthyBody.quarantined).toBe(false);
      expect(healthyBody.record.status).toBe("EXPORTED");
    });
  });

  describe("Security & Validation: capabilities, prototype pollution, payload limit, SES-1 IDOR", () => {
    it("denies unauthorized host capabilities and rejects prototype pollution or >1 MiB payloads", async () => {
      const adapter = createEmbeddableExporterAdapter();

      const badCapRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest({
          ...createValidSpecPayload(),
          capabilities: [
            { capability: "fs.write", scope: "write", maxInvocations: 1 },
          ],
        }),
        adapter
      );
      expect(badCapRes.status).toBe(403);
      const badCapErr = (await badCapRes.json()) as ExporterErrorEnvelope;
      expect(badCapErr.error.code).toBe(EXPORTER_ERROR_CODES.CAPABILITY_DENIED);

      const pollutedJson =
        '{"tenantId":"tenant-alpha","__proto__":{"polluted":true}}';
      const pollutionCheck = validateIsolateExportSpec(
        JSON.parse(pollutedJson),
        pollutedJson
      );
      expect(pollutionCheck.ok).toBe(false);

      const oversizedPayload = "a".repeat(
        R05_F08_METADATA.maxPayloadBytes + 64
      );
      const largeRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(oversizedPayload),
        adapter
      );
      expect(largeRes.status).toBe(413);
      const largeErr = (await largeRes.json()) as ExporterErrorEnvelope;
      expect(largeErr.error.code).toBe(EXPORTER_ERROR_CODES.PAYLOAD_TOO_LARGE);
    });

    it("enforces SES-1 ReBAC tenant guard with 403 on cross-tenant access and 404 on cross-tenant record probe", async () => {
      const adapter = createEmbeddableExporterAdapter();

      // Cross-tenant POST -> 403 OWN13_FORBIDDEN_TENANT_ACCESS
      const crossPost = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({ tenantId: "tenant-beta" }),
          { "x-tenant-id": "tenant-alpha" }
        ),
        adapter
      );
      expect(crossPost.status).toBe(403);
      const crossPostErr = (await crossPost.json()) as ExporterErrorEnvelope;
      expect(crossPostErr.error.code).toBe(
        EXPORTER_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );

      // Tenant Alpha creates a legitimate record
      const createdRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({ tenantId: "tenant-alpha" }),
          { "x-tenant-id": "tenant-alpha", "idempotency-key": "idem-idor-01" }
        ),
        adapter
      );
      const created = (await createdRes.json()) as EmbeddableExportResult;

      // Tenant Beta probes Tenant Alpha's record ID -> 404 OWN13_RECORD_NOT_FOUND
      const idorProbe = await handleEmbeddableExporterHttpRequest(
        new Request(
          `${ENDPOINT_URL}?id=${encodeURIComponent(created.record.id)}`,
          {
            method: "GET",
            headers: { "x-tenant-id": "tenant-beta" },
          }
        ),
        adapter
      );
      expect(idorProbe.status).toBe(404);
      const idorProbeErr = (await idorProbe.json()) as ExporterErrorEnvelope;
      expect(idorProbeErr.error.code).toBe(
        EXPORTER_ERROR_CODES.RECORD_NOT_FOUND
      );

      // Tenant Beta explicitly passes tenantId=tenant-alpha -> 403 OWN13_FORBIDDEN_TENANT_ACCESS
      const explicitCrossGet = await handleEmbeddableExporterHttpRequest(
        new Request(`${ENDPOINT_URL}?tenantId=tenant-alpha`, {
          method: "GET",
          headers: { "x-tenant-id": "tenant-beta" },
        }),
        adapter
      );
      expect(explicitCrossGet.status).toBe(403);
      const explicitCrossErr =
        (await explicitCrossGet.json()) as ExporterErrorEnvelope;
      expect(explicitCrossErr.error.code).toBe(
        EXPORTER_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );
    });
  });

  describe("SES-2 & SES-3: Retries, 5-fail/30s circuit breaker, fallback, telemetry, and feature flags", () => {
    it("retries transient provider errors up to 3 times with jitter before succeeding", async () => {
      let attempts = 0;
      const service = new EmbeddableMicroFrontendExporterService();
      const adapter = createEmbeddableExporterAdapter({
        service,
        maxRetries: 3,
        retryBaseDelayMs: 1,
        randomFn: () => 0.5,
        providerDispatch: async (spec, ctx) => {
          attempts += 1;
          if (attempts < 4) {
            throw new ExporterDomainError(
              EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
              "Transient isolate pool saturation",
              503,
              true
            );
          }
          return service.executeExport(spec, ctx);
        },
      });

      const res = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(createValidSpecPayload(), {
          "idempotency-key": "idem-retry-01",
        }),
        adapter
      );
      expect(res.status).toBe(201);
      expect(attempts).toBe(4);
    });

    it("opens circuit breaker after 5 consecutive failures for 30s, returns OWN13_PROVIDER_UNAVAILABLE, supports fallback, and recovers after 30s", async () => {
      let currentMs = 1_000_000;
      let providerHealthy = false;
      const service = new EmbeddableMicroFrontendExporterService();

      const adapter = createEmbeddableExporterAdapter({
        service,
        maxRetries: 1,
        retryBaseDelayMs: 0,
        circuitBreakerFailureThreshold: 5,
        circuitBreakerResetMs: 30_000,
        nowMs: () => currentMs,
        providerDispatch: async (spec, ctx) => {
          if (!providerHealthy) {
            throw new ExporterDomainError(
              EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE,
              "Isolate cluster unreachable",
              503,
              true
            );
          }
          return service.executeExport(spec, ctx);
        },
      });

      for (let i = 0; i < 5; i += 1) {
        const failRes = await handleEmbeddableExporterHttpRequest(
          createJsonPostRequest(createValidSpecPayload(), {
            "idempotency-key": `idem-cb-fail-${i}`,
          }),
          adapter
        );
        expect(failRes.status).toBe(503);
      }

      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_BREAKER_STATES.OPEN
      );

      // Immediate fail-fast with OWN13_PROVIDER_UNAVAILABLE
      const openRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(createValidSpecPayload(), {
          "idempotency-key": "idem-cb-open",
        }),
        adapter
      );
      expect(openRes.status).toBe(503);
      const openErr = (await openRes.json()) as ExporterErrorEnvelope;
      expect(openErr.error.code).toBe(
        EXPORTER_ERROR_CODES.PROVIDER_UNAVAILABLE
      );

      // With allowOfflineFallback: true, serves <500ms deterministic offline fallback while circuit is OPEN
      const fallbackRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(
          createValidSpecPayload({ allowOfflineFallback: true }),
          { "idempotency-key": "idem-cb-fallback" }
        ),
        adapter
      );
      expect(fallbackRes.status).toBe(201);
      const fallbackBody = (await fallbackRes.json()) as EmbeddableExportResult;
      expect(fallbackBody.degraded).toBe(true);
      expect(fallbackBody.record.status).toBe("FALLBACK_EXPORTED");

      // Advance clock by 30s -> HALF_OPEN -> probe succeeds -> CLOSED
      currentMs += 30_000;
      providerHealthy = true;
      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_BREAKER_STATES.HALF_OPEN
      );

      const recoveredRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(createValidSpecPayload(), {
          "idempotency-key": "idem-cb-recovered",
        }),
        adapter
      );
      expect(recoveredRes.status).toBe(201);
      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_BREAKER_STATES.CLOSED
      );
    });

    it("emits SES-3 telemetry event, structured logs, and enforces feature-flag hook", async () => {
      const telemetryEvents: TelemetryEvent[] = [];
      const logs: StructuredLogEntry[] = [];
      let featureEnabled = true;

      const adapter = createEmbeddableExporterAdapter({
        isFeatureEnabled: () => featureEnabled,
        onTelemetry: (event) => {
          telemetryEvents.push(event);
        },
        onLog: (entry) => {
          logs.push(entry);
        },
      });

      const okRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(createValidSpecPayload(), {
          "idempotency-key": "idem-obs-01",
          "x-trace-id": "trace-obs-99",
          "x-correlation-id": "corr-obs-99",
        }),
        adapter
      );
      expect(okRes.status).toBe(201);
      expect(telemetryEvents).toHaveLength(1);
      expect(telemetryEvents[0]?.type).toBe(R05_F08_METADATA.eventType);
      expect(telemetryEvents[0]?.traceId).toBe("trace-obs-99");
      expect(telemetryEvents[0]?.correlationId).toBe("corr-obs-99");
      expect(logs.length).toBeGreaterThanOrEqual(1);
      expect(logs[0]?.owner).toBe("OWN-13");

      featureEnabled = false;
      const disabledRes = await handleEmbeddableExporterHttpRequest(
        createJsonPostRequest(createValidSpecPayload(), {
          "idempotency-key": "idem-obs-02",
        }),
        adapter
      );
      expect(disabledRes.status).toBe(503);
      const disabledErr = (await disabledRes.json()) as ExporterErrorEnvelope;
      expect(disabledErr.error.code).toBe(
        EXPORTER_ERROR_CODES.FEATURE_DISABLED
      );
    });
  });
});

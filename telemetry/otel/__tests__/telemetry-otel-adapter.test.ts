import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CONTRACT_ID,
  CONTRACT_VERSION,
  EVENT_TYPE_V1,
  OWNER_REPO,
  OWNERSHIP_MODE,
  REUSED_ENTITY_REF,
  RING_BUFFER_CAPACITY,
  ROUTE_PATH,
  SLO_WINDOW_ENTITY_MODEL,
  computeDeterministicTraceScore,
  createR07TelemetryOtelAdapter,
  createTelemetryRingBuffer,
  evaluateAdaptiveSampling,
  handleR07TelemetryRequest,
  validateOwn14TelemetryEvent,
} from "../index";
import type {
  Own14TelemetryEvent,
  RebacAuthContext,
  TelemetryEventEnvelopeV1,
} from "../index";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r07-telemetry-error-usage-metering-hook";

const BASE_TIMESTAMP_MS = 1_760_000_000_000;

const buildEvent = (
  overrides: Partial<Own14TelemetryEvent> = {}
): Own14TelemetryEvent => {
  return {
    tenantId: "tenant-alpha",
    actorId: "actor-01",
    traceId: "trace-0001",
    spanId: "span-0001",
    serviceName: "rj_webstudio_builder",
    operationName: "POST /publish",
    durationMs: 120,
    status: "ok",
    usageUnits: 10,
    costUsd: 0.05,
    idempotencyKey: "idem-0001",
    attributes: {
      region: "ap-south-1",
      tier: "pro",
      cached: false,
    },
    timestampMs: BASE_TIMESTAMP_MS,
    ...overrides,
  };
};

const buildAuth = (
  overrides: Partial<RebacAuthContext> = {}
): RebacAuthContext => {
  return {
    authenticatedTenantId: "tenant-alpha",
    actorId: "actor-01",
    permissions: ["telemetry:ingest", "telemetry:read"],
    ...overrides,
  };
};

describe("R05-F11 R07 Telemetry, Error & Usage Metering Hook (OWN-14)", () => {
  describe("OWN-14 schema validation", () => {
    it("accepts a valid contracts.telemetry.otel.v1 payload", () => {
      const result = validateOwn14TelemetryEvent(buildEvent());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.tenantId).toBe("tenant-alpha");
        expect(result.value.status).toBe("ok");
        expect(result.value.attributes["region"]).toBe("ap-south-1");
      }
    });

    it("rejects non-object payloads and missing or invalid fields", () => {
      const nonObject = validateOwn14TelemetryEvent(null);
      expect(nonObject.ok).toBe(false);

      const invalid = validateOwn14TelemetryEvent({
        tenantId: "",
        actorId: "actor-01",
        traceId: "",
        spanId: "span-1",
        serviceName: "svc",
        operationName: "op",
        durationMs: -5,
        status: "warning",
        usageUnits: Number.NaN,
        costUsd: -1,
        idempotencyKey: "",
        attributes: { nested: { forbidden: true } },
      });

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.errors.length).toBeGreaterThanOrEqual(7);
      }
    });

    it("returns HTTP 400 on invalid OWN-14 payload via HTTP handler", async () => {
      const adapter = createR07TelemetryOtelAdapter();
      const request = new Request(`https://studio.local${ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-01",
        },
        body: JSON.stringify({ tenantId: "tenant-alpha", status: "invalid" }),
      });

      const response = await handleR07TelemetryRequest(request, adapter);
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        error: string;
        contractId: string;
        errors: string[];
      };
      expect(body.error).toBe("OWN14_SCHEMA_VALIDATION_FAILED");
      expect(body.contractId).toBe(CONTRACT_ID);
      expect(body.errors.length).toBeGreaterThan(0);
    });
  });

  describe("Head + tail adaptive sampling", () => {
    it("preserves 100% of error traces regardless of head sample rate", () => {
      for (let index = 0; index < 100; index += 1) {
        const decision = evaluateAdaptiveSampling(
          buildEvent({
            traceId: `error-trace-${index}`,
            status: "error",
            durationMs: 25,
            costUsd: 0.01,
          }),
          { headSampleRate: 0 }
        );
        expect(decision.sampled).toBe(true);
        expect(decision.phase).toBe("tail");
        expect(decision.reason).toBe("error_trace");
        expect(decision.effectiveRate).toBe(1);
      }
    });

    it("preserves 100% of high-latency traces", () => {
      for (let index = 0; index < 50; index += 1) {
        const decision = evaluateAdaptiveSampling(
          buildEvent({
            traceId: `slow-trace-${index}`,
            status: "ok",
            durationMs: 1250,
            costUsd: 0.01,
          }),
          { headSampleRate: 0, highLatencyThresholdMs: 1000 }
        );
        expect(decision.sampled).toBe(true);
        expect(decision.phase).toBe("tail");
        expect(decision.reason).toBe("high_latency");
        expect(decision.effectiveRate).toBe(1);
      }
    });

    it("preserves 100% of cost-anomaly traces", () => {
      for (let index = 0; index < 50; index += 1) {
        const decision = evaluateAdaptiveSampling(
          buildEvent({
            traceId: `cost-trace-${index}`,
            status: "ok",
            durationMs: 40,
            costUsd: 7.5,
          }),
          { headSampleRate: 0, costAnomalyThresholdUsd: 5.0 }
        );
        expect(decision.sampled).toBe(true);
        expect(decision.phase).toBe("tail");
        expect(decision.reason).toBe("cost_anomaly");
        expect(decision.effectiveRate).toBe(1);
      }
    });

    it("deterministically head-samples nominal healthy traces at configured rate", () => {
      const scoreFirst = computeDeterministicTraceScore("trace-stable-42");
      const scoreSecond = computeDeterministicTraceScore("trace-stable-42");
      expect(scoreFirst).toBe(scoreSecond);

      let sampledCount = 0;
      const totalNominal = 1000;
      for (let index = 0; index < totalNominal; index += 1) {
        const decision = evaluateAdaptiveSampling(
          buildEvent({
            traceId: `nominal-trace-${index}`,
            status: "ok",
            durationMs: 80,
            costUsd: 0.02,
          }),
          { headSampleRate: 0.1 }
        );
        expect(decision.phase).toBe("head");
        if (decision.sampled) {
          sampledCount += 1;
          expect(decision.reason).toBe("head_sampled");
        } else {
          expect(decision.reason).toBe("head_dropped");
        }
      }

      expect(sampledCount).toBeGreaterThan(50);
      expect(sampledCount).toBeLessThan(160);
    });
  });

  describe("Non-blocking 1000-event ring buffer", () => {
    it("retains capacity of 1000, overwrites oldest on overflow, and tracks dropped count", () => {
      const ringBuffer =
        createTelemetryRingBuffer<number>(RING_BUFFER_CAPACITY);
      const totalInserted = 1250;

      for (let index = 0; index < totalInserted; index += 1) {
        const pushResult = ringBuffer.push(index);
        if (index < RING_BUFFER_CAPACITY) {
          expect(pushResult.overwritten).toBe(false);
        } else {
          expect(pushResult.overwritten).toBe(true);
        }
      }

      const stats = ringBuffer.stats();
      expect(stats.capacity).toBe(1000);
      expect(stats.size).toBe(1000);
      expect(stats.totalEnqueued).toBe(1250);
      expect(stats.droppedCount).toBe(250);
      expect(stats.utilizationRatio).toBe(1);

      const items = ringBuffer.snapshot();
      expect(items.length).toBe(1000);
      expect(items[0]).toBe(250);
      expect(items[999]).toBe(1249);
    });
  });

  describe("Tenant-scoped rj_webstudio_telemetry_slo_windows_f11 aggregation", () => {
    it("computes error rate, P95/P99 latency, usage units, cost anomaly flag, and sample rate per tenant", async () => {
      const adapter = createR07TelemetryOtelAdapter({
        sampling: {
          headSampleRate: 0,
          highLatencyThresholdMs: 1000,
          costAnomalyThresholdUsd: 5,
        },
        now: () => BASE_TIMESTAMP_MS,
      });

      const durations = [50, 80, 100, 120, 150, 200, 300, 400, 1100, 1500];
      for (let index = 0; index < durations.length; index += 1) {
        const isError = index === 9;
        const isCostAnomaly = index === 8;
        const res = await adapter.ingest(
          buildEvent({
            tenantId: "tenant-alpha",
            actorId: "actor-01",
            traceId: `slo-trace-${index}`,
            spanId: `slo-span-${index}`,
            idempotencyKey: `slo-idem-${index}`,
            durationMs: durations[index],
            status: isError ? "error" : "ok",
            usageUnits: 15,
            costUsd: isCostAnomaly ? 6.25 : 0.1,
            timestampMs: BASE_TIMESTAMP_MS + index * 100,
          }),
          buildAuth()
        );
        expect(res.status).toBe("accepted");
      }

      const otherTenantRes = await adapter.ingest(
        buildEvent({
          tenantId: "tenant-beta",
          actorId: "actor-02",
          traceId: "beta-trace-1",
          spanId: "beta-span-1",
          idempotencyKey: "beta-idem-1",
          durationMs: 42,
          status: "ok",
          usageUnits: 3,
          costUsd: 0.02,
          timestampMs: BASE_TIMESTAMP_MS,
        }),
        buildAuth({
          authenticatedTenantId: "tenant-beta",
          actorId: "actor-02",
        })
      );
      expect(otherTenantRes.status).toBe("accepted");

      const query = await adapter.getTenantSloWindows(
        "tenant-alpha",
        buildAuth()
      );
      expect(query.status).toBe("ok");
      if (query.status === "ok") {
        expect(query.entityModel).toBe(SLO_WINDOW_ENTITY_MODEL);
        expect(query.sloWindows.length).toBe(1);
        const windowRecord = query.sloWindows[0];
        expect(windowRecord?.entityModel).toBe(
          "rj_webstudio_telemetry_slo_windows_f11"
        );
        expect(windowRecord?.totalEvents).toBe(10);
        expect(windowRecord?.errorEvents).toBe(1);
        expect(windowRecord?.errorRate).toBe(0.1);
        expect(windowRecord?.sampledEvents).toBe(2);
        expect(windowRecord?.sampleRate).toBe(0.2);
        expect(windowRecord?.p95LatencyMs).toBe(1500);
        expect(windowRecord?.p99LatencyMs).toBe(1500);
        expect(windowRecord?.totalUsageUnits).toBe(150);
        expect(windowRecord?.costAnomalyFlag).toBe(true);
      }
    });
  });

  describe("[SES-1] ReBAC tenant isolation and IDOR protection", () => {
    it("denies cross-tenant ingest and read attempts with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createR07TelemetryOtelAdapter();

      const crossTenantIngest = await adapter.ingest(
        buildEvent({ tenantId: "tenant-victim", actorId: "actor-01" }),
        buildAuth({
          authenticatedTenantId: "tenant-attacker",
          actorId: "actor-01",
        })
      );
      expect(crossTenantIngest.status).toBe("denied");
      expect(crossTenantIngest.httpStatus).toBe(403);
      if (crossTenantIngest.status === "denied") {
        expect(crossTenantIngest.error).toBe("TENANT_ACCESS_DENIED");
      }

      const actorSpoof = await adapter.ingest(
        buildEvent({ tenantId: "tenant-alpha", actorId: "actor-other" }),
        buildAuth({
          authenticatedTenantId: "tenant-alpha",
          actorId: "actor-01",
        })
      );
      expect(actorSpoof.status).toBe("denied");
      expect(actorSpoof.httpStatus).toBe(403);

      const missingPerm = await adapter.getTenantSloWindows(
        "tenant-alpha",
        buildAuth({ permissions: ["telemetry:ingest"] })
      );
      expect(missingPerm.status).toBe("denied");
      expect(missingPerm.httpStatus).toBe(403);

      const crossTenantRead = await adapter.getTenantSloWindows(
        "tenant-victim",
        buildAuth({ authenticatedTenantId: "tenant-attacker" })
      );
      expect(crossTenantRead.status).toBe("denied");
      expect(crossTenantRead.httpStatus).toBe(403);
    });
  });

  describe("Idempotency replay and 409 conflict detection", () => {
    it("replays identical payloads without double-counting and returns 409 on payload mismatch", async () => {
      const emitted: TelemetryEventEnvelopeV1[] = [];
      const adapter = createR07TelemetryOtelAdapter({
        sampling: { headSampleRate: 1 },
        eventEmitter: (envelope) => {
          emitted.push(envelope);
        },
      });

      const event = buildEvent({ idempotencyKey: "idem-replay-1" });
      const first = await adapter.ingest(event, buildAuth());
      expect(first.status).toBe("accepted");
      if (first.status === "accepted") {
        expect(first.idempotentReplay).toBe(false);
        expect(first.sloWindow.totalEvents).toBe(1);
      }

      const replay = await adapter.ingest(event, buildAuth());
      expect(replay.status).toBe("accepted");
      if (replay.status === "accepted") {
        expect(replay.idempotentReplay).toBe(true);
        expect(replay.httpStatus).toBe(200);
        expect(replay.sloWindow.totalEvents).toBe(1);
      }
      expect(emitted.length).toBe(1);

      const conflict = await adapter.ingest(
        buildEvent({
          idempotencyKey: "idem-replay-1",
          durationMs: 999,
        }),
        buildAuth()
      );
      expect(conflict.status).toBe("conflict");
      expect(conflict.httpStatus).toBe(409);
      if (conflict.status === "conflict") {
        expect(conflict.error).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill when upstream R07 OTel collector fails", () => {
    it("retains spans in local ring buffer with degraded=true, buffered=true, and fallbackReason", async () => {
      const adapter = createR07TelemetryOtelAdapter({
        sampling: { headSampleRate: 1 },
        circuitBreakerFailureThreshold: 1,
        collectorSink: () => {
          throw new Error("ECONNREFUSED otel-collector:4318");
        },
      });

      const first = await adapter.ingest(
        buildEvent({ idempotencyKey: "degraded-1", status: "error" }),
        buildAuth()
      );
      expect(first.status).toBe("accepted");
      if (first.status === "accepted") {
        expect(first.httpStatus).toBe(202);
        expect(first.degraded).toBe(true);
        expect(first.buffered).toBe(true);
        expect(first.fallbackReason).toContain("OTEL_COLLECTOR_UNAVAILABLE");
        expect(first.fallbackReason).toContain("ECONNREFUSED");
      }

      expect(adapter.isDegraded()).toBe(true);

      const second = await adapter.ingest(
        buildEvent({ idempotencyKey: "degraded-2", status: "error" }),
        buildAuth()
      );
      expect(second.status).toBe("accepted");
      if (second.status === "accepted") {
        expect(second.httpStatus).toBe(202);
        expect(second.degraded).toBe(true);
        expect(second.buffered).toBe(true);
        expect(second.fallbackReason).toBe("OTEL_COLLECTOR_CIRCUIT_OPEN");
      }

      expect(adapter.getBufferedEnvelopes().length).toBe(2);
    });
  });

  describe("[SES-3] Event emission envelope", () => {
    it("emits com.atelier.r05.r07_telemetry_error_usage_metering_hook.v1 with OWN-14 metadata", async () => {
      const emitted: TelemetryEventEnvelopeV1[] = [];
      const adapter = createR07TelemetryOtelAdapter({
        sampling: { headSampleRate: 1 },
        eventEmitter: (envelope) => {
          emitted.push(envelope);
        },
      });

      const res = await adapter.ingest(
        buildEvent({ idempotencyKey: "ses3-1" }),
        buildAuth()
      );
      expect(res.status).toBe("accepted");
      expect(emitted.length).toBe(1);

      const envelope = emitted[0];
      expect(envelope?.type).toBe(EVENT_TYPE_V1);
      expect(envelope?.contract).toBe(CONTRACT_VERSION);
      expect(envelope?.contractId).toBe(CONTRACT_ID);
      expect(envelope?.ownership).toBe(OWNERSHIP_MODE);
      expect(envelope?.owner).toBe(OWNER_REPO);
      expect(envelope?.reusedEntity).toBe(REUSED_ENTITY_REF);
      expect(envelope?.source).toBe(ROUTE_PATH);
      expect(envelope?.tenantId).toBe("tenant-alpha");
      expect(envelope?.data.event.idempotencyKey).toBe("ses3-1");
    });
  });

  describe("Instrumentation overhead SLA (< 1.5% CPU target)", () => {
    it("ingests 1000 events with sub-millisecond average latency per event", async () => {
      const adapter = createR07TelemetryOtelAdapter({
        sampling: { headSampleRate: 0.1 },
      });
      const auth = buildAuth();

      const startedMs = performance.now();
      for (let index = 0; index < 1000; index += 1) {
        await adapter.ingest(
          buildEvent({
            traceId: `perf-trace-${index}`,
            spanId: `perf-span-${index}`,
            idempotencyKey: `perf-idem-${index}`,
            durationMs: 45,
            status: "ok",
            costUsd: 0.01,
          }),
          auth
        );
      }
      const elapsedMs = performance.now() - startedMs;
      const avgMsPerEvent = elapsedMs / 1000;

      expect(avgMsPerEvent).toBeLessThan(1.0);
    });
  });

  describe("HTTP route handler contract (loader, action, method validation)", () => {
    it("handles POST ingest and GET SLO windows through Remix loader/action and rejects unsupported methods", async () => {
      const postRequest = new Request(`https://studio.local${ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route",
        },
        body: JSON.stringify(
          buildEvent({
            tenantId: "tenant-route",
            actorId: "actor-route",
            idempotencyKey: "route-idem-1",
            status: "error",
          })
        ),
      });

      const postResponse = await routeAction({ request: postRequest });
      expect(postResponse.status).toBe(200);
      expect(postResponse.headers.get("X-Contract-Id")).toBe(CONTRACT_ID);
      const postBody = (await postResponse.json()) as {
        status: string;
        sampling: { reason: string };
      };
      expect(postBody.status).toBe("accepted");
      expect(postBody.sampling.reason).toBe("error_trace");

      const getRequest = new Request(
        `https://studio.local${ROUTE_PATH}?tenantId=tenant-route`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route",
          },
        }
      );

      const getResponse = await routeLoader({ request: getRequest });
      expect(getResponse.status).toBe(200);
      const getBody = (await getResponse.json()) as {
        status: string;
        entityModel: string;
        sloWindows: Array<{ totalEvents: number; errorEvents: number }>;
      };
      expect(getBody.status).toBe("ok");
      expect(getBody.entityModel).toBe(SLO_WINDOW_ENTITY_MODEL);
      expect(getBody.sloWindows[0]?.totalEvents).toBeGreaterThanOrEqual(1);
      expect(getBody.sloWindows[0]?.errorEvents).toBeGreaterThanOrEqual(1);

      const invalidJsonRequest = new Request(
        `https://studio.local${ROUTE_PATH}`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route",
          },
          body: "{not-json",
        }
      );
      const invalidJsonResponse = await routeAction({
        request: invalidJsonRequest,
      });
      expect(invalidJsonResponse.status).toBe(400);

      const deleteRequest = new Request(`https://studio.local${ROUTE_PATH}`, {
        method: "DELETE",
        headers: {
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route",
        },
      });
      const deleteResponse = await routeAction({ request: deleteRequest });
      expect(deleteResponse.status).toBe(405);
      expect(deleteResponse.headers.get("Allow")).toBe("GET, POST");
    });
  });
});

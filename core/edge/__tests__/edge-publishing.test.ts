import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CIRCUIT_STATE,
  EDGE_ERROR_CODE,
  EDGE_PUBLISH_ENDPOINT,
  EDGE_PUBLISH_EVENT_TYPE,
  EDGE_PUBLISH_OP_KIND,
  EDGE_PUBLISH_OWNER,
  EDGE_PUBLISH_STATUS,
  EDGE_RENDER_MODE,
  EDGE_REQUIRED_SCOPE,
  EdgeSsrStaticPublishingAdapter,
  EdgeSsrStaticPublishingService,
  MAX_PAYLOAD_BYTES,
  SES2_CIRCUIT_BREAKER_CONFIG,
  SES2_TIMEOUTS,
  handleEdgePublishHttpRequest,
  isSafeRoutePath,
  mergeVectorClocks,
  safeJsonParse,
  validatePublishRequest,
  type DeltaCatchupResponse,
  type EdgeDistributionProvider,
  type EdgeErrorEnvelope,
  type EdgeTelemetryEvent,
  type PersistedF03StateRecord,
  type PublishDeltaOp,
  type PublishRequest,
  type PublishResponse,
} from "../index";

const BASE_URL = `https://edge.atelier.local${EDGE_PUBLISH_ENDPOINT}`;

const makeOp = (overrides?: Partial<PublishDeltaOp>): PublishDeltaOp => {
  return {
    opId: overrides?.opId ?? "op-1",
    kind: overrides?.kind ?? EDGE_PUBLISH_OP_KIND.UPSERT_ROUTE,
    path: overrides?.path ?? "/pricing",
    replicaId: overrides?.replicaId ?? "replica-us-east-1",
    lamportClock: overrides?.lamportClock ?? 1,
    vectorClock: overrides?.vectorClock ?? { "replica-us-east-1": 1 },
    renderMode: overrides?.renderMode ?? EDGE_RENDER_MODE.STATIC,
    htmlBody: overrides?.htmlBody ?? "<main><h1>Pricing</h1></main>",
    designTokenRef:
      overrides?.designTokenRef ?? "contracts.design.tokens.dtcg.v1#sha256:abc",
    astTagDigest:
      overrides?.astTagDigest ?? "contracts.ast.tagger.v1#sha256:def",
    headers: overrides?.headers ?? { "cache-control": "public, max-age=300" },
    ttlSeconds: overrides?.ttlSeconds ?? 300,
    timestampIso: overrides?.timestampIso ?? "2026-12-17T12:00:00.000Z",
  };
};

const makePublishRequest = (
  overrides?: Partial<PublishRequest>
): PublishRequest => {
  return {
    tenantId: overrides?.tenantId ?? "tenant-alpha",
    siteId: overrides?.siteId ?? "site-main",
    idempotencyKey: overrides?.idempotencyKey ?? "idem-key-001",
    operations: overrides?.operations ?? [makeOp()],
    traceId: overrides?.traceId,
    correlationId: overrides?.correlationId,
  };
};

const makeAuthHeaders = (
  tenantId: string,
  scopes: readonly string[] = [
    EDGE_REQUIRED_SCOPE.READ,
    EDGE_REQUIRED_SCOPE.PUBLISH,
  ],
  extra?: Readonly<Record<string, string>>
): Record<string, string> => {
  return {
    "x-tenant-id": tenantId,
    "x-subject-id": `user-${tenantId}`,
    "x-auth-scopes": scopes.join(","),
    ...(extra ?? {}),
  };
};

describe("R05-F03 Edge SSR/Static Publishing", () => {
  describe("Schema validation & security guards", () => {
    it("rejects prototype pollution payloads, >1 MiB bodies, and unsafe route paths", () => {
      const polluted = safeJsonParse(
        '{"tenantId":"t1","__proto__":{"isAdmin":true}}'
      );
      expect(polluted.ok).toBe(false);

      const oversized = "a".repeat(MAX_PAYLOAD_BYTES + 64);
      const tooLarge = safeJsonParse(`{"data":"${oversized}"}`);
      expect(tooLarge.ok).toBe(false);

      expect(isSafeRoutePath("/valid/route-1_test.html")).toBe(true);
      expect(isSafeRoutePath("/../etc/passwd")).toBe(false);
      expect(isSafeRoutePath("/javascript:alert(1)")).toBe(false);
      expect(isSafeRoutePath("//evil.example/path")).toBe(false);
      expect(isSafeRoutePath("no-leading-slash")).toBe(false);

      const invalidPathReq = validatePublishRequest(
        makePublishRequest({
          operations: [makeOp({ path: "/../secret" })],
        })
      );
      expect(invalidPathReq.ok).toBe(false);
    });
  });

  describe("FR01 — Tenant isolation, Idempotency-Key deduplication & concurrent race", () => {
    it("isolates identical Idempotency-Key across tenants and deduplicates same-tenant replays", async () => {
      const service = new EdgeSsrStaticPublishingService();
      const sharedKey = "shared-idem-key-42";

      const resA1 = await service.publish(
        makePublishRequest({
          tenantId: "tenant-a",
          idempotencyKey: sharedKey,
          operations: [makeOp({ path: "/a-home", htmlBody: "<h1>A</h1>" })],
        })
      );
      const resB1 = await service.publish(
        makePublishRequest({
          tenantId: "tenant-b",
          idempotencyKey: sharedKey,
          operations: [makeOp({ path: "/b-home", htmlBody: "<h1>B</h1>" })],
        })
      );

      expect(resA1.record.tenant_id).toBe("tenant-a");
      expect(resB1.record.tenant_id).toBe("tenant-b");
      expect(resA1.record.id).not.toBe(resB1.record.id);
      expect(resA1.manifest.etag).not.toBe(resB1.manifest.etag);
      expect(service.getRecordById("tenant-a", resB1.record.id)).toBeNull();
      expect(service.getRecordById("tenant-b", resA1.record.id)).toBeNull();

      const resA2 = await service.publish(
        makePublishRequest({
          tenantId: "tenant-a",
          idempotencyKey: sharedKey,
          operations: [makeOp({ path: "/a-home", htmlBody: "<h1>A</h1>" })],
        })
      );
      expect(resA2.deduplicated).toBe(true);
      expect(resA2.record.id).toBe(resA1.record.id);
      expect(resA2.record.audit_checksum).toBe(resA1.record.audit_checksum);
    });

    it("enforces single-flight concurrency lock for simultaneous identical Idempotency-Key calls", async () => {
      let distributionCalls = 0;
      const slowProvider: EdgeDistributionProvider = {
        distribute: async (manifest) => {
          distributionCalls += 1;
          await new Promise((resolve) => {
            setTimeout(resolve, 15);
          });
          return {
            edgeDeploymentId: `dep-${manifest.manifestId}`,
            propagatedAt: "2026-12-17T12:00:01.000Z",
          };
        },
      };

      const service = new EdgeSsrStaticPublishingService({
        distributionProvider: slowProvider,
      });
      const req = makePublishRequest({
        tenantId: "tenant-race",
        idempotencyKey: "race-lock-key",
      });

      const results = await Promise.all(
        Array.from({ length: 10 }, () => service.publish(req))
      );

      expect(distributionCalls).toBe(1);
      const firstId = results[0]?.record.id;
      expect(firstId).toBeDefined();
      for (const res of results) {
        expect(res.record.id).toBe(firstId);
      }
      const dedupCount = results.filter((r) => r.deduplicated).length;
      expect(dedupCount).toBe(9);
    });
  });

  describe("Vector-clock commutativity & deterministic snapshot compaction", () => {
    it("converges to identical vector clock, contentDigest, and ETag regardless of delta arrival order", async () => {
      const op1 = makeOp({
        opId: "op-a1",
        path: "/home",
        replicaId: "replica-a",
        lamportClock: 5,
        vectorClock: { "replica-a": 5, "replica-b": 1 },
        htmlBody: "<h1>Winner A</h1>",
      });
      const op2 = makeOp({
        opId: "op-b1",
        path: "/home",
        replicaId: "replica-b",
        lamportClock: 5,
        vectorClock: { "replica-a": 2, "replica-b": 6 },
        htmlBody: "<h1>Winner B (tie-break replica-b > replica-a)</h1>",
      });
      const op3 = makeOp({
        opId: "op-c1",
        path: "/about",
        replicaId: "replica-c",
        lamportClock: 4,
        vectorClock: { "replica-c": 4 },
        htmlBody: "<h1>About</h1>",
      });

      const mergedAB = mergeVectorClocks(op1.vectorClock, op2.vectorClock);
      const mergedBA = mergeVectorClocks(op2.vectorClock, op1.vectorClock);
      expect(mergedAB).toEqual(mergedBA);
      expect(mergedAB).toEqual({ "replica-a": 5, "replica-b": 6 });

      const serviceForward = new EdgeSsrStaticPublishingService();
      const resForward = await serviceForward.publish(
        makePublishRequest({
          tenantId: "tenant-conv",
          idempotencyKey: "conv-1",
          operations: [op1, op2, op3],
        })
      );

      const serviceReverse = new EdgeSsrStaticPublishingService();
      const resReverse = await serviceReverse.publish(
        makePublishRequest({
          tenantId: "tenant-conv",
          idempotencyKey: "conv-2",
          operations: [op3, op2, op1],
        })
      );

      expect(resForward.manifest.vectorClock).toEqual(
        resReverse.manifest.vectorClock
      );
      expect(resForward.manifest.contentDigest).toBe(
        resReverse.manifest.contentDigest
      );
      expect(resForward.manifest.etag).toBe(resReverse.manifest.etag);
      expect(resForward.manifest.routes.map((r) => r.path)).toEqual([
        "/about",
        "/home",
      ]);
      const homeRoute = resForward.manifest.routes.find(
        (r) => r.path === "/home"
      );
      expect(homeRoute?.replicaId).toBe("replica-b");

      // Delete route with higher clock removes it from compacted manifest.
      const deleteRes = await serviceForward.publish(
        makePublishRequest({
          tenantId: "tenant-conv",
          idempotencyKey: "conv-3",
          operations: [
            makeOp({
              opId: "op-del-about",
              kind: EDGE_PUBLISH_OP_KIND.DELETE_ROUTE,
              path: "/about",
              replicaId: "replica-c",
              lamportClock: 9,
              vectorClock: { "replica-c": 9 },
            }),
          ],
        })
      );
      expect(deleteRes.manifest.routes.map((r) => r.path)).toEqual(["/home"]);
    });
  });

  describe("FR02 — REST Snapshot API, SSE streaming & reconnect delta catch-up (< 250ms)", () => {
    it("handles POST publish, GET snapshot lookup, GET /health, GET ?sinceClock catch-up, and SSE stream", async () => {
      const telemetryEvents: EdgeTelemetryEvent[] = [];
      const service = new EdgeSsrStaticPublishingService();
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        telemetrySink: (ev) => {
          telemetryEvents.push(ev);
        },
      });

      // Health check
      const healthRes = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}/health`, { method: "GET" }),
        adapter
      );
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as {
        status: string;
        owner: string;
        eventType: string;
      };
      expect(healthJson.status).toBe("ok");
      expect(healthJson.owner).toBe(EDGE_PUBLISH_OWNER);
      expect(healthJson.eventType).toBe(EDGE_PUBLISH_EVENT_TYPE);

      // Publish two batches
      const post1 = await handleEdgePublishHttpRequest(
        new Request(BASE_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "http-idem-1",
            "x-trace-id": "trace-fr02-1",
            "x-correlation-id": "corr-fr02-1",
            ...makeAuthHeaders("tenant-http"),
          },
          body: JSON.stringify(
            makePublishRequest({
              tenantId: "tenant-http",
              idempotencyKey: "http-idem-1",
              operations: [
                makeOp({ opId: "op-1", path: "/page-1", lamportClock: 2 }),
              ],
            })
          ),
        }),
        adapter
      );
      expect(post1.status).toBe(200);
      expect(post1.headers.get("etag")).toMatch(/^"sha256-[0-9a-f]{32}"$/);
      expect(post1.headers.get("x-trace-id")).toBe("trace-fr02-1");
      expect(post1.headers.get("x-correlation-id")).toBe("corr-fr02-1");
      const published1 = (await post1.json()) as PublishResponse;

      await handleEdgePublishHttpRequest(
        new Request(BASE_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "http-idem-2",
            ...makeAuthHeaders("tenant-http"),
          },
          body: JSON.stringify(
            makePublishRequest({
              tenantId: "tenant-http",
              idempotencyKey: "http-idem-2",
              operations: [
                makeOp({ opId: "op-2", path: "/page-2", lamportClock: 5 }),
              ],
            })
          ),
        }),
        adapter
      );

      // Snapshot lookup by query ?id= and path /{id}
      const getByQuery = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}?id=${published1.record.id}`, {
          method: "GET",
          headers: makeAuthHeaders("tenant-http"),
        }),
        adapter
      );
      expect(getByQuery.status).toBe(200);
      const queriedRecord =
        (await getByQuery.json()) as PersistedF03StateRecord;
      expect(queriedRecord.id).toBe(published1.record.id);

      const getByPath = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}/${published1.record.id}`, {
          method: "GET",
          headers: makeAuthHeaders("tenant-http"),
        }),
        adapter
      );
      expect(getByPath.status).toBe(200);

      // Reconnect delta catch-up (< 250ms SLA)
      const catchupStart = performance.now();
      const catchupRes = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}?sinceClock=2`, {
          method: "GET",
          headers: makeAuthHeaders("tenant-http"),
        }),
        adapter
      );
      const catchupElapsedMs = performance.now() - catchupStart;
      expect(catchupRes.status).toBe(200);
      expect(catchupElapsedMs).toBeLessThan(250);
      const catchupData = (await catchupRes.json()) as DeltaCatchupResponse;
      expect(catchupData.deltas).toHaveLength(1);
      expect(catchupData.deltas[0]?.opId).toBe("op-2");
      expect(catchupData.currentLamportClock).toBe(5);

      // SSE delta stream with catch-up event
      const sseRes = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}?sinceClock=0&once=1`, {
          method: "GET",
          headers: {
            accept: "text/event-stream",
            ...makeAuthHeaders("tenant-http"),
          },
        }),
        adapter
      );
      expect(sseRes.status).toBe(200);
      expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
      const sseText = await sseRes.text();
      expect(sseText).toContain(`event: ${EDGE_PUBLISH_EVENT_TYPE}`);
      expect(sseText).toContain('"op-1"');
      expect(sseText).toContain('"op-2"');

      // Telemetry verification (SES-3)
      expect(telemetryEvents.length).toBeGreaterThan(0);
      expect(
        telemetryEvents.some(
          (ev) =>
            ev.eventType === EDGE_PUBLISH_EVENT_TYPE &&
            ev.traceId === "trace-fr02-1" &&
            ev.correlationId === "corr-fr02-1"
        )
      ).toBe(true);
    });
  });

  describe("FR03 — SHA-256 checksum chain & < 500ms deterministic offline fallback", () => {
    it("maintains a valid SHA-256 checksum chain and falls back deterministically in < 500ms when provider fails", async () => {
      const failingProvider: EdgeDistributionProvider = {
        distribute: async () => {
          throw new Error("Upstream CDN origin unreachable");
        },
      };
      const service = new EdgeSsrStaticPublishingService({
        distributionProvider: failingProvider,
      });
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        maxRetries: 2,
        baseRetryDelayMs: 2,
        enableOfflineFallback: true,
        telemetrySink: () => {
          // Silent sink for test clarity.
        },
      });

      const start = performance.now();
      const res = await handleEdgePublishHttpRequest(
        new Request(BASE_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": "fallback-idem-1",
            ...makeAuthHeaders("tenant-fb"),
          },
          body: JSON.stringify(
            makePublishRequest({
              tenantId: "tenant-fb",
              idempotencyKey: "fallback-idem-1",
              operations: [
                makeOp({
                  opId: "op-fb-1",
                  path: "/offline-ready",
                  lamportClock: 3,
                }),
              ],
            })
          ),
        }),
        adapter
      );
      const elapsedMs = performance.now() - start;

      expect(res.status).toBe(200);
      expect(elapsedMs).toBeLessThan(500);
      expect(res.headers.get("x-edge-fallback")).toBe("deterministic-offline");
      expect(res.headers.get("x-edge-error-code")).toBe(
        EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE
      );

      const body = (await res.json()) as PublishResponse;
      expect(body.offlineFallback).toBe(true);
      expect(body.record.status).toBe(EDGE_PUBLISH_STATUS.OFFLINE_FALLBACK);
      expect(body.record.audit_checksum).toMatch(/^[0-9a-f]{64}$/);
      expect(service.verifyAuditChain("tenant-fb")).toBe(true);
      expect(service.getAuditChain("tenant-fb").length).toBeGreaterThanOrEqual(
        1
      );
    });
  });

  describe("SES-1 — ReBAC tenant guard & IDOR 403/404", () => {
    it("blocks cross-tenant IDOR reads/writes with 403 OWN13_FORBIDDEN_TENANT_ACCESS and returns 404 for unknown IDs", async () => {
      const service = new EdgeSsrStaticPublishingService();
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        telemetrySink: () => {
          // Silent sink for test clarity.
        },
      });

      const created = await service.publish(
        makePublishRequest({
          tenantId: "tenant-owner",
          idempotencyKey: "owner-1",
        })
      );

      // Cross-tenant GET by id -> 403 IDOR
      const idorGet = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}/${created.record.id}`, {
          method: "GET",
          headers: makeAuthHeaders("tenant-attacker"),
        }),
        adapter
      );
      expect(idorGet.status).toBe(403);
      const idorBody = (await idorGet.json()) as EdgeErrorEnvelope;
      expect(idorBody.error.code).toBe(EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS);

      // Cross-tenant POST -> 403
      const idorPost = await handleEdgePublishHttpRequest(
        new Request(BASE_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...makeAuthHeaders("tenant-attacker"),
          },
          body: JSON.stringify(
            makePublishRequest({
              tenantId: "tenant-owner",
              idempotencyKey: "attacker-2",
            })
          ),
        }),
        adapter
      );
      expect(idorPost.status).toBe(403);
      const idorPostBody = (await idorPost.json()) as EdgeErrorEnvelope;
      expect(idorPostBody.error.code).toBe(
        EDGE_ERROR_CODE.FORBIDDEN_TENANT_ACCESS
      );

      // Missing scope -> 403
      const missingScope = await handleEdgePublishHttpRequest(
        new Request(BASE_URL, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...makeAuthHeaders("tenant-owner", [EDGE_REQUIRED_SCOPE.READ]),
          },
          body: JSON.stringify(
            makePublishRequest({
              tenantId: "tenant-owner",
              idempotencyKey: "no-write-scope",
            })
          ),
        }),
        adapter
      );
      expect(missingScope.status).toBe(403);

      // Non-existent record -> 404
      const notFound = await handleEdgePublishHttpRequest(
        new Request(`${BASE_URL}?id=f03_does_not_exist`, {
          method: "GET",
          headers: makeAuthHeaders("tenant-owner"),
        }),
        adapter
      );
      expect(notFound.status).toBe(404);
      const notFoundBody = (await notFound.json()) as EdgeErrorEnvelope;
      expect(notFoundBody.error.code).toBe(EDGE_ERROR_CODE.NOT_FOUND);
    });
  });

  describe("SES-2 — Retries, 5-fail/30s circuit breaker & OWN13_PROVIDER_UNAVAILABLE", () => {
    it("retries transient failures up to 3 times and recovers before tripping breaker", async () => {
      expect(SES2_TIMEOUTS.CONNECT_MS).toBe(1_500);
      expect(SES2_TIMEOUTS.REQUEST_MS).toBe(5_000);
      expect(SES2_TIMEOUTS.STREAM_MS).toBe(30_000);

      let attempts = 0;
      const flakyProvider: EdgeDistributionProvider = {
        distribute: async (manifest) => {
          attempts += 1;
          if (attempts < 3) {
            throw new Error(`Transient edge error #${attempts}`);
          }
          return {
            edgeDeploymentId: `dep-${manifest.manifestId}`,
            propagatedAt: "2026-12-17T12:00:05.000Z",
          };
        },
      };

      const service = new EdgeSsrStaticPublishingService({
        distributionProvider: flakyProvider,
      });
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        maxRetries: 3,
        baseRetryDelayMs: 2,
        enableOfflineFallback: false,
        telemetrySink: () => {
          // Silent sink.
        },
      });

      const res = await adapter.publish(
        {
          subjectId: "u-retry",
          tenantId: "tenant-retry",
          scopes: [EDGE_REQUIRED_SCOPE.PUBLISH],
        },
        makePublishRequest({
          tenantId: "tenant-retry",
          idempotencyKey: "retry-ok-1",
        }),
        { traceId: "t-r", correlationId: "c-r" }
      );

      expect(res.ok).toBe(true);
      expect(attempts).toBe(3);
      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_STATE.CLOSED
      );
    });

    it("trips circuit breaker after 5 failures for 30s with OWN13_PROVIDER_UNAVAILABLE and recovers after reset window", async () => {
      let nowMs = 1_700_000_000_000;
      let providerShouldFail = true;
      let providerCalls = 0;

      const controlledProvider: EdgeDistributionProvider = {
        distribute: async (manifest) => {
          providerCalls += 1;
          if (providerShouldFail) {
            throw new Error("Hard CDN outage");
          }
          return {
            edgeDeploymentId: `dep-${manifest.manifestId}`,
            propagatedAt: "2026-12-17T12:05:00.000Z",
          };
        },
      };

      const service = new EdgeSsrStaticPublishingService({
        distributionProvider: controlledProvider,
      });
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        maxRetries: 0,
        baseRetryDelayMs: 1,
        failureThreshold: SES2_CIRCUIT_BREAKER_CONFIG.FAILURE_THRESHOLD,
        circuitResetTimeoutMs: SES2_CIRCUIT_BREAKER_CONFIG.RESET_TIMEOUT_MS,
        enableOfflineFallback: false,
        nowMsFn: () => nowMs,
        telemetrySink: () => {
          // Silent sink.
        },
      });

      const auth = {
        subjectId: "u-cb",
        tenantId: "tenant-cb",
        scopes: [EDGE_REQUIRED_SCOPE.PUBLISH],
      };

      for (let i = 1; i <= 5; i += 1) {
        const failure = await adapter.publish(
          auth,
          makePublishRequest({
            tenantId: "tenant-cb",
            idempotencyKey: `cb-fail-${i}`,
          }),
          { traceId: `t-cb-${i}`, correlationId: `c-cb-${i}` }
        );
        expect(failure.ok).toBe(false);
        if (!failure.ok) {
          expect(failure.status).toBe(503);
          expect(failure.envelope.error.code).toBe(
            EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE
          );
        }
      }

      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_STATE.OPEN
      );
      const callsBeforeOpen = providerCalls;

      // Immediate call while OPEN fails fast without calling provider
      const openFail = await adapter.publish(
        auth,
        makePublishRequest({
          tenantId: "tenant-cb",
          idempotencyKey: "cb-open-fast-fail",
        }),
        { traceId: "t-open", correlationId: "c-open" }
      );
      expect(openFail.ok).toBe(false);
      expect(providerCalls).toBe(callsBeforeOpen);

      // Advance 30s -> HALF_OPEN -> provider recovers -> CLOSED
      nowMs += 30_000;
      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_STATE.HALF_OPEN
      );

      providerShouldFail = false;
      const recovered = await adapter.publish(
        auth,
        makePublishRequest({
          tenantId: "tenant-cb",
          idempotencyKey: "cb-recover",
        }),
        { traceId: "t-rec", correlationId: "c-rec" }
      );
      expect(recovered.ok).toBe(true);
      expect(adapter.getCircuitBreakerSnapshot().state).toBe(
        CIRCUIT_STATE.CLOSED
      );
    });

    it("returns 503 OWN13_PROVIDER_UNAVAILABLE when feature flag is disabled", async () => {
      const service = new EdgeSsrStaticPublishingService();
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        featureFlagEvaluator: () => false,
        telemetrySink: () => {
          // Silent sink.
        },
      });

      const res = await adapter.publish(
        {
          subjectId: "u-ff",
          tenantId: "tenant-ff",
          scopes: [EDGE_REQUIRED_SCOPE.PUBLISH],
        },
        makePublishRequest({ tenantId: "tenant-ff", idempotencyKey: "ff-1" }),
        { traceId: "t-ff", correlationId: "c-ff" }
      );

      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.status).toBe(503);
        expect(res.envelope.error.code).toBe(
          EDGE_ERROR_CODE.PROVIDER_UNAVAILABLE
        );
      }
    });
  });

  describe("SLA — 50 concurrent sessions propagation P95 < 45ms", () => {
    it("propagates 50 concurrent publish sessions with P95 latency strictly under 45ms", async () => {
      const service = new EdgeSsrStaticPublishingService();
      const adapter = new EdgeSsrStaticPublishingAdapter(service, {
        telemetrySink: () => {
          // Silent sink to avoid console I/O distortion during SLA check.
        },
      });

      const latencies: number[] = [];
      const tasks = Array.from({ length: 50 }, async (_unused, index) => {
        const tenantId = `tenant-sla-${index % 10}`;
        const replicaId = `replica-${index}`;
        const t0 = performance.now();
        const res = await adapter.publish(
          {
            subjectId: `sub-${index}`,
            tenantId,
            scopes: [EDGE_REQUIRED_SCOPE.PUBLISH, EDGE_REQUIRED_SCOPE.READ],
          },
          makePublishRequest({
            tenantId,
            siteId: `site-${index % 5}`,
            idempotencyKey: `sla-key-${index}`,
            operations: [
              makeOp({
                opId: `sla-op-${index}`,
                path: `/landing-${index}`,
                replicaId,
                lamportClock: index + 1,
                vectorClock: { [replicaId]: index + 1 },
                htmlBody: `<section data-session="${index}">Edge SSR</section>`,
              }),
            ],
          }),
          { traceId: `trace-sla-${index}`, correlationId: `corr-sla-${index}` }
        );
        const dt = performance.now() - t0;
        latencies.push(dt);
        expect(res.ok).toBe(true);
      });

      await Promise.all(tasks);
      latencies.sort((a, b) => a - b);
      const p95Index = Math.ceil(latencies.length * 0.95) - 1;
      const p95Ms = latencies[p95Index] ?? 0;

      expect(latencies).toHaveLength(50);
      expect(p95Ms).toBeLessThan(45);
    });
  });
});

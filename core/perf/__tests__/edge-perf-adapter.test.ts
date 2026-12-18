import { describe, expect, it } from "vitest";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.edge-caching-streaming-latency-optimization";
import {
  CLOUD_EVENT_TYPE,
  CONTRACT_SCHEMA_VERSION,
  ENTITY_NAME,
  ROUTE_PATH,
  SLA_MIN_P95_REDUCTION_PCT,
  authorizeTenantAccess,
  buildTenantCacheKey,
  calculateP95,
  createAdaptiveEdgeLruCache,
  createEdgePerfAdapter,
  createSingleflightCoordinator,
  createStreamingChunkIterator,
  executeSingleflight,
  validateEdgePerfContract,
} from "../index";
import type {
  AuthContext,
  CloudEventEnvelope,
  DistributedCacheTier,
  EdgeStreamChunk,
  PerfBenchmarkRunRecord,
} from "../index";

const makeAuth = (
  tenantId: string,
  actorId: string,
  roles: readonly ("admin" | "operator" | "viewer")[] = ["operator"]
): AuthContext => ({
  tenantId,
  actorId,
  roles,
});

const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe("R05-F21 Edge Caching, Streaming & Latency Optimization", () => {
  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts a valid Core-Unique cache_set payload", () => {
      const result = validateEdgePerfContract({
        schemaVersion: CONTRACT_SCHEMA_VERSION,
        operation: "cache_set",
        tenantId: "tenant-alpha",
        actorId: "actor-1",
        cacheKey: "page:/pricing",
        surrogateTags: ["pricing", "marketing"],
        ttlMs: 30_000,
        staleWhileRevalidateMs: 60_000,
        idempotencyKey: "idem-set-1",
        payload: { html: "<h1>Pricing</h1>" },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.tenantId).toBe("tenant-alpha");
        expect(result.data.cacheKey).toBe("page:/pricing");
        expect(result.data.surrogateTags).toEqual(["pricing", "marketing"]);
      }
    });

    it("rejects wrong schemaVersion, delimiter injection in tenantId, and missing required fields", () => {
      const result = validateEdgePerfContract({
        schemaVersion: "internal.core.v0",
        operation: "invalidate_tags",
        tenantId: "tenant-a::tenant-b",
        actorId: "",
        surrogateTags: [],
        ttlMs: -5,
        staleWhileRevalidateMs: -1,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.code).toBe("VALIDATION_ERROR");
        expect(result.errors.length).toBeGreaterThanOrEqual(5);
      }
    });

    it("requires baselineP95Ms and idempotencyKey for record_benchmark", () => {
      const result = validateEdgePerfContract({
        schemaVersion: CONTRACT_SCHEMA_VERSION,
        operation: "record_benchmark",
        tenantId: "tenant-alpha",
        actorId: "actor-1",
        baselineP95Ms: 0,
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.errors.some((msg) => msg.includes("baselineP95Ms"))).toBe(
          true
        );
        expect(
          result.errors.some((msg) => msg.includes("idempotencyKey"))
        ).toBe(true);
      }
    });
  });

  describe("Adaptive tenant-namespaced LRU cache (TTL, SWR, eviction, surrogate tags, zero cross-tenant bleed)", () => {
    it("handles fresh HIT, STALE within SWR window, and MISS after SWR expiration", () => {
      let currentTimeMs = 1_000;
      const cache = createAdaptiveEdgeLruCache<{ version: number }>({
        maxEntries: 10,
        now: () => currentTimeMs,
      });

      cache.set(
        "tenant-a",
        "home",
        { version: 1 },
        { ttlMs: 500, staleWhileRevalidateMs: 1_000, surrogateTags: ["home"] }
      );

      // Fresh HIT at t = 1200 (< 1500)
      currentTimeMs = 1_200;
      const fresh = cache.get("tenant-a", "home");
      expect(fresh.state).toBe("HIT");
      expect(fresh.stale).toBe(false);
      expect(fresh.value).toEqual({ version: 1 });

      // Stale-while-revalidate at t = 1800 (>= 1500, < 2500)
      currentTimeMs = 1_800;
      const stale = cache.get("tenant-a", "home");
      expect(stale.state).toBe("STALE");
      expect(stale.stale).toBe(true);
      expect(stale.value).toEqual({ version: 1 });

      // Expired MISS at t = 2600 (>= 2500)
      currentTimeMs = 2_600;
      const expired = cache.get("tenant-a", "home");
      expect(expired.state).toBe("MISS");
      expect(expired.value).toBeUndefined();

      const metrics = cache.getMetrics();
      expect(metrics.hits).toBe(2);
      expect(metrics.staleHits).toBe(1);
      expect(metrics.misses).toBe(1);
    });

    it("evicts least-recently-used entries when maxEntries is exceeded", () => {
      const cache = createAdaptiveEdgeLruCache<string>({ maxEntries: 2 });

      cache.set("tenant-a", "k1", "v1");
      cache.set("tenant-a", "k2", "v2");
      // Touch k1 so k2 becomes least-recently-used
      expect(cache.get("tenant-a", "k1").state).toBe("HIT");

      cache.set("tenant-a", "k3", "v3");

      expect(cache.get("tenant-a", "k2").state).toBe("MISS");
      expect(cache.get("tenant-a", "k1").state).toBe("HIT");
      expect(cache.get("tenant-a", "k3").state).toBe("HIT");
      expect(cache.getMetrics().evictions).toBe(1);
    });

    it("guarantees zero cross-tenant cache poisoning and tenant-scoped surrogate-tag invalidation", () => {
      const cache = createAdaptiveEdgeLruCache<{ secret: string }>({
        maxEntries: 20,
      });

      expect(buildTenantCacheKey("tenant-a", "dashboard")).toBe(
        "tenant-a::dashboard"
      );

      cache.set(
        "tenant-a",
        "dashboard",
        { secret: "alpha-secret" },
        { surrogateTags: ["layout", "nav"] }
      );
      cache.set(
        "tenant-b",
        "dashboard",
        { secret: "beta-secret" },
        { surrogateTags: ["layout", "nav"] }
      );

      // Same cacheKey resolves strictly per tenant
      expect(cache.get("tenant-a", "dashboard").value).toEqual({
        secret: "alpha-secret",
      });
      expect(cache.get("tenant-b", "dashboard").value).toEqual({
        secret: "beta-secret",
      });

      // Invalidating "layout" for tenant-a must NOT evict tenant-b
      const invalidation = cache.invalidateByTags("tenant-a", ["layout"]);
      expect(invalidation.invalidatedCount).toBe(1);
      expect(invalidation.invalidatedKeys).toEqual(["dashboard"]);

      expect(cache.get("tenant-a", "dashboard").state).toBe("MISS");
      expect(cache.get("tenant-b", "dashboard").state).toBe("HIT");
      expect(cache.get("tenant-b", "dashboard").value).toEqual({
        secret: "beta-secret",
      });
    });
  });

  describe("Singleflight request coalescing", () => {
    it("deduplicates N concurrent requests for the same tenant+cacheKey into exactly 1 origin call", async () => {
      const coordinator = createSingleflightCoordinator();
      let originCalls = 0;

      const originFetcher = async (): Promise<{ payload: string }> => {
        originCalls += 1;
        await delay(25);
        return { payload: `origin-response-${originCalls}` };
      };

      const concurrency = 12;
      const results = await Promise.all(
        Array.from({ length: concurrency }, () =>
          executeSingleflight(
            "tenant-alpha",
            "catalog:featured",
            originFetcher,
            coordinator
          )
        )
      );

      expect(originCalls).toBe(1);
      expect(coordinator.getTotalOriginCalls()).toBe(1);
      expect(coordinator.getTotalCoalescedRequests()).toBe(concurrency - 1);
      expect(coordinator.getInFlightCount()).toBe(0);

      for (const res of results) {
        expect(res.value).toEqual({ payload: "origin-response-1" });
      }
      expect(results.filter((res) => !res.coalesced)).toHaveLength(1);
      expect(results.filter((res) => res.coalesced)).toHaveLength(
        concurrency - 1
      );
    });

    it("isolates in-flight singleflight keys across different tenants", async () => {
      const coordinator = createSingleflightCoordinator();
      let callsA = 0;
      let callsB = 0;

      const [resA, resB] = await Promise.all([
        executeSingleflight(
          "tenant-a",
          "shared-key",
          async () => {
            callsA += 1;
            await delay(15);
            return "A-data";
          },
          coordinator
        ),
        executeSingleflight(
          "tenant-b",
          "shared-key",
          async () => {
            callsB += 1;
            await delay(15);
            return "B-data";
          },
          coordinator
        ),
      ]);

      expect(callsA).toBe(1);
      expect(callsB).toBe(1);
      expect(resA.value).toBe("A-data");
      expect(resB.value).toBe("B-data");
    });
  });

  describe("Streaming chunker & 40%+ P95 latency reduction SLA benchmark", () => {
    it("streams payloads in progressive chunks with deterministic reassembly", async () => {
      const payload = {
        page: "/landing",
        sections: Array.from({ length: 16 }, (_, idx) => ({
          id: `sec-${idx}`,
          content: "edge-rendered-content-block",
        })),
      };
      const serialized = JSON.stringify(payload);
      const chunks: EdgeStreamChunk[] = [];

      for await (const chunk of createStreamingChunkIterator(payload, 128)) {
        chunks.push(chunk);
      }

      expect(chunks.length).toBeGreaterThan(2);
      expect(chunks[chunks.length - 1].isFinal).toBe(true);
      expect(chunks.map((c) => c.data).join("")).toBe(serialized);
    });

    it("verifies >= 40% P95 latency reduction vs uncached baseline and persists benchmark run", async () => {
      const adapter = createEdgePerfAdapter();
      const auth = makeAuth("tenant-perf", "actor-perf", ["admin"]);

      // Measure uncached baseline (simulated 30ms origin RTT)
      const baselineSamples: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        const start = performance.now();
        await delay(30);
        baselineSamples.push(Number((performance.now() - start).toFixed(3)));
      }
      const baselineP95Ms = calculateP95(baselineSamples);

      // Warm edge cache once
      await adapter.fetchWithCoalescing({
        tenantId: "tenant-perf",
        actorId: "actor-perf",
        cacheKey: "page:/studio",
        ttlMs: 60_000,
        surrogateTags: ["studio"],
        originFetcher: async () => {
          await delay(30);
          return { html: "<main>Studio</main>" };
        },
      });

      // Measure cached edge hits
      const cachedSamples: number[] = [];
      for (let i = 0; i < 20; i += 1) {
        const res = await adapter.fetchWithCoalescing({
          tenantId: "tenant-perf",
          actorId: "actor-perf",
          cacheKey: "page:/studio",
          originFetcher: async () => {
            await delay(30);
            return { html: "<main>Studio</main>" };
          },
        });
        expect(res.cacheState).toBe("HIT");
        cachedSamples.push(res.latencyMs);
      }

      const recordOutcome = await adapter.executeOperation(
        {
          schemaVersion: CONTRACT_SCHEMA_VERSION,
          operation: "record_benchmark",
          tenantId: "tenant-perf",
          actorId: "actor-perf",
          cacheKey: "page:/studio",
          baselineP95Ms,
          measuredLatenciesMs: cachedSamples,
          idempotencyKey: "bench-run-001",
        },
        auth
      );

      expect(recordOutcome.ok).toBe(true);
      expect(recordOutcome.status).toBe(201);
      const record = recordOutcome.data as PerfBenchmarkRunRecord;
      expect(record.entity).toBe(ENTITY_NAME);
      expect(record.slaTargetPct).toBe(SLA_MIN_P95_REDUCTION_PCT);
      expect(record.p95ReductionPct).toBeGreaterThanOrEqual(40);
      expect(record.slaMet).toBe(true);
      expect(adapter.listBenchmarkRuns("tenant-perf")).toHaveLength(1);
      expect(adapter.listBenchmarkRuns("tenant-other")).toHaveLength(0);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant IDOR access with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createEdgePerfAdapter();
      const crossTenantAuth = makeAuth("tenant-attacker", "actor-x", ["admin"]);

      const outcome = await adapter.executeOperation(
        {
          schemaVersion: CONTRACT_SCHEMA_VERSION,
          operation: "cache_set",
          tenantId: "tenant-victim",
          actorId: "actor-x",
          cacheKey: "secret-page",
          payload: { compromised: true },
        },
        crossTenantAuth
      );

      expect(outcome.ok).toBe(false);
      expect(outcome.status).toBe(403);
      expect(outcome.code).toBe("TENANT_ACCESS_DENIED");
    });

    it("denies viewer role on mutating invalidation action with 403 FORBIDDEN_ACTION", () => {
      const authz = authorizeTenantAccess(
        makeAuth("tenant-a", "viewer-1", ["viewer"]),
        "tenant-a",
        "invalidate"
      );
      expect(authz.allowed).toBe(false);
      expect(authz.status).toBe(403);
      expect(authz.code).toBe("FORBIDDEN_ACTION");
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical mutation with idempotentReplay: true and returns 409 on payload mismatch", async () => {
      const adapter = createEdgePerfAdapter();
      const auth = makeAuth("tenant-a", "actor-1", ["operator"]);

      const baseRequest = {
        schemaVersion: CONTRACT_SCHEMA_VERSION,
        operation: "invalidate_tags" as const,
        tenantId: "tenant-a",
        actorId: "actor-1",
        surrogateTags: ["hero"],
        idempotencyKey: "inv-key-42",
      };

      const first = await adapter.executeOperation(baseRequest, auth);
      expect(first.ok).toBe(true);
      expect(first.status).toBe(200);
      expect(first.idempotentReplay).toBe(false);

      const replay = await adapter.executeOperation(baseRequest, auth);
      expect(replay.ok).toBe(true);
      expect(replay.status).toBe(200);
      expect(replay.idempotentReplay).toBe(true);

      const conflict = await adapter.executeOperation(
        {
          ...baseRequest,
          surrogateTags: ["footer"],
        },
        auth
      );
      expect(conflict.ok).toBe(false);
      expect(conflict.status).toBe(409);
      expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("falls back to local LRU + singleflight with degraded: true when distributed tier fails and emits CloudEvent", async () => {
      const events: CloudEventEnvelope[] = [];
      const failingDistributedTier: DistributedCacheTier = {
        get: async () => {
          throw new Error("redis-edge-cluster ECONNREFUSED");
        },
        set: async () => {
          throw new Error("redis-edge-cluster ECONNREFUSED");
        },
        invalidateByTags: async () => {
          throw new Error("redis-edge-cluster ECONNREFUSED");
        },
      };

      const adapter = createEdgePerfAdapter({
        distributedTier: failingDistributedTier,
        onEvent: (evt) => {
          events.push(evt);
        },
      });
      const auth = makeAuth("tenant-resilient", "actor-sre", ["operator"]);

      const outcome = await adapter.executeOperation(
        {
          schemaVersion: CONTRACT_SCHEMA_VERSION,
          operation: "cache_fetch",
          tenantId: "tenant-resilient",
          actorId: "actor-sre",
          cacheKey: "page:/status",
          ttlMs: 15_000,
        },
        auth,
        async () => ({ status: "operational" })
      );

      expect(outcome.ok).toBe(true);
      expect(outcome.degraded).toBe(true);
      expect(outcome.fallbackReason).toContain(
        "redis-edge-cluster ECONNREFUSED"
      );
      expect(outcome.event).toBeDefined();
      expect(outcome.event?.type).toBe(CLOUD_EVENT_TYPE);
      expect(outcome.event?.source).toBe(ROUTE_PATH);
      expect(outcome.event?.specversion).toBe("1.0");
      expect(events).toHaveLength(1);
      expect(adapter.getEmittedEvents("tenant-resilient")).toHaveLength(1);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("handles action cache_set, loader fetch/metrics/stream, and IDOR 403 via thin Remix route", async () => {
      const headers = {
        "content-type": "application/json",
        "x-tenant-id": "tenant-route",
        "x-actor-id": "actor-route",
        "x-actor-roles": "operator",
      };

      // Action: set cached entry
      const setRes = await routeAction({
        request: new Request(`https://studio.local${ROUTE_PATH}`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            schemaVersion: CONTRACT_SCHEMA_VERSION,
            operation: "cache_set",
            tenantId: "tenant-route",
            actorId: "actor-route",
            cacheKey: "route-page-1",
            surrogateTags: ["route-tag"],
            ttlMs: 30_000,
            payload: { title: "Edge Cached Page" },
          }),
        }),
      });
      expect(setRes.status).toBe(201);
      const setJson = (await setRes.json()) as {
        ok: boolean;
        event?: { type: string };
      };
      expect(setJson.ok).toBe(true);
      expect(setJson.event?.type).toBe(CLOUD_EVENT_TYPE);

      // Loader: fetch cached entry
      const fetchRes = await routeLoader({
        request: new Request(
          `https://studio.local${ROUTE_PATH}?mode=fetch&cacheKey=route-page-1`,
          { method: "GET", headers }
        ),
      });
      expect(fetchRes.status).toBe(200);
      expect(fetchRes.headers.get("x-edge-cache")).toBe("HIT");
      const fetchJson = (await fetchRes.json()) as {
        cacheState: string;
        value: { title: string };
      };
      expect(fetchJson.cacheState).toBe("HIT");
      expect(fetchJson.value).toEqual({ title: "Edge Cached Page" });

      // Loader: progressive streaming response
      const streamRes = await routeLoader({
        request: new Request(
          `https://studio.local${ROUTE_PATH}?mode=stream&cacheKey=route-page-1&chunkSizeBytes=16`,
          { method: "GET", headers }
        ),
      });
      expect(streamRes.status).toBe(200);
      expect(streamRes.headers.get("content-type")).toContain(
        "application/x-ndjson"
      );
      expect(streamRes.headers.get("surrogate-key")).toBe("route-tag");
      const ndjson = await streamRes.text();
      const lines = ndjson.trim().split("\n");
      expect(lines.length).toBeGreaterThanOrEqual(1);

      // Loader: cross-tenant IDOR attempt -> 403
      const idorRes = await routeLoader({
        request: new Request(
          `https://studio.local${ROUTE_PATH}?tenantId=tenant-other&mode=metrics`,
          { method: "GET", headers }
        ),
      });
      expect(idorRes.status).toBe(403);
      const idorJson = (await idorRes.json()) as { code: string };
      expect(idorJson.code).toBe("TENANT_ACCESS_DENIED");
    });
  });
});

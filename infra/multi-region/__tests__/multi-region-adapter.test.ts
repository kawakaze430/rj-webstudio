import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CORE_UNIQUE_SCHEMA_VERSION,
  GLOBAL_ROUTING_P95_SLA_MS,
  MULTI_REGION_ENTITY,
  MULTI_REGION_EVENT_TYPE,
  MULTI_REGION_ROUTE,
  SUPPORTED_EDGE_POPS,
  createGeoReplicationService,
  handleGeoReplicationAction,
  handleGeoReplicationLoader,
  resolveGeoRegionRoute,
  validateCoreUniqueGeoReplicationPayload,
} from "../index";
import type {
  CoreUniqueGeoReplicationPayload,
  GeoReplicationActionResult,
  GeoReplicationErrorResult,
  RebacAuthContext,
} from "../index";
import {
  action as remixAction,
  loader as remixLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.active-active-multi-region-geo-replication";

const makeBasePayload = (
  overrides: Partial<CoreUniqueGeoReplicationPayload> = {}
): CoreUniqueGeoReplicationPayload => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    operation: "register_shard",
    tenantId: "tenant_eu_001",
    actorId: "actor_ops_01",
    homeRegion: "eu-central-1",
    replicaRegions: ["eu-west-1"],
    clientEdgePop: "fra-edge",
    dataResidencyLocked: true,
    idempotencyKey: "idem-register-eu-0001",
    ...overrides,
  };
};

const makeAuth = (
  overrides: Partial<RebacAuthContext> = {}
): RebacAuthContext => {
  return {
    tenantId: "tenant_eu_001",
    actorId: "actor_ops_01",
    ...overrides,
  };
};

describe("R05-F36 Active-Active Multi-Region Geo-Replication", () => {
  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts a valid Core-Unique payload", () => {
      const result = validateCoreUniqueGeoReplicationPayload(makeBasePayload());
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.data.schemaVersion).toBe("internal.core.v1");
        expect(result.data.tenantId).toBe("tenant_eu_001");
        expect(result.data.replicaRegions).toEqual(["eu-west-1"]);
      }
    });

    it("rejects wrong schemaVersion, invalid regions, duplicate replicas, and missing fields", () => {
      const result = validateCoreUniqueGeoReplicationPayload({
        schemaVersion: "internal.core.v2",
        operation: "invalid_op",
        tenantId: "a",
        actorId: "",
        homeRegion: "mars-west-1",
        replicaRegions: ["eu-west-1", "eu-west-1"],
        clientEdgePop: "moon-edge",
        dataResidencyLocked: "yes",
        idempotencyKey: "short",
      });

      expect(result.valid).toBe(false);
      if (!result.valid) {
        const fields = result.issues.map((issue) => issue.field);
        expect(fields).toContain("schemaVersion");
        expect(fields).toContain("operation");
        expect(fields).toContain("tenantId");
        expect(fields).toContain("actorId");
        expect(fields).toContain("homeRegion");
        expect(fields).toContain("clientEdgePop");
        expect(fields).toContain("dataResidencyLocked");
        expect(fields).toContain("idempotencyKey");
      }
    });

    it("rejects cross-boundary replicas when dataResidencyLocked is true", () => {
      const euViolation = validateCoreUniqueGeoReplicationPayload(
        makeBasePayload({
          homeRegion: "eu-central-1",
          replicaRegions: ["us-east-1"],
          dataResidencyLocked: true,
        })
      );
      expect(euViolation.valid).toBe(false);
      if (!euViolation.valid) {
        expect(
          euViolation.issues.some(
            (issue) => issue.code === "DATA_RESIDENCY_BOUNDARY_VIOLATION"
          )
        ).toBe(true);
      }

      const inViolation = validateCoreUniqueGeoReplicationPayload(
        makeBasePayload({
          tenantId: "tenant_in_001",
          homeRegion: "ap-south-1",
          replicaRegions: ["ap-southeast-1"],
          clientEdgePop: "bom-edge",
          dataResidencyLocked: true,
        })
      );
      expect(inViolation.valid).toBe(false);
      if (!inViolation.valid) {
        expect(
          inViolation.issues.some(
            (issue) => issue.code === "DATA_RESIDENCY_BOUNDARY_VIOLATION"
          )
        ).toBe(true);
      }
    });
  });

  describe("Geo-DNS nearest-replica routing & strict dataResidencyLocked enforcement", () => {
    it("routes unlocked global tenants to the nearest healthy replica", () => {
      const routeFromTokyo = resolveGeoRegionRoute({
        homeRegion: "us-east-1",
        replicaRegions: ["eu-central-1", "ap-northeast-1"],
        clientEdgePop: "nrt-edge",
        dataResidencyLocked: false,
      });

      expect(routeFromTokyo.selectedRegion).toBe("ap-northeast-1");
      expect(routeFromTokyo.estimatedTtfbMs).toBeLessThan(
        GLOBAL_ROUTING_P95_SLA_MS
      );
      expect(routeFromTokyo.failoverApplied).toBe(false);
      expect(routeFromTokyo.degraded).toBe(false);

      const routeFromLondon = resolveGeoRegionRoute({
        homeRegion: "us-east-1",
        replicaRegions: ["eu-west-1", "ap-southeast-1"],
        clientEdgePop: "lhr-edge",
        dataResidencyLocked: false,
      });

      expect(routeFromLondon.selectedRegion).toBe("eu-west-1");
      expect(routeFromLondon.estimatedTtfbMs).toBeLessThan(
        GLOBAL_ROUTING_P95_SLA_MS
      );
    });

    it("never routes EU or IN residency-locked tenants outside their permitted boundary", () => {
      const euLockedRoute = resolveGeoRegionRoute({
        homeRegion: "eu-central-1",
        replicaRegions: ["eu-west-1", "us-east-1", "ap-northeast-1"],
        clientEdgePop: "iad-edge",
        dataResidencyLocked: true,
      });

      expect(["eu-central-1", "eu-west-1"]).toContain(
        euLockedRoute.selectedRegion
      );
      expect(euLockedRoute.residencyBoundary).toBe("EU");
      expect(euLockedRoute.excludedByResidency).toEqual([
        "us-east-1",
        "ap-northeast-1",
      ]);

      const inLockedRoute = resolveGeoRegionRoute({
        homeRegion: "ap-south-1",
        replicaRegions: ["ap-south-2", "ap-southeast-1", "us-west-2"],
        clientEdgePop: "sin-edge",
        dataResidencyLocked: true,
      });

      expect(["ap-south-1", "ap-south-2"]).toContain(
        inLockedRoute.selectedRegion
      );
      expect(inLockedRoute.residencyBoundary).toBe("IN");
      expect(inLockedRoute.excludedByResidency).toEqual([
        "ap-southeast-1",
        "us-west-2",
      ]);
    });

    it("deterministically fails over when primary region degrades while preserving residency", () => {
      const route = resolveGeoRegionRoute({
        homeRegion: "ap-south-1",
        replicaRegions: ["ap-south-2", "ap-southeast-1"],
        clientEdgePop: "bom-edge",
        dataResidencyLocked: true,
        regionHealth: {
          "ap-south-1": "unhealthy",
          "ap-south-2": "healthy",
          "ap-southeast-1": "healthy",
        },
      });

      expect(route.selectedRegion).toBe("ap-south-2");
      expect(route.failoverApplied).toBe(true);
      expect(route.failoverFrom).toBe("ap-south-1");
      expect(route.degraded).toBe(false);

      // If all in-boundary regions are unhealthy, never escape the locked boundary
      const allDownRoute = resolveGeoRegionRoute({
        homeRegion: "eu-central-1",
        replicaRegions: ["eu-west-1", "us-east-1"],
        clientEdgePop: "iad-edge",
        dataResidencyLocked: true,
        regionHealth: {
          "eu-central-1": "unhealthy",
          "eu-west-1": "unhealthy",
          "us-east-1": "healthy",
        },
      });

      expect(allDownRoute.selectedRegion).toBe("eu-central-1");
      expect(allDownRoute.degraded).toBe(true);
      expect(allDownRoute.fallbackReason).toBe(
        "ALL_ELIGIBLE_REGIONS_UNHEALTHY_RESIDENCY_PRESERVED"
      );
    });
  });

  describe("Active-active shard directory, vector sync, and regional failover", () => {
    it("registers shard, merges replication vectors, and executes regional failover", () => {
      const service = createGeoReplicationService();
      const auth = makeAuth();

      const regRes = service.execute(
        makeBasePayload({
          operation: "register_shard",
          replicationVector: { "eu-central-1": 2, "eu-west-1": 1 },
          idempotencyKey: "idem-reg-00001",
        }),
        auth
      );

      expect(regRes.status).toBe(201);
      const regBody = regRes.body as GeoReplicationActionResult;
      expect(regBody.ok).toBe(true);
      expect(regBody.entity).toBe(MULTI_REGION_ENTITY);
      expect(regBody.shard.activePrimaryRegion).toBe("eu-central-1");
      expect(regBody.shard.replicationVector).toEqual({
        "eu-central-1": 2,
        "eu-west-1": 1,
      });

      const syncRes = service.execute(
        makeBasePayload({
          operation: "sync_vector",
          replicationVector: { "eu-central-1": 1, "eu-west-1": 5 },
          idempotencyKey: "idem-sync-00002",
        }),
        auth
      );

      expect(syncRes.status).toBe(200);
      const syncBody = syncRes.body as GeoReplicationActionResult;
      expect(syncBody.shard.replicationVector).toEqual({
        "eu-central-1": 2,
        "eu-west-1": 5,
      });
      expect(syncBody.shard.revision).toBe(2);

      // Degrade primary and trigger deterministic regional failover
      service.setRegionHealth("eu-central-1", "unhealthy");
      const failoverRes = service.execute(
        makeBasePayload({
          operation: "failover",
          idempotencyKey: "idem-failover-00003",
        }),
        auth
      );

      expect(failoverRes.status).toBe(200);
      const failoverBody = failoverRes.body as GeoReplicationActionResult;
      expect(failoverBody.shard.activePrimaryRegion).toBe("eu-west-1");
      expect(failoverBody.shard.lastFailoverFrom).toBe("eu-central-1");
      expect(failoverBody.shard.failoverCount).toBe(1);
      expect(failoverBody.route.failoverApplied).toBe(true);
      expect(failoverBody.route.failoverFrom).toBe("eu-central-1");
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant mutation and read attempts with 403 TENANT_ACCESS_DENIED", () => {
      const service = createGeoReplicationService();

      service.execute(
        makeBasePayload({
          tenantId: "tenant_eu_001",
          actorId: "actor_ops_01",
          idempotencyKey: "idem-own-00001",
        }),
        makeAuth({ tenantId: "tenant_eu_001", actorId: "actor_ops_01" })
      );

      const idorMutation = service.execute(
        makeBasePayload({
          tenantId: "tenant_eu_001",
          actorId: "actor_attacker",
          idempotencyKey: "idem-idor-00002",
        }),
        makeAuth({ tenantId: "tenant_other_999", actorId: "actor_attacker" })
      );

      expect(idorMutation.status).toBe(403);
      const idorBody = idorMutation.body as GeoReplicationErrorResult;
      expect(idorBody.ok).toBe(false);
      expect(idorBody.code).toBe("TENANT_ACCESS_DENIED");

      const idorQuery = service.queryShard(
        "tenant_eu_001",
        makeAuth({ tenantId: "tenant_other_999", actorId: "actor_attacker" })
      );

      expect(idorQuery.status).toBe(403);
      expect((idorQuery.body as GeoReplicationErrorResult).code).toBe(
        "TENANT_ACCESS_DENIED"
      );
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without duplicating events and returns 409 on payload mismatch", () => {
      const service = createGeoReplicationService();
      const auth = makeAuth();
      const payload = makeBasePayload({ idempotencyKey: "idem-replay-0001" });

      const first = service.execute(payload, auth);
      expect(first.status).toBe(201);
      expect((first.body as GeoReplicationActionResult).idempotentReplay).toBe(
        false
      );
      expect(service.getEmittedEvents()).toHaveLength(1);

      const replay = service.execute(payload, auth);
      expect(replay.status).toBe(201);
      expect((replay.body as GeoReplicationActionResult).idempotentReplay).toBe(
        true
      );
      expect(replay.headers["x-idempotent-replay"]).toBe("true");
      expect(service.getEmittedEvents()).toHaveLength(1);

      const conflict = service.execute(
        makeBasePayload({
          idempotencyKey: "idem-replay-0001",
          clientEdgePop: "lhr-edge",
        }),
        auth
      );

      expect(conflict.status).toBe(409);
      const conflictBody = conflict.body as GeoReplicationErrorResult;
      expect(conflictBody.ok).toBe(false);
      expect(conflictBody.code).toBe("IDEMPOTENCY_CONFLICT");
    });
  });

  describe("[SES-2] Degraded fallback drill", () => {
    it("routes via local cached shard directory fallback with degraded=true when Geo-DNS is unavailable", () => {
      const service = createGeoReplicationService();
      const auth = makeAuth({
        tenantId: "tenant_global_01",
        actorId: "actor_sre_01",
      });

      service.execute(
        makeBasePayload({
          tenantId: "tenant_global_01",
          actorId: "actor_sre_01",
          homeRegion: "us-east-1",
          replicaRegions: ["eu-central-1", "ap-northeast-1"],
          clientEdgePop: "iad-edge",
          dataResidencyLocked: false,
          idempotencyKey: "idem-global-reg-001",
        }),
        auth
      );

      service.setGeoDnsControlPlaneAvailable(false);

      const degradedRes = service.execute(
        makeBasePayload({
          operation: "resolve_route",
          tenantId: "tenant_global_01",
          actorId: "actor_sre_01",
          homeRegion: "us-east-1",
          replicaRegions: ["eu-central-1", "ap-northeast-1"],
          clientEdgePop: "nrt-edge",
          dataResidencyLocked: false,
          idempotencyKey: "idem-degraded-route-002",
        }),
        auth
      );

      expect(degradedRes.status).toBe(200);
      const body = degradedRes.body as GeoReplicationActionResult;
      expect(body.degraded).toBe(true);
      expect(body.fallbackReason).toBe(
        "GLOBAL_GEODNS_CONTROL_PLANE_UNAVAILABLE"
      );
      expect(body.route.selectedRegion).toBe("us-east-1");
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits com.atelier.r05.active_active_multi_region_geo_replication.v1 CloudEvents", () => {
      const service = createGeoReplicationService();
      const auth = makeAuth();

      const res = service.execute(
        makeBasePayload({ idempotencyKey: "idem-event-00001" }),
        auth
      );
      expect(res.status).toBe(201);

      const events = service.getEmittedEvents();
      expect(events).toHaveLength(1);
      const event = events[0];
      expect(event.specversion).toBe("1.0");
      expect(event.type).toBe(MULTI_REGION_EVENT_TYPE);
      expect(event.source).toBe(MULTI_REGION_ROUTE);
      expect(event.subject).toBe("tenant_eu_001:register_shard");
      expect(event.data.entity).toBe(MULTI_REGION_ENTITY);
      expect(event.data.schemaVersion).toBe(CORE_UNIQUE_SCHEMA_VERSION);
      expect(event.data.dataResidencyLocked).toBe(true);
    });
  });

  describe("Global routing SLA benchmark (< 80ms P95)", () => {
    it("completes edge-to-region routing calculation well under 80ms P95 across global PoPs", () => {
      const computeSamples: number[] = [];
      const ttfbSamples: number[] = [];
      const iterations = 600;

      for (let i = 0; i < iterations; i += 1) {
        const edgePop = SUPPORTED_EDGE_POPS[i % SUPPORTED_EDGE_POPS.length];
        const startedAt = performance.now();
        const route = resolveGeoRegionRoute({
          homeRegion: "us-east-1",
          replicaRegions: [
            "us-west-2",
            "eu-central-1",
            "eu-west-1",
            "ap-south-1",
            "ap-southeast-1",
            "ap-northeast-1",
          ],
          clientEdgePop: edgePop,
          dataResidencyLocked: false,
        });
        const elapsedMs = performance.now() - startedAt;
        computeSamples.push(elapsedMs);
        ttfbSamples.push(route.estimatedTtfbMs);
      }

      computeSamples.sort((a, b) => a - b);
      ttfbSamples.sort((a, b) => a - b);

      const p95Index = Math.min(
        computeSamples.length - 1,
        Math.ceil(computeSamples.length * 0.95) - 1
      );
      const p95ComputeMs = computeSamples[p95Index];
      const p95TtfbMs = ttfbSamples[p95Index];

      expect(p95ComputeMs).toBeLessThan(GLOBAL_ROUTING_P95_SLA_MS);
      expect(p95TtfbMs).toBeLessThan(GLOBAL_ROUTING_P95_SLA_MS);
    });
  });

  describe("Remix loader & action route contract", () => {
    it("handles POST action and GET loader requests through adapter handlers and Remix route exports", async () => {
      const isolatedService = createGeoReplicationService();
      const postReq = new Request(`https://studio.local${MULTI_REGION_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant_in_007",
          "x-actor-id": "actor_in_admin",
        },
        body: JSON.stringify(
          makeBasePayload({
            tenantId: "tenant_in_007",
            actorId: "actor_in_admin",
            homeRegion: "ap-south-1",
            replicaRegions: ["ap-south-2"],
            clientEdgePop: "bom-edge",
            dataResidencyLocked: true,
            idempotencyKey: "idem-http-in-0007",
          })
        ),
      });

      const postRes = await handleGeoReplicationAction(
        postReq,
        isolatedService
      );
      expect(postRes.status).toBe(201);
      const postJson = (await postRes.json()) as GeoReplicationActionResult;
      expect(postJson.ok).toBe(true);
      expect(postJson.route.selectedRegion).toBe("ap-south-1");

      const getReq = new Request(
        `https://studio.local${MULTI_REGION_ROUTE}?tenantId=tenant_in_007&clientEdgePop=del-edge`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant_in_007",
            "x-actor-id": "actor_in_admin",
          },
        }
      );

      const getRes = await handleGeoReplicationLoader(getReq, isolatedService);
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as {
        ok: boolean;
        shard: { tenantId: string };
        route: { selectedRegion: string; residencyBoundary: string };
      };
      expect(getJson.ok).toBe(true);
      expect(getJson.shard.tenantId).toBe("tenant_in_007");
      expect(getJson.route.selectedRegion).toBe("ap-south-2");
      expect(getJson.route.residencyBoundary).toBe("IN");

      // Verify thin Remix route exports directly
      const remixPostReq = new Request(
        `https://studio.local${MULTI_REGION_ROUTE}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant_remix_01",
            "x-actor-id": "actor_remix_01",
          },
          body: JSON.stringify(
            makeBasePayload({
              tenantId: "tenant_remix_01",
              actorId: "actor_remix_01",
              idempotencyKey: "idem-remix-route-001",
            })
          ),
        }
      );

      const remixPostRes = await remixAction({
        request: remixPostReq,
      });
      expect(remixPostRes.status).toBe(201);

      const remixGetReq = new Request(
        `https://studio.local${MULTI_REGION_ROUTE}?tenantId=tenant_remix_01&clientEdgePop=lhr-edge`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant_remix_01",
            "x-actor-id": "actor_remix_01",
          },
        }
      );

      const remixGetRes = await remixLoader({
        request: remixGetReq,
      });
      expect(remixGetRes.status).toBe(200);
    });
  });
});

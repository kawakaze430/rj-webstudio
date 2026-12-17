import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  LightRagMultiHopAdapter,
  R05_F28_CONTRACT_ID,
  R05_F28_CONTRACT_SCHEMA,
  R05_F28_ENTITY,
  R05_F28_EVENT_TYPE,
  R05_F28_ROUTE,
  R05_F28_SLA_P95_MS,
  handleLightRagAction,
  handleLightRagLoader,
  validateOwn08Request,
} from "../index";
import type {
  LightRagCloudEvent,
  LightRagEnrichmentResponse,
  LightRagErrorResponse,
  LightRagStatusResponse,
  RebacAuthContext,
} from "../index";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r42-lightrag-multi-hop-context-enrichment";

const makeAuth = (
  tenantId: string,
  actorId: string,
  allowedTenants?: readonly string[]
): RebacAuthContext => ({
  tenantId,
  actorId,
  allowedTenants,
});

describe("R05-F28 R42 LightRAG Multi-Hop Context Enrichment", () => {
  describe("OWN-08 (contracts.rag.graph.http.v1) schema validation", () => {
    it("accepts valid incremental ingest and 2-hop enrich requests", () => {
      const result = validateOwn08Request({
        contractVersion: R05_F28_CONTRACT_SCHEMA,
        tenantId: "tenant-alpha",
        actorId: "actor-1",
        idempotencyKey: "idem-valid-001",
        entities: [
          {
            entityId: "e-hero",
            name: "HeroBanner",
            entityType: "component",
            summary: "Primary landing page hero section",
            keywords: ["hero", "landing", "cta"],
            sourceRef: "doc://design-system/hero-banner",
            weight: 1.5,
          },
        ],
        query: "hero landing cta",
        maxHops: 2,
        topK: 5,
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.operation).toBe("sync_and_enrich");
        expect(result.value.maxHops).toBe(2);
        expect(result.value.topK).toBe(5);
      }
    });

    it("rejects maxHops > 2, invalid contractVersion, and missing required fields", () => {
      const overMaxHops = validateOwn08Request({
        contractVersion: R05_F28_CONTRACT_SCHEMA,
        tenantId: "tenant-alpha",
        actorId: "actor-1",
        idempotencyKey: "idem-hops-3",
        query: "checkout flow",
        maxHops: 3,
      });

      expect(overMaxHops.ok).toBe(false);
      if (!overMaxHops.ok) {
        expect(overMaxHops.status).toBe(400);
        expect(overMaxHops.code).toBe("VALIDATION_ERROR");
      }

      const wrongContract = validateOwn08Request({
        contractVersion: "contracts.rag.graph.http.v99",
        tenantId: "tenant-alpha",
        actorId: "actor-1",
        idempotencyKey: "idem-bad-contract",
        query: "checkout flow",
      });

      expect(wrongContract.ok).toBe(false);
      if (!wrongContract.ok) {
        expect(wrongContract.status).toBe(400);
        expect(wrongContract.code).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("Incremental ingestion, 2-hop BFS traversal, and provenance ranking", () => {
    it("ingests entities/edges incrementally and enriches across 2 hops with citations", () => {
      const events: LightRagCloudEvent[] = [];
      const adapter = new LightRagMultiHopAdapter({
        onEvent: (evt) => {
          events.push(evt);
        },
      });
      const auth = makeAuth("tenant-studio", "actor-builder");

      const ingestRes = adapter.execute(
        {
          contractVersion: R05_F28_CONTRACT_SCHEMA,
          operation: "ingest",
          tenantId: "tenant-studio",
          actorId: "actor-builder",
          idempotencyKey: "ingest-graph-001",
          entities: [
            {
              entityId: "node-checkout",
              name: "CheckoutPage",
              entityType: "page",
              summary: "Handles cart review and payment initiation",
              keywords: ["checkout", "cart", "payment"],
              sourceRef: "doc://pages/checkout",
              weight: 2.0,
            },
            {
              entityId: "node-stripe",
              name: "StripeAdapter",
              entityType: "service",
              summary: "Tokenizes cards and submits payment intents",
              keywords: ["stripe", "billing", "intent"],
              sourceRef: "doc://services/stripe-adapter",
              weight: 1.8,
            },
            {
              entityId: "node-webhook",
              name: "FulfillmentWebhook",
              entityType: "webhook",
              summary: "Triggers invoice PDF and shipping label dispatch",
              keywords: ["fulfillment", "invoice", "shipping"],
              sourceRef: "doc://webhooks/fulfillment",
              weight: 1.5,
            },
            {
              entityId: "node-archive",
              name: "ColdStorageArchive",
              entityType: "storage",
              summary: "Long-term 7-year compliance ledger storage",
              keywords: ["archive", "compliance", "ledger"],
              sourceRef: "doc://storage/archive",
              weight: 1.0,
            },
          ],
          edges: [
            {
              edgeId: "edge-1",
              sourceEntityId: "node-checkout",
              targetEntityId: "node-stripe",
              relationType: "invokes_payment",
              weight: 2.5,
              evidence: "CheckoutPage calls StripeAdapter.createIntent",
              sourceRef: "code://checkout.ts#L42",
            },
            {
              edgeId: "edge-2",
              sourceEntityId: "node-stripe",
              targetEntityId: "node-webhook",
              relationType: "emits_settlement",
              weight: 2.0,
              evidence:
                "StripeAdapter emits payment_succeeded to FulfillmentWebhook",
              sourceRef: "code://stripe-adapter.ts#L118",
            },
            {
              edgeId: "edge-3",
              sourceEntityId: "node-webhook",
              targetEntityId: "node-archive",
              relationType: "archives_receipt",
              weight: 1.2,
              evidence:
                "FulfillmentWebhook writes receipt to ColdStorageArchive",
              sourceRef: "code://fulfillment.ts#L89",
            },
          ],
        },
        auth
      );

      expect(ingestRes.ok).toBe(true);
      if (ingestRes.ok) {
        expect(ingestRes.ingestion.entitiesUpserted).toBe(4);
        expect(ingestRes.ingestion.edgesUpserted).toBe(3);
      }

      const enrichRes = adapter.execute(
        {
          contractVersion: R05_F28_CONTRACT_SCHEMA,
          operation: "enrich",
          tenantId: "tenant-studio",
          actorId: "actor-builder",
          idempotencyKey: "enrich-query-001",
          query: "checkout",
          maxHops: 2,
          topK: 10,
        },
        auth
      );

      expect(enrichRes.ok).toBe(true);
      if (!enrichRes.ok) {
        return;
      }

      expect(enrichRes.degraded).toBe(false);
      expect(enrichRes.fallbackReason).toBeNull();
      expect(enrichRes.enrichment.maxHopReached).toBe(2);

      const ids = enrichRes.enrichment.contextPack.map((item) => item.entityId);
      expect(ids).toContain("node-checkout");
      expect(ids).toContain("node-stripe");
      expect(ids).toContain("node-webhook");
      // 3rd hop node must NOT be traversed when maxHops = 2
      expect(ids).not.toContain("node-archive");

      const hop2Item = enrichRes.enrichment.contextPack.find(
        (item) => item.entityId === "node-webhook"
      );
      expect(hop2Item?.hop).toBe(2);
      expect(hop2Item?.path).toEqual([
        "node-checkout",
        "node-stripe",
        "node-webhook",
      ]);
      expect(
        hop2Item?.citations.some(
          (c) => c.sourceRef === "code://stripe-adapter.ts#L118"
        )
      ).toBe(true);
      expect(enrichRes.enrichment.renderedContext).toContain(
        "doc://pages/checkout"
      );

      // [SES-3] CloudEvents emission verified
      expect(events).toHaveLength(2);
      const enrichEvent = events[1];
      expect(enrichEvent?.type).toBe(R05_F28_EVENT_TYPE);
      expect(enrichEvent?.source).toBe(R05_F28_ROUTE);
      expect(enrichEvent?.subject).toBe(R05_F28_ENTITY);
      expect(enrichEvent?.data.returnedContextCount).toBe(3);
    });
  });

  describe("[SES-1] ReBAC tenant isolation and IDOR 403 denial", () => {
    it("enforces zero cross-tenant graph bleed and denies IDOR access with 403", () => {
      const adapter = new LightRagMultiHopAdapter();
      const authA = makeAuth("tenant-a", "actor-a", ["tenant-a"]);
      const authB = makeAuth("tenant-b", "actor-b", ["tenant-b"]);

      // Both tenants ingest an entity with the SAME entityId and overlapping keywords
      adapter.execute(
        {
          tenantId: "tenant-a",
          actorId: "actor-a",
          idempotencyKey: "t-a-ingest-1",
          entities: [
            {
              entityId: "shared-id-1",
              name: "AlphaSecretPricing",
              entityType: "policy",
              summary: "Confidential pricing tier for Tenant A",
              keywords: ["pricing", "secret"],
              sourceRef: "doc://tenant-a/pricing",
            },
            {
              entityId: "shared-id-2",
              name: "AlphaDiscountEngine",
              entityType: "service",
              summary: "Applies Tenant A volume discounts",
              keywords: ["discount"],
              sourceRef: "doc://tenant-a/discount",
            },
          ],
          edges: [
            {
              edgeId: "edge-shared",
              sourceEntityId: "shared-id-1",
              targetEntityId: "shared-id-2",
              relationType: "feeds",
              evidence: "Tenant A pricing feeds discount engine",
              sourceRef: "doc://tenant-a/edge",
            },
          ],
        },
        authA
      );

      adapter.execute(
        {
          tenantId: "tenant-b",
          actorId: "actor-b",
          idempotencyKey: "t-b-ingest-1",
          entities: [
            {
              entityId: "shared-id-1",
              name: "BetaPublicPricing",
              entityType: "policy",
              summary: "Public catalog pricing for Tenant B",
              keywords: ["pricing", "catalog"],
              sourceRef: "doc://tenant-b/pricing",
            },
          ],
        },
        authB
      );

      // Tenant B query must only see Tenant B nodes and never Tenant A nodes/edges
      const bQuery = adapter.execute(
        {
          tenantId: "tenant-b",
          actorId: "actor-b",
          idempotencyKey: "t-b-query-1",
          query: "pricing secret discount",
          maxHops: 2,
        },
        authB
      );

      expect(bQuery.ok).toBe(true);
      if (bQuery.ok) {
        expect(bQuery.enrichment.contextPack).toHaveLength(1);
        expect(bQuery.enrichment.contextPack[0]?.name).toBe(
          "BetaPublicPricing"
        );
        expect(bQuery.enrichment.contextPack[0]?.tenantId).toBe("tenant-b");
        expect(bQuery.enrichment.subgraph.edgeCount).toBe(0);
      }

      // IDOR attempt: actor-b tries to query tenant-a
      const idorAttempt = adapter.execute(
        {
          tenantId: "tenant-a",
          actorId: "actor-b",
          idempotencyKey: "idor-attempt-1",
          query: "pricing",
        },
        authB
      );

      expect(idorAttempt.ok).toBe(false);
      if (!idorAttempt.ok) {
        expect(idorAttempt.status).toBe(403);
        expect(idorAttempt.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Cross-tenant entity embedded in payload is rejected with 403
      const crossTenantPayload = adapter.execute(
        {
          tenantId: "tenant-b",
          actorId: "actor-b",
          idempotencyKey: "cross-tenant-entity-1",
          entities: [
            {
              entityId: "smuggled-1",
              tenantId: "tenant-a",
              name: "SmuggledNode",
              entityType: "policy",
              sourceRef: "doc://tenant-a/smuggled",
            },
          ],
        },
        authB
      );

      expect(crossTenantPayload.ok).toBe(false);
      if (!crossTenantPayload.ok) {
        expect(crossTenantPayload.status).toBe(403);
        expect(crossTenantPayload.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay and 409 conflict detection", () => {
    it("replays identical payloads without duplicate events and returns 409 on payload conflict", () => {
      const adapter = new LightRagMultiHopAdapter();
      const auth = makeAuth("tenant-idem", "actor-idem");

      const first = adapter.execute(
        {
          tenantId: "tenant-idem",
          actorId: "actor-idem",
          idempotencyKey: "idem-key-42",
          entities: [
            {
              entityId: "ent-1",
              name: "DesignToken",
              entityType: "token",
              summary: "Primary brand blue color token",
              sourceRef: "doc://tokens/brand-blue",
            },
          ],
          query: "brand blue token",
        },
        auth
      );

      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      expect(first.idempotencyReplay).toBe(false);

      const replay = adapter.execute(
        {
          tenantId: "tenant-idem",
          actorId: "actor-idem",
          idempotencyKey: "idem-key-42",
          entities: [
            {
              entityId: "ent-1",
              name: "DesignToken",
              entityType: "token",
              summary: "Primary brand blue color token",
              sourceRef: "doc://tokens/brand-blue",
            },
          ],
          query: "brand blue token",
        },
        auth
      );

      expect(replay.ok).toBe(true);
      if (replay.ok) {
        expect(replay.idempotencyReplay).toBe(true);
        expect(replay.eventId).toBe(first.eventId);
      }
      expect(adapter.getEmittedEvents("tenant-idem")).toHaveLength(1);

      const conflict = adapter.execute(
        {
          tenantId: "tenant-idem",
          actorId: "actor-idem",
          idempotencyKey: "idem-key-42",
          query: "different query payload",
        },
        auth
      );

      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill", () => {
    it("falls back to local 1-hop lexical lookup when R42 LightRAG engine is unavailable", () => {
      const adapter = new LightRagMultiHopAdapter();
      const auth = makeAuth("tenant-dr", "actor-dr");

      adapter.execute(
        {
          tenantId: "tenant-dr",
          actorId: "actor-dr",
          idempotencyKey: "dr-seed-1",
          entities: [
            {
              entityId: "hop0",
              name: "AuthGateway",
              entityType: "service",
              summary: "Handles OAuth2 token validation",
              keywords: ["oauth", "gateway"],
              sourceRef: "doc://auth/gateway",
            },
            {
              entityId: "hop1",
              name: "SessionStore",
              entityType: "cache",
              summary: "Stores active session tokens",
              keywords: ["session"],
              sourceRef: "doc://auth/session",
            },
            {
              entityId: "hop2",
              name: "AuditSink",
              entityType: "sink",
              summary: "Records session lifecycle events",
              keywords: ["audit"],
              sourceRef: "doc://auth/audit",
            },
          ],
          edges: [
            {
              edgeId: "dr-e1",
              sourceEntityId: "hop0",
              targetEntityId: "hop1",
              relationType: "reads_session",
              evidence: "AuthGateway queries SessionStore",
              sourceRef: "code://auth.ts#L10",
            },
            {
              edgeId: "dr-e2",
              sourceEntityId: "hop1",
              targetEntityId: "hop2",
              relationType: "logs_to",
              evidence: "SessionStore streams to AuditSink",
              sourceRef: "code://session.ts#L22",
            },
          ],
        },
        auth
      );

      adapter.setEngineAvailability(false, "UPSTREAM_R42_TIMEOUT");

      const degradedRes = adapter.execute(
        {
          tenantId: "tenant-dr",
          actorId: "actor-dr",
          idempotencyKey: "dr-query-1",
          query: "oauth gateway",
          maxHops: 2,
        },
        auth
      );

      expect(degradedRes.ok).toBe(true);
      if (!degradedRes.ok) {
        return;
      }

      expect(degradedRes.degraded).toBe(true);
      expect(degradedRes.fallbackReason).toBe("UPSTREAM_R42_TIMEOUT");
      expect(degradedRes.enrichment.maxHopsExecuted).toBe(1);
      expect(degradedRes.enrichment.maxHopReached).toBeLessThanOrEqual(1);

      const ids = degradedRes.enrichment.contextPack.map((c) => c.entityId);
      expect(ids).toContain("hop0");
      expect(ids).toContain("hop1");
      expect(ids).not.toContain("hop2");

      const events = adapter.getEmittedEvents("tenant-dr");
      const lastEvent = events[events.length - 1];
      expect(lastEvent?.data.degraded).toBe(true);
      expect(lastEvent?.data.fallbackReason).toBe("UPSTREAM_R42_TIMEOUT");
    });
  });

  describe("SLA benchmark (< 200ms P95 for 2-hop hybrid graph query)", () => {
    it("executes 2-hop hybrid graph queries well under 200ms P95 on a 200-node graph", () => {
      const adapter = new LightRagMultiHopAdapter();
      const auth = makeAuth("tenant-perf", "actor-perf");

      const entities = Array.from({ length: 200 }, (_, idx) => ({
        entityId: `perf-node-${String(idx)}`,
        name: `ComponentNode${String(idx)}`,
        entityType: idx % 3 === 0 ? "page" : "component",
        summary: `Webstudio layout node ${String(idx)} for storefront checkout and theme tokens`,
        keywords: [
          `cluster_${String(idx % 10)}`,
          idx % 5 === 0 ? "checkout" : "layout",
          "webstudio",
        ],
        sourceRef: `doc://perf/node-${String(idx)}`,
        weight: 1 + (idx % 4) * 0.25,
      }));

      const edges = Array.from({ length: 350 }, (_, idx) => ({
        edgeId: `perf-edge-${String(idx)}`,
        sourceEntityId: `perf-node-${String(idx % 200)}`,
        targetEntityId: `perf-node-${String((idx * 7 + 3) % 200)}`,
        relationType: idx % 2 === 0 ? "renders" : "consumes_token",
        weight: 1 + (idx % 3) * 0.5,
        evidence: `Edge ${String(idx)} binds component dependencies`,
        sourceRef: `code://perf/edge-${String(idx)}.ts`,
      }));

      const seedRes = adapter.execute(
        {
          tenantId: "tenant-perf",
          actorId: "actor-perf",
          idempotencyKey: "perf-seed-200",
          entities,
          edges,
        },
        auth
      );
      expect(seedRes.ok).toBe(true);

      const durationsMs: number[] = [];
      const iterations = 40;

      for (let i = 0; i < iterations; i += 1) {
        const t0 = performance.now();
        const res = adapter.execute(
          {
            tenantId: "tenant-perf",
            actorId: "actor-perf",
            idempotencyKey: `perf-q-${String(i)}`,
            query: `checkout cluster_${String(i % 10)} webstudio`,
            maxHops: 2,
            topK: 15,
          },
          auth
        );
        const elapsed = performance.now() - t0;
        expect(res.ok).toBe(true);
        durationsMs.push(elapsed);
      }

      durationsMs.sort((a, b) => a - b);
      const p95Index = Math.min(
        durationsMs.length - 1,
        Math.ceil(durationsMs.length * 0.95) - 1
      );
      const p95Ms = durationsMs[p95Index] ?? 0;

      expect(p95Ms).toBeLessThan(R05_F28_SLA_P95_MS);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("supports POST ingest/enrich and GET status/query through thin Remix route", async () => {
      const postReq = new Request(`https://studio.local${R05_F28_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route",
          "x-idempotency-key": "route-idem-001",
        },
        body: JSON.stringify({
          contractVersion: R05_F28_CONTRACT_SCHEMA,
          tenantId: "tenant-route",
          actorId: "actor-route",
          entities: [
            {
              entityId: "rt-1",
              name: "NavbarComponent",
              entityType: "component",
              summary: "Global sticky navigation bar",
              keywords: ["navbar", "navigation"],
              sourceRef: "doc://components/navbar",
            },
          ],
          query: "sticky navbar",
          maxHops: 2,
        }),
      });

      const postRes = await routeAction({ request: postReq });
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get("x-contract-id")).toBe(R05_F28_CONTRACT_ID);

      const postBody = (await postRes.json()) as LightRagEnrichmentResponse;
      expect(postBody.ok).toBe(true);
      expect(postBody.entity).toBe(R05_F28_ENTITY);
      expect(postBody.enrichment.contextPack[0]?.entityId).toBe("rt-1");

      const statusReq = new Request(
        `https://studio.local${R05_F28_ROUTE}?tenantId=tenant-route`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route",
          },
        }
      );

      const statusRes = await routeLoader({ request: statusReq });
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as LightRagStatusResponse;
      expect(statusBody.ok).toBe(true);
      expect(statusBody.graphStats.entityCount).toBeGreaterThanOrEqual(1);

      const unauthReq = new Request(`https://studio.local${R05_F28_ROUTE}`, {
        method: "GET",
      });
      const unauthRes = await handleLightRagLoader({ request: unauthReq });
      expect(unauthRes.status).toBe(403);
      const unauthBody = (await unauthRes.json()) as LightRagErrorResponse;
      expect(unauthBody.code).toBe("TENANT_ACCESS_DENIED");

      const badMethodRes = await handleLightRagAction({
        request: new Request(`https://studio.local${R05_F28_ROUTE}`, {
          method: "PUT",
          headers: {
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route",
          },
        }),
      });
      expect(badMethodRes.status).toBe(405);
    });
  });
});

import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r24-hybrid-lexical-vector-search-adapter";
import {
  ADAPTER_ROUTE,
  BM25_B,
  BM25_K1,
  CLOUD_EVENT_TYPE,
  CONTRACT_ID,
  CONTRACT_OWNER,
  R24HybridLexicalVectorSearchAdapter,
  SYNC_CHECKPOINT_ENTITY,
  defaultHybridSearchAdapter,
  quantizeVectorInt8,
  quantizedCosineSimilarity,
  validateOwn07HybridSearchRequest,
  validateOwn07IndexSyncRequest,
} from "../index";
import type {
  AdapterErrorBody,
  HybridSearchCloudEvent,
  HybridSearchSuccessBody,
  IndexSyncSuccessBody,
  SearchDocumentInput,
} from "../index";

const createSeededAdapter = (): R24HybridLexicalVectorSearchAdapter => {
  const adapter = new R24HybridLexicalVectorSearchAdapter();
  adapter.grantTenantAccess("actor-alpha", "tenant-alpha");
  adapter.grantTenantAccess("actor-beta", "tenant-beta");
  return adapter;
};

describe("R24 Hybrid Lexical-Vector Search Adapter (R05-F14 / OWN-07)", () => {
  describe("OWN-07 schema validation (contracts.search.hybrid.http.v1)", () => {
    it("accepts valid index/sync and hybrid search payloads and applies defaults", () => {
      const indexResult = validateOwn07IndexSyncRequest({
        contract: CONTRACT_ID,
        operation: "sync",
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "sync-001",
        cursor: "lsn-42",
        documents: [
          {
            id: "doc-1",
            title: "Edge Caching",
            content: "Cloudflare edge caching improves latency",
            vector: [0.9, 0.1, 0.2, 0.0],
            metadata: { category: "infra", published: true, tier: 1 },
          },
        ],
      });

      expect(indexResult.valid).toBe(true);
      if (indexResult.valid) {
        expect(indexResult.data.contract).toBe(CONTRACT_ID);
        expect(indexResult.data.operation).toBe("sync");
        expect(indexResult.data.cursor).toBe("lsn-42");
      }

      const searchResult = validateOwn07HybridSearchRequest({
        contract: CONTRACT_ID,
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "edge caching",
        queryVector: [0.85, 0.15, 0.1, 0.0],
        filters: { category: "infra", published: true },
        idempotencyKey: "search-trace-1",
      });

      expect(searchResult.valid).toBe(true);
      if (searchResult.valid) {
        expect(searchResult.data.limit).toBe(10);
        expect(searchResult.data.rrfK).toBe(60);
        expect(searchResult.data.lexicalWeight).toBe(0.5);
        expect(searchResult.data.vectorWeight).toBe(0.5);
      }
    });

    it("rejects malformed OWN-07 index and search payloads with detailed errors", () => {
      const badIndex = validateOwn07IndexSyncRequest({
        contract: "contracts.wrong.v9",
        tenantId: "",
        actorId: "   ",
        idempotencyKey: "",
        documents: [
          {
            id: "doc-1",
            title: "Bad Vector",
            content: "Contains NaN",
            vector: [1, Number.NaN],
          },
        ],
      });

      expect(badIndex.valid).toBe(false);
      if (!badIndex.valid) {
        expect(badIndex.errors.length).toBeGreaterThanOrEqual(4);
      }

      const badSearch = validateOwn07HybridSearchRequest({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "search",
        limit: 0,
        rrfK: 0,
        lexicalWeight: 0,
        vectorWeight: 0,
        queryVector: [Number.POSITIVE_INFINITY],
        filters: { nested: { invalid: true } },
      });

      expect(badSearch.valid).toBe(false);
      if (!badSearch.valid) {
        expect(badSearch.errors.length).toBeGreaterThanOrEqual(5);
      }
    });
  });

  describe("BM25 lexical scoring, int8 quantized vector ANN, and RRF fusion", () => {
    it("quantizes vectors to int8 bounds and preserves cosine similarity ordering", () => {
      const q1 = quantizeVectorInt8([1.0, 0.5, 0.0, -0.5]);
      const q2 = quantizeVectorInt8([0.95, 0.48, 0.02, -0.45]);
      const qOrthogonal = quantizeVectorInt8([0.0, 0.0, 1.0, 0.0]);

      expect(q1.values).toBeInstanceOf(Int8Array);
      for (let i = 0; i < q1.values.length; i += 1) {
        const val = q1.values[i] ?? 0;
        expect(val).toBeGreaterThanOrEqual(-127);
        expect(val).toBeLessThanOrEqual(127);
      }

      const closeSim = quantizedCosineSimilarity(q1, q2);
      const orthoSim = quantizedCosineSimilarity(q1, qOrthogonal);
      expect(closeSim).toBeGreaterThan(0.99);
      expect(Math.abs(orthoSim)).toBeLessThan(0.05);
    });

    it("fuses BM25 (k1=1.5, b=0.75) and int8 vector candidates via RRF and respects metadata filters", () => {
      expect(BM25_K1).toBe(1.5);
      expect(BM25_B).toBe(0.75);

      const adapter = createSeededAdapter();
      const indexRes = adapter.indexDocuments({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "idx-fusion-1",
        cursor: "cursor-1",
        documents: [
          {
            id: "doc-both",
            title: "Hybrid Search Architecture",
            content:
              "Hybrid search combines BM25 lexical relevance with vector similarity using RRF.",
            vector: [0.8, 0.6, 0.0, 0.0],
            metadata: { locale: "en", published: true },
          },
          {
            id: "doc-lexical-only",
            title: "BM25 Lexical Tuning",
            content:
              "BM25 lexical scoring with term frequency and inverse document frequency.",
            vector: [0.0, 0.0, 0.0, 1.0],
            metadata: { locale: "en", published: true },
          },
          {
            id: "doc-vector-only",
            title: "Semantic Embeddings",
            content:
              "Dense embeddings capture semantic meaning across synonyms.",
            vector: [1.0, 0.0, 0.0, 0.0],
            metadata: { locale: "en", published: true },
          },
          {
            id: "doc-filtered-out",
            title: "Hybrid Search Draft",
            content: "Hybrid search draft document that is unpublished.",
            vector: [1.0, 0.0, 0.0, 0.0],
            metadata: { locale: "en", published: false },
          },
        ],
      });

      expect(indexRes.status).toBe(201);

      const searchRes = adapter.hybridSearch({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "hybrid search BM25",
        queryVector: [1.0, 0.0, 0.0, 0.0],
        limit: 5,
        rrfK: 60,
        lexicalWeight: 0.5,
        vectorWeight: 0.5,
        filters: { published: true },
      });

      expect(searchRes.status).toBe(200);
      expect(searchRes.body.ok).toBe(true);
      if (searchRes.body.ok) {
        expect(searchRes.body.mode).toBe("hybrid");
        expect(searchRes.body.degraded).toBe(false);
        expect(searchRes.body.fallbackReason).toBeNull();
        expect(searchRes.body.hits.map((hit) => hit.id)).not.toContain(
          "doc-filtered-out"
        );

        const topHit = searchRes.body.hits[0];
        expect(topHit?.id).toBe("doc-both");
        expect(topHit?.lexicalRank).toBe(1);
        expect(topHit?.vectorRank).toBe(2);

        const expectedRrf = Number(
          (0.5 / (60 + 1) + 0.5 / (60 + 2)).toFixed(6)
        );
        expect(topHit?.rrfScore).toBe(expectedRrf);
      }
    });
  });

  describe("[SES-1] Strict tenant isolation & ReBAC IDOR 403 denial", () => {
    it("prevents cross-tenant document leakage and denies IDOR access with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = createSeededAdapter();

      adapter.indexDocuments({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "alpha-1",
        documents: [
          {
            id: "alpha-secret",
            title: "Alpha Quarterly Roadmap",
            content: "Confidential roadmap for tenant alpha",
            vector: [1.0, 0.0, 0.0, 0.0],
          },
        ],
      });

      adapter.indexDocuments({
        tenantId: "tenant-beta",
        actorId: "actor-beta",
        idempotencyKey: "beta-1",
        documents: [
          {
            id: "beta-secret",
            title: "Beta Quarterly Roadmap",
            content: "Confidential roadmap for tenant beta",
            vector: [1.0, 0.0, 0.0, 0.0],
          },
        ],
      });

      const alphaSearch = adapter.hybridSearch({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "confidential roadmap",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      });

      expect(alphaSearch.status).toBe(200);
      if (alphaSearch.body.ok) {
        expect(alphaSearch.body.hits).toHaveLength(1);
        expect(alphaSearch.body.hits[0]?.id).toBe("alpha-secret");
        expect(alphaSearch.body.hits[0]?.tenantId).toBe("tenant-alpha");
      }

      const idorByGrant = adapter.hybridSearch({
        tenantId: "tenant-beta",
        actorId: "actor-alpha",
        query: "confidential roadmap",
      });
      expect(idorByGrant.status).toBe(403);
      expect(idorByGrant.body.ok).toBe(false);
      if (!idorByGrant.body.ok) {
        expect(idorByGrant.body.error.code).toBe("TENANT_ACCESS_DENIED");
      }

      const idorByHeader = adapter.indexDocuments(
        {
          tenantId: "tenant-alpha",
          actorId: "actor-alpha",
          idempotencyKey: "idor-header-1",
          documents: [
            {
              id: "x",
              title: "Spoofed",
              content: "Spoofed content",
            },
          ],
        },
        { actorTenantId: "tenant-beta" }
      );
      expect(idorByHeader.status).toBe(403);
      if (!idorByHeader.body.ok) {
        expect(idorByHeader.body.error.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Sync checkpoints, idempotency replay, and 409 conflict", () => {
    it("tracks rj_webstudio_search_sync_checkpoints_f14, replays identical keys, and returns 409 on payload mismatch", () => {
      const adapter = createSeededAdapter();
      const basePayload = {
        operation: "sync" as const,
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "sync-idem-100",
        cursor: "cursor-100",
        documents: [
          {
            id: "doc-100",
            title: "Design Tokens",
            content: "CSS design tokens for webstudio themes",
            vector: [0.3, 0.7, 0.2, 0.1],
          },
        ],
      };

      const first = adapter.indexDocuments(basePayload);
      expect(first.status).toBe(201);
      expect(first.body.ok).toBe(true);
      if (!first.body.ok) {
        return;
      }
      expect(first.body.idempotentReplay).toBe(false);
      expect(first.body.entity).toBe(SYNC_CHECKPOINT_ENTITY);
      expect(first.body.checkpoint.entity).toBe(SYNC_CHECKPOINT_ENTITY);
      expect(first.body.checkpoint.cursor).toBe("cursor-100");

      const replay = adapter.indexDocuments(basePayload);
      expect(replay.status).toBe(200);
      expect(replay.body.ok).toBe(true);
      if (replay.body.ok) {
        expect(replay.body.idempotentReplay).toBe(true);
        expect(replay.body.checkpoint.checkpointId).toBe(
          first.body.checkpoint.checkpointId
        );
      }

      const conflict = adapter.indexDocuments({
        ...basePayload,
        documents: [
          {
            id: "doc-100",
            title: "Mutated Title",
            content: "Different payload under the same idempotency key",
          },
        ],
      });
      expect(conflict.status).toBe(409);
      expect(conflict.body.ok).toBe(false);
      if (!conflict.body.ok) {
        expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
      }

      const checkpoints = adapter.getCheckpoints("tenant-alpha", "actor-alpha");
      expect(checkpoints.status).toBe(200);
      if (checkpoints.body.ok) {
        expect(checkpoints.body.checkpoints).toHaveLength(1);
        expect(checkpoints.body.checkpoints[0]?.checkpointId).toBe(
          first.body.checkpoint.checkpointId
        );
      }
    });
  });

  describe("[SES-2] Degraded fallback mode & [SES-3] CloudEvents emission", () => {
    it("falls back to local BM25 lexical-only search when R24 vector engine is unavailable and emits CloudEvents", () => {
      const capturedEvents: HybridSearchCloudEvent[] = [];
      const adapter = new R24HybridLexicalVectorSearchAdapter({
        onEvent: (event) => {
          capturedEvents.push(event);
        },
        upstreamVectorBackend: {
          isAvailable: () => false,
          unavailableReason: () => "R24_MEILI_VECTOR_CLUSTER_TIMEOUT",
        },
      });
      adapter.grantTenantAccess("actor-alpha", "tenant-alpha");

      adapter.indexDocuments({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "degraded-idx-1",
        documents: [
          {
            id: "doc-bm25",
            title: "Resilient Fallback Search",
            content: "Local BM25 fallback handles vector outages gracefully",
            vector: [0.1, 0.9, 0.0, 0.0],
          },
          {
            id: "doc-vec-only",
            title: "Unrelated Topic",
            content: "Completely unrelated text with matching vector",
            vector: [0.99, 0.01, 0.0, 0.0],
          },
        ],
      });

      const res = adapter.hybridSearch({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "BM25 fallback outages",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      });

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      if (res.body.ok) {
        expect(res.body.degraded).toBe(true);
        expect(res.body.mode).toBe("lexical_fallback");
        expect(res.body.fallbackReason).toBe(
          "R24_MEILI_VECTOR_CLUSTER_TIMEOUT"
        );
        expect(res.body.hits).toHaveLength(1);
        expect(res.body.hits[0]?.id).toBe("doc-bm25");
        expect(res.body.hits[0]?.vectorRank).toBeNull();
        expect(res.body.hits[0]?.vectorScore).toBe(0);

        expect(res.body.event.specversion).toBe("1.0");
        expect(res.body.event.type).toBe(CLOUD_EVENT_TYPE);
        expect(res.body.event.source).toBe(ADAPTER_ROUTE);
        expect(res.body.event.data.owner).toBe(CONTRACT_OWNER);
        expect(res.body.event.data.degraded).toBe(true);
        expect(res.body.event.data.fallbackReason).toBe(
          "R24_MEILI_VECTOR_CLUSTER_TIMEOUT"
        );
      }

      expect(capturedEvents).toHaveLength(2);
      expect(adapter.getEmittedEvents()).toHaveLength(2);
    });

    it("falls back automatically if upstream vector scoring throws at runtime", () => {
      const adapter = new R24HybridLexicalVectorSearchAdapter({
        upstreamVectorBackend: {
          isAvailable: () => true,
          scoreCandidates: () => {
            throw new Error("MEILI_VECTOR_RPC_503");
          },
        },
      });
      adapter.grantTenantAccess("actor-alpha", "tenant-alpha");

      adapter.indexDocuments({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "throw-idx-1",
        documents: [
          {
            id: "doc-1",
            title: "Graceful Degradation",
            content: "Automatic lexical fallback on RPC 503",
            vector: [1.0, 0.0, 0.0, 0.0],
          },
        ],
      });

      const res = adapter.hybridSearch({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        query: "lexical fallback",
        queryVector: [1.0, 0.0, 0.0, 0.0],
      });

      expect(res.status).toBe(200);
      if (res.body.ok) {
        expect(res.body.degraded).toBe(true);
        expect(res.body.mode).toBe("lexical_fallback");
        expect(res.body.fallbackReason).toBe("MEILI_VECTOR_RPC_503");
        expect(res.body.hits[0]?.id).toBe("doc-1");
      }
    });
  });

  describe("SLA benchmark (< 45ms P95 hybrid search latency)", () => {
    it("achieves P95 hybrid search latency strictly below 45ms across 250 indexed documents", () => {
      const adapter = createSeededAdapter();
      const dimensions = 64;
      const docs: SearchDocumentInput[] = [];

      for (let i = 0; i < 250; i += 1) {
        const vector: number[] = [];
        for (let d = 0; d < dimensions; d += 1) {
          vector.push(Math.sin((i + 1) * (d + 1) * 0.13));
        }
        docs.push({
          id: `bench-doc-${String(i)}`,
          title: `Webstudio Component ${String(i)} Layout Grid`,
          content: `Responsive grid system token ${String(i % 15)} with hybrid search vector indexing and BM25 ranking`,
          vector,
          metadata: { group: i % 5, published: true },
        });
      }

      const indexRes = adapter.indexDocuments({
        tenantId: "tenant-alpha",
        actorId: "actor-alpha",
        idempotencyKey: "bench-seed-250",
        documents: docs,
      });
      expect(indexRes.status).toBe(201);

      const queryVector: number[] = [];
      for (let d = 0; d < dimensions; d += 1) {
        queryVector.push(Math.sin(7 * (d + 1) * 0.13));
      }

      const latenciesMs: number[] = [];
      const iterations = 60;
      for (let i = 0; i < iterations; i += 1) {
        const start = performance.now();
        const result = adapter.hybridSearch({
          tenantId: "tenant-alpha",
          actorId: "actor-alpha",
          query: `responsive grid token ${String(i % 15)} hybrid search`,
          queryVector,
          limit: 10,
          filters: { published: true },
        });
        const elapsed = performance.now() - start;
        expect(result.status).toBe(200);
        latenciesMs.push(elapsed);
      }

      latenciesMs.sort((a, b) => a - b);
      const p95Index = Math.min(
        latenciesMs.length - 1,
        Math.ceil(latenciesMs.length * 0.95) - 1
      );
      const p95Ms = latenciesMs[p95Index] ?? Number.POSITIVE_INFINITY;

      expect(p95Ms).toBeLessThan(45);
    });
  });

  describe("Remix loader/action HTTP route contract", () => {
    it("handles health, POST index, POST hybrid search, GET search, checkpoints, 403 IDOR, and 405", async () => {
      defaultHybridSearchAdapter.grantTenantAccess(
        "route-actor-1",
        "route-tenant-1"
      );

      const healthRes = await loader({
        request: new Request(
          `https://webstudio.local${ADAPTER_ROUTE}?view=health`
        ),
      });
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as {
        readonly contract: string;
        readonly entity: string;
        readonly eventType: string;
      };
      expect(healthBody.contract).toBe(CONTRACT_ID);
      expect(healthBody.entity).toBe(SYNC_CHECKPOINT_ENTITY);
      expect(healthBody.eventType).toBe(CLOUD_EVENT_TYPE);

      const indexReq = new Request(`https://webstudio.local${ADAPTER_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-actor-tenant-id": "route-tenant-1",
          "x-idempotency-key": "route-sync-1",
        },
        body: JSON.stringify({
          contract: CONTRACT_ID,
          operation: "index",
          tenantId: "route-tenant-1",
          actorId: "route-actor-1",
          documents: [
            {
              id: "route-doc-1",
              title: "Remix Hybrid Route",
              content: "Server loader and action route for hybrid search",
              vector: [0.8, 0.2, 0.1, 0.0],
              metadata: { area: "api" },
            },
          ],
        }),
      });
      const indexRes = await action({ request: indexReq });
      expect(indexRes.status).toBe(201);
      const indexBody = (await indexRes.json()) as IndexSyncSuccessBody;
      expect(indexBody.ok).toBe(true);
      expect(indexBody.checkpoint.indexedDocumentIds).toEqual(["route-doc-1"]);

      const searchPostRes = await action({
        request: new Request(`https://webstudio.local${ADAPTER_ROUTE}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-actor-tenant-id": "route-tenant-1",
          },
          body: JSON.stringify({
            contract: CONTRACT_ID,
            operation: "search",
            tenantId: "route-tenant-1",
            actorId: "route-actor-1",
            query: "Remix hybrid search",
            queryVector: [0.8, 0.2, 0.1, 0.0],
          }),
        }),
      });
      expect(searchPostRes.status).toBe(200);
      const searchPostBody =
        (await searchPostRes.json()) as HybridSearchSuccessBody;
      expect(searchPostBody.ok).toBe(true);
      expect(searchPostBody.hits[0]?.id).toBe("route-doc-1");

      const searchGetRes = await loader({
        request: new Request(
          `https://webstudio.local${ADAPTER_ROUTE}?tenantId=route-tenant-1&actorId=route-actor-1&query=Remix+hybrid&queryVector=[0.8,0.2,0.1,0.0]`,
          {
            headers: { "x-actor-tenant-id": "route-tenant-1" },
          }
        ),
      });
      expect(searchGetRes.status).toBe(200);
      const searchGetBody =
        (await searchGetRes.json()) as HybridSearchSuccessBody;
      expect(searchGetBody.hits[0]?.id).toBe("route-doc-1");

      const checkpointsRes = await loader({
        request: new Request(
          `https://webstudio.local${ADAPTER_ROUTE}?view=checkpoints&tenantId=route-tenant-1&actorId=route-actor-1`,
          {
            headers: { "x-actor-tenant-id": "route-tenant-1" },
          }
        ),
      });
      expect(checkpointsRes.status).toBe(200);

      const idorRes = await loader({
        request: new Request(
          `https://webstudio.local${ADAPTER_ROUTE}?tenantId=route-tenant-1&actorId=route-actor-1&query=Remix`,
          {
            headers: { "x-actor-tenant-id": "other-tenant" },
          }
        ),
      });
      expect(idorRes.status).toBe(403);
      const idorBody = (await idorRes.json()) as AdapterErrorBody;
      expect(idorBody.error.code).toBe("TENANT_ACCESS_DENIED");

      const badMethodRes = await action({
        request: new Request(`https://webstudio.local${ADAPTER_ROUTE}`, {
          method: "DELETE",
        }),
      });
      expect(badMethodRes.status).toBe(405);
    });
  });
});

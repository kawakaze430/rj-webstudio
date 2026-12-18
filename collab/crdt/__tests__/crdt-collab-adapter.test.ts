import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r11-crdt-multiplayer-co-editing-presence";
import {
  R11_CRDT_CLOUD_EVENT_TYPE,
  R11_CRDT_CONTRACT_ID,
  R11_CRDT_ENTITY_NAME,
  R11_CRDT_ROUTE_PATH,
  R11_CRDT_SLA_P95_MS,
  computeCrdtStateHash,
  createEmptyCrdtState,
  createR11CrdtCollabAdapter,
  materializeLwwValues,
  materializeRgaSequences,
  mergeCrdtDelta,
  validateOwn06Payload,
} from "../index";
import type {
  CloudEventEnvelope,
  CrdtDeltaOp,
  Own06RequestPayload,
  RebacAuthContext,
  StateVector,
} from "../index";

const makeAuth = (tenantId: string, actorId: string): RebacAuthContext => {
  return {
    tenantId,
    actorId,
    permissions: ["collab:read", "collab:write"],
  };
};

const makePayload = (
  overrides: Partial<Own06RequestPayload> = {}
): Own06RequestPayload => {
  return {
    contract: R11_CRDT_CONTRACT_ID,
    operation: "sync_delta",
    tenantId: "tenant-alpha",
    actorId: "actor-1",
    documentId: "doc-home-01",
    clientId: "client-1",
    stateVector: { "client-1": 1 },
    deltaOps: [
      {
        opId: "op-1",
        kind: "lww_set",
        targetKey: "hero.title",
        lamport: 1,
        clientId: "client-1",
        value: "Welcome to Studio",
      },
    ],
    cursor: { x: 120, y: 240, nodeId: "node-hero", color: "#2563eb" },
    idempotencyKey: "idem-001",
    ...overrides,
  };
};

describe("R05-F22: R11 CRDT Multiplayer Co-Editing & Presence", () => {
  describe("OWN-06 (contracts.collab.yjs.ws.v1) schema validation", () => {
    it("accepts a valid OWN-06 delta sync payload", () => {
      const result = validateOwn06Payload(makePayload(), 1_700_000_000_000);
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.contract).toBe(R11_CRDT_CONTRACT_ID);
        expect(result.data.tenantId).toBe("tenant-alpha");
        expect(result.data.deltaOps).toHaveLength(1);
      }
    });

    it("rejects malformed payloads, wrong contract version, negative clocks, and invalid ops", () => {
      const invalid = validateOwn06Payload({
        contract: "contracts.collab.invalid.v0",
        operation: "unknown_op",
        tenantId: "",
        actorId: "actor-1",
        documentId: "doc-1",
        clientId: "client-1",
        stateVector: { "client-1": -3 },
        deltaOps: [
          {
            opId: "op-bad",
            kind: "rga_delete",
            targetKey: "blocks",
            lamport: -1,
            clientId: "client-1",
          },
        ],
        cursor: { x: Number.NaN, y: 10 },
        idempotencyKey: "",
      });

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.errors.length).toBeGreaterThanOrEqual(6);
      }
    });
  });

  describe("Deterministic CRDT convergence across 25 concurrent editors", () => {
    it("converges commutatively, associatively, and idempotently for LWW and RGA ops", () => {
      const editorCount = 25;
      const batches: Array<{ vector: StateVector; ops: CrdtDeltaOp[] }> = [];

      for (let i = 1; i <= editorCount; i += 1) {
        const clientId = `editor-${String(i).padStart(2, "0")}`;
        const ops: CrdtDeltaOp[] = [
          {
            opId: `lww-${clientId}-1`,
            kind: "lww_set",
            targetKey: "canvas.theme",
            lamport: i % 5,
            clientId,
            value: `theme-${clientId}`,
          },
          {
            opId: `rga-${clientId}-1`,
            kind: "rga_insert",
            targetKey: "page.blocks",
            lamport: i,
            clientId,
            afterId: null,
            value: `block-${clientId}`,
          },
        ];
        if (i % 5 === 0) {
          ops.push({
            opId: `del-${clientId}-1`,
            kind: "rga_delete",
            targetKey: "page.blocks",
            lamport: i + 1,
            clientId,
            targetOpId: `rga-${clientId}-1`,
          });
        }
        batches.push({
          vector: { [clientId]: i + 1 },
          ops,
        });
      }

      // Forward order
      let forward = createEmptyCrdtState();
      for (const batch of batches) {
        forward = mergeCrdtDelta(forward, batch.vector, batch.ops);
      }

      // Reverse order
      let reverse = createEmptyCrdtState();
      for (let i = batches.length - 1; i >= 0; i -= 1) {
        const batch = batches[i];
        if (batch !== undefined) {
          reverse = mergeCrdtDelta(reverse, batch.vector, batch.ops);
        }
      }

      // Interleaved with duplicate deliveries (idempotency)
      let duplicated = createEmptyCrdtState();
      const oddFirst = [
        ...batches.filter((_, idx) => idx % 2 === 1),
        ...batches.filter((_, idx) => idx % 2 === 0),
        ...batches.slice(0, 10),
      ];
      for (const batch of oddFirst) {
        duplicated = mergeCrdtDelta(duplicated, batch.vector, batch.ops);
      }

      const forwardHash = computeCrdtStateHash(forward);
      const reverseHash = computeCrdtStateHash(reverse);
      const duplicatedHash = computeCrdtStateHash(duplicated);

      expect(forwardHash).toBe(reverseHash);
      expect(forwardHash).toBe(duplicatedHash);
      expect(materializeLwwValues(forward)).toEqual(
        materializeLwwValues(reverse)
      );
      expect(materializeRgaSequences(forward)).toEqual(
        materializeRgaSequences(reverse)
      );
      // 25 inserted - 5 tombstoned = 20 live blocks
      expect(materializeRgaSequences(forward)["page.blocks"]).toHaveLength(20);
      expect(Object.keys(forward.stateVector)).toHaveLength(25);
    });

    it("compacts snapshots while preserving live LWW and RGA state", async () => {
      const adapter = createR11CrdtCollabAdapter();
      const auth = makeAuth("tenant-alpha", "actor-1");

      const first = await adapter.handleMutation(
        makePayload({
          idempotencyKey: "compact-1",
          deltaOps: [
            {
              opId: "n1",
              kind: "rga_insert",
              targetKey: "list",
              lamport: 1,
              clientId: "client-1",
              afterId: null,
              value: "A",
            },
            {
              opId: "n2",
              kind: "rga_insert",
              targetKey: "list",
              lamport: 2,
              clientId: "client-1",
              afterId: "n1",
              value: "B",
            },
            {
              opId: "d2",
              kind: "rga_delete",
              targetKey: "list",
              lamport: 3,
              clientId: "client-1",
              targetOpId: "n2",
            },
          ],
        }),
        auth
      );
      expect(first.ok).toBe(true);

      const compacted = await adapter.handleMutation(
        makePayload({
          operation: "compact_snapshot",
          idempotencyKey: "compact-2",
          deltaOps: [],
        }),
        auth
      );

      expect(compacted.ok).toBe(true);
      if (compacted.ok) {
        expect(compacted.compactionEpoch).toBe(1);
        expect(compacted.rgaSequences.list).toEqual(["A"]);
      }

      const raw = adapter.getRawSnapshotRecord("tenant-alpha", "doc-home-01");
      expect(raw?.entity).toBe(R11_CRDT_ENTITY_NAME);
      expect(raw?.compactedAt).not.toBeNull();
      expect(raw?.state.rgaNodes.n2).toBeUndefined();
    });
  });

  describe("Presence heartbeats and TTL eviction for 25+ concurrent editors", () => {
    it("tracks 28 concurrent editors and evicts expired entries past TTL", async () => {
      let clockMs = 1_700_000_000_000;
      const adapter = createR11CrdtCollabAdapter({
        defaultPresenceTtlMs: 10_000,
        now: () => clockMs,
      });

      for (let i = 1; i <= 28; i += 1) {
        const clientId = `client-${i}`;
        const actorId = `actor-${i}`;
        const res = await adapter.handleMutation(
          makePayload({
            operation: "presence_heartbeat",
            actorId,
            clientId,
            stateVector: { [clientId]: 1 },
            deltaOps: [],
            cursor: { x: i * 10, y: i * 20, label: actorId },
            idempotencyKey: `hb-${i}`,
            ttlMs: i <= 10 ? 5_000 : 20_000,
            timestampMs: clockMs,
          }),
          makeAuth("tenant-alpha", actorId)
        );
        expect(res.ok).toBe(true);
      }

      const beforeEvict = adapter.evictExpiredPresence(
        "tenant-alpha",
        "doc-home-01",
        clockMs + 2_000
      );
      expect(beforeEvict).toHaveLength(28);

      clockMs += 6_000;
      const afterPartialEvict = adapter.evictExpiredPresence(
        "tenant-alpha",
        "doc-home-01",
        clockMs
      );
      expect(afterPartialEvict).toHaveLength(18);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant mutation and cross-tenant document reads with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createR11CrdtCollabAdapter();

      const created = await adapter.handleMutation(
        makePayload({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          documentId: "doc-secret-99",
          idempotencyKey: "seed-1",
        }),
        makeAuth("tenant-alpha", "actor-a")
      );
      expect(created.ok).toBe(true);

      // Attacker from tenant-beta tries to write to tenant-alpha's document (IDOR)
      const idorWrite = await adapter.handleMutation(
        makePayload({
          tenantId: "tenant-beta",
          actorId: "actor-b",
          documentId: "doc-secret-99",
          idempotencyKey: "idor-write-1",
        }),
        makeAuth("tenant-beta", "actor-b")
      );
      expect(idorWrite.ok).toBe(false);
      if (!idorWrite.ok) {
        expect(idorWrite.status).toBe(403);
        expect(idorWrite.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      // Attacker with tenant-beta header tries to impersonate tenant-alpha payload
      const mismatchedTenant = await adapter.handleMutation(
        makePayload({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          documentId: "doc-secret-99",
          idempotencyKey: "idor-write-2",
        }),
        makeAuth("tenant-beta", "actor-b")
      );
      expect(mismatchedTenant.ok).toBe(false);
      if (!mismatchedTenant.ok) {
        expect(mismatchedTenant.status).toBe(403);
        expect(mismatchedTenant.errorCode).toBe("TENANT_ACCESS_DENIED");
      }

      // Cross-tenant read denied
      const idorRead = adapter.getDocumentSnapshot(
        "tenant-alpha",
        "doc-secret-99",
        makeAuth("tenant-beta", "actor-b")
      );
      expect(idorRead.ok).toBe(false);
      if (!idorRead.ok) {
        expect(idorRead.status).toBe(403);
        expect(idorRead.errorCode).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without duplicate events and returns 409 on payload conflict", async () => {
      const adapter = createR11CrdtCollabAdapter();
      const auth = makeAuth("tenant-alpha", "actor-1");
      const payload = makePayload({ idempotencyKey: "idem-replay-1" });

      const first = await adapter.handleMutation(payload, auth);
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.idempotentReplay).toBe(false);
        expect(first.revision).toBe(1);
      }
      expect(adapter.getEmittedEvents()).toHaveLength(1);

      const replay = await adapter.handleMutation(payload, auth);
      expect(replay.ok).toBe(true);
      if (replay.ok) {
        expect(replay.idempotentReplay).toBe(true);
        expect(replay.revision).toBe(1);
      }
      expect(adapter.getEmittedEvents()).toHaveLength(1);

      const conflict = await adapter.handleMutation(
        makePayload({
          idempotencyKey: "idem-replay-1",
          deltaOps: [
            {
              opId: "op-different",
              kind: "lww_set",
              targetKey: "hero.title",
              lamport: 2,
              clientId: "client-1",
              value: "Conflicting Edit",
            },
          ],
        }),
        auth
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.errorCode).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("buffers deltas locally with degraded=true and emits CloudEvent when R11 Yjs WS relay is down", async () => {
      const capturedEvents: CloudEventEnvelope[] = [];
      const adapter = createR11CrdtCollabAdapter({
        relayClient: {
          broadcastDelta: () => {
            throw new Error("ECONNREFUSED ws://r11-yjs-relay:8443");
          },
        },
        onCloudEvent: (event) => {
          capturedEvents.push(event);
        },
      });

      const res = await adapter.handleMutation(
        makePayload({ idempotencyKey: "degraded-1" }),
        makeAuth("tenant-alpha", "actor-1")
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.degraded).toBe(true);
        expect(res.fallbackReason).toContain("R11_YJS_WS_RELAY_UNAVAILABLE");
        expect(res.bufferedDeltaCount).toBe(1);
        expect(res.lwwValues["hero.title"]).toBe("Welcome to Studio");
      }

      expect(capturedEvents).toHaveLength(1);
      const event = capturedEvents[0];
      expect(event?.specversion).toBe("1.0");
      expect(event?.type).toBe(R11_CRDT_CLOUD_EVENT_TYPE);
      expect(event?.source).toBe(R11_CRDT_ROUTE_PATH);
      expect(event?.data.entity).toBe(R11_CRDT_ENTITY_NAME);
      expect(event?.data.degraded).toBe(true);
      expect(event?.data.fallbackReason).toContain(
        "R11_YJS_WS_RELAY_UNAVAILABLE"
      );
    });
  });

  describe("SLA benchmark (< 40ms P95 across 25 concurrent editors)", () => {
    it("sustains P95 edit propagation strictly below 40ms across 25 concurrent editors", async () => {
      const adapter = createR11CrdtCollabAdapter();
      const latenciesMs: number[] = [];

      const editorCount = 25;
      const rounds = 4;

      for (let round = 1; round <= rounds; round += 1) {
        const roundPromises: Array<Promise<void>> = [];
        for (let editor = 1; editor <= editorCount; editor += 1) {
          const clientId = `bench-client-${editor}`;
          const actorId = `bench-actor-${editor}`;
          const task = async (): Promise<void> => {
            const start = performance.now();
            const res = await adapter.handleMutation(
              makePayload({
                tenantId: "tenant-bench",
                actorId,
                documentId: "doc-bench-25",
                clientId,
                stateVector: { [clientId]: round },
                deltaOps: [
                  {
                    opId: `bench-op-${editor}-${round}`,
                    kind: "lww_set",
                    targetKey: `node.${editor}.text`,
                    lamport: round * 100 + editor,
                    clientId,
                    value: `edit-${editor}-${round}`,
                  },
                ],
                cursor: { x: editor * 5, y: round * 10 },
                idempotencyKey: `bench-idem-${editor}-${round}`,
              }),
              makeAuth("tenant-bench", actorId)
            );
            const elapsed = performance.now() - start;
            expect(res.ok).toBe(true);
            latenciesMs.push(elapsed);
          };
          roundPromises.push(task());
        }
        await Promise.all(roundPromises);
      }

      const sorted = [...latenciesMs].sort((a, b) => a - b);
      const p95Index = Math.min(
        sorted.length - 1,
        Math.ceil(sorted.length * 0.95) - 1
      );
      const p95Ms = sorted[p95Index] ?? Number.POSITIVE_INFINITY;

      expect(latenciesMs).toHaveLength(editorCount * rounds);
      expect(p95Ms).toBeLessThan(R11_CRDT_SLA_P95_MS);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("handles POST action and GET loader with tenant isolation and degraded header drill", async () => {
      const postReq = new Request(
        `https://studio.local${R11_CRDT_ROUTE_PATH}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route-1",
            "x-r11-relay-status": "unavailable",
          },
          body: JSON.stringify(
            makePayload({
              tenantId: "tenant-route",
              actorId: "actor-route-1",
              documentId: "doc-route-1",
              clientId: "client-route-1",
              idempotencyKey: "route-idem-1",
            })
          ),
        }
      );

      const actionRes = await routeAction({ request: postReq });
      expect(actionRes.status).toBe(200);
      const actionJson = (await actionRes.json()) as {
        ok: boolean;
        degraded: boolean;
        entity: string;
        revision: number;
      };
      expect(actionJson.ok).toBe(true);
      expect(actionJson.degraded).toBe(true);
      expect(actionJson.entity).toBe(R11_CRDT_ENTITY_NAME);
      expect(actionJson.revision).toBe(1);

      const getReq = new Request(
        `https://studio.local${R11_CRDT_ROUTE_PATH}?tenantId=tenant-route&documentId=doc-route-1`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-route",
            "x-actor-id": "actor-route-1",
          },
        }
      );
      const loaderRes = await routeLoader({ request: getReq });
      expect(loaderRes.status).toBe(200);
      const loaderJson = (await loaderRes.json()) as {
        ok: boolean;
        revision: number;
        activeEditorCount: number;
      };
      expect(loaderJson.ok).toBe(true);
      expect(loaderJson.revision).toBe(1);
      expect(loaderJson.activeEditorCount).toBe(1);

      const unauthorizedGet = new Request(
        `https://studio.local${R11_CRDT_ROUTE_PATH}?tenantId=tenant-route&documentId=doc-route-1`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-intruder",
            "x-actor-id": "actor-intruder",
          },
        }
      );
      const deniedRes = await routeLoader({ request: unauthorizedGet });
      expect(deniedRes.status).toBe(403);
    });
  });
});

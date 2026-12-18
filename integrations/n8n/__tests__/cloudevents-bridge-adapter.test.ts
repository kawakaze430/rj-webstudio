import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import * as routeModule from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r03-cloudevents-durable-workflow-bridge";
import {
  ACTOR_HEADER,
  BRIDGE_EVENT_TYPE,
  CONTRACT_ID,
  ENQUEUE_SLA_MS,
  FEATURE_ID,
  HMAC_SIGNATURE_HEADER,
  HMAC_TIMESTAMP_HEADER,
  IDEMPOTENCY_KEY_HEADER,
  OUTBOX_ENTITY,
  OWNERSHIP_CONTRACT,
  ROUTE_PATH,
  TENANT_HEADER,
  computeNextRetryDelayMs,
  createR03CloudEventsBridgeAdapter,
  defaultR03CloudEventsBridgeAdapter,
  handleR03CloudEventsBridgeAction,
  handleR03CloudEventsBridgeLoader,
  validateCloudEventEnvelope,
  verifyHmacSha256Signature,
} from "../index";
import type {
  BridgeEmittedEvent,
  CloudEventV1Envelope,
  RebacPrincipal,
  WorkflowBusSink,
  WorkflowDispatchRequest,
} from "../index";

const makeValidEnvelope = (
  overrides: Partial<CloudEventV1Envelope> = {}
): CloudEventV1Envelope => ({
  specversion: "1.0",
  id: "evt_r05_f13_001",
  source: "/rj_webstudio/builder/publish",
  type: "com.atelier.r05.site.published.v1",
  time: "2026-12-18T00:00:00.000Z",
  datacontenttype: "application/json",
  tenantId: "tenant_alpha",
  actorId: "actor_alice",
  workflowKey: "wf.site_publish.v1",
  data: {
    siteId: "site_42",
    environment: "production",
    revision: 7,
  },
  idempotencyKey: "idem_site_42_rev_7",
  ...overrides,
});

const principalAlpha: RebacPrincipal = {
  actorId: "actor_alice",
  tenantId: "tenant_alpha",
  roles: ["workflow_operator"],
};

const principalBeta: RebacPrincipal = {
  actorId: "actor_bob",
  tenantId: "tenant_beta",
  roles: ["workflow_operator"],
};

describe("R05-F13: R03 CloudEvents & Durable Workflow Bridge (OWN-05)", () => {
  beforeEach(() => {
    defaultR03CloudEventsBridgeAdapter.reset();
  });

  describe("OWN-05 CloudEvents v1.0 envelope validation", () => {
    it("accepts a strictly compliant OWN-05 CloudEvents v1.0 envelope", () => {
      const envelope = makeValidEnvelope({
        subject: "site_42",
        correlationId: "corr_abc_123",
      });
      const result = validateCloudEventEnvelope(envelope);
      expect(result.valid).toBe(true);
      if (result.valid) {
        expect(result.envelope.specversion).toBe("1.0");
        expect(result.envelope.workflowKey).toBe("wf.site_publish.v1");
        expect(result.envelope.subject).toBe("site_42");
        expect(result.envelope.correlationId).toBe("corr_abc_123");
      }
    });

    it("rejects non-object payloads and invalid required fields", () => {
      const nonObjectResult = validateCloudEventEnvelope("not-an-object");
      expect(nonObjectResult.valid).toBe(false);

      const invalidEnvelope = {
        specversion: "0.3",
        id: "",
        source: "   ",
        type: "",
        time: "not-a-timestamp",
        datacontenttype: "json",
        tenantId: "",
        actorId: "",
        workflowKey: "invalid key with spaces!",
        data: ["array-not-object"],
        idempotencyKey: "",
      };

      const result = validateCloudEventEnvelope(invalidEnvelope);
      expect(result.valid).toBe(false);
      if (!result.valid) {
        expect(result.errors.length).toBeGreaterThanOrEqual(10);
      }
    });

    it("returns 400 INVALID_CLOUDEVENT_ENVELOPE when adapter receives malformed envelope", async () => {
      const adapter = createR03CloudEventsBridgeAdapter();
      const response = await adapter.enqueueAndDispatch(
        { specversion: "2.0" },
        principalAlpha
      );
      expect(response.ok).toBe(false);
      if (!response.ok) {
        expect(response.status).toBe(400);
        expect(response.code).toBe("INVALID_CLOUDEVENT_ENVELOPE");
      }
    });
  });

  describe("HMAC-SHA256 signature generation & verification", () => {
    it("signs outbound R03/n8n webhook requests with valid HMAC-SHA256 headers", async () => {
      const secret = "super-secret-r03-signing-key";
      const capturedRequests: WorkflowDispatchRequest[] = [];
      const sink: WorkflowBusSink = {
        dispatch: async (request) => {
          capturedRequests.push(request);
          return {
            ok: true,
            statusCode: 202,
            deliveryId: "del_hmac_001",
          };
        },
      };

      const adapter = createR03CloudEventsBridgeAdapter({
        hmacSecret: secret,
        sink,
        clock: () => Date.parse("2026-12-18T01:00:00.000Z"),
      });

      const result = await adapter.enqueueAndDispatch(
        makeValidEnvelope(),
        principalAlpha
      );

      expect(result.ok).toBe(true);
      expect(capturedRequests).toHaveLength(1);
      const dispatch = capturedRequests[0];
      expect(dispatch).toBeDefined();
      if (dispatch !== undefined) {
        const signature = dispatch.headers[HMAC_SIGNATURE_HEADER] ?? "";
        const timestamp = dispatch.headers[HMAC_TIMESTAMP_HEADER] ?? "";
        expect(signature.startsWith("sha256=")).toBe(true);
        expect(timestamp).toBe("1797555600");
        expect(
          verifyHmacSha256Signature(dispatch.body, secret, timestamp, signature)
        ).toBe(true);
        expect(
          verifyHmacSha256Signature(
            `${dispatch.body}tampered`,
            secret,
            timestamp,
            signature
          )
        ).toBe(false);
        expect(
          verifyHmacSha256Signature(
            dispatch.body,
            "wrong-secret",
            timestamp,
            signature
          )
        ).toBe(false);
      }
    });
  });

  describe("Transactional outbox state machine, polling, exponential backoff & DLQ", () => {
    it("transitions pending -> dispatched via pollOutboxBatch when deferred", async () => {
      let nowMs = Date.parse("2026-12-18T02:00:00.000Z");
      const adapter = createR03CloudEventsBridgeAdapter({
        clock: () => nowMs,
      });

      const enqueued = await adapter.enqueueAndDispatch(
        makeValidEnvelope(),
        principalAlpha,
        { deferDispatch: true }
      );

      expect(enqueued.ok).toBe(true);
      if (enqueued.ok) {
        expect(enqueued.status).toBe(202);
        expect(enqueued.record.entity).toBe(OUTBOX_ENTITY);
        expect(enqueued.record.status).toBe("pending");
        expect(enqueued.record.attempts).toBe(0);
        expect(enqueued.queuedInOutbox).toBe(true);
      }

      nowMs += 1_000;
      const pollResult = await adapter.pollOutboxBatch({
        tenantId: "tenant_alpha",
      });

      expect(pollResult.entity).toBe(OUTBOX_ENTITY);
      expect(pollResult.processed).toBe(1);
      expect(pollResult.dispatched).toBe(1);
      expect(pollResult.retryScheduled).toBe(0);
      expect(pollResult.deadLettered).toBe(0);
      expect(pollResult.records[0]?.status).toBe("dispatched");
      expect(pollResult.records[0]?.attempts).toBe(1);
      expect(pollResult.records[0]?.queuedInOutbox).toBe(false);
    });

    it("applies exponential backoff retry policy and transitions to dead_lettered after maxAttempts", async () => {
      let nowMs = Date.parse("2026-12-18T03:00:00.000Z");
      const retryPolicy = {
        maxAttempts: 3,
        baseDelayMs: 1_000,
        maxDelayMs: 10_000,
        backoffMultiplier: 2,
      };

      expect(computeNextRetryDelayMs(1, retryPolicy)).toBe(1_000);
      expect(computeNextRetryDelayMs(2, retryPolicy)).toBe(2_000);
      expect(computeNextRetryDelayMs(3, retryPolicy)).toBe(4_000);

      const alwaysFailSink: WorkflowBusSink = {
        dispatch: async () => ({
          ok: false,
          statusCode: 503,
          error: "n8n webhook timeout",
          unreachable: true,
        }),
      };

      const adapter = createR03CloudEventsBridgeAdapter({
        sink: alwaysFailSink,
        retryPolicy,
        clock: () => nowMs,
      });

      const first = await adapter.enqueueAndDispatch(
        makeValidEnvelope(),
        principalAlpha
      );
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }

      expect(first.status).toBe(202);
      expect(first.record.status).toBe("retry_scheduled");
      expect(first.record.attempts).toBe(1);
      expect(first.degraded).toBe(true);
      expect(first.queuedInOutbox).toBe(true);
      expect(Date.parse(first.record.nextAttemptAt)).toBe(nowMs + 1_000);

      // Polling before backoff expires processes 0 records.
      nowMs += 500;
      const earlyPoll = await adapter.pollOutboxBatch();
      expect(earlyPoll.processed).toBe(0);

      // Attempt 2: fails and schedules 2000ms backoff.
      nowMs += 500;
      const secondPoll = await adapter.pollOutboxBatch();
      expect(secondPoll.processed).toBe(1);
      expect(secondPoll.retryScheduled).toBe(1);
      expect(secondPoll.records[0]?.attempts).toBe(2);
      expect(secondPoll.records[0]?.status).toBe("retry_scheduled");
      expect(Date.parse(secondPoll.records[0]?.nextAttemptAt ?? "")).toBe(
        nowMs + 2_000
      );

      // Attempt 3 (maxAttempts): transitions to dead_lettered.
      nowMs += 2_000;
      const thirdPoll = await adapter.pollOutboxBatch();
      expect(thirdPoll.processed).toBe(1);
      expect(thirdPoll.deadLettered).toBe(1);
      expect(thirdPoll.records[0]?.attempts).toBe(3);
      expect(thirdPoll.records[0]?.status).toBe("dead_lettered");
      expect(thirdPoll.records[0]?.deadLetteredAt).not.toBeNull();

      // Dead-lettered records are not re-polled.
      nowMs += 60_000;
      const postDlqPoll = await adapter.pollOutboxBatch();
      expect(postDlqPoll.processed).toBe(0);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant enqueue, single-record lookup, and listing with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createR03CloudEventsBridgeAdapter();

      // Cross-tenant enqueue attempt (tenant_beta actor targeting tenant_alpha)
      const crossEnqueue = await adapter.enqueueAndDispatch(
        makeValidEnvelope({ tenantId: "tenant_alpha" }),
        principalBeta
      );
      expect(crossEnqueue.ok).toBe(false);
      if (!crossEnqueue.ok) {
        expect(crossEnqueue.status).toBe(403);
        expect(crossEnqueue.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Legitimate tenant_alpha enqueue
      const legitEnqueue = await adapter.enqueueAndDispatch(
        makeValidEnvelope({ tenantId: "tenant_alpha" }),
        principalAlpha
      );
      expect(legitEnqueue.ok).toBe(true);
      if (!legitEnqueue.ok) {
        return;
      }

      // IDOR lookup attempt by tenant_beta
      const idorLookup = adapter.getOutboxRecord(
        legitEnqueue.record.outboxId,
        principalBeta
      );
      expect(idorLookup.ok).toBe(false);
      if (!idorLookup.ok) {
        expect(idorLookup.status).toBe(403);
        expect(idorLookup.code).toBe("TENANT_ACCESS_DENIED");
      }

      // IDOR list attempt by tenant_beta targeting tenant_alpha
      const idorList = adapter.listOutboxRecords(principalBeta, {
        tenantId: "tenant_alpha",
      });
      expect(idorList.ok).toBe(false);
      if (!idorList.ok) {
        expect(idorList.status).toBe(403);
        expect(idorList.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Explicitly delegated multi-tenant operator succeeds
      const delegatedPrincipal: RebacPrincipal = {
        actorId: "actor_ops",
        tenantId: "tenant_ops",
        allowedTenants: ["tenant_alpha"],
      };
      const delegatedLookup = adapter.getOutboxRecord(
        legitEnqueue.record.outboxId,
        delegatedPrincipal
      );
      expect(delegatedLookup.ok).toBe(true);
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical payloads (even with reordered JSON keys) without re-dispatching and returns 409 on payload conflict", async () => {
      let dispatchCount = 0;
      const sink: WorkflowBusSink = {
        dispatch: async () => {
          dispatchCount += 1;
          return {
            ok: true,
            statusCode: 202,
            deliveryId: `del_${dispatchCount}`,
          };
        },
      };

      const adapter = createR03CloudEventsBridgeAdapter({ sink });

      const first = await adapter.enqueueAndDispatch(
        makeValidEnvelope({
          idempotencyKey: "idem_key_100",
          data: { siteId: "site_42", revision: 7 },
        }),
        principalAlpha
      );
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      expect(first.status).toBe(201);
      expect(first.replayed).toBe(false);
      expect(dispatchCount).toBe(1);

      // Replay with same key and semantically identical data (reordered keys)
      const replay = await adapter.enqueueAndDispatch(
        makeValidEnvelope({
          id: "evt_r05_f13_001_retry",
          idempotencyKey: "idem_key_100",
          data: { revision: 7, siteId: "site_42" },
        }),
        principalAlpha
      );
      expect(replay.ok).toBe(true);
      if (replay.ok) {
        expect(replay.status).toBe(200);
        expect(replay.replayed).toBe(true);
        expect(replay.record.outboxId).toBe(first.record.outboxId);
      }
      expect(dispatchCount).toBe(1);

      // Conflicting payload with same idempotencyKey -> 409
      const conflict = await adapter.enqueueAndDispatch(
        makeValidEnvelope({
          idempotencyKey: "idem_key_100",
          data: { siteId: "site_42", revision: 8 },
        }),
        principalAlpha
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & recovery", () => {
    it("durably queues events when R03 bus is unreachable and drains cleanly on recovery with zero event loss", async () => {
      let nowMs = Date.parse("2026-12-18T04:00:00.000Z");
      let busAvailable = false;

      const flakySink: WorkflowBusSink = {
        dispatch: async (request) => {
          if (!busAvailable) {
            throw new Error("ECONNREFUSED r03-bus.internal:443");
          }
          return {
            ok: true,
            statusCode: 200,
            deliveryId: `recovered_${request.outboxId}`,
          };
        },
      };

      const adapter = createR03CloudEventsBridgeAdapter({
        sink: flakySink,
        retryPolicy: { baseDelayMs: 500, maxAttempts: 5 },
        clock: () => nowMs,
      });

      const degradedResult = await adapter.enqueueAndDispatch(
        makeValidEnvelope({ idempotencyKey: "idem_degraded_drill" }),
        principalAlpha
      );
      expect(degradedResult.ok).toBe(true);
      if (!degradedResult.ok) {
        return;
      }

      expect(degradedResult.status).toBe(202);
      expect(degradedResult.degraded).toBe(true);
      expect(degradedResult.queuedInOutbox).toBe(true);
      expect(degradedResult.record.status).toBe("retry_scheduled");
      expect(degradedResult.record.lastError).toContain("ECONNREFUSED");

      // Bring R03 workflow bus back online and advance clock past backoff
      busAvailable = true;
      nowMs += 1_000;

      const recoveryBatch = await adapter.pollOutboxBatch({
        tenantId: "tenant_alpha",
      });
      expect(recoveryBatch.processed).toBe(1);
      expect(recoveryBatch.dispatched).toBe(1);
      expect(recoveryBatch.records[0]?.status).toBe("dispatched");
      expect(recoveryBatch.records[0]?.degraded).toBe(false);
      expect(recoveryBatch.records[0]?.queuedInOutbox).toBe(false);
      expect(recoveryBatch.records[0]?.lastDeliveryId).toContain("recovered_");
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits com.atelier.r05.r03_cloudevents_durable_workflow_bridge.v1 on enqueue and poll transitions", async () => {
      const callbackEvents: BridgeEmittedEvent[] = [];
      const adapter = createR03CloudEventsBridgeAdapter({
        onEventEmitted: (event) => {
          callbackEvents.push(event);
        },
      });

      const result = await adapter.enqueueAndDispatch(
        makeValidEnvelope({ idempotencyKey: "idem_emit_check" }),
        principalAlpha
      );
      expect(result.ok).toBe(true);
      expect(callbackEvents).toHaveLength(1);

      const emitted = callbackEvents[0];
      expect(emitted).toBeDefined();
      if (emitted !== undefined) {
        expect(emitted.specversion).toBe("1.0");
        expect(emitted.type).toBe(BRIDGE_EVENT_TYPE);
        expect(emitted.source).toBe(ROUTE_PATH);
        expect(emitted.tenantId).toBe("tenant_alpha");
        expect(emitted.data.contract).toBe(CONTRACT_ID);
        expect(emitted.data.ownership).toBe(OWNERSHIP_CONTRACT);
        expect(emitted.data.entity).toBe(OUTBOX_ENTITY);
        expect(emitted.data.status).toBe("dispatched");
      }

      expect(adapter.getEmittedEvents("tenant_alpha")).toHaveLength(1);
      expect(adapter.getEmittedEvents("tenant_beta")).toHaveLength(0);
    });
  });

  describe("SLA benchmark (< 50ms event enqueue latency)", () => {
    it("enqueues 50 CloudEvents well below the 50ms SLA ceiling", async () => {
      const adapter = createR03CloudEventsBridgeAdapter();
      const latencies: number[] = [];

      for (let index = 0; index < 50; index += 1) {
        const start = performance.now();
        const result = await adapter.enqueueAndDispatch(
          makeValidEnvelope({
            id: `evt_bench_${index}`,
            idempotencyKey: `idem_bench_${index}`,
            data: { sequence: index, siteId: "site_bench" },
          }),
          principalAlpha,
          { deferDispatch: true }
        );
        const elapsed = performance.now() - start;
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.enqueueLatencyMs).toBeLessThan(ENQUEUE_SLA_MS);
        }
        latencies.push(elapsed);
      }

      const sorted = [...latencies].sort((a, b) => a - b);
      const p95Index = Math.min(
        sorted.length - 1,
        Math.floor(sorted.length * 0.95)
      );
      const p95Latency = sorted[p95Index] ?? 0;
      const maxLatency = sorted[sorted.length - 1] ?? 0;

      expect(p95Latency).toBeLessThan(ENQUEUE_SLA_MS);
      expect(maxLatency).toBeLessThan(ENQUEUE_SLA_MS);
    });
  });

  describe("Remix loader & action route contract", () => {
    it("exports ONLY loader and action from the thin Remix route module", () => {
      const exportedKeys = Object.keys(routeModule).sort();
      expect(exportedKeys).toEqual(["action", "loader"]);
      expect(typeof routeModule.loader).toBe("function");
      expect(typeof routeModule.action).toBe("function");
    });

    it("serves health, enqueue (with header idempotency key), poll, list, lookup, 403 IDOR, and 405 errors", async () => {
      const baseUrl = `https://builder.local${ROUTE_PATH}`;

      // Health view via thin Remix route loader
      const healthResponse = await routeModule.loader({
        request: new Request(`${baseUrl}?view=health`, { method: "GET" }),
        params: {},
        context: {},
      });
      expect(healthResponse.status).toBe(200);
      const healthBody = (await healthResponse.json()) as {
        feature: string;
        contract: string;
        entity: string;
      };
      expect(healthBody.feature).toBe(FEATURE_ID);
      expect(healthBody.contract).toBe(CONTRACT_ID);
      expect(healthBody.entity).toBe(OUTBOX_ENTITY);

      // Enqueue via thin Remix route action with x-idempotency-key header fallback
      const baseEnvelope = makeValidEnvelope({ id: "evt_route_001" });
      const envelopeWithoutIdem: Record<string, unknown> = {
        specversion: baseEnvelope.specversion,
        id: baseEnvelope.id,
        source: baseEnvelope.source,
        type: baseEnvelope.type,
        time: baseEnvelope.time,
        datacontenttype: baseEnvelope.datacontenttype,
        tenantId: baseEnvelope.tenantId,
        actorId: baseEnvelope.actorId,
        workflowKey: baseEnvelope.workflowKey,
        data: baseEnvelope.data,
      };
      const enqueueResponse = await routeModule.action({
        request: new Request(baseUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [TENANT_HEADER]: "tenant_alpha",
            [ACTOR_HEADER]: "actor_alice",
            [IDEMPOTENCY_KEY_HEADER]: "idem_from_header_001",
          },
          body: JSON.stringify({
            envelope: envelopeWithoutIdem,
            deferDispatch: true,
          }),
        }),
        params: {},
        context: {},
      });
      expect(enqueueResponse.status).toBe(202);
      const enqueueBody = (await enqueueResponse.json()) as {
        ok: boolean;
        record: { outboxId: string; status: string; idempotencyKey: string };
      };
      expect(enqueueBody.ok).toBe(true);
      expect(enqueueBody.record.status).toBe("pending");
      expect(enqueueBody.record.idempotencyKey).toBe("idem_from_header_001");

      // Poll via action
      const pollResponse = await routeModule.action({
        request: new Request(baseUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            [TENANT_HEADER]: "tenant_alpha",
            [ACTOR_HEADER]: "actor_alice",
          },
          body: JSON.stringify({ operation: "poll", limit: 10 }),
        }),
        params: {},
        context: {},
      });
      expect(pollResponse.status).toBe(200);
      const pollBody = (await pollResponse.json()) as {
        processed: number;
        dispatched: number;
      };
      expect(pollBody.processed).toBe(1);
      expect(pollBody.dispatched).toBe(1);

      // Lookup by outboxId (authorized)
      const lookupResponse = await handleR03CloudEventsBridgeLoader({
        request: new Request(
          `${baseUrl}?outboxId=${encodeURIComponent(enqueueBody.record.outboxId)}`,
          {
            method: "GET",
            headers: {
              [TENANT_HEADER]: "tenant_alpha",
              [ACTOR_HEADER]: "actor_alice",
            },
          }
        ),
      });
      expect(lookupResponse.status).toBe(200);

      // IDOR lookup by outboxId (unauthorized tenant_beta)
      const idorResponse = await handleR03CloudEventsBridgeLoader({
        request: new Request(
          `${baseUrl}?outboxId=${encodeURIComponent(enqueueBody.record.outboxId)}`,
          {
            method: "GET",
            headers: {
              [TENANT_HEADER]: "tenant_beta",
              [ACTOR_HEADER]: "actor_bob",
            },
          }
        ),
      });
      expect(idorResponse.status).toBe(403);

      // Unsupported HTTP method -> 405
      const methodNotAllowed = await handleR03CloudEventsBridgeAction({
        request: new Request(baseUrl, { method: "DELETE" }),
      });
      expect(methodNotAllowed.status).toBe(405);
    });
  });
});

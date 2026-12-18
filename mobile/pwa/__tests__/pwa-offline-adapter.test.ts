import { describe, expect, it } from "vitest";
import {
  CLOUD_EVENT_TYPE,
  CORE_SCHEMA_VERSION,
  FEATURE_ID,
  LIGHTHOUSE_PWA_SLA_MIN_SCORE,
  PWA_ROUTE_PATH,
  SYNC_CURSOR_ENTITY,
  buildPwaManifest,
  createInitialSyncCursor,
  createOfflinePwaPushAdapter,
  evaluateLighthousePwaScore,
  reconcileOfflineMutations,
  validateCoreUniquePwaRequest,
} from "../index";
import type {
  AuthContext,
  CoreUniquePwaRequest,
  OfflineMutation,
  PwaCloudEvent,
  WebPushGateway,
} from "../index";
import {
  action as remixAction,
  loader as remixLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.offline-first-responsive-pwa-push-alerts";

const BASE_AUTH: AuthContext = {
  authenticatedTenantId: "tenant-alpha",
  authenticatedActorId: "actor-001",
};

const makeMutation = (
  overrides: Partial<OfflineMutation> = {}
): OfflineMutation => {
  return {
    mutationId: "mut-001",
    storageEngine: "indexeddb",
    entity: "page_draft",
    recordId: "page-42",
    op: "upsert",
    clientSeq: 1,
    updatedAt: "2026-12-18T00:00:00.000Z",
    payload: { title: "Offline Home", published: false },
    ...overrides,
  };
};

const makeRequest = (
  overrides: Partial<CoreUniquePwaRequest> = {}
): CoreUniquePwaRequest => {
  return {
    schemaVersion: CORE_SCHEMA_VERSION,
    operation: "full",
    tenantId: "tenant-alpha",
    actorId: "actor-001",
    deviceId: "device-ios-01",
    cursorSeq: 0,
    mutations: [makeMutation()],
    pushSubscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/device-ios-01",
      expirationTime: null,
      keys: {
        p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQ",
        auth: "tBHItJI5svbpez7KI4CCXg",
      },
      vapidPublicKey: "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFg",
    },
    pushAlert: {
      title: "Draft synced",
      body: "Your offline page edits were reconciled.",
      tag: "sync-page-42",
      url: "/builder/page-42",
      urgency: "high",
    },
    pwaReadiness: {
      hasManifest: true,
      hasServiceWorker: true,
      hasOfflineCache: true,
      isHttps: true,
      hasIcons: true,
    },
    idempotencyKey: "idem-pwa-0001",
    ...overrides,
  };
};

describe("R05-F34 Offline-First Responsive PWA & Push Alerts", () => {
  it("validates strict Core-Unique (internal.core.v1) schema and rejects invalid payloads", () => {
    const valid = validateCoreUniquePwaRequest(makeRequest());
    expect(valid.ok).toBe(true);

    const invalid = validateCoreUniquePwaRequest({
      schemaVersion: "internal.core.v0",
      tenantId: "",
      actorId: "actor-001",
      deviceId: "device-1",
      cursorSeq: -5,
      mutations: [
        {
          mutationId: "",
          storageEngine: "localstorage",
          entity: "page",
          recordId: "p1",
          op: "drop",
          clientSeq: 0,
          updatedAt: "not-a-date",
          payload: "not-an-object",
        },
      ],
      pushSubscription: {
        endpoint: "http://insecure.example.com/push",
        expirationTime: null,
        keys: { p256dh: "", auth: "" },
        vapidPublicKey: "",
      },
      idempotencyKey: "ab",
    });

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.status).toBe(400);
      expect(invalid.code).toBe("VALIDATION_ERROR");
      expect(invalid.errors.length).toBeGreaterThanOrEqual(6);
    }
  });

  it("reconciles ordered IndexedDB/OPFS offline mutations with monotonic sync cursors and detects stale cursors", () => {
    const initial = createInitialSyncCursor(
      "tenant-alpha",
      "device-ios-01",
      "2026-12-18T00:00:00.000Z"
    );

    const firstPass = reconcileOfflineMutations(
      initial,
      0,
      [
        makeMutation({
          mutationId: "mut-002",
          storageEngine: "opfs",
          op: "patch",
          clientSeq: 2,
          payload: { published: true },
        }),
        makeMutation({
          mutationId: "mut-001",
          storageEngine: "indexeddb",
          op: "upsert",
          clientSeq: 1,
          payload: { title: "Offline Home", published: false },
        }),
      ],
      "2026-12-18T00:01:00.000Z"
    );

    expect(firstPass.status).toBe("RECONCILED");
    expect(firstPass.entity).toBe(SYNC_CURSOR_ENTITY);
    expect(firstPass.appliedCount).toBe(2);
    expect(firstPass.nextCursorSeq).toBe(2);
    expect(firstPass.appliedMutationIds).toEqual(["mut-001", "mut-002"]);
    expect(
      firstPass.cursorRecord.stateByKey["page_draft:page-42"]?.payload
    ).toEqual({
      title: "Offline Home",
      published: true,
    });
    expect(
      firstPass.cursorRecord.stateByKey["page_draft:page-42"]?.version
    ).toBe(2);

    const staleAttempt = reconcileOfflineMutations(
      firstPass.cursorRecord,
      1,
      [
        makeMutation({
          mutationId: "mut-003",
          clientSeq: 3,
        }),
      ],
      "2026-12-18T00:02:00.000Z"
    );

    expect(staleAttempt.status).toBe("STALE_CURSOR_CONFLICT");
    expect(staleAttempt.appliedCount).toBe(0);
    expect(staleAttempt.nextCursorSeq).toBe(2);
    expect(staleAttempt.conflicts[0]?.reason).toBe("STALE_CURSOR");
  });

  it("evaluates Lighthouse PWA readiness score >= 95 when core PWA criteria are configured", () => {
    const coreConfigured = evaluateLighthousePwaScore({
      hasManifest: true,
      hasServiceWorker: true,
      hasOfflineCache: true,
      isHttps: true,
      hasIcons: true,
    });

    expect(coreConfigured.score).toBeGreaterThanOrEqual(
      LIGHTHOUSE_PWA_SLA_MIN_SCORE
    );
    expect(coreConfigured.score).toBe(95);
    expect(coreConfigured.meetsSla).toBe(true);
    expect(coreConfigured.missingRequirements).toEqual([]);

    const missingSw = evaluateLighthousePwaScore({
      hasManifest: true,
      hasServiceWorker: false,
      hasOfflineCache: true,
      isHttps: true,
      hasIcons: true,
    });

    expect(missingSw.score).toBe(70);
    expect(missingSw.meetsSla).toBe(false);
    expect(missingSw.missingRequirements).toContain("service_worker");
  });

  it("dispatches Web Push VAPID alert, builds PWA manifest, and emits CloudEvents v1 [SES-3]", async () => {
    const emitted: PwaCloudEvent[] = [];
    const adapter = createOfflinePwaPushAdapter({
      eventEmitter: (event) => {
        emitted.push(event);
      },
      now: () => {
        return new Date("2026-12-18T00:10:00.000Z");
      },
    });

    const manifest = buildPwaManifest();
    expect(manifest.schema_version).toBe(CORE_SCHEMA_VERSION);
    expect(manifest.display).toBe("standalone");

    const response = await adapter.execute(makeRequest(), BASE_AUTH);
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    if (response.body.ok) {
      expect(response.body.featureId).toBe(FEATURE_ID);
      expect(response.body.route).toBe(PWA_ROUTE_PATH);
      expect(response.body.entity).toBe(SYNC_CURSOR_ENTITY);
      expect(response.body.degraded).toBe(false);
      expect(response.body.fallbackReason).toBeNull();
      expect(response.body.pushDispatch.status).toBe("DELIVERED");
      expect(response.body.pushDispatch.delivered).toBe(true);
      expect(response.body.pushDispatch.messageId).toMatch(/^vapid_/);
      expect(response.body.lighthouseAudit.score).toBeGreaterThanOrEqual(95);
      expect(response.body.cloudEvent.type).toBe(CLOUD_EVENT_TYPE);
      expect(response.body.cloudEvent.data.cursorSeq).toBe(1);
    }

    expect(emitted).toHaveLength(1);
    expect(adapter.getEmittedEvents()).toHaveLength(1);
  });

  it("enforces [SES-1] ReBAC tenant isolation and denies cross-tenant IDOR with 403 TENANT_ACCESS_DENIED", async () => {
    const adapter = createOfflinePwaPushAdapter();

    const response = await adapter.execute(
      makeRequest({ tenantId: "tenant-victim" }),
      BASE_AUTH
    );

    expect(response.status).toBe(403);
    expect(response.body.ok).toBe(false);
    if (!response.body.ok) {
      expect(response.body.code).toBe("TENANT_ACCESS_DENIED");
    }
    expect(adapter.getEmittedEvents()).toHaveLength(0);
  });

  it("handles idempotency replay cleanly and rejects mismatched payloads with 409 IDEMPOTENCY_CONFLICT", async () => {
    const adapter = createOfflinePwaPushAdapter();
    const payload = makeRequest({ idempotencyKey: "idem-replay-key-01" });

    const first = await adapter.execute(payload, BASE_AUTH);
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);
    if (first.body.ok) {
      expect(first.body.idempotentReplay).toBe(false);
    }

    const replay = await adapter.execute(payload, BASE_AUTH);
    expect(replay.status).toBe(200);
    expect(replay.body.ok).toBe(true);
    if (replay.body.ok) {
      expect(replay.body.idempotentReplay).toBe(true);
      expect(replay.body.reconciliation.nextCursorSeq).toBe(1);
    }
    expect(adapter.getEmittedEvents()).toHaveLength(1);

    const conflict = await adapter.execute(
      makeRequest({
        idempotencyKey: "idem-replay-key-01",
        mutations: [
          makeMutation({
            mutationId: "mut-different",
            payload: { title: "Tampered Payload" },
          }),
        ],
      }),
      BASE_AUTH
    );

    expect(conflict.status).toBe(409);
    expect(conflict.body.ok).toBe(false);
    if (!conflict.body.ok) {
      expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
    }
  });

  it("activates [SES-2] degraded fallback mode when Web Push gateway is unavailable, retaining mutations and queueing push retry", async () => {
    const failingGateway: WebPushGateway = {
      sendPush: async () => {
        throw new Error("VAPID upstream timeout");
      },
    };

    const adapter = createOfflinePwaPushAdapter({
      webPushGateway: failingGateway,
    });

    const response = await adapter.execute(
      makeRequest({ idempotencyKey: "idem-degraded-01" }),
      BASE_AUTH
    );

    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    if (response.body.ok) {
      expect(response.body.degraded).toBe(true);
      expect(response.body.fallbackReason).toContain("VAPID upstream timeout");
      expect(response.body.reconciliation.appliedCount).toBe(1);
      expect(response.body.reconciliation.nextCursorSeq).toBe(1);
      expect(response.body.pushDispatch.status).toBe("QUEUED_FOR_RETRY");
      expect(response.body.pushDispatch.retryId).toMatch(/^retry_/);
      expect(response.body.cloudEvent.data.degraded).toBe(true);
    }

    const storedCursor = adapter.getCursor("tenant-alpha", "device-ios-01");
    expect(storedCursor?.cursorSeq).toBe(1);
    expect(storedCursor?.stateByKey["page_draft:page-42"]).toBeDefined();

    const retries = adapter.listPendingPushRetries(
      "tenant-alpha",
      "device-ios-01"
    );
    expect(retries).toHaveLength(1);
    expect(retries[0]?.reason).toContain("VAPID upstream timeout");
  });

  it("satisfies Remix loader and action route contracts including auth, sync, and IDOR protection", async () => {
    const unauthLoaderRes = await remixLoader({
      request: new Request(`https://app.rjwebstudio.test${PWA_ROUTE_PATH}`),
    });
    expect(unauthLoaderRes.status).toBe(401);

    const idorLoaderRes = await remixLoader({
      request: new Request(
        `https://app.rjwebstudio.test${PWA_ROUTE_PATH}?tenantId=tenant-other`,
        {
          headers: {
            "x-tenant-id": "tenant-alpha",
            "x-actor-id": "actor-001",
          },
        }
      ),
    });
    expect(idorLoaderRes.status).toBe(403);

    const postRes = await remixAction({
      request: new Request(`https://app.rjwebstudio.test${PWA_ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-001",
        },
        body: JSON.stringify(
          makeRequest({
            deviceId: "device-route-01",
            idempotencyKey: "idem-route-0001",
          })
        ),
      }),
    });

    expect(postRes.status).toBe(200);
    expect(postRes.headers.get("X-Schema-Version")).toBe(CORE_SCHEMA_VERSION);
    const postJson = (await postRes.json()) as {
      ok: boolean;
      lighthouseAudit: { score: number; meetsSla: boolean };
      reconciliation: { nextCursorSeq: number };
    };
    expect(postJson.ok).toBe(true);
    expect(postJson.lighthouseAudit.score).toBeGreaterThanOrEqual(95);
    expect(postJson.lighthouseAudit.meetsSla).toBe(true);
    expect(postJson.reconciliation.nextCursorSeq).toBe(1);

    const getRes = await remixLoader({
      request: new Request(
        `https://app.rjwebstudio.test${PWA_ROUTE_PATH}?tenantId=tenant-alpha&deviceId=device-route-01`,
        {
          headers: {
            "x-tenant-id": "tenant-alpha",
            "x-actor-id": "actor-001",
          },
        }
      ),
    });

    expect(getRes.status).toBe(200);
    const getJson = (await getRes.json()) as {
      ok: boolean;
      entity: string;
      cursor: { cursorSeq: number } | null;
      lighthouseAudit: { score: number };
    };
    expect(getJson.ok).toBe(true);
    expect(getJson.entity).toBe(SYNC_CURSOR_ENTITY);
    expect(getJson.cursor?.cursorSeq).toBe(1);
    expect(getJson.lighthouseAudit.score).toBeGreaterThanOrEqual(95);
  });
});

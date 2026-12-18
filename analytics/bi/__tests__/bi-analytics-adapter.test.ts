import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  MAX_EMBED_JWT_TTL_SECONDS,
  R37_CONTRACT_ID,
  R37_ENTITY_NAME,
  R37_EVENT_TYPE,
  R37_ROUTE_PATH,
  R37EmbeddedAnalyticsAdapter,
  generateR37RsaKeyPair,
  isValidCronExpression,
  mintEmbedJwt,
  resetDefaultR37Adapter,
  validateOwn15Payload,
  verifyEmbedJwt,
} from "../index";
import type { AuthContext, CloudEventEnvelope } from "../index";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r37-embedded-analytics-executive-dashboards";

const TENANT_A_AUTH: AuthContext = {
  tenantId: "tenant_alpha",
  actorId: "user_exec_01",
  role: "admin",
};

const TENANT_B_AUTH: AuthContext = {
  tenantId: "tenant_beta",
  actorId: "user_exec_99",
  role: "admin",
};

const TENANT_A_VIEWER: AuthContext = {
  tenantId: "tenant_alpha",
  actorId: "user_viewer_02",
  role: "viewer",
};

describe("Feature 23: R37 Embedded Analytics & Executive Dashboards (OWN-15)", () => {
  const testKeyPair = generateR37RsaKeyPair("r37-test-key-01");

  beforeEach(() => {
    resetDefaultR37Adapter({ keyPair: testKeyPair });
  });

  describe("OWN-15 (contracts.bi.embed.jwt.v1) schema validation", () => {
    it("accepts a valid embed JWT and report schedule payload", () => {
      const result = validateOwn15Payload(
        {
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-q4-kpi",
          widgetIds: ["revenue_mrr", "active_workspaces", "conversion_rate"],
          ttlSeconds: 600,
          cronExpression: "0 9 * * 1-5",
          filters: {
            region: "apac",
            tier: ["enterprise", "growth"],
            activeOnly: true,
          },
          idempotencyKey: "idem-own15-valid-001",
        },
        { requireCron: true }
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.ttlSeconds).toBe(600);
        expect(result.value.cronExpression).toBe("0 9 * * 1-5");
        expect(result.value.widgetIds).toHaveLength(3);
      }
    });

    it("rejects ttlSeconds exceeding the 900s maximum cap", () => {
      const result = validateOwn15Payload({
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-q4-kpi",
        widgetIds: ["revenue_mrr"],
        ttlSeconds: MAX_EMBED_JWT_TTL_SECONDS + 1,
        idempotencyKey: "idem-ttl-overflow",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("TTL_EXCEEDS_MAX");
      }
    });

    it("rejects invalid cron expressions, duplicate widgetIds, and unsafe filter keys", () => {
      expect(isValidCronExpression("invalid cron")).toBe(false);
      expect(isValidCronExpression("0 8 * * 1")).toBe(true);

      const dupWidgets = validateOwn15Payload({
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-q4-kpi",
        widgetIds: ["revenue_mrr", "revenue_mrr"],
        idempotencyKey: "idem-dup-widgets",
      });
      expect(dupWidgets.ok).toBe(false);

      const badFilters = validateOwn15Payload({
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-q4-kpi",
        widgetIds: ["revenue_mrr"],
        filters: { constructor: "pollute" },
        idempotencyKey: "idem-bad-filter",
      });
      expect(badFilters.ok).toBe(false);

      const missingCron = validateOwn15Payload(
        {
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-q4-kpi",
          widgetIds: ["revenue_mrr"],
          cronExpression: "99 99 * * *",
          idempotencyKey: "idem-bad-cron",
        },
        { requireCron: true }
      );
      expect(missingCron.ok).toBe(false);
    });
  });

  describe("RS256 short-lived embed JWT minting and verification", () => {
    it("mints a valid RS256 JWT binding sub, tenantId, dashboardId, rlsFilter, iat, exp, and jti", () => {
      const nowMs = 1_760_000_000_000;
      const minted = mintEmbedJwt(
        {
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-board-pack",
          widgetIds: ["revenue_mrr", "churn_rate"],
          ttlSeconds: 300,
          filters: { region: "eu-west" },
          idempotencyKey: "idem-jwt-mint-01",
        },
        { keyPair: testKeyPair, nowMs }
      );

      expect(minted.token.split(".")).toHaveLength(3);
      expect(minted.claims.sub).toBe("user_exec_01");
      expect(minted.claims.tenantId).toBe("tenant_alpha");
      expect(minted.claims.dashboardId).toBe("exec-board-pack");
      expect(minted.claims.rlsFilter.tenantId).toBe("tenant_alpha");
      expect(minted.claims.rlsFilter.expression).toContain(
        "tenant_id = 'tenant_alpha'"
      );
      expect(minted.claims.rlsFilter.expression).toContain(
        "region = 'eu-west'"
      );
      expect(minted.claims.exp - minted.claims.iat).toBe(300);
      expect(minted.claims.jti.length).toBeGreaterThan(10);

      const verified = verifyEmbedJwt(minted.token, {
        publicKeyPem: testKeyPair.publicKeyPem,
        nowMs: nowMs + 60_000,
        expectedTenantId: "tenant_alpha",
        expectedDashboardId: "exec-board-pack",
      });

      expect(verified.valid).toBe(true);
      if (verified.valid) {
        expect(verified.header.alg).toBe("RS256");
        expect(verified.claims.jti).toBe(minted.claims.jti);
      }
    });

    it("rejects tampered signatures, expired tokens, wrong keys, and cross-tenant verification", () => {
      const nowMs = 1_760_000_000_000;
      const minted = mintEmbedJwt(
        {
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-board-pack",
          widgetIds: ["revenue_mrr"],
          ttlSeconds: 120,
          idempotencyKey: "idem-jwt-sec-01",
        },
        { keyPair: testKeyPair, nowMs }
      );

      const parts = minted.token.split(".");
      const tamperedPayload = Buffer.from(
        JSON.stringify({ ...minted.claims, tenantId: "tenant_beta" }),
        "utf8"
      ).toString("base64url");
      const tamperedToken = `${parts[0] ?? ""}.${tamperedPayload}.${parts[2] ?? ""}`;

      const tamperedCheck = verifyEmbedJwt(tamperedToken, {
        publicKeyPem: testKeyPair.publicKeyPem,
        nowMs: nowMs + 10_000,
      });
      expect(tamperedCheck.valid).toBe(false);
      if (!tamperedCheck.valid) {
        expect(tamperedCheck.errorCode).toBe("INVALID_SIGNATURE");
      }

      const expiredCheck = verifyEmbedJwt(minted.token, {
        publicKeyPem: testKeyPair.publicKeyPem,
        nowMs: nowMs + 125_000,
      });
      expect(expiredCheck.valid).toBe(false);
      if (!expiredCheck.valid) {
        expect(expiredCheck.errorCode).toBe("TOKEN_EXPIRED");
      }

      const otherKeyPair = generateR37RsaKeyPair("r37-other-key");
      const wrongKeyCheck = verifyEmbedJwt(minted.token, {
        publicKeyPem: otherKeyPair.publicKeyPem,
        nowMs: nowMs + 10_000,
      });
      expect(wrongKeyCheck.valid).toBe(false);
      if (!wrongKeyCheck.valid) {
        expect(wrongKeyCheck.errorCode).toBe("INVALID_SIGNATURE");
      }

      const crossTenantCheck = verifyEmbedJwt(minted.token, {
        publicKeyPem: testKeyPair.publicKeyPem,
        nowMs: nowMs + 10_000,
        expectedTenantId: "tenant_beta",
      });
      expect(crossTenantCheck.valid).toBe(false);
      if (!crossTenantCheck.valid) {
        expect(crossTenantCheck.errorCode).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Report schedule CRUD (rj_webstudio_report_schedules_f23), IDOR 403, and idempotency", () => {
    it("supports full tenant-scoped CRUD for rj_webstudio_report_schedules_f23", () => {
      const adapter = new R37EmbeddedAnalyticsAdapter({ keyPair: testKeyPair });

      const created = adapter.createReportSchedule(TENANT_A_AUTH, {
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-weekly",
        widgetIds: ["revenue_mrr", "active_workspaces"],
        cronExpression: "0 8 * * 1",
        filters: { segment: "enterprise" },
        idempotencyKey: "idem-sched-create-01",
      });

      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }
      expect(created.status).toBe(201);
      expect(created.data.entity).toBe(R37_ENTITY_NAME);
      const scheduleId = created.data.id;

      const listed = adapter.listReportSchedules(TENANT_A_AUTH, "tenant_alpha");
      expect(listed.ok).toBe(true);
      if (listed.ok) {
        expect(listed.data).toHaveLength(1);
        expect(listed.data[0]?.id).toBe(scheduleId);
      }

      const fetched = adapter.getReportSchedule(TENANT_A_AUTH, scheduleId);
      expect(fetched.ok).toBe(true);

      const updated = adapter.updateReportSchedule(TENANT_A_AUTH, {
        scheduleId,
        cronExpression: "30 7 * * 1-5",
        enabled: false,
        idempotencyKey: "idem-sched-update-01",
      });
      expect(updated.ok).toBe(true);
      if (updated.ok) {
        expect(updated.data.cronExpression).toBe("30 7 * * 1-5");
        expect(updated.data.enabled).toBe(false);
      }

      const deleted = adapter.deleteReportSchedule(TENANT_A_AUTH, scheduleId);
      expect(deleted.ok).toBe(true);

      const afterDelete = adapter.getReportSchedule(TENANT_A_AUTH, scheduleId);
      expect(afterDelete.ok).toBe(false);
      if (!afterDelete.ok) {
        expect(afterDelete.status).toBe(404);
      }
    });

    it("enforces [SES-1] ReBAC tenant isolation and IDOR 403 denial (TENANT_ACCESS_DENIED)", () => {
      const adapter = new R37EmbeddedAnalyticsAdapter({ keyPair: testKeyPair });

      const created = adapter.createReportSchedule(TENANT_A_AUTH, {
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-weekly",
        widgetIds: ["revenue_mrr"],
        cronExpression: "0 8 * * 1",
        idempotencyKey: "idem-idor-setup-01",
      });
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }

      const crossTenantRead = adapter.getReportSchedule(
        TENANT_B_AUTH,
        created.data.id
      );
      expect(crossTenantRead.ok).toBe(false);
      if (!crossTenantRead.ok) {
        expect(crossTenantRead.status).toBe(403);
        expect(crossTenantRead.code).toBe("TENANT_ACCESS_DENIED");
      }

      const crossTenantDelete = adapter.deleteReportSchedule(
        TENANT_B_AUTH,
        created.data.id
      );
      expect(crossTenantDelete.ok).toBe(false);
      if (!crossTenantDelete.ok) {
        expect(crossTenantDelete.status).toBe(403);
        expect(crossTenantDelete.code).toBe("TENANT_ACCESS_DENIED");
      }

      const crossTenantMint = adapter.mintEmbedSession(TENANT_B_AUTH, {
        tenantId: "tenant_alpha",
        actorId: "user_exec_99",
        dashboardId: "exec-weekly",
        widgetIds: ["revenue_mrr"],
        ttlSeconds: 300,
        idempotencyKey: "idem-idor-mint-01",
      });
      expect(crossTenantMint.ok).toBe(false);
      if (!crossTenantMint.ok) {
        expect(crossTenantMint.status).toBe(403);
        expect(crossTenantMint.code).toBe("TENANT_ACCESS_DENIED");
      }

      const viewerWriteDenied = adapter.createReportSchedule(TENANT_A_VIEWER, {
        tenantId: "tenant_alpha",
        actorId: "user_viewer_02",
        dashboardId: "exec-weekly",
        widgetIds: ["revenue_mrr"],
        cronExpression: "0 8 * * 1",
        idempotencyKey: "idem-viewer-denied",
      });
      expect(viewerWriteDenied.ok).toBe(false);
      if (!viewerWriteDenied.ok) {
        expect(viewerWriteDenied.status).toBe(403);
        expect(viewerWriteDenied.code).toBe("TENANT_ACCESS_DENIED");
      }
    });

    it("supports idempotency replay and detects 409 conflict on payload divergence", () => {
      const adapter = new R37EmbeddedAnalyticsAdapter({ keyPair: testKeyPair });
      const payload = {
        tenantId: "tenant_alpha",
        actorId: "user_exec_01",
        dashboardId: "exec-weekly",
        widgetIds: ["revenue_mrr", "conversion_rate"],
        cronExpression: "0 9 * * 1",
        idempotencyKey: "idem-conflict-key-01",
      };

      const first = adapter.createReportSchedule(TENANT_A_AUTH, payload);
      expect(first.ok).toBe(true);

      const replay = adapter.createReportSchedule(TENANT_A_AUTH, payload);
      expect(replay.ok).toBe(true);
      if (first.ok && replay.ok) {
        expect(replay.idempotentReplay).toBe(true);
        expect(replay.data.id).toBe(first.data.id);
      }

      const conflict = adapter.createReportSchedule(TENANT_A_AUTH, {
        ...payload,
        cronExpression: "0 12 * * 5",
      });
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("returns cached last-known KPI widget snapshot with degraded=true when R37 BI engine fails", () => {
      const events: CloudEventEnvelope[] = [];
      const adapter = new R37EmbeddedAnalyticsAdapter({
        keyPair: testKeyPair,
        onEvent: (evt) => {
          events.push(evt);
        },
      });

      const healthy = adapter.renderExecutiveDashboardWidgets(TENANT_A_AUTH, {
        tenantId: "tenant_alpha",
        dashboardId: "exec-overview",
        widgetIds: ["revenue_mrr", "active_workspaces"],
        filters: { region: "us-east" },
      });
      expect(healthy.ok).toBe(true);
      if (!healthy.ok) {
        return;
      }
      expect(healthy.data.degraded).toBe(false);

      adapter.setBiEngine({
        fetchWidgets: () => {
          throw new Error(
            "R37_UPSTREAM_TIMEOUT: ClickHouse cluster unreachable"
          );
        },
      });

      const degraded = adapter.renderExecutiveDashboardWidgets(TENANT_A_AUTH, {
        tenantId: "tenant_alpha",
        dashboardId: "exec-overview",
        widgetIds: ["revenue_mrr", "active_workspaces"],
        filters: { region: "us-east" },
      });
      expect(degraded.ok).toBe(true);
      if (!degraded.ok) {
        return;
      }
      expect(degraded.data.degraded).toBe(true);
      expect(degraded.data.fallbackReason).toContain("R37_UPSTREAM_TIMEOUT");
      expect(degraded.data.widgets).toEqual(healthy.data.widgets);

      expect(events.length).toBeGreaterThanOrEqual(2);
      const degradedEvent = events.find(
        (evt) => evt.data.action === "dashboard.degraded_fallback"
      );
      expect(degradedEvent).toBeDefined();
      expect(degradedEvent?.type).toBe(R37_EVENT_TYPE);
      expect(degradedEvent?.source).toBe(R37_ROUTE_PATH);
      expect(degradedEvent?.tenantid).toBe("tenant_alpha");
    });
  });

  describe("SLA Benchmark (< 250ms P95 embedded widget render + JWT minting)", () => {
    it("achieves P95 latency strictly under 250ms across 50 iterations", () => {
      const adapter = new R37EmbeddedAnalyticsAdapter({ keyPair: testKeyPair });
      const durationsMs: number[] = [];

      for (let i = 0; i < 50; i += 1) {
        const start = performance.now();
        const res = adapter.mintEmbedSession(TENANT_A_AUTH, {
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-sla-bench",
          widgetIds: [
            "revenue_mrr",
            "active_workspaces",
            "conversion_rate",
            "churn_rate",
          ],
          ttlSeconds: 300,
          filters: { iteration: i },
          idempotencyKey: `idem-sla-bench-${String(i)}`,
        });
        const elapsed = performance.now() - start;
        expect(res.ok).toBe(true);
        durationsMs.push(elapsed);
      }

      const sorted = [...durationsMs].sort((a, b) => a - b);
      const p95Index = Math.min(
        sorted.length - 1,
        Math.ceil(sorted.length * 0.95) - 1
      );
      const p95Ms = sorted[p95Index] ?? 999;
      expect(p95Ms).toBeLessThan(250);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("handles POST mint, GET verify, POST schedule, GET schedules, PUT update, and DELETE via Remix route", async () => {
      const baseUrl = `http://localhost${R37_ROUTE_PATH}`;
      const headers = {
        "Content-Type": "application/json",
        "x-tenant-id": "tenant_alpha",
        "x-actor-id": "user_exec_01",
        "x-actor-role": "admin",
      };

      const mintReq = new Request(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          intent: "mint_embed_jwt",
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-route-dash",
          widgetIds: ["revenue_mrr", "conversion_rate"],
          ttlSeconds: 300,
          idempotencyKey: "idem-route-mint-01",
        }),
      });
      const mintRes = await action({ request: mintReq });
      expect(mintRes.status).toBe(201);
      expect(mintRes.headers.get("X-Contract-Id")).toBe(R37_CONTRACT_ID);
      const mintBody = (await mintRes.json()) as {
        readonly ok: boolean;
        readonly data: {
          readonly embedJwt: { readonly token: string };
          readonly dashboard: { readonly widgets: readonly unknown[] };
        };
      };
      expect(mintBody.ok).toBe(true);
      expect(mintBody.data.dashboard.widgets).toHaveLength(2);

      const verifyReq = new Request(
        `${baseUrl}?mode=verify&dashboardId=exec-route-dash&token=${encodeURIComponent(mintBody.data.embedJwt.token)}`,
        { method: "GET", headers }
      );
      const verifyRes = await loader({ request: verifyReq });
      expect(verifyRes.status).toBe(200);

      const createSchedReq = new Request(baseUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({
          intent: "create_schedule",
          tenantId: "tenant_alpha",
          actorId: "user_exec_01",
          dashboardId: "exec-route-dash",
          widgetIds: ["revenue_mrr"],
          cronExpression: "0 8 * * 1",
          idempotencyKey: "idem-route-sched-01",
        }),
      });
      const createSchedRes = await action({ request: createSchedReq });
      expect(createSchedRes.status).toBe(201);
      const createSchedBody = (await createSchedRes.json()) as {
        readonly data: { readonly id: string };
      };
      const scheduleId = createSchedBody.data.id;

      const listReq = new Request(`${baseUrl}?mode=schedules`, {
        method: "GET",
        headers,
      });
      const listRes = await loader({ request: listReq });
      expect(listRes.status).toBe(200);

      const updateReq = new Request(baseUrl, {
        method: "PUT",
        headers,
        body: JSON.stringify({
          scheduleId,
          cronExpression: "0 10 * * 5",
          idempotencyKey: "idem-route-sched-update-01",
        }),
      });
      const updateRes = await action({ request: updateReq });
      expect(updateRes.status).toBe(200);

      const deleteReq = new Request(
        `${baseUrl}?scheduleId=${encodeURIComponent(scheduleId)}`,
        { method: "DELETE", headers }
      );
      const deleteRes = await action({ request: deleteReq });
      expect(deleteRes.status).toBe(200);
    });
  });
});

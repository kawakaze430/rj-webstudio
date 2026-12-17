import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.stripe-usage-metering-self-serve-billing";
import {
  BILLING_ENTITY_NAME,
  BILLING_EVENT_TYPE,
  BILLING_ROUTE_PATH,
  BoundedTtlCache,
  CONTRACT_ID,
  SCHEMA_VERSION,
  StripeUsageMeteringAdapter,
  calculateOverageCostCents,
  resetDefaultBillingAdapter,
  signStripeWebhookPayload,
  validateOwn14MeteringPayload,
  verifyStripeWebhookSignature,
} from "../index";
import type { BillingCloudEvent, RebacContext } from "../index";

const makeRebac = (
  tenantId: string = "tenant-alpha",
  actorId: string = "actor-1",
  allowedTenantIds?: ReadonlyArray<string>
): RebacContext => {
  return {
    actorId,
    authenticatedTenantId: tenantId,
    allowedTenantIds,
  };
};

const makeUsagePayload = (overrides: Record<string, unknown> = {}) => {
  return {
    contractId: CONTRACT_ID,
    schemaVersion: SCHEMA_VERSION,
    tenantId: "tenant-alpha",
    actorId: "actor-1",
    meterKey: "ai_tokens",
    quantity: 10_000,
    windowKey: "2026-12",
    planTier: "free",
    idempotencyKey: "idem-001",
    ...overrides,
  };
};

describe("R05-F20 Stripe/Usage Metering & Self-Serve Billing Adapter", () => {
  beforeEach(() => {
    resetDefaultBillingAdapter();
  });

  describe("OWN-14 (contracts.telemetry.otel.v1) schema validation", () => {
    it("accepts a valid OWN-14 usage metering envelope with OTEL trace context", () => {
      const result = validateOwn14MeteringPayload(
        makeUsagePayload({
          traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
          spanId: "00f067aa0ba902b7",
          attributes: {
            region: "us-east-1",
            cached: false,
            attempt: 1,
          },
        })
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.contractId).toBe("OWN-14");
        expect(result.value.schemaVersion).toBe("contracts.telemetry.otel.v1");
        expect(result.value.meterKey).toBe("ai_tokens");
        expect(result.value.quantity).toBe(10_000);
        expect(result.value.windowKey).toBe("2026-12");
      }
    });

    it("rejects malformed payloads with 400 SCHEMA_VALIDATION_ERROR", () => {
      const result = validateOwn14MeteringPayload({
        contractId: "OWN-99",
        schemaVersion: "contracts.invalid.v0",
        tenantId: "",
        actorId: "   ",
        meterKey: "gpu_hours",
        quantity: -5,
        windowKey: "2026-13",
        planTier: "platinum",
        idempotencyKey: "",
        traceId: "not-hex",
        spanId: "short",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.statusCode).toBe(400);
        expect(result.code).toBe("SCHEMA_VALIDATION_ERROR");
        expect(result.errors.length).toBeGreaterThanOrEqual(9);
      }
    });
  });

  describe("Windowed usage aggregation, 80% warning, 100% 402 enforcement & overage cents", () => {
    it("aggregates usage per window/meter, triggers 80% soft warning, and enforces 100% 402 QUOTA_EXCEEDED", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-alpha", "actor-1");

      // Free tier ai_tokens limit is 50,000. Record 30,000 (60% -> OK).
      const first = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 30_000, idempotencyKey: "k-1" })
      );
      expect(first.ok).toBe(true);
      expect(first.statusCode).toBe(200);
      expect(first.code).toBe("USAGE_RECORDED");
      expect(first.totalUsed).toBe(30_000);
      expect(first.softLimitWarning).toBe(false);

      // Add 10,000 -> 40,000 (80% -> SOFT_LIMIT_WARNING).
      const second = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 10_000, idempotencyKey: "k-2" })
      );
      expect(second.ok).toBe(true);
      expect(second.statusCode).toBe(200);
      expect(second.code).toBe("SOFT_LIMIT_WARNING");
      expect(second.totalUsed).toBe(40_000);
      expect(second.utilizationPercent).toBe(80);
      expect(second.softLimitWarning).toBe(true);
      expect(second.hardLimitExceeded).toBe(false);

      // Add 15,000 -> 55,000 (> 50,000 -> 402 QUOTA_EXCEEDED, atomic rejection).
      const third = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 15_000, idempotencyKey: "k-3" })
      );
      expect(third.ok).toBe(false);
      expect(third.statusCode).toBe(402);
      expect(third.code).toBe("QUOTA_EXCEEDED");
      expect(third.totalUsed).toBe(40_000);
      expect(third.overageUnits).toBe(5_000);
      expect(third.overageCostCents).toBe(10);

      // Different window (2027-01) starts fresh at 0.
      const nextMonth = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({
          windowKey: "2027-01",
          quantity: 12_000,
          idempotencyKey: "k-4",
        })
      );
      expect(nextMonth.ok).toBe(true);
      expect(nextMonth.totalUsed).toBe(12_000);

      // Different meter (edge_requests) is tracked independently.
      const edge = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({
          meterKey: "edge_requests",
          quantity: 25_000,
          idempotencyKey: "k-5",
        })
      );
      expect(edge.ok).toBe(true);
      expect(edge.totalUsed).toBe(25_000);
    });

    it("supports plan tier upgrades/downgrades and computes enterprise overage cost in cents", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-ent", "actor-ent");

      const upgraded = adapter.changePlan(rebac, {
        contractId: CONTRACT_ID,
        schemaVersion: SCHEMA_VERSION,
        tenantId: "tenant-ent",
        actorId: "actor-ent",
        targetPlanTier: "enterprise",
        idempotencyKey: "plan-ent-1",
      });
      expect(upgraded.ok).toBe(true);
      expect(upgraded.planTier).toBe("enterprise");
      expect(upgraded.monthlyBasePriceCents).toBe(49_900);

      // Enterprise seats limit is 100, overage is 800 cents per seat, allowOverage is true.
      const overageUsage = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({
          tenantId: "tenant-ent",
          actorId: "actor-ent",
          meterKey: "seats",
          quantity: 103,
          planTier: "enterprise",
          idempotencyKey: "seats-1",
        })
      );
      expect(overageUsage.ok).toBe(true);
      expect(overageUsage.statusCode).toBe(200);
      expect(overageUsage.hardLimitExceeded).toBe(true);
      expect(overageUsage.overageUnits).toBe(3);
      expect(overageUsage.overageCostCents).toBe(2_400);
      expect(calculateOverageCostCents("storage_gb", 4, "pro")).toBe(80);
    });
  });

  describe("Stripe self-serve checkout/portal descriptors & HMAC-SHA256 webhook verification", () => {
    it("builds deterministic checkout and billing portal session descriptors", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-alpha", "actor-1");

      const checkoutA = adapter.buildStripeCheckoutSessionDescriptor({
        rebac,
        tenantId: "tenant-alpha",
        targetPlanTier: "pro",
        successUrl: "https://app.rjwebstudio.dev/billing/success",
        cancelUrl: "https://app.rjwebstudio.dev/billing/cancel",
        idempotencyKey: "chk-1",
      });
      const checkoutB = adapter.buildStripeCheckoutSessionDescriptor({
        rebac,
        tenantId: "tenant-alpha",
        targetPlanTier: "pro",
        successUrl: "https://app.rjwebstudio.dev/billing/success",
        cancelUrl: "https://app.rjwebstudio.dev/billing/cancel",
        idempotencyKey: "chk-1",
      });

      expect(checkoutA.ok).toBe(true);
      expect(checkoutB.ok).toBe(true);
      if (checkoutA.ok && checkoutB.ok) {
        expect(checkoutA.session.sessionId).toBe(checkoutB.session.sessionId);
        expect(checkoutA.session.monthlyPriceCents).toBe(2_900);
        expect(checkoutA.session.metadata.entity).toBe(BILLING_ENTITY_NAME);
      }

      const portal = adapter.buildStripePortalSessionDescriptor({
        rebac,
        tenantId: "tenant-alpha",
        returnUrl: "https://app.rjwebstudio.dev/settings/billing",
      });
      expect(portal.ok).toBe(true);
      if (portal.ok) {
        expect(portal.session.portalUrl).toContain(
          "https://billing.stripe.com/p/session/"
        );
        expect(portal.session.features).toContain("plan_upgrade");
      }
    });

    it("verifies valid Stripe HMAC-SHA256 webhook signatures and rejects tampered/stale ones", () => {
      const secret = "whsec_test_r05_f20_secret";
      const rawPayload = JSON.stringify({
        id: "evt_123",
        type: "invoice.paid",
        data: { tenantId: "tenant-alpha" },
      });
      const timestamp = 1_766_000_000;
      const header = signStripeWebhookPayload(rawPayload, secret, timestamp);

      const valid = verifyStripeWebhookSignature({
        rawPayload,
        signatureHeader: header,
        webhookSecret: secret,
        nowSeconds: timestamp + 30,
      });
      expect(valid.valid).toBe(true);

      const tampered = verifyStripeWebhookSignature({
        rawPayload: `${rawPayload} `,
        signatureHeader: header,
        webhookSecret: secret,
        nowSeconds: timestamp + 30,
      });
      expect(tampered.valid).toBe(false);
      if (!tampered.valid) {
        expect(tampered.code).toBe("SIGNATURE_MISMATCH");
      }

      const expired = verifyStripeWebhookSignature({
        rawPayload,
        signatureHeader: header,
        webhookSecret: secret,
        toleranceSeconds: 300,
        nowSeconds: timestamp + 601,
      });
      expect(expired.valid).toBe(false);
      if (!expired.valid) {
        expect(expired.code).toBe("TIMESTAMP_OUT_OF_TOLERANCE");
      }

      const malformed = verifyStripeWebhookSignature({
        rawPayload,
        signatureHeader: "bad-header",
        webhookSecret: secret,
        nowSeconds: timestamp,
      });
      expect(malformed.valid).toBe(false);
      if (!malformed.valid) {
        expect(malformed.code).toBe("INVALID_SIGNATURE_HEADER");
      }
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant reads and writes with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const attackerRebac = makeRebac("tenant-alpha", "actor-attacker");

      const readAttempt = adapter.evaluateEntitlement({
        rebac: attackerRebac,
        tenantId: "tenant-beta",
        meterKey: "ai_tokens",
        windowKey: "2026-12",
      });
      expect(readAttempt.ok).toBe(false);
      if (!readAttempt.ok) {
        expect(readAttempt.statusCode).toBe(403);
        expect(readAttempt.code).toBe("TENANT_ACCESS_DENIED");
      }

      const writeAttempt = adapter.recordMeteredUsage(
        attackerRebac,
        makeUsagePayload({
          tenantId: "tenant-beta",
          actorId: "actor-attacker",
          idempotencyKey: "idor-1",
        })
      );
      expect(writeAttempt.ok).toBe(false);
      expect(writeAttempt.statusCode).toBe(403);
      expect(writeAttempt.code).toBe("TENANT_ACCESS_DENIED");
      expect(adapter.getTenantEntity("tenant-beta")).toBeUndefined();
    });

    it("permits explicit delegated tenant access via allowedTenantIds", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const delegatedRebac = makeRebac("tenant-admin", "actor-ops", [
        "tenant-beta",
      ]);

      const check = adapter.evaluateEntitlement({
        rebac: delegatedRebac,
        tenantId: "tenant-beta",
        meterKey: "storage_gb",
        windowKey: "2026-12",
      });
      expect(check.ok).toBe(true);
    });
  });

  describe("Idempotency replay (no double-counting) & 409 conflict detection", () => {
    it("replays identical requests without double-counting and returns 409 on payload mismatch", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-alpha", "actor-1");

      const first = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 5_000, idempotencyKey: "dedup-key-1" })
      );
      expect(first.ok).toBe(true);
      expect(first.totalUsed).toBe(5_000);
      expect(first.idempotentReplay).toBe(false);

      // Replay exact same request -> must NOT increment totalUsed to 10,000.
      const replay = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 5_000, idempotencyKey: "dedup-key-1" })
      );
      expect(replay.ok).toBe(true);
      expect(replay.totalUsed).toBe(5_000);
      expect(replay.idempotentReplay).toBe(true);

      // Reuse same idempotencyKey with different quantity -> 409 IDEMPOTENCY_CONFLICT.
      const conflict = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 7_500, idempotencyKey: "dedup-key-1" })
      );
      expect(conflict.ok).toBe(false);
      expect(conflict.statusCode).toBe(409);
      expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
    });
  });

  describe("[SES-2] Degraded fallback drill", () => {
    it("serves cached entitlements on reads and queues metered usage locally when upstream is down", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-alpha", "actor-1");

      // Warm entitlement cache while upstream is healthy.
      const warm = adapter.evaluateEntitlement({
        rebac,
        tenantId: "tenant-alpha",
        meterKey: "ai_tokens",
        windowKey: "2026-12",
      });
      expect(warm.ok).toBe(true);
      if (warm.ok) {
        expect(warm.entitlement.cacheHit).toBe(false);
        expect(warm.entitlement.degraded).toBe(false);
      }

      // Simulate upstream Stripe / R07 metering collector outage.
      adapter.setUpstreamAvailable(false);

      const degradedRead = adapter.evaluateEntitlement({
        rebac,
        tenantId: "tenant-alpha",
        meterKey: "ai_tokens",
        windowKey: "2026-12",
      });
      expect(degradedRead.ok).toBe(true);
      if (degradedRead.ok) {
        expect(degradedRead.entitlement.cacheHit).toBe(true);
        expect(degradedRead.entitlement.degraded).toBe(true);
      }

      const degradedWrite = adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 2_500, idempotencyKey: "degraded-1" })
      );
      expect(degradedWrite.ok).toBe(true);
      expect(degradedWrite.statusCode).toBe(202);
      expect(degradedWrite.code).toBe("USAGE_QUEUED_DEGRADED");
      expect(degradedWrite.degraded).toBe(true);
      expect(degradedWrite.queuedForSync).toBe(true);
      expect(adapter.getQueuedSyncEntries("tenant-alpha").length).toBe(1);

      // Upstream recovers -> flush queued entries.
      adapter.setUpstreamAvailable(true);
      const flushed = adapter.flushQueuedSyncEntries("tenant-alpha");
      expect(flushed).toBe(1);
      expect(adapter.getQueuedSyncEntries("tenant-alpha").length).toBe(0);
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits com.atelier.r05.stripe_usage_metering_self_serve_billing.v1 events", () => {
      const observed: BillingCloudEvent[] = [];
      const adapter = new StripeUsageMeteringAdapter({
        onEvent: (event) => {
          observed.push(event);
        },
      });
      const rebac = makeRebac("tenant-alpha", "actor-1");

      adapter.recordMeteredUsage(
        rebac,
        makeUsagePayload({ quantity: 1_000, idempotencyKey: "evt-1" })
      );

      expect(observed.length).toBe(1);
      const event = observed[0];
      expect(event?.specversion).toBe("1.0");
      expect(event?.type).toBe(BILLING_EVENT_TYPE);
      expect(event?.source).toBe(BILLING_ROUTE_PATH);
      expect(event?.dataschema).toBe(SCHEMA_VERSION);
      expect(event?.data.contractId).toBe(CONTRACT_ID);
      expect(event?.data.entity).toBe(BILLING_ENTITY_NAME);
      expect(event?.data.tenantId).toBe("tenant-alpha");
    });
  });

  describe("Bounded TTL cache & < 10ms cached entitlement SLA benchmark", () => {
    it("evicts oldest entries beyond maxEntries and expires entries past TTL", () => {
      let clock = 1_000;
      const cache = new BoundedTtlCache<number>(2, 500, () => clock);
      cache.set("a", 1);
      cache.set("b", 2);
      cache.set("c", 3);
      expect(cache.size()).toBe(2);
      expect(cache.get("a")).toBeUndefined();
      expect(cache.get("b")).toBe(2);

      clock = 1_600;
      expect(cache.get("b")).toBeUndefined();
    });

    it("achieves < 10ms SLA for cached entitlement checks", () => {
      const adapter = new StripeUsageMeteringAdapter();
      const rebac = makeRebac("tenant-sla", "actor-sla");

      // Prime the cache.
      const prime = adapter.evaluateEntitlement({
        rebac,
        tenantId: "tenant-sla",
        meterKey: "ai_tokens",
        windowKey: "2026-12",
      });
      expect(prime.ok).toBe(true);

      const iterations = 100;
      let maxDurationMs = 0;
      const totalStart = performance.now();

      for (let i = 0; i < iterations; i += 1) {
        const iterStart = performance.now();
        const check = adapter.evaluateEntitlement({
          rebac,
          tenantId: "tenant-sla",
          meterKey: "ai_tokens",
          windowKey: "2026-12",
        });
        const elapsed = performance.now() - iterStart;
        if (elapsed > maxDurationMs) {
          maxDurationMs = elapsed;
        }
        expect(check.ok).toBe(true);
        if (check.ok) {
          expect(check.entitlement.cacheHit).toBe(true);
        }
      }

      const avgDurationMs = (performance.now() - totalStart) / iterations;
      expect(avgDurationMs).toBeLessThan(10);
      expect(maxDurationMs).toBeLessThan(10);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("handles GET entitlement checks, POST usage recording, IDOR 403, and webhook verification", async () => {
      const baseUrl = `https://app.rjwebstudio.dev${BILLING_ROUTE_PATH}`;

      // Missing headers -> 401.
      const unauthRes = await loader({
        request: new Request(`${baseUrl}?meterKey=ai_tokens&windowKey=2026-12`),
      });
      expect(unauthRes.status).toBe(401);

      // Authorized POST usage recording -> 200.
      const postRes = await action({
        request: new Request(baseUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-actor-id": "actor-route",
            "x-tenant-id": "tenant-route",
            "x-idempotency-key": "route-idem-1",
          },
          body: JSON.stringify({
            action: "record_usage",
            contractId: CONTRACT_ID,
            schemaVersion: SCHEMA_VERSION,
            tenantId: "tenant-route",
            actorId: "actor-route",
            meterKey: "ai_tokens",
            quantity: 20_000,
            windowKey: "2026-12",
            planTier: "free",
          }),
        }),
      });
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as {
        readonly ok: boolean;
        readonly totalUsed: number;
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.totalUsed).toBe(20_000);

      // Authorized GET entitlement check -> 200.
      const getRes = await loader({
        request: new Request(
          `${baseUrl}?tenantId=tenant-route&meterKey=ai_tokens&windowKey=2026-12`,
          {
            headers: {
              "x-actor-id": "actor-route",
              "x-tenant-id": "tenant-route",
            },
          }
        ),
      });
      expect(getRes.status).toBe(200);
      const getJson = (await getRes.json()) as {
        readonly ok: boolean;
        readonly entitlement: {
          readonly used: number;
          readonly remaining: number;
        };
      };
      expect(getJson.ok).toBe(true);
      expect(getJson.entitlement.used).toBe(20_000);
      expect(getJson.entitlement.remaining).toBe(30_000);

      // Cross-tenant GET -> 403 TENANT_ACCESS_DENIED.
      const idorRes = await loader({
        request: new Request(
          `${baseUrl}?tenantId=tenant-victim&meterKey=ai_tokens&windowKey=2026-12`,
          {
            headers: {
              "x-actor-id": "actor-route",
              "x-tenant-id": "tenant-route",
            },
          }
        ),
      });
      expect(idorRes.status).toBe(403);

      // POST verify_webhook -> 200.
      const rawWebhook = JSON.stringify({ id: "evt_route_1" });
      const ts = 1_766_000_100;
      const sig = signStripeWebhookPayload(rawWebhook, "whsec_route", ts);
      const webhookRes = await action({
        request: new Request(baseUrl, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "verify_webhook",
            rawPayload: rawWebhook,
            signatureHeader: sig,
            webhookSecret: "whsec_route",
            nowSeconds: ts + 5,
          }),
        }),
      });
      expect(webhookRes.status).toBe(200);
      const webhookJson = (await webhookRes.json()) as {
        readonly valid: boolean;
      };
      expect(webhookJson.valid).toBe(true);
    });
  });
});

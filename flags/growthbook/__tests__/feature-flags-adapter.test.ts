import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r16-feature-flags-controlled-rollout-sdk";
import {
  CONTRACT_ID,
  CONTRACT_SCHEMA,
  ENTITY_NAME,
  EVENT_TYPE,
  FEATURE_ID,
  LOCAL_EVAL_SLA_MS,
  ROUTE_PATH,
  computeStickyBucket,
  createFeatureFlagsAdapter,
  murmurHash3_32,
  validateFlagDefinition,
  validateOwn14EvaluationRequest,
} from "../index";
import type {
  AssignmentCloudEvent,
  FeatureFlagDefinition,
  FlagEvaluationInput,
  RebacContext,
  UpstreamFlagProvider,
} from "../index";

const buildValidRequest = (
  overrides: Partial<FlagEvaluationInput> = {}
): FlagEvaluationInput => {
  return {
    tenantId: "tenant-alpha",
    actorId: "actor-01",
    flagKey: "r16.checkout_v2",
    subjectKey: "user-42",
    attributes: {
      plan: "enterprise",
      region: "us-east",
      seats: 25,
      betaOptIn: true,
    },
    rolloutPercent: 50,
    variants: [
      { key: "control", value: false, weight: 50 },
      { key: "treatment", value: true, weight: 50 },
    ],
    defaultVariant: "control",
    idempotencyKey: "idem-req-001",
    schemaVersion: CONTRACT_SCHEMA,
    ...overrides,
  };
};

const buildRebac = (
  authenticatedTenantId = "tenant-alpha",
  actorId = "actor-01",
  allowedTenantIds?: readonly string[]
): RebacContext => {
  return {
    authenticatedTenantId,
    actorId,
    allowedTenantIds,
  };
};

describe("R05-F25: R16 Feature Flags & Controlled Rollout SDK", () => {
  describe("OWN-14 (contracts.telemetry.otel.v1) schema validation", () => {
    it("accepts a valid OWN-14 evaluation request", () => {
      const result = validateOwn14EvaluationRequest(buildValidRequest());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.schemaVersion).toBe(CONTRACT_SCHEMA);
        expect(result.value.flagKey).toBe("r16.checkout_v2");
      }
    });

    it("rejects invalid schemaVersion, out-of-range rolloutPercent, and duplicate variant keys", () => {
      const result = validateOwn14EvaluationRequest({
        ...buildValidRequest(),
        schemaVersion: "contracts.telemetry.otel.v0",
        rolloutPercent: 140,
        variants: [
          { key: "control", value: false },
          { key: "control", value: true },
        ],
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((issue) => issue.field);
        expect(fields).toContain("schemaVersion");
        expect(fields).toContain("rolloutPercent");
        expect(fields).toContain("variants[1].key");
      }
    });

    it("rejects non-primitive targeting attributes and malformed flag definitions", () => {
      const badEval = validateOwn14EvaluationRequest({
        ...buildValidRequest(),
        attributes: { nested: { unsupported: true } },
      });
      expect(badEval.ok).toBe(false);

      const badDef = validateFlagDefinition({
        tenantId: "tenant-alpha",
        flagKey: "invalid flag key with spaces",
        enabled: true,
        rolloutPercent: 50,
        defaultVariant: "missing-variant",
        variants: [{ key: "control", value: false }],
      });
      expect(badDef.ok).toBe(false);
    });
  });

  describe("Deterministic MurmurHash3_32 sticky bucketing & rollout distribution", () => {
    it("produces deterministic uint32 hashes and sticky buckets across runs", () => {
      expect(murmurHash3_32("", 0)).toBe(0);

      const hashA = murmurHash3_32("r16.checkout_v2:user-42", 0);
      const hashB = murmurHash3_32("r16.checkout_v2:user-42", 0);
      const hashSeeded = murmurHash3_32("r16.checkout_v2:user-42", 7);

      expect(hashA).toBe(hashB);
      expect(hashA).toBeGreaterThanOrEqual(0);
      expect(hashA).toBeLessThanOrEqual(0xffffffff);
      expect(hashSeeded).not.toBe(hashA);

      const first = computeStickyBucket("r16.checkout_v2", "user-42", 0);
      for (let i = 0; i < 50; i += 1) {
        const next = computeStickyBucket("r16.checkout_v2", "user-42", 0);
        expect(next.hashValue).toBe(first.hashValue);
        expect(next.bucket).toBe(first.bucket);
      }
      expect(first.bucket).toBeGreaterThanOrEqual(0);
      expect(first.bucket).toBeLessThan(100);
    });

    it("achieves uniform rollout distribution across 2000 subjects at 50% rollout", () => {
      const adapter = createFeatureFlagsAdapter();
      const totalSubjects = 2000;
      let inRolloutCount = 0;
      const variantCounts: Record<string, number> = {
        control: 0,
        treatment: 0,
      };

      for (let i = 0; i < totalSubjects; i += 1) {
        const record = adapter.evaluateLocalRuleset(
          buildValidRequest({
            subjectKey: `subject-${i}`,
            rolloutPercent: 50,
            idempotencyKey: `idem-dist-${i}`,
          })
        );
        if (record.inRollout) {
          inRolloutCount += 1;
          variantCounts[record.variantKey] =
            (variantCounts[record.variantKey] ?? 0) + 1;
        }
      }

      const rolloutRatio = inRolloutCount / totalSubjects;
      expect(rolloutRatio).toBeGreaterThan(0.45);
      expect(rolloutRatio).toBeLessThan(0.55);
      expect(variantCounts.control).toBeGreaterThan(400);
      expect(variantCounts.treatment).toBeGreaterThan(400);
    });

    it("enforces targeting rules before rollout bucketing", () => {
      const adapter = createFeatureFlagsAdapter();
      const mismatch = adapter.evaluateLocalRuleset(
        buildValidRequest({
          rolloutPercent: 100,
          attributes: { plan: "free", seats: 2 },
          targetingRules: [
            { attribute: "plan", operator: "eq", value: "enterprise" },
            { attribute: "seats", operator: "gte", value: 10 },
          ],
        })
      );

      expect(mismatch.inRollout).toBe(false);
      expect(mismatch.reason).toBe("TARGETING_MISMATCH");
      expect(mismatch.variantKey).toBe("control");
    });
  });

  describe("Tenant-scoped assignment logging & [SES-1] ReBAC IDOR 403", () => {
    it("persists assignments in rj_webstudio_experiment_assignments_f25 and isolates tenants", async () => {
      const adapter = createFeatureFlagsAdapter();
      const outcomeA = await adapter.evaluateFlag(
        buildValidRequest({
          tenantId: "tenant-alpha",
          idempotencyKey: "idem-a1",
        }),
        buildRebac("tenant-alpha", "actor-a")
      );
      const outcomeB = await adapter.evaluateFlag(
        buildValidRequest({
          tenantId: "tenant-beta",
          idempotencyKey: "idem-b1",
        }),
        buildRebac("tenant-beta", "actor-b")
      );

      expect(outcomeA.ok).toBe(true);
      expect(outcomeB.ok).toBe(true);

      const listA = adapter.listAssignments(
        "tenant-alpha",
        buildRebac("tenant-alpha", "actor-a")
      );
      expect(listA.ok).toBe(true);
      if (listA.ok) {
        expect(listA.entity).toBe(ENTITY_NAME);
        expect(listA.assignments).toHaveLength(1);
        expect(listA.assignments[0]?.tenantId).toBe("tenant-alpha");
      }
    });

    it("denies cross-tenant evaluation and assignment reads with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createFeatureFlagsAdapter();

      const evalDenied = await adapter.evaluateFlag(
        buildValidRequest({ tenantId: "tenant-victim" }),
        buildRebac("tenant-attacker", "actor-bad")
      );
      expect(evalDenied.ok).toBe(false);
      if (!evalDenied.ok) {
        expect(evalDenied.status).toBe(403);
        expect(evalDenied.error.code).toBe("TENANT_ACCESS_DENIED");
      }

      const listDenied = adapter.listAssignments(
        "tenant-victim",
        buildRebac("tenant-attacker", "actor-bad")
      );
      expect(listDenied.ok).toBe(false);
      if (!listDenied.ok) {
        expect(listDenied.status).toBe(403);
        expect(listDenied.error.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without duplicating logs or events and rejects payload conflicts with 409", async () => {
      const emitted: AssignmentCloudEvent[] = [];
      const adapter = createFeatureFlagsAdapter({
        eventSink: (event) => {
          emitted.push(event);
        },
      });
      const rebac = buildRebac("tenant-alpha", "actor-01");
      const req = buildValidRequest({ idempotencyKey: "idem-stable-1" });

      const first = await adapter.evaluateFlag(req, rebac);
      const replay = await adapter.evaluateFlag(req, rebac);

      expect(first.ok).toBe(true);
      expect(replay.ok).toBe(true);
      if (first.ok && replay.ok) {
        expect(first.idempotentReplay).toBe(false);
        expect(replay.idempotentReplay).toBe(true);
        expect(replay.assignment.assignmentId).toBe(
          first.assignment.assignmentId
        );
        expect(replay.event).toBeNull();
      }
      expect(emitted).toHaveLength(1);

      const conflict = await adapter.evaluateFlag(
        buildValidRequest({
          idempotencyKey: "idem-stable-1",
          rolloutPercent: 90,
        }),
        rebac
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.error.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("falls back to local cached flag ruleset with degraded=true when upstream GrowthBook is unavailable", async () => {
      const cachedDefinition: FeatureFlagDefinition = {
        tenantId: "tenant-alpha",
        flagKey: "r16.checkout_v2",
        enabled: true,
        rolloutPercent: 100,
        defaultVariant: "control",
        variants: [
          { key: "control", value: "v1", weight: 0 },
          { key: "fallback_v2", value: "v2", weight: 100 },
        ],
      };

      const failingUpstream: UpstreamFlagProvider = {
        fetchFlagDefinition: async () => {
          throw new Error("ECONNREFUSED growthbook-r16:3100");
        },
      };

      const events: AssignmentCloudEvent[] = [];
      const adapter = createFeatureFlagsAdapter({
        upstreamProvider: failingUpstream,
        defaultRuleset: [cachedDefinition],
        eventSink: (event) => {
          events.push(event);
        },
      });

      const outcome = await adapter.evaluateFlag(
        buildValidRequest({ idempotencyKey: "idem-degraded-1" }),
        buildRebac("tenant-alpha", "actor-01")
      );

      expect(outcome.ok).toBe(true);
      if (outcome.ok) {
        expect(outcome.assignment.degraded).toBe(true);
        expect(outcome.assignment.fallbackReason).toContain(
          "UPSTREAM_GROWTHBOOK_UNAVAILABLE"
        );
        expect(outcome.assignment.reason).toBe("DEGRADED_FALLBACK");
        expect(outcome.assignment.variantKey).toBe("fallback_v2");

        expect(outcome.event).not.toBeNull();
        expect(outcome.event?.specversion).toBe("1.0");
        expect(outcome.event?.type).toBe(EVENT_TYPE);
        expect(outcome.event?.source).toBe(ROUTE_PATH);
        expect(outcome.event?.dataschema).toBe(CONTRACT_SCHEMA);
        expect(outcome.event?.data.featureId).toBe(FEATURE_ID);
        expect(outcome.event?.data.contract).toBe(CONTRACT_ID);
        expect(outcome.event?.data.entity).toBe(ENTITY_NAME);
      }

      expect(events).toHaveLength(1);
      expect(adapter.getEmittedEvents("tenant-alpha")).toHaveLength(1);
    });
  });

  describe("Local SDK evaluation SLA benchmark (< 2ms)", () => {
    it("evaluates local flag rulesets well under the 2ms SLA per evaluation", () => {
      const adapter = createFeatureFlagsAdapter();
      const iterations = 1000;
      const durations: number[] = [];

      // Warmup
      for (let w = 0; w < 50; w += 1) {
        adapter.evaluateLocalRuleset(
          buildValidRequest({ subjectKey: `warmup-${w}` })
        );
      }

      const startTotal = performance.now();
      for (let i = 0; i < iterations; i += 1) {
        const t0 = performance.now();
        adapter.evaluateLocalRuleset(
          buildValidRequest({ subjectKey: `bench-subject-${i}` })
        );
        durations.push(performance.now() - t0);
      }
      const totalElapsedMs = performance.now() - startTotal;
      const avgMs = totalElapsedMs / iterations;

      durations.sort((a, b) => a - b);
      const p99Ms = durations[Math.floor(iterations * 0.99)] ?? 0;

      expect(avgMs).toBeLessThan(LOCAL_EVAL_SLA_MS);
      expect(p99Ms).toBeLessThan(LOCAL_EVAL_SLA_MS);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("serves health metadata via loader and evaluates/replays/blocks IDOR via action", async () => {
      const healthRes = await loader({
        request: new Request(`https://builder.local${ROUTE_PATH}`, {
          method: "GET",
        }),
      });
      expect(healthRes.status).toBe(200);
      const healthJson = (await healthRes.json()) as Record<string, unknown>;
      expect(healthJson.featureId).toBe(FEATURE_ID);
      expect(healthJson.contract).toBe(CONTRACT_ID);
      expect(healthJson.entity).toBe(ENTITY_NAME);

      const uniqueIdemKey = `route-idem-${Date.now()}`;
      const payload = buildValidRequest({
        tenantId: "tenant-route-1",
        idempotencyKey: uniqueIdemKey,
      });

      const postRes = await action({
        request: new Request(`https://builder.local${ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-route-1",
            "x-actor-id": "actor-route-1",
            "x-simulate-upstream-outage": "true",
          },
          body: JSON.stringify(payload),
        }),
      });
      expect(postRes.status).toBe(200);
      const postJson = (await postRes.json()) as {
        readonly ok: boolean;
        readonly idempotentReplay: boolean;
        readonly assignment: {
          readonly degraded: boolean;
          readonly tenantId: string;
        };
      };
      expect(postJson.ok).toBe(true);
      expect(postJson.idempotentReplay).toBe(false);
      expect(postJson.assignment.degraded).toBe(true);
      expect(postJson.assignment.tenantId).toBe("tenant-route-1");

      // Cross-tenant IDOR attempt on action
      const idorActionRes = await action({
        request: new Request(`https://builder.local${ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-intruder",
            "x-actor-id": "actor-intruder",
          },
          body: JSON.stringify(payload),
        }),
      });
      expect(idorActionRes.status).toBe(403);

      // Authorized loader listing
      const listRes = await loader({
        request: new Request(
          `https://builder.local${ROUTE_PATH}?tenantId=tenant-route-1`,
          {
            method: "GET",
            headers: {
              "x-tenant-id": "tenant-route-1",
              "x-actor-id": "actor-route-1",
            },
          }
        ),
      });
      expect(listRes.status).toBe(200);
      const listJson = (await listRes.json()) as {
        readonly ok: boolean;
        readonly count: number;
      };
      expect(listJson.ok).toBe(true);
      expect(listJson.count).toBeGreaterThanOrEqual(1);

      // Cross-tenant IDOR attempt on loader
      const idorLoaderRes = await loader({
        request: new Request(
          `https://builder.local${ROUTE_PATH}?tenantId=tenant-route-1`,
          {
            method: "GET",
            headers: {
              "x-tenant-id": "tenant-intruder",
              "x-actor-id": "actor-intruder",
            },
          }
        ),
      });
      expect(idorLoaderRes.status).toBe(403);

      // Unsupported method
      const putRes = await action({
        request: new Request(`https://builder.local${ROUTE_PATH}`, {
          method: "PUT",
        }),
      });
      expect(putRes.status).toBe(405);
    });
  });
});

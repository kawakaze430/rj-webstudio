import { beforeEach, describe, expect, it } from "vitest";
import {
  CI_SLA_RUNTIME_BUDGET_MS,
  CI_SNAPSHOT_ENTITY,
  CI_SUITE_EVENT_TYPE,
  CI_SUITE_ROUTE,
  CORE_UNIQUE_PROTOCOL,
  createCiQualitySnapshotStore,
  defaultCiQualitySnapshotStore,
  detectSchemaDrift,
  evaluateLoadRegression,
  executeCiQualitySuite,
  handleCiSuiteAction,
  handleCiSuiteLoader,
  runPropertyIdorFuzz,
  validateCoreUniqueRequest,
  validateCoreUniqueResponse,
} from "../index";
import type {
  CiQualityRunRequest,
  CiQualityRunResponse,
  CiSuiteCloudEvent,
  CiSuiteErrorResponse,
  ContractSchemaDocument,
  LoadProfileInput,
} from "../index";

const createBaselineSchema = (): ContractSchemaDocument => {
  return {
    version: "1.0.0",
    endpoints: [
      {
        path: "/api/v2/projects",
        method: "POST",
        requestFields: [
          { name: "tenantId", type: "string", required: true },
          { name: "name", type: "string", required: true },
          { name: "description", type: "string", required: false },
        ],
        responseFields: [
          { name: "projectId", type: "string", required: true },
          { name: "createdAt", type: "string", required: true },
        ],
      },
      {
        path: "/api/v2/projects",
        method: "GET",
        requestFields: [{ name: "tenantId", type: "string", required: true }],
        responseFields: [{ name: "items", type: "array", required: true }],
      },
    ],
  };
};

const createHealthyLoadProfile = (): LoadProfileInput => {
  return {
    virtualUsers: 50,
    durationMs: 120_000,
    fixtureSetupMs: 30_000,
    p95LatencyMs: 140,
    p99LatencyMs: 280,
    estimatedCiRuntimeMs: 210_000,
    errorRate: 0.002,
  };
};

const createValidRequest = (
  overrides: Partial<CiQualityRunRequest> = {}
): CiQualityRunRequest => {
  const baseline = createBaselineSchema();
  return {
    protocol: CORE_UNIQUE_PROTOCOL,
    tenantId: "tenant-alpha",
    actorId: "actor-ci-bot",
    suiteName: "r05-f15-pr-gate",
    baselineSchema: baseline,
    candidateSchema: baseline,
    idorFuzzCases: [
      {
        caseId: "explicit-cross-1",
        ownerTenantId: "tenant-alpha",
        requesterTenantId: "tenant-beta",
        requesterActorId: "actor-external",
        resourceId: "proj-001",
        operation: "read",
      },
      {
        caseId: "explicit-same-1",
        ownerTenantId: "tenant-alpha",
        requesterTenantId: "tenant-alpha",
        requesterActorId: "actor-ci-bot",
        resourceId: "proj-001",
        operation: "read",
      },
    ],
    loadProfile: createHealthyLoadProfile(),
    idempotencyKey: "idem-ci-001",
    seed: 20261218,
    generatedFuzzPermutations: 10,
    ...overrides,
  };
};

describe("R05-F15 Automated Contract, Load & Regression CI Suite", () => {
  beforeEach(() => {
    defaultCiQualitySnapshotStore.clear();
  });

  describe("Core-Unique (internal.core.v1) request & response validation", () => {
    it("accepts a valid Core-Unique CI quality run request", () => {
      const result = validateCoreUniqueRequest(createValidRequest());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.protocol).toBe(CORE_UNIQUE_PROTOCOL);
        expect(result.value.tenantId).toBe("tenant-alpha");
      }
    });

    it("rejects mismatched protocol, empty identifiers, and invalid load profile", () => {
      const result = validateCoreUniqueRequest({
        protocol: "internal.legacy.v0",
        tenantId: "",
        actorId: "   ",
        suiteName: "",
        idempotencyKey: "",
        baselineSchema: null,
        candidateSchema: {},
        idorFuzzCases: "invalid",
        loadProfile: {
          virtualUsers: 0,
          durationMs: -5,
          fixtureSetupMs: -1,
          p95LatencyMs: -10,
          p99LatencyMs: -20,
          estimatedCiRuntimeMs: -100,
          errorRate: 1.5,
        },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(
          result.errors.some((err) => err.includes(CORE_UNIQUE_PROTOCOL))
        ).toBe(true);
        expect(result.errors.some((err) => err.includes("tenantId"))).toBe(
          true
        );
        expect(result.errors.some((err) => err.includes("virtualUsers"))).toBe(
          true
        );
      }
    });

    it("validates generated Core-Unique responses and rejects malformed ones", () => {
      const store = createCiQualitySnapshotStore();
      const execResult = executeCiQualitySuite(createValidRequest(), { store });
      expect(execResult.ok).toBe(true);
      if (execResult.ok) {
        const validCheck = validateCoreUniqueResponse(execResult.body);
        expect(validCheck.ok).toBe(true);
      }

      const invalidCheck = validateCoreUniqueResponse({
        protocol: "wrong",
        route: "/wrong",
        entity: "wrong",
      });
      expect(invalidCheck.ok).toBe(false);
    });
  });

  describe("OpenAPI/Pact schema drift detector", () => {
    it("reports passed when baseline and candidate schemas are identical", () => {
      const baseline = createBaselineSchema();
      const report = detectSchemaDrift(baseline, baseline);
      expect(report.status).toBe("passed");
      expect(report.hasBreakingChanges).toBe(false);
      expect(report.breakingCount).toBe(0);
      expect(report.compatibleCount).toBe(0);
      expect(report.baselineDigest).toBe(report.candidateDigest);
    });

    it("classifies additive optional fields and new endpoints as compatible drift", () => {
      const baseline = createBaselineSchema();
      const candidate: ContractSchemaDocument = {
        version: "1.1.0",
        endpoints: [
          {
            ...baseline.endpoints[0]!,
            requestFields: [
              ...baseline.endpoints[0]!.requestFields,
              { name: "tags", type: "array", required: false },
            ],
            responseFields: [
              ...baseline.endpoints[0]!.responseFields,
              { name: "etag", type: "string", required: false },
            ],
          },
          baseline.endpoints[1]!,
          {
            path: "/api/v2/projects/health",
            method: "GET",
            requestFields: [],
            responseFields: [{ name: "ok", type: "boolean", required: true }],
          },
        ],
      };

      const report = detectSchemaDrift(baseline, candidate);
      expect(report.status).toBe("compatible_drift");
      expect(report.hasBreakingChanges).toBe(false);
      expect(report.breakingCount).toBe(0);
      expect(report.compatibleCount).toBe(3);
      expect(report.changes.every((c) => c.severity === "compatible")).toBe(
        true
      );
    });

    it("flags endpoint removal, field removal, type mismatch, and required field addition as breaking", () => {
      const baseline = createBaselineSchema();
      const candidate: ContractSchemaDocument = {
        version: "2.0.0",
        endpoints: [
          {
            path: "/api/v2/projects",
            method: "POST",
            requestFields: [
              { name: "tenantId", type: "number", required: true },
              { name: "description", type: "string", required: true },
              { name: "region", type: "string", required: true },
            ],
            responseFields: [
              { name: "projectId", type: "string", required: true },
            ],
          },
        ],
      };

      const report = detectSchemaDrift(baseline, candidate);
      expect(report.status).toBe("breaking_drift");
      expect(report.hasBreakingChanges).toBe(true);
      expect(report.breakingCount).toBe(6);

      const kinds = new Set(report.changes.map((c) => c.kind));
      expect(kinds.has("endpoint_removed")).toBe(true);
      expect(kinds.has("field_removed")).toBe(true);
      expect(kinds.has("type_mismatch")).toBe(true);
      expect(kinds.has("optional_made_required")).toBe(true);
      expect(kinds.has("required_field_added")).toBe(true);
    });
  });

  describe("Deterministic property-based IDOR fuzzer", () => {
    it("is deterministic for a fixed seed and verifies 100% 403 cross-tenant denial", () => {
      const runA = runPropertyIdorFuzz({
        tenantId: "tenant-alpha",
        suiteName: "idor-gate",
        explicitCases: [],
        seed: 424242,
        generatedPermutations: 16,
      });
      const runB = runPropertyIdorFuzz({
        tenantId: "tenant-alpha",
        suiteName: "idor-gate",
        explicitCases: [],
        seed: 424242,
        generatedPermutations: 16,
      });

      expect(runA).toEqual(runB);
      expect(runA.totalCases).toBe(16);
      expect(runA.crossTenantAttempts).toBe(16);
      expect(runA.deniedCount).toBe(16);
      expect(runA.leakedCount).toBe(0);
      expect(runA.denialRate).toBe(1);
      expect(runA.passed).toBe(true);
    });

    it("fails the gate immediately if any cross-tenant probe leaks with 200", () => {
      const leakyReport = runPropertyIdorFuzz({
        tenantId: "tenant-alpha",
        suiteName: "idor-leak-test",
        explicitCases: [
          {
            caseId: "leak-probe",
            ownerTenantId: "tenant-alpha",
            requesterTenantId: "tenant-evil",
            requesterActorId: "actor-evil",
            resourceId: "secret-doc",
            operation: "export",
          },
        ],
        seed: 7,
        generatedPermutations: 4,
        accessEvaluator: (probe) => {
          if (probe.caseId === "leak-probe") {
            return {
              allowed: true,
              statusCode: 200,
              reasonCode: "AUTHORIZED",
            };
          }
          return {
            allowed: false,
            statusCode: 403,
            reasonCode: "TENANT_ACCESS_DENIED",
          };
        },
      });

      expect(leakyReport.passed).toBe(false);
      expect(leakyReport.leakedCount).toBe(1);
      expect(leakyReport.denialRate).toBeLessThan(1);
    });
  });

  describe("Load & CI runtime SLA budget checker (< 8 min = 480_000ms)", () => {
    it("passes when runtime is strictly under 480_000ms and latency/errors are within budget", () => {
      const report = evaluateLoadRegression(createHealthyLoadProfile());
      expect(report.passed).toBe(true);
      expect(report.slaBudgetMs).toBe(CI_SLA_RUNTIME_BUDGET_MS);
      expect(report.withinRuntimeSla).toBe(true);
      expect(report.withinP95Budget).toBe(true);
      expect(report.withinP99Budget).toBe(true);
      expect(report.withinErrorRateBudget).toBe(true);
      expect(report.violations).toHaveLength(0);
    });

    it("fails when estimated CI runtime hits or exceeds 480_000ms or latency budgets are breached", () => {
      const report = evaluateLoadRegression({
        virtualUsers: 100,
        durationMs: 420_000,
        fixtureSetupMs: 75_000,
        p95LatencyMs: 310,
        p99LatencyMs: 640,
        estimatedCiRuntimeMs: 480_000,
        errorRate: 0.05,
      });

      expect(report.passed).toBe(false);
      expect(report.withinRuntimeSla).toBe(false);
      expect(report.totalEstimatedCiRuntimeMs).toBe(495_000);
      expect(report.withinP95Budget).toBe(false);
      expect(report.withinP99Budget).toBe(false);
      expect(report.withinErrorRateBudget).toBe(false);
      expect(report.violations).toHaveLength(4);
    });
  });

  describe("Idempotency replay, 409 conflict, degraded fallback [SES-2], and CloudEvents [SES-3]", () => {
    it("replays identical idempotency key without duplicating snapshots or events and returns 409 on payload conflict", () => {
      const store = createCiQualitySnapshotStore();
      const emitted: CiSuiteCloudEvent[] = [];
      const payload = createValidRequest({ idempotencyKey: "idem-replay-1" });

      const first = executeCiQualitySuite(payload, {
        store,
        eventSink: (evt) => {
          emitted.push(evt);
        },
      });
      expect(first.ok).toBe(true);
      expect(first.statusCode).toBe(201);
      if (first.ok) {
        expect(first.body.replayed).toBe(false);
        expect(first.body.entity).toBe(CI_SNAPSHOT_ENTITY);
        expect(first.body.cloudEvent.type).toBe(CI_SUITE_EVENT_TYPE);
      }

      const replay = executeCiQualitySuite(payload, {
        store,
        eventSink: (evt) => {
          emitted.push(evt);
        },
      });
      expect(replay.ok).toBe(true);
      expect(replay.statusCode).toBe(200);
      if (first.ok && replay.ok) {
        expect(replay.body.replayed).toBe(true);
        expect(replay.body.snapshot.snapshotId).toBe(
          first.body.snapshot.snapshotId
        );
      }
      expect(emitted).toHaveLength(1);
      expect(store.listSnapshotsForTenant("tenant-alpha")).toHaveLength(1);

      const conflict = executeCiQualitySuite(
        createValidRequest({
          idempotencyKey: "idem-replay-1",
          suiteName: "mutated-suite-name",
        }),
        { store }
      );
      expect(conflict.ok).toBe(false);
      expect(conflict.statusCode).toBe(409);
      if (!conflict.ok) {
        expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });

    it("executes degraded static contract + local IDOR fuzz pass when CI runner is unavailable", () => {
      const store = createCiQualitySnapshotStore();
      const result = executeCiQualitySuite(
        createValidRequest({
          idempotencyKey: "idem-degraded-1",
          simulateRunnerUnavailable: true,
        }),
        { store }
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.body.degraded).toBe(true);
        expect(result.body.fallbackReason).toContain(
          "EXTERNAL_CI_RUNNER_UNAVAILABLE"
        );
        expect(result.body.snapshot.overallStatus).toBe("degraded_pass");
        expect(
          result.body.snapshot.loadRegressionReport.hermeticFixtureMode
        ).toBe("static_local_fallback");
        expect(result.body.snapshot.idorFuzzReport.denialRate).toBe(1);
        expect(result.body.cloudEvent.data.degraded).toBe(true);
      }
    });
  });

  describe("Remix loader/action HTTP contract & ReBAC tenant isolation [SES-1]", () => {
    it("creates snapshot via POST action, reads via GET loader, and enforces 403 TENANT_ACCESS_DENIED on cross-tenant access", async () => {
      const store = createCiQualitySnapshotStore();
      const postRequest = new Request(`https://studio.local${CI_SUITE_ROUTE}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify(
          createValidRequest({ idempotencyKey: "idem-http-1" })
        ),
      });

      const postResponse = await handleCiSuiteAction(
        { request: postRequest },
        { store }
      );
      expect(postResponse.status).toBe(201);
      const created = (await postResponse.json()) as CiQualityRunResponse;
      expect(created.protocol).toBe(CORE_UNIQUE_PROTOCOL);
      expect(created.snapshot.entity).toBe(CI_SNAPSHOT_ENTITY);
      expect(created.cloudEvent.type).toBe(CI_SUITE_EVENT_TYPE);

      const snapshotId = created.snapshot.snapshotId;

      const sameTenantGet = await handleCiSuiteLoader(
        {
          request: new Request(
            `https://studio.local${CI_SUITE_ROUTE}?snapshotId=${snapshotId}`,
            {
              method: "GET",
              headers: { "x-tenant-id": "tenant-alpha" },
            }
          ),
        },
        { store }
      );
      expect(sameTenantGet.status).toBe(200);

      const crossTenantGet = await handleCiSuiteLoader(
        {
          request: new Request(
            `https://studio.local${CI_SUITE_ROUTE}?snapshotId=${snapshotId}`,
            {
              method: "GET",
              headers: { "x-tenant-id": "tenant-beta" },
            }
          ),
        },
        { store }
      );
      expect(crossTenantGet.status).toBe(403);
      const crossTenantErr =
        (await crossTenantGet.json()) as CiSuiteErrorResponse;
      expect(crossTenantErr.error.code).toBe("TENANT_ACCESS_DENIED");

      const crossTenantPost = await handleCiSuiteAction(
        {
          request: new Request(`https://studio.local${CI_SUITE_ROUTE}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-tenant-id": "tenant-beta",
            },
            body: JSON.stringify(
              createValidRequest({
                tenantId: "tenant-alpha",
                idempotencyKey: "idem-http-2",
              })
            ),
          }),
        },
        { store }
      );
      expect(crossTenantPost.status).toBe(403);
      const postErr = (await crossTenantPost.json()) as CiSuiteErrorResponse;
      expect(postErr.error.code).toBe("TENANT_ACCESS_DENIED");
    });

    it("supports x-ci-runner-unavailable header drill and rejects non-POST methods with 405", async () => {
      const store = createCiQualitySnapshotStore();

      const putResponse = await handleCiSuiteAction(
        {
          request: new Request(`https://studio.local${CI_SUITE_ROUTE}`, {
            method: "PUT",
          }),
        },
        { store }
      );
      expect(putResponse.status).toBe(405);

      const degradedPost = await handleCiSuiteAction(
        {
          request: new Request(`https://studio.local${CI_SUITE_ROUTE}`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-tenant-id": "tenant-alpha",
              "x-ci-runner-unavailable": "true",
            },
            body: JSON.stringify(
              createValidRequest({ idempotencyKey: "idem-http-degraded" })
            ),
          }),
        },
        { store }
      );
      expect(degradedPost.status).toBe(201);
      const body = (await degradedPost.json()) as CiQualityRunResponse;
      expect(body.degraded).toBe(true);
      expect(body.snapshot.overallStatus).toBe("degraded_pass");
    });
  });
});

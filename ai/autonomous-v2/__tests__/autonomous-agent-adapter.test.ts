import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.self-optimizing-autonomous-domain-agent-v2";
import {
  AUTONOMOUS_AGENT_EVENT_TYPE,
  AUTONOMOUS_AGENT_ROUTE,
  AUTONOMOUS_AGENT_RUNS_ENTITY,
  CORE_UNIQUE_SCHEMA_VERSION,
  MAX_ALLOWED_STEPS,
  SLA_MAX_DURATION_MS,
  createAutonomousAgentAdapter,
  defaultAutonomousAgentAdapter,
  executeBoundedAgentGraph,
  validateCoreUniqueAgentRunInput,
} from "../index";
import type {
  AutonomousAgentCloudEvent,
  CoreUniqueAgentRunInput,
} from "../index";

const buildValidPayload = (
  overrides?: Partial<Record<string, unknown>>
): Record<string, unknown> => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    tenantId: "tenant-alpha",
    actorId: "actor-01",
    goal: "Optimize landing page conversion funnel for checkout flow",
    maxSteps: 6,
    maxCostUsd: 1.5,
    allowedTools: ["dom_inspector", "copy_optimizer", "lighthouse_auditor"],
    evaluationCriteria: [
      "accessibility_score_gte_95",
      "lcp_under_2s",
      "cta_clarity",
    ],
    idempotencyKey: "idem-run-0001",
    targetQualityScore: 0.88,
    stepCostUsd: 0.05,
    ...(overrides ?? {}),
  };
};

describe("R05-F35 Self-Optimizing Autonomous Domain Agent v2", () => {
  beforeEach(() => {
    defaultAutonomousAgentAdapter.store.clear();
  });

  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts a valid Core-Unique payload and normalizes defaults", () => {
      const result = validateCoreUniqueAgentRunInput(buildValidPayload());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.schemaVersion).toBe("internal.core.v1");
        expect(result.value.tenantId).toBe("tenant-alpha");
        expect(result.value.maxSteps).toBe(6);
        expect(result.value.allowedTools).toEqual([
          "dom_inspector",
          "copy_optimizer",
          "lighthouse_auditor",
        ]);
      }
    });

    it("rejects maxSteps exceeding the strict cap of 12", () => {
      const result = validateCoreUniqueAgentRunInput(
        buildValidPayload({ maxSteps: 13 })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("SCHEMA_VALIDATION_FAILED");
        expect(
          result.errors.some((err) =>
            err.includes(`between 1 and ${MAX_ALLOWED_STEPS}`)
          )
        ).toBe(true);
      }
    });

    it("rejects invalid schemaVersion, non-positive maxCostUsd, and empty arrays", () => {
      const result = validateCoreUniqueAgentRunInput(
        buildValidPayload({
          schemaVersion: "internal.core.v2",
          maxCostUsd: 0,
          allowedTools: [],
          evaluationCriteria: [],
          idempotencyKey: "abc",
        })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.length).toBeGreaterThanOrEqual(5);
      }
    });
  });

  describe("Bounded ReAct / plan-execute state graph engine", () => {
    it("transitions through plan -> act -> observe -> reflect -> completed and records score improvements", () => {
      const validated = validateCoreUniqueAgentRunInput(
        buildValidPayload({ maxSteps: 8, targetQualityScore: 0.88 })
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) {
        return;
      }

      const execution = executeBoundedAgentGraph(validated.value);
      expect(execution.status).toBe("completed");
      expect(execution.degraded).toBe(false);
      expect(execution.fallbackReason).toBeNull();
      expect(execution.stepsExecuted).toBeGreaterThan(0);
      expect(execution.stepsExecuted).toBeLessThanOrEqual(8);
      expect(execution.finalScore).toBeGreaterThanOrEqual(0.88);
      expect(execution.scoreImprovement).toBeGreaterThan(0);
      expect(execution.stateHistory.slice(0, 4)).toEqual([
        "plan",
        "act",
        "observe",
        "reflect",
      ]);
      expect(execution.stateHistory[execution.stateHistory.length - 1]).toBe(
        "completed"
      );

      for (const iteration of execution.iterations) {
        expect(iteration.scoreAfter).toBeGreaterThan(iteration.scoreBefore);
        expect(iteration.scoreDelta).toBeGreaterThan(0);
      }
    });

    it("strictly halts at step ceiling with halted_max_steps and never infinite-loops", () => {
      const validated = validateCoreUniqueAgentRunInput(
        buildValidPayload({
          maxSteps: 3,
          maxCostUsd: 10,
          targetQualityScore: 1,
        })
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) {
        return;
      }

      const execution = executeBoundedAgentGraph(validated.value);
      expect(execution.status).toBe("halted_max_steps");
      expect(execution.stepsExecuted).toBe(3);
      expect(execution.stateHistory[execution.stateHistory.length - 1]).toBe(
        "halted_max_steps"
      );
    });

    it("strictly halts before exceeding maxCostUsd with halted_budget", () => {
      const validated = validateCoreUniqueAgentRunInput(
        buildValidPayload({
          maxSteps: 12,
          maxCostUsd: 0.12,
          stepCostUsd: 0.05,
          targetQualityScore: 0.99,
        })
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) {
        return;
      }

      const execution = executeBoundedAgentGraph(validated.value);
      expect(execution.status).toBe("halted_budget");
      expect(execution.stepsExecuted).toBe(2);
      expect(execution.totalCostUsd).toBeLessThanOrEqual(0.12);
      expect(execution.stateHistory[execution.stateHistory.length - 1]).toBe(
        "halted_budget"
      );
    });

    it("enforces hard cap of 12 steps even if called directly with a larger step count", () => {
      const directInput: CoreUniqueAgentRunInput = {
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: "tenant-alpha",
        actorId: "actor-01",
        goal: "Verify hard step cap enforcement",
        maxSteps: 99,
        maxCostUsd: 50,
        allowedTools: ["analyzer"],
        evaluationCriteria: ["precision"],
        idempotencyKey: "idem-hard-cap",
        targetQualityScore: 1,
        stepCostUsd: 0.01,
      };

      const execution = executeBoundedAgentGraph(directInput);
      expect(execution.stepsExecuted).toBe(MAX_ALLOWED_STEPS);
      expect(execution.status).toBe("halted_max_steps");
    });

    it("meets the < 1500ms sandbox spin-up & bounded graph execution SLA benchmark", () => {
      const validated = validateCoreUniqueAgentRunInput(
        buildValidPayload({
          maxSteps: 12,
          maxCostUsd: 5,
          targetQualityScore: 0.99,
        })
      );
      expect(validated.ok).toBe(true);
      if (!validated.ok) {
        return;
      }

      const start = performance.now();
      const execution = executeBoundedAgentGraph(validated.value);
      const elapsedMs = performance.now() - start;

      expect(elapsedMs).toBeLessThan(SLA_MAX_DURATION_MS);
      expect(execution.totalDurationMs).toBeLessThan(SLA_MAX_DURATION_MS);
      expect(execution.sandboxSpinUpMs).toBeLessThan(SLA_MAX_DURATION_MS);
      expect(execution.withinSla).toBe(true);
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant execution, run lookup, and run listing with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = createAutonomousAgentAdapter();

      const crossTenantExec = adapter.executeRun(
        buildValidPayload({ tenantId: "tenant-beta" }),
        { authenticatedTenantId: "tenant-alpha", authenticatedActorId: "a1" }
      );
      expect(crossTenantExec.ok).toBe(false);
      if (!crossTenantExec.ok) {
        expect(crossTenantExec.status).toBe(403);
        expect(crossTenantExec.code).toBe("TENANT_ACCESS_DENIED");
      }

      const created = adapter.executeRun(
        buildValidPayload({ tenantId: "tenant-alpha" }),
        { authenticatedTenantId: "tenant-alpha", authenticatedActorId: "a1" }
      );
      expect(created.ok).toBe(true);
      if (!created.ok) {
        return;
      }

      const idorRead = adapter.getRun(created.run.runId, {
        authenticatedTenantId: "tenant-beta",
      });
      expect(idorRead.ok).toBe(false);
      if (!idorRead.ok) {
        expect(idorRead.status).toBe(403);
        expect(idorRead.code).toBe("TENANT_ACCESS_DENIED");
      }

      const idorList = adapter.listRuns("tenant-alpha", {
        authenticatedTenantId: "tenant-beta",
      });
      expect(idorList.ok).toBe(false);
      if (!idorList.ok) {
        expect(idorList.status).toBe(403);
        expect(idorList.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests without re-running or duplicating events, and returns 409 on payload conflict", () => {
      const adapter = createAutonomousAgentAdapter();
      const payload = buildValidPayload({ idempotencyKey: "idem-replay-42" });

      const first = adapter.executeRun(payload, {
        authenticatedTenantId: "tenant-alpha",
      });
      expect(first.ok).toBe(true);
      if (!first.ok) {
        return;
      }
      expect(first.status).toBe(201);
      expect(first.idempotentReplay).toBe(false);
      expect(first.event).not.toBeNull();

      const replay = adapter.executeRun(payload, {
        authenticatedTenantId: "tenant-alpha",
      });
      expect(replay.ok).toBe(true);
      if (!replay.ok) {
        return;
      }
      expect(replay.status).toBe(200);
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.run.runId).toBe(first.run.runId);
      expect(replay.event).toBeNull();
      expect(adapter.store.listEvents().length).toBe(1);

      const conflict = adapter.executeRun(
        buildValidPayload({
          idempotencyKey: "idem-replay-42",
          goal: "Mutated goal with conflicting fingerprint",
        }),
        { authenticatedTenantId: "tenant-alpha" }
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded plan-only fallback drill", () => {
    it("emits deterministic plan-only dry-run artifact when R38 model router is unavailable", () => {
      const adapterA = createAutonomousAgentAdapter();
      const adapterB = createAutonomousAgentAdapter();
      const payload = buildValidPayload({ idempotencyKey: "idem-degraded-1" });

      const resA = adapterA.executeRun(
        payload,
        { authenticatedTenantId: "tenant-alpha" },
        {
          upstreamAvailable: false,
          fallbackReason: "R38_MODEL_ROUTER_UNAVAILABLE",
        }
      );
      const resB = adapterB.executeRun(
        payload,
        { authenticatedTenantId: "tenant-alpha" },
        {
          upstreamAvailable: false,
          fallbackReason: "R38_MODEL_ROUTER_UNAVAILABLE",
        }
      );

      expect(resA.ok).toBe(true);
      expect(resB.ok).toBe(true);
      if (!resA.ok || !resB.ok) {
        return;
      }

      expect(resA.run.execution.status).toBe("degraded_plan_only");
      expect(resA.run.execution.degraded).toBe(true);
      expect(resA.run.execution.fallbackReason).toBe(
        "R38_MODEL_ROUTER_UNAVAILABLE"
      );
      expect(resA.run.execution.totalCostUsd).toBe(0);
      expect(resA.run.execution.stepsExecuted).toBe(0);
      expect(resA.run.execution.dryRunArtifact).not.toBeNull();
      expect(resA.run.execution.dryRunArtifact?.executionMode).toBe(
        "plan_only_dry_run"
      );
      expect(resA.run.execution.dryRunArtifact?.deterministicHash).toBe(
        resB.run.execution.dryRunArtifact?.deterministicHash
      );
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits com.atelier.r05.self_optimizing_autonomous_domain_agent_v2.v1 CloudEvent with run metadata", () => {
      const adapter = createAutonomousAgentAdapter();
      const captured: AutonomousAgentCloudEvent[] = [];

      const result = adapter.executeRun(
        buildValidPayload({ idempotencyKey: "idem-event-01" }),
        { authenticatedTenantId: "tenant-alpha" },
        {
          onEvent: (evt) => {
            captured.push(evt);
          },
        }
      );

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }

      expect(captured.length).toBe(1);
      const event = captured[0];
      expect(event.specversion).toBe("1.0");
      expect(event.type).toBe(AUTONOMOUS_AGENT_EVENT_TYPE);
      expect(event.source).toBe(AUTONOMOUS_AGENT_ROUTE);
      expect(event.subject).toBe(result.run.runId);
      expect(event.data.entity).toBe(AUTONOMOUS_AGENT_RUNS_ENTITY);
      expect(event.data.schemaVersion).toBe(CORE_UNIQUE_SCHEMA_VERSION);
      expect(event.data.tenantId).toBe("tenant-alpha");
      expect(event.data.status).toBe("completed");
    });
  });

  describe("Remix loader & action route contract", () => {
    it("executes POST action, replays idempotently, fetches via GET loader, blocks IDOR, and supports degraded header", async () => {
      const baseUrl = `https://webstudio.local${AUTONOMOUS_AGENT_ROUTE}`;

      const createReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-01",
        },
        body: JSON.stringify(
          buildValidPayload({ idempotencyKey: "idem-http-01" })
        ),
      });

      const createRes = await action({ request: createReq });
      expect(createRes.status).toBe(201);
      const createBody = (await createRes.json()) as {
        readonly entity: string;
        readonly idempotentReplay: boolean;
        readonly run: { readonly runId: string; readonly tenantId: string };
        readonly event: { readonly type: string };
      };
      expect(createBody.entity).toBe(AUTONOMOUS_AGENT_RUNS_ENTITY);
      expect(createBody.idempotentReplay).toBe(false);
      expect(createBody.event.type).toBe(AUTONOMOUS_AGENT_EVENT_TYPE);

      const replayReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
        },
        body: JSON.stringify(
          buildValidPayload({ idempotencyKey: "idem-http-01" })
        ),
      });
      const replayRes = await action({ request: replayReq });
      expect(replayRes.status).toBe(200);
      expect(replayRes.headers.get("x-idempotent-replay")).toBe("true");

      const getOwnReq = new Request(
        `${baseUrl}?runId=${encodeURIComponent(createBody.run.runId)}`,
        {
          method: "GET",
          headers: { "x-tenant-id": "tenant-alpha" },
        }
      );
      const getOwnRes = await loader({ request: getOwnReq });
      expect(getOwnRes.status).toBe(200);

      const getIdorReq = new Request(
        `${baseUrl}?runId=${encodeURIComponent(createBody.run.runId)}`,
        {
          method: "GET",
          headers: { "x-tenant-id": "tenant-other" },
        }
      );
      const getIdorRes = await loader({ request: getIdorReq });
      expect(getIdorRes.status).toBe(403);
      const idorBody = (await getIdorRes.json()) as { readonly error: string };
      expect(idorBody.error).toBe("TENANT_ACCESS_DENIED");

      const degradedReq = new Request(baseUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-alpha",
          "x-upstream-status": "sandbox_unavailable",
        },
        body: JSON.stringify(
          buildValidPayload({ idempotencyKey: "idem-http-degraded" })
        ),
      });
      const degradedRes = await action({ request: degradedReq });
      expect(degradedRes.status).toBe(201);
      const degradedBody = (await degradedRes.json()) as {
        readonly run: {
          readonly execution: {
            readonly degraded: boolean;
            readonly fallbackReason: string | null;
          };
        };
      };
      expect(degradedBody.run.execution.degraded).toBe(true);
      expect(degradedBody.run.execution.fallbackReason).toBe(
        "SANDBOX_WORKER_UNAVAILABLE"
      );
    });
  });
});

import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_AI_MODEL_CANDIDATES,
  OWN04_CONTRACT_ID,
  R38_ENTITY_TABLE,
  R38_EVENT_TYPE,
  R38_ROUTE_PATH,
  createR38AiRouterAdapter,
  handleR38AiRouterRequest,
  scanAndRedactDlp,
  selectParetoModelRoute,
  validateOwn04RoutingRequest,
} from "../index";
import type { AiModelCandidate, R38EventEnvelope } from "../index";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r38-unified-ai-router-dlp-guardrails";

const buildValidPayload = (overrides: Record<string, unknown> = {}) => {
  return {
    contract: OWN04_CONTRACT_ID,
    tenantId: "tenant-alpha",
    actorId: "actor-1",
    messages: [{ role: "user", content: "Summarize Q4 product launch notes." }],
    maxCostUsd: 0.002,
    maxLatencyMs: 500,
    minQualityScore: 0.85,
    dlpMode: "redact",
    idempotencyKey: "idem-001",
    ...overrides,
  };
};

describe("R38 Unified AI Router & DLP Guardrails (R05-F10 / OWN-04)", () => {
  describe("OWN-04 schema validation", () => {
    it("accepts a valid OWN-04 payload", () => {
      const result = validateOwn04RoutingRequest(buildValidPayload());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.contract).toBe(OWN04_CONTRACT_ID);
        expect(result.value.tenantId).toBe("tenant-alpha");
        expect(result.value.dlpMode).toBe("redact");
      }
    });

    it("rejects missing required fields and invalid constraints with 400", async () => {
      const adapter = createR38AiRouterAdapter();
      const outcome = await adapter.routeRequest({
        contract: "contracts.ai.router.invalid.v0",
        tenantId: "",
        actorId: "",
        messages: [],
        maxCostUsd: -1,
        maxLatencyMs: 0,
        minQualityScore: 1.5,
        dlpMode: "invalid-mode",
        idempotencyKey: "",
      });

      expect(outcome.status).toBe(400);
      if (outcome.status === 400) {
        expect(outcome.body.code).toBe("INVALID_OWN04_PAYLOAD");
        expect(outcome.body.details.length).toBeGreaterThanOrEqual(7);
      }
    });
  });

  describe("Pareto frontier model routing", () => {
    it("excludes dominated candidates and selects an eligible frontier model", () => {
      const result = selectParetoModelRoute(DEFAULT_AI_MODEL_CANDIDATES, {
        maxCostUsd: 0.002,
        maxLatencyMs: 500,
        minQualityScore: 0.85,
      });

      expect(result.dominatedIds).toContain("r38-legacy-dominated");
      expect(
        result.frontier.some((item) => item.id === "r38-legacy-dominated")
      ).toBe(false);
      expect(result.selected.id).toBe("r38-mini-balanced");
      expect(result.constraintRelaxed).toBe(false);
    });

    it("respects tight latency and cost budgets across custom candidates", () => {
      const customCandidates: readonly AiModelCandidate[] = [
        {
          id: "cheap-fast",
          provider: "openai-compat",
          model: "nano",
          costPer1kTokensUsd: 0.0001,
          p95LatencyMs: 120,
          qualityScore: 0.8,
          region: "us-east-1",
        },
        {
          id: "dominated-slow",
          provider: "openai-compat",
          model: "slow-low",
          costPer1kTokensUsd: 0.0005,
          p95LatencyMs: 400,
          qualityScore: 0.75,
          region: "us-east-1",
        },
        {
          id: "expensive-pro",
          provider: "openai-compat",
          model: "pro",
          costPer1kTokensUsd: 0.01,
          p95LatencyMs: 900,
          qualityScore: 0.98,
          region: "us-east-1",
        },
      ];

      const result = selectParetoModelRoute(customCandidates, {
        maxCostUsd: 0.0003,
        maxLatencyMs: 200,
        minQualityScore: 0.75,
      });

      expect(result.dominatedIds).toEqual(["dominated-slow"]);
      expect(result.selected.id).toBe("cheap-fast");
    });
  });

  describe("DLP PII and secret guardrails", () => {
    const sensitivePrompt =
      "Contact alice.smith@example.com or (555) 234-5678, SSN 123-45-6789, card 4111-1111-1111-1111, AWS AKIAIOSFODNN7EXAMPLE, key sk-test1234567890abcdef1234, auth Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.";

    it("detects and redacts all PII and secret classes in redact mode", () => {
      const scan = scanAndRedactDlp(
        [{ role: "user", content: sensitivePrompt }],
        "redact"
      );

      expect(scan.blocked).toBe(false);
      expect(scan.hasFindings).toBe(true);
      expect(scan.hasHighSeverityFindings).toBe(true);
      expect(scan.redactionCount).toBe(7);
      const sanitized = scan.sanitizedMessages[0]?.content ?? "";
      expect(sanitized).toContain("[REDACTED:EMAIL]");
      expect(sanitized).toContain("[REDACTED:PHONE]");
      expect(sanitized).toContain("[REDACTED:SSN]");
      expect(sanitized).toContain("[REDACTED:CREDIT_CARD]");
      expect(sanitized).toContain("[REDACTED:AWS_ACCESS_KEY]");
      expect(sanitized).toContain("[REDACTED:API_KEY]");
      expect(sanitized).toContain("[REDACTED:BEARER_TOKEN]");
      expect(sanitized).not.toContain("AKIAIOSFODNN7EXAMPLE");
      expect(sanitized).not.toContain("123-45-6789");
    });

    it("blocks high-severity secrets with 422 in block mode", async () => {
      const adapter = createR38AiRouterAdapter();
      const outcome = await adapter.routeRequest(
        buildValidPayload({
          dlpMode: "block",
          idempotencyKey: "idem-dlp-block",
          messages: [
            {
              role: "user",
              content: "My token is sk-test1234567890abcdef1234",
            },
          ],
        })
      );

      expect(outcome.status).toBe(422);
      if (outcome.status === 422) {
        expect(outcome.body.code).toBe("DLP_POLICY_BLOCKED");
        expect(outcome.body.dlp.blocked).toBe(true);
        expect(outcome.body.dlp.hasHighSeverityFindings).toBe(true);
      }
    });

    it("records findings without modifying messages in audit mode", () => {
      const scan = scanAndRedactDlp(
        [{ role: "user", content: "Email me at alice.smith@example.com" }],
        "audit"
      );

      expect(scan.blocked).toBe(false);
      expect(scan.hasFindings).toBe(true);
      expect(scan.redactionCount).toBe(0);
      expect(scan.sanitizedMessages[0]?.content).toBe(
        "Email me at alice.smith@example.com"
      );
    });
  });

  describe("[SES-1] ReBAC tenant isolation and IDOR protection", () => {
    it("denies cross-tenant POST routing and cross-tenant GET trace reads with 403", async () => {
      const adapter = createR38AiRouterAdapter();

      const validWrite = await adapter.routeRequest(
        buildValidPayload({
          tenantId: "tenant-alpha",
          actorId: "actor-alpha",
          idempotencyKey: "idem-iso-1",
        }),
        { tenantId: "tenant-alpha", actorId: "actor-alpha" }
      );
      expect(validWrite.status).toBe(200);

      const crossTenantWrite = await adapter.routeRequest(
        buildValidPayload({
          tenantId: "tenant-alpha",
          actorId: "actor-beta",
          idempotencyKey: "idem-iso-2",
        }),
        { tenantId: "tenant-beta", actorId: "actor-beta" }
      );
      expect(crossTenantWrite.status).toBe(403);
      if (crossTenantWrite.status === 403) {
        expect(crossTenantWrite.body.code).toBe("TENANT_ACCESS_DENIED");
      }

      const crossTenantRead = adapter.listTenantTraces(
        "tenant-beta",
        "actor-beta",
        "tenant-alpha"
      );
      expect(crossTenantRead.ok).toBe(false);
      if (!crossTenantRead.ok) {
        expect(crossTenantRead.code).toBe("TENANT_ACCESS_DENIED");
      }

      const unauthorizedActor = await adapter.routeRequest(
        buildValidPayload({
          tenantId: "tenant-alpha",
          actorId: "unauthorized:guest",
          idempotencyKey: "idem-iso-3",
        })
      );
      expect(unauthorizedActor.status).toBe(403);
    });
  });

  describe("Idempotency replay and 409 conflict detection", () => {
    it("replays cached trace for identical key+payload and rejects payload mismatch with 409", async () => {
      const adapter = createR38AiRouterAdapter();
      const basePayload = buildValidPayload({
        idempotencyKey: "idem-replay-1",
      });

      const first = await adapter.routeRequest(basePayload);
      expect(first.status).toBe(200);

      const replay = await adapter.routeRequest(basePayload);
      expect(replay.status).toBe(200);

      if (first.status === 200 && replay.status === 200) {
        expect(replay.body.trace.traceId).toBe(first.body.trace.traceId);
        expect(replay.body.trace.replayed).toBe(true);
      }

      const conflict = await adapter.routeRequest(
        buildValidPayload({
          idempotencyKey: "idem-replay-1",
          messages: [{ role: "user", content: "Different prompt payload." }],
        })
      );
      expect(conflict.status).toBe(409);
      if (conflict.status === 409) {
        expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill when upstream R38 fails", () => {
    it("falls back to local Pareto routing and opens circuit after threshold failures", async () => {
      let upstreamCalls = 0;
      const adapter = createR38AiRouterAdapter({
        circuitFailureThreshold: 2,
        upstreamProvider: () => {
          upstreamCalls += 1;
          throw new Error("R38 upstream timeout");
        },
      });

      const first = await adapter.routeRequest(
        buildValidPayload({ idempotencyKey: "idem-deg-1" })
      );
      expect(first.status).toBe(200);
      if (first.status === 200) {
        expect(first.body.trace.degraded).toBe(true);
        expect(first.body.trace.fallbackReason).toContain(
          "UPSTREAM_R38_UNAVAILABLE"
        );
        expect(first.body.trace.selectedModel.id).toBe("r38-mini-balanced");
      }

      const second = await adapter.routeRequest(
        buildValidPayload({ idempotencyKey: "idem-deg-2" })
      );
      expect(second.status).toBe(200);

      const third = await adapter.routeRequest(
        buildValidPayload({ idempotencyKey: "idem-deg-3" })
      );
      expect(third.status).toBe(200);
      if (third.status === 200) {
        expect(third.body.trace.degraded).toBe(true);
        expect(third.body.trace.fallbackReason).toBe(
          "UPSTREAM_R38_CIRCUIT_OPEN"
        );
      }
      expect(upstreamCalls).toBe(2);
    });
  });

  describe("[SES-3] Event emission envelope", () => {
    it("emits com.atelier.r05.r38_unified_ai_router_dlp_guardrails.v1 to ring buffer and sink", async () => {
      const sinkEvents: R38EventEnvelope[] = [];
      const adapter = createR38AiRouterAdapter({
        maxEventBufferSize: 2,
        eventSink: (event) => {
          sinkEvents.push(event);
        },
      });

      await adapter.routeRequest(buildValidPayload({ idempotencyKey: "ev-1" }));
      await adapter.routeRequest(buildValidPayload({ idempotencyKey: "ev-2" }));
      await adapter.routeRequest(buildValidPayload({ idempotencyKey: "ev-3" }));

      expect(sinkEvents.length).toBe(3);
      expect(sinkEvents[0]?.type).toBe(R38_EVENT_TYPE);
      expect(sinkEvents[0]?.source).toBe(R38_ROUTE_PATH);
      expect(sinkEvents[0]?.data.status).toBe("routed");

      const buffered = adapter.getEvents();
      expect(buffered.length).toBe(2);
    });
  });

  describe("SLA benchmark (< 10ms P99 router + DLP overhead)", () => {
    it("maintains P99 overhead under 10ms across 100 iterations", async () => {
      const adapter = createR38AiRouterAdapter();
      const timingsMs: number[] = [];

      for (let i = 0; i < 100; i += 1) {
        const start = performance.now();
        const outcome = await adapter.routeRequest(
          buildValidPayload({
            idempotencyKey: `sla-iter-${i}`,
            messages: [
              {
                role: "user",
                content: `Iteration ${i}: contact user${i}@example.com for invoice review.`,
              },
            ],
          })
        );
        const elapsed = performance.now() - start;
        expect(outcome.status).toBe(200);
        timingsMs.push(elapsed);
      }

      timingsMs.sort((a, b) => a - b);
      const p99Index = Math.min(
        timingsMs.length - 1,
        Math.ceil(0.99 * timingsMs.length) - 1
      );
      const p99Ms = timingsMs[p99Index] ?? 0;
      expect(p99Ms).toBeLessThan(10);
    });
  });

  describe("HTTP route handler contract (loader, action, method validation)", () => {
    it("handles POST action, GET loader, and rejects unsupported methods with 405", async () => {
      const postReq = new Request(`https://studio.local${R38_ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-http",
          "x-actor-id": "actor-http",
        },
        body: JSON.stringify(
          buildValidPayload({
            tenantId: "tenant-http",
            actorId: "actor-http",
            idempotencyKey: "http-idem-1",
          })
        ),
      });

      const postRes = await routeAction({ request: postReq });
      expect(postRes.status).toBe(200);
      expect(postRes.headers.get("x-r38-contract")).toBe(OWN04_CONTRACT_ID);
      const postBody = (await postRes.json()) as {
        readonly entity: string;
        readonly trace: { readonly traceId: string };
      };
      expect(postBody.entity).toBe(R38_ENTITY_TABLE);
      expect(postBody.trace.traceId).toMatch(/^tr_/);

      const getReq = new Request(
        `https://studio.local${R38_ROUTE_PATH}?tenantId=tenant-http&traceId=${encodeURIComponent(postBody.trace.traceId)}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-http",
            "x-actor-id": "actor-http",
          },
        }
      );

      const getRes = await routeLoader({ request: getReq });
      expect(getRes.status).toBe(200);
      const getBody = (await getRes.json()) as {
        readonly trace: { readonly traceId: string };
      };
      expect(getBody.trace.traceId).toBe(postBody.trace.traceId);

      const adapter = createR38AiRouterAdapter();
      const deleteRes = await handleR38AiRouterRequest(
        new Request(`https://studio.local${R38_ROUTE_PATH}`, {
          method: "DELETE",
        }),
        adapter
      );
      expect(deleteRes.status).toBe(405);
    });
  });
});

import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CWV_EFFORT_LEVEL,
  CWV_ERROR_CODES,
  CWV_MAX_PAYLOAD_BYTES,
  CWV_OPTIMIZER_ENDPOINT,
  CWV_OPTIMIZER_EVENT_TYPE,
  CWV_OPTIMIZER_OWNER,
  CWV_RISK_LEVEL,
  CWV_RRF_K,
  CWV_STATE_STATUS,
  CwvOptimizerError,
  applyPredicatePushdown,
  createCwvOptimizerAdapter,
  createCwvOptimizerService,
  handleCwvOptimizerHttpRequest,
  hasPermissionBit,
  intersectPermissionBitmaps,
  rankActionsWithRrf,
  toPermissionBitmap,
  validateCwvOptimizeRequest,
  verifyStateChecksumChain,
  type CwvActionCandidate,
  type CwvErrorEnvelope,
  type CwvMetricSnapshot,
  type CwvOptimizeRequest,
  type CwvOptimizeResponse,
  type CwvStatePageResponse,
  type CwvStructuredLogEntry,
  type PersistedF06StateRecord,
} from "../index";

const BASE_URL = `https://api.webstudio.local${CWV_OPTIMIZER_ENDPOINT}`;

const makeSnapshot = (
  overrides: Partial<CwvMetricSnapshot> = {}
): CwvMetricSnapshot => {
  return {
    lcpMs: 4200,
    inpMs: 360,
    clsScore: 0.28,
    ttfbMs: 950,
    fcpMs: 2400,
    capturedAt: "2026-12-18T00:00:00.000Z",
    routePath: "/pricing",
    deviceClass: "mobile",
    ...overrides,
  };
};

const makeRequestPayload = (
  overrides: Partial<CwvOptimizeRequest> = {}
): CwvOptimizeRequest => {
  return {
    tenantId: "tenant-alpha",
    projectId: "proj-001",
    snapshot: makeSnapshot(),
    ...overrides,
  };
};

const makeHttpRequest = (params: {
  readonly method?: string;
  readonly url?: string;
  readonly tenantId?: string;
  readonly actorId?: string;
  readonly scopes?: string;
  readonly idempotencyKey?: string;
  readonly traceId?: string;
  readonly correlationId?: string;
  readonly accept?: string;
  readonly allowFallback?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
}): Request => {
  const headers = new Headers();
  if (params.tenantId !== undefined) {
    headers.set("x-tenant-id", params.tenantId);
  }
  if (params.actorId !== undefined) {
    headers.set("x-actor-id", params.actorId);
  }
  if (params.scopes !== undefined) {
    headers.set("x-scopes", params.scopes);
  }
  if (params.idempotencyKey !== undefined) {
    headers.set("idempotency-key", params.idempotencyKey);
  }
  if (params.traceId !== undefined) {
    headers.set("x-trace-id", params.traceId);
  }
  if (params.correlationId !== undefined) {
    headers.set("x-correlation-id", params.correlationId);
  }
  if (params.accept !== undefined) {
    headers.set("accept", params.accept);
  }
  if (params.allowFallback !== undefined) {
    headers.set("x-allow-fallback", params.allowFallback);
  }

  const method = params.method ?? "POST";
  const body =
    method === "GET"
      ? undefined
      : params.rawBody !== undefined
        ? params.rawBody
        : JSON.stringify(params.body ?? makeRequestPayload());

  if (body !== undefined) {
    headers.set("content-type", "application/json");
  }

  return new Request(params.url ?? BASE_URL, {
    method,
    headers,
    body,
  });
};

describe("R05-F06 Core Web Vitals Optimizer", () => {
  describe("FR01: Tenant isolation, Idempotency-Key deduplication, and single-flight lock", () => {
    it("deduplicates sequential and concurrent requests per tenant without cross-tenant collision", async () => {
      const logs: CwvStructuredLogEntry[] = [];
      const adapter = createCwvOptimizerAdapter({
        logSink: (entry) => {
          logs.push(entry);
        },
      });

      const sharedKey = "idem-race-001";
      const reqA1 = makeHttpRequest({
        tenantId: "tenant-alpha",
        actorId: "actor-a",
        idempotencyKey: sharedKey,
        body: makeRequestPayload({ tenantId: "tenant-alpha" }),
      });
      const reqA2 = makeHttpRequest({
        tenantId: "tenant-alpha",
        actorId: "actor-a",
        idempotencyKey: sharedKey,
        body: makeRequestPayload({ tenantId: "tenant-alpha" }),
      });
      const reqB = makeHttpRequest({
        tenantId: "tenant-beta",
        actorId: "actor-b",
        idempotencyKey: sharedKey,
        body: makeRequestPayload({ tenantId: "tenant-beta" }),
      });

      const [resA1, resA2, resB] = await Promise.all([
        handleCwvOptimizerHttpRequest(reqA1, adapter),
        handleCwvOptimizerHttpRequest(reqA2, adapter),
        handleCwvOptimizerHttpRequest(reqB, adapter),
      ]);

      expect(resA1.status).toBe(200);
      expect(resA2.status).toBe(200);
      expect(resB.status).toBe(200);

      const bodyA1 = (await resA1.json()) as CwvOptimizeResponse;
      const bodyA2 = (await resA2.json()) as CwvOptimizeResponse;
      const bodyB = (await resB.json()) as CwvOptimizeResponse;

      expect(bodyA1.stateId).toBe(bodyA2.stateId);
      expect(bodyA1.auditChecksum).toBe(bodyA2.auditChecksum);
      expect(bodyA1.deduplicated || bodyA2.deduplicated).toBe(true);
      expect(bodyB.stateId).not.toBe(bodyA1.stateId);
      expect(bodyB.tenantId).toBe("tenant-beta");

      const replayRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: sharedKey,
          body: makeRequestPayload({ tenantId: "tenant-alpha" }),
        }),
        adapter
      );
      const replayBody = (await replayRes.json()) as CwvOptimizeResponse;
      expect(replayBody.deduplicated).toBe(true);
      expect(replayBody.stateId).toBe(bodyA1.stateId);
      expect(replayRes.headers.get("x-idempotency-replayed")).toBe("true");
      expect(
        logs.some((entry) => entry.type === CWV_OPTIMIZER_EVENT_TYPE)
      ).toBe(true);
    });
  });

  describe("FR02: REST cursor pagination and SSE progress streaming", () => {
    it("paginates action results and tenant state history via validated cursors", async () => {
      const adapter = createCwvOptimizerAdapter({ logSink: () => {} });

      const firstPageRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "page-run-1",
          body: makeRequestPayload({ limit: 3 }),
        }),
        adapter
      );
      expect(firstPageRes.status).toBe(200);
      const firstPage = (await firstPageRes.json()) as CwvOptimizeResponse;
      expect(firstPage.actions).toHaveLength(3);
      expect(firstPage.nextCursor).not.toBeNull();
      expect(firstPage.totalMatched).toBeGreaterThan(3);

      const secondPageRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "page-run-1",
          body: makeRequestPayload({
            limit: 3,
            cursor: firstPage.nextCursor ?? undefined,
          }),
        }),
        adapter
      );
      expect(secondPageRes.status).toBe(200);
      const secondPage = (await secondPageRes.json()) as CwvOptimizeResponse;
      expect(secondPage.actions).toHaveLength(3);
      expect(secondPage.actions[0].actionId).not.toBe(
        firstPage.actions[0].actionId
      );

      const invalidCursorRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "page-run-bad",
          body: makeRequestPayload({ cursor: "!!!not-base64url!!!" }),
        }),
        adapter
      );
      expect(invalidCursorRes.status).toBe(400);
      const invalidErr = (await invalidCursorRes.json()) as CwvErrorEnvelope;
      expect(invalidErr.error.code).toBe(CWV_ERROR_CODES.INVALID_CURSOR);

      await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "page-run-2",
          body: makeRequestPayload({ projectId: "proj-002" }),
        }),
        adapter
      );

      const listRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          method: "GET",
          url: `${BASE_URL}?limit=1`,
          tenantId: "tenant-alpha",
          actorId: "actor-a",
        }),
        adapter
      );
      expect(listRes.status).toBe(200);
      const listPage1 = (await listRes.json()) as CwvStatePageResponse;
      expect(listPage1.items).toHaveLength(1);
      expect(listPage1.totalCount).toBe(2);
      expect(listPage1.nextCursor).not.toBeNull();

      const listRes2 = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          method: "GET",
          url: `${BASE_URL}?limit=1&cursor=${encodeURIComponent(listPage1.nextCursor ?? "")}`,
          tenantId: "tenant-alpha",
          actorId: "actor-a",
        }),
        adapter
      );
      const listPage2 = (await listRes2.json()) as CwvStatePageResponse;
      expect(listPage2.items).toHaveLength(1);
      expect(listPage2.items[0].id).not.toBe(listPage1.items[0].id);
      expect(listPage2.nextCursor).toBeNull();
    });

    it("streams SSE progress, plan, result, and done events when text/event-stream is requested", async () => {
      const adapter = createCwvOptimizerAdapter({ logSink: () => {} });
      const response = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "sse-run-1",
          accept: "text/event-stream",
          traceId: "trace-sse-1",
          body: makeRequestPayload(),
        }),
        adapter
      );

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream"
      );
      expect(response.headers.get("x-trace-id")).toBe("trace-sse-1");

      const text = await response.text();
      expect(text).toContain("event: progress\n");
      expect(text).toContain("event: plan\n");
      expect(text).toContain("event: result\n");
      expect(text).toContain("event: done\n");
    });
  });

  describe("FR03: SHA-256 checksum chain and < 500ms deterministic offline fallback", () => {
    it("persists a verifiable SHA-256 checksummed state chain and detects tampering", async () => {
      const service = createCwvOptimizerService();
      const result = await service.optimize(
        makeRequestPayload(),
        "checksum-run-1"
      );
      const history = service.getStateHistory("tenant-alpha", result.stateId);

      expect(history).toHaveLength(3);
      expect(history.map((item) => item.status)).toEqual([
        CWV_STATE_STATUS.QUEUED,
        CWV_STATE_STATUS.PLANNING,
        CWV_STATE_STATUS.OPTIMIZED,
      ]);

      const verified = verifyStateChecksumChain(history);
      expect(verified.valid).toBe(true);
      expect(verified.brokenIndex).toBeNull();

      const tampered: PersistedF06StateRecord[] = history.map((item, idx) => {
        if (idx === 1) {
          return {
            ...item,
            payload_json: '{"tampered":true}',
          };
        }
        return item;
      });
      const tamperCheck = verifyStateChecksumChain(tampered);
      expect(tamperCheck.valid).toBe(false);
      expect(tamperCheck.brokenIndex).toBe(1);
    });

    it("executes synchronous deterministic offline fallback in < 500ms", () => {
      const service = createCwvOptimizerService();
      const startedMs = performance.now();
      const fallback = service.runOfflineFallbackPlan(
        makeRequestPayload(),
        "offline-fallback-1"
      );
      const elapsedMs = performance.now() - startedMs;

      expect(elapsedMs).toBeLessThan(500);
      expect(fallback.status).toBe(CWV_STATE_STATUS.FALLBACK_OPTIMIZED);
      expect(fallback.queryPlan.plannerMode).toBe(
        "deterministic_offline_fallback"
      );
      expect(fallback.actions.length).toBeGreaterThan(0);

      const history = service.getStateHistory("tenant-alpha", fallback.stateId);
      expect(verifyStateChecksumChain(history).valid).toBe(true);
    });
  });

  describe("Algorithm: RRF (k=60), predicate pushdown, R22 bitmap intersection, memory & validation guards", () => {
    it("computes exact RRF(d) = sum(1 / (60 + rank_i(d))) across impact, effort, and risk", () => {
      const candidates: CwvActionCandidate[] = [
        {
          actionId: "act-best-all",
          title: "Best across all dimensions",
          description: "High impact, low effort, low risk",
          targetVital: "LCP",
          estimatedImpactScore: 98,
          estimatedEffortScore: 5,
          estimatedRiskScore: 5,
          effort: CWV_EFFORT_LEVEL.LOW,
          risk: CWV_RISK_LEVEL.LOW,
          permissionBit: 0,
        },
        {
          actionId: "act-mid",
          title: "Middle action",
          description: "Medium impact, medium effort, medium risk",
          targetVital: "INP",
          estimatedImpactScore: 70,
          estimatedEffortScore: 30,
          estimatedRiskScore: 30,
          effort: CWV_EFFORT_LEVEL.MEDIUM,
          risk: CWV_RISK_LEVEL.MEDIUM,
          permissionBit: 1,
        },
        {
          actionId: "act-worst",
          title: "Lowest priority",
          description: "Lower impact, high effort, high risk",
          targetVital: "CLS",
          estimatedImpactScore: 40,
          estimatedEffortScore: 80,
          estimatedRiskScore: 80,
          effort: CWV_EFFORT_LEVEL.HIGH,
          risk: CWV_RISK_LEVEL.HIGH,
          permissionBit: 2,
        },
      ];

      const ranked = rankActionsWithRrf(candidates, makeSnapshot(), CWV_RRF_K);
      expect(ranked.map((item) => item.actionId)).toEqual([
        "act-best-all",
        "act-mid",
        "act-worst",
      ]);

      const expectedTopRrf = Number((3 / (CWV_RRF_K + 1)).toFixed(10));
      expect(ranked[0].rrfScore).toBe(expectedTopRrf);
      expect(ranked[0].impactRank).toBe(1);
      expect(ranked[0].effortRank).toBe(1);
      expect(ranked[0].riskRank).toBe(1);
    });

    it("applies predicate pushdown and R22 Uint32Array permission bitmap intersection before ranking", async () => {
      const tenantBits = toPermissionBitmap([0b0000_0101]);
      const resourceBits = toPermissionBitmap([0b0000_0011]);
      const intersection = intersectPermissionBitmaps(tenantBits, resourceBits);
      expect(hasPermissionBit(intersection, 0)).toBe(true);
      expect(hasPermissionBit(intersection, 1)).toBe(false);
      expect(hasPermissionBit(intersection, 2)).toBe(false);

      const service = createCwvOptimizerService();
      const result = await service.optimize(
        makeRequestPayload({
          filter: {
            targetVitals: ["LCP", "CLS"],
            maxRisk: CWV_RISK_LEVEL.LOW,
          },
          tenantPermissionBitmap: [0b0001_0001],
          resourcePermissionBitmap: [0b0000_0011],
        }),
        "bitmap-pushdown-1"
      );

      expect(result.queryPlan.pushedPredicates.length).toBeGreaterThanOrEqual(
        2
      );
      expect(result.queryPlan.afterPredicatePushdown).toBeLessThan(
        result.queryPlan.totalCandidates
      );
      expect(result.queryPlan.afterPermissionBitmap).toBe(1);
      expect(result.actions).toHaveLength(1);
      expect(result.actions[0].permissionBit).toBe(0);
      expect(result.actions[0].pushedDown).toBe(true);

      const directPushdown = applyPredicatePushdown(result.actions, {
        astTagPrefix: "ast.media.",
      });
      expect(directPushdown.filtered).toHaveLength(1);
    });

    it("enforces hard 512 MB memory ceiling, prototype pollution guard, and 1 MiB payload limit", async () => {
      const overCeilingService = createCwvOptimizerService({
        memoryUsageProvider: () => 600 * 1024 * 1024,
      });

      await expect(
        overCeilingService.optimize(makeRequestPayload(), "oom-guard-1")
      ).rejects.toMatchObject({
        code: CWV_ERROR_CODES.MEMORY_CEILING_EXCEEDED,
        status: 503,
      });

      const polluted = JSON.parse(
        '{"tenantId":"t1","projectId":"p1","__proto__":{"admin":true}}'
      ) as unknown;
      const pollutionCheck = validateCwvOptimizeRequest(polluted);
      expect(pollutionCheck.ok).toBe(false);
      if (!pollutionCheck.ok) {
        expect(pollutionCheck.code).toBe(CWV_ERROR_CODES.PROTOTYPE_POLLUTION);
      }

      const oversizedCheck = validateCwvOptimizeRequest(
        makeRequestPayload(),
        CWV_MAX_PAYLOAD_BYTES + 1
      );
      expect(oversizedCheck.ok).toBe(false);
      if (!oversizedCheck.ok) {
        expect(oversizedCheck.code).toBe(CWV_ERROR_CODES.PAYLOAD_TOO_LARGE);
        expect(oversizedCheck.status).toBe(413);
      }
    });
  });

  describe("SES-1: ReBAC tenant guard and IDOR 403/404 enforcement", () => {
    it("blocks cross-tenant POST and GET with 403 OWN13_FORBIDDEN_TENANT_ACCESS and returns 404 for unknown state", async () => {
      const adapter = createCwvOptimizerAdapter({ logSink: () => {} });

      const createRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "idor-seed-1",
          body: makeRequestPayload({ tenantId: "tenant-alpha" }),
        }),
        adapter
      );
      const created = (await createRes.json()) as CwvOptimizeResponse;

      const crossTenantPost = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-beta",
          actorId: "actor-b",
          idempotencyKey: "idor-attack-post",
          body: makeRequestPayload({ tenantId: "tenant-alpha" }),
        }),
        adapter
      );
      expect(crossTenantPost.status).toBe(403);
      const postErr = (await crossTenantPost.json()) as CwvErrorEnvelope;
      expect(postErr.error.code).toBe(CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS);
      expect(postErr.error.owner).toBe(CWV_OPTIMIZER_OWNER);

      const crossTenantGet = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          method: "GET",
          url: `${BASE_URL}?stateId=${encodeURIComponent(created.stateId)}`,
          tenantId: "tenant-beta",
          actorId: "actor-b",
        }),
        adapter
      );
      expect(crossTenantGet.status).toBe(403);
      const getErr = (await crossTenantGet.json()) as CwvErrorEnvelope;
      expect(getErr.error.code).toBe(CWV_ERROR_CODES.FORBIDDEN_TENANT_ACCESS);

      const missingOwnState = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          method: "GET",
          url: `${BASE_URL}?stateId=does-not-exist-999`,
          tenantId: "tenant-alpha",
          actorId: "actor-a",
        }),
        adapter
      );
      expect(missingOwnState.status).toBe(404);
      const notFoundErr = (await missingOwnState.json()) as CwvErrorEnvelope;
      expect(notFoundErr.error.code).toBe(CWV_ERROR_CODES.RESOURCE_NOT_FOUND);
    });
  });

  describe("SES-2 & SES-3: Retries, 5-fail/30s circuit breaker, fallback, telemetry, and feature flag", () => {
    it("retries transient provider failures up to 3 times with jitter and succeeds on attempt 3", async () => {
      const baseService = createCwvOptimizerService();
      let attempts = 0;
      const sleepDelays: number[] = [];

      const adapter = createCwvOptimizerAdapter({
        service: baseService,
        logSink: () => {},
        randomFn: () => 0.5,
        sleepFn: async (ms) => {
          sleepDelays.push(ms);
        },
        providerExecutor: async (req, key) => {
          attempts += 1;
          if (attempts < 3) {
            throw new CwvOptimizerError(
              CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
              "Transient upstream timeout",
              503
            );
          }
          return baseService.optimize(req, key);
        },
      });

      const res = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "retry-success-1",
          allowFallback: "false",
          body: makeRequestPayload(),
        }),
        adapter
      );

      expect(res.status).toBe(200);
      expect(attempts).toBe(3);
      expect(sleepDelays).toHaveLength(2);
      expect(adapter.getCircuitBreakerSnapshot().state).toBe("CLOSED");
    });

    it("opens 5-fail/30s circuit breaker, returns OWN13_PROVIDER_UNAVAILABLE, falls back < 500ms, and recovers after 30s", async () => {
      let currentClockMs = 1_700_000_000_000;
      let shouldFail = true;
      let providerCalls = 0;
      const baseService = createCwvOptimizerService();
      const logs: CwvStructuredLogEntry[] = [];

      const adapter = createCwvOptimizerAdapter({
        service: baseService,
        allowOfflineFallback: false,
        retry: { maxRetries: 0, baseDelayMs: 1, maxJitterMs: 1 },
        circuitBreaker: { failureThreshold: 5, resetTimeoutMs: 30_000 },
        nowMsProvider: () => currentClockMs,
        sleepFn: async () => {},
        logSink: (entry) => {
          logs.push(entry);
        },
        providerExecutor: async (req, key) => {
          providerCalls += 1;
          if (shouldFail) {
            throw new CwvOptimizerError(
              CWV_ERROR_CODES.PROVIDER_UNAVAILABLE,
              "Downstream provider unreachable",
              503
            );
          }
          return baseService.optimize(req, key);
        },
      });

      for (let i = 0; i < 5; i += 1) {
        const failRes = await handleCwvOptimizerHttpRequest(
          makeHttpRequest({
            tenantId: "tenant-alpha",
            actorId: "actor-a",
            idempotencyKey: `cb-fail-${i}`,
            body: makeRequestPayload(),
          }),
          adapter
        );
        expect(failRes.status).toBe(503);
        const envelope = (await failRes.json()) as CwvErrorEnvelope;
        expect(envelope.error.code).toBe(CWV_ERROR_CODES.PROVIDER_UNAVAILABLE);
      }

      expect(adapter.getCircuitBreakerSnapshot().state).toBe("OPEN");
      const callsAtOpen = providerCalls;

      const blockedRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "cb-blocked",
          body: makeRequestPayload(),
        }),
        adapter
      );
      expect(blockedRes.status).toBe(503);
      expect(providerCalls).toBe(callsAtOpen);

      const fallbackStart = performance.now();
      const fallbackRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "cb-fallback",
          allowFallback: "true",
          body: makeRequestPayload(),
        }),
        adapter
      );
      const fallbackElapsed = performance.now() - fallbackStart;
      expect(fallbackRes.status).toBe(200);
      expect(fallbackElapsed).toBeLessThan(500);
      const fallbackBody = (await fallbackRes.json()) as CwvOptimizeResponse;
      expect(fallbackBody.status).toBe(CWV_STATE_STATUS.FALLBACK_OPTIMIZED);

      currentClockMs += 30_001;
      shouldFail = false;

      const recoveredRes = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-alpha",
          actorId: "actor-a",
          idempotencyKey: "cb-recovered",
          body: makeRequestPayload(),
        }),
        adapter
      );
      expect(recoveredRes.status).toBe(200);
      expect(adapter.getCircuitBreakerSnapshot().state).toBe("CLOSED");
      expect(
        logs.some(
          (entry) =>
            entry.errorCode === CWV_ERROR_CODES.PROVIDER_UNAVAILABLE &&
            entry.type === CWV_OPTIMIZER_EVENT_TYPE
        )
      ).toBe(true);
    });

    it("enforces feature-flag kill switch per tenant", async () => {
      const adapter = createCwvOptimizerAdapter({
        logSink: () => {},
        isFeatureEnabled: (_flag, tenantId) => tenantId !== "tenant-disabled",
      });

      const res = await handleCwvOptimizerHttpRequest(
        makeHttpRequest({
          tenantId: "tenant-disabled",
          actorId: "actor-d",
          idempotencyKey: "ff-off-1",
          body: makeRequestPayload({ tenantId: "tenant-disabled" }),
        }),
        adapter
      );
      expect(res.status).toBe(503);
      const envelope = (await res.json()) as CwvErrorEnvelope;
      expect(envelope.error.code).toBe(CWV_ERROR_CODES.FEATURE_DISABLED);
    });
  });

  describe("SLA: P95 complex query/plan < 120ms", () => {
    it("completes 30 complex 250-candidate optimization plans with P95 latency < 120ms", async () => {
      const service = createCwvOptimizerService();
      const candidates: CwvActionCandidate[] = [];
      const vitals: CwvActionCandidate["targetVital"][] = [
        "LCP",
        "INP",
        "CLS",
        "TTFB",
        "FCP",
      ];

      for (let i = 0; i < 250; i += 1) {
        candidates.push({
          actionId: `sla-action-${String(i).padStart(3, "0")}`,
          title: `Optimization action ${i}`,
          description: `Deterministic remediation candidate ${i}`,
          targetVital: vitals[i % vitals.length],
          estimatedImpactScore: 50 + (i % 50),
          estimatedEffortScore: 10 + ((i * 7) % 80),
          estimatedRiskScore: 5 + ((i * 11) % 70),
          effort:
            i % 3 === 0
              ? CWV_EFFORT_LEVEL.LOW
              : i % 3 === 1
                ? CWV_EFFORT_LEVEL.MEDIUM
                : CWV_EFFORT_LEVEL.HIGH,
          risk:
            i % 3 === 0
              ? CWV_RISK_LEVEL.LOW
              : i % 3 === 1
                ? CWV_RISK_LEVEL.MEDIUM
                : CWV_RISK_LEVEL.HIGH,
          permissionBit: i % 64,
          astTag: `ast.rule.group_${i % 5}`,
          designTokenRef: `tokens.perf.rule_${i % 10}`,
        });
      }

      const durationsMs: number[] = [];
      for (let run = 0; run < 30; run += 1) {
        const started = performance.now();
        const result = await service.optimize(
          makeRequestPayload({
            candidates,
            filter: {
              targetVitals: ["LCP", "INP", "CLS"],
              maxRisk: CWV_RISK_LEVEL.MEDIUM,
              minImpactScore: 55,
            },
            tenantPermissionBitmap: [0xffffffff, 0xffffffff],
            resourcePermissionBitmap: [0xffffffff, 0x0fffffff],
            limit: 20,
          }),
          `sla-run-${run}`
        );
        durationsMs.push(performance.now() - started);
        expect(result.actions.length).toBeGreaterThan(0);
      }

      durationsMs.sort((a, b) => a - b);
      const p95Index = Math.ceil(durationsMs.length * 0.95) - 1;
      const p95Ms = durationsMs[Math.max(0, p95Index)];
      expect(p95Ms).toBeLessThan(120);
    });
  });
});

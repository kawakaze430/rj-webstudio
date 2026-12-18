import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import type {
  PersistedF02StateRecord,
  StructuredTelemetryEvent,
  VisualCanvasErrorEnvelope,
  VisualCanvasTransformRequest,
  VisualCanvasTransformResult,
  VisualLayoutNode,
} from "../index";
import {
  CIRCUIT_BREAKER_STATE,
  F02_STATE_STATUS,
  MAX_PAYLOAD_BYTES,
  VISUAL_CANVAS_ENDPOINT,
  VISUAL_CANVAS_ERROR_CODES,
  VISUAL_CANVAS_EVENT_TYPE,
  VISUAL_CANVAS_OWNER,
  VISUAL_CANVAS_SCOPES,
  VisualCanvasAdapter,
  VisualCanvasCircuitBreaker,
  VisualCanvasServiceError,
  VisualCssGridFlexboxCanvasService,
  authorizeTenantAction,
  compileVisualNode,
  computeSha256Hex,
  formatCompiledRuleCss,
  handleVisualCanvasHttpRequest,
  verifyAuditChecksum,
} from "../index";

const buildSampleNodes = (prefix = "node"): VisualLayoutNode[] => {
  return [
    {
      id: `${prefix}-grid-shell`,
      display: "grid",
      selector: `.${prefix}-grid-shell`,
      grid: {
        columns: [
          { size: 240, unit: "px", name: "sidebar" },
          { size: null, unit: "minmax", min: "320px", max: "1fr", repeat: 2 },
        ],
        rows: [
          { size: null, unit: "auto" },
          { size: 1, unit: "fr" },
        ],
        areas: [
          ["header", "header", "header"],
          ["nav", "main", "aside"],
        ],
        autoFlow: "row dense",
        gap: "16px",
        alignItems: "stretch",
        justifyItems: "start",
      },
      breakpoints: [
        {
          name: "desktop",
          minWidthPx: 1280,
          grid: {
            columns: [{ size: 1, unit: "fr", repeat: 4 }],
            rows: [{ size: null, unit: "auto" }],
            gap: "24px",
          },
        },
        {
          name: "tablet",
          minWidthPx: 768,
          maxWidthPx: 1279,
          grid: {
            columns: [{ size: 1, unit: "fr", repeat: 2 }],
            rows: [{ size: null, unit: "auto" }],
            gap: "12px",
          },
        },
      ],
      tokenBindings: [
        {
          tokenPath: "spacing.layout.gutter",
          cssProperty: "gap",
          fallbackValue: "16px",
        },
      ],
      astTag: {
        astId: `ast-${prefix}-shell`,
        semanticRole: "layout-grid",
        contractVersion: "contracts.ast.tagger.v1",
      },
      children: [
        {
          id: `${prefix}-flex-toolbar`,
          display: "flex",
          selector: `.${prefix}-flex-toolbar`,
          flex: {
            direction: "row",
            wrap: "wrap",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "8px",
            grow: 1,
            shrink: 0,
            basis: "auto",
          },
          astTag: {
            astId: `ast-${prefix}-toolbar`,
            semanticRole: "toolbar-flex",
          },
        },
      ],
    },
  ];
};

const createSilentTelemetry = (): {
  readonly events: StructuredTelemetryEvent[];
  readonly emit: (event: StructuredTelemetryEvent) => void;
} => {
  const events: StructuredTelemetryEvent[] = [];
  return {
    events,
    emit: (event) => {
      events.push(event);
    },
  };
};

const makeHttpRequest = (params: {
  readonly method?: string;
  readonly query?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly tenantId?: string;
  readonly subjectId?: string;
  readonly scopes?: string;
  readonly idempotencyKey?: string;
  readonly accept?: string;
  readonly correlationId?: string;
}): Request => {
  const headers = new Headers();
  if (params.tenantId !== undefined) {
    headers.set("x-tenant-id", params.tenantId);
  }
  if (params.subjectId !== undefined) {
    headers.set("x-subject-id", params.subjectId);
  }
  if (params.scopes !== undefined) {
    headers.set("x-scopes", params.scopes);
  }
  if (params.idempotencyKey !== undefined) {
    headers.set("idempotency-key", params.idempotencyKey);
  }
  if (params.accept !== undefined) {
    headers.set("accept", params.accept);
  }
  if (params.correlationId !== undefined) {
    headers.set("x-correlation-id", params.correlationId);
  }
  headers.set("content-type", "application/json");

  const method = params.method ?? "POST";
  const url = `https://studio.local${VISUAL_CANVAS_ENDPOINT}${params.query ?? ""}`;
  if (method === "GET") {
    return new Request(url, { method, headers });
  }
  const body =
    params.rawBody !== undefined
      ? params.rawBody
      : JSON.stringify(params.body ?? {});
  return new Request(url, { method, headers, body });
};

describe("R05-F02 Visual CSS Grid/Flexbox Canvas", () => {
  describe("FR01: Tenant isolation, Idempotency-Key deduplication, and 30-way concurrency race", () => {
    it("isolates identical Idempotency-Key values across distinct tenants", async () => {
      const service = new VisualCssGridFlexboxCanvasService();
      const sharedKey = "idem-shared-key-001";

      const resultA = await service.transformCanvas({
        tenantId: "tenant-alpha",
        canvasId: "canvas-1",
        idempotencyKey: sharedKey,
        nodes: buildSampleNodes("alpha"),
      });
      const resultB = await service.transformCanvas({
        tenantId: "tenant-beta",
        canvasId: "canvas-1",
        idempotencyKey: sharedKey,
        nodes: buildSampleNodes("beta"),
      });

      expect(resultA.tenantId).toBe("tenant-alpha");
      expect(resultB.tenantId).toBe("tenant-beta");
      expect(resultA.recordId).not.toBe(resultB.recordId);
      expect(resultA.auditChecksum).not.toBe(resultB.auditChecksum);
      expect(
        service.getStateRecordForTenant("tenant-alpha", resultB.recordId)
      ).toBeNull();
      expect(
        service.getStateRecordForTenant("tenant-beta", resultA.recordId)
      ).toBeNull();
    });

    it("coalesces a 30-way concurrent Idempotency-Key race into a single execution", async () => {
      let workerInvocations = 0;
      const service = new VisualCssGridFlexboxCanvasService({
        workerCompileHook: async (nodes, options) => {
          workerInvocations += 1;
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 15);
          });
          const rules = nodes.map((node) =>
            compileVisualNode(node, options.minify === true)
          );
          const cssText = rules
            .map((rule) => formatCompiledRuleCss(rule, options))
            .join("\n");
          return {
            cssText,
            compiledNodes: rules,
            contentHash: computeSha256Hex(cssText),
            nodeCount: rules.length,
          };
        },
      });

      const payload: VisualCanvasTransformRequest = {
        tenantId: "tenant-race",
        canvasId: "canvas-race",
        idempotencyKey: "idem-race-30way",
        nodes: buildSampleNodes("race"),
      };

      const results = await Promise.all(
        Array.from({ length: 30 }, () => service.transformCanvas(payload))
      );

      expect(workerInvocations).toBe(1);
      const firstRecordId = results[0]?.recordId;
      const firstChecksum = results[0]?.auditChecksum;
      expect(firstRecordId).toBeDefined();
      for (const item of results) {
        expect(item.recordId).toBe(firstRecordId);
        expect(item.auditChecksum).toBe(firstChecksum);
        expect(item.status).toBe(F02_STATE_STATUS.COMPLETED);
      }

      const replay = await service.transformCanvas(payload);
      expect(workerInvocations).toBe(1);
      expect(replay.recordId).toBe(firstRecordId);
      expect(replay.auditChecksum).toBe(firstChecksum);
    });
  });

  describe("FR02: REST JSON and SSE streaming", () => {
    it("compiles canonical CSS Grid, Flexbox, DTCG tokens, AST tags, and sorted breakpoints via REST", async () => {
      const telemetry = createSilentTelemetry();
      const adapter = new VisualCanvasAdapter({
        emitTelemetry: telemetry.emit,
      });

      const req = makeHttpRequest({
        tenantId: "tenant-rest",
        subjectId: "user-1",
        scopes: `${VISUAL_CANVAS_SCOPES.WRITE},${VISUAL_CANVAS_SCOPES.READ}`,
        idempotencyKey: "idem-rest-001",
        correlationId: "corr-rest-001",
        body: {
          tenantId: "tenant-rest",
          canvasId: "canvas-rest",
          nodes: buildSampleNodes("rest"),
          options: { includeSourceMapComments: true },
        },
      });

      const response = await handleVisualCanvasHttpRequest(req, adapter);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-correlation-id")).toBe("corr-rest-001");
      expect(response.headers.get("x-owner")).toBe(VISUAL_CANVAS_OWNER);

      const json = (await response.json()) as {
        ok: true;
        result: VisualCanvasTransformResult;
      };
      expect(json.ok).toBe(true);
      expect(json.result.status).toBe(F02_STATE_STATUS.COMPLETED);
      expect(json.result.nodeCount).toBe(2);
      expect(json.result.cssText).toContain("display: grid");
      expect(json.result.cssText).toContain(
        "grid-template-columns: [sidebar] 240px repeat(2, minmax(320px, 1fr))"
      );
      expect(json.result.cssText).toContain(
        'grid-template-areas: "header header header" "nav main aside"'
      );
      expect(json.result.cssText).toContain(
        "gap: var(--dtcg-spacing-layout-gutter, 16px)"
      );
      expect(json.result.cssText).toContain("display: flex");
      expect(json.result.cssText).toContain("flex-direction: row");
      expect(json.result.cssText).toContain(
        "/* node=rest-grid-shell ast=ast-rest-shell */"
      );

      const tabletIdx = json.result.cssText.indexOf("(min-width: 768px)");
      const desktopIdx = json.result.cssText.indexOf("(min-width: 1280px)");
      expect(tabletIdx).toBeGreaterThan(-1);
      expect(desktopIdx).toBeGreaterThan(tabletIdx);
      expect(telemetry.events.length).toBeGreaterThan(0);
      expect(telemetry.events[0]?.event).toBe(VISUAL_CANVAS_EVENT_TYPE);
    });

    it("streams SSE frames with com.atelier.r05.visual_css_grid_flexbox_canvas.v1 events", async () => {
      const telemetry = createSilentTelemetry();
      const adapter = new VisualCanvasAdapter({
        emitTelemetry: telemetry.emit,
      });

      const req = makeHttpRequest({
        tenantId: "tenant-sse",
        subjectId: "user-sse",
        scopes: VISUAL_CANVAS_SCOPES.WRITE,
        idempotencyKey: "idem-sse-001",
        accept: "text/event-stream",
        correlationId: "corr-sse-001",
        body: {
          tenantId: "tenant-sse",
          canvasId: "canvas-sse",
          nodes: buildSampleNodes("sse"),
          options: { streamChunkSize: 1 },
        },
      });

      const response = await handleVisualCanvasHttpRequest(req, adapter);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain(
        "text/event-stream"
      );
      expect(response.headers.get("x-correlation-id")).toBe("corr-sse-001");

      const bodyText = await response.text();
      expect(bodyText).toContain(`event: ${VISUAL_CANVAS_EVENT_TYPE}`);
      expect(bodyText).toContain("event: result");
      expect(bodyText).toContain('"progressPct":100');
      expect(bodyText).toContain('"status":"COMPLETED"');
    });
  });

  describe("FR03: SHA-256 audit checksum verification and < 500ms deterministic offline fallback", () => {
    it("verifies chained SHA-256 audit checksums and rejects tampered state records", async () => {
      const service = new VisualCssGridFlexboxCanvasService();
      const result = await service.transformCanvas({
        tenantId: "tenant-audit",
        canvasId: "canvas-audit",
        idempotencyKey: "idem-audit-001",
        nodes: buildSampleNodes("audit"),
      });

      const record = service.getStateRecordForTenant(
        "tenant-audit",
        result.recordId
      );
      expect(record).not.toBeNull();
      if (!record) {
        return;
      }

      expect(verifyAuditChecksum(record)).toBe(true);
      expect(result.transitions.map((t) => t.to)).toEqual([
        F02_STATE_STATUS.PENDING,
        F02_STATE_STATUS.VALIDATING,
        F02_STATE_STATUS.TRANSFORMING,
        F02_STATE_STATUS.CHECKPOINTED,
        F02_STATE_STATUS.COMPLETED,
      ]);

      const tamperedChecksum: PersistedF02StateRecord = {
        ...record,
        audit_checksum: "0".repeat(64),
      };
      expect(verifyAuditChecksum(tamperedChecksum)).toBe(false);

      const tamperedStatus: PersistedF02StateRecord = {
        ...record,
        status: F02_STATE_STATUS.FAILED,
      };
      expect(verifyAuditChecksum(tamperedStatus)).toBe(false);
    });

    it("executes < 500ms deterministic offline fallback when worker pool degrades", async () => {
      const telemetry = createSilentTelemetry();
      const failingService = new VisualCssGridFlexboxCanvasService({
        workerCompileHook: async () => {
          throw new VisualCanvasServiceError(
            VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
            "worker pool saturated",
            503,
            true
          );
        },
      });
      const adapter = new VisualCanvasAdapter({
        service: failingService,
        retryPolicy: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 },
        evaluateFeatureFlags: () => ({
          enabled: true,
          sseStreamingEnabled: true,
          fallbackOnDegraded: true,
        }),
        emitTelemetry: telemetry.emit,
      });

      const startedAt = performance.now();
      const outcome = await adapter.executeTransform(
        {
          subjectId: "user-fb",
          tenantId: "tenant-fb",
          scopes: [VISUAL_CANVAS_SCOPES.WRITE],
        },
        {
          tenantId: "tenant-fb",
          canvasId: "canvas-fb",
          idempotencyKey: "idem-fb-001",
          nodes: buildSampleNodes("fb"),
        },
        "corr-fb-001",
        "trace-fb-001"
      );
      const elapsedMs = performance.now() - startedAt;

      expect(outcome.ok).toBe(true);
      if (!outcome.ok) {
        return;
      }
      expect(outcome.data.status).toBe(F02_STATE_STATUS.DEGRADED_FALLBACK);
      expect(outcome.data.degradedFallback).toBe(true);
      expect(outcome.data.durationMs).toBeLessThan(500);
      expect(elapsedMs).toBeLessThan(500);

      const persisted = failingService.getStateRecordForTenant(
        "tenant-fb",
        outcome.data.recordId
      );
      expect(persisted).not.toBeNull();
      if (persisted) {
        expect(verifyAuditChecksum(persisted)).toBe(true);
      }
    });
  });

  describe("SES-1: ReBAC tenant guard, IDOR 403/404 fuzzing, and payload security", () => {
    it("blocks cross-tenant IDOR with 403 OWN13_FORBIDDEN_TENANT_ACCESS and isolates record lookups with 404", async () => {
      const telemetry = createSilentTelemetry();
      const adapter = new VisualCanvasAdapter({
        emitTelemetry: telemetry.emit,
      });

      const createReq = makeHttpRequest({
        tenantId: "tenant-owner",
        subjectId: "owner-1",
        scopes: `${VISUAL_CANVAS_SCOPES.WRITE},${VISUAL_CANVAS_SCOPES.READ}`,
        idempotencyKey: "idem-owner-001",
        body: {
          tenantId: "tenant-owner",
          canvasId: "canvas-owner",
          nodes: buildSampleNodes("owner"),
        },
      });
      const createdRes = await handleVisualCanvasHttpRequest(
        createReq,
        adapter
      );
      expect(createdRes.status).toBe(200);
      const createdJson = (await createdRes.json()) as {
        ok: true;
        result: VisualCanvasTransformResult;
      };
      const ownerRecordId = createdJson.result.recordId;

      const crossTenantWriteReq = makeHttpRequest({
        tenantId: "tenant-attacker",
        subjectId: "attacker-1",
        scopes: VISUAL_CANVAS_SCOPES.WRITE,
        idempotencyKey: "idem-idor-write",
        body: {
          tenantId: "tenant-owner",
          canvasId: "canvas-owner",
          nodes: buildSampleNodes("idor"),
        },
      });
      const crossWriteRes = await handleVisualCanvasHttpRequest(
        crossTenantWriteReq,
        adapter
      );
      expect(crossWriteRes.status).toBe(403);
      const crossWriteJson =
        (await crossWriteRes.json()) as VisualCanvasErrorEnvelope;
      expect(crossWriteJson.error.code).toBe(
        VISUAL_CANVAS_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );

      const crossTenantReadReq = makeHttpRequest({
        method: "GET",
        query: `?recordId=${ownerRecordId}&tenantId=tenant-owner`,
        tenantId: "tenant-attacker",
        subjectId: "attacker-1",
        scopes: VISUAL_CANVAS_SCOPES.READ,
      });
      const crossReadRes = await handleVisualCanvasHttpRequest(
        crossTenantReadReq,
        adapter
      );
      expect(crossReadRes.status).toBe(403);
      const crossReadJson =
        (await crossReadRes.json()) as VisualCanvasErrorEnvelope;
      expect(crossReadJson.error.code).toBe(
        VISUAL_CANVAS_ERROR_CODES.FORBIDDEN_TENANT_ACCESS
      );

      const fuzzedOwnScopeReadReq = makeHttpRequest({
        method: "GET",
        query: `?recordId=${ownerRecordId}`,
        tenantId: "tenant-attacker",
        subjectId: "attacker-1",
        scopes: VISUAL_CANVAS_SCOPES.READ,
      });
      const fuzzedReadRes = await handleVisualCanvasHttpRequest(
        fuzzedOwnScopeReadReq,
        adapter
      );
      expect(fuzzedReadRes.status).toBe(404);
      const fuzzedJson =
        (await fuzzedReadRes.json()) as VisualCanvasErrorEnvelope;
      expect(fuzzedJson.error.code).toBe(VISUAL_CANVAS_ERROR_CODES.NOT_FOUND);

      const unauthCheck = authorizeTenantAction(
        null,
        "tenant-owner",
        VISUAL_CANVAS_SCOPES.READ
      );
      expect(unauthCheck.allowed).toBe(false);
      if (!unauthCheck.allowed) {
        expect(unauthCheck.status).toBe(401);
      }
    });

    it("rejects prototype pollution keys and payloads exceeding 1 MiB", async () => {
      const telemetry = createSilentTelemetry();
      const adapter = new VisualCanvasAdapter({
        emitTelemetry: telemetry.emit,
      });

      const pollutedReq = makeHttpRequest({
        tenantId: "tenant-sec",
        subjectId: "sec-1",
        scopes: VISUAL_CANVAS_SCOPES.WRITE,
        idempotencyKey: "idem-proto",
        rawBody:
          '{"tenantId":"tenant-sec","canvasId":"c1","nodes":[{"id":"n1","display":"grid","__proto__":{"polluted":true}}]}',
      });
      const pollutedRes = await handleVisualCanvasHttpRequest(
        pollutedReq,
        adapter
      );
      expect(pollutedRes.status).toBe(400);
      const pollutedJson =
        (await pollutedRes.json()) as VisualCanvasErrorEnvelope;
      expect(pollutedJson.error.code).toBe(
        VISUAL_CANVAS_ERROR_CODES.INVALID_PAYLOAD
      );

      const oversizedBody = "x".repeat(MAX_PAYLOAD_BYTES + 128);
      const oversizedReq = makeHttpRequest({
        tenantId: "tenant-sec",
        subjectId: "sec-1",
        scopes: VISUAL_CANVAS_SCOPES.WRITE,
        rawBody: oversizedBody,
      });
      const oversizedRes = await handleVisualCanvasHttpRequest(
        oversizedReq,
        adapter
      );
      expect(oversizedRes.status).toBe(413);
      const oversizedJson =
        (await oversizedRes.json()) as VisualCanvasErrorEnvelope;
      expect(oversizedJson.error.code).toBe(
        VISUAL_CANVAS_ERROR_CODES.PAYLOAD_TOO_LARGE
      );
    });
  });

  describe("SES-2: Jittered retries, 5-fail/30s circuit breaker, and OWN13_PROVIDER_UNAVAILABLE", () => {
    it("retries up to 3 times with jitter and succeeds when provider recovers", async () => {
      let attempts = 0;
      const sleepDelays: number[] = [];
      const telemetry = createSilentTelemetry();

      const flakyService = new VisualCssGridFlexboxCanvasService({
        workerCompileHook: async (nodes, options) => {
          attempts += 1;
          if (attempts < 3) {
            throw new VisualCanvasServiceError(
              VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
              `transient failure #${attempts}`,
              503,
              true
            );
          }
          const rules = nodes.map((node) =>
            compileVisualNode(node, options.minify === true)
          );
          const cssText = rules
            .map((rule) => formatCompiledRuleCss(rule, options))
            .join("\n");
          return {
            cssText,
            compiledNodes: rules,
            contentHash: computeSha256Hex(cssText),
            nodeCount: rules.length,
          };
        },
      });

      const adapter = new VisualCanvasAdapter({
        service: flakyService,
        retryPolicy: {
          maxRetries: 3,
          baseDelayMs: 10,
          maxDelayMs: 100,
          sleep: async (ms) => {
            sleepDelays.push(ms);
          },
          random: () => 0.5,
        },
        emitTelemetry: telemetry.emit,
      });

      const outcome = await adapter.executeTransform(
        {
          subjectId: "user-retry",
          tenantId: "tenant-retry",
          scopes: [VISUAL_CANVAS_SCOPES.WRITE],
        },
        {
          tenantId: "tenant-retry",
          canvasId: "canvas-retry",
          idempotencyKey: "idem-retry-001",
          nodes: buildSampleNodes("retry"),
        },
        "corr-retry-001",
        "trace-retry-001"
      );

      expect(outcome.ok).toBe(true);
      expect(attempts).toBe(3);
      expect(sleepDelays.length).toBe(2);
      expect(adapter.getCircuitState()).toBe(CIRCUIT_BREAKER_STATE.CLOSED);
    });

    it("opens circuit breaker after 5 failures for 30s and returns OWN13_PROVIDER_UNAVAILABLE", async () => {
      let currentMs = 1_000_000;
      let shouldFail = true;
      const telemetry = createSilentTelemetry();

      const breaker = new VisualCanvasCircuitBreaker({
        failureThreshold: 5,
        resetTimeoutMs: 30_000,
        nowMs: () => currentMs,
      });

      const service = new VisualCssGridFlexboxCanvasService({
        workerCompileHook: async (nodes, options) => {
          if (shouldFail) {
            throw new VisualCanvasServiceError(
              VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE,
              "downstream layout worker unreachable",
              503,
              true
            );
          }
          const rules = nodes.map((node) =>
            compileVisualNode(node, options.minify === true)
          );
          const cssText = rules
            .map((rule) => formatCompiledRuleCss(rule, options))
            .join("\n");
          return {
            cssText,
            compiledNodes: rules,
            contentHash: computeSha256Hex(cssText),
            nodeCount: rules.length,
          };
        },
      });

      const adapter = new VisualCanvasAdapter({
        service,
        circuitBreaker: breaker,
        retryPolicy: {
          maxRetries: 0,
          sleep: async () => {},
        },
        evaluateFeatureFlags: () => ({
          enabled: true,
          sseStreamingEnabled: true,
          fallbackOnDegraded: false,
        }),
        emitTelemetry: telemetry.emit,
      });

      const principal = {
        subjectId: "user-cb",
        tenantId: "tenant-cb",
        scopes: [VISUAL_CANVAS_SCOPES.WRITE],
      };

      for (let i = 1; i <= 5; i += 1) {
        const res = await adapter.executeTransform(
          principal,
          {
            tenantId: "tenant-cb",
            canvasId: "canvas-cb",
            idempotencyKey: `idem-cb-fail-${i}`,
            nodes: buildSampleNodes(`cb-${i}`),
          },
          `corr-cb-${i}`,
          `trace-cb-${i}`
        );
        expect(res.ok).toBe(false);
        if (!res.ok) {
          expect(res.status).toBe(503);
          expect(res.envelope.error.code).toBe(
            VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE
          );
        }
      }

      expect(adapter.getCircuitState()).toBe(CIRCUIT_BREAKER_STATE.OPEN);

      const fastFail = await adapter.executeTransform(
        principal,
        {
          tenantId: "tenant-cb",
          canvasId: "canvas-cb",
          idempotencyKey: "idem-cb-fastfail",
          nodes: buildSampleNodes("fastfail"),
        },
        "corr-cb-fastfail",
        "trace-cb-fastfail"
      );
      expect(fastFail.ok).toBe(false);
      if (!fastFail.ok) {
        expect(fastFail.envelope.error.code).toBe(
          VISUAL_CANVAS_ERROR_CODES.PROVIDER_UNAVAILABLE
        );
      }

      currentMs += 30_000;
      expect(adapter.getCircuitState()).toBe(CIRCUIT_BREAKER_STATE.HALF_OPEN);

      shouldFail = false;
      const recovered = await adapter.executeTransform(
        principal,
        {
          tenantId: "tenant-cb",
          canvasId: "canvas-cb",
          idempotencyKey: "idem-cb-recovered",
          nodes: buildSampleNodes("recovered"),
        },
        "corr-cb-recovered",
        "trace-cb-recovered"
      );
      expect(recovered.ok).toBe(true);
      expect(adapter.getCircuitState()).toBe(CIRCUIT_BREAKER_STATE.CLOSED);
    });
  });

  describe("SLA & Performance: >= 99.5% cache determinism, 5x burst backpressure, and P95 < 650ms", () => {
    it("achieves >= 99.5% deterministic cache-hit rate on identical layout inputs", async () => {
      const service = new VisualCssGridFlexboxCanvasService();
      const canonicalNodes = buildSampleNodes("cache");

      const first = await service.transformCanvas({
        tenantId: "tenant-cache",
        canvasId: "canvas-cache",
        idempotencyKey: "idem-cache-0",
        nodes: canonicalNodes,
      });
      expect(first.cacheHit).toBe(false);

      const repeatCount = 220;
      for (let i = 1; i <= repeatCount; i += 1) {
        const next = await service.transformCanvas({
          tenantId: "tenant-cache",
          canvasId: "canvas-cache",
          idempotencyKey: `idem-cache-${i}`,
          nodes: canonicalNodes,
        });
        expect(next.cacheHit).toBe(true);
        expect(next.contentHash).toBe(first.contentHash);
        expect(next.cssText).toBe(first.cssText);
      }

      const { cache } = service.getMetrics();
      expect(cache.hitRate).toBeGreaterThanOrEqual(0.995);
    });

    it("handles a 5x concurrency burst cleanly via adaptive backpressure with bounded in-flight execution", async () => {
      const maxInFlight = 8;
      const burstSize = maxInFlight * 5;
      const service = new VisualCssGridFlexboxCanvasService({
        backpressure: {
          maxInFlight,
          highWatermark: 6,
          lowWatermark: 4,
          maxQueueDepth: 128,
          targetLatencyMs: 50,
        },
        workerCompileHook: async (nodes, options) => {
          await new Promise<void>((resolve) => {
            setTimeout(resolve, 2);
          });
          const rules = nodes.map((node) =>
            compileVisualNode(node, options.minify === true)
          );
          const cssText = rules
            .map((rule) => formatCompiledRuleCss(rule, options))
            .join("\n");
          return {
            cssText,
            compiledNodes: rules,
            contentHash: computeSha256Hex(cssText),
            nodeCount: rules.length,
          };
        },
      });

      const results = await Promise.all(
        Array.from({ length: burstSize }, (_, idx) =>
          service.transformCanvas({
            tenantId: "tenant-burst",
            canvasId: `canvas-burst-${idx}`,
            idempotencyKey: `idem-burst-${idx}`,
            nodes: buildSampleNodes(`burst-${idx}`),
            options: { deterministicCache: false },
          })
        )
      );

      expect(results.length).toBe(burstSize);
      for (const item of results) {
        expect(item.status).toBe(F02_STATE_STATUS.COMPLETED);
      }

      const { backpressure } = service.getMetrics();
      expect(backpressure.peakInFlight).toBeLessThanOrEqual(maxInFlight);
      expect(backpressure.throttledCount).toBeGreaterThan(0);
      expect(backpressure.rejectedCount).toBe(0);
      expect(backpressure.inFlight).toBe(0);
      expect(backpressure.queued).toBe(0);
    });

    it("meets the P95 < 650ms batch turnaround SLA across 100 layout batches", async () => {
      const service = new VisualCssGridFlexboxCanvasService();
      const latenciesMs: number[] = [];

      for (let i = 0; i < 100; i += 1) {
        const batchNodes: VisualLayoutNode[] = [
          ...buildSampleNodes(`sla-${i}-a`),
          ...buildSampleNodes(`sla-${i}-b`),
          ...buildSampleNodes(`sla-${i}-c`),
        ];
        const start = performance.now();
        const result = await service.transformCanvas({
          tenantId: "tenant-sla",
          canvasId: `canvas-sla-${i}`,
          idempotencyKey: `idem-sla-${i}`,
          nodes: batchNodes,
          options: { deterministicCache: false },
        });
        const elapsed = performance.now() - start;
        expect(result.status).toBe(F02_STATE_STATUS.COMPLETED);
        expect(result.nodeCount).toBe(6);
        latenciesMs.push(elapsed);
      }

      latenciesMs.sort((a, b) => a - b);
      const p95Index = Math.min(
        latenciesMs.length - 1,
        Math.ceil(latenciesMs.length * 0.95) - 1
      );
      const p95LatencyMs = latenciesMs[p95Index] ?? 0;
      expect(p95LatencyMs).toBeLessThan(650);
    });
  });
});

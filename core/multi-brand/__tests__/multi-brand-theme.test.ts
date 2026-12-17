import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CIRCUIT_STATE,
  F07_ENDPOINT,
  F07_ERROR_CODES,
  F07_EVENT_TYPE,
  F07_MAX_PAYLOAD_BYTES,
  F07_OWNER,
  F07_RECORD_STATUS,
  MultiBrandThemeSwitcherService,
  PerTargetCircuitBreakerRegistry,
  THEME_MODES,
  createMultiBrandThemeSwitcherAdapter,
  handleMultiBrandThemeHttpRequest,
  resolveMultiBrandTheme,
} from "../index";
import type {
  CloudEventEnvelope,
  F07ErrorEnvelope,
  PersistedF07StateRecord,
  StructuredLogEntry,
  ThemeSwitchEventData,
  ThemeSwitchTrigger,
} from "../index";

const BASE_URL = `https://atelier.rj-webstudio.local${F07_ENDPOINT}`;

const makeSampleTrigger = (
  overrides: Partial<ThemeSwitchTrigger> = {}
): ThemeSwitchTrigger => {
  return {
    tenantId: "tenant-alpha",
    idempotencyKey: "idem-001",
    brandId: "brand-aurora",
    mode: THEME_MODES.DARK,
    locale: "fr-FR",
    targetId: "cdn-primary",
    layers: [
      {
        brandId: "brand-root",
        layerOrder: 0,
        mode: THEME_MODES.SYSTEM,
        tokens: {
          "color.bg.canvas": "#101010",
          "color.accent.primary": "#0055ff",
          "font.family.body": "Inter, sans-serif",
        },
      },
      {
        brandId: "brand-aurora",
        parentBrandId: "brand-root",
        layerOrder: 1,
        mode: THEME_MODES.DARK,
        tokens: {
          "color.accent.primary": "#7c3aed",
        },
      },
      {
        brandId: "brand-aurora",
        parentBrandId: "brand-root",
        layerOrder: 2,
        mode: THEME_MODES.DARK,
        locale: "fr-FR",
        tokens: {
          "font.family.body": "Marianne, Inter, sans-serif",
        },
      },
    ],
    overrideTokens: {
      "radius.base": "10px",
    },
    correlationId: "corr-001",
    traceId: "trace-001",
    scheduledAt: "2026-12-18T00:00:00.000Z",
    allowOfflineFallback: true,
    ...overrides,
  };
};

const makePostRequest = (
  body: unknown,
  headers: Record<string, string> = {}
): Request => {
  return new Request(BASE_URL, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-auth-tenant-id": "tenant-alpha",
      "x-auth-scopes": "theme:read,theme:write",
      "idempotency-key": "idem-http-001",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
};

describe("R05-F07 Multi-Brand Theme Switcher", () => {
  it("FR01: resolves brand -> mode -> locale -> override CSS layers deterministically", () => {
    const trigger = makeSampleTrigger();
    const resolved = resolveMultiBrandTheme(trigger);

    expect(resolved.inheritanceChain).toEqual(["brand-root", "brand-aurora"]);
    expect(resolved.resolvedTokens["color.bg.canvas"]).toBe("#101010");
    expect(resolved.resolvedTokens["color.accent.primary"]).toBe("#7c3aed");
    expect(resolved.resolvedTokens["font.family.body"]).toBe(
      "Marianne, Inter, sans-serif"
    );
    expect(resolved.resolvedTokens["radius.base"]).toBe("10px");
    expect(resolved.cssCustomProperties).toContain(
      "@layer brand-base, brand-inherit, theme-mode, theme-locale, theme-override;"
    );
    expect(resolved.cssCustomProperties).toContain(
      "--dtcg-color-accent-primary: #7c3aed;"
    );
    expect(resolved.astTaggerSelector).toBe(
      ':root[data-brand="brand-aurora"][data-mode="dark"][lang="fr-FR"]'
    );

    const resolvedAgain = resolveMultiBrandTheme(trigger);
    expect(resolvedAgain.tokenDigest).toBe(resolved.tokenDigest);
  });

  it("FR01: guarantees tenant isolation and 0 duplicate side effects under retry and single-flight concurrency", async () => {
    let downstreamCalls = 0;
    const service = new MultiBrandThemeSwitcherService({
      dispatcher: async () => {
        downstreamCalls += 1;
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 15);
        });
      },
    });

    const triggerA = makeSampleTrigger({
      tenantId: "tenant-alpha",
      idempotencyKey: "shared-key-42",
    });
    const triggerB = makeSampleTrigger({
      tenantId: "tenant-beta",
      idempotencyKey: "shared-key-42",
    });

    const concurrentA = await Promise.all([
      service.executeSwitch(triggerA),
      service.executeSwitch(triggerA),
      service.executeSwitch(triggerA),
    ]);

    expect(downstreamCalls).toBe(1);
    expect(service.getSideEffectCount("tenant-alpha", "shared-key-42")).toBe(1);
    expect(concurrentA[0].record.id).toBe(concurrentA[1].record.id);
    expect(concurrentA[0].record.id).toBe(concurrentA[2].record.id);
    expect(concurrentA[0].replayed).toBe(false);
    expect(concurrentA[1].replayed).toBe(true);
    expect(concurrentA[2].replayed).toBe(true);

    const retryA = await service.executeSwitch(triggerA);
    expect(retryA.replayed).toBe(true);
    expect(retryA.record.id).toBe(concurrentA[0].record.id);
    expect(downstreamCalls).toBe(1);

    const resultB = await service.executeSwitch(triggerB);
    expect(resultB.replayed).toBe(false);
    expect(resultB.record.id).not.toBe(concurrentA[0].record.id);
    expect(downstreamCalls).toBe(2);
    expect(service.getRecordForTenant("tenant-alpha", resultB.record.id)).toBe(
      null
    );
  });

  it("FR02: supports REST POST/GET and tenant-scoped CloudEvents 1.0 SSE streaming", async () => {
    const logs: StructuredLogEntry[] = [];
    const adapter = createMultiBrandThemeSwitcherAdapter({
      logger: (entry) => {
        logs.push(entry);
      },
    });

    const postAlpha = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-aurora",
          mode: THEME_MODES.DARK,
          locale: "en-US",
          layers: [],
        },
        {
          "x-auth-tenant-id": "tenant-alpha",
          "idempotency-key": "idem-sse-alpha",
          "x-trace-id": "trace-sse-1",
          "x-correlation-id": "corr-sse-1",
        }
      ),
      adapter
    );
    expect(postAlpha.status).toBe(201);
    expect(postAlpha.headers.get("x-trace-id")).toBe("trace-sse-1");
    expect(postAlpha.headers.get("x-correlation-id")).toBe("corr-sse-1");
    expect(postAlpha.headers.get("x-idempotency-replayed")).toBe("false");

    const postBody = (await postAlpha.json()) as {
      readonly record: PersistedF07StateRecord;
      readonly event: CloudEventEnvelope<ThemeSwitchEventData>;
    };
    expect(postBody.event.specversion).toBe("1.0");
    expect(postBody.event.type).toBe(F07_EVENT_TYPE);
    expect(postBody.event.tenantid).toBe("tenant-alpha");

    await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-solaris",
          mode: THEME_MODES.LIGHT,
          locale: "en-US",
          layers: [],
        },
        {
          "x-auth-tenant-id": "tenant-beta",
          "idempotency-key": "idem-sse-beta",
        }
      ),
      adapter
    );

    const sseResponse = await handleMultiBrandThemeHttpRequest(
      new Request(`${BASE_URL}?once=true`, {
        method: "GET",
        headers: {
          accept: "text/event-stream",
          "x-auth-tenant-id": "tenant-alpha",
          "x-auth-scopes": "theme:read",
        },
      }),
      adapter
    );

    expect(sseResponse.status).toBe(200);
    expect(sseResponse.headers.get("content-type")).toContain(
      "text/event-stream"
    );
    const sseText = await sseResponse.text();
    expect(sseText).toContain(`event: ${F07_EVENT_TYPE}`);
    expect(sseText).toContain('"tenantid":"tenant-alpha"');
    expect(sseText).not.toContain('"tenantid":"tenant-beta"');
    expect(logs.length).toBeGreaterThan(0);
  });

  it("FR03: verifies SHA-256 checksum chain and delivers < 500ms deterministic offline fallback", async () => {
    const adapter = createMultiBrandThemeSwitcherAdapter({
      retryPolicy: {
        maxRetries: 1,
        baseDelayMs: 1,
        maxDelayMs: 5,
        timeoutMs: 1500,
      },
      downstreamDispatcher: async () => {
        throw new Error("Simulated CDN outage");
      },
      logger: () => {},
    });

    const start = performance.now();
    const response = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-aurora",
          mode: THEME_MODES.HIGH_CONTRAST,
          locale: "en-US",
          allowOfflineFallback: true,
          layers: [],
        },
        {
          "idempotency-key": "idem-fallback-1",
        }
      ),
      adapter
    );
    const elapsedMs = performance.now() - start;

    expect(response.status).toBe(201);
    expect(elapsedMs).toBeLessThan(500);

    const body = (await response.json()) as {
      readonly record: PersistedF07StateRecord;
      readonly event: CloudEventEnvelope<ThemeSwitchEventData>;
    };
    expect(body.record.status).toBe(F07_RECORD_STATUS.FALLBACK);
    expect(body.event.data.fallbackApplied).toBe(true);
    expect(body.event.data.fallbackReason).toBe(
      F07_ERROR_CODES.PROVIDER_UNAVAILABLE
    );
    expect(body.event.data.theme.resolvedTokens["color.bg.canvas"]).toBe(
      "#000000"
    );
    expect(adapter.service.verifyChecksumChain(body.record.id)).toBe(true);
    expect(adapter.service.getAuditChain(body.record.id)).toHaveLength(3);
  });

  it("isolates per-downstream-target circuit breakers so target-a failing does not trip target-b", async () => {
    const registry = new PerTargetCircuitBreakerRegistry({
      failureThreshold: 5,
      resetTimeoutMs: 30_000,
    });
    const service = new MultiBrandThemeSwitcherService({
      circuitBreaker: registry,
      dispatcher: async ({ trigger }) => {
        if (trigger.targetId === "target-a") {
          throw new Error("target-a hard failure");
        }
      },
    });

    for (let i = 0; i < 5; i += 1) {
      const res = await service.executeSwitch(
        makeSampleTrigger({
          idempotencyKey: `fail-a-${String(i)}`,
          targetId: "target-a",
          allowOfflineFallback: false,
        })
      );
      expect(res.record.status).toBe(F07_RECORD_STATUS.FAILED);
    }

    expect(registry.getSnapshot("target-a").state).toBe(CIRCUIT_STATE.OPEN);
    expect(registry.getSnapshot("target-b").state).toBe(CIRCUIT_STATE.CLOSED);

    const resB = await service.executeSwitch(
      makeSampleTrigger({
        idempotencyKey: "ok-b-1",
        targetId: "target-b",
        allowOfflineFallback: false,
      })
    );
    expect(resB.record.status).toBe(F07_RECORD_STATUS.COMPLETED);
    expect(registry.getSnapshot("target-b").state).toBe(CIRCUIT_STATE.CLOSED);
  });

  it("SES-1: blocks IDOR cross-tenant access with 403 OWN13_FORBIDDEN_TENANT_ACCESS and returns 404 for unknown records", async () => {
    const adapter = createMultiBrandThemeSwitcherAdapter({
      logger: () => {},
    });

    const createRes = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-aurora",
          mode: THEME_MODES.LIGHT,
          layers: [],
        },
        {
          "x-auth-tenant-id": "tenant-alpha",
          "idempotency-key": "idem-idor-1",
        }
      ),
      adapter
    );
    const created = (await createRes.json()) as {
      readonly record: PersistedF07StateRecord;
    };

    const idorRead = await handleMultiBrandThemeHttpRequest(
      new Request(`${BASE_URL}?id=${encodeURIComponent(created.record.id)}`, {
        method: "GET",
        headers: {
          "x-auth-tenant-id": "tenant-beta",
          "x-auth-scopes": "theme:read",
        },
      }),
      adapter
    );
    expect(idorRead.status).toBe(403);
    const idorErr = (await idorRead.json()) as F07ErrorEnvelope;
    expect(idorErr.error.code).toBe(F07_ERROR_CODES.FORBIDDEN_TENANT_ACCESS);
    expect(idorErr.error.owner).toBe(F07_OWNER);

    const idorWrite = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          tenantId: "tenant-alpha",
          brandId: "brand-aurora",
          mode: THEME_MODES.LIGHT,
          layers: [],
        },
        {
          "x-auth-tenant-id": "tenant-beta",
          "idempotency-key": "idem-idor-write",
        }
      ),
      adapter
    );
    expect(idorWrite.status).toBe(403);

    const notFound = await handleMultiBrandThemeHttpRequest(
      new Request(`${BASE_URL}?id=f07_does_not_exist`, {
        method: "GET",
        headers: {
          "x-auth-tenant-id": "tenant-alpha",
          "x-auth-scopes": "theme:read",
        },
      }),
      adapter
    );
    expect(notFound.status).toBe(404);
    const notFoundErr = (await notFound.json()) as F07ErrorEnvelope;
    expect(notFoundErr.error.code).toBe(F07_ERROR_CODES.NOT_FOUND);
  });

  it("SES-2: performs 3 jittered retries, returns 503 OWN13_PROVIDER_UNAVAILABLE when exhausted in strict mode, and blocks prototype pollution & oversized payloads", async () => {
    let flakyAttempts = 0;
    const flakyAdapter = createMultiBrandThemeSwitcherAdapter({
      retryPolicy: {
        maxRetries: 3,
        baseDelayMs: 1,
        maxDelayMs: 5,
        timeoutMs: 1500,
      },
      downstreamDispatcher: async () => {
        flakyAttempts += 1;
        if (flakyAttempts < 3) {
          throw new Error("Transient upstream 502");
        }
      },
      logger: () => {},
    });

    const recovered = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-aurora",
          mode: THEME_MODES.DARK,
          allowOfflineFallback: false,
          layers: [],
        },
        {
          "idempotency-key": "idem-retry-ok",
        }
      ),
      flakyAdapter
    );
    expect(recovered.status).toBe(201);
    expect(flakyAttempts).toBe(3);

    let hardFailAttempts = 0;
    const hardFailAdapter = createMultiBrandThemeSwitcherAdapter({
      retryPolicy: {
        maxRetries: 3,
        baseDelayMs: 1,
        maxDelayMs: 5,
        timeoutMs: 1500,
      },
      downstreamDispatcher: async () => {
        hardFailAttempts += 1;
        throw new Error("Persistent outage");
      },
      logger: () => {},
    });

    const unavailable = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        {
          brandId: "brand-aurora",
          mode: THEME_MODES.DARK,
          allowOfflineFallback: false,
          layers: [],
        },
        {
          "idempotency-key": "idem-retry-exhausted",
        }
      ),
      hardFailAdapter
    );
    expect(unavailable.status).toBe(503);
    expect(hardFailAttempts).toBe(4);
    const unavailableBody = (await unavailable.json()) as F07ErrorEnvelope;
    expect(unavailableBody.error.code).toBe(
      F07_ERROR_CODES.PROVIDER_UNAVAILABLE
    );

    const protoPolluted = await handleMultiBrandThemeHttpRequest(
      makePostRequest(
        '{"brandId":"brand-aurora","mode":"dark","__proto__":{"polluted":true}}',
        { "idempotency-key": "idem-proto" }
      ),
      flakyAdapter
    );
    expect(protoPolluted.status).toBe(400);

    const oversized = await handleMultiBrandThemeHttpRequest(
      makePostRequest("a".repeat(F07_MAX_PAYLOAD_BYTES + 16), {
        "idempotency-key": "idem-oversize",
      }),
      flakyAdapter
    );
    expect(oversized.status).toBe(413);
  });

  it("SLA: sustains >= 10,000 scheduled triggers/min (>= 167 ops/sec) with < 1.5s dispatch lag", async () => {
    const service = new MultiBrandThemeSwitcherService();
    const totalTriggers = 500;
    let maxDispatchLagMs = 0;

    const start = performance.now();
    for (let i = 0; i < totalTriggers; i += 1) {
      const res = await service.executeSwitch(
        makeSampleTrigger({
          idempotencyKey: `sla-trigger-${String(i)}`,
          brandId: "brand-aurora",
          targetId: "cdn-primary",
        })
      );
      if (res.dispatchLagMs > maxDispatchLagMs) {
        maxDispatchLagMs = res.dispatchLagMs;
      }
    }
    const elapsedMs = Math.max(0.001, performance.now() - start);
    const triggersPerMinute = (totalTriggers / elapsedMs) * 60_000;

    expect(triggersPerMinute).toBeGreaterThanOrEqual(10_000);
    expect(maxDispatchLagMs).toBeLessThan(1500);
  });
});

import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import { verifyTransitionChain } from "../checksum-state-machine";
import { InMemoryStateRepository } from "../state-repository";
import {
  CircuitBreaker,
  OFFLINE_FALLBACK_BUDGET_MS,
  TIMEOUT_TIERS_MS,
  W3cAdapterError,
  W3cDesignTokenSystemAdapter,
  withJitteredRetry,
} from "../w3c_design_token_system_adapter";
import type {
  AuthContext,
  W3cTelemetryEvent,
} from "../w3c_design_token_system_adapter";
import { W3C_EVENT_TYPE } from "../w3c_design_token_system_schema";
import { W3cDesignTokenSystemService } from "../w3c_design_token_system_service";

const AUTH: AuthContext = {
  tenantId: "tenant-chaos",
  actorId: "actor-chaos",
  scopes: ["w3c:tokens:write", "w3c:tokens:read"],
  traceId: "trace-chaos-01",
  correlationId: "corr-chaos-01",
};

const makeRequest = (idempotencyKey: string) => {
  return {
    schemaVersion: "1.0.0" as const,
    tenantId: "tenant-chaos",
    idempotencyKey,
    tokens: {
      color: {
        primary: { $type: "color", $value: "#1d4ed8" },
        button: { $type: "color", $value: "{color.primary}" },
      },
      space: {
        sm: { $type: "dimension", $value: "8px" },
      },
    },
  };
};

describe("SES-2 resilience: timeout tiers, jittered retries, circuit breaker, and deterministic offline fallback", () => {
  it("defines exact SES-2 timeout tiers and succeeds on attempt 3 with jittered retries", async () => {
    expect(TIMEOUT_TIERS_MS.fast).toBe(1500);
    expect(TIMEOUT_TIERS_MS.standard).toBe(5000);
    expect(TIMEOUT_TIERS_MS.long).toBe(30000);
    expect(OFFLINE_FALLBACK_BUDGET_MS).toBe(500);

    const delays: number[] = [];
    let attempts = 0;

    const result = await withJitteredRetry(
      async (attempt) => {
        attempts = attempt;
        if (attempt < 3) {
          throw new Error(`Transient pool failure #${String(attempt)}`);
        }
        return "recovered-on-attempt-3";
      },
      {
        maxAttempts: 3,
        baseDelayMs: 10,
        maxDelayMs: 100,
        timeoutMs: TIMEOUT_TIERS_MS.fast,
        random: () => 0.5,
        sleep: async (ms: number) => {
          delays.push(ms);
        },
      }
    );

    expect(result).toBe("recovered-on-attempt-3");
    expect(attempts).toBe(3);
    expect(delays.length).toBe(2);
    expect(delays[0]).toBeGreaterThanOrEqual(1);
    expect(delays[1]).toBeGreaterThanOrEqual(delays[0]);
  });

  it("opens 5-fail/30s circuit breaker, returns OWN13_PROVIDER_UNAVAILABLE when fallback disabled, and transitions to HALF_OPEN after cooldown", async () => {
    let nowMs = 1_000_000;
    const breaker = new CircuitBreaker({
      failureThreshold: 5,
      cooldownMs: 30_000,
      now: () => nowMs,
    });

    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({
      service,
      circuitBreaker: breaker,
      enableOfflineFallback: false,
      retryMaxAttempts: 1,
      retryBaseDelayMs: 1,
    });

    for (let i = 0; i < 5; i += 1) {
      try {
        await adapter.executeCompile(
          AUTH,
          makeRequest(`idem-cb-fail-${String(i).padStart(4, "0")}`),
          { simulatePoolFailure: true }
        );
        expect.unreachable("Expected simulated pool failure to throw");
      } catch (error) {
        expect(error).toBeInstanceOf(W3cAdapterError);
        const adapterErr = error as W3cAdapterError;
        expect(adapterErr.statusCode).toBe(503);
        expect(adapterErr.code).toBe("OWN13_PROVIDER_UNAVAILABLE");
        expect(adapterErr.toEnvelope().error.code).toBe(
          "OWN13_PROVIDER_UNAVAILABLE"
        );
      }
    }

    expect(breaker.getState()).toBe("OPEN");
    expect(breaker.canExecute()).toBe(false);

    // Next call while OPEN immediately fails with OWN13_PROVIDER_UNAVAILABLE
    try {
      await adapter.executeCompile(AUTH, makeRequest("idem-cb-open-0006"));
      expect.unreachable("Expected open circuit breaker to reject");
    } catch (error) {
      expect(error).toBeInstanceOf(W3cAdapterError);
      expect((error as W3cAdapterError).code).toBe(
        "OWN13_PROVIDER_UNAVAILABLE"
      );
    }

    // Advance virtual clock past 30s cooldown -> HALF_OPEN -> probe succeeds -> CLOSED
    nowMs += 30_001;
    expect(breaker.getState()).toBe("HALF_OPEN");
    expect(breaker.canExecute()).toBe(true);

    const recovered = await adapter.executeCompile(
      AUTH,
      makeRequest("idem-cb-probe-0007")
    );
    expect(recovered.status).toBe("COMPLETED");
    expect(breaker.getState()).toBe("CLOSED");
  });

  it("executes FR03 + SES-2 deterministic offline fallback in < 500ms with valid checksum chain and telemetry event", async () => {
    const breaker = new CircuitBreaker({
      failureThreshold: 5,
      cooldownMs: 30_000,
    });
    const service = new W3cDesignTokenSystemService({
      repository: new InMemoryStateRepository(),
    });
    const adapter = new W3cDesignTokenSystemAdapter({
      service,
      circuitBreaker: breaker,
      enableOfflineFallback: true,
      retryMaxAttempts: 2,
      retryBaseDelayMs: 1,
    });

    const events: W3cTelemetryEvent[] = [];
    const started = performance.now();
    const output = await adapter.executeCompile(
      AUTH,
      makeRequest("idem-fallback-degraded-01"),
      {
        simulatePoolFailure: true,
        onEvent: (event) => {
          events.push(event);
        },
      }
    );
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(500);
    expect(output.fallbackUsed).toBe(true);
    expect(output.status).toBe("DEGRADED_FALLBACK");
    expect(output.cssVariables["--dt-color-button"]).toBe("#1d4ed8");
    expect(
      verifyTransitionChain(
        {
          executionId: output.executionId,
          tenantId: output.tenantId,
          idempotencyKey: output.idempotencyKey,
        },
        output.transitions
      )
    ).toBe(true);
    expect(events.length).toBeGreaterThan(0);
    expect(events.some((e) => e.type === W3C_EVENT_TYPE)).toBe(true);
    expect(events.some((e) => e.data.fallbackUsed === true)).toBe(true);
    expect(events.some((e) => e.data.stage === "DEGRADED_FALLBACK")).toBe(true);

    // Also verify instant offline fallback when circuit is already OPEN
    for (let i = 0; i < 5; i += 1) {
      breaker.recordFailure();
    }
    expect(breaker.getState()).toBe("OPEN");

    const openEvents: W3cTelemetryEvent[] = [];
    const openStart = performance.now();
    const openFallback = await adapter.executeCompile(
      AUTH,
      makeRequest("idem-fallback-open-cb-02"),
      {
        onEvent: (event) => {
          openEvents.push(event);
        },
      }
    );
    const openElapsed = performance.now() - openStart;

    expect(openElapsed).toBeLessThan(500);
    expect(openFallback.fallbackUsed).toBe(true);
    expect(openFallback.status).toBe("DEGRADED_FALLBACK");
    expect(openEvents.some((e) => e.type === W3C_EVENT_TYPE)).toBe(true);
  });
});

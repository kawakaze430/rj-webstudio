import { describe, expect, it } from "vitest";
import {
  hmacSha256Hex,
  TenantCircuitBreaker,
} from "./r05-batch1/resilience-and-crypto.server";
import {
  dispatchSignedUpstream,
  validateUpstreamUrl,
} from "./r05-upstream-adapter.server";

const TEST_SECRET = "r05-upstream-adapter-signing-secret-32-chars!!";

describe("r05-upstream-adapter.server", () => {
  it("falls back to local-deterministic mode when env var is unconfigured", async () => {
    const cb = new TenantCircuitBreaker(5, 30_000);
    const result = await dispatchSignedUpstream({
      tenantId: "tenant-a",
      featureId: "R05-F51",
      operation: "sync_branch",
      envVarName: "R05_CRDT_UPSTREAM_URL",
      payload: { branch: "main" },
      signingSecret: TEST_SECRET,
      circuitBreaker: cb,
      envOverride: {},
    });

    expect(result.dispatched).toBe(false);
    expect(result.degraded).toBe(false);
    expect(result.mode).toBe("local-deterministic");
    expect(result.reason).toBe("ENV_UNCONFIGURED:R05_CRDT_UPSTREAM_URL");
  });

  it("blocks SSRF metadata hosts, loopback by default, and non-http protocols", () => {
    expect(
      validateUpstreamUrl("http://169.254.169.254/latest/meta-data").ok
    ).toBe(false);
    expect(validateUpstreamUrl("http://127.0.0.1:8080/hook").ok).toBe(false);
    expect(validateUpstreamUrl("http://127.0.0.1:8080/hook", true).ok).toBe(
      true
    );
    expect(validateUpstreamUrl("file:///etc/passwd").ok).toBe(false);
    expect(validateUpstreamUrl("https://edge.atelier.example/v1/sync").ok).toBe(
      true
    );
  });

  it("dispatches live HTTP POST with valid HMAC-SHA256 signature headers", async () => {
    const cb = new TenantCircuitBreaker(5, 30_000);
    let capturedHeaders: Record<string, string> = {};
    let capturedBody = "";

    const mockFetch: typeof fetch = async (_input, init) => {
      capturedHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ accepted: true }), {
        status: 202,
        headers: { "content-type": "application/json" },
      });
    };

    const result = await dispatchSignedUpstream({
      tenantId: "tenant-live",
      featureId: "R05-F52",
      operation: "check_rebac",
      envVarName: "R05_REBAC_UPSTREAM_URL",
      payload: { tuple: "slot:hero#edit@role:marketing" },
      signingSecret: TEST_SECRET,
      circuitBreaker: cb,
      fetchImpl: mockFetch,
      envOverride: {
        R05_REBAC_UPSTREAM_URL: "https://rebac.atelier.example/v1/check",
      },
    });

    expect(result.dispatched).toBe(true);
    expect(result.degraded).toBe(false);
    expect(result.mode).toBe("upstream-live");
    expect(result.statusCode).toBe(202);
    expect(result.responseBody).toEqual({ accepted: true });

    const ts = capturedHeaders["x-r05-timestamp"];
    const expectedSig = hmacSha256Hex(`${ts}.${capturedBody}`, TEST_SECRET);
    expect(capturedHeaders["x-r05-signature"]).toBe(`sha256=${expectedSig}`);
    expect(capturedHeaders["x-tenant-id"]).toBe("tenant-live");
    expect(capturedHeaders["x-r05-feature-id"]).toBe("R05-F52");
  });

  it("trips per-tenant circuit breaker after 5 upstream 5xx failures and short-circuits into degraded mode", async () => {
    const cb = new TenantCircuitBreaker(5, 30_000);
    let callCount = 0;

    const failingFetch: typeof fetch = async () => {
      callCount += 1;
      return new Response(JSON.stringify({ error: "bad gateway" }), {
        status: 502,
      });
    };

    for (let i = 0; i < 5; i += 1) {
      const res = await dispatchSignedUpstream({
        tenantId: "tenant-flaky",
        featureId: "R05-F54",
        operation: "assign_bandit",
        envVarName: "R05_BANDIT_UPSTREAM_URL",
        payload: { experimentKey: "cta-v2" },
        signingSecret: TEST_SECRET,
        circuitBreaker: cb,
        fetchImpl: failingFetch,
        envOverride: {
          R05_BANDIT_UPSTREAM_URL: "https://bandit.atelier.example/v1/assign",
        },
      });
      expect(res.degraded).toBe(true);
      expect(res.statusCode).toBe(502);
    }

    expect(callCount).toBe(5);
    expect(cb.isOpen("tenant-flaky")).toBe(true);

    // 6th call must short-circuit without hitting fetch
    const shortCircuited = await dispatchSignedUpstream({
      tenantId: "tenant-flaky",
      featureId: "R05-F54",
      operation: "assign_bandit",
      envVarName: "R05_BANDIT_UPSTREAM_URL",
      payload: { experimentKey: "cta-v2" },
      signingSecret: TEST_SECRET,
      circuitBreaker: cb,
      fetchImpl: failingFetch,
      envOverride: {
        R05_BANDIT_UPSTREAM_URL: "https://bandit.atelier.example/v1/assign",
      },
    });
    expect(callCount).toBe(5);
    expect(shortCircuited.degraded).toBe(true);
    expect(shortCircuited.reason).toBe("CIRCUIT_BREAKER_OPEN");
  });
});

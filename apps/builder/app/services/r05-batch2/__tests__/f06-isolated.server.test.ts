import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AUTH_SECRET ||= "r05-isolated-test-auth-secret-32chars";
});

import * as serviceModule from "../f06-cwv-optimizer.server";
import * as primaryRoute from "../../../routes/api.v2.cwv-optimizer";
import * as aliasRoute from "../../../routes/api.v2.rj_webstudio.core-web-vitals-optimizer";

describe("R05-F06 isolated branch contract & fail-closed auth", () => {
  it("exports domain service and primary + alias Remix route handlers", () => {
    expect(Object.keys(serviceModule).length).toBeGreaterThan(0);
    expect(typeof primaryRoute.loader).toBe("function");
    expect(typeof primaryRoute.action).toBe("function");
    expect(typeof aliasRoute.loader).toBe("function");
    expect(typeof aliasRoute.action).toBe("function");
  });

  it("rejects unauthenticated and spoofed-header requests with 401 and Cache-Control: no-store", async () => {
    const req = new Request("https://builder.local/api/v2/test", {
      method: "GET",
      headers: {
        "x-tenant-id": "spoofed-tenant",
        "x-actor-id": "spoofed-actor",
        "x-actor-roles": "admin",
        "x-actor-permissions": "*",
      },
    });
    const primaryRes = await primaryRoute.loader({
      request: req,
      params: {},
      context: {},
    } as never);
    expect(primaryRes.status).toBe(401);
    expect(primaryRes.headers.get("Cache-Control")).toBe("no-store");

    const aliasRes = await aliasRoute.loader({
      request: req,
      params: {},
      context: {},
    } as never);
    expect(aliasRes.status).toBe(401);
    expect(aliasRes.headers.get("Cache-Control")).toBe("no-store");
  });
});


describe("CWV scoring and measurement integrity", () => {
  const { F06MetricSchema, computeCwvOptimizationPlan, intersectTenantBitmaps } = serviceModule;
  const metrics = { routePath: "/docs", lcpMs: 2400, clsScore: 0.09, inpMs: 180, ttfbMs: 790 };

  it("requires complete measurements and rejects unsupported versions", () => {
    expect(F06MetricSchema.safeParse({ ...metrics, inpMs: undefined }).success).toBe(false);
    expect(F06MetricSchema.safeParse({ ...metrics, schemaVersion: 2 }).success).toBe(false);
  });

  it("reproduces the plan and detects slower render and input after an edit", () => {
    const baseline = computeCwvOptimizationPlan(F06MetricSchema.parse(metrics));
    expect(baseline.score).toBe(100);
    expect(computeCwvOptimizationPlan(F06MetricSchema.parse(metrics))).toEqual(baseline);
    const after = computeCwvOptimizationPlan(F06MetricSchema.parse({ ...metrics, lcpMs: 5100, inpMs: 610 }));
    expect(after.score).toBeLessThan(baseline.score);
    expect(after.recommendations).toHaveLength(2);
    expect(intersectTenantBitmaps([4],[3]).matchedBits).toBe(0);
  });
});

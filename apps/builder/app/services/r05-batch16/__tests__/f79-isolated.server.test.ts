import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AUTH_SECRET ||= "r05-isolated-test-auth-secret-32chars";
});

import * as serviceModule from "../f79-open-weight-ai-strategy.server";
import * as primaryRoute from "../../../routes/api.v2.open-weight-ai-strategy";
import * as aliasRoute from "../../../routes/api.v2.rj_webstudio.open-weight-ai-model-research-gpu-fine-tuning-strategy";

describe("R05-F79 isolated branch contract & fail-closed auth", () => {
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

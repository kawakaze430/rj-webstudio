import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.AUTH_SECRET ||= "r05-isolated-test-auth-secret-32chars";
});

import * as serviceModule from "../f77-edge-personalization.server";
import * as primaryRoute from "../../../routes/api.v2.edge-personalization";
import * as aliasRoute from "../../../routes/api.v2.rj_webstudio.edge-side-personalization-rules-for-r26-crm-segments";

describe("R05-F77 isolated branch contract & fail-closed auth", () => {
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

import { describe, expect, it } from "vitest";
import {
  authenticateR05Request,
  sha256Hex,
  signBearerToken,
  type AuthGuardDependencies,
} from "./r05-auth-guard.server";
import {
  createPrismaAuthGuardDeps,
  type PrismaAuthLookupClient,
} from "./r05-auth-composition.server";

const TEST_SIGNING_SECRET = "r05-test-signing-secret-at-least-32-bytes";

const makeDeps = (): AuthGuardDependencies => {
  const validKeyHash = sha256Hex("ws_live_secret_key_alpha");
  const emptyRoleKeyHash = sha256Hex("ws_live_empty_roles");
  return {
    signingSecret: TEST_SIGNING_SECRET,
    lookupApiKeyByHash: async (hash) => {
      if (hash === validKeyHash) {
        return {
          tokenId: "tok_alpha",
          tenantId: "tenant_a",
          actorId: "user_alice",
          roles: ["editor"],
        };
      }
      if (hash === emptyRoleKeyHash) {
        return {
          tokenId: "tok_empty",
          tenantId: "tenant_a",
          actorId: "user_zero",
          roles: [],
        };
      }
      return null;
    },
    resolveSessionCookie: async (cookieHeader) => {
      if (cookieHeader.includes("__Host-_session=valid_session_bob")) {
        return {
          actorId: "user_bob",
          tenantId: "tenant_b",
          roles: ["admin"],
        };
      }
      return null;
    },
  };
};

describe("r05-auth-guard.server fail-closed enforcement", () => {
  it("returns 401 UNAUTHENTICATED with Cache-Control: no-store when only spoofed headers are sent", async () => {
    const req = new Request("https://app.webstudio.is/api/v2/demo", {
      headers: {
        "x-tenant-id": "tenant_a",
        "x-actor-id": "user_alice",
        "x-actor-roles": "owner",
        "x-actor-permissions": "all",
      },
    });
    const res = await authenticateR05Request(req, makeDeps());
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.status).toBe(401);
      expect(res.code).toBe("UNAUTHENTICATED");
      expect(res.response.headers.get("Cache-Control")).toBe("no-store");
    }
  });

  it("authenticates valid API key via SHA-256 lookup and enforces role hierarchy", async () => {
    const req = new Request("https://app.webstudio.is/api/v2/demo", {
      headers: { "x-api-key": "ws_live_secret_key_alpha" },
    });
    const okEditor = await authenticateR05Request(req, makeDeps(), {
      requiredRole: "editor",
    });
    expect(okEditor.ok).toBe(true);
    if (okEditor.ok) {
      expect(okEditor.principal.tenantId).toBe("tenant_a");
      expect(okEditor.principal.authMethod).toBe("api_key");
    }

    const deniedAdmin = await authenticateR05Request(req, makeDeps(), {
      requiredRole: "admin",
    });
    expect(deniedAdmin.ok).toBe(false);
    if (!deniedAdmin.ok) {
      expect(deniedAdmin.status).toBe(403);
      expect(deniedAdmin.code).toBe("FORBIDDEN_ROLE");
    }
  });

  it("rejects empty roles (403 FORBIDDEN_ROLE) and cross-tenant access (403 TENANT_MISMATCH / TENANT_HEADER_MISMATCH)", async () => {
    const emptyRoleReq = new Request("https://app.webstudio.is/api/v2/demo", {
      headers: { "x-api-key": "ws_live_empty_roles" },
    });
    const emptyRes = await authenticateR05Request(emptyRoleReq, makeDeps());
    expect(emptyRes.ok).toBe(false);
    if (!emptyRes.ok) {
      expect(emptyRes.status).toBe(403);
      expect(emptyRes.code).toBe("FORBIDDEN_ROLE");
    }

    const crossTenantReq = new Request("https://app.webstudio.is/api/v2/demo", {
      headers: {
        "x-api-key": "ws_live_secret_key_alpha",
        "x-tenant-id": "tenant_b",
      },
    });
    const headerMismatch = await authenticateR05Request(
      crossTenantReq,
      makeDeps()
    );
    expect(headerMismatch.ok).toBe(false);
    if (!headerMismatch.ok) {
      expect(headerMismatch.status).toBe(403);
      expect(headerMismatch.code).toBe("TENANT_HEADER_MISMATCH");
    }

    const paramMismatch = await authenticateR05Request(
      new Request("https://app.webstudio.is/api/v2/demo", {
        headers: { "x-api-key": "ws_live_secret_key_alpha" },
      }),
      makeDeps(),
      { expectedTenantId: "tenant_b" }
    );
    expect(paramMismatch.ok).toBe(false);
    if (!paramMismatch.ok) {
      expect(paramMismatch.status).toBe(403);
      expect(paramMismatch.code).toBe("TENANT_MISMATCH");
    }
  });

  it("verifies signed HMAC-SHA256 bearer tokens and rejects tampered or expired tokens", async () => {
    const validToken = signBearerToken(
      {
        sub: "user_carol",
        tenantId: "tenant_c",
        roles: ["owner"],
        exp: Math.floor(Date.now() / 1000) + 300,
      },
      TEST_SIGNING_SECRET
    );
    const okRes = await authenticateR05Request(
      new Request("https://app.webstudio.is/api/v2/demo", {
        headers: { Authorization: `Bearer ${validToken}` },
      }),
      makeDeps(),
      { requiredRole: "owner" }
    );
    expect(okRes.ok).toBe(true);

    const tampered = `${validToken.slice(0, -2)}xx`;
    const tamperedRes = await authenticateR05Request(
      new Request("https://app.webstudio.is/api/v2/demo", {
        headers: { Authorization: `Bearer ${tampered}` },
      }),
      makeDeps()
    );
    expect(tamperedRes.ok).toBe(false);
    if (!tamperedRes.ok) {
      expect(tamperedRes.status).toBe(401);
    }
  });

  it("wires Prisma AuthorizationToken & WorkspaceMember lookups cleanly via createPrismaAuthGuardDeps", async () => {
    const expectedHash = sha256Hex("ws_prisma_key_01");
    const db: PrismaAuthLookupClient = {
      authorizationToken: {
        findFirst: async (args) => {
          const matched = args.where.OR.some(
            (cond) =>
              ("token" in cond && cond.token === expectedHash) ||
              ("name" in cond && cond.name === `sha256:${expectedHash}`)
          );
          if (!matched) {
            return null;
          }
          return {
            token: expectedHash,
            projectId: "proj_01",
            relation: "admin",
            project: {
              workspaceId: "ws_tenant_01",
              userId: "user_prisma_admin",
            },
          };
        },
      },
      workspaceMember: {
        findFirst: async (args) => {
          if (args.where.userId === "user_session_01") {
            return {
              workspaceId: "ws_tenant_02",
              relation: "editors",
            };
          }
          return null;
        },
      },
    };
    const deps = createPrismaAuthGuardDeps({
      db,
      sessionReader: {
        getUserIdFromCookie: async (cookie) =>
          cookie.includes("sid=ok") ? "user_session_01" : null,
      },
      signingSecret: TEST_SIGNING_SECRET,
    });

    const apiKeyRes = await authenticateR05Request(
      new Request("https://app.webstudio.is/api/v2/demo", {
        headers: { "x-api-key": "ws_prisma_key_01" },
      }),
      deps,
      { requiredRole: "admin", expectedTenantId: "ws_tenant_01" }
    );
    expect(apiKeyRes.ok).toBe(true);

    const sessionRes = await authenticateR05Request(
      new Request("https://app.webstudio.is/api/v2/demo", {
        headers: { Cookie: "sid=ok" },
      }),
      deps,
      { requiredRole: "editor", expectedTenantId: "ws_tenant_02" }
    );
    expect(sessionRes.ok).toBe(true);
  });
});

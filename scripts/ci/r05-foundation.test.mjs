import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import {
  r05Endpoints,
  r05RouteFile,
} from "../../apps/builder/app/r05-endpoints.ts";
import {
  canOpenR05,
  workspaceUrl,
} from "../../apps/builder/app/services/r05-access.ts";
import {
  authenticateR05Request,
  signBearerToken,
} from "../../apps/builder/app/services/r05-auth-guard.server.ts";
import { mapAuthorizationRelationToRoles } from "../../apps/builder/app/services/r05-auth-composition.server.ts";
import {
  TenantCircuitBreaker,
  TenantRateLimiter,
  sha256Canonical,
  validateDagKahn,
} from "../../apps/builder/app/services/r05-batch1/resilience-and-crypto.server.ts";

test("each feature has two distinct URLs and the correct dashboard", () => {
  const paths = r05Endpoints.flatMap((item) => Object.values(item));
  assert.equal(new Set(paths).size, 160);
  assert.equal(new Set(paths.map(r05RouteFile)).size, 160);
  for (const [index, item] of r05Endpoints.entries()) {
    const batch = Math.floor(index / 5) + 1;
    const dashboard = readFileSync(
      `apps/builder/app/routes/_ui.dashboard.r05-batch-${batch}.tsx`,
      "utf8"
    );
    assert.ok(dashboard.includes(`...r05Endpoints[${index}]`));
    assert.ok(dashboard.includes("loadR05Dashboard as loader"));
    assert.match(item.roadmapAlias, /^\/api\/v2\/rj_webstudio\//);
    assert.match(item.endpoint, /^\/api\/v2\/[a-z0-9-]+(?:\/[a-z0-9-]+)*$/);
  }
});

test("all R05 schema columns exist in the migration chain", () => {
  const root = "packages/prisma-client/prisma";
  const schema = readFileSync(`${root}/schema.prisma`, "utf8");
  const dirs = readdirSync(`${root}/migrations`).filter((dir) =>
    dir.includes("_r05_")
  );
  const sql = dirs
    .sort()
    .map((dir) => readFileSync(`${root}/migrations/${dir}/migration.sql`, "utf8"))
    .join("\n");
  const models = [...schema.matchAll(/model (R05\w+) \{([^}]+)\}/g)];
  assert.ok(models.length >= 99);
  for (const [, name, body] of models) {
    const table = body.match(/@@map\("([^"]+)"\)/)[1];
    const ddl = sql.match(
      new RegExp(`CREATE TABLE IF NOT EXISTS "?${table}"? \\(([^;]+)\\);`)
    );
    assert.ok(ddl, name);
    for (const [, field, line] of body.matchAll(/^  (\w+)\s+(.+)$/gm)) {
      const column = line.match(/@map\("([^"]+)"\)/)?.[1] ?? field;
      if (column === "sequence") {
        assert.ok(sql.includes(`ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS sequence`));
      } else {
        assert.match(ddl[1], new RegExp(`^\\s+"?${column}"?\\s`, "m"), name);
      }
    }
  }
});

test("workspace selection preserves the record id and encodes the tenant", () => {
  const path = workspaceUrl("/api/v2/a?id=7", "a&workspaceId=b");
  const params = new URL(path, "https://example.org").searchParams;
  assert.equal(params.get("id"), "7");
  assert.deepEqual(params.getAll("workspaceId"), ["a&workspaceId=b"]);
});

test("the sidebar and direct links reject suspended or read-only access", () => {
  for (const role of ["own", "administrators", "builders", "editors"]) {
    assert.equal(canOpenR05(role, "a", false), true);
    assert.equal(canOpenR05(role, "a", true), false);
    assert.equal(canOpenR05(role, undefined, false), false);
  }
  assert.equal(canOpenR05("viewers", "a", false), false);
  assert.equal(canOpenR05("unknown", "a", false), false);
  assert.equal(mapAuthorizationRelationToRoles("administrators").includes("owner"), false);
  assert.deepEqual(mapAuthorizationRelationToRoles("unknown"), []);
});

const signingSecret = crypto.randomUUID();
const request = (headers, path = "") =>
  new Request("https://builder.example/api/v2/sites" + path, { headers });

test("forged identity headers alone are never credentials", async () => {
  const result = await authenticateR05Request(
    request({ "x-actor-id": "a", "x-actor-roles": "owner", "x-tenant-id": "t" }),
    { signingSecret }
  );
  assert.equal(result.status, 401);
  assert.equal(result.response.headers.get("Cache-Control"), "no-store");
});

test("a signed bearer cannot outlive a grant or switch tenants", async () => {
  const grant = { tenantId: "a", sub: "actor", roles: ["editor"] };
  const token = signBearerToken(
    { ...grant, exp: Math.floor(Date.now() / 1000) + 60 },
    signingSecret
  );
  const headers = { authorization: `Bearer ${token}` };
  const guard = (url, roles) =>
    authenticateR05Request(
      request(headers, url),
      { signingSecret, currentRoles: async () => roles },
      { requiredRole: "editor" }
    );
  assert.equal((await guard("?workspaceId=a", ["admin"])).ok, true);
  assert.equal((await guard("?workspaceId=b", ["admin"])).status, 403);
  assert.equal((await guard("?workspaceId=a&workspaceId=a", ["admin"])).status, 403);
  assert.equal((await guard("", ["viewer"])).status, 403);
  assert.equal((await guard("", [])).status, 403);
  const expired = signBearerToken({ ...grant, exp: 1 }, signingSecret);
  const invalid = await authenticateR05Request(
    request({ authorization: `Bearer ${expired}` }),
    { signingSecret }
  );
  assert.equal(invalid.status, 401);
});

test("session writes require an exact Origin", async () => {
  const write = (origin) =>
    authenticateR05Request(
      new Request("https://builder.example/api/v2/sites", {
        method: "POST",
        headers: { cookie: "sid=x", origin },
      }),
      {
        signingSecret,
        resolveSessionCookie: async () => ({
          actorId: "a",
          tenantId: "t",
          roles: ["owner"],
        }),
      }
    );
  assert.equal((await write("https://other.example")).status, 403);
  assert.equal((await write("https://builder.example")).ok, true);
});

test("reservations charge once, survive a new worker and refill at the boundary", () => {
  const first = new TenantRateLimiter("t", 2, new Date(1000), 2, 1);
  assert.equal(first.reserve("t", 1000), true);
  assert.equal(first.consume("t", 2, 1000).remaining, 0);
  const { tokens, refillAt } = first.snapshot();
  const next = new TenantRateLimiter("t", tokens, refillAt, 2, 1);
  assert.equal(next.reserve("t", 1999), false);
  assert.equal(next.reserve("t", 2000), true);
  assert.throws(() => next.consume("other", 1, 2000));
  assert.throws(() => next.consume("t", -1, 2000));
  assert.throws(() => next.consume("t", NaN, 2000));
});

test("the breaker expires at the window edge across snapshots", () => {
  const first = new TenantCircuitBreaker(2, 100);
  assert.equal(first.recordFailure("t", 10), false);
  assert.equal(first.recordFailure("t", 11), true);
  const next = new TenantCircuitBreaker(2, 100, first.snapshot("t", 12));
  assert.equal(next.isOpen("t", 109), true);
  assert.equal(next.isOpen("t", 110), false);
  assert.throws(() => next.isOpen("other", 111));
  next.recordSuccess("t");
  assert.deepEqual(next.snapshot("t"), []);
});

test("replay fingerprints ignore property order but include nested values", () => {
  const first = sha256Canonical({ a: [1, 2], b: "x" });
  assert.equal(first, sha256Canonical({ b: "x", a: [1, 2] }));
  assert.notEqual(first, sha256Canonical({ b: "x", a: [2, 1] }));
});

test("dependency validation reports cycles and orders valid edges", () => {
  const edges = [{ from: "a", to: "b" }];
  assert.deepEqual(validateDagKahn(["b", "a"], edges).order, ["a", "b"]);
  edges.push({ from: "b", to: "a" });
  assert.equal(validateDagKahn(["a", "b"], edges).acyclic, false);
});

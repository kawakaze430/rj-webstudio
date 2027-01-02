import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { once } from "node:events";
import { registerHooks } from "node:module";
import { createHmac } from "node:crypto";
import { prepareRecordEdit } from "../../apps/builder/app/services/r05-edit.ts";
import { jsonValue } from "../../apps/builder/app/services/r05-state.server.ts";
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
import {
  maxMutationBytes,
  readMutation,
} from "../../apps/builder/app/services/r05-mutation.server.ts";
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
    .map((dir) =>
      readFileSync(`${root}/migrations/${dir}/migration.sql`, "utf8")
    )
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
        const command = `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS sequence`;
        assert.ok(sql.includes(command));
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
  const admins = mapAuthorizationRelationToRoles("administrators");
  assert.equal(admins.includes("owner"), false);
  assert.deepEqual(mapAuthorizationRelationToRoles("unknown"), []);
});

const signingSecret = crypto.randomUUID();
const request = (headers, path = "") =>
  new Request("https://builder.example/api/v2/sites" + path, { headers });

test("forged identity headers alone are never credentials", async () => {
  const result = await authenticateR05Request(
    request({
      "x-actor-id": "a",
      "x-actor-roles": "owner",
      "x-tenant-id": "t",
    }),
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
  const duplicate = await guard("?workspaceId=a&workspaceId=a", ["admin"]);
  assert.equal(duplicate.status, 403);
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

const mutation = (body, url = "/api/v2/sites", headers = {}) =>
  new Request("https://builder.example" + url, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      "idempotency-key": "same",
      ...headers,
    },
    body,
  });

test("mutation validation preserves the body and normalizes alias queries", async () => {
  const req = mutation('{"a":1}', "/api/v2/sites?z=2&id=1&workspaceId=t");
  const first = await readMutation(req);
  assert.deepEqual(await req.json(), { a: 1 });
  const alias = mutation('{"a":1}', "/api/v2/rj_webstudio/sites?id=1&z=2");
  assert.deepEqual(await readMutation(alias), first);
  const other = mutation('{"a":1}', "/api/v2/sites?id=2&z=2");
  assert.notDeepEqual(await readMutation(other), first);
});

test("JSON size limits count actual bytes, even without Content-Length", async () => {
  const body = '{"a":"' + "x".repeat(maxMutationBytes - 8) + '"}';
  const accepted = await readMutation(mutation(body));
  assert.equal(accepted.key, "same");
  const tooLarge = await readMutation(mutation(body.replace("x", "é")));
  assert.equal(tooLarge.status, 413);
  const declared = await readMutation(
    mutation("{}", undefined, {
      "content-length": String(maxMutationBytes + 1),
    })
  );
  assert.equal(declared.status, 413);
});

test("reject invalid bodies, client failure injection and missing keys", async () => {
  const invalid = [
    "{",
    "[]",
    "null",
    '{"simulateUpstreamFailure":true}',
    '{"simulatePoolDegraded":true}',
  ];
  for (const value of invalid) {
    assert.equal((await readMutation(mutation(value))).status, 400);
  }
  for (const key of ["", "k".repeat(201)]) {
    const req = mutation("{}", undefined, { "idempotency-key": key });
    assert.equal((await readMutation(req)).status, 400);
  }
  const text = mutation("{}", undefined, { "content-type": "text/plain" });
  assert.equal((await readMutation(text)).status, 415);
});

test("reads and bodyless deletes do not require a JSON document", async () => {
  assert.equal(await readMutation(request({})), null);
  const remove = new Request("https://builder.example/api/v2/sites?id=1", {
    method: "DELETE",
  });
  assert.deepEqual(await readMutation(remove), {
    method: "DELETE",
    query: "id=1",
    key: "",
    payload: null,
  });
});

test("state JSON rejects null and non-finite fields", () => {
  assert.throws(() => jsonValue(null), TypeError);
  assert.throws(() => jsonValue({ bad: [Infinity] }), TypeError);
  assert.deepEqual(jsonValue({ valid: [null, 1] }), { valid: [null, 1] });
});

// Node strips the types but does not resolve the Builder bundler's extensionless
// imports. Resolve only relative server files while loading the two modules.
const hooks = registerHooks({
  resolve(name, context, nextResolve) {
    if (name.startsWith("./") && name.endsWith(".server")) {
      return nextResolve(name + ".ts", context);
    }
    return nextResolve(name, context);
  },
});
const { dispatchSignedUpstream, validateUpstreamUrl } =
  await import("../../apps/builder/app/services/r05-upstream-adapter.server.ts");
const { mutationIdentity, batchRuntime } =
  await import("../../apps/builder/app/services/r05-request.server.ts");
hooks.deregister();

test("a handler cannot access a stale or absent transaction", () => {
  assert.throws(() => batchRuntime(1).db, /scope mismatch/);
  assert.throws(() => batchRuntime(7).auth.signingSecret, /scope mismatch/);
});

test("replaying an alias keeps the digest but changing a record does not", async () => {
  const digest = async (path, body) =>
    (await mutationIdentity(mutation(body, path))).requestHash;
  const original = await digest("/primary?id=1", '{"a":1,"b":2}');
  assert.match(original, /^[a-f0-9]{64}$/);
  assert.equal(original, await digest("/alias?id=1", '{"b":2,"a":1}'));
  assert.notEqual(original, await digest("/alias?id=2", '{"a":1,"b":2}'));
  assert.notEqual(original, await digest("/alias?id=1", '{"a":1,"b":3}'));
  const invalid = await mutationIdentity(mutation("["));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("cache-control"), "no-store");
});

test("no endpoint or invalid configuration cannot report live delivery", async () => {
  for (const url of [
    "https://metadata.google.internal./v1",
    "https://localhost./",
    "http://provider.example",
    "https://user:password@provider.example",
    "https://provider.example/#key",
  ]) {
    assert.equal(validateUpstreamUrl(url).ok, false);
  }
  const result = await dispatchSignedUpstream({
    tenantId: "a",
    featureId: "R05-F56",
    operation: "schedule",
    envVarName: "R05_R18_SCHEDULING_URL",
    payload: {},
    signingSecret,
    circuitBreaker: new TenantCircuitBreaker(),
    envOverride: {},
  });
  assert.equal(result.dispatched, false);
  assert.equal(result.degraded, true);
  assert.equal(result.mode, "unconfigured");
});

test("signed HTTP validates responses and refuses redirects", async (t) => {
  let deliveries = 0;
  const server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) {
      data += chunk;
    }
    const timestamp = req.headers["x-r05-timestamp"];
    const signature = createHmac("sha256", signingSecret)
      .update(timestamp + "." + data)
      .digest("hex");
    if (req.headers["x-r05-signature"] !== "sha256=" + signature) {
      res.writeHead(401).end();
      return;
    }
    if (req.url === "/redirect") {
      res.writeHead(307, { Location: "/submit" }).end();
      return;
    }
    if (req.url === "/invalid") {
      res.end("<html>gateway error</html>");
      return;
    }
    deliveries++;
    res.writeHead(202).end(data);
  });
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const circuitBreaker = new TenantCircuitBreaker();
  const send = (path) =>
    dispatchSignedUpstream({
      tenantId: "t",
      featureId: "R05-F56",
      operation: "schedule",
      envVarName: "R05_R18_SCHEDULING_URL",
      payload: { slot: "c" },
      signingSecret,
      circuitBreaker,
      allowLoopback: true,
      envOverride: { R05_R18_SCHEDULING_URL: base + path },
    });
  const live = await send("/submit");
  assert.equal(live.statusCode, 202);
  assert.equal(live.dispatched, true);
  assert.deepEqual(live.responseBody.payload, { slot: "c" });
  assert.equal((await send("/redirect")).dispatched, false);
  assert.equal((await send("/invalid")).reason, "INVALID_UPSTREAM_JSON");
  assert.equal(deliveries, 1);
  assert.equal(circuitBreaker.snapshot("t").length, 2);
});

test("edits preserve saved input and pin the loaded revision", () => {
  const row = { id: "saved", version: 7 };
  const token = { namespace: "mine", id: "old", streamSse: true };
  const draft = prepareRecordEdit("R05-F01", { ...row, payloadJson: token });
  assert.deepEqual(draft, {
    namespace: "mine",
    id: "saved",
    expectedVersion: 7,
  });
  assert.equal(token.streamSse, true);
  const input = { name: "My layout", nodes: [{ id: "card" }] };
  const canvas = { ...row, payloadJson: { input, ast: {} } };
  assert.deepEqual(prepareRecordEdit("R05-F02", canvas), {
    ...input,
    id: "saved",
    expectedVersion: 7,
  });
  const edge = { siteSlug: "mine", region: "abc", routes: {} };
  const patch = prepareRecordEdit("R05-F03", { ...row, payloadJson: edge });
  assert.deepEqual(patch, {
    siteSlug: "mine",
    region: "abc",
    deltas: [],
    id: "saved",
    expectedVersion: 7,
  });
  const cms = { sourceDocument: "original", extractedFields: [] };
  const binding = prepareRecordEdit("R05-F04", { ...row, payloadJson: cms });
  assert.equal(binding.sourceDocument, "original");
  assert.equal("extractedFields" in binding, false);
  const payload = { componentSlug: "button" };
  assert.deepEqual(prepareRecordEdit("R05-F05", { ...row, payload }), {
    ...payload,
    id: "saved",
    expectedVersion: 7,
  });
  assert.equal(prepareRecordEdit("R05-F02", row), null);
  assert.equal(prepareRecordEdit("R05-F05", { id: "saved", payload }), null);
});

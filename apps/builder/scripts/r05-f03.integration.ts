import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma, type Prisma } from "@webstudio-is/prisma-client";
import { createPrismaAuthGuardDeps } from "../app/services/r05-auth-composition.server";
import {
  authenticateR05Request,
  sha256Hex,
} from "../app/services/r05-auth-guard.server";
import * as primary from "../app/routes/api.v2.edge-ssr";
import * as alias from "../app/routes/api.v2.rj_webstudio.edge-ssr-static-publishing";
import {
  mutationIdentity,
  runR05Operation,
} from "../app/services/r05-request.server";

const database = new URL(process.env.DATABASE_URL ?? "");
if (
  database.pathname !== "/r05_ci" ||
  !["localhost", "127.0.0.1"].includes(database.hostname)
) {
  throw new Error("Run only against an isolated local r05_ci database.");
}

const tenantId = randomUUID();
const actorId = randomUUID();
const featureId = "R05-F03";
const key = randomUUID();
const apiKey = randomUUID();
const signingSecret = randomUUID();
const encryptionSecret = randomUUID();
const authFor = (db: Prisma.TransactionClient) =>
  createPrismaAuthGuardDeps({
    db,
    signingSecret,
    resolveSessionCookie: async () => null,
  });

const request = (payload: string, idempotencyKey: string = key) =>
  new Request("https://builder.example/api/v2/edge-ssr", {
    headers: {
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
      "x-api-key": apiKey,
    },
    method: "POST",
    body: payload,
  });

const execute = async (req: Request, run: () => Promise<Response>) => {
  const identity = await mutationIdentity(req);
  if (identity instanceof Response) {
    return identity;
  }
  return prisma.$transaction(async (db) => {
    const auth = authFor(db);
    const result = await authenticateR05Request(req, auth, {
      requiredRole: req.method === "DELETE" ? "admin" : "editor",
    });
    if (!result.ok) {
      return result.response;
    }
    return runR05Operation({
      db,
      auth,
      principal: result.principal,
      batch: 1,
      encryptionSecret,
      featureId,
      identity,
      run,
    });
  });
};

const sample = {
  siteSlug: "demo",
  region: "east",
  lamportClock: 1,
  vectorClock: { east: 1 },
  deltas: [{ path: "/demo", op: "upsert", html: "Hello", lamport: 1 }],
};

test("F03 authenticated API writes once and rejects reuse", async (t) => {
  t.after(async () => {
    await prisma.$transaction([
      prisma.r05Batch1AuditLedger.deleteMany({ where: { tenantId } }),
      prisma.r05CoreF03State.deleteMany({ where: { tenantId } }),
      prisma.r05IdempotencyRecord.deleteMany({ where: { tenantId } }),
      prisma.r05RateLimitBucket.deleteMany({ where: { tenantId } }),
      prisma.r05ApiKey.deleteMany({ where: { tenantId } }),
      prisma.workspace.deleteMany({ where: { id: tenantId } }),
      prisma.user.deleteMany({ where: { id: actorId } }),
    ]);
    await prisma.$disconnect();
  });
  await prisma.user.create({ data: { id: actorId } });
  await prisma.workspace.create({
    data: { id: tenantId, userId: actorId, name: "R05 CI" },
  });
  await prisma.r05ApiKey.create({
    data: {
      keyHash: sha256Hex(apiKey),
      tenantId,
      actorId,
      role: "editor",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const post = (req: Request, handler = primary.action) => {
    const args = { request: req, params: {}, context: {} };
    return execute(req, () => handler(args as Parameters<typeof handler>[0]));
  };
  const body = JSON.stringify(sample);
  const spoof = request(body);
  spoof.headers.delete("x-api-key");
  spoof.headers.set("x-tenant-id", tenantId);
  assert.equal((await post(spoof)).status, 401);
  const foreign = request(body);
  foreign.headers.set("x-tenant-id", randomUUID());
  assert.equal((await post(foreign)).status, 403);
  const wrong = JSON.stringify({ ...sample, schemaVersion: 2 });
  const invalid = await post(request(wrong));
  assert.equal(invalid.status, 400);
  const where = { tenantId_batch: { tenantId, batch: 1 } };
  await prisma.r05RateLimitBucket.update({
    where,
    data: { failures: Array.from({ length: 5 }, () => Date.now()) },
  });
  for (const stream of [false, true]) {
    const preview = { ...sample, stream };
    const response = await post(request(JSON.stringify(preview)));
    assert.equal(response.status, 503);
    assert.match(await response.text(), /degraded/i);
  }
  await prisma.r05RateLimitBucket.update({ where, data: { failures: [] } });
  const created = await post(request(body));
  assert.equal(created.status, 201);
  assert.match(created.headers.get("cache-control") ?? "", /no-store/);
  const rows = await prisma.r05CoreF03State.findMany({
    where: { tenantId },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].version, 1);
  const url = new URL(request(body).url);
  url.searchParams.set("id", rows[0].id);
  const read = new Request(url, {
    headers: { "x-api-key": apiKey },
  });
  const args = { request: read, params: {}, context: {} };
  const loaded = await execute(read, () =>
    alias.loader(args as Parameters<typeof alias.loader>[0])
  );
  assert.equal(loaded.status, 200);
  assert.ok((await loaded.text()).includes(rows[0].id));
  const replay = await post(request(body), alias.action);
  assert.equal(replay.status, 200);
  const replayBody: unknown = await replay.json();
  assert.deepEqual(replayBody, { featureId, idempotentReplay: true });
  const mismatch = await post(request("{}"));
  assert.equal(mismatch.status, 409);
  const audit = await prisma.r05Batch1AuditLedger.findMany({
    where: { tenantId, featureId },
  });
  assert.equal(audit.length, 1);
  const count = await prisma.r05CoreF03State.count({
    where: { tenantId },
  });
  assert.equal(count, 1);
  assert.equal(audit[0].actorId, actorId);
  const patch = () =>
    new Request(url, {
      method: "PUT",
      headers: { "x-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ ...sample, id: rows[0].id, expectedVersion: 1 }),
    });
  const changed = await post(patch());
  assert.equal(changed.status, 200);
  const stale = await post(patch());
  assert.equal(stale.status, 409);
  const updated = await prisma.r05CoreF03State.findFirstOrThrow({
    where: { tenantId, id: rows[0].id },
  });
  assert.equal(updated.version, 2);
  const remove = () =>
    new Request(url, { method: "DELETE", headers: { "x-api-key": apiKey } });
  assert.equal((await post(remove())).status, 403);
  await prisma.r05ApiKey.updateMany({
    where: { tenantId },
    data: { role: "admin" },
  });
  assert.equal((await post(remove())).status, 200);
  const remaining = await prisma.r05CoreF03State.count({
    where: { tenantId, deletedAt: null },
  });
  assert.equal(remaining, 0);
  const committed = await prisma.r05Batch1AuditLedger.count({
    where: { tenantId, featureId },
  });
  assert.equal(committed, 3);
  const revoked = await prisma.r05ApiKey.updateMany({
    where: { tenantId },
    data: { revokedAt: new Date() },
  });
  assert.equal(revoked.count, 1);
  assert.equal((await post(request(body))).status, 401);
});

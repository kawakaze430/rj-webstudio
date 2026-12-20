import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { prisma, type Prisma } from "@webstudio-is/prisma-client";
import { createPrismaAuthGuardDeps } from "../app/services/r05-auth-composition.server";
import {
  authenticateR05Request,
  sha256Hex,
} from "../app/services/r05-auth-guard.server";
import { getBatch1RuntimeDeps } from "../app/services/r05-batch1/runtime-composition.server";
import { PrismaR05Batch1Repository } from "../app/services/r05-batch1/prisma-repositories.server";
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
const featureId = "R05-F01";
const model = "r05CoreF01State";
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

const request = (payload: string, idempotencyKey = key) =>
  new Request("https://builder.example/api/v2/w3c-tokens", {
    headers: {
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
      "x-api-key": apiKey,
    },
    method: "POST",
    body: payload,
  });

const state = {
  tenantId,
  id: randomUUID(),
  status: "READY",
  idempotencyKey: key,
  payloadJson: { value: 1 },
  extraMetaJson: { stable: true },
  auditChecksum: sha256Hex("initial"),
  degraded: false,
};

const execute = async (req: Request, run: () => Promise<Response>) => {
  const identity = await mutationIdentity(req);
  if (identity instanceof Response) {
    return identity;
  }
  return prisma.$transaction(async (db) => {
    const auth = authFor(db);
    const result = await authenticateR05Request(req, auth, {
      requiredRole: "editor",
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

test("PostgreSQL membership, request atomicity and replay across clients", async (t) => {
  t.after(async () => {
    await prisma.$transaction([
      prisma.r05Batch1AuditLedger.deleteMany({ where: { tenantId } }),
      prisma.r05CoreF01State.deleteMany({ where: { tenantId } }),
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
  const credential = await prisma.r05ApiKey.create({
    data: {
      keyHash: sha256Hex(apiKey),
      tenantId,
      actorId,
      role: "editor",
      expiresAt: new Date(Date.now() + 60_000),
    },
  });
  const write = async () => {
    const deps = getBatch1RuntimeDeps();
    await deps.repository.createRecord(model, state);
    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      featureId,
      tenantId,
      actorId,
      costUnits: 1,
      action: "create",
      prevChecksum: "GENESIS",
      auditChecksum: state.auditChecksum,
    });
    return Response.json({ id: state.id }, { status: 201 });
  };
  const invalid = await execute(request("{"), write);
  assert.equal(invalid.status, 400);
  const conflict = await execute(request("{}"), async () => {
    await write();
    return Response.json({ error: "conflict" }, { status: 409 });
  });
  assert.equal(conflict.status, 409);
  assert.equal(await prisma.r05CoreF01State.count({ where: { tenantId } }), 0);
  assert.equal(await prisma.r05Batch1AuditLedger.count({ where: { tenantId } }), 0);
  const responses = await Promise.all([
    execute(request('{"a":1,"b":2}'), write),
    execute(request('{"b":2,"a":1}'), write),
  ]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 201]);
  assert.equal((await execute(request('{"a":2}'), write)).status, 409);
  assert.equal(await prisma.r05Batch1AuditLedger.count({ where: { tenantId } }), 1);

  const change = (status: string) =>
    prisma.$transaction((db) =>
      new PrismaR05Batch1Repository(db).updateOptimistic(model, {
        ...state,
        extraMetaJson: undefined,
        expectedVersion: 1,
        status,
      })
    );
  const updates = await Promise.all([change("A"), change("B")]);
  assert.equal(updates.filter((r) => r.updated).length, 1);
  assert.equal(updates.find((r) => !r.updated)?.reason, "CONFLICT");
  await prisma.$transaction(async (db) => {
    const repo = new PrismaR05Batch1Repository(db);
    const active = await repo.findById(model, tenantId, state.id);
    assert.equal(active?.version, 2);
    assert.deepEqual(active?.extraMetaJson, { stable: true });
    assert.equal(await repo.findById(model, "other", state.id), null);
    assert.equal(await repo.softDelete(model, "other", state.id), false);
    assert.equal(await repo.softDelete(model, tenantId, state.id), true);
    assert.equal(await repo.findByIdempotencyKey(model, tenantId, key), null);
    assert.deepEqual(await repo.listActive(model, tenantId), []);
  });
  assert.equal((await change("RESURRECT")).updated, false);
  const replay = await execute(request('{"a":1,"b":2}'), write);
  assert.equal(replay.status, 200);
  assert.deepEqual(await replay.json(), { featureId, idempotentReplay: true });

  const keyWhere = { id: credential.id };
  await prisma.r05ApiKey.update({
    where: keyWhere,
    data: { revokedAt: new Date() },
  });
  assert.equal((await execute(request("{}"), write)).status, 401);
  await prisma.r05ApiKey.update({
    where: keyWhere,
    data: { revokedAt: null, expiresAt: new Date(0) },
  });
  assert.equal((await execute(request("{}"), write)).status, 401);
});

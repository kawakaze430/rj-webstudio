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
import { PrismaR05Batch2Repository } from "../app/services/r05-batch2/prisma-repositories.server";
import { PrismaR05Batch3Repository } from "../app/services/r05-batch3/prisma-repositories.server";
import { PrismaR05Batch4Repository } from "../app/services/r05-batch4/prisma-repositories.server";
import { PrismaR05Batch5Repository } from "../app/services/r05-batch5/prisma-repositories.server";
import { PrismaR05Batch6Repository } from "../app/services/r05-batch6/prisma-repositories.server";
import { PrismaR05Batch7Repository } from "../app/services/r05-batch7/prisma-repositories.server";
import { PrismaR05Batch8Repository } from "../app/services/r05-batch8/prisma-repositories.server";
import { PrismaR05Batch9Repository } from "../app/services/r05-batch9/prisma-repositories.server";
import { PrismaR05Batch10Repository } from "../app/services/r05-batch10/prisma-repositories.server";
import { PrismaR05Batch11Repository } from "../app/services/r05-batch11/prisma-repositories.server";
import { PrismaR05Batch12Repository } from "../app/services/r05-batch12/prisma-repositories.server";
import { PrismaR05Batch13Repository } from "../app/services/r05-batch13/prisma-repositories.server";
import { PrismaR05Batch14Repository } from "../app/services/r05-batch14/prisma-repositories.server";
import { PrismaR05Batch15Repository } from "../app/services/r05-batch15/prisma-repositories.server";
import { PrismaR05Batch16Repository } from "../app/services/r05-batch16/prisma-repositories.server";
import type { R05StateRepository } from "../app/services/r05-state.server";
import { getBatch7RuntimeDeps } from "../app/services/r05-batch7/runtime-composition.server";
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

const request = (payload: string, idempotencyKey: string = key) =>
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

const execute = async (
  req: Request,
  run: () => Promise<Response>,
  batch: 1 | 7 = 1
) => {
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
      batch,
      encryptionSecret,
      featureId: batch === 1 ? featureId : "R05-F31",
      identity,
      run,
    });
  });
};

// Roll back each batch, including its tombstones. Only the sentinel is an
// expected rejection. A failed query or assertion must fail the test.
const checkRepository = async <Key extends string>(
  create: (db: Prisma.TransactionClient) => R05StateRepository<Key>,
  keys: readonly NoInfer<Key>[]
) => {
  const rollback = new Error("Finish the isolated CRUD check");
  await assert.rejects(
    prisma.$transaction(
      async (db) => {
        const repository = create(db);
        for (const name of keys) {
          const record = await repository.createRecord(name, state);
          assert.equal(record.version, 1, name);
          const match = await repository.findByIdempotencyKey(
            name,
            tenantId,
            key
          );
          assert.equal(match?.id, state.id, name);
          const hidden = await repository.findById(name, "other", state.id);
          assert.equal(hidden, null, name);
          assert.deepEqual(await repository.listActive(name, "other"), []);
          const denied = await repository.updateOptimistic(name, {
            ...state,
            tenantId: "other",
            expectedVersion: 1,
          });
          assert.equal(denied.updated, false, name);
          const update = await repository.updateOptimistic(name, {
            ...state,
            expectedVersion: 1,
            degraded: true,
          });
          assert.ok(update.updated, name);
          assert.equal(update.record.version, 2, name);
          assert.equal(update.record.degraded, true, name);
          const remove = (id: string) => {
            return repository.softDelete(name, id, state.id);
          };
          assert.equal(await remove("other"), false, name);
          assert.equal(await remove(tenantId), true, name);
          assert.deepEqual(await repository.listActive(name, tenantId), []);
        }
        throw rollback;
      },
      { timeout: 15_000 }
    ),
    (error) => error === rollback
  );
};

test("all 80 state models isolate reads and writes", async () => {
  const batch1 = [
    "r05CoreF01State",
    "r05CoreF02State",
    "r05CoreF03State",
    "r05CoreF04State",
    "r05CoreF05State",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch1Repository(db), batch1);
  const batch2 = [
    "r05CoreF06State",
    "r05CoreF07State",
    "r05CoreF08State",
    "r05ReliabilityIncidentsF09",
    "r05AiRoutingTracesF10",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch2Repository(db), batch2);
  const batch3 = [
    "r05TelemetrySloWindowsF11",
    "r05McpToolInvocationsF12",
    "r05CloudEventsOutboxF13",
    "r05SearchSyncCheckpointsF14",
    "r05CiQualitySnapshotsF15",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch3Repository(db), batch3);
  const batch4 = [
    "r05ApiKeyGrantsF16",
    "r05StoragePartitionCatalogF17",
    "r05SecurityAuditLedgerF18",
    "r05OnboardingProgressF19",
    "r05BillingEntitlementsF20",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch4Repository(db), batch4);
  const batch5 = [
    "r05PerfBenchmarkRunsF21",
    "r05CollabCrdtSnapshotsF22",
    "r05ReportSchedulesF23",
    "r05DocumentExportJobsF24",
    "r05ExperimentAssignmentsF25",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch5Repository(db), batch5);
  const batch6 = [
    "r05CommsDeliveryLogF26",
    "r05EnterpriseScimSyncF27",
    "r05GraphSyncEntitiesF28",
    "r05AudioMediaSessionsF29",
    "r05OcrExtractionJobsF30",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch6Repository(db), batch6);
  const batch7 = [
    "r05DeploymentReleaseMetaF31",
    "r05InstalledExtensionsF32",
    "r05I18nOverrideBundlesF33",
    "r05MobileSyncCursorsF34",
    "r05AutonomousAgentRunsF35",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch7Repository(db), batch7);
  const batch8 = [
    "r05RegionalShardDirectoryF36",
    "r05EcosystemFederationLinksF37",
    "r05WebWorkspaceSessionsF38",
    "r05DesktopSyncStateF39",
    "r05PlatformIntegrationBindingsF40",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch8Repository(db), batch8);
  const batch9 = [
    "r05ContainerQueriesF41",
    "r05AnchorPopoversF42",
    "r05ScrollAnimationsF43",
    "r05DtcgThemesF44",
    "r05FigmaTailwindSyncF45",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch9Repository(db), batch9);
  const batch10 = [
    "r05EdgeEsiFragmentsF46",
    "r05GeoEdgeRoutingF47",
    "r05CwvCarbonGatesF48",
    "r05LocaleMatrixF49",
    "r05LogicalRtlCssF50",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch10Repository(db), batch10);
  const batch11 = [
    "r05CrdtBranchesF51",
    "r05RebacGovernanceF52",
    "r05CodeIslandSlotsF53",
    "r05EdgeExperimentsF54",
    "r05ArtDirectedMediaF55",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch11Repository(db), batch11);
  const batch12 = [
    "r05SchedulingBlocksF56",
    "r05NativeFormsF57",
    "r05JsonLdGraphsF58",
    "r05GeoMarkdownTwinsF59",
    "r05WcagAuditorF60",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch12Repository(db), batch12);
  const batch13 = [
    "r05SubgridMasonryF61",
    "r05FederatedCmsF62",
    "r05PseoMatrixF63",
    "r05HeadlessCommerceF64",
    "r05CampaignMicrositeF65",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch13Repository(db), batch13);
  const batch14 = [
    "r05PrintPdfF66",
    "r05HeatmapOverlayF67",
    "r05SovereignExportF68",
    "r05WebglRiveCanvasF69",
    "r05DesignSystemSyncF70",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch14Repository(db), batch14);
  const batch15 = [
    "r05RedirectManagerF71",
    "r05VisualDiffGateF72",
    "r05VisualMcpServerF73",
    "r05WhiteLabelAgencyF74",
    "r05EncryptedPreviewF75",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch15Repository(db), batch15);
  const batch16 = [
    "r05LegacyImporterV2F76",
    "r05EdgePersonalizationF77",
    "r05BrandEvolutionF78",
    "r05OpenWeightAiStrategyF79",
    "r05AutonomousNlExecF80",
  ] as const;
  await checkRepository((db) => new PrismaR05Batch16Repository(db), batch16);
});

test("PostgreSQL membership, atomicity and replay", async (t) => {
  t.after(async () => {
    await prisma.$transaction([
      prisma.r05Batch7AuditLedger.deleteMany({ where: { tenantId } }),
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
  const countAfterRollback = await prisma.r05CoreF01State.count({
    where: { tenantId },
  });
  assert.equal(countAfterRollback, 0);
  const auditCount = () =>
    prisma.r05Batch1AuditLedger.count({ where: { tenantId } });
  assert.equal(await auditCount(), 0);
  const responses = await Promise.all([
    execute(request('{"a":1,"b":2}'), write),
    execute(request('{"b":2,"a":1}'), write),
  ]);
  const statuses = responses.map((response) => response.status);
  assert.deepEqual(statuses.sort(), [200, 201]);
  const mismatch = await execute(request('{"a":2}'), write);
  assert.equal(mismatch.status, 409);
  assert.equal(await auditCount(), 1);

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
    const removed = await repo.findByIdempotencyKey(model, tenantId, key);
    assert.equal(removed, null);
    assert.deepEqual(await repo.listActive(model, tenantId), []);
  });
  assert.equal((await change("RESURRECT")).updated, false);
  const replay = await execute(request('{"a":1,"b":2}'), write);
  assert.equal(replay.status, 200);
  const replayBody = await replay.json();
  assert.deepEqual(replayBody, { featureId, idempotentReplay: true });

  // Separate transactions must extend the same chain even when PostgreSQL
  // timestamps coincide. Force a tie before querying with the repository.
  const append = async () => {
    const repo = getBatch7RuntimeDeps().repository;
    await repo.appendAuditLedger({
      tenantId,
      actorId,
      featureId: "R05-F31",
      action: "publish",
      costUnits: 1,
      payloadDigest: sha256Hex(randomUUID()),
    });
    return new Response(null, { status: 204 });
  };
  const ledger = await Promise.all([
    execute(request("{}", randomUUID()), append, 7),
    execute(request("{}", randomUUID()), append, 7),
  ]);
  assert.deepEqual(
    ledger.map((r) => r.status),
    [204, 204]
  );
  await prisma.r05Batch7AuditLedger.updateMany({
    where: { tenantId },
    data: { createdAt: new Date(0) },
  });
  const repository = new PrismaR05Batch7Repository(prisma);
  const entries = await repository.listLedgerEntries(tenantId);
  assert.equal(entries.length, 2);
  assert.equal(entries[1].prevChecksum, "GENESIS");
  assert.equal(entries[0].prevChecksum, entries[1].auditChecksum);

  const fail = async () => {
    getBatch7RuntimeDeps().circuitBreaker.recordFailure(tenantId);
    return new Response(null, { status: 503 });
  };
  for (let attempt = 0; attempt < 5; attempt++) {
    const failed = await execute(request("{}", randomUUID()), fail, 7);
    assert.equal(failed.status, 503);
  }
  const observed = await execute(
    request("{}", randomUUID()),
    async () => {
      const breaker = getBatch7RuntimeDeps().circuitBreaker;
      assert.equal(breaker.isOpen(tenantId), true);
      const foreignBreaker = () => getBatch1RuntimeDeps().circuitBreaker;
      assert.throws(foreignBreaker, /scope/);
      return new Response(null, { status: 204 });
    },
    7
  );
  assert.equal(observed.status, 204);
  const bucket = { tenantId_batch: { tenantId, batch: 7 } };
  await prisma.r05RateLimitBucket.update({
    where: bucket,
    data: { tokens: 0, refillAt: new Date(Date.now() + 30_000) },
  });
  const denied = await execute(request("{}", randomUUID()), append, 7);
  assert.equal(denied.status, 429);
  const count = await prisma.r05Batch7AuditLedger.count({
    where: { tenantId },
  });
  assert.equal(count, 2);
  const other = await execute(request('{"a":1,"b":2}'), write);
  assert.equal(other.status, 200);

  await prisma.workspace.update({
    where: { id: tenantId },
    data: { isDeleted: true },
  });
  const deleted = await execute(request("{}"), write);
  assert.equal(deleted.status, 403);
  await prisma.workspace.update({
    where: { id: tenantId },
    data: { isDeleted: false },
  });
  const keyWhere = { id: credential.id };
  await prisma.r05ApiKey.update({
    where: keyWhere,
    data: { revokedAt: new Date() },
  });
  const revoked = await execute(request("{}"), write);
  assert.equal(revoked.status, 401);
  await prisma.r05ApiKey.update({
    where: keyWhere,
    data: { revokedAt: null, expiresAt: new Date(0) },
  });
  const expired = await execute(request("{}"), write);
  assert.equal(expired.status, 401);
});

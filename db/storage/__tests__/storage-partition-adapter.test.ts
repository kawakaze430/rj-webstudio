import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CORE_UNIQUE_CONTRACT_VERSION,
  STORAGE_PARTITION_ENTITY,
  STORAGE_PARTITION_EVENT_TYPE,
  STORAGE_PARTITION_P95_SLA_MS,
  STORAGE_PARTITION_ROUTE,
  buildPitrRecoveryPlan,
  computeTenantHashBucket,
  createBackupSnapshot,
  createStoragePartitionAdapter,
  handleStoragePartitionAction,
  handleStoragePartitionLoader,
  resolveStoragePartition,
  validateCoreUniqueStorageRequest,
  verifyBackupChecksum,
} from "../index";
import type {
  AdapterSuccessResponse,
  CatalogLookupSuccess,
  StorageCatalogEntry,
  StorageCloudEvent,
} from "../index";

const buildValidPayload = (
  overrides: Record<string, unknown> = {}
): Record<string, unknown> => {
  return {
    contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
    operation: "partition_plan",
    tenantId: "tenant_alpha",
    actorId: "actor_alpha_admin",
    tableName: "project_assets",
    timestampIso: "2026-12-18T01:10:00.000Z",
    shardCount: 16,
    retentionDays: 30,
    backupMode: "full",
    idempotencyKey: "idem_key_alpha_001",
    ...overrides,
  };
};

describe("R05-F17 Postgres/Object-Store Partitioning & Backup Adapter", () => {
  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts a valid Core-Unique request with defaults", () => {
      const result = validateCoreUniqueStorageRequest(buildValidPayload());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.contractVersion).toBe(CORE_UNIQUE_CONTRACT_VERSION);
        expect(result.value.granularity).toBe("monthly");
        expect(result.value.objectStoreProvider).toBe("s3");
        expect(result.value.bucketName).toBe("rj-webstudio-storage");
      }
    });

    it("rejects mismatched contractVersion, invalid tableName, and out-of-range shardCount/retentionDays", () => {
      const result = validateCoreUniqueStorageRequest(
        buildValidPayload({
          contractVersion: "internal.core.v2",
          tableName: "DROP TABLE users;--",
          shardCount: 0,
          retentionDays: 9999,
          backupMode: "invalid_mode",
          idempotencyKey: "short",
          timestampIso: "not-a-timestamp",
        })
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.status).toBe(400);
        expect(result.code).toBe("VALIDATION_ERROR");
        expect(result.errors.length).toBeGreaterThanOrEqual(7);
      }
    });
  });

  describe("Deterministic tenant-hash + time-range partitioning & DDL generation", () => {
    it("computes deterministic sha256(tenantId) % shardCount and monthly partition DDL + S3 prefix", () => {
      const planA = resolveStoragePartition({
        tenantId: "tenant_alpha",
        tableName: "project_assets",
        timestampIso: "2026-12-18T01:10:00.000Z",
        shardCount: 16,
        retentionDays: 30,
        granularity: "monthly",
        objectStoreProvider: "s3",
        bucketName: "atelier-prod-storage",
      });

      const planB = resolveStoragePartition({
        tenantId: "tenant_alpha",
        tableName: "project_assets",
        timestampIso: "2026-12-18T01:10:00.000Z",
        shardCount: 16,
        retentionDays: 30,
        granularity: "monthly",
        objectStoreProvider: "s3",
        bucketName: "atelier-prod-storage",
      });

      const expectedHash = computeTenantHashBucket("tenant_alpha", 16);
      expect(planA).toEqual(planB);
      expect(planA.hashBucket).toBe(expectedHash.hashBucket);
      expect(planA.hashBucket).toBeGreaterThanOrEqual(0);
      expect(planA.hashBucket).toBeLessThan(16);
      expect(planA.partitionKey).toBe(
        `project_assets_p${expectedHash.hashBucket}_2026_12`
      );
      expect(planA.objectStorePrefix).toBe(
        `s3://atelier-prod-storage/tenant-shard-${expectedHash.hashBucket}/2026/12/`
      );
      expect(planA.rangeStartIso).toBe("2026-12-01T00:00:00.000Z");
      expect(planA.rangeEndIso).toBe("2027-01-01T00:00:00.000Z");
      expect(planA.postgresDdl).toHaveLength(3);
      expect(planA.postgresDdl[0]).toContain(
        `MODULUS 16, REMAINDER ${expectedHash.hashBucket}`
      );
      expect(planA.postgresDdl[1]).toContain(
        `PARTITION OF "project_assets_p${expectedHash.hashBucket}"`
      );
    });

    it("supports daily granularity and GCS object-store prefix routing", () => {
      const plan = resolveStoragePartition({
        tenantId: "tenant_beta",
        tableName: "audit_events",
        timestampIso: "2026-12-18T09:30:00.000Z",
        shardCount: 8,
        retentionDays: 14,
        granularity: "daily",
        objectStoreProvider: "gcs",
        bucketName: "atelier-gcs-archive",
      });

      expect(plan.partitionKey).toBe(
        `audit_events_p${plan.hashBucket}_2026_12_18`
      );
      expect(plan.objectStorePrefix).toBe(
        `gs://atelier-gcs-archive/tenant-shard-${plan.hashBucket}/2026/12/18/`
      );
      expect(plan.rangeStartIso).toBe("2026-12-18T00:00:00.000Z");
      expect(plan.rangeEndIso).toBe("2026-12-19T00:00:00.000Z");
    });
  });

  describe("Backup snapshot checksum verification & PITR window validation", () => {
    it("creates a backup snapshot with WAL/PITR metadata, verifies valid checksum, and detects tampering", () => {
      const plan = resolveStoragePartition({
        tenantId: "tenant_alpha",
        tableName: "project_assets",
        timestampIso: "2026-12-18T01:10:00.000Z",
        shardCount: 16,
        retentionDays: 30,
      });

      const snapshot = createBackupSnapshot({
        partitionPlan: plan,
        actorId: "actor_alpha_admin",
        backupMode: "incremental",
        timestampIso: "2026-12-18T01:10:00.000Z",
        snapshotPayload: "row-batch-payload-v1",
      });

      expect(snapshot.entity).toBe(STORAGE_PARTITION_ENTITY);
      expect(snapshot.checksumSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(snapshot.walLsnStart).toMatch(/^[A-F0-9]+\/[A-F0-9]{8}$/);
      expect(snapshot.walLsnEnd).toMatch(/^[A-F0-9]+\/[A-F0-9]{8}$/);
      expect(snapshot.status).toBe("completed");

      const validCheck = verifyBackupChecksum(
        snapshot,
        snapshot.checksumSha256
      );
      expect(validCheck.valid).toBe(true);
      expect(validCheck.pitrWindowValid).toBe(true);
      expect(validCheck.reason).toBeNull();

      const tamperedCheck = verifyBackupChecksum(
        snapshot,
        snapshot.checksumSha256,
        "corrupted-payload"
      );
      expect(tamperedCheck.valid).toBe(false);
      expect(tamperedCheck.reason).toBe("CHECKSUM_MISMATCH");
    });

    it("builds a valid PITR recovery plan within window and rejects out-of-window targets", () => {
      const adapter = createStoragePartitionAdapter({
        rebacGrants: [
          {
            actorId: "actor_alpha_admin",
            tenantIds: ["tenant_alpha"],
            role: "storage_admin",
          },
        ],
      });

      const snapRes = adapter.execute(
        buildValidPayload({
          operation: "backup_snapshot",
          backupMode: "wal_archive",
          idempotencyKey: "idem_snap_pitr_001",
          snapshotPayload: "wal-segment-data-01",
        })
      );
      expect(snapRes.ok).toBe(true);
      const snapshotId = (snapRes as AdapterSuccessResponse).snapshot
        ?.snapshotId;
      expect(snapshotId).toBeDefined();

      const pitrOk = adapter.execute(
        buildValidPayload({
          operation: "pitr_plan",
          backupMode: "wal_archive",
          snapshotId,
          pitrTargetIso: "2026-12-10T12:00:00.000Z",
          idempotencyKey: "idem_pitr_ok_001",
        })
      );
      expect(pitrOk.ok).toBe(true);
      if (pitrOk.ok) {
        expect(pitrOk.pitrPlan?.pitrWindowValid).toBe(true);
        expect(pitrOk.pitrPlan?.steps.length).toBe(4);
      }

      const pitrOutOfRange = adapter.execute(
        buildValidPayload({
          operation: "pitr_plan",
          backupMode: "wal_archive",
          snapshotId,
          pitrTargetIso: "2025-01-01T00:00:00.000Z",
          idempotencyKey: "idem_pitr_bad_001",
        })
      );
      expect(pitrOutOfRange.ok).toBe(false);
      if (!pitrOutOfRange.ok) {
        expect(pitrOutOfRange.status).toBe(422);
        expect(pitrOutOfRange.code).toBe("PITR_WINDOW_OUT_OF_RANGE");
      }

      const directPlan = buildPitrRecoveryPlan(
        (snapRes as AdapterSuccessResponse).snapshot!,
        "2026-12-15T00:00:00.000Z"
      );
      expect(directPlan.pitrWindowValid).toBe(true);
      expect(directPlan.walArchivePrefix).toContain("/wal/");
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies unauthorized actors and cross-tenant IDOR access with 403 TENANT_ACCESS_DENIED", () => {
      const adapter = createStoragePartitionAdapter({
        rebacGrants: [
          {
            actorId: "actor_alpha_admin",
            tenantIds: ["tenant_alpha"],
            role: "storage_admin",
          },
          {
            actorId: "actor_beta_admin",
            tenantIds: ["tenant_beta"],
            role: "storage_admin",
          },
        ],
      });

      const alphaSnap = adapter.execute(
        buildValidPayload({
          operation: "backup_snapshot",
          idempotencyKey: "idem_alpha_snap_100",
        })
      );
      expect(alphaSnap.ok).toBe(true);
      const alphaSnapshotId = (alphaSnap as AdapterSuccessResponse).snapshot!
        .snapshotId;

      // Unauthorized actor trying to operate on tenant_alpha
      const unauthExec = adapter.execute(
        buildValidPayload({
          actorId: "actor_intruder",
          idempotencyKey: "idem_intruder_001",
        })
      );
      expect(unauthExec.ok).toBe(false);
      if (!unauthExec.ok) {
        expect(unauthExec.status).toBe(403);
        expect(unauthExec.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Actor from tenant_beta attempting IDOR verify on tenant_alpha's snapshot
      const idorVerify = adapter.execute(
        buildValidPayload({
          operation: "backup_verify",
          tenantId: "tenant_beta",
          actorId: "actor_beta_admin",
          snapshotId: alphaSnapshotId,
          idempotencyKey: "idem_beta_idor_001",
        })
      );
      expect(idorVerify.ok).toBe(false);
      if (!idorVerify.ok) {
        expect(idorVerify.status).toBe(403);
        expect(idorVerify.code).toBe("TENANT_ACCESS_DENIED");
      }

      // Actor from tenant_beta attempting IDOR catalog lookup on tenant_alpha's snapshot
      const idorLookup = adapter.lookupCatalog({
        tenantId: "tenant_beta",
        actorId: "actor_beta_admin",
        snapshotId: alphaSnapshotId,
      });
      expect(idorLookup.ok).toBe(false);
      if (!idorLookup.ok) {
        expect(idorLookup.status).toBe(403);
        expect(idorLookup.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical requests with status 200 and rejects divergent payloads with 409 IDEMPOTENCY_CONFLICT", () => {
      const adapter = createStoragePartitionAdapter({
        rebacGrants: [
          {
            actorId: "actor_alpha_admin",
            tenantIds: ["tenant_alpha"],
            role: "storage_admin",
          },
        ],
      });

      const payload = buildValidPayload({
        operation: "backup_snapshot",
        idempotencyKey: "idem_replay_test_001",
      });

      const first = adapter.execute(payload);
      expect(first.ok).toBe(true);
      if (first.ok) {
        expect(first.status).toBe(201);
        expect(first.replayed).toBe(false);
      }

      const replay = adapter.execute(payload);
      expect(replay.ok).toBe(true);
      if (replay.ok) {
        expect(replay.status).toBe(200);
        expect(replay.replayed).toBe(true);
        expect(replay.snapshot?.snapshotId).toBe(
          (first as AdapterSuccessResponse).snapshot?.snapshotId
        );
      }

      // No duplicate event emitted on replay
      expect(adapter.getEmittedEvents()).toHaveLength(1);

      const conflict = adapter.execute(
        buildValidPayload({
          operation: "backup_snapshot",
          retentionDays: 90,
          idempotencyKey: "idem_replay_test_001",
        })
      );
      expect(conflict.ok).toBe(false);
      if (!conflict.ok) {
        expect(conflict.status).toBe(409);
        expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("falls back to local partition routing + queued manifest when control plane is unavailable and emits CloudEvent", () => {
      const capturedEvents: StorageCloudEvent[] = [];
      const adapter = createStoragePartitionAdapter({
        rebacGrants: [
          {
            actorId: "actor_alpha_admin",
            tenantIds: ["tenant_alpha"],
            role: "storage_admin",
          },
        ],
        onEvent: (evt) => {
          capturedEvents.push(evt);
        },
      });

      adapter.setControlPlaneAvailable(false);

      const res = adapter.execute(
        buildValidPayload({
          operation: "backup_snapshot",
          idempotencyKey: "idem_degraded_drill_001",
        })
      );

      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.degraded).toBe(true);
        expect(res.fallbackReason).toBe(
          "OBJECT_STORE_CONTROL_PLANE_UNAVAILABLE"
        );
        expect(res.partitionPlan.objectStorePrefix).toMatch(
          /^local-spool:\/\//
        );
        expect(res.snapshot?.status).toBe("queued_local_manifest");
        expect(res.snapshot?.objectKey).toMatch(/\.manifest\.json$/);
        expect(res.event?.type).toBe(STORAGE_PARTITION_EVENT_TYPE);
        expect(res.event?.source).toBe(STORAGE_PARTITION_ROUTE);
        expect(res.event?.data.degraded).toBe(true);
        expect(res.event?.data.fallbackReason).toBe(
          "OBJECT_STORE_CONTROL_PLANE_UNAVAILABLE"
        );
      }

      expect(capturedEvents).toHaveLength(1);
      expect(capturedEvents[0]?.type).toBe(STORAGE_PARTITION_EVENT_TYPE);
    });
  });

  describe("SLA < 90ms P95 indexed read/lookup benchmark at scale", () => {
    it("achieves P95 indexed catalog lookup well below 90ms across 5,000 seeded catalog records", () => {
      const adapter = createStoragePartitionAdapter();
      const targetTenant = "tenant_bench_0042";
      const targetActor = "actor_bench_reader";
      adapter.grantTenantAccess(targetActor, targetTenant);

      const totalRecords = 5000;
      const targetKeys: string[] = [];

      for (let i = 0; i < totalRecords; i += 1) {
        const tenantId =
          i % 50 === 0
            ? targetTenant
            : `tenant_bench_${String(i % 100).padStart(4, "0")}`;
        const month = (i % 12) + 1;
        const year = 2020 + Math.floor(i / 600);
        const mm = month < 10 ? `0${month}` : String(month);
        const partitionKey = `assets_p${i % 16}_${year}_${mm}_s${i}`;
        const plan = resolveStoragePartition({
          tenantId,
          tableName: "assets",
          timestampIso: `${year}-${mm}-15T00:00:00.000Z`,
          shardCount: 16,
          retentionDays: 30,
        });
        const entry: StorageCatalogEntry = {
          catalogId: `cat_bench_${i}`,
          entity: STORAGE_PARTITION_ENTITY,
          tenantId,
          actorId: targetActor,
          tableName: "assets",
          partitionKey,
          hashBucket: plan.hashBucket,
          objectStorePrefix: plan.objectStorePrefix,
          backupMode: "incremental",
          retentionDays: 30,
          retentionExpiresAtIso: plan.retentionExpiresAtIso,
          partitionPlan: { ...plan, partitionKey },
          latestSnapshot: null,
          degraded: false,
          fallbackReason: null,
          createdAtIso: "2026-12-18T00:00:00.000Z",
          updatedAtIso: "2026-12-18T00:00:00.000Z",
        };
        adapter.seedCatalogEntry(entry);
        if (tenantId === targetTenant) {
          targetKeys.push(partitionKey);
        }
      }

      expect(adapter.getCatalogSize()).toBe(totalRecords);
      expect(targetKeys.length).toBeGreaterThanOrEqual(100);

      const durationsMs: number[] = [];
      for (let run = 0; run < 500; run += 1) {
        const key = targetKeys[run % targetKeys.length]!;
        const start = performance.now();
        const lookup = adapter.lookupCatalog({
          tenantId: targetTenant,
          actorId: targetActor,
          partitionKey: key,
        });
        const elapsed = performance.now() - start;
        durationsMs.push(elapsed);
        expect(lookup.ok).toBe(true);
        if (lookup.ok) {
          expect(lookup.count).toBe(1);
        }
      }

      durationsMs.sort((a, b) => a - b);
      const p95Index = Math.min(
        durationsMs.length - 1,
        Math.ceil(durationsMs.length * 0.95) - 1
      );
      const p95Ms = durationsMs[p95Index]!;
      expect(p95Ms).toBeLessThan(STORAGE_PARTITION_P95_SLA_MS);
    });
  });

  describe("Remix loader/action HTTP route contract", () => {
    it("handles POST action and GET loader with strict headers, validation, and ReBAC enforcement", async () => {
      const adapter = createStoragePartitionAdapter({
        rebacGrants: [
          {
            actorId: "actor_route_admin",
            tenantIds: ["tenant_route"],
            role: "storage_admin",
          },
        ],
      });

      const postRequest = new Request(
        `https://studio.local${STORAGE_PARTITION_ROUTE}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(
            buildValidPayload({
              operation: "backup_snapshot",
              tenantId: "tenant_route",
              actorId: "actor_route_admin",
              idempotencyKey: "idem_route_post_001",
            })
          ),
        }
      );

      const postResponse = await handleStoragePartitionAction(
        postRequest,
        adapter
      );
      expect(postResponse.status).toBe(201);
      expect(postResponse.headers.get("X-Core-Contract")).toBe(
        CORE_UNIQUE_CONTRACT_VERSION
      );
      expect(postResponse.headers.get("X-Storage-Entity")).toBe(
        STORAGE_PARTITION_ENTITY
      );
      const postBody = (await postResponse.json()) as AdapterSuccessResponse;
      expect(postBody.ok).toBe(true);
      expect(postBody.snapshot?.snapshotId).toBeDefined();

      const getRequest = new Request(
        `https://studio.local${STORAGE_PARTITION_ROUTE}?tenantId=tenant_route&actorId=actor_route_admin&partitionKey=${encodeURIComponent(postBody.partitionPlan.partitionKey)}`,
        { method: "GET" }
      );

      const getResponse = await handleStoragePartitionLoader(
        getRequest,
        adapter
      );
      expect(getResponse.status).toBe(200);
      const getBody = (await getResponse.json()) as CatalogLookupSuccess;
      expect(getBody.ok).toBe(true);
      expect(getBody.count).toBe(1);
      expect(getBody.items[0]?.partitionKey).toBe(
        postBody.partitionPlan.partitionKey
      );

      const forbiddenGet = new Request(
        `https://studio.local${STORAGE_PARTITION_ROUTE}?tenantId=tenant_route&actorId=unauthorized_user`,
        { method: "GET" }
      );
      const forbiddenResponse = await handleStoragePartitionLoader(
        forbiddenGet,
        adapter
      );
      expect(forbiddenResponse.status).toBe(403);

      const invalidMethodPost = new Request(
        `https://studio.local${STORAGE_PARTITION_ROUTE}`,
        { method: "DELETE" }
      );
      const methodNotAllowedResponse = await handleStoragePartitionAction(
        invalidMethodPost,
        adapter
      );
      expect(methodNotAllowedResponse.status).toBe(405);
    });
  });
});

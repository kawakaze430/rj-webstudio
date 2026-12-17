import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { verifyTransitionChain } from "../checksum-state-machine";
import {
  FileBackedStateRepository,
  InMemoryStateRepository,
} from "../state-repository";
import { W3cDesignTokenSystemService } from "../w3c_design_token_system_service";
import type { StateRepositoryPort } from "../w3c_design_token_system_service";
import type { PersistedStateRecord } from "../w3c_design_token_system_schema";

const SAMPLE_TOKENS = {
  color: {
    brand: { $type: "color", $value: "#2563eb" },
    cta: { $type: "color", $value: "{color.brand}" },
  },
  space: {
    md: { $type: "dimension", $value: "16px" },
  },
};

const makeRequest = (tenantId: string, idempotencyKey: string) => {
  return {
    schemaVersion: "1.0.0" as const,
    tenantId,
    idempotencyKey,
    tokens: SAMPLE_TOKENS,
  };
};

describe("FR01 service tenant isolation, idempotency deduplication, and race safety", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    for (const dir of tempDirs.splice(0, tempDirs.length)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("deduplicates repeated calls with the same tenantId and Idempotency-Key", async () => {
    const repository = new InMemoryStateRepository();
    const service = new W3cDesignTokenSystemService({ repository });
    const req = makeRequest("tenant-a", "idem-dedup-00001");

    const first = await service.compile(req);
    const second = await service.compile(req);

    expect(first.deduplicated).toBe(false);
    expect(first.status).toBe("COMPLETED");
    expect(second.deduplicated).toBe(true);
    expect(second.executionId).toBe(first.executionId);
    expect(second.auditChecksum).toBe(first.auditChecksum);
    expect(
      verifyTransitionChain(
        {
          executionId: first.executionId,
          tenantId: first.tenantId,
          idempotencyKey: first.idempotencyKey,
        },
        first.transitions
      )
    ).toBe(true);
  });

  it("enforces strict cross-tenant isolation even when Idempotency-Key is identical", async () => {
    const repository = new InMemoryStateRepository();
    const service = new W3cDesignTokenSystemService({ repository });
    const sharedKey = "idem-shared-key-0001";

    const resultA = await service.compile(makeRequest("tenant-a", sharedKey));
    const resultB = await service.compile(makeRequest("tenant-b", sharedKey));

    expect(resultA.deduplicated).toBe(false);
    expect(resultB.deduplicated).toBe(false);
    expect(resultA.executionId).not.toBe(resultB.executionId);
    expect(resultA.auditChecksum).not.toBe(resultB.auditChecksum);

    const crossRead = await service.getExecution(
      "tenant-b",
      resultA.executionId
    );
    expect(crossRead).toBeNull();

    const sameRead = await service.getExecution(
      "tenant-a",
      resultA.executionId
    );
    expect(sameRead?.executionId).toBe(resultA.executionId);

    const listA = await service.listExecutions("tenant-a");
    const listB = await service.listExecutions("tenant-b");
    expect(listA.every((r) => r.tenant_id === "tenant-a")).toBe(true);
    expect(listB.every((r) => r.tenant_id === "tenant-b")).toBe(true);
    expect(listA.length).toBe(1);
    expect(listB.length).toBe(1);
  });

  it("resolves 50 parallel race calls with identical (tenantId, idempotencyKey) to 1 underlying execution", async () => {
    const backing = new InMemoryStateRepository();
    let upsertCalls = 0;

    const spyRepo: StateRepositoryPort = {
      findByTenantAndKey: (tenantId: string, idempotencyKey: string) =>
        backing.findByTenantAndKey(tenantId, idempotencyKey),
      findByIdForTenant: (tenantId: string, id: string) =>
        backing.findByIdForTenant(tenantId, id),
      listByTenant: (tenantId: string, limit?: number) =>
        backing.listByTenant(tenantId, limit),
      upsertAtomic: async (record: PersistedStateRecord) => {
        upsertCalls += 1;
        return backing.upsertAtomic(record);
      },
    };

    const service = new W3cDesignTokenSystemService({ repository: spyRepo });
    const req = makeRequest("tenant-race", "idem-race-50-parallel");

    const results = await Promise.all(
      Array.from({ length: 50 }, () => service.compile(req))
    );

    const uniqueExecutionIds = new Set(results.map((r) => r.executionId));
    const uniqueChecksums = new Set(results.map((r) => r.auditChecksum));

    expect(uniqueExecutionIds.size).toBe(1);
    expect(uniqueChecksums.size).toBe(1);
    expect(upsertCalls).toBe(1);
    expect(results.filter((r) => !r.deduplicated).length).toBe(1);
    expect(results.filter((r) => r.deduplicated).length).toBe(49);
  });

  it("persists state via FileBackedStateRepository across new repository and service instances", async () => {
    const dir = await mkdtemp(join(tmpdir(), "w3c-state-repo-"));
    tempDirs.push(dir);

    const repo1 = new FileBackedStateRepository({ dataDir: dir });
    const service1 = new W3cDesignTokenSystemService({ repository: repo1 });
    const req = makeRequest("tenant-persist", "idem-file-backed-0001");

    const created = await service1.compile(req);
    expect(created.deduplicated).toBe(false);

    const repo2 = new FileBackedStateRepository({ dataDir: dir });
    const service2 = new W3cDesignTokenSystemService({ repository: repo2 });

    const reloaded = await service2.getExecution(
      "tenant-persist",
      created.executionId
    );
    expect(reloaded).not.toBeNull();
    expect(reloaded?.executionId).toBe(created.executionId);
    expect(reloaded?.auditChecksum).toBe(created.auditChecksum);

    const dedupedAfterRestart = await service2.compile(req);
    expect(dedupedAfterRestart.deduplicated).toBe(true);
    expect(dedupedAfterRestart.executionId).toBe(created.executionId);
    expect(dedupedAfterRestart.auditChecksum).toBe(created.auditChecksum);
  });
});

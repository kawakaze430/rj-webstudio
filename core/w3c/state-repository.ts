import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PersistedStateRecord } from "./w3c_design_token_system_schema.js";
import type { StateRepositoryPort } from "./w3c_design_token_system_service.js";

export const STATE_ENTITY_NAME = "rj_webstudio_core_f01_state_f01" as const;

const DEFAULT_LIST_LIMIT = 50;
const MAX_LIST_LIMIT = 500;

const clampLimit = (limit?: number): number => {
  if (typeof limit !== "number" || !Number.isFinite(limit)) {
    return DEFAULT_LIST_LIMIT;
  }
  const normalized = Math.trunc(limit);
  if (normalized < 1) {
    return 1;
  }
  if (normalized > MAX_LIST_LIMIT) {
    return MAX_LIST_LIMIT;
  }
  return normalized;
};

const cloneRecord = (record: PersistedStateRecord): PersistedStateRecord => {
  return {
    id: record.id,
    tenant_id: record.tenant_id,
    idempotency_key: record.idempotency_key,
    status: record.status,
    payload_json: record.payload_json,
    audit_checksum: record.audit_checksum,
    created_at: record.created_at,
    updated_at: record.updated_at,
  };
};

const compareRecordsDesc = (
  left: PersistedStateRecord,
  right: PersistedStateRecord
): number => {
  if (left.updated_at !== right.updated_at) {
    return left.updated_at > right.updated_at ? -1 : 1;
  }
  if (left.created_at !== right.created_at) {
    return left.created_at > right.created_at ? -1 : 1;
  }
  return left.id.localeCompare(right.id);
};

const isNodeErrnoException = (
  error: unknown
): error is NodeJS.ErrnoException => {
  return error instanceof Error && "code" in error;
};

const toIsoTimestamp = (value: Date | string): string => {
  if (value instanceof Date) {
    return value.toISOString();
  }
  return value;
};

const isPersistedStateRecord = (
  value: unknown
): value is PersistedStateRecord => {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.tenant_id === "string" &&
    typeof candidate.idempotency_key === "string" &&
    typeof candidate.status === "string" &&
    typeof candidate.payload_json === "string" &&
    typeof candidate.audit_checksum === "string" &&
    typeof candidate.created_at === "string" &&
    typeof candidate.updated_at === "string"
  );
};

/**
 * Deterministic, strictly tenant-partitioned in-memory repository for
 * `rj_webstudio_core_f01_state_f01`.
 */
export class InMemoryStateRepository implements StateRepositoryPort {
  private readonly recordsByTenant: Map<
    string,
    Map<string, PersistedStateRecord>
  >;
  private readonly idempotencyIndexByTenant: Map<string, Map<string, string>>;

  constructor() {
    this.recordsByTenant = new Map();
    this.idempotencyIndexByTenant = new Map();
  }

  public async findByIdForTenant(
    tenantId: string,
    id: string
  ): Promise<PersistedStateRecord | null> {
    const tenantRecords = this.recordsByTenant.get(tenantId);
    if (!tenantRecords) {
      return null;
    }
    const found = tenantRecords.get(id);
    if (!found) {
      return null;
    }
    return cloneRecord(found);
  }

  public async findByTenantAndKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<PersistedStateRecord | null> {
    const tenantIndex = this.idempotencyIndexByTenant.get(tenantId);
    if (!tenantIndex) {
      return null;
    }
    const recordId = tenantIndex.get(idempotencyKey);
    if (!recordId) {
      return null;
    }
    return this.findByIdForTenant(tenantId, recordId);
  }

  public async listByTenant(
    tenantId: string,
    limit?: number
  ): Promise<PersistedStateRecord[]> {
    const tenantRecords = this.recordsByTenant.get(tenantId);
    if (!tenantRecords) {
      return [];
    }
    const maxItems = clampLimit(limit);
    return Array.from(tenantRecords.values())
      .sort(compareRecordsDesc)
      .slice(0, maxItems)
      .map(cloneRecord);
  }

  public async upsertAtomic(
    record: PersistedStateRecord
  ): Promise<{ record: PersistedStateRecord; created: boolean }> {
    let tenantRecords = this.recordsByTenant.get(record.tenant_id);
    if (!tenantRecords) {
      tenantRecords = new Map();
      this.recordsByTenant.set(record.tenant_id, tenantRecords);
    }

    let tenantIndex = this.idempotencyIndexByTenant.get(record.tenant_id);
    if (!tenantIndex) {
      tenantIndex = new Map();
      this.idempotencyIndexByTenant.set(record.tenant_id, tenantIndex);
    }

    const existingIdForKey = tenantIndex.get(record.idempotency_key);
    const existingRecord =
      (existingIdForKey ? tenantRecords.get(existingIdForKey) : undefined) ??
      tenantRecords.get(record.id);

    if (existingRecord) {
      return {
        record: cloneRecord(existingRecord),
        created: false,
      };
    }

    const stored = cloneRecord(record);
    tenantRecords.set(stored.id, stored);
    tenantIndex.set(stored.idempotency_key, stored.id);

    return {
      record: cloneRecord(stored),
      created: true,
    };
  }

  public exportAllRecords(): PersistedStateRecord[] {
    const allRecords: PersistedStateRecord[] = [];
    for (const tenantRecords of this.recordsByTenant.values()) {
      for (const record of tenantRecords.values()) {
        allRecords.push(cloneRecord(record));
      }
    }
    return allRecords.sort(compareRecordsDesc);
  }

  public hydrateRecords(records: readonly PersistedStateRecord[]): void {
    this.recordsByTenant.clear();
    this.idempotencyIndexByTenant.clear();
    for (const record of records) {
      let tenantRecords = this.recordsByTenant.get(record.tenant_id);
      if (!tenantRecords) {
        tenantRecords = new Map();
        this.recordsByTenant.set(record.tenant_id, tenantRecords);
      }
      let tenantIndex = this.idempotencyIndexByTenant.get(record.tenant_id);
      if (!tenantIndex) {
        tenantIndex = new Map();
        this.idempotencyIndexByTenant.set(record.tenant_id, tenantIndex);
      }
      const copied = cloneRecord(record);
      tenantRecords.set(copied.id, copied);
      tenantIndex.set(copied.idempotency_key, copied.id);
    }
  }
}

export type FileBackedStateRepositoryOptions = {
  dataDir: string;
  fileName?: string;
};

type SnapshotEnvelope = {
  version: 1;
  entity: typeof STATE_ENTITY_NAME;
  updatedAt: string;
  records: PersistedStateRecord[];
};

/**
 * File-backed state repository persisting JSON snapshots to a configurable
 * `dataDir` outside the repo using atomic temp-file writes and `rename()`.
 */
export class FileBackedStateRepository implements StateRepositoryPort {
  private readonly dataDir: string;
  private readonly snapshotPath: string;
  private readonly memory: InMemoryStateRepository;
  private initialized: boolean;
  private initPromise: Promise<void> | null;
  private writeQueue: Promise<void>;

  constructor(options: FileBackedStateRepositoryOptions) {
    this.dataDir = options.dataDir;
    this.snapshotPath = join(
      options.dataDir,
      options.fileName ?? `${STATE_ENTITY_NAME}.json`
    );
    this.memory = new InMemoryStateRepository();
    this.initialized = false;
    this.initPromise = null;
    this.writeQueue = Promise.resolve();
  }

  public getSnapshotPath(): string {
    return this.snapshotPath;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.initialized) {
      return;
    }
    if (!this.initPromise) {
      this.initPromise = this.loadSnapshotFromDisk();
    }
    await this.initPromise;
  }

  private async loadSnapshotFromDisk(): Promise<void> {
    try {
      const raw = await readFile(this.snapshotPath, "utf8");
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        this.initialized = true;
        return;
      }
      const parsed: unknown = JSON.parse(trimmed);
      let candidateRecords: unknown[] = [];
      if (Array.isArray(parsed)) {
        candidateRecords = parsed;
      } else if (
        typeof parsed === "object" &&
        parsed !== null &&
        "records" in parsed &&
        Array.isArray((parsed as { records: unknown }).records)
      ) {
        candidateRecords = (parsed as { records: unknown[] }).records;
      }
      const validRecords = candidateRecords.filter(isPersistedStateRecord);
      this.memory.hydrateRecords(validRecords);
      this.initialized = true;
    } catch (error) {
      if (isNodeErrnoException(error) && error.code === "ENOENT") {
        this.initialized = true;
        return;
      }
      this.initPromise = null;
      throw error;
    }
  }

  private async persistSnapshotAtomically(): Promise<void> {
    await mkdir(this.dataDir, { recursive: true });
    const snapshot: SnapshotEnvelope = {
      version: 1,
      entity: STATE_ENTITY_NAME,
      updatedAt: new Date().toISOString(),
      records: this.memory.exportAllRecords(),
    };
    const serialized = `${JSON.stringify(snapshot, null, 2)}\n`;
    const tempPath = `${this.snapshotPath}.${randomUUID()}.tmp`;
    await writeFile(tempPath, serialized, "utf8");
    await rename(tempPath, this.snapshotPath);
  }

  public async findByIdForTenant(
    tenantId: string,
    id: string
  ): Promise<PersistedStateRecord | null> {
    await this.ensureLoaded();
    return this.memory.findByIdForTenant(tenantId, id);
  }

  public async findByTenantAndKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<PersistedStateRecord | null> {
    await this.ensureLoaded();
    return this.memory.findByTenantAndKey(tenantId, idempotencyKey);
  }

  public async listByTenant(
    tenantId: string,
    limit?: number
  ): Promise<PersistedStateRecord[]> {
    await this.ensureLoaded();
    return this.memory.listByTenant(tenantId, limit);
  }

  public async upsertAtomic(
    record: PersistedStateRecord
  ): Promise<{ record: PersistedStateRecord; created: boolean }> {
    await this.ensureLoaded();
    let result: { record: PersistedStateRecord; created: boolean } | null =
      null;
    const run = async (): Promise<void> => {
      result = await this.memory.upsertAtomic(record);
      if (result.created) {
        await this.persistSnapshotAtomically();
      }
    };
    this.writeQueue = this.writeQueue.then(run, run);
    await this.writeQueue;
    if (!result) {
      throw new Error("Atomic file-backed upsert did not produce a record");
    }
    return result;
  }
}

export type PrismaStateRow = {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  status: string;
  payload_json: string;
  audit_checksum: string;
  created_at: Date | string;
  updated_at: Date | string;
};

export type PrismaStateDelegate = {
  findUnique: (args: {
    where: {
      id?: string;
      tenant_id_idempotency_key?: {
        tenant_id: string;
        idempotency_key: string;
      };
    };
  }) => Promise<PrismaStateRow | null>;
  findFirst: (args: {
    where: {
      id?: string;
      tenant_id: string;
      idempotency_key?: string;
    };
  }) => Promise<PrismaStateRow | null>;
  findMany: (args: {
    where: {
      tenant_id: string;
    };
    orderBy?: {
      updated_at?: "asc" | "desc";
      created_at?: "asc" | "desc";
    };
    take?: number;
  }) => Promise<PrismaStateRow[]>;
  upsert: (args: {
    where: {
      tenant_id_idempotency_key: {
        tenant_id: string;
        idempotency_key: string;
      };
    };
    create: {
      id: string;
      tenant_id: string;
      idempotency_key: string;
      status: string;
      payload_json: string;
      audit_checksum: string;
      created_at?: Date | string;
      updated_at?: Date | string;
    };
    update: {
      status?: string;
      payload_json?: string;
      audit_checksum?: string;
      updated_at?: Date | string;
    };
  }) => Promise<PrismaStateRow>;
};

const normalizePrismaRow = (row: PrismaStateRow): PersistedStateRecord => {
  return {
    id: row.id,
    tenant_id: row.tenant_id,
    idempotency_key: row.idempotency_key,
    status: row.status as PersistedStateRecord["status"],
    payload_json: row.payload_json,
    audit_checksum: row.audit_checksum,
    created_at: toIsoTimestamp(row.created_at),
    updated_at: toIsoTimestamp(row.updated_at),
  };
};

export type PrismaStateRepositoryOptions = {
  delegate: PrismaStateDelegate;
  fallback?: StateRepositoryPort;
};

/**
 * Typed Prisma adapter for `rjWebstudioCoreF01StateF01` with optional
 * automatic fallback when PostgreSQL/Prisma is unavailable.
 */
export class PrismaStateRepository implements StateRepositoryPort {
  private readonly delegate: PrismaStateDelegate;
  private readonly fallback: StateRepositoryPort | null;

  constructor(options: PrismaStateRepositoryOptions) {
    this.delegate = options.delegate;
    this.fallback = options.fallback ?? null;
  }

  private async executeWithFallback<T>(
    operationName: string,
    primary: () => Promise<T>,
    fallbackAction: (fallback: StateRepositoryPort) => Promise<T>
  ): Promise<T> {
    try {
      return await primary();
    } catch (error) {
      if (!this.fallback) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      console.warn(
        JSON.stringify({
          level: "warn",
          component: "PrismaStateRepository",
          entity: STATE_ENTITY_NAME,
          operation: operationName,
          message:
            "Primary Prisma persistence unavailable; using fallback repository",
          error: message,
          timestamp: new Date().toISOString(),
        })
      );
      return fallbackAction(this.fallback);
    }
  }

  public async findByIdForTenant(
    tenantId: string,
    id: string
  ): Promise<PersistedStateRecord | null> {
    return this.executeWithFallback(
      "findByIdForTenant",
      async () => {
        const row = await this.delegate.findFirst({
          where: { id, tenant_id: tenantId },
        });
        if (!row) {
          return null;
        }
        return normalizePrismaRow(row);
      },
      (fallback) => fallback.findByIdForTenant(tenantId, id)
    );
  }

  public async findByTenantAndKey(
    tenantId: string,
    idempotencyKey: string
  ): Promise<PersistedStateRecord | null> {
    return this.executeWithFallback(
      "findByTenantAndKey",
      async () => {
        const row = await this.delegate.findUnique({
          where: {
            tenant_id_idempotency_key: {
              tenant_id: tenantId,
              idempotency_key: idempotencyKey,
            },
          },
        });
        if (!row) {
          return null;
        }
        return normalizePrismaRow(row);
      },
      (fallback) => fallback.findByTenantAndKey(tenantId, idempotencyKey)
    );
  }

  public async listByTenant(
    tenantId: string,
    limit?: number
  ): Promise<PersistedStateRecord[]> {
    const take = clampLimit(limit);
    return this.executeWithFallback(
      "listByTenant",
      async () => {
        const rows = await this.delegate.findMany({
          where: { tenant_id: tenantId },
          orderBy: { updated_at: "desc" },
          take,
        });
        return rows.map(normalizePrismaRow);
      },
      (fallback) => fallback.listByTenant(tenantId, take)
    );
  }

  public async upsertAtomic(
    record: PersistedStateRecord
  ): Promise<{ record: PersistedStateRecord; created: boolean }> {
    return this.executeWithFallback(
      "upsertAtomic",
      async () => {
        const existing = await this.delegate.findUnique({
          where: {
            tenant_id_idempotency_key: {
              tenant_id: record.tenant_id,
              idempotency_key: record.idempotency_key,
            },
          },
        });
        if (existing) {
          return {
            record: normalizePrismaRow(existing),
            created: false,
          };
        }
        const row = await this.delegate.upsert({
          where: {
            tenant_id_idempotency_key: {
              tenant_id: record.tenant_id,
              idempotency_key: record.idempotency_key,
            },
          },
          create: {
            id: record.id,
            tenant_id: record.tenant_id,
            idempotency_key: record.idempotency_key,
            status: record.status,
            payload_json: record.payload_json,
            audit_checksum: record.audit_checksum,
            created_at: new Date(record.created_at),
            updated_at: new Date(record.updated_at),
          },
          update: {},
        });
        return {
          record: normalizePrismaRow(row),
          created: row.id === record.id,
        };
      },
      (fallback) => fallback.upsertAtomic(record)
    );
  }
}

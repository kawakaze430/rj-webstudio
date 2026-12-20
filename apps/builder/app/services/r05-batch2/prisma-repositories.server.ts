import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaAuditLedgerDelegate,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

export type Batch2FeatureKey =
  | "r05CoreF06State"
  | "r05CoreF07State"
  | "r05CoreF08State"
  | "r05ReliabilityIncidentsF09"
  | "r05AiRoutingTracesF10";

export type Batch2StateRecord = Batch1StateRecord;
export type Batch2AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch2Client {
  readonly r05CoreF06State: PrismaModelDelegate;
  readonly r05CoreF07State: PrismaModelDelegate;
  readonly r05CoreF08State: PrismaModelDelegate;
  readonly r05ReliabilityIncidentsF09: PrismaModelDelegate;
  readonly r05AiRoutingTracesF10: PrismaModelDelegate;
  readonly r05Batch2AuditLedger: PrismaAuditLedgerDelegate;
}

/**
 * Live Prisma ORM repository for Batch 2 (R05-F06..R05-F10).
 * Every read/write/soft-delete executes strictly tenant-scoped Prisma queries.
 * Soft-deletes NEVER refund or mutate the append-only R05Batch2AuditLedger.
 */
export class PrismaR05Batch2Repository {
  private readonly db: PrismaBatch2Client;

  constructor(db: PrismaBatch2Client) {
    this.db = db;
  }

  private model(featureKey: Batch2FeatureKey): PrismaModelDelegate {
    return this.db[featureKey];
  }

  async findByIdempotencyKey(
    featureKey: Batch2FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch2StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: {
        tenantId,
        idempotencyKey,
        deletedAt: null,
      },
    });
  }

  async findById(
    featureKey: Batch2FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch2StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: {
        id,
        tenantId,
        deletedAt: null,
      },
    });
  }

  async listByTenant(
    featureKey: Batch2FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<Batch2StateRecord[]> {
    return this.model(featureKey).findMany({
      where: {
        tenantId,
        deletedAt: null,
      },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    featureKey: Batch2FeatureKey,
    data: {
      readonly id: string;
      readonly tenantId: string;
      readonly idempotencyKey: string;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
      readonly extraMetaJson?: unknown;
    }
  ): Promise<Batch2StateRecord> {
    return this.model(featureKey).create({
      data: {
        ...data,
        version: 1,
        deletedAt: null,
      },
    });
  }

  async updateOptimistic(
    featureKey: Batch2FeatureKey,
    params: {
      readonly id: string;
      readonly tenantId: string;
      readonly expectedVersion: number;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
      readonly extraMetaJson?: unknown;
    }
  ): Promise<{
    readonly updated: boolean;
    readonly record: Batch2StateRecord | null;
  }> {
    const res = await this.model(featureKey).updateMany({
      where: {
        id: params.id,
        tenantId: params.tenantId,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data: {
        status: params.status,
        payloadJson: params.payloadJson,
        auditChecksum: params.auditChecksum,
        degraded: params.degraded,
        ...(params.extraMetaJson !== undefined
          ? { extraMetaJson: params.extraMetaJson }
          : {}),
        version: params.expectedVersion + 1,
        updatedAt: new Date(),
      },
    });
    if (res.count === 0) {
      return { updated: false, record: null };
    }
    const fresh = await this.findById(featureKey, params.tenantId, params.id);
    return { updated: true, record: fresh };
  }

  async softDelete(
    featureKey: Batch2FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const res = await this.model(featureKey).updateMany({
      where: {
        id,
        tenantId,
        deletedAt: null,
      },
      data: {
        status: "DELETED",
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return res.count > 0;
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch2AuditLedgerEntry | null> {
    return this.db.r05Batch2AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { createdAt: "desc" },
    });
  }

  async appendLedgerEntry(entry: {
    readonly id: string;
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly auditChecksum: string;
    readonly prevChecksum: string;
  }): Promise<Batch2AuditLedgerEntry> {
    return this.db.r05Batch2AuditLedger.create({
      data: entry,
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<Batch2AuditLedgerEntry[]> {
    return this.db.r05Batch2AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

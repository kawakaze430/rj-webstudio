import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaAuditLedgerDelegate,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

export type Batch3FeatureKey =
  | "r05TelemetrySloWindowsF11"
  | "r05McpToolInvocationsF12"
  | "r05CloudEventsOutboxF13"
  | "r05SearchSyncCheckpointsF14"
  | "r05CiQualitySnapshotsF15";

export type Batch3StateRecord = Batch1StateRecord;
export type Batch3AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch3Client {
  readonly r05TelemetrySloWindowsF11: PrismaModelDelegate;
  readonly r05McpToolInvocationsF12: PrismaModelDelegate;
  readonly r05CloudEventsOutboxF13: PrismaModelDelegate;
  readonly r05SearchSyncCheckpointsF14: PrismaModelDelegate;
  readonly r05CiQualitySnapshotsF15: PrismaModelDelegate;
  readonly r05Batch3AuditLedger: PrismaAuditLedgerDelegate;
}

export class PrismaR05Batch3Repository {
  private readonly db: PrismaBatch3Client;

  constructor(db: PrismaBatch3Client) {
    this.db = db;
  }

  private model(featureKey: Batch3FeatureKey): PrismaModelDelegate {
    return this.db[featureKey];
  }

  async findByIdempotencyKey(
    featureKey: Batch3FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch3StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: { tenantId, idempotencyKey, deletedAt: null },
    });
  }

  async findById(
    featureKey: Batch3FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch3StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async listByTenant(
    featureKey: Batch3FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<Batch3StateRecord[]> {
    return this.model(featureKey).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    featureKey: Batch3FeatureKey,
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
  ): Promise<Batch3StateRecord> {
    return this.model(featureKey).create({
      data: { ...data, version: 1, deletedAt: null },
    });
  }

  async updateOptimistic(
    featureKey: Batch3FeatureKey,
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
    readonly record: Batch3StateRecord | null;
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
    featureKey: Batch3FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const res = await this.model(featureKey).updateMany({
      where: { id, tenantId, deletedAt: null },
      data: { status: "DELETED", deletedAt: new Date(), updatedAt: new Date() },
    });
    return res.count > 0;
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch3AuditLedgerEntry | null> {
    return this.db.r05Batch3AuditLedger.findFirst({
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
  }): Promise<Batch3AuditLedgerEntry> {
    return this.db.r05Batch3AuditLedger.create({ data: entry });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<Batch3AuditLedgerEntry[]> {
    return this.db.r05Batch3AuditLedger.findMany({
      where: { tenantId, ...(featureId ? { featureId } : {}) },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

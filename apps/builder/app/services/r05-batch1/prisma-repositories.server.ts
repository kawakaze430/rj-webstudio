export type Batch1FeatureKey =
  | "r05CoreF01State"
  | "r05CoreF02State"
  | "r05CoreF03State"
  | "r05CoreF04State"
  | "r05CoreF05State";

export interface Batch1StateRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: string;
  readonly version: number;
  readonly payloadJson: unknown;
  readonly auditChecksum: string;
  readonly degraded: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
  readonly deletedAt: Date | null;
  readonly extraMetaJson?: unknown;
}

export interface AuditLedgerEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly featureId: string;
  readonly actorId: string;
  readonly action: string;
  readonly costUnits: number;
  readonly auditChecksum: string;
  readonly prevChecksum: string;
  readonly createdAt: Date;
}

export interface PrismaModelDelegate {
  readonly findFirst: (args: {
    readonly where: Record<string, unknown>;
    readonly orderBy?: Record<string, "asc" | "desc">;
  }) => Promise<Batch1StateRecord | null>;
  readonly findMany: (args: {
    readonly where: Record<string, unknown>;
    readonly orderBy?: Record<string, "asc" | "desc">;
    readonly take?: number;
  }) => Promise<Batch1StateRecord[]>;
  readonly create: (args: {
    readonly data: Record<string, unknown>;
  }) => Promise<Batch1StateRecord>;
  readonly updateMany: (args: {
    readonly where: Record<string, unknown>;
    readonly data: Record<string, unknown>;
  }) => Promise<{ readonly count: number }>;
}

export interface PrismaAuditLedgerDelegate {
  readonly findFirst: (args: {
    readonly where: Record<string, unknown>;
    readonly orderBy?: Record<string, "asc" | "desc">;
  }) => Promise<AuditLedgerEntry | null>;
  readonly findMany: (args: {
    readonly where: Record<string, unknown>;
    readonly orderBy?: Record<string, "asc" | "desc">;
    readonly take?: number;
  }) => Promise<AuditLedgerEntry[]>;
  readonly create: (args: {
    readonly data: Record<string, unknown>;
  }) => Promise<AuditLedgerEntry>;
}

export interface PrismaBatch1Client {
  readonly r05CoreF01State: PrismaModelDelegate;
  readonly r05CoreF02State: PrismaModelDelegate;
  readonly r05CoreF03State: PrismaModelDelegate;
  readonly r05CoreF04State: PrismaModelDelegate;
  readonly r05CoreF05State: PrismaModelDelegate;
  readonly r05Batch1AuditLedger: PrismaAuditLedgerDelegate;
}

/**
 * Live Prisma ORM repository for Batch 1 (R05-F01..R05-F05).
 * Every read/write/soft-delete executes strictly tenant-scoped Prisma queries.
 * Soft-deletes NEVER refund or mutate the append-only R05Batch1AuditLedger.
 */
export class PrismaR05Batch1Repository {
  private readonly db: PrismaBatch1Client;

  constructor(db: PrismaBatch1Client) {
    this.db = db;
  }

  private model(featureKey: Batch1FeatureKey): PrismaModelDelegate {
    return this.db[featureKey];
  }

  async findByIdempotencyKey(
    featureKey: Batch1FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch1StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: {
        tenantId,
        idempotencyKey,
        deletedAt: null,
      },
    });
  }

  async findById(
    featureKey: Batch1FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch1StateRecord | null> {
    return this.model(featureKey).findFirst({
      where: {
        id,
        tenantId,
        deletedAt: null,
      },
    });
  }

  async listByTenant(
    featureKey: Batch1FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<Batch1StateRecord[]> {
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
    featureKey: Batch1FeatureKey,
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
  ): Promise<Batch1StateRecord> {
    return this.model(featureKey).create({
      data: {
        ...data,
        version: 1,
        deletedAt: null,
      },
    });
  }

  async updateOptimistic(
    featureKey: Batch1FeatureKey,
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
    readonly record: Batch1StateRecord | null;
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
    featureKey: Batch1FeatureKey,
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
  ): Promise<AuditLedgerEntry | null> {
    return this.db.r05Batch1AuditLedger.findFirst({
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
  }): Promise<AuditLedgerEntry> {
    return this.db.r05Batch1AuditLedger.create({
      data: entry,
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<AuditLedgerEntry[]> {
    return this.db.r05Batch1AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

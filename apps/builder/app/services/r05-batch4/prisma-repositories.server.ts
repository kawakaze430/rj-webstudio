import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

export type Batch4FeatureKey =
  | "r05ApiKeyGrantsF16"
  | "r05StoragePartitionCatalogF17"
  | "r05SecurityAuditLedgerF18"
  | "r05OnboardingProgressF19"
  | "r05BillingEntitlementsF20";

export type Batch4StateRecord = Batch1StateRecord;
export type Batch4AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch4Client {
  readonly r05ApiKeyGrantsF16: PrismaModelDelegate;
  readonly r05StoragePartitionCatalogF17: PrismaModelDelegate;
  readonly r05SecurityAuditLedgerF18: PrismaModelDelegate;
  readonly r05OnboardingProgressF19: PrismaModelDelegate;
  readonly r05BillingEntitlementsF20: PrismaModelDelegate;
  readonly r05Batch4AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "desc" | "asc" };
    }) => Promise<Batch4AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "desc" | "asc" };
      readonly take?: number;
    }) => Promise<Batch4AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch4AuditLedgerEntry>;
  };
}

export class PrismaR05Batch4Repository {
  private readonly db: PrismaBatch4Client;

  constructor(db: PrismaBatch4Client) {
    this.db = db;
  }

  private getDelegate(key: Batch4FeatureKey): PrismaModelDelegate {
    return this.db[key];
  }

  async findById(
    key: Batch4FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch4StateRecord | null> {
    return this.getDelegate(key).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    key: Batch4FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch4StateRecord | null> {
    return this.getDelegate(key).findFirst({
      where: { tenantId, idempotencyKey, deletedAt: null },
    });
  }

  async listByTenant(
    key: Batch4FeatureKey,
    tenantId: string,
    take = 50
  ): Promise<Batch4StateRecord[]> {
    return this.getDelegate(key).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take,
    });
  }

  async createRecord(
    key: Batch4FeatureKey,
    params: {
      readonly id: string;
      readonly tenantId: string;
      readonly idempotencyKey: string;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly extraMetaJson?: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
    }
  ): Promise<Batch4StateRecord> {
    return this.getDelegate(key).create({
      data: {
        id: params.id,
        tenantId: params.tenantId,
        idempotencyKey: params.idempotencyKey,
        status: params.status,
        version: 1,
        payloadJson: params.payloadJson,
        extraMetaJson: params.extraMetaJson ?? null,
        auditChecksum: params.auditChecksum,
        degraded: params.degraded,
      },
    });
  }

  async updateOptimistic(
    key: Batch4FeatureKey,
    params: {
      readonly id: string;
      readonly tenantId: string;
      readonly expectedVersion: number;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly extraMetaJson?: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
    }
  ): Promise<{
    readonly updated: boolean;
    readonly record: Batch4StateRecord | null;
  }> {
    const result = await this.getDelegate(key).updateMany({
      where: {
        id: params.id,
        tenantId: params.tenantId,
        version: params.expectedVersion,
        deletedAt: null,
      },
      data: {
        status: params.status,
        version: params.expectedVersion + 1,
        payloadJson: params.payloadJson,
        extraMetaJson: params.extraMetaJson ?? null,
        auditChecksum: params.auditChecksum,
        degraded: params.degraded,
        updatedAt: new Date(),
      },
    });
    if (result.count === 0) {
      return { updated: false, record: null };
    }
    const fresh = await this.findById(key, params.tenantId, params.id);
    return { updated: fresh !== null, record: fresh };
  }

  async softDelete(
    key: Batch4FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const result = await this.getDelegate(key).updateMany({
      where: { id, tenantId, deletedAt: null },
      data: {
        status: "DELETED",
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return result.count > 0;
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch4AuditLedgerEntry | null> {
    return this.db.r05Batch4AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { createdAt: "desc" },
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    take = 50
  ): Promise<Batch4AuditLedgerEntry[]> {
    return this.db.r05Batch4AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take,
    });
  }

  async appendLedgerEntry(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly auditChecksum: string;
    readonly prevChecksum: string;
  }): Promise<Batch4AuditLedgerEntry> {
    return this.db.r05Batch4AuditLedger.create({ data: params });
  }
}

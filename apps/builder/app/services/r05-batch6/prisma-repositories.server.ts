import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

export type Batch6FeatureKey =
  | "r05CommsDeliveryLogF26"
  | "r05EnterpriseScimSyncF27"
  | "r05GraphSyncEntitiesF28"
  | "r05AudioMediaSessionsF29"
  | "r05OcrExtractionJobsF30";

export type Batch6StateRecord = Batch1StateRecord;
export type Batch6AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch6Client {
  readonly r05CommsDeliveryLogF26: PrismaModelDelegate;
  readonly r05EnterpriseScimSyncF27: PrismaModelDelegate;
  readonly r05GraphSyncEntitiesF28: PrismaModelDelegate;
  readonly r05AudioMediaSessionsF29: PrismaModelDelegate;
  readonly r05OcrExtractionJobsF30: PrismaModelDelegate;
  readonly r05Batch6AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<Batch6AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly Batch6AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch6AuditLedgerEntry>;
  };
}

export class PrismaR05Batch6Repository {
  private readonly db: PrismaBatch6Client;

  constructor(db: PrismaBatch6Client) {
    this.db = db;
  }

  private delegate(modelKey: Batch6FeatureKey): PrismaModelDelegate {
    return this.db[modelKey];
  }

  async findById(
    modelKey: Batch6FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch6StateRecord | null> {
    return this.delegate(modelKey).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    modelKey: Batch6FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch6StateRecord | null> {
    return this.delegate(modelKey).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listByTenant(
    modelKey: Batch6FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch6StateRecord[]> {
    return this.delegate(modelKey).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    modelKey: Batch6FeatureKey,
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
  ): Promise<Batch6StateRecord> {
    return this.delegate(modelKey).create({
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
    modelKey: Batch6FeatureKey,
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
    readonly record: Batch6StateRecord | null;
  }> {
    const res = await this.delegate(modelKey).updateMany({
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
    if (res.count === 0) {
      return { updated: false, record: null };
    }
    const latest = await this.findById(modelKey, params.tenantId, params.id);
    return { updated: true, record: latest };
  }

  async softDelete(
    modelKey: Batch6FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const res = await this.delegate(modelKey).updateMany({
      where: { id, tenantId, deletedAt: null },
      data: { deletedAt: new Date(), status: "DELETED" },
    });
    return res.count > 0;
  }

  async getLatestLedgerChecksum(
    tenantId: string,
    featureId: string
  ): Promise<string> {
    const last = await this.db.r05Batch6AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { createdAt: "desc" },
    });
    return last?.auditChecksum ?? "GENESIS";
  }

  async appendAuditLedger(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly auditChecksum: string;
    readonly prevChecksum: string;
  }): Promise<Batch6AuditLedgerEntry> {
    return this.db.r05Batch6AuditLedger.create({
      data: {
        id: params.id,
        tenantId: params.tenantId,
        featureId: params.featureId,
        actorId: params.actorId,
        action: params.action,
        costUnits: params.costUnits,
        auditChecksum: params.auditChecksum,
        prevChecksum: params.prevChecksum,
      },
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch6AuditLedgerEntry[]> {
    return this.db.r05Batch6AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

export type Batch5FeatureKey =
  | "r05PerfBenchmarkRunsF21"
  | "r05CollabCrdtSnapshotsF22"
  | "r05ReportSchedulesF23"
  | "r05DocumentExportJobsF24"
  | "r05ExperimentAssignmentsF25";

export type Batch5StateRecord = Batch1StateRecord;
export type Batch5AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch5Client {
  readonly r05PerfBenchmarkRunsF21: PrismaModelDelegate;
  readonly r05CollabCrdtSnapshotsF22: PrismaModelDelegate;
  readonly r05ReportSchedulesF23: PrismaModelDelegate;
  readonly r05DocumentExportJobsF24: PrismaModelDelegate;
  readonly r05ExperimentAssignmentsF25: PrismaModelDelegate;
  readonly r05Batch5AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<Batch5AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly Batch5AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch5AuditLedgerEntry>;
  };
}

export class PrismaR05Batch5Repository {
  private readonly db: PrismaBatch5Client;

  constructor(db: PrismaBatch5Client) {
    this.db = db;
  }

  private delegate(modelKey: Batch5FeatureKey): PrismaModelDelegate {
    return this.db[modelKey];
  }

  async findById(
    modelKey: Batch5FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch5StateRecord | null> {
    return this.delegate(modelKey).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    modelKey: Batch5FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch5StateRecord | null> {
    return this.delegate(modelKey).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listByTenant(
    modelKey: Batch5FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch5StateRecord[]> {
    return this.delegate(modelKey).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    modelKey: Batch5FeatureKey,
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
  ): Promise<Batch5StateRecord> {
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
    modelKey: Batch5FeatureKey,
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
    readonly record: Batch5StateRecord | null;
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
    modelKey: Batch5FeatureKey,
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
    const last = await this.db.r05Batch5AuditLedger.findFirst({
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
  }): Promise<Batch5AuditLedgerEntry> {
    return this.db.r05Batch5AuditLedger.create({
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
  ): Promise<readonly Batch5AuditLedgerEntry[]> {
    return this.db.r05Batch5AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

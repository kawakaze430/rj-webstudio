import type { Prisma } from "@webstudio-is/prisma-client";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch6FeatureKey =
  | "r05CommsDeliveryLogF26"
  | "r05EnterpriseScimSyncF27"
  | "r05GraphSyncEntitiesF28"
  | "r05AudioMediaSessionsF29"
  | "r05OcrExtractionJobsF30";

export type Batch6StateRecord = StateRecord;
export type Batch6AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch6Repository extends R05StateRepository<Batch6FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05CommsDeliveryLogF26: db.r05CommsDeliveryLogF26,
      r05EnterpriseScimSyncF27: db.r05EnterpriseScimSyncF27,
      r05GraphSyncEntitiesF28: db.r05GraphSyncEntitiesF28,
      r05AudioMediaSessionsF29: db.r05AudioMediaSessionsF29,
      r05OcrExtractionJobsF30: db.r05OcrExtractionJobsF30,
    });
  }

  async getLatestLedgerChecksum(
    tenantId: string,
    featureId: string
  ): Promise<string> {
    const last = await this.db.r05Batch6AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { sequence: "desc" },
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
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

import type { Prisma } from "@webstudio-is/prisma-client";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch4FeatureKey =
  | "r05ApiKeyGrantsF16"
  | "r05StoragePartitionCatalogF17"
  | "r05SecurityAuditLedgerF18"
  | "r05OnboardingProgressF19"
  | "r05BillingEntitlementsF20";

export type Batch4StateRecord = StateRecord;
export type Batch4AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch4Repository extends R05StateRepository<Batch4FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05ApiKeyGrantsF16: db.r05ApiKeyGrantsF16,
      r05StoragePartitionCatalogF17: db.r05StoragePartitionCatalogF17,
      r05SecurityAuditLedgerF18: db.r05SecurityAuditLedgerF18,
      r05OnboardingProgressF19: db.r05OnboardingProgressF19,
      r05BillingEntitlementsF20: db.r05BillingEntitlementsF20,
    });
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch4AuditLedgerEntry | null> {
    return this.db.r05Batch4AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { sequence: "desc" },
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    take = 50
  ): Promise<Batch4AuditLedgerEntry[]> {
    return this.db.r05Batch4AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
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

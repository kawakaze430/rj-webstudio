import type { Prisma } from "@webstudio-is/prisma-client";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch2FeatureKey =
  | "r05CoreF06State"
  | "r05CoreF07State"
  | "r05CoreF08State"
  | "r05ReliabilityIncidentsF09"
  | "r05AiRoutingTracesF10";

export type Batch2StateRecord = StateRecord;
export type Batch2AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch2Repository extends R05StateRepository<Batch2FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05CoreF06State: db.r05CoreF06State,
      r05CoreF07State: db.r05CoreF07State,
      r05CoreF08State: db.r05CoreF08State,
      r05ReliabilityIncidentsF09: db.r05ReliabilityIncidentsF09,
      r05AiRoutingTracesF10: db.r05AiRoutingTracesF10,
    });
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch2AuditLedgerEntry | null> {
    return this.db.r05Batch2AuditLedger.findFirst({
      where: { tenantId, featureId },
      orderBy: { sequence: "desc" },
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
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

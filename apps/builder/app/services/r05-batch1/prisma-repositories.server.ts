import type { Prisma } from "@webstudio-is/prisma-client";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch1FeatureKey =
  | "r05CoreF01State"
  | "r05CoreF02State"
  | "r05CoreF03State"
  | "r05CoreF04State"
  | "r05CoreF05State";

export type Batch1StateRecord = StateRecord;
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

export class PrismaR05Batch1Repository extends R05StateRepository<Batch1FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05CoreF01State: db.r05CoreF01State,
      r05CoreF02State: db.r05CoreF02State,
      r05CoreF03State: db.r05CoreF03State,
      r05CoreF04State: db.r05CoreF04State,
      r05CoreF05State: db.r05CoreF05State,
    });
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<AuditLedgerEntry | null> {
    return this.db.r05Batch1AuditLedger.findFirst({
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
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

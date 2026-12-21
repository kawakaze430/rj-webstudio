import type { Prisma } from "@webstudio-is/prisma-client";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch3FeatureKey =
  | "r05TelemetrySloWindowsF11"
  | "r05McpToolInvocationsF12"
  | "r05CloudEventsOutboxF13"
  | "r05SearchSyncCheckpointsF14"
  | "r05CiQualitySnapshotsF15";

export type Batch3StateRecord = StateRecord;
export type Batch3AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch3Repository extends R05StateRepository<Batch3FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05TelemetrySloWindowsF11: db.r05TelemetrySloWindowsF11,
      r05McpToolInvocationsF12: db.r05McpToolInvocationsF12,
      r05CloudEventsOutboxF13: db.r05CloudEventsOutboxF13,
      r05SearchSyncCheckpointsF14: db.r05SearchSyncCheckpointsF14,
      r05CiQualitySnapshotsF15: db.r05CiQualitySnapshotsF15,
    });
  }

  async getLatestLedgerEntry(
    tenantId: string,
    featureId: string
  ): Promise<Batch3AuditLedgerEntry | null> {
    return this.db.r05Batch3AuditLedger.findFirst({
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
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

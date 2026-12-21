import type { Prisma } from "@webstudio-is/prisma-client";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch5FeatureKey =
  | "r05PerfBenchmarkRunsF21"
  | "r05CollabCrdtSnapshotsF22"
  | "r05ReportSchedulesF23"
  | "r05DocumentExportJobsF24"
  | "r05ExperimentAssignmentsF25";

export type Batch5StateRecord = StateRecord;
export type Batch5AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch5Repository extends R05StateRepository<Batch5FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05PerfBenchmarkRunsF21: db.r05PerfBenchmarkRunsF21,
      r05CollabCrdtSnapshotsF22: db.r05CollabCrdtSnapshotsF22,
      r05ReportSchedulesF23: db.r05ReportSchedulesF23,
      r05DocumentExportJobsF24: db.r05DocumentExportJobsF24,
      r05ExperimentAssignmentsF25: db.r05ExperimentAssignmentsF25,
    });
  }

  async getLatestLedgerChecksum(
    tenantId: string,
    featureId: string
  ): Promise<string> {
    const last = await this.db.r05Batch5AuditLedger.findFirst({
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
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

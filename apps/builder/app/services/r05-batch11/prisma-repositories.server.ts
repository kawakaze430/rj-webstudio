import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch11FeatureKey =
  | "r05CrdtBranchesF51"
  | "r05RebacGovernanceF52"
  | "r05CodeIslandSlotsF53"
  | "r05EdgeExperimentsF54"
  | "r05ArtDirectedMediaF55";

export type Batch11StateRecord = StateRecord;
export type Batch11AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch11Repository extends R05StateRepository<Batch11FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05CrdtBranchesF51: db.r05CrdtBranchesF51,
      r05RebacGovernanceF52: db.r05RebacGovernanceF52,
      r05CodeIslandSlotsF53: db.r05CodeIslandSlotsF53,
      r05EdgeExperimentsF54: db.r05EdgeExperimentsF54,
      r05ArtDirectedMediaF55: db.r05ArtDirectedMediaF55,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch11AuditLedgerEntry> {
    const prev = await this.db.r05Batch11AuditLedger.findFirst({
      where: { tenantId: input.tenantId },
      orderBy: { sequence: "desc" },
    });
    const prevChecksum = prev?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      costUnits: input.costUnits,
      payloadDigest: input.payloadDigest,
    });
    return this.db.r05Batch11AuditLedger.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        featureId: input.featureId,
        actorId: input.actorId,
        action: input.action,
        costUnits: input.costUnits,
        auditChecksum,
        prevChecksum,
      },
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch11AuditLedgerEntry[]> {
    return this.db.r05Batch11AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch10FeatureKey =
  | "r05EdgeEsiFragmentsF46"
  | "r05GeoEdgeRoutingF47"
  | "r05CwvCarbonGatesF48"
  | "r05LocaleMatrixF49"
  | "r05LogicalRtlCssF50";

export type Batch10StateRecord = StateRecord;
export type Batch10AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch10Repository extends R05StateRepository<Batch10FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05EdgeEsiFragmentsF46: db.r05EdgeEsiFragmentsF46,
      r05GeoEdgeRoutingF47: db.r05GeoEdgeRoutingF47,
      r05CwvCarbonGatesF48: db.r05CwvCarbonGatesF48,
      r05LocaleMatrixF49: db.r05LocaleMatrixF49,
      r05LogicalRtlCssF50: db.r05LogicalRtlCssF50,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch10AuditLedgerEntry> {
    const prev = await this.db.r05Batch10AuditLedger.findFirst({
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
    return this.db.r05Batch10AuditLedger.create({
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
  ): Promise<readonly Batch10AuditLedgerEntry[]> {
    return this.db.r05Batch10AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

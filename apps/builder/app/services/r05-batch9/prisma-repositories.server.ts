import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch9FeatureKey =
  | "r05ContainerQueriesF41"
  | "r05AnchorPopoversF42"
  | "r05ScrollAnimationsF43"
  | "r05DtcgThemesF44"
  | "r05FigmaTailwindSyncF45";

export type Batch9StateRecord = StateRecord;
export type Batch9AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch9Repository extends R05StateRepository<Batch9FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05ContainerQueriesF41: db.r05ContainerQueriesF41,
      r05AnchorPopoversF42: db.r05AnchorPopoversF42,
      r05ScrollAnimationsF43: db.r05ScrollAnimationsF43,
      r05DtcgThemesF44: db.r05DtcgThemesF44,
      r05FigmaTailwindSyncF45: db.r05FigmaTailwindSyncF45,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch9AuditLedgerEntry> {
    const prev = await this.db.r05Batch9AuditLedger.findFirst({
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
    return this.db.r05Batch9AuditLedger.create({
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
  ): Promise<readonly Batch9AuditLedgerEntry[]> {
    return this.db.r05Batch9AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

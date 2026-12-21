import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import {
  R05StateRepository,
  jsonValue,
  type StateRecord,
} from "../r05-state.server";

export type Batch14FeatureKey =
  | "r05PrintPdfF66"
  | "r05HeatmapOverlayF67"
  | "r05SovereignExportF68"
  | "r05WebglRiveCanvasF69"
  | "r05DesignSystemSyncF70";

export type Batch14StateRecord = StateRecord;
export interface Batch14AuditLedgerEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly featureId: string;
  readonly actorId: string;
  readonly action: string;
  readonly entityId: string;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly detailJson: unknown;
  readonly createdAt: Date;
}

export class PrismaR05Batch14Repository extends R05StateRepository<Batch14FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05PrintPdfF66: db.r05PrintPdfF66,
      r05HeatmapOverlayF67: db.r05HeatmapOverlayF67,
      r05SovereignExportF68: db.r05SovereignExportF68,
      r05WebglRiveCanvasF69: db.r05WebglRiveCanvasF69,
      r05DesignSystemSyncF70: db.r05DesignSystemSyncF70,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId: string;
    readonly detailJson: unknown;
  }): Promise<Batch14AuditLedgerEntry> {
    const previous = await this.db.r05Batch14AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { sequence: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH14";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: jsonValue(input.detailJson),
    });
    return this.db.r05Batch14AuditLedger.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        featureId: input.featureId,
        actorId: input.actorId,
        action: input.action,
        entityId: input.entityId,
        prevHash,
        entryHash,
        detailJson: jsonValue(input.detailJson),
      },
    });
  }

  async listAuditLedger(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch14AuditLedgerEntry[]> {
    return this.db.r05Batch14AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

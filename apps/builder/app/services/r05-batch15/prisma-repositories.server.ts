import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import {
  R05StateRepository,
  jsonValue,
  type StateRecord,
} from "../r05-state.server";

export type Batch15FeatureKey =
  | "r05RedirectManagerF71"
  | "r05VisualDiffGateF72"
  | "r05VisualMcpServerF73"
  | "r05WhiteLabelAgencyF74"
  | "r05EncryptedPreviewF75";

export type Batch15StateRecord = StateRecord;
export interface Batch15AuditLedgerEntry {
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

export class PrismaR05Batch15Repository extends R05StateRepository<Batch15FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05RedirectManagerF71: db.r05RedirectManagerF71,
      r05VisualDiffGateF72: db.r05VisualDiffGateF72,
      r05VisualMcpServerF73: db.r05VisualMcpServerF73,
      r05WhiteLabelAgencyF74: db.r05WhiteLabelAgencyF74,
      r05EncryptedPreviewF75: db.r05EncryptedPreviewF75,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId: string;
    readonly detailJson: unknown;
  }): Promise<Batch15AuditLedgerEntry> {
    const previous = await this.db.r05Batch15AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { sequence: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH15";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: jsonValue(input.detailJson),
    });
    return this.db.r05Batch15AuditLedger.create({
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
  ): Promise<readonly Batch15AuditLedgerEntry[]> {
    return this.db.r05Batch15AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

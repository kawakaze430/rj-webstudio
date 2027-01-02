import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import {
  R05StateRepository,
  jsonValue,
  type StateRecord,
} from "../r05-state.server";

export type Batch16FeatureKey =
  | "r05LegacyImporterV2F76"
  | "r05EdgePersonalizationF77"
  | "r05BrandEvolutionF78"
  | "r05OpenWeightAiStrategyF79"
  | "r05AutonomousNlExecF80";

export type Batch16StateRecord = StateRecord;
export interface Batch16AuditLedgerEntry {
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

export class PrismaR05Batch16Repository extends R05StateRepository<Batch16FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05LegacyImporterV2F76: db.r05LegacyImporterV2F76,
      r05EdgePersonalizationF77: db.r05EdgePersonalizationF77,
      r05BrandEvolutionF78: db.r05BrandEvolutionF78,
      r05OpenWeightAiStrategyF79: db.r05OpenWeightAiStrategyF79,
      r05AutonomousNlExecF80: db.r05AutonomousNlExecF80,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId: string;
    readonly detailJson: unknown;
  }): Promise<Batch16AuditLedgerEntry> {
    const previous = await this.db.r05Batch16AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { sequence: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH16";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: jsonValue(input.detailJson),
    });
    return this.db.r05Batch16AuditLedger.create({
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
  ): Promise<readonly Batch16AuditLedgerEntry[]> {
    return this.db.r05Batch16AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import {
  R05StateRepository,
  jsonValue,
  type StateRecord,
} from "../r05-state.server";

export type Batch13FeatureKey =
  | "r05SubgridMasonryF61"
  | "r05FederatedCmsF62"
  | "r05PseoMatrixF63"
  | "r05HeadlessCommerceF64"
  | "r05CampaignMicrositeF65";

export type Batch13StateRecord = StateRecord;
export interface Batch13AuditLedgerEntry {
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

export class PrismaR05Batch13Repository extends R05StateRepository<Batch13FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05SubgridMasonryF61: db.r05SubgridMasonryF61,
      r05FederatedCmsF62: db.r05FederatedCmsF62,
      r05PseoMatrixF63: db.r05PseoMatrixF63,
      r05HeadlessCommerceF64: db.r05HeadlessCommerceF64,
      r05CampaignMicrositeF65: db.r05CampaignMicrositeF65,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId: string;
    readonly detailJson: unknown;
  }): Promise<Batch13AuditLedgerEntry> {
    const previous = await this.db.r05Batch13AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { sequence: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH13";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: jsonValue(input.detailJson),
    });
    return this.db.r05Batch13AuditLedger.create({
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
  ): Promise<readonly Batch13AuditLedgerEntry[]> {
    return this.db.r05Batch13AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

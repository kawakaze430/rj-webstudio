import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import {
  R05StateRepository,
  jsonValue,
  type StateRecord,
} from "../r05-state.server";

export type Batch12FeatureKey =
  | "r05SchedulingBlocksF56"
  | "r05NativeFormsF57"
  | "r05JsonLdGraphsF58"
  | "r05GeoMarkdownTwinsF59"
  | "r05WcagAuditorF60";

export type Batch12StateRecord = StateRecord;
export interface Batch12AuditLedgerEntry {
  readonly id: string;
  readonly tenantId: string;
  readonly featureId: string;
  readonly actorId: string;
  readonly action: string;
  readonly entityId: string;
  readonly prevHash: string;
  readonly entryHash: string;
  readonly auditChecksum?: string;
  readonly detailJson: unknown;
  readonly createdAt: Date;
}

export class PrismaR05Batch12Repository extends R05StateRepository<Batch12FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05SchedulingBlocksF56: db.r05SchedulingBlocksF56,
      r05NativeFormsF57: db.r05NativeFormsF57,
      r05JsonLdGraphsF58: db.r05JsonLdGraphsF58,
      r05GeoMarkdownTwinsF59: db.r05GeoMarkdownTwinsF59,
      r05WcagAuditorF60: db.r05WcagAuditorF60,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId?: string;
    readonly costUnits?: number;
    readonly payloadDigest?: string;
    readonly detailJson?: unknown;
  }): Promise<Batch12AuditLedgerEntry> {
    const previous = await this.db.r05Batch12AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { sequence: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH12";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId ?? "batch12",
      detailJson: jsonValue(input.detailJson ?? {
        payloadDigest: input.payloadDigest ?? null,
        costUnits: input.costUnits ?? 1,
      }),
    });
    return this.db.r05Batch12AuditLedger.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        featureId: input.featureId,
        actorId: input.actorId,
        action: input.action,
        entityId: input.entityId ?? "batch12",
        prevHash,
        entryHash,
        detailJson: jsonValue(input.detailJson ?? {
          payloadDigest: input.payloadDigest ?? null,
          costUnits: input.costUnits ?? 1,
        }),
      },
    });
  }

  async listLedgerEntries(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch12AuditLedgerEntry[]> {
    return this.listAuditLedger(tenantId, featureId, limit);
  }

  async listAuditLedger(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch12AuditLedgerEntry[]> {
    return this.db.r05Batch12AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

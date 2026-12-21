import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch7FeatureKey =
  | "r05DeploymentReleaseMetaF31"
  | "r05InstalledExtensionsF32"
  | "r05I18nOverrideBundlesF33"
  | "r05MobileSyncCursorsF34"
  | "r05AutonomousAgentRunsF35";

export type Batch7StateRecord = StateRecord;
export type Batch7AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch7Repository extends R05StateRepository<Batch7FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05DeploymentReleaseMetaF31: db.r05DeploymentReleaseMetaF31,
      r05InstalledExtensionsF32: db.r05InstalledExtensionsF32,
      r05I18nOverrideBundlesF33: db.r05I18nOverrideBundlesF33,
      r05MobileSyncCursorsF34: db.r05MobileSyncCursorsF34,
      r05AutonomousAgentRunsF35: db.r05AutonomousAgentRunsF35,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch7AuditLedgerEntry> {
    const prev = await this.db.r05Batch7AuditLedger.findFirst({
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
    return this.db.r05Batch7AuditLedger.create({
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
  ): Promise<readonly Batch7AuditLedgerEntry[]> {
    return this.db.r05Batch7AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

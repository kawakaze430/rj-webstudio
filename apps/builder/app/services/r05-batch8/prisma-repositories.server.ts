import type { Prisma } from "@webstudio-is/prisma-client";
import { randomUUID } from "node:crypto";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";
import type { AuditLedgerEntry } from "../r05-batch1/prisma-repositories.server";
import { R05StateRepository, type StateRecord } from "../r05-state.server";

export type Batch8FeatureKey =
  | "r05RegionalShardDirectoryF36"
  | "r05EcosystemFederationLinksF37"
  | "r05WebWorkspaceSessionsF38"
  | "r05DesktopSyncStateF39"
  | "r05PlatformIntegrationBindingsF40";

export type Batch8StateRecord = StateRecord;
export type Batch8AuditLedgerEntry = AuditLedgerEntry;

export class PrismaR05Batch8Repository extends R05StateRepository<Batch8FeatureKey> {
  constructor(db: Prisma.TransactionClient) {
    super(db, {
      r05RegionalShardDirectoryF36: db.r05RegionalShardDirectoryF36,
      r05EcosystemFederationLinksF37: db.r05EcosystemFederationLinksF37,
      r05WebWorkspaceSessionsF38: db.r05WebWorkspaceSessionsF38,
      r05DesktopSyncStateF39: db.r05DesktopSyncStateF39,
      r05PlatformIntegrationBindingsF40: db.r05PlatformIntegrationBindingsF40,
    });
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch8AuditLedgerEntry> {
    const prev = await this.db.r05Batch8AuditLedger.findFirst({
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
    return this.db.r05Batch8AuditLedger.create({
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
  ): Promise<readonly Batch8AuditLedgerEntry[]> {
    return this.db.r05Batch8AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { sequence: "desc" },
      take: limit,
    });
  }
}

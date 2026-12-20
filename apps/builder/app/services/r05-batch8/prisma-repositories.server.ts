import { randomUUID } from "node:crypto";
import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";

export type Batch8FeatureKey =
  | "r05RegionalShardDirectoryF36"
  | "r05EcosystemFederationLinksF37"
  | "r05WebWorkspaceSessionsF38"
  | "r05DesktopSyncStateF39"
  | "r05PlatformIntegrationBindingsF40";

export type Batch8StateRecord = Batch1StateRecord;
export type Batch8AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch8Client {
  readonly r05RegionalShardDirectoryF36: PrismaModelDelegate;
  readonly r05EcosystemFederationLinksF37: PrismaModelDelegate;
  readonly r05WebWorkspaceSessionsF38: PrismaModelDelegate;
  readonly r05DesktopSyncStateF39: PrismaModelDelegate;
  readonly r05PlatformIntegrationBindingsF40: PrismaModelDelegate;
  readonly r05Batch8AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<AuditLedgerEntry>;
  };
}

export class PrismaR05Batch8Repository {
  readonly #prisma: PrismaBatch8Client;

  constructor(prismaClient: PrismaBatch8Client) {
    this.#prisma = prismaClient;
  }

  #delegate(model: Batch8FeatureKey): PrismaModelDelegate {
    return this.#prisma[model];
  }

  async findById(
    model: Batch8FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch8StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    model: Batch8FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch8StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listActive(
    model: Batch8FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch8StateRecord[]> {
    return this.#delegate(model).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    model: Batch8FeatureKey,
    input: {
      readonly id?: string;
      readonly tenantId: string;
      readonly idempotencyKey: string;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly extraMetaJson?: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
    }
  ): Promise<Batch8StateRecord> {
    return this.#delegate(model).create({
      data: {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        status: input.status,
        version: 1,
        payloadJson: input.payloadJson,
        extraMetaJson: input.extraMetaJson ?? null,
        auditChecksum: input.auditChecksum,
        degraded: input.degraded,
      },
    });
  }

  async updateOptimistic(
    model: Batch8FeatureKey,
    input: {
      readonly tenantId: string;
      readonly id: string;
      readonly expectedVersion: number;
      readonly status: string;
      readonly payloadJson: unknown;
      readonly extraMetaJson?: unknown;
      readonly auditChecksum: string;
      readonly degraded: boolean;
    }
  ): Promise<
    | { readonly updated: true; readonly record: Batch8StateRecord }
    | { readonly updated: false; readonly reason: "NOT_FOUND" | "CONFLICT" }
  > {
    const existing = await this.findById(model, input.tenantId, input.id);
    if (!existing) {
      return { updated: false, reason: "NOT_FOUND" };
    }
    if (existing.version !== input.expectedVersion) {
      return { updated: false, reason: "CONFLICT" };
    }
    const result = await this.#delegate(model).updateMany({
      where: {
        id: input.id,
        tenantId: input.tenantId,
        version: input.expectedVersion,
        deletedAt: null,
      },
      data: {
        status: input.status,
        version: input.expectedVersion + 1,
        payloadJson: input.payloadJson,
        extraMetaJson: input.extraMetaJson ?? null,
        auditChecksum: input.auditChecksum,
        degraded: input.degraded,
        updatedAt: new Date(),
      },
    });
    if (result.count === 0) {
      return { updated: false, reason: "CONFLICT" };
    }
    const refreshed = await this.findById(model, input.tenantId, input.id);
    if (!refreshed) {
      return { updated: false, reason: "NOT_FOUND" };
    }
    return { updated: true, record: refreshed };
  }

  async softDelete(
    model: Batch8FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const res = await this.#delegate(model).updateMany({
      where: { id, tenantId, deletedAt: null },
      data: {
        status: "DELETED",
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return res.count > 0;
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly costUnits: number;
    readonly payloadDigest: string;
  }): Promise<Batch8AuditLedgerEntry> {
    const prev = await this.#prisma.r05Batch8AuditLedger.findFirst({
      where: { tenantId: input.tenantId },
      orderBy: { createdAt: "desc" },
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
    return this.#prisma.r05Batch8AuditLedger.create({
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
    return this.#prisma.r05Batch8AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

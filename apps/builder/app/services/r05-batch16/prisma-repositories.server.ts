import { randomUUID } from "node:crypto";
import type {
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";

export type Batch16FeatureKey =
  | "r05LegacyImporterV2F76"
  | "r05EdgePersonalizationF77"
  | "r05BrandEvolutionF78"
  | "r05OpenWeightAiStrategyF79"
  | "r05AutonomousNlExecF80";

export type Batch16StateRecord = Batch1StateRecord;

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

export interface PrismaBatch16Client {
  readonly r05LegacyImporterV2F76: PrismaModelDelegate;
  readonly r05EdgePersonalizationF77: PrismaModelDelegate;
  readonly r05BrandEvolutionF78: PrismaModelDelegate;
  readonly r05OpenWeightAiStrategyF79: PrismaModelDelegate;
  readonly r05AutonomousNlExecF80: PrismaModelDelegate;
  readonly r05Batch16AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<Batch16AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly Batch16AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch16AuditLedgerEntry>;
  };
}

export class PrismaR05Batch16Repository {
  readonly #prisma: PrismaBatch16Client;

  constructor(prismaClient: PrismaBatch16Client) {
    this.#prisma = prismaClient;
  }

  #delegate(model: Batch16FeatureKey): PrismaModelDelegate {
    return this.#prisma[model];
  }

  async findById(
    model: Batch16FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch16StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    model: Batch16FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch16StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listActive(
    model: Batch16FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch16StateRecord[]> {
    return this.#delegate(model).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    model: Batch16FeatureKey,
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
  ): Promise<Batch16StateRecord> {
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
    model: Batch16FeatureKey,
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
    | { readonly updated: true; readonly record: Batch16StateRecord }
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
        extraMetaJson: input.extraMetaJson ?? existing.extraMetaJson,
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

  async softDeleteCascade(
    model: Batch16FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    const result = await this.#delegate(model).updateMany({
      where: { id, tenantId, deletedAt: null },
      data: {
        status: "DELETED",
        deletedAt: new Date(),
        updatedAt: new Date(),
      },
    });
    return result.count > 0;
  }

  async appendAuditLedger(input: {
    readonly tenantId: string;
    readonly featureId: string;
    readonly actorId: string;
    readonly action: string;
    readonly entityId: string;
    readonly detailJson: unknown;
  }): Promise<Batch16AuditLedgerEntry> {
    const previous = await this.#prisma.r05Batch16AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { createdAt: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH16";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: input.detailJson,
    });
    return this.#prisma.r05Batch16AuditLedger.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        featureId: input.featureId,
        actorId: input.actorId,
        action: input.action,
        entityId: input.entityId,
        prevHash,
        entryHash,
        detailJson: input.detailJson,
      },
    });
  }

  async listAuditLedger(
    tenantId: string,
    featureId?: string,
    limit = 50
  ): Promise<readonly Batch16AuditLedgerEntry[]> {
    return this.#prisma.r05Batch16AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

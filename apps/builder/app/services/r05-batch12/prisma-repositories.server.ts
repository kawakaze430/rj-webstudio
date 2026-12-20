import { randomUUID } from "node:crypto";
import type {
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";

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
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";

export type Batch12FeatureKey =
  | "r05SchedulingBlocksF56"
  | "r05NativeFormsF57"
  | "r05JsonLdGraphsF58"
  | "r05GeoMarkdownTwinsF59"
  | "r05WcagAuditorF60";

export type Batch12StateRecord = Batch1StateRecord;

export interface PrismaBatch12Client {
  readonly r05SchedulingBlocksF56: PrismaModelDelegate;
  readonly r05NativeFormsF57: PrismaModelDelegate;
  readonly r05JsonLdGraphsF58: PrismaModelDelegate;
  readonly r05GeoMarkdownTwinsF59: PrismaModelDelegate;
  readonly r05WcagAuditorF60: PrismaModelDelegate;
  readonly r05Batch12AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<Batch12AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly Batch12AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch12AuditLedgerEntry>;
  };
}

export class PrismaR05Batch12Repository {
  readonly #prisma: PrismaBatch12Client;

  constructor(prismaClient: PrismaBatch12Client) {
    this.#prisma = prismaClient;
  }

  #delegate(model: Batch12FeatureKey): PrismaModelDelegate {
    return this.#prisma[model];
  }

  async findById(
    model: Batch12FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch12StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    model: Batch12FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch12StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listActive(
    model: Batch12FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch12StateRecord[]> {
    return this.#delegate(model).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    model: Batch12FeatureKey,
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
  ): Promise<Batch12StateRecord> {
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
    model: Batch12FeatureKey,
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
    | { readonly updated: true; readonly record: Batch12StateRecord }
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

  async softDelete(
    model: Batch12FeatureKey,
    tenantId: string,
    id: string
  ): Promise<boolean> {
    return this.softDeleteCascade(model, tenantId, id);
  }

  async softDeleteCascade(
    model: Batch12FeatureKey,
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
    readonly entityId?: string;
    readonly costUnits?: number;
    readonly payloadDigest?: string;
    readonly detailJson?: unknown;
  }): Promise<Batch12AuditLedgerEntry> {
    const previous = await this.#prisma.r05Batch12AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { createdAt: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH12";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId ?? "batch12",
      detailJson: input.detailJson ?? {
        payloadDigest: input.payloadDigest ?? null,
        costUnits: input.costUnits ?? 1,
      },
    });
    return this.#prisma.r05Batch12AuditLedger.create({
      data: {
        id: randomUUID(),
        tenantId: input.tenantId,
        featureId: input.featureId,
        actorId: input.actorId,
        action: input.action,
        entityId: input.entityId ?? "batch12",
        prevHash,
        entryHash,
        detailJson: input.detailJson ?? {
          payloadDigest: input.payloadDigest ?? null,
          costUnits: input.costUnits ?? 1,
        },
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
    return this.#prisma.r05Batch12AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

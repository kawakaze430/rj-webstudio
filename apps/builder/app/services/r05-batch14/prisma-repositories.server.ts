import { randomUUID } from "node:crypto";
import type {
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";

export type Batch14FeatureKey =
  | "r05PrintPdfF66"
  | "r05HeatmapOverlayF67"
  | "r05SovereignExportF68"
  | "r05WebglRiveCanvasF69"
  | "r05DesignSystemSyncF70";

export type Batch14StateRecord = Batch1StateRecord;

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

export interface PrismaBatch14Client {
  readonly r05PrintPdfF66: PrismaModelDelegate;
  readonly r05HeatmapOverlayF67: PrismaModelDelegate;
  readonly r05SovereignExportF68: PrismaModelDelegate;
  readonly r05WebglRiveCanvasF69: PrismaModelDelegate;
  readonly r05DesignSystemSyncF70: PrismaModelDelegate;
  readonly r05Batch14AuditLedger: {
    readonly findFirst: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
    }) => Promise<Batch14AuditLedgerEntry | null>;
    readonly findMany: (args: {
      readonly where: {
        readonly tenantId: string;
        readonly featureId?: string;
      };
      readonly orderBy?: { readonly createdAt: "asc" | "desc" };
      readonly take?: number;
    }) => Promise<readonly Batch14AuditLedgerEntry[]>;
    readonly create: (args: {
      readonly data: Record<string, unknown>;
    }) => Promise<Batch14AuditLedgerEntry>;
  };
}

export class PrismaR05Batch14Repository {
  readonly #prisma: PrismaBatch14Client;

  constructor(prismaClient: PrismaBatch14Client) {
    this.#prisma = prismaClient;
  }

  #delegate(model: Batch14FeatureKey): PrismaModelDelegate {
    return this.#prisma[model];
  }

  async findById(
    model: Batch14FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch14StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    model: Batch14FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch14StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listActive(
    model: Batch14FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch14StateRecord[]> {
    return this.#delegate(model).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    model: Batch14FeatureKey,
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
  ): Promise<Batch14StateRecord> {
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
    model: Batch14FeatureKey,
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
    | { readonly updated: true; readonly record: Batch14StateRecord }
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
    model: Batch14FeatureKey,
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
  }): Promise<Batch14AuditLedgerEntry> {
    const previous = await this.#prisma.r05Batch14AuditLedger.findFirst({
      where: { tenantId: input.tenantId, featureId: input.featureId },
      orderBy: { createdAt: "desc" },
    });
    const prevHash = previous?.entryHash ?? "GENESIS_BATCH14";
    const entryHash = sha256Canonical({
      prevHash,
      tenantId: input.tenantId,
      featureId: input.featureId,
      actorId: input.actorId,
      action: input.action,
      entityId: input.entityId,
      detailJson: input.detailJson,
    });
    return this.#prisma.r05Batch14AuditLedger.create({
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
  ): Promise<readonly Batch14AuditLedgerEntry[]> {
    return this.#prisma.r05Batch14AuditLedger.findMany({
      where: featureId ? { tenantId, featureId } : { tenantId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

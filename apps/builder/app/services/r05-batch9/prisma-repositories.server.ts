import { randomUUID } from "node:crypto";
import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaModelDelegate,
} from "../r05-batch1/prisma-repositories.server";
import { sha256Canonical } from "../r05-batch1/resilience-and-crypto.server";

export type Batch9FeatureKey =
  | "r05ContainerQueriesF41"
  | "r05AnchorPopoversF42"
  | "r05ScrollAnimationsF43"
  | "r05DtcgThemesF44"
  | "r05FigmaTailwindSyncF45";

export type Batch9StateRecord = Batch1StateRecord;
export type Batch9AuditLedgerEntry = AuditLedgerEntry;

export interface PrismaBatch9Client {
  readonly r05ContainerQueriesF41: PrismaModelDelegate;
  readonly r05AnchorPopoversF42: PrismaModelDelegate;
  readonly r05ScrollAnimationsF43: PrismaModelDelegate;
  readonly r05DtcgThemesF44: PrismaModelDelegate;
  readonly r05FigmaTailwindSyncF45: PrismaModelDelegate;
  readonly r05Batch9AuditLedger: {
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

export class PrismaR05Batch9Repository {
  readonly #prisma: PrismaBatch9Client;

  constructor(prismaClient: PrismaBatch9Client) {
    this.#prisma = prismaClient;
  }

  #delegate(model: Batch9FeatureKey): PrismaModelDelegate {
    return this.#prisma[model];
  }

  async findById(
    model: Batch9FeatureKey,
    tenantId: string,
    id: string
  ): Promise<Batch9StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  async findByIdempotencyKey(
    model: Batch9FeatureKey,
    tenantId: string,
    idempotencyKey: string
  ): Promise<Batch9StateRecord | null> {
    return this.#delegate(model).findFirst({
      where: { tenantId, idempotencyKey },
    });
  }

  async listActive(
    model: Batch9FeatureKey,
    tenantId: string,
    limit = 50
  ): Promise<readonly Batch9StateRecord[]> {
    return this.#delegate(model).findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: limit,
    });
  }

  async createRecord(
    model: Batch9FeatureKey,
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
  ): Promise<Batch9StateRecord> {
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
    model: Batch9FeatureKey,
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
    | { readonly updated: true; readonly record: Batch9StateRecord }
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
    model: Batch9FeatureKey,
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
  }): Promise<Batch9AuditLedgerEntry> {
    const prev = await this.#prisma.r05Batch9AuditLedger.findFirst({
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
    return this.#prisma.r05Batch9AuditLedger.create({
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
  ): Promise<readonly Batch9AuditLedgerEntry[]> {
    return this.#prisma.r05Batch9AuditLedger.findMany({
      where: {
        tenantId,
        ...(featureId ? { featureId } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
  }
}

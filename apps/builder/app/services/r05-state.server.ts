import { randomUUID } from "node:crypto";
import type { Prisma } from "@webstudio-is/prisma-client";

export type StateRecord = {
  id: string;
  tenantId: string;
  idempotencyKey: string;
  status: string;
  version: number;
  payloadJson: unknown;
  extraMetaJson?: unknown;
  auditChecksum: string;
  degraded: boolean;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

type Mutation = Pick<
  StateRecord,
  | "tenantId"
  | "status"
  | "payloadJson"
  | "extraMetaJson"
  | "auditChecksum"
  | "degraded"
>;

type Where = {
  tenantId: string;
  deletedAt: null;
  id?: string;
  idempotencyKey?: string;
  version?: number;
};

// All 80 generated delegates must satisfy this common subset at compile time.
interface StateTable {
  findFirst(args: { where: Where }): Promise<StateRecord | null>;
  findMany(args: {
    where: Where;
    orderBy: { updatedAt: "desc" };
    take: number;
  }): Promise<StateRecord[]>;
  create(args: {
    data: {
      tenantId: string;
      id: string;
      idempotencyKey: string;
      version: number;
      status: string;
      payloadJson: Prisma.InputJsonValue;
      extraMetaJson?: Prisma.InputJsonValue;
      auditChecksum: string;
      degraded: boolean;
    };
  }): Promise<StateRecord>;
  updateMany(args: {
    where: Where;
    data: {
      status: string;
      version: { increment: number };
      payloadJson?: Prisma.InputJsonValue;
      extraMetaJson?: Prisma.InputJsonValue;
      auditChecksum?: string;
      degraded?: boolean;
      deletedAt?: Date;
      updatedAt: Date;
    };
  }): Promise<{ count: number }>;
}

export const jsonValue = (value: unknown): Prisma.InputJsonValue => {
  if (value == null) {
    throw new TypeError("A JSON payload is required.");
  }
  const text = JSON.stringify(value, (_key, field) => {
    if (typeof field === "number" && !Number.isFinite(field)) {
      throw new TypeError("JSON numbers must be finite.");
    }
    return field;
  });
  const result = JSON.parse(text);
  if (result === null) {
    throw new TypeError("A JSON payload is required.");
  }
  return result;
};

const changes = (input: Mutation) => ({
  status: input.status,
  payloadJson: jsonValue(input.payloadJson),
  ...(input.extraMetaJson == null
    ? {}
    : { extraMetaJson: jsonValue(input.extraMetaJson) }),
  auditChecksum: input.auditChecksum,
  degraded: input.degraded,
});

export class R05StateRepository<Key extends string> {
  protected readonly db: Prisma.TransactionClient;
  private readonly tables: Record<Key, StateTable>;

  constructor(db: Prisma.TransactionClient, tables: Record<Key, StateTable>) {
    this.db = db;
    this.tables = tables;
  }

  findById(key: Key, tenantId: string, id: string) {
    return this.tables[key].findFirst({
      where: { id, tenantId, deletedAt: null },
    });
  }

  findByIdempotencyKey(key: Key, tenantId: string, idempotencyKey: string) {
    return this.tables[key].findFirst({
      where: { tenantId, idempotencyKey, deletedAt: null },
    });
  }

  listByTenant(key: Key, tenantId: string, limit = 50) {
    return this.tables[key].findMany({
      where: { tenantId, deletedAt: null },
      orderBy: { updatedAt: "desc" },
      take: Math.max(1, Math.min(200, limit)),
    });
  }

  listActive(key: Key, tenantId: string, limit = 50) {
    return this.listByTenant(key, tenantId, limit);
  }

  createRecord(
    key: Key,
    input: Mutation & { id?: string; idempotencyKey: string }
  ) {
    return this.tables[key].create({
      data: {
        id: input.id ?? randomUUID(),
        tenantId: input.tenantId,
        idempotencyKey: input.idempotencyKey,
        version: 1,
        ...changes(input),
      },
    });
  }

  async updateOptimistic(
    key: Key,
    input: Mutation & { id: string; expectedVersion: number }
  ) {
    const { id, tenantId, expectedVersion } = input;
    const result = await this.tables[key].updateMany({
      where: { id, tenantId, version: expectedVersion, deletedAt: null },
      data: {
        ...changes(input),
        version: { increment: 1 },
        updatedAt: new Date(),
      },
    });
    // The write lock is held through this read by the request transaction.
    const record = await this.findById(key, tenantId, id);
    if (result.count === 0) {
      const reason = record ? "CONFLICT" : "NOT_FOUND";
      return { updated: false, reason, record: null } as const;
    }
    if (!record || record.version !== expectedVersion + 1) {
      throw new Error("R05 update lost its transaction lock.");
    }
    return { updated: true, record } as const;
  }

  async softDelete(key: Key, tenantId: string, id: string) {
    const now = new Date();
    const result = await this.tables[key].updateMany({
      where: { id, tenantId, deletedAt: null },
      data: {
        status: "DELETED",
        version: { increment: 1 },
        deletedAt: now,
        updatedAt: now,
      },
    });
    return result.count === 1;
  }

  softDeleteCascade(key: Key, tenantId: string, id: string) {
    return this.softDelete(key, tenantId, id);
  }
}

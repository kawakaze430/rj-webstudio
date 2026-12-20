import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch4RuntimeDeps } from "./runtime-composition.server";

export const F17_CONTRACT_ID = "internal.core.v1" as const;
export const F17_FEATURE_ID = "R05-F17" as const;
export const F17_MODEL_KEY = "r05StoragePartitionCatalogF17" as const;
export const F17_EVENT_TYPE =
  "com.atelier.r05.postgres_object_store_partitioning_backup.v1" as const;
export const F17_ROUTE_SOURCE = "/api/v2/storage-partitioning" as const;

export const f17PartitionRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  tableName: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z][a-z0-9_]*$/),
  bucketCount: z.number().int().min(2).max(256).default(16),
  partitionMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  retentionDays: z.number().int().min(7).max(3650).default(90),
  estimatedRowCount: z
    .number()
    .int()
    .min(1)
    .max(100_000_000)
    .default(50_000_000),
  objectStorePrefix: z.string().min(1).max(128).default("backups/pitr"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F17PartitionRequest = z.infer<typeof f17PartitionRequestSchema>;

export interface StoragePartitionPlan {
  readonly tenantId: string;
  readonly tableName: string;
  readonly bucketCount: number;
  readonly bucket: number;
  readonly partitionMonth: string;
  readonly partitionTableName: string;
  readonly rangeStart: string;
  readonly rangeEnd: string;
  readonly retentionDays: number;
  readonly estimatedRowCount: number;
  readonly ddl: string;
  readonly pitrBackupUri: string;
  readonly planningMs: number;
  readonly slaWithinBudget: boolean;
}

export interface BackupManifest {
  readonly contractId: typeof F17_CONTRACT_ID;
  readonly featureId: typeof F17_FEATURE_ID;
  readonly tenantId: string;
  readonly partitionTableName: string;
  readonly pitrBackupUri: string;
  readonly retentionDays: number;
  readonly estimatedRowCount: number;
  readonly ddlChecksum: string;
}

export const computeStoragePartitionPlan = (
  tenantId: string,
  input: F17PartitionRequest
): StoragePartitionPlan => {
  const startMs = performance.now();
  const bucket =
    Number.parseInt(sha256Canonical({ tenantId }).slice(0, 8), 16) %
    input.bucketCount;
  const monthToken = input.partitionMonth.replace("-", "_");
  const partitionTableName = `${input.tableName}_p_${bucket}_${monthToken}`;

  const [yearPart, monthPart] = input.partitionMonth.split("-");
  const year = Number.parseInt(yearPart ?? "2026", 10);
  const monthNum = Number.parseInt(monthPart ?? "01", 10);
  const nextYear = monthNum === 12 ? year + 1 : year;
  const nextMonth = monthNum === 12 ? 1 : monthNum + 1;
  const rangeStart = `${String(year).padStart(4, "0")}-${String(monthNum).padStart(2, "0")}-01`;
  const rangeEnd = `${String(nextYear).padStart(4, "0")}-${String(nextMonth).padStart(2, "0")}-01`;

  const ddl = `CREATE TABLE IF NOT EXISTS "${partitionTableName}" PARTITION OF "${input.tableName}" FOR VALUES WITH (MODULUS ${input.bucketCount}, REMAINDER ${bucket}); -- range: [${rangeStart}, ${rangeEnd})`;
  const normalizedPrefix = input.objectStorePrefix.replace(/^\/+|\/+$/g, "");
  const pitrBackupUri = `s3://${normalizedPrefix}/${tenantId}/${input.tableName}/${input.partitionMonth}/p_${bucket}/manifest.json`;
  const planningMs = measureServerMs(startMs);

  return {
    tenantId,
    tableName: input.tableName,
    bucketCount: input.bucketCount,
    bucket,
    partitionMonth: input.partitionMonth,
    partitionTableName,
    rangeStart,
    rangeEnd,
    retentionDays: input.retentionDays,
    estimatedRowCount: input.estimatedRowCount,
    ddl,
    pitrBackupUri,
    planningMs,
    slaWithinBudget: planningMs < 90,
  };
};

export const signBackupManifest = (
  manifest: BackupManifest | Readonly<Record<string, unknown>>,
  secret: string
): string => hmacSha256Hex(canonicalJson(manifest), secret);

export const verifyBackupManifest = (
  manifest: BackupManifest | Readonly<Record<string, unknown>>,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(manifest), signatureHex, secret);

const buildBackupManifest = (
  tenantId: string,
  plan: StoragePartitionPlan
): BackupManifest => ({
  contractId: F17_CONTRACT_ID,
  featureId: F17_FEATURE_ID,
  tenantId,
  partitionTableName: plan.partitionTableName,
  pitrBackupUri: plan.pitrBackupUri,
  retentionDays: plan.retentionDays,
  estimatedRowCount: plan.estimatedRowCount,
  ddlChecksum: sha256Canonical({ ddl: plan.ddl }),
});

const parseJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  const rawText = await request.text();
  if (rawText.trim().length === 0) {
    return { ok: true, data: {} };
  }
  try {
    return { ok: true, data: JSON.parse(rawText) as unknown };
  } catch {
    return { ok: false };
  }
};

const computeAuditChain = async (
  deps: Batch4RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  recordId: string,
  details: unknown
): Promise<{
  readonly prevChecksum: string;
  readonly auditChecksum: string;
}> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F17_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    actorId: principal.actorId,
    featureId: F17_FEATURE_ID,
    action,
    recordId,
    details,
  });
  return { prevChecksum, auditChecksum };
};

const appendAuditLedger = async (
  deps: Batch4RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  auditChecksum: string,
  prevChecksum: string,
  costUnits = 1
): Promise<void> => {
  await deps.repository.appendLedgerEntry({
    id: `led_${randomUUID()}`,
    tenantId: principal.tenantId,
    featureId: F17_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits,
    auditChecksum,
    prevChecksum,
  });
};

export const handleF17Loader = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Per-tenant rate limit exceeded.",
        },
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  const stream = url.searchParams.get("stream") === "1";
  const rawLimit = url.searchParams.get("limit");
  const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit >= 1
      ? Math.min(parsedLimit, 200)
      : 50;

  if (id && id.length > 0) {
    const record = await deps.repository.findById(
      F17_MODEL_KEY,
      auth.principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "NOT_FOUND",
            message: "Storage partition record not found for tenant.",
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }
    const records = [record];
    if (stream) {
      return createSseProgressResponse([
        {
          id: "1",
          event: "progress",
          data: {
            contractId: F17_CONTRACT_ID,
            featureId: F17_FEATURE_ID,
            stage: "lookup",
            recordId: record.id,
          },
        },
        {
          id: "2",
          event: "complete",
          data: {
            contractId: F17_CONTRACT_ID,
            featureId: F17_FEATURE_ID,
            record,
            items: records,
            records,
            serverMs: measureServerMs(startMs),
          },
        },
      ]);
    }
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        record,
        items: records,
        records,
        count: records.length,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const records = await deps.repository.listByTenant(
    F17_MODEL_KEY,
    auth.principal.tenantId,
    limit
  );
  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F17_FEATURE_ID,
    20
  );

  if (stream) {
    return createSseProgressResponse([
      {
        id: "1",
        event: "progress",
        data: {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          stage: "catalog_scan",
          tenantId: auth.principal.tenantId,
        },
      },
      {
        id: "2",
        event: "complete",
        data: {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          items: records,
          records,
          count: records.length,
          serverMs: measureServerMs(startMs),
        },
      },
    ]);
  }

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  return buildNoStoreJsonResponse(
    {
      contractId: F17_CONTRACT_ID,
      featureId: F17_FEATURE_ID,
      items: records,
      records,
      ledger,
      count: records.length,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF17Action = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();

  if (
    method !== "POST" &&
    method !== "PUT" &&
    method !== "PATCH" &&
    method !== "DELETE"
  ) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `HTTP method ${method} is not supported.`,
        },
        serverMs: measureServerMs(startMs),
      },
      405
    );
  }

  const requiredRole = method === "DELETE" ? "admin" : "editor";
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole,
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: "Per-tenant rate limit exceeded.",
        },
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      429
    );
  }

  const url = new URL(request.url);
  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  if (method === "DELETE") {
    const bodyObj =
      parsedBody.data && typeof parsedBody.data === "object"
        ? (parsedBody.data as Record<string, unknown>)
        : {};
    const idFromQuery = url.searchParams.get("id")?.trim() ?? "";
    const idFromBody = typeof bodyObj.id === "string" ? bodyObj.id.trim() : "";
    const targetId = idFromQuery || idFromBody;
    if (!targetId) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "VALIDATION_ERROR",
            message: "Record id is required for DELETE.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      F17_MODEL_KEY,
      auth.principal.tenantId,
      targetId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "NOT_FOUND",
            message: "Storage partition record not found for tenant.",
          },
          serverMs: measureServerMs(startMs),
        },
        404
      );
    }

    const { prevChecksum, auditChecksum } = await computeAuditChain(
      deps,
      auth.principal,
      "SOFT_DELETE",
      targetId,
      { deleted: true }
    );
    await appendAuditLedger(
      deps,
      auth.principal,
      "SOFT_DELETE",
      auditChecksum,
      prevChecksum,
      1
    );

    const event = buildCloudEvent({
      type: F17_EVENT_TYPE,
      source: F17_ROUTE_SOURCE,
      subject: `${auth.principal.tenantId}/${targetId}`,
      data: {
        action: "SOFT_DELETE",
        recordId: targetId,
        tenantId: auth.principal.tenantId,
        auditChecksum,
      },
      traceparent: request.headers.get("traceparent") ?? undefined,
    });

    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        id: targetId,
        deleted: true,
        status: "DELETED",
        auditChecksum,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  const validated = f17PartitionRequestSchema.safeParse(parsedBody.data);
  if (!validated.success) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid storage partition request payload.",
          issues: validated.error.issues,
        },
        serverMs: measureServerMs(startMs),
      },
      400
    );
  }

  const input = validated.data;

  if (method === "PUT" || method === "PATCH") {
    const targetId = input.id ?? url.searchParams.get("id")?.trim() ?? "";
    if (!targetId || input.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "VALIDATION_ERROR",
            message:
              "Both id and expectedVersion are required for optimistic update.",
          },
          serverMs: measureServerMs(startMs),
        },
        400
      );
    }

    const plan = computeStoragePartitionPlan(auth.principal.tenantId, input);
    const manifest = buildBackupManifest(auth.principal.tenantId, plan);
    const backupSignature = signBackupManifest(manifest, deps.encryptionSecret);
    const payloadJson = { input, plan, manifest };

    const { prevChecksum, auditChecksum } = await computeAuditChain(
      deps,
      auth.principal,
      "UPDATE_PARTITION_PLAN",
      targetId,
      { payloadJson, backupSignature, expectedVersion: input.expectedVersion }
    );

    const updateResult = await deps.repository.updateOptimistic(F17_MODEL_KEY, {
      id: targetId,
      tenantId: auth.principal.tenantId,
      expectedVersion: input.expectedVersion,
      status: "ACTIVE",
      payloadJson,
      extraMetaJson: {
        backupSignature,
        manifest,
        pitrBackupUri: plan.pitrBackupUri,
      },
      auditChecksum,
      degraded: false,
    });

    if (!updateResult.updated || !updateResult.record) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "VERSION_CONFLICT",
            message:
              "Optimistic locking conflict: record missing or version mismatch.",
          },
          id: targetId,
          expectedVersion: input.expectedVersion,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    await appendAuditLedger(
      deps,
      auth.principal,
      "UPDATE_PARTITION_PLAN",
      auditChecksum,
      prevChecksum,
      1
    );

    const event = buildCloudEvent({
      type: F17_EVENT_TYPE,
      source: F17_ROUTE_SOURCE,
      subject: `${auth.principal.tenantId}/${updateResult.record.id}`,
      data: {
        action: "UPDATE_PARTITION_PLAN",
        recordId: updateResult.record.id,
        tenantId: auth.principal.tenantId,
        version: updateResult.record.version,
        partitionTableName: plan.partitionTableName,
        pitrBackupUri: plan.pitrBackupUri,
        backupSignature,
        auditChecksum,
      },
      traceparent: request.headers.get("traceparent") ?? undefined,
    });

    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        record: updateResult.record,
        plan,
        manifest,
        backupSignature,
        auditChecksum,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  // POST
  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    `f17_${randomUUID()}`;

  const requestHash = sha256Canonical({
    tenantId: auth.principal.tenantId,
    tableName: input.tableName,
    bucketCount: input.bucketCount,
    partitionMonth: input.partitionMonth,
    retentionDays: input.retentionDays,
    estimatedRowCount: input.estimatedRowCount,
    objectStorePrefix: input.objectStorePrefix,
  });

  const existing = await deps.repository.findByIdempotencyKey(
    F17_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingMeta =
      existing.extraMetaJson && typeof existing.extraMetaJson === "object"
        ? (existing.extraMetaJson as Record<string, unknown>)
        : null;
    const storedHash =
      existingMeta && typeof existingMeta.requestHash === "string"
        ? existingMeta.requestHash
        : null;
    if (storedHash !== null && storedHash !== requestHash) {
      return buildNoStoreJsonResponse(
        {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          error: {
            code: "IDEMPOTENCY_CONFLICT",
            message:
              "Idempotency-Key was already used with a different request payload.",
          },
          idempotencyKey,
          serverMs: measureServerMs(startMs),
        },
        409
      );
    }

    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        idempotentReplay: true,
        replayed: true,
        record: existing,
        backupSignature:
          existingMeta && typeof existingMeta.backupSignature === "string"
            ? existingMeta.backupSignature
            : undefined,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  }

  if (deps.circuitBreaker.isOpen(auth.principal.tenantId)) {
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        degraded: true,
        circuitOpen: true,
        error: {
          code: "CIRCUIT_BREAKER_OPEN",
          message:
            "Storage partitioning circuit breaker is open for this tenant.",
        },
        serverMs: measureServerMs(startMs),
      },
      503
    );
  }

  if (input.simulateUpstreamFailure === true) {
    const opened = deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    return buildNoStoreJsonResponse(
      {
        contractId: F17_CONTRACT_ID,
        featureId: F17_FEATURE_ID,
        degraded: true,
        circuitOpen: opened,
        error: {
          code: "UPSTREAM_OBJECT_STORE_FAILURE",
          message: "Simulated upstream object-store backup failure.",
        },
        serverMs: measureServerMs(startMs),
      },
      503
    );
  }

  deps.circuitBreaker.recordSuccess(auth.principal.tenantId);

  const plan = computeStoragePartitionPlan(auth.principal.tenantId, input);
  const manifest = buildBackupManifest(auth.principal.tenantId, plan);
  const backupSignature = signBackupManifest(manifest, deps.encryptionSecret);
  const recordId = input.id ?? `f17_${randomUUID()}`;
  const payloadJson = { input, plan, manifest };

  const { prevChecksum, auditChecksum } = await computeAuditChain(
    deps,
    auth.principal,
    "CREATE_PARTITION_PLAN",
    recordId,
    { payloadJson, backupSignature, idempotencyKey }
  );

  const record = await deps.repository.createRecord(F17_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson,
    extraMetaJson: {
      requestHash,
      backupSignature,
      manifest,
      pitrBackupUri: plan.pitrBackupUri,
    },
    auditChecksum,
    degraded: false,
  });

  await appendAuditLedger(
    deps,
    auth.principal,
    "CREATE_PARTITION_PLAN",
    auditChecksum,
    prevChecksum,
    1
  );

  const event = buildCloudEvent({
    type: F17_EVENT_TYPE,
    source: F17_ROUTE_SOURCE,
    subject: `${auth.principal.tenantId}/${record.id}`,
    data: {
      action: "CREATE_PARTITION_PLAN",
      recordId: record.id,
      tenantId: auth.principal.tenantId,
      partitionTableName: plan.partitionTableName,
      pitrBackupUri: plan.pitrBackupUri,
      backupSignature,
      auditChecksum,
    },
    traceparent: request.headers.get("traceparent") ?? undefined,
  });

  if (input.streamSse === true) {
    return createSseProgressResponse([
      {
        id: "1",
        event: "partition.planned",
        data: {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          partitionTableName: plan.partitionTableName,
          planningMs: plan.planningMs,
        },
      },
      {
        id: "2",
        event: "backup.signed",
        data: {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          pitrBackupUri: plan.pitrBackupUri,
          backupSignature,
        },
      },
      {
        id: "3",
        event: "partition.persisted",
        data: {
          contractId: F17_CONTRACT_ID,
          featureId: F17_FEATURE_ID,
          record,
          plan,
          manifest,
          backupSignature,
          auditChecksum,
          event,
          serverMs: measureServerMs(startMs),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      contractId: F17_CONTRACT_ID,
      featureId: F17_FEATURE_ID,
      idempotentReplay: false,
      record,
      plan,
      manifest,
      backupSignature,
      auditChecksum,
      event,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startMs),
    },
    201
  );
};

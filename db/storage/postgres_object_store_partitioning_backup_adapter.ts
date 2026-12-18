import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

export const STORAGE_PARTITION_FEATURE_ID = "R05-F17" as const;
export const STORAGE_PARTITION_ROUTE =
  "/api/v2/rj_webstudio/postgres-object-store-partitioning-backup" as const;
export const STORAGE_PARTITION_ENTITY =
  "rj_webstudio_storage_partition_catalog_f17" as const;
export const STORAGE_PARTITION_EVENT_TYPE =
  "com.atelier.r05.postgres_object_store_partitioning_backup.v1" as const;
export const CORE_UNIQUE_CONTRACT_VERSION = "internal.core.v1" as const;
export const STORAGE_PARTITION_P95_SLA_MS = 90 as const;

export type BackupMode = "full" | "incremental" | "wal_archive";
export type PartitionGranularity = "monthly" | "daily";
export type ObjectStoreProvider = "s3" | "gcs";
export type StorageOperation =
  | "partition_plan"
  | "backup_snapshot"
  | "backup_verify"
  | "pitr_plan";
export type RebacRole = "storage_admin" | "backup_operator" | "viewer";

export interface CoreUniqueStorageRequest {
  contractVersion: typeof CORE_UNIQUE_CONTRACT_VERSION;
  operation: StorageOperation;
  tenantId: string;
  actorId: string;
  tableName: string;
  timestampIso: string;
  shardCount: number;
  retentionDays: number;
  backupMode: BackupMode;
  idempotencyKey: string;
  granularity: PartitionGranularity;
  objectStoreProvider: ObjectStoreProvider;
  bucketName: string;
  targetTenantId?: string;
  snapshotId?: string;
  snapshotPayload?: string;
  expectedChecksumSha256?: string;
  pitrTargetIso?: string;
  simulateControlPlaneOutage?: boolean;
}

export interface ValidationFailure {
  ok: false;
  code: "VALIDATION_ERROR";
  status: 400;
  errors: string[];
}

export interface ValidationSuccess {
  ok: true;
  value: CoreUniqueStorageRequest;
}

export type ValidationResult = ValidationFailure | ValidationSuccess;

export interface StoragePartitionPlan {
  entity: typeof STORAGE_PARTITION_ENTITY;
  tenantId: string;
  tableName: string;
  shardCount: number;
  hashBucket: number;
  tenantHashSha256: string;
  granularity: PartitionGranularity;
  partitionKey: string;
  parentHashPartition: string;
  rangeStartIso: string;
  rangeEndIso: string;
  retentionDays: number;
  retentionExpiresAtIso: string;
  objectStoreProvider: ObjectStoreProvider;
  objectStorePrefix: string;
  postgresDdl: string[];
  degraded: boolean;
  fallbackReason: string | null;
}

export interface BackupSnapshotRecord {
  snapshotId: string;
  entity: typeof STORAGE_PARTITION_ENTITY;
  tenantId: string;
  actorId: string;
  tableName: string;
  partitionKey: string;
  hashBucket: number;
  backupMode: BackupMode;
  timestampIso: string;
  objectStorePrefix: string;
  objectKey: string;
  checksumSha256: string;
  payloadDigestSha256: string;
  walLsnStart: string;
  walLsnEnd: string;
  pitrWindowStartIso: string;
  pitrWindowEndIso: string;
  retentionDays: number;
  retentionExpiresAtIso: string;
  sizeBytes: number;
  status: "completed" | "queued_local_manifest";
  degraded: boolean;
  fallbackReason: string | null;
}

export interface BackupChecksumVerificationResult {
  valid: boolean;
  snapshotId: string;
  tenantId: string;
  expectedChecksumSha256: string;
  computedChecksumSha256: string;
  pitrWindowStartIso: string;
  pitrWindowEndIso: string;
  pitrWindowValid: boolean;
  reason: string | null;
}

export interface PitrRecoveryPlan {
  tenantId: string;
  tableName: string;
  partitionKey: string;
  baseSnapshotId: string;
  recoveryTargetTimeIso: string;
  pitrWindowStartIso: string;
  pitrWindowEndIso: string;
  pitrWindowValid: boolean;
  walArchivePrefix: string;
  walLsnStart: string;
  walLsnEnd: string;
  estimatedRtoSeconds: number;
  steps: string[];
  degraded: boolean;
  fallbackReason: string | null;
}

export interface StorageCatalogEntry {
  catalogId: string;
  entity: typeof STORAGE_PARTITION_ENTITY;
  tenantId: string;
  actorId: string;
  tableName: string;
  partitionKey: string;
  hashBucket: number;
  objectStorePrefix: string;
  backupMode: BackupMode;
  retentionDays: number;
  retentionExpiresAtIso: string;
  partitionPlan: StoragePartitionPlan;
  latestSnapshot: BackupSnapshotRecord | null;
  degraded: boolean;
  fallbackReason: string | null;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface StorageCloudEventData {
  featureId: typeof STORAGE_PARTITION_FEATURE_ID;
  entity: typeof STORAGE_PARTITION_ENTITY;
  contractVersion: typeof CORE_UNIQUE_CONTRACT_VERSION;
  operation: StorageOperation;
  tenantId: string;
  actorId: string;
  tableName: string;
  partitionKey: string;
  hashBucket: number;
  objectStorePrefix: string;
  backupMode: BackupMode;
  snapshotId: string | null;
  checksumSha256: string | null;
  degraded: boolean;
  fallbackReason: string | null;
  idempotencyKey: string;
}

export interface StorageCloudEvent {
  specversion: "1.0";
  id: string;
  type: typeof STORAGE_PARTITION_EVENT_TYPE;
  source: typeof STORAGE_PARTITION_ROUTE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: StorageCloudEventData;
}

export interface AdapterErrorResponse {
  ok: false;
  status: 400 | 403 | 404 | 409 | 422;
  code:
    | "VALIDATION_ERROR"
    | "TENANT_ACCESS_DENIED"
    | "SNAPSHOT_NOT_FOUND"
    | "IDEMPOTENCY_CONFLICT"
    | "PITR_WINDOW_OUT_OF_RANGE";
  message: string;
  details?: string[];
  entity: typeof STORAGE_PARTITION_ENTITY;
  contractVersion: typeof CORE_UNIQUE_CONTRACT_VERSION;
}

export interface AdapterSuccessResponse {
  ok: true;
  status: 200 | 201;
  entity: typeof STORAGE_PARTITION_ENTITY;
  contractVersion: typeof CORE_UNIQUE_CONTRACT_VERSION;
  operation: StorageOperation;
  replayed: boolean;
  degraded: boolean;
  fallbackReason: string | null;
  partitionPlan: StoragePartitionPlan;
  snapshot: BackupSnapshotRecord | null;
  verification: BackupChecksumVerificationResult | null;
  pitrPlan: PitrRecoveryPlan | null;
  catalogEntry: StorageCatalogEntry;
  event: StorageCloudEvent | null;
}

export type AdapterResult = AdapterErrorResponse | AdapterSuccessResponse;

export interface RebacGrant {
  actorId: string;
  tenantIds: string[];
  role: RebacRole;
}

export interface ControlPlaneStatusProvider {
  isAvailable: () => boolean;
}

export interface StoragePartitionAdapterOptions {
  rebacGrants?: RebacGrant[];
  controlPlane?: ControlPlaneStatusProvider;
  onEvent?: (event: StorageCloudEvent) => void;
}

export interface CatalogLookupQuery {
  tenantId: string;
  actorId: string;
  partitionKey?: string;
  snapshotId?: string;
  tableName?: string;
  targetTenantId?: string;
}

export interface CatalogLookupSuccess {
  ok: true;
  status: 200;
  entity: typeof STORAGE_PARTITION_ENTITY;
  contractVersion: typeof CORE_UNIQUE_CONTRACT_VERSION;
  tenantId: string;
  count: number;
  items: StorageCatalogEntry[];
  snapshot: BackupSnapshotRecord | null;
}

export type CatalogLookupResult = CatalogLookupSuccess | AdapterErrorResponse;

interface IdempotencyRecord {
  requestFingerprint: string;
  response: AdapterSuccessResponse;
}

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const ACTOR_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.:@-]{1,127}$/;
const TABLE_NAME_PATTERN = /^[a-z][a-z0-9_]{1,62}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{8,128}$/;
const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/;
const ISO_UTC_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

const VALID_BACKUP_MODES = new Set<string>([
  "full",
  "incremental",
  "wal_archive",
]);
const VALID_GRANULARITIES = new Set<string>(["monthly", "daily"]);
const VALID_PROVIDERS = new Set<string>(["s3", "gcs"]);
const VALID_OPERATIONS = new Set<string>([
  "partition_plan",
  "backup_snapshot",
  "backup_verify",
  "pitr_plan",
]);

const DEFAULT_BUCKET_NAME = "rj-webstudio-storage";
const MS_PER_DAY = 86_400_000;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const pad2 = (value: number): string => {
  return value < 10 ? `0${value}` : String(value);
};

const parseStrictIsoDate = (value: string): Date | null => {
  if (!ISO_UTC_PATTERN.test(value)) {
    return null;
  }
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) {
    return null;
  }
  return new Date(parsed);
};

const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const formatWalLsn = (hashHex: string, offset: number): string => {
  const high = hashHex.slice(0, 2).toUpperCase();
  const baseLow = Number.parseInt(hashHex.slice(2, 10), 16);
  const lowHex = ((baseLow + offset) >>> 0)
    .toString(16)
    .toUpperCase()
    .padStart(8, "0");
  return `${Number.parseInt(high, 16).toString(16).toUpperCase()}/${lowHex}`;
};

export const validateCoreUniqueStorageRequest = (
  raw: unknown
): ValidationResult => {
  if (!isRecord(raw)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      errors: ["Request payload must be a JSON object."],
    };
  }

  const errors: string[] = [];

  const contractVersion = raw["contractVersion"];
  if (contractVersion !== CORE_UNIQUE_CONTRACT_VERSION) {
    errors.push(
      `contractVersion must equal '${CORE_UNIQUE_CONTRACT_VERSION}'.`
    );
  }

  const rawOperation =
    raw["operation"] === undefined ? "partition_plan" : raw["operation"];
  if (typeof rawOperation !== "string" || !VALID_OPERATIONS.has(rawOperation)) {
    errors.push(
      "operation must be one of 'partition_plan', 'backup_snapshot', 'backup_verify', or 'pitr_plan'."
    );
  }

  const tenantId = raw["tenantId"];
  if (typeof tenantId !== "string" || !TENANT_ID_PATTERN.test(tenantId)) {
    errors.push(
      "tenantId must be a 2-64 character alphanumeric identifier (allowing '_' and '-')."
    );
  }

  const actorId = raw["actorId"];
  if (typeof actorId !== "string" || !ACTOR_ID_PATTERN.test(actorId)) {
    errors.push("actorId must be a valid 2-128 character actor identifier.");
  }

  const tableName = raw["tableName"];
  if (typeof tableName !== "string" || !TABLE_NAME_PATTERN.test(tableName)) {
    errors.push(
      "tableName must be a lowercase Postgres identifier (2-63 chars, [a-z][a-z0-9_])."
    );
  }

  const timestampIso = raw["timestampIso"];
  if (
    typeof timestampIso !== "string" ||
    parseStrictIsoDate(timestampIso) === null
  ) {
    errors.push("timestampIso must be a valid ISO-8601 timestamp string.");
  }

  const shardCount = raw["shardCount"];
  if (
    typeof shardCount !== "number" ||
    !Number.isInteger(shardCount) ||
    shardCount < 1 ||
    shardCount > 1024
  ) {
    errors.push("shardCount must be an integer between 1 and 1024.");
  }

  const retentionDays = raw["retentionDays"];
  if (
    typeof retentionDays !== "number" ||
    !Number.isInteger(retentionDays) ||
    retentionDays < 1 ||
    retentionDays > 3650
  ) {
    errors.push("retentionDays must be an integer between 1 and 3650.");
  }

  const backupMode = raw["backupMode"];
  if (typeof backupMode !== "string" || !VALID_BACKUP_MODES.has(backupMode)) {
    errors.push(
      "backupMode must be one of 'full', 'incremental', or 'wal_archive'."
    );
  }

  const idempotencyKey = raw["idempotencyKey"];
  if (
    typeof idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)
  ) {
    errors.push(
      "idempotencyKey must be an 8-128 character string ([a-zA-Z0-9_.:-])."
    );
  }

  const rawGranularity =
    raw["granularity"] === undefined ? "monthly" : raw["granularity"];
  if (
    typeof rawGranularity !== "string" ||
    !VALID_GRANULARITIES.has(rawGranularity)
  ) {
    errors.push("granularity must be 'monthly' or 'daily'.");
  }

  const rawProvider =
    raw["objectStoreProvider"] === undefined
      ? "s3"
      : raw["objectStoreProvider"];
  if (typeof rawProvider !== "string" || !VALID_PROVIDERS.has(rawProvider)) {
    errors.push("objectStoreProvider must be 's3' or 'gcs'.");
  }

  const rawBucketName =
    raw["bucketName"] === undefined ? DEFAULT_BUCKET_NAME : raw["bucketName"];
  if (
    typeof rawBucketName !== "string" ||
    !BUCKET_NAME_PATTERN.test(rawBucketName)
  ) {
    errors.push(
      "bucketName must be a valid 3-63 character lowercase S3/GCS bucket name."
    );
  }

  const targetTenantId = raw["targetTenantId"];
  if (
    targetTenantId !== undefined &&
    (typeof targetTenantId !== "string" ||
      !TENANT_ID_PATTERN.test(targetTenantId))
  ) {
    errors.push(
      "targetTenantId, when provided, must be a valid tenant identifier."
    );
  }

  const snapshotId = raw["snapshotId"];
  if (
    snapshotId !== undefined &&
    (typeof snapshotId !== "string" || snapshotId.trim().length < 4)
  ) {
    errors.push("snapshotId, when provided, must be a non-empty string.");
  }

  const snapshotPayload = raw["snapshotPayload"];
  if (snapshotPayload !== undefined && typeof snapshotPayload !== "string") {
    errors.push("snapshotPayload, when provided, must be a string.");
  }

  const expectedChecksumSha256 = raw["expectedChecksumSha256"];
  if (
    expectedChecksumSha256 !== undefined &&
    (typeof expectedChecksumSha256 !== "string" ||
      !SHA256_HEX_PATTERN.test(expectedChecksumSha256))
  ) {
    errors.push(
      "expectedChecksumSha256, when provided, must be a 64-character lowercase hex SHA-256 digest."
    );
  }

  const pitrTargetIso = raw["pitrTargetIso"];
  if (
    pitrTargetIso !== undefined &&
    (typeof pitrTargetIso !== "string" ||
      parseStrictIsoDate(pitrTargetIso) === null)
  ) {
    errors.push(
      "pitrTargetIso, when provided, must be a valid ISO-8601 timestamp."
    );
  }

  const simulateControlPlaneOutage = raw["simulateControlPlaneOutage"];
  if (
    simulateControlPlaneOutage !== undefined &&
    typeof simulateControlPlaneOutage !== "boolean"
  ) {
    errors.push(
      "simulateControlPlaneOutage, when provided, must be a boolean."
    );
  }

  if (errors.length > 0) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: 400,
      errors,
    };
  }

  return {
    ok: true,
    value: {
      contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      operation: rawOperation as StorageOperation,
      tenantId: tenantId as string,
      actorId: actorId as string,
      tableName: tableName as string,
      timestampIso: timestampIso as string,
      shardCount: shardCount as number,
      retentionDays: retentionDays as number,
      backupMode: backupMode as BackupMode,
      idempotencyKey: idempotencyKey as string,
      granularity: rawGranularity as PartitionGranularity,
      objectStoreProvider: rawProvider as ObjectStoreProvider,
      bucketName: rawBucketName as string,
      targetTenantId: targetTenantId as string | undefined,
      snapshotId: snapshotId as string | undefined,
      snapshotPayload: snapshotPayload as string | undefined,
      expectedChecksumSha256: expectedChecksumSha256 as string | undefined,
      pitrTargetIso: pitrTargetIso as string | undefined,
      simulateControlPlaneOutage: simulateControlPlaneOutage as
        | boolean
        | undefined,
    },
  };
};

export interface ResolvePartitionInput {
  tenantId: string;
  tableName: string;
  timestampIso: string;
  shardCount: number;
  retentionDays: number;
  granularity?: PartitionGranularity;
  objectStoreProvider?: ObjectStoreProvider;
  bucketName?: string;
  degraded?: boolean;
  fallbackReason?: string | null;
}

export const computeTenantHashBucket = (
  tenantId: string,
  shardCount: number
): { hashBucket: number; tenantHashSha256: string } => {
  if (!Number.isInteger(shardCount) || shardCount < 1) {
    throw new Error("shardCount must be a positive integer.");
  }
  const tenantHashSha256 = sha256Hex(tenantId);
  const hashPrefix = BigInt(`0x${tenantHashSha256.slice(0, 16)}`);
  const hashBucket = Number(hashPrefix % BigInt(shardCount));
  return { hashBucket, tenantHashSha256 };
};

export const resolveStoragePartition = (
  input: ResolvePartitionInput
): StoragePartitionPlan => {
  const date = parseStrictIsoDate(input.timestampIso);
  if (date === null) {
    throw new Error(
      "Invalid timestampIso supplied to resolveStoragePartition."
    );
  }

  const granularity = input.granularity ?? "monthly";
  const provider = input.objectStoreProvider ?? "s3";
  const bucketName = input.bucketName ?? DEFAULT_BUCKET_NAME;
  const degraded = input.degraded ?? false;
  const fallbackReason = degraded
    ? (input.fallbackReason ?? "OBJECT_STORE_CONTROL_PLANE_UNAVAILABLE")
    : null;

  const { hashBucket, tenantHashSha256 } = computeTenantHashBucket(
    input.tenantId,
    input.shardCount
  );

  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const yyyy = String(year);
  const mm = pad2(month);
  const dd = pad2(day);

  let timeSuffix: string;
  let rangeStart: Date;
  let rangeEnd: Date;
  let pathDateSegment: string;

  if (granularity === "daily") {
    timeSuffix = `${yyyy}_${mm}_${dd}`;
    rangeStart = new Date(Date.UTC(year, month - 1, day, 0, 0, 0, 0));
    rangeEnd = new Date(Date.UTC(year, month - 1, day + 1, 0, 0, 0, 0));
    pathDateSegment = `${yyyy}/${mm}/${dd}/`;
  } else {
    timeSuffix = `${yyyy}_${mm}`;
    rangeStart = new Date(Date.UTC(year, month - 1, 1, 0, 0, 0, 0));
    rangeEnd = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
    pathDateSegment = `${yyyy}/${mm}/`;
  }

  const parentHashPartition = `${input.tableName}_p${hashBucket}`;
  const partitionKey = `${input.tableName}_p${hashBucket}_${timeSuffix}`;
  const rangeStartIso = rangeStart.toISOString();
  const rangeEndIso = rangeEnd.toISOString();
  const retentionExpiresAtIso = new Date(
    date.getTime() + input.retentionDays * MS_PER_DAY
  ).toISOString();

  const scheme = degraded ? "local-spool" : provider === "gcs" ? "gs" : "s3";
  const objectStorePrefix = `${scheme}://${bucketName}/tenant-shard-${hashBucket}/${pathDateSegment}`;

  const postgresDdl: string[] = [
    `CREATE TABLE IF NOT EXISTS "${parentHashPartition}" PARTITION OF "${input.tableName}" FOR VALUES WITH (MODULUS ${input.shardCount}, REMAINDER ${hashBucket}) PARTITION BY RANGE (created_at);`,
    `CREATE TABLE IF NOT EXISTS "${partitionKey}" PARTITION OF "${parentHashPartition}" FOR VALUES FROM ('${rangeStartIso}') TO ('${rangeEndIso}');`,
    `CREATE INDEX IF NOT EXISTS "idx_${partitionKey}_tenant_created" ON "${partitionKey}" (tenant_id, created_at DESC);`,
  ];

  return {
    entity: STORAGE_PARTITION_ENTITY,
    tenantId: input.tenantId,
    tableName: input.tableName,
    shardCount: input.shardCount,
    hashBucket,
    tenantHashSha256,
    granularity,
    partitionKey,
    parentHashPartition,
    rangeStartIso,
    rangeEndIso,
    retentionDays: input.retentionDays,
    retentionExpiresAtIso,
    objectStoreProvider: provider,
    objectStorePrefix,
    postgresDdl,
    degraded,
    fallbackReason,
  };
};

const computeSnapshotChecksum = (params: {
  tenantId: string;
  tableName: string;
  partitionKey: string;
  backupMode: BackupMode;
  timestampIso: string;
  objectKey: string;
  payloadDigestSha256: string;
  walLsnStart: string;
  walLsnEnd: string;
}): string => {
  const canonical = [
    CORE_UNIQUE_CONTRACT_VERSION,
    STORAGE_PARTITION_ENTITY,
    params.tenantId,
    params.tableName,
    params.partitionKey,
    params.backupMode,
    params.timestampIso,
    params.objectKey,
    params.payloadDigestSha256,
    params.walLsnStart,
    params.walLsnEnd,
  ].join("|");
  return sha256Hex(canonical);
};

export interface CreateBackupSnapshotInput {
  partitionPlan: StoragePartitionPlan;
  actorId: string;
  backupMode: BackupMode;
  timestampIso: string;
  snapshotPayload?: string;
  snapshotId?: string;
}

export const createBackupSnapshot = (
  input: CreateBackupSnapshotInput
): BackupSnapshotRecord => {
  const date = parseStrictIsoDate(input.timestampIso);
  if (date === null) {
    throw new Error("Invalid timestampIso supplied to createBackupSnapshot.");
  }

  const payload =
    input.snapshotPayload ??
    `${input.partitionPlan.tenantId}:${input.partitionPlan.partitionKey}:${input.backupMode}:${input.timestampIso}`;
  const payloadDigestSha256 = sha256Hex(payload);
  const compactTimestamp = date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
  const extension = input.partitionPlan.degraded ? "manifest.json" : "tar.zst";
  const objectKey = `${input.partitionPlan.objectStorePrefix}${input.partitionPlan.partitionKey}_${input.backupMode}_${compactTimestamp}.${extension}`;

  const walSeed = sha256Hex(
    `${input.partitionPlan.partitionKey}:${input.timestampIso}`
  );
  const walLsnStart = formatWalLsn(walSeed, 0);
  const walLsnEnd = formatWalLsn(walSeed, 4096);

  const pitrWindowStartIso = new Date(
    date.getTime() - input.partitionPlan.retentionDays * MS_PER_DAY
  ).toISOString();
  const pitrWindowEndIso = date.toISOString();

  const checksumSha256 = computeSnapshotChecksum({
    tenantId: input.partitionPlan.tenantId,
    tableName: input.partitionPlan.tableName,
    partitionKey: input.partitionPlan.partitionKey,
    backupMode: input.backupMode,
    timestampIso: input.timestampIso,
    objectKey,
    payloadDigestSha256,
    walLsnStart,
    walLsnEnd,
  });

  const snapshotId =
    input.snapshotId ??
    `snap_${input.partitionPlan.hashBucket}_${checksumSha256.slice(0, 12)}`;

  return {
    snapshotId,
    entity: STORAGE_PARTITION_ENTITY,
    tenantId: input.partitionPlan.tenantId,
    actorId: input.actorId,
    tableName: input.partitionPlan.tableName,
    partitionKey: input.partitionPlan.partitionKey,
    hashBucket: input.partitionPlan.hashBucket,
    backupMode: input.backupMode,
    timestampIso: input.timestampIso,
    objectStorePrefix: input.partitionPlan.objectStorePrefix,
    objectKey,
    checksumSha256,
    payloadDigestSha256,
    walLsnStart,
    walLsnEnd,
    pitrWindowStartIso,
    pitrWindowEndIso,
    retentionDays: input.partitionPlan.retentionDays,
    retentionExpiresAtIso: input.partitionPlan.retentionExpiresAtIso,
    sizeBytes: Buffer.byteLength(payload, "utf8"),
    status: input.partitionPlan.degraded
      ? "queued_local_manifest"
      : "completed",
    degraded: input.partitionPlan.degraded,
    fallbackReason: input.partitionPlan.fallbackReason,
  };
};

export const verifyBackupChecksum = (
  snapshot: BackupSnapshotRecord,
  expectedChecksumSha256?: string,
  snapshotPayloadOverride?: string
): BackupChecksumVerificationResult => {
  const effectivePayloadDigest =
    snapshotPayloadOverride !== undefined
      ? sha256Hex(snapshotPayloadOverride)
      : snapshot.payloadDigestSha256;

  const computedChecksumSha256 = computeSnapshotChecksum({
    tenantId: snapshot.tenantId,
    tableName: snapshot.tableName,
    partitionKey: snapshot.partitionKey,
    backupMode: snapshot.backupMode,
    timestampIso: snapshot.timestampIso,
    objectKey: snapshot.objectKey,
    payloadDigestSha256: effectivePayloadDigest,
    walLsnStart: snapshot.walLsnStart,
    walLsnEnd: snapshot.walLsnEnd,
  });

  const targetExpected = expectedChecksumSha256 ?? snapshot.checksumSha256;
  const expectedBuf = Buffer.from(targetExpected, "utf8");
  const computedBuf = Buffer.from(computedChecksumSha256, "utf8");
  const checksumMatches =
    expectedBuf.length === computedBuf.length &&
    timingSafeEqual(expectedBuf, computedBuf);

  const startMs = Date.parse(snapshot.pitrWindowStartIso);
  const endMs = Date.parse(snapshot.pitrWindowEndIso);
  const pitrWindowValid =
    !Number.isNaN(startMs) && !Number.isNaN(endMs) && startMs <= endMs;

  const valid = checksumMatches && pitrWindowValid;
  let reason: string | null = null;
  if (!checksumMatches) {
    reason = "CHECKSUM_MISMATCH";
  } else if (!pitrWindowValid) {
    reason = "INVALID_PITR_WINDOW";
  }

  return {
    valid,
    snapshotId: snapshot.snapshotId,
    tenantId: snapshot.tenantId,
    expectedChecksumSha256: targetExpected,
    computedChecksumSha256,
    pitrWindowStartIso: snapshot.pitrWindowStartIso,
    pitrWindowEndIso: snapshot.pitrWindowEndIso,
    pitrWindowValid,
    reason,
  };
};

export const buildPitrRecoveryPlan = (
  snapshot: BackupSnapshotRecord,
  recoveryTargetTimeIso: string
): PitrRecoveryPlan => {
  const targetMs = Date.parse(recoveryTargetTimeIso);
  const startMs = Date.parse(snapshot.pitrWindowStartIso);
  const endMs = Date.parse(snapshot.pitrWindowEndIso);
  const pitrWindowValid =
    !Number.isNaN(targetMs) &&
    !Number.isNaN(startMs) &&
    !Number.isNaN(endMs) &&
    targetMs >= startMs &&
    targetMs <= endMs;

  const walArchivePrefix = `${snapshot.objectStorePrefix}wal/`;
  const estimatedRtoSeconds = snapshot.degraded ? 180 : 45;

  const steps: string[] = [
    `Verify base snapshot ${snapshot.snapshotId} checksum (${snapshot.checksumSha256.slice(0, 16)}...)`,
    `Restore partition ${snapshot.partitionKey} from ${snapshot.objectKey}`,
    `Replay WAL segments from ${walArchivePrefix} between LSN ${snapshot.walLsnStart} and ${snapshot.walLsnEnd}`,
    `Stop recovery at target timestamp ${recoveryTargetTimeIso} and promote standby`,
  ];

  return {
    tenantId: snapshot.tenantId,
    tableName: snapshot.tableName,
    partitionKey: snapshot.partitionKey,
    baseSnapshotId: snapshot.snapshotId,
    recoveryTargetTimeIso,
    pitrWindowStartIso: snapshot.pitrWindowStartIso,
    pitrWindowEndIso: snapshot.pitrWindowEndIso,
    pitrWindowValid,
    walArchivePrefix,
    walLsnStart: snapshot.walLsnStart,
    walLsnEnd: snapshot.walLsnEnd,
    estimatedRtoSeconds,
    steps,
    degraded: snapshot.degraded,
    fallbackReason: snapshot.fallbackReason,
  };
};

const computeRequestFingerprint = (
  request: CoreUniqueStorageRequest
): string => {
  return sha256Hex(
    JSON.stringify({
      contractVersion: request.contractVersion,
      operation: request.operation,
      tenantId: request.tenantId,
      actorId: request.actorId,
      tableName: request.tableName,
      timestampIso: request.timestampIso,
      shardCount: request.shardCount,
      retentionDays: request.retentionDays,
      backupMode: request.backupMode,
      granularity: request.granularity,
      objectStoreProvider: request.objectStoreProvider,
      bucketName: request.bucketName,
      targetTenantId: request.targetTenantId ?? null,
      snapshotId: request.snapshotId ?? null,
      snapshotPayload: request.snapshotPayload ?? null,
      expectedChecksumSha256: request.expectedChecksumSha256 ?? null,
      pitrTargetIso: request.pitrTargetIso ?? null,
    })
  );
};

export interface StoragePartitionAdapter {
  grantTenantAccess: (
    actorId: string,
    tenantId: string,
    role?: RebacRole
  ) => void;
  hasTenantAccess: (actorId: string, tenantId: string) => boolean;
  setControlPlaneAvailable: (available: boolean) => void;
  execute: (rawRequest: unknown) => AdapterResult;
  lookupCatalog: (query: CatalogLookupQuery) => CatalogLookupResult;
  getEmittedEvents: () => StorageCloudEvent[];
  getCatalogSize: () => number;
  seedCatalogEntry: (entry: StorageCatalogEntry) => void;
  clear: () => void;
}

export const createStoragePartitionAdapter = (
  options: StoragePartitionAdapterOptions = {}
): StoragePartitionAdapter => {
  const rebacMap = new Map<string, Set<string>>();
  const catalogByTenant = new Map<string, Map<string, StorageCatalogEntry>>();
  const partitionOwnersIndex = new Map<string, Set<string>>();
  const snapshotIndex = new Map<string, BackupSnapshotRecord>();
  const idempotencyLedger = new Map<string, IdempotencyRecord>();
  const emittedEvents: StorageCloudEvent[] = [];

  let localControlPlaneAvailable = true;

  if (options.rebacGrants !== undefined) {
    for (const grant of options.rebacGrants) {
      const existing = rebacMap.get(grant.actorId) ?? new Set<string>();
      for (const tid of grant.tenantIds) {
        existing.add(tid);
      }
      rebacMap.set(grant.actorId, existing);
    }
  }

  const grantTenantAccess = (
    actorId: string,
    tenantId: string,
    _role: RebacRole = "storage_admin"
  ): void => {
    const existing = rebacMap.get(actorId) ?? new Set<string>();
    existing.add(tenantId);
    rebacMap.set(actorId, existing);
  };

  const hasTenantAccess = (actorId: string, tenantId: string): boolean => {
    const allowed = rebacMap.get(actorId);
    if (allowed !== undefined) {
      return allowed.has(tenantId);
    }
    return false;
  };

  const setControlPlaneAvailable = (available: boolean): void => {
    localControlPlaneAvailable = available;
  };

  const isControlPlaneAvailable = (simulateOutage?: boolean): boolean => {
    if (simulateOutage === true) {
      return false;
    }
    if (options.controlPlane !== undefined) {
      return options.controlPlane.isAvailable();
    }
    return localControlPlaneAvailable;
  };

  const registerPartitionOwner = (
    partitionKey: string,
    tenantId: string
  ): void => {
    let owners = partitionOwnersIndex.get(partitionKey);
    if (owners === undefined) {
      owners = new Set<string>();
      partitionOwnersIndex.set(partitionKey, owners);
    }
    owners.add(tenantId);
  };

  const emitCloudEvent = (
    request: CoreUniqueStorageRequest,
    plan: StoragePartitionPlan,
    snapshot: BackupSnapshotRecord | null
  ): StorageCloudEvent => {
    const event: StorageCloudEvent = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      type: STORAGE_PARTITION_EVENT_TYPE,
      source: STORAGE_PARTITION_ROUTE,
      subject: `${request.tenantId}/${plan.partitionKey}`,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: STORAGE_PARTITION_FEATURE_ID,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        operation: request.operation,
        tenantId: request.tenantId,
        actorId: request.actorId,
        tableName: request.tableName,
        partitionKey: plan.partitionKey,
        hashBucket: plan.hashBucket,
        objectStorePrefix: plan.objectStorePrefix,
        backupMode: request.backupMode,
        snapshotId: snapshot?.snapshotId ?? null,
        checksumSha256: snapshot?.checksumSha256 ?? null,
        degraded: plan.degraded,
        fallbackReason: plan.fallbackReason,
        idempotencyKey: request.idempotencyKey,
      },
    };
    emittedEvents.push(event);
    if (options.onEvent !== undefined) {
      options.onEvent(event);
    }
    return event;
  };

  const upsertCatalogEntry = (
    request: CoreUniqueStorageRequest,
    plan: StoragePartitionPlan,
    snapshot: BackupSnapshotRecord | null
  ): StorageCatalogEntry => {
    let tenantPartitions = catalogByTenant.get(request.tenantId);
    if (tenantPartitions === undefined) {
      tenantPartitions = new Map<string, StorageCatalogEntry>();
      catalogByTenant.set(request.tenantId, tenantPartitions);
    }

    const nowIso = new Date().toISOString();
    const existing = tenantPartitions.get(plan.partitionKey);
    const entry: StorageCatalogEntry = {
      catalogId:
        existing?.catalogId ??
        `cat_${plan.hashBucket}_${sha256Hex(`${request.tenantId}:${plan.partitionKey}`).slice(0, 12)}`,
      entity: STORAGE_PARTITION_ENTITY,
      tenantId: request.tenantId,
      actorId: request.actorId,
      tableName: request.tableName,
      partitionKey: plan.partitionKey,
      hashBucket: plan.hashBucket,
      objectStorePrefix: plan.objectStorePrefix,
      backupMode: request.backupMode,
      retentionDays: request.retentionDays,
      retentionExpiresAtIso: plan.retentionExpiresAtIso,
      partitionPlan: plan,
      latestSnapshot: snapshot ?? existing?.latestSnapshot ?? null,
      degraded: plan.degraded,
      fallbackReason: plan.fallbackReason,
      createdAtIso: existing?.createdAtIso ?? nowIso,
      updatedAtIso: nowIso,
    };

    tenantPartitions.set(plan.partitionKey, entry);
    registerPartitionOwner(plan.partitionKey, request.tenantId);
    if (snapshot !== null) {
      snapshotIndex.set(snapshot.snapshotId, snapshot);
    }
    return entry;
  };

  const execute = (rawRequest: unknown): AdapterResult => {
    const validation = validateCoreUniqueStorageRequest(rawRequest);
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Core-Unique (internal.core.v1) schema validation failed.",
        details: validation.errors,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      };
    }

    const request = validation.value;

    // [SES-1] ReBAC tenant isolation & IDOR denial
    const effectiveTargetTenant = request.targetTenantId ?? request.tenantId;
    if (
      effectiveTargetTenant !== request.tenantId ||
      !hasTenantAccess(request.actorId, request.tenantId)
    ) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Actor '${request.actorId}' is not authorized to access tenant '${effectiveTargetTenant}'.`,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      };
    }

    // Cross-tenant IDOR check on snapshotId if referenced
    if (request.snapshotId !== undefined) {
      const existingSnap = snapshotIndex.get(request.snapshotId);
      if (
        existingSnap !== undefined &&
        existingSnap.tenantId !== request.tenantId
      ) {
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          message: `Snapshot '${request.snapshotId}' belongs to another tenant.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
    }

    // Idempotency check
    const idempotencyScopeKey = `${request.tenantId}:${request.idempotencyKey}`;
    const fingerprint = computeRequestFingerprint(request);
    const existingIdempotency = idempotencyLedger.get(idempotencyScopeKey);
    if (existingIdempotency !== undefined) {
      if (existingIdempotency.requestFingerprint !== fingerprint) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key '${request.idempotencyKey}' was already used with a different request payload.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      return {
        ...existingIdempotency.response,
        status: 200,
        replayed: true,
      };
    }

    // [SES-2] Control plane availability & degraded fallback
    const controlPlaneOk = isControlPlaneAvailable(
      request.simulateControlPlaneOutage
    );
    const degraded = !controlPlaneOk;
    const fallbackReason = degraded
      ? "OBJECT_STORE_CONTROL_PLANE_UNAVAILABLE"
      : null;

    const partitionPlan = resolveStoragePartition({
      tenantId: request.tenantId,
      tableName: request.tableName,
      timestampIso: request.timestampIso,
      shardCount: request.shardCount,
      retentionDays: request.retentionDays,
      granularity: request.granularity,
      objectStoreProvider: request.objectStoreProvider,
      bucketName: request.bucketName,
      degraded,
      fallbackReason,
    });

    let snapshot: BackupSnapshotRecord | null = null;
    let verification: BackupChecksumVerificationResult | null = null;
    let pitrPlan: PitrRecoveryPlan | null = null;
    let status: 200 | 201 = 201;

    if (request.operation === "partition_plan") {
      status = 201;
    } else if (request.operation === "backup_snapshot") {
      snapshot = createBackupSnapshot({
        partitionPlan,
        actorId: request.actorId,
        backupMode: request.backupMode,
        timestampIso: request.timestampIso,
        snapshotPayload: request.snapshotPayload,
        snapshotId: request.snapshotId,
      });
      status = 201;
    } else if (request.operation === "backup_verify") {
      const targetSnapshot =
        request.snapshotId !== undefined
          ? snapshotIndex.get(request.snapshotId)
          : (catalogByTenant
              .get(request.tenantId)
              ?.get(partitionPlan.partitionKey)?.latestSnapshot ?? undefined);

      if (targetSnapshot === undefined) {
        return {
          ok: false,
          status: 404,
          code: "SNAPSHOT_NOT_FOUND",
          message:
            "No backup snapshot found to verify for the requested partition.",
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      if (targetSnapshot.tenantId !== request.tenantId) {
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          message: `Snapshot '${targetSnapshot.snapshotId}' belongs to another tenant.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      snapshot = targetSnapshot;
      verification = verifyBackupChecksum(
        targetSnapshot,
        request.expectedChecksumSha256,
        request.snapshotPayload
      );
      status = 200;
    } else if (request.operation === "pitr_plan") {
      const baseSnapshot =
        request.snapshotId !== undefined
          ? snapshotIndex.get(request.snapshotId)
          : (catalogByTenant
              .get(request.tenantId)
              ?.get(partitionPlan.partitionKey)?.latestSnapshot ?? undefined);

      if (baseSnapshot === undefined) {
        return {
          ok: false,
          status: 404,
          code: "SNAPSHOT_NOT_FOUND",
          message: "No base backup snapshot found to generate a PITR plan.",
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      if (baseSnapshot.tenantId !== request.tenantId) {
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          message: `Snapshot '${baseSnapshot.snapshotId}' belongs to another tenant.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      const targetIso = request.pitrTargetIso ?? request.timestampIso;
      pitrPlan = buildPitrRecoveryPlan(baseSnapshot, targetIso);
      if (!pitrPlan.pitrWindowValid) {
        return {
          ok: false,
          status: 422,
          code: "PITR_WINDOW_OUT_OF_RANGE",
          message: `Target time '${targetIso}' falls outside PITR window [${pitrPlan.pitrWindowStartIso}, ${pitrPlan.pitrWindowEndIso}].`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      snapshot = baseSnapshot;
      status = 200;
    }

    const catalogEntry = upsertCatalogEntry(request, partitionPlan, snapshot);
    const event = emitCloudEvent(request, partitionPlan, snapshot);

    const response: AdapterSuccessResponse = {
      ok: true,
      status,
      entity: STORAGE_PARTITION_ENTITY,
      contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      operation: request.operation,
      replayed: false,
      degraded,
      fallbackReason,
      partitionPlan,
      snapshot,
      verification,
      pitrPlan,
      catalogEntry,
      event,
    };

    idempotencyLedger.set(idempotencyScopeKey, {
      requestFingerprint: fingerprint,
      response,
    });

    return response;
  };

  const lookupCatalog = (query: CatalogLookupQuery): CatalogLookupResult => {
    if (
      !TENANT_ID_PATTERN.test(query.tenantId) ||
      !ACTOR_ID_PATTERN.test(query.actorId)
    ) {
      return {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Valid tenantId and actorId are required for catalog lookup.",
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      };
    }

    const effectiveTarget = query.targetTenantId ?? query.tenantId;
    if (
      effectiveTarget !== query.tenantId ||
      !hasTenantAccess(query.actorId, query.tenantId)
    ) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Actor '${query.actorId}' is not authorized to read tenant '${effectiveTarget}'.`,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      };
    }

    if (query.snapshotId !== undefined) {
      const snap = snapshotIndex.get(query.snapshotId);
      if (snap !== undefined && snap.tenantId !== query.tenantId) {
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          message: `Snapshot '${query.snapshotId}' belongs to another tenant.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      const tenantMap = catalogByTenant.get(query.tenantId);
      const matchingEntry =
        snap !== undefined ? tenantMap?.get(snap.partitionKey) : undefined;
      return {
        ok: true,
        status: 200,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        tenantId: query.tenantId,
        count: matchingEntry !== undefined ? 1 : 0,
        items: matchingEntry !== undefined ? [matchingEntry] : [],
        snapshot: snap ?? null,
      };
    }

    if (query.partitionKey !== undefined) {
      const ownEntry = catalogByTenant
        .get(query.tenantId)
        ?.get(query.partitionKey);
      if (ownEntry !== undefined) {
        return {
          ok: true,
          status: 200,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
          tenantId: query.tenantId,
          count: 1,
          items: [ownEntry],
          snapshot: ownEntry.latestSnapshot,
        };
      }
      const owners = partitionOwnersIndex.get(query.partitionKey);
      if (
        owners !== undefined &&
        owners.size > 0 &&
        !owners.has(query.tenantId)
      ) {
        return {
          ok: false,
          status: 403,
          code: "TENANT_ACCESS_DENIED",
          message: `Partition '${query.partitionKey}' belongs to another tenant.`,
          entity: STORAGE_PARTITION_ENTITY,
          contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        };
      }
      return {
        ok: true,
        status: 200,
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
        tenantId: query.tenantId,
        count: 0,
        items: [],
        snapshot: null,
      };
    }

    const tenantEntries = catalogByTenant.get(query.tenantId);
    const items: StorageCatalogEntry[] = [];
    if (tenantEntries !== undefined) {
      for (const entry of tenantEntries.values()) {
        if (
          query.tableName === undefined ||
          entry.tableName === query.tableName
        ) {
          items.push(entry);
        }
      }
    }

    return {
      ok: true,
      status: 200,
      entity: STORAGE_PARTITION_ENTITY,
      contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      tenantId: query.tenantId,
      count: items.length,
      items,
      snapshot: null,
    };
  };

  const getEmittedEvents = (): StorageCloudEvent[] => {
    return [...emittedEvents];
  };

  const getCatalogSize = (): number => {
    let total = 0;
    for (const tenantMap of catalogByTenant.values()) {
      total += tenantMap.size;
    }
    return total;
  };

  const seedCatalogEntry = (entry: StorageCatalogEntry): void => {
    let tenantMap = catalogByTenant.get(entry.tenantId);
    if (tenantMap === undefined) {
      tenantMap = new Map<string, StorageCatalogEntry>();
      catalogByTenant.set(entry.tenantId, tenantMap);
    }
    tenantMap.set(entry.partitionKey, entry);
    registerPartitionOwner(entry.partitionKey, entry.tenantId);
    if (entry.latestSnapshot !== null) {
      snapshotIndex.set(entry.latestSnapshot.snapshotId, entry.latestSnapshot);
    }
  };

  const clear = (): void => {
    catalogByTenant.clear();
    partitionOwnersIndex.clear();
    snapshotIndex.clear();
    idempotencyLedger.clear();
    emittedEvents.length = 0;
    localControlPlaneAvailable = true;
  };

  return {
    grantTenantAccess,
    hasTenantAccess,
    setControlPlaneAvailable,
    execute,
    lookupCatalog,
    getEmittedEvents,
    getCatalogSize,
    seedCatalogEntry,
    clear,
  };
};

export const defaultStoragePartitionAdapter: StoragePartitionAdapter =
  createStoragePartitionAdapter();

const buildJsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Core-Contract": CORE_UNIQUE_CONTRACT_VERSION,
      "X-Storage-Entity": STORAGE_PARTITION_ENTITY,
    },
  });
};

export const handleStoragePartitionLoader = async (
  request: Request,
  adapter: StoragePartitionAdapter = defaultStoragePartitionAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const tenantId =
    url.searchParams.get("tenantId") ??
    request.headers.get("x-tenant-id") ??
    "";
  const actorId =
    url.searchParams.get("actorId") ?? request.headers.get("x-actor-id") ?? "";
  const partitionKey = url.searchParams.get("partitionKey") ?? undefined;
  const snapshotId = url.searchParams.get("snapshotId") ?? undefined;
  const tableName = url.searchParams.get("tableName") ?? undefined;
  const targetTenantId = url.searchParams.get("targetTenantId") ?? undefined;

  const result = adapter.lookupCatalog({
    tenantId,
    actorId,
    partitionKey,
    snapshotId,
    tableName,
    targetTenantId,
  });

  return buildJsonResponse(result, result.status);
};

export const handleStoragePartitionAction = async (
  request: Request,
  adapter: StoragePartitionAdapter = defaultStoragePartitionAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return buildJsonResponse(
      {
        ok: false,
        status: 405,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST is supported on this endpoint.",
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      },
      405
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return buildJsonResponse(
      {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Request body must be valid JSON.",
        entity: STORAGE_PARTITION_ENTITY,
        contractVersion: CORE_UNIQUE_CONTRACT_VERSION,
      },
      400
    );
  }

  const result = adapter.execute(parsedBody);
  return buildJsonResponse(result, result.status);
};

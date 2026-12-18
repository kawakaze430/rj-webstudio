import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const MULTI_REGION_ROUTE =
  "/api/v2/rj_webstudio/active-active-multi-region-geo-replication" as const;

export const MULTI_REGION_ENTITY =
  "rj_webstudio_regional_shard_directory_f36" as const;

export const MULTI_REGION_EVENT_TYPE =
  "com.atelier.r05.active_active_multi_region_geo_replication.v1" as const;

export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;

export const GLOBAL_ROUTING_P95_SLA_MS = 80;

export const SUPPORTED_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-central-1",
  "eu-west-1",
  "ap-south-1",
  "ap-south-2",
  "ap-southeast-1",
  "ap-northeast-1",
] as const;

export type RegionId = (typeof SUPPORTED_REGIONS)[number];

export type ResidencyBoundary = "US" | "EU" | "IN" | "APAC";

export const SUPPORTED_EDGE_POPS = [
  "iad-edge",
  "sjc-edge",
  "fra-edge",
  "lhr-edge",
  "bom-edge",
  "del-edge",
  "sin-edge",
  "nrt-edge",
] as const;

export type EdgePopId = (typeof SUPPORTED_EDGE_POPS)[number];

export type RegionHealthStatus = "healthy" | "degraded" | "unhealthy";

export const SUPPORTED_OPERATIONS = [
  "register_shard",
  "resolve_route",
  "sync_vector",
  "failover",
] as const;

export type GeoReplicationOperation = (typeof SUPPORTED_OPERATIONS)[number];

export type ReplicationVector = Partial<Record<RegionId, number>>;

export interface RegionMetadata {
  readonly region: RegionId;
  readonly boundary: ResidencyBoundary;
  readonly displayName: string;
}

export const REGION_METADATA: Record<RegionId, RegionMetadata> = {
  "us-east-1": {
    region: "us-east-1",
    boundary: "US",
    displayName: "US East (Virginia)",
  },
  "us-west-2": {
    region: "us-west-2",
    boundary: "US",
    displayName: "US West (Oregon)",
  },
  "eu-central-1": {
    region: "eu-central-1",
    boundary: "EU",
    displayName: "EU Central (Frankfurt)",
  },
  "eu-west-1": {
    region: "eu-west-1",
    boundary: "EU",
    displayName: "EU West (Dublin)",
  },
  "ap-south-1": {
    region: "ap-south-1",
    boundary: "IN",
    displayName: "India West (Mumbai)",
  },
  "ap-south-2": {
    region: "ap-south-2",
    boundary: "IN",
    displayName: "India South (Hyderabad)",
  },
  "ap-southeast-1": {
    region: "ap-southeast-1",
    boundary: "APAC",
    displayName: "APAC South (Singapore)",
  },
  "ap-northeast-1": {
    region: "ap-northeast-1",
    boundary: "APAC",
    displayName: "APAC East (Tokyo)",
  },
};

export const EDGE_TO_REGION_LATENCY_MS: Record<
  EdgePopId,
  Record<RegionId, number>
> = {
  "iad-edge": {
    "us-east-1": 12,
    "us-west-2": 64,
    "eu-central-1": 88,
    "eu-west-1": 78,
    "ap-south-1": 182,
    "ap-south-2": 190,
    "ap-southeast-1": 218,
    "ap-northeast-1": 162,
  },
  "sjc-edge": {
    "us-east-1": 66,
    "us-west-2": 18,
    "eu-central-1": 144,
    "eu-west-1": 134,
    "ap-south-1": 210,
    "ap-south-2": 216,
    "ap-southeast-1": 172,
    "ap-northeast-1": 108,
  },
  "fra-edge": {
    "us-east-1": 89,
    "us-west-2": 142,
    "eu-central-1": 10,
    "eu-west-1": 24,
    "ap-south-1": 118,
    "ap-south-2": 126,
    "ap-southeast-1": 164,
    "ap-northeast-1": 208,
  },
  "lhr-edge": {
    "us-east-1": 76,
    "us-west-2": 132,
    "eu-central-1": 22,
    "eu-west-1": 14,
    "ap-south-1": 124,
    "ap-south-2": 132,
    "ap-southeast-1": 170,
    "ap-northeast-1": 212,
  },
  "bom-edge": {
    "us-east-1": 184,
    "us-west-2": 212,
    "eu-central-1": 116,
    "eu-west-1": 124,
    "ap-south-1": 11,
    "ap-south-2": 23,
    "ap-southeast-1": 62,
    "ap-northeast-1": 128,
  },
  "del-edge": {
    "us-east-1": 192,
    "us-west-2": 218,
    "eu-central-1": 122,
    "eu-west-1": 130,
    "ap-south-1": 24,
    "ap-south-2": 21,
    "ap-southeast-1": 68,
    "ap-northeast-1": 132,
  },
  "sin-edge": {
    "us-east-1": 220,
    "us-west-2": 174,
    "eu-central-1": 162,
    "eu-west-1": 170,
    "ap-south-1": 60,
    "ap-south-2": 66,
    "ap-southeast-1": 9,
    "ap-northeast-1": 72,
  },
  "nrt-edge": {
    "us-east-1": 160,
    "us-west-2": 106,
    "eu-central-1": 208,
    "eu-west-1": 212,
    "ap-south-1": 126,
    "ap-south-2": 134,
    "ap-southeast-1": 71,
    "ap-northeast-1": 8,
  },
};

export interface CoreUniqueGeoReplicationPayload {
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: GeoReplicationOperation;
  readonly tenantId: string;
  readonly actorId: string;
  readonly homeRegion: RegionId;
  readonly replicaRegions: readonly RegionId[];
  readonly clientEdgePop: EdgePopId;
  readonly dataResidencyLocked: boolean;
  readonly idempotencyKey: string;
  readonly replicationVector?: ReplicationVector;
  readonly targetRegion?: RegionId;
  readonly simulateGeoDnsOutage?: boolean;
}

export interface ValidationIssue {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly valid: true; readonly data: T }
  | { readonly valid: false; readonly issues: readonly ValidationIssue[] };

export interface RegionalShardRecord {
  readonly entity: typeof MULTI_REGION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly homeRegion: RegionId;
  readonly activePrimaryRegion: RegionId;
  readonly replicaRegions: readonly RegionId[];
  readonly residencyBoundary: ResidencyBoundary;
  readonly dataResidencyLocked: boolean;
  readonly replicationVector: ReplicationVector;
  readonly revision: number;
  readonly failoverCount: number;
  readonly lastFailoverFrom: RegionId | null;
  readonly updatedBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface GeoRouteResolutionInput {
  readonly homeRegion: RegionId;
  readonly replicaRegions: readonly RegionId[];
  readonly clientEdgePop: EdgePopId;
  readonly dataResidencyLocked: boolean;
  readonly regionHealth?: Partial<Record<RegionId, RegionHealthStatus>>;
  readonly geoDnsAvailable?: boolean;
}

export interface GeoRouteResolutionResult {
  readonly selectedRegion: RegionId;
  readonly homeRegion: RegionId;
  readonly residencyBoundary: ResidencyBoundary;
  readonly dataResidencyLocked: boolean;
  readonly clientEdgePop: EdgePopId;
  readonly estimatedTtfbMs: number;
  readonly routingComputeMs: number;
  readonly failoverApplied: boolean;
  readonly failoverFrom: RegionId | null;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly evaluatedCandidates: readonly RegionId[];
  readonly excludedByResidency: readonly RegionId[];
}

export interface GeoReplicationEventData {
  readonly entity: typeof MULTI_REGION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly operation: GeoReplicationOperation;
  readonly homeRegion: RegionId;
  readonly activePrimaryRegion: RegionId;
  readonly selectedRegion: RegionId;
  readonly replicaRegions: readonly RegionId[];
  readonly residencyBoundary: ResidencyBoundary;
  readonly dataResidencyLocked: boolean;
  readonly clientEdgePop: EdgePopId;
  readonly estimatedTtfbMs: number;
  readonly routingComputeMs: number;
  readonly failoverApplied: boolean;
  readonly failoverFrom: RegionId | null;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly replicationVector: ReplicationVector;
  readonly idempotencyKey: string;
}

export interface CloudEventEnvelope<T = GeoReplicationEventData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof MULTI_REGION_ROUTE;
  readonly type: typeof MULTI_REGION_EVENT_TYPE;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly time: string;
  readonly data: T;
}

export interface RebacAuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly allowedTenants?: readonly string[];
  readonly roles?: readonly string[];
}

export interface GeoReplicationActionResult {
  readonly ok: true;
  readonly entity: typeof MULTI_REGION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: GeoReplicationOperation;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly shard: RegionalShardRecord;
  readonly route: GeoRouteResolutionResult;
  readonly eventId: string;
}

export interface GeoReplicationErrorResult {
  readonly ok: false;
  readonly code:
    | "UNAUTHORIZED"
    | "TENANT_ACCESS_DENIED"
    | "SCHEMA_VALIDATION_ERROR"
    | "IDEMPOTENCY_CONFLICT"
    | "SHARD_NOT_FOUND"
    | "DATA_RESIDENCY_BOUNDARY_VIOLATION"
    | "FAILOVER_TARGET_UNAVAILABLE"
    | "METHOD_NOT_ALLOWED"
    | "INVALID_JSON";
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export interface GeoReplicationResponse<
  T = GeoReplicationActionResult | GeoReplicationErrorResult,
> {
  readonly status: number;
  readonly body: T;
  readonly headers: Record<string, string>;
}

export interface RegionalShardDirectoryStore {
  readonly get: (tenantId: string) => RegionalShardRecord | undefined;
  readonly set: (record: RegionalShardRecord) => void;
  readonly listTenants: () => readonly string[];
  readonly clear: () => void;
}

export interface GeoReplicationService {
  readonly store: RegionalShardDirectoryStore;
  readonly execute: (
    payload: unknown,
    auth: RebacAuthContext | null,
    options?: { readonly geoDnsAvailable?: boolean }
  ) => GeoReplicationResponse;
  readonly queryShard: (
    tenantId: string,
    auth: RebacAuthContext | null,
    options?: {
      readonly clientEdgePop?: EdgePopId;
      readonly geoDnsAvailable?: boolean;
    }
  ) => GeoReplicationResponse<
    | {
        readonly ok: true;
        readonly entity: typeof MULTI_REGION_ENTITY;
        readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
        readonly shard: RegionalShardRecord;
        readonly route: GeoRouteResolutionResult | null;
      }
    | GeoReplicationErrorResult
  >;
  readonly setRegionHealth: (
    region: RegionId,
    status: RegionHealthStatus
  ) => void;
  readonly getRegionHealthMap: () => Record<RegionId, RegionHealthStatus>;
  readonly setGeoDnsControlPlaneAvailable: (available: boolean) => void;
  readonly isGeoDnsControlPlaneAvailable: () => boolean;
  readonly getEmittedEvents: () => readonly CloudEventEnvelope[];
  readonly clearEvents: () => void;
}

export interface CreateGeoReplicationServiceOptions {
  readonly store?: RegionalShardDirectoryStore;
  readonly onEvent?: (event: CloudEventEnvelope) => void;
  readonly initialGeoDnsAvailable?: boolean;
  readonly now?: () => Date;
}

const REGION_SET: ReadonlySet<string> = new Set(SUPPORTED_REGIONS);
const EDGE_POP_SET: ReadonlySet<string> = new Set(SUPPORTED_EDGE_POPS);
const OPERATION_SET: ReadonlySet<string> = new Set(SUPPORTED_OPERATIONS);

const TENANT_ID_PATTERN = /^[a-zA-Z0-9_-]{3,64}$/;
const ACTOR_ID_PATTERN = /^[a-zA-Z0-9_.:@-]{3,128}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9_.:-]{8,128}$/;

export const isRegionId = (value: unknown): value is RegionId => {
  return typeof value === "string" && REGION_SET.has(value);
};

export const isEdgePopId = (value: unknown): value is EdgePopId => {
  return typeof value === "string" && EDGE_POP_SET.has(value);
};

export const isGeoReplicationOperation = (
  value: unknown
): value is GeoReplicationOperation => {
  return typeof value === "string" && OPERATION_SET.has(value);
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

export const validateCoreUniqueGeoReplicationPayload = (
  input: unknown
): ValidationResult<CoreUniqueGeoReplicationPayload> => {
  if (!isPlainRecord(input)) {
    return {
      valid: false,
      issues: [
        {
          field: "$",
          code: "INVALID_TYPE",
          message: "Payload must be a JSON object",
        },
      ],
    };
  }

  const issues: ValidationIssue[] = [];

  if (input.schemaVersion !== CORE_UNIQUE_SCHEMA_VERSION) {
    issues.push({
      field: "schemaVersion",
      code: "INVALID_SCHEMA_VERSION",
      message: `schemaVersion must be "${CORE_UNIQUE_SCHEMA_VERSION}"`,
    });
  }

  if (!isGeoReplicationOperation(input.operation)) {
    issues.push({
      field: "operation",
      code: "INVALID_OPERATION",
      message: `operation must be one of: ${SUPPORTED_OPERATIONS.join(", ")}`,
    });
  }

  if (
    typeof input.tenantId !== "string" ||
    !TENANT_ID_PATTERN.test(input.tenantId)
  ) {
    issues.push({
      field: "tenantId",
      code: "INVALID_TENANT_ID",
      message: "tenantId must match /^[a-zA-Z0-9_-]{3,64}$/",
    });
  }

  if (
    typeof input.actorId !== "string" ||
    !ACTOR_ID_PATTERN.test(input.actorId)
  ) {
    issues.push({
      field: "actorId",
      code: "INVALID_ACTOR_ID",
      message: "actorId must match /^[a-zA-Z0-9_.:@-]{3,128}$/",
    });
  }

  if (!isRegionId(input.homeRegion)) {
    issues.push({
      field: "homeRegion",
      code: "INVALID_REGION",
      message: `homeRegion must be one of: ${SUPPORTED_REGIONS.join(", ")}`,
    });
  }

  if (typeof input.dataResidencyLocked !== "boolean") {
    issues.push({
      field: "dataResidencyLocked",
      code: "INVALID_BOOLEAN",
      message: "dataResidencyLocked must be a boolean",
    });
  }

  if (!isEdgePopId(input.clientEdgePop)) {
    issues.push({
      field: "clientEdgePop",
      code: "INVALID_EDGE_POP",
      message: `clientEdgePop must be one of: ${SUPPORTED_EDGE_POPS.join(", ")}`,
    });
  }

  if (
    typeof input.idempotencyKey !== "string" ||
    !IDEMPOTENCY_KEY_PATTERN.test(input.idempotencyKey)
  ) {
    issues.push({
      field: "idempotencyKey",
      code: "INVALID_IDEMPOTENCY_KEY",
      message: "idempotencyKey must match /^[a-zA-Z0-9_.:-]{8,128}$/",
    });
  }

  const parsedReplicas: RegionId[] = [];
  if (!Array.isArray(input.replicaRegions)) {
    issues.push({
      field: "replicaRegions",
      code: "INVALID_ARRAY",
      message: "replicaRegions must be an array of valid region IDs",
    });
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < input.replicaRegions.length; index += 1) {
      const candidate = input.replicaRegions[index];
      if (!isRegionId(candidate)) {
        issues.push({
          field: `replicaRegions[${index}]`,
          code: "INVALID_REGION",
          message: `Invalid replica region at index ${index}`,
        });
        continue;
      }
      if (isRegionId(input.homeRegion) && candidate === input.homeRegion) {
        issues.push({
          field: `replicaRegions[${index}]`,
          code: "DUPLICATE_HOME_REGION",
          message: "replicaRegions must not include homeRegion",
        });
        continue;
      }
      if (seen.has(candidate)) {
        issues.push({
          field: `replicaRegions[${index}]`,
          code: "DUPLICATE_REPLICA_REGION",
          message: `Duplicate replica region "${candidate}"`,
        });
        continue;
      }
      seen.add(candidate);
      parsedReplicas.push(candidate);
    }
  }

  if (
    isRegionId(input.homeRegion) &&
    input.dataResidencyLocked === true &&
    parsedReplicas.length > 0
  ) {
    const homeBoundary = REGION_METADATA[input.homeRegion].boundary;
    for (let index = 0; index < parsedReplicas.length; index += 1) {
      const replica = parsedReplicas[index];
      if (REGION_METADATA[replica].boundary !== homeBoundary) {
        issues.push({
          field: `replicaRegions[${index}]`,
          code: "DATA_RESIDENCY_BOUNDARY_VIOLATION",
          message: `Replica "${replica}" violates locked "${homeBoundary}" data residency boundary for homeRegion "${input.homeRegion}"`,
        });
      }
    }
  }

  let parsedVector: ReplicationVector | undefined;
  if (input.replicationVector !== undefined) {
    if (!isPlainRecord(input.replicationVector)) {
      issues.push({
        field: "replicationVector",
        code: "INVALID_VECTOR",
        message:
          "replicationVector must be an object mapping region IDs to non-negative integers",
      });
    } else {
      const cleanVector: ReplicationVector = {};
      for (const [regionKey, rawClock] of Object.entries(
        input.replicationVector
      )) {
        if (!isRegionId(regionKey)) {
          issues.push({
            field: `replicationVector.${regionKey}`,
            code: "INVALID_REGION",
            message: `Unknown region "${regionKey}" in replicationVector`,
          });
          continue;
        }
        if (
          typeof rawClock !== "number" ||
          !Number.isSafeInteger(rawClock) ||
          rawClock < 0
        ) {
          issues.push({
            field: `replicationVector.${regionKey}`,
            code: "INVALID_VECTOR_CLOCK",
            message: `Vector clock for "${regionKey}" must be a non-negative safe integer`,
          });
          continue;
        }
        cleanVector[regionKey] = rawClock;
      }
      parsedVector = cleanVector;
    }
  }

  let parsedTargetRegion: RegionId | undefined;
  if (input.targetRegion !== undefined) {
    if (!isRegionId(input.targetRegion)) {
      issues.push({
        field: "targetRegion",
        code: "INVALID_REGION",
        message: `targetRegion must be one of: ${SUPPORTED_REGIONS.join(", ")}`,
      });
    } else {
      parsedTargetRegion = input.targetRegion;
      if (
        isRegionId(input.homeRegion) &&
        input.dataResidencyLocked === true &&
        REGION_METADATA[parsedTargetRegion].boundary !==
          REGION_METADATA[input.homeRegion].boundary
      ) {
        issues.push({
          field: "targetRegion",
          code: "DATA_RESIDENCY_BOUNDARY_VIOLATION",
          message: `Failover targetRegion "${parsedTargetRegion}" violates locked "${REGION_METADATA[input.homeRegion].boundary}" residency boundary`,
        });
      }
    }
  }

  if (
    input.simulateGeoDnsOutage !== undefined &&
    typeof input.simulateGeoDnsOutage !== "boolean"
  ) {
    issues.push({
      field: "simulateGeoDnsOutage",
      code: "INVALID_BOOLEAN",
      message: "simulateGeoDnsOutage must be a boolean",
    });
  }

  if (issues.length > 0) {
    return { valid: false, issues };
  }

  return {
    valid: true,
    data: {
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: input.operation as GeoReplicationOperation,
      tenantId: input.tenantId as string,
      actorId: input.actorId as string,
      homeRegion: input.homeRegion as RegionId,
      replicaRegions: parsedReplicas,
      clientEdgePop: input.clientEdgePop as EdgePopId,
      dataResidencyLocked: input.dataResidencyLocked as boolean,
      idempotencyKey: input.idempotencyKey as string,
      replicationVector: parsedVector,
      targetRegion: parsedTargetRegion,
      simulateGeoDnsOutage:
        typeof input.simulateGeoDnsOutage === "boolean"
          ? input.simulateGeoDnsOutage
          : undefined,
    },
  };
};

export const resolveGeoRegionRoute = (
  input: GeoRouteResolutionInput
): GeoRouteResolutionResult => {
  const startedAt = performance.now();
  const homeBoundary = REGION_METADATA[input.homeRegion].boundary;
  const allCandidates: RegionId[] = [];
  const seen = new Set<RegionId>();

  const addCandidate = (region: RegionId): void => {
    if (!seen.has(region)) {
      seen.add(region);
      allCandidates.push(region);
    }
  };

  addCandidate(input.homeRegion);
  for (const replica of input.replicaRegions) {
    addCandidate(replica);
  }

  const eligibleCandidates: RegionId[] = [];
  const excludedByResidency: RegionId[] = [];

  for (const candidate of allCandidates) {
    if (
      input.dataResidencyLocked &&
      REGION_METADATA[candidate].boundary !== homeBoundary
    ) {
      excludedByResidency.push(candidate);
    } else {
      eligibleCandidates.push(candidate);
    }
  }

  const healthOf = (region: RegionId): RegionHealthStatus => {
    return input.regionHealth?.[region] ?? "healthy";
  };

  const latencyTo = (region: RegionId): number => {
    return EDGE_TO_REGION_LATENCY_MS[input.clientEdgePop][region];
  };

  const sortByNearestDeterministic = (
    regions: readonly RegionId[]
  ): RegionId[] => {
    return [...regions].sort((a, b) => {
      const latencyDiff = latencyTo(a) - latencyTo(b);
      if (latencyDiff !== 0) {
        return latencyDiff;
      }
      if (a === input.homeRegion && b !== input.homeRegion) {
        return -1;
      }
      if (b === input.homeRegion && a !== input.homeRegion) {
        return 1;
      }
      return a.localeCompare(b);
    });
  };

  // [SES-2] Degraded fallback when global Geo-DNS control plane is unavailable:
  // route deterministically using local cached shard directory / homeRegion fallback.
  if (input.geoDnsAvailable === false) {
    const homeHealthy = healthOf(input.homeRegion) !== "unhealthy";
    let fallbackRegion: RegionId = input.homeRegion;
    let failoverApplied = false;
    let failoverFrom: RegionId | null = null;

    if (!homeHealthy) {
      const healthyInBoundary = eligibleCandidates.filter(
        (region) =>
          region !== input.homeRegion && healthOf(region) === "healthy"
      );
      if (healthyInBoundary.length > 0) {
        fallbackRegion = [...healthyInBoundary].sort((a, b) =>
          a.localeCompare(b)
        )[0];
        failoverApplied = true;
        failoverFrom = input.homeRegion;
      }
    }

    const routingComputeMs = Number((performance.now() - startedAt).toFixed(4));
    return {
      selectedRegion: fallbackRegion,
      homeRegion: input.homeRegion,
      residencyBoundary: homeBoundary,
      dataResidencyLocked: input.dataResidencyLocked,
      clientEdgePop: input.clientEdgePop,
      estimatedTtfbMs: latencyTo(fallbackRegion),
      routingComputeMs,
      failoverApplied,
      failoverFrom,
      degraded: true,
      fallbackReason: "GLOBAL_GEODNS_CONTROL_PLANE_UNAVAILABLE",
      evaluatedCandidates: eligibleCandidates,
      excludedByResidency,
    };
  }

  const healthyCandidates = sortByNearestDeterministic(
    eligibleCandidates.filter((region) => healthOf(region) === "healthy")
  );

  if (healthyCandidates.length > 0) {
    const selectedRegion = healthyCandidates[0];
    const homeStatus = healthOf(input.homeRegion);
    const failoverApplied =
      homeStatus !== "healthy" && selectedRegion !== input.homeRegion;
    const routingComputeMs = Number((performance.now() - startedAt).toFixed(4));

    return {
      selectedRegion,
      homeRegion: input.homeRegion,
      residencyBoundary: homeBoundary,
      dataResidencyLocked: input.dataResidencyLocked,
      clientEdgePop: input.clientEdgePop,
      estimatedTtfbMs: latencyTo(selectedRegion),
      routingComputeMs,
      failoverApplied,
      failoverFrom: failoverApplied ? input.homeRegion : null,
      degraded: false,
      fallbackReason: null,
      evaluatedCandidates: eligibleCandidates,
      excludedByResidency,
    };
  }

  const degradedCandidates = sortByNearestDeterministic(
    eligibleCandidates.filter((region) => healthOf(region) === "degraded")
  );

  if (degradedCandidates.length > 0) {
    const selectedRegion = degradedCandidates[0];
    const failoverApplied = selectedRegion !== input.homeRegion;
    const routingComputeMs = Number((performance.now() - startedAt).toFixed(4));

    return {
      selectedRegion,
      homeRegion: input.homeRegion,
      residencyBoundary: homeBoundary,
      dataResidencyLocked: input.dataResidencyLocked,
      clientEdgePop: input.clientEdgePop,
      estimatedTtfbMs: latencyTo(selectedRegion),
      routingComputeMs,
      failoverApplied,
      failoverFrom: failoverApplied ? input.homeRegion : null,
      degraded: true,
      fallbackReason: "ALL_ELIGIBLE_REGIONS_DEGRADED",
      evaluatedCandidates: eligibleCandidates,
      excludedByResidency,
    };
  }

  // All eligible regions are unhealthy; preserve data residency by holding at homeRegion.
  const routingComputeMs = Number((performance.now() - startedAt).toFixed(4));
  return {
    selectedRegion: input.homeRegion,
    homeRegion: input.homeRegion,
    residencyBoundary: homeBoundary,
    dataResidencyLocked: input.dataResidencyLocked,
    clientEdgePop: input.clientEdgePop,
    estimatedTtfbMs: latencyTo(input.homeRegion),
    routingComputeMs,
    failoverApplied: false,
    failoverFrom: null,
    degraded: true,
    fallbackReason: "ALL_ELIGIBLE_REGIONS_UNHEALTHY_RESIDENCY_PRESERVED",
    evaluatedCandidates: eligibleCandidates,
    excludedByResidency,
  };
};

export const createRegionalShardDirectoryStore =
  (): RegionalShardDirectoryStore => {
    const records = new Map<string, RegionalShardRecord>();

    return {
      get: (tenantId: string): RegionalShardRecord | undefined => {
        return records.get(tenantId);
      },
      set: (record: RegionalShardRecord): void => {
        records.set(record.tenantId, record);
      },
      listTenants: (): readonly string[] => {
        return [...records.keys()];
      },
      clear: (): void => {
        records.clear();
      },
    };
  };

const mergeReplicationVectors = (
  current: ReplicationVector,
  incoming: ReplicationVector | undefined,
  regions: readonly RegionId[]
): ReplicationVector => {
  const merged: ReplicationVector = {};

  for (const region of regions) {
    merged[region] = current[region] ?? 0;
  }

  for (const [key, value] of Object.entries(current)) {
    if (isRegionId(key) && typeof value === "number") {
      merged[key] = Math.max(merged[key] ?? 0, value);
    }
  }

  if (incoming) {
    for (const [key, value] of Object.entries(incoming)) {
      if (isRegionId(key) && typeof value === "number") {
        merged[key] = Math.max(merged[key] ?? 0, value);
      }
    }
  }

  return merged;
};

const computePayloadFingerprint = (
  payload: CoreUniqueGeoReplicationPayload
): string => {
  const sortedReplicas = [...payload.replicaRegions].sort((a, b) =>
    a.localeCompare(b)
  );
  const sortedVectorEntries = payload.replicationVector
    ? Object.entries(payload.replicationVector).sort(([a], [b]) =>
        a.localeCompare(b)
      )
    : [];

  const canonical = JSON.stringify({
    schemaVersion: payload.schemaVersion,
    operation: payload.operation,
    tenantId: payload.tenantId,
    actorId: payload.actorId,
    homeRegion: payload.homeRegion,
    replicaRegions: sortedReplicas,
    clientEdgePop: payload.clientEdgePop,
    dataResidencyLocked: payload.dataResidencyLocked,
    targetRegion: payload.targetRegion ?? null,
    replicationVector: sortedVectorEntries,
    simulateGeoDnsOutage: payload.simulateGeoDnsOutage ?? false,
  });

  return createHash("sha256").update(canonical).digest("hex");
};

const authorizeTenantAccess = (
  auth: RebacAuthContext | null,
  targetTenantId: string,
  targetActorId?: string
): GeoReplicationErrorResult | null => {
  if (!auth || auth.tenantId.trim() === "" || auth.actorId.trim() === "") {
    return {
      ok: false,
      code: "UNAUTHORIZED",
      message: "Missing authenticated tenant or actor identity",
    };
  }

  const allowedSet = new Set<string>([
    auth.tenantId,
    ...(auth.allowedTenants ?? []),
  ]);

  if (!allowedSet.has(targetTenantId)) {
    return {
      ok: false,
      code: "TENANT_ACCESS_DENIED",
      message: `Actor "${auth.actorId}" is not authorized to access tenant "${targetTenantId}"`,
    };
  }

  if (targetActorId !== undefined && auth.actorId !== targetActorId) {
    return {
      ok: false,
      code: "TENANT_ACCESS_DENIED",
      message: `Authenticated actor "${auth.actorId}" does not match payload actorId "${targetActorId}"`,
    };
  }

  return null;
};

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly status: number;
  readonly result: GeoReplicationActionResult;
}

export const createGeoReplicationService = (
  options: CreateGeoReplicationServiceOptions = {}
): GeoReplicationService => {
  const store = options.store ?? createRegionalShardDirectoryStore();
  const now = options.now ?? (() => new Date());
  const emittedEvents: CloudEventEnvelope[] = [];
  const idempotencyCache = new Map<string, IdempotencyEntry>();

  let geoDnsControlPlaneAvailable = options.initialGeoDnsAvailable ?? true;

  const regionHealth: Record<RegionId, RegionHealthStatus> = {
    "us-east-1": "healthy",
    "us-west-2": "healthy",
    "eu-central-1": "healthy",
    "eu-west-1": "healthy",
    "ap-south-1": "healthy",
    "ap-south-2": "healthy",
    "ap-southeast-1": "healthy",
    "ap-northeast-1": "healthy",
  };

  const emitCloudEvent = (
    payload: CoreUniqueGeoReplicationPayload,
    shard: RegionalShardRecord,
    route: GeoRouteResolutionResult
  ): CloudEventEnvelope => {
    const event: CloudEventEnvelope = {
      specversion: "1.0",
      id: randomUUID(),
      source: MULTI_REGION_ROUTE,
      type: MULTI_REGION_EVENT_TYPE,
      datacontenttype: "application/json",
      subject: `${payload.tenantId}:${payload.operation}`,
      time: now().toISOString(),
      data: {
        entity: MULTI_REGION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: payload.tenantId,
        actorId: payload.actorId,
        operation: payload.operation,
        homeRegion: shard.homeRegion,
        activePrimaryRegion: shard.activePrimaryRegion,
        selectedRegion: route.selectedRegion,
        replicaRegions: shard.replicaRegions,
        residencyBoundary: shard.residencyBoundary,
        dataResidencyLocked: shard.dataResidencyLocked,
        clientEdgePop: payload.clientEdgePop,
        estimatedTtfbMs: route.estimatedTtfbMs,
        routingComputeMs: route.routingComputeMs,
        failoverApplied: route.failoverApplied,
        failoverFrom: route.failoverFrom,
        degraded: route.degraded,
        fallbackReason: route.fallbackReason,
        replicationVector: shard.replicationVector,
        idempotencyKey: payload.idempotencyKey,
      },
    };

    emittedEvents.push(event);
    if (options.onEvent) {
      options.onEvent(event);
    }

    return event;
  };

  const execute = (
    rawPayload: unknown,
    auth: RebacAuthContext | null,
    execOptions?: { readonly geoDnsAvailable?: boolean }
  ): GeoReplicationResponse => {
    const validation = validateCoreUniqueGeoReplicationPayload(rawPayload);
    if (!validation.valid) {
      return {
        status: 400,
        body: {
          ok: false,
          code: "SCHEMA_VALIDATION_ERROR",
          message: "Core-Unique (internal.core.v1) schema validation failed",
          issues: validation.issues,
        },
        headers: {
          "content-type": "application/json",
        },
      };
    }

    const payload = validation.data;

    // [SES-1] ReBAC tenant isolation & IDOR denial
    const authError = authorizeTenantAccess(
      auth,
      payload.tenantId,
      payload.actorId
    );
    if (authError) {
      return {
        status: authError.code === "UNAUTHORIZED" ? 401 : 403,
        body: authError,
        headers: {
          "content-type": "application/json",
        },
      };
    }

    // Idempotency replay & 409 conflict detection
    const cacheKey = `${payload.tenantId}:${payload.idempotencyKey}`;
    const fingerprint = computePayloadFingerprint(payload);
    const existingEntry = idempotencyCache.get(cacheKey);

    if (existingEntry) {
      if (existingEntry.fingerprint !== fingerprint) {
        return {
          status: 409,
          body: {
            ok: false,
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${payload.idempotencyKey}" was already used with a different payload for tenant "${payload.tenantId}"`,
          },
          headers: {
            "content-type": "application/json",
          },
        };
      }

      return {
        status: existingEntry.status,
        body: {
          ...existingEntry.result,
          idempotentReplay: true,
        },
        headers: {
          "content-type": "application/json",
          "x-idempotent-replay": "true",
        },
      };
    }

    const timestamp = now().toISOString();
    const effectiveGeoDnsAvailable =
      payload.simulateGeoDnsOutage === true
        ? false
        : (execOptions?.geoDnsAvailable ?? geoDnsControlPlaneAvailable);

    const existingShard = store.get(payload.tenantId);
    const homeBoundary = REGION_METADATA[payload.homeRegion].boundary;

    let updatedShard: RegionalShardRecord;
    let route: GeoRouteResolutionResult;
    let statusCode = 200;

    if (payload.operation === "register_shard") {
      const mergedVector = mergeReplicationVectors(
        existingShard?.replicationVector ?? {},
        payload.replicationVector,
        [payload.homeRegion, ...payload.replicaRegions]
      );

      updatedShard = {
        entity: MULTI_REGION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: payload.tenantId,
        homeRegion: payload.homeRegion,
        activePrimaryRegion: payload.homeRegion,
        replicaRegions: [...payload.replicaRegions],
        residencyBoundary: homeBoundary,
        dataResidencyLocked: payload.dataResidencyLocked,
        replicationVector: mergedVector,
        revision: (existingShard?.revision ?? 0) + 1,
        failoverCount: existingShard?.failoverCount ?? 0,
        lastFailoverFrom: existingShard?.lastFailoverFrom ?? null,
        updatedBy: payload.actorId,
        createdAt: existingShard?.createdAt ?? timestamp,
        updatedAt: timestamp,
      };

      store.set(updatedShard);
      route = resolveGeoRegionRoute({
        homeRegion: updatedShard.activePrimaryRegion,
        replicaRegions: updatedShard.replicaRegions,
        clientEdgePop: payload.clientEdgePop,
        dataResidencyLocked: updatedShard.dataResidencyLocked,
        regionHealth,
        geoDnsAvailable: effectiveGeoDnsAvailable,
      });
      statusCode = existingShard ? 200 : 201;
    } else if (payload.operation === "resolve_route") {
      const effectiveShard: RegionalShardRecord = existingShard ?? {
        entity: MULTI_REGION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        tenantId: payload.tenantId,
        homeRegion: payload.homeRegion,
        activePrimaryRegion: payload.homeRegion,
        replicaRegions: [...payload.replicaRegions],
        residencyBoundary: homeBoundary,
        dataResidencyLocked: payload.dataResidencyLocked,
        replicationVector: mergeReplicationVectors(
          {},
          payload.replicationVector,
          [payload.homeRegion, ...payload.replicaRegions]
        ),
        revision: 1,
        failoverCount: 0,
        lastFailoverFrom: null,
        updatedBy: payload.actorId,
        createdAt: timestamp,
        updatedAt: timestamp,
      };

      updatedShard = effectiveShard;
      route = resolveGeoRegionRoute({
        homeRegion: effectiveShard.activePrimaryRegion,
        replicaRegions: effectiveShard.replicaRegions,
        clientEdgePop: payload.clientEdgePop,
        dataResidencyLocked: effectiveShard.dataResidencyLocked,
        regionHealth,
        geoDnsAvailable: effectiveGeoDnsAvailable,
      });
    } else if (payload.operation === "sync_vector") {
      if (!existingShard) {
        return {
          status: 404,
          body: {
            ok: false,
            code: "SHARD_NOT_FOUND",
            message: `No regional shard directory entry found for tenant "${payload.tenantId}"`,
          },
          headers: {
            "content-type": "application/json",
          },
        };
      }

      const mergedVector = mergeReplicationVectors(
        existingShard.replicationVector,
        payload.replicationVector,
        [existingShard.homeRegion, ...existingShard.replicaRegions]
      );

      updatedShard = {
        ...existingShard,
        replicationVector: mergedVector,
        revision: existingShard.revision + 1,
        updatedBy: payload.actorId,
        updatedAt: timestamp,
      };

      store.set(updatedShard);
      route = resolveGeoRegionRoute({
        homeRegion: updatedShard.activePrimaryRegion,
        replicaRegions: updatedShard.replicaRegions,
        clientEdgePop: payload.clientEdgePop,
        dataResidencyLocked: updatedShard.dataResidencyLocked,
        regionHealth,
        geoDnsAvailable: effectiveGeoDnsAvailable,
      });
    } else {
      // failover
      if (!existingShard) {
        return {
          status: 404,
          body: {
            ok: false,
            code: "SHARD_NOT_FOUND",
            message: `No regional shard directory entry found for tenant "${payload.tenantId}"`,
          },
          headers: {
            "content-type": "application/json",
          },
        };
      }

      const previousPrimary = existingShard.activePrimaryRegion;
      const candidatePool = [
        existingShard.homeRegion,
        ...existingShard.replicaRegions,
      ].filter((region) => region !== previousPrimary);

      let nextPrimary: RegionId;
      if (payload.targetRegion) {
        if (
          existingShard.dataResidencyLocked &&
          REGION_METADATA[payload.targetRegion].boundary !==
            existingShard.residencyBoundary
        ) {
          return {
            status: 400,
            body: {
              ok: false,
              code: "DATA_RESIDENCY_BOUNDARY_VIOLATION",
              message: `Failover target "${payload.targetRegion}" violates locked "${existingShard.residencyBoundary}" boundary`,
            },
            headers: {
              "content-type": "application/json",
            },
          };
        }

        if (regionHealth[payload.targetRegion] === "unhealthy") {
          return {
            status: 409,
            body: {
              ok: false,
              code: "FAILOVER_TARGET_UNAVAILABLE",
              message: `Requested failover target region "${payload.targetRegion}" is unhealthy`,
            },
            headers: {
              "content-type": "application/json",
            },
          };
        }

        nextPrimary = payload.targetRegion;
      } else {
        const eligibleFailoverTargets = candidatePool.filter((region) => {
          if (
            existingShard.dataResidencyLocked &&
            REGION_METADATA[region].boundary !== existingShard.residencyBoundary
          ) {
            return false;
          }
          return regionHealth[region] === "healthy";
        });

        if (eligibleFailoverTargets.length === 0) {
          return {
            status: 409,
            body: {
              ok: false,
              code: "FAILOVER_TARGET_UNAVAILABLE",
              message: `No healthy failover replica available for tenant "${payload.tenantId}" within residency boundary "${existingShard.residencyBoundary}"`,
            },
            headers: {
              "content-type": "application/json",
            },
          };
        }

        nextPrimary = [...eligibleFailoverTargets].sort((a, b) => {
          const latencyDiff =
            EDGE_TO_REGION_LATENCY_MS[payload.clientEdgePop][a] -
            EDGE_TO_REGION_LATENCY_MS[payload.clientEdgePop][b];
          if (latencyDiff !== 0) {
            return latencyDiff;
          }
          return a.localeCompare(b);
        })[0];
      }

      const nextReplicas = [
        previousPrimary,
        ...existingShard.replicaRegions.filter(
          (region) => region !== nextPrimary && region !== previousPrimary
        ),
      ];

      const bumpedVector: ReplicationVector = {
        ...existingShard.replicationVector,
        [nextPrimary]: (existingShard.replicationVector[nextPrimary] ?? 0) + 1,
      };

      updatedShard = {
        ...existingShard,
        activePrimaryRegion: nextPrimary,
        replicaRegions: nextReplicas,
        replicationVector: bumpedVector,
        revision: existingShard.revision + 1,
        failoverCount: existingShard.failoverCount + 1,
        lastFailoverFrom: previousPrimary,
        updatedBy: payload.actorId,
        updatedAt: timestamp,
      };

      store.set(updatedShard);

      const computedRoute = resolveGeoRegionRoute({
        homeRegion: updatedShard.activePrimaryRegion,
        replicaRegions: updatedShard.replicaRegions,
        clientEdgePop: payload.clientEdgePop,
        dataResidencyLocked: updatedShard.dataResidencyLocked,
        regionHealth,
        geoDnsAvailable: effectiveGeoDnsAvailable,
      });

      route = {
        ...computedRoute,
        failoverApplied: true,
        failoverFrom: previousPrimary,
      };
    }

    const event = emitCloudEvent(payload, updatedShard, route);

    const actionResult: GeoReplicationActionResult = {
      ok: true,
      entity: MULTI_REGION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: payload.operation,
      idempotentReplay: false,
      degraded: route.degraded,
      fallbackReason: route.fallbackReason,
      shard: updatedShard,
      route,
      eventId: event.id,
    };

    idempotencyCache.set(cacheKey, {
      fingerprint,
      status: statusCode,
      result: actionResult,
    });

    return {
      status: statusCode,
      body: actionResult,
      headers: {
        "content-type": "application/json",
        "x-idempotent-replay": "false",
      },
    };
  };

  const queryShard: GeoReplicationService["queryShard"] = (
    tenantId,
    auth,
    queryOptions
  ) => {
    const authError = authorizeTenantAccess(auth, tenantId);
    if (authError) {
      return {
        status: authError.code === "UNAUTHORIZED" ? 401 : 403,
        body: authError,
        headers: {
          "content-type": "application/json",
        },
      };
    }

    const shard = store.get(tenantId);
    if (!shard) {
      return {
        status: 404,
        body: {
          ok: false,
          code: "SHARD_NOT_FOUND",
          message: `No regional shard directory entry found for tenant "${tenantId}"`,
        },
        headers: {
          "content-type": "application/json",
        },
      };
    }

    const effectiveGeoDnsAvailable =
      queryOptions?.geoDnsAvailable ?? geoDnsControlPlaneAvailable;

    const route = queryOptions?.clientEdgePop
      ? resolveGeoRegionRoute({
          homeRegion: shard.activePrimaryRegion,
          replicaRegions: shard.replicaRegions,
          clientEdgePop: queryOptions.clientEdgePop,
          dataResidencyLocked: shard.dataResidencyLocked,
          regionHealth,
          geoDnsAvailable: effectiveGeoDnsAvailable,
        })
      : null;

    return {
      status: 200,
      body: {
        ok: true,
        entity: MULTI_REGION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        shard,
        route,
      },
      headers: {
        "content-type": "application/json",
      },
    };
  };

  return {
    store,
    execute,
    queryShard,
    setRegionHealth: (region: RegionId, status: RegionHealthStatus): void => {
      regionHealth[region] = status;
    },
    getRegionHealthMap: (): Record<RegionId, RegionHealthStatus> => {
      return { ...regionHealth };
    },
    setGeoDnsControlPlaneAvailable: (available: boolean): void => {
      geoDnsControlPlaneAvailable = available;
    },
    isGeoDnsControlPlaneAvailable: (): boolean => {
      return geoDnsControlPlaneAvailable;
    },
    getEmittedEvents: (): readonly CloudEventEnvelope[] => {
      return [...emittedEvents];
    },
    clearEvents: (): void => {
      emittedEvents.length = 0;
    },
  };
};

const defaultGeoReplicationService = createGeoReplicationService();

export const getDefaultGeoReplicationService = (): GeoReplicationService => {
  return defaultGeoReplicationService;
};

const extractAuthContextFromRequest = (
  request: Request
): RebacAuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";

  if (tenantId === "" || actorId === "") {
    return null;
  }

  const allowedHeader = request.headers.get("x-rebac-tenants");
  const allowedTenants = allowedHeader
    ? allowedHeader
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "")
    : undefined;

  const rolesHeader = request.headers.get("x-actor-roles");
  const roles = rolesHeader
    ? rolesHeader
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "")
    : undefined;

  return {
    tenantId,
    actorId,
    allowedTenants,
    roles,
  };
};

const toJsonResponse = (result: GeoReplicationResponse<unknown>): Response => {
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers: result.headers,
  });
};

export const handleGeoReplicationLoader = async (
  request: Request,
  service: GeoReplicationService = defaultGeoReplicationService
): Promise<Response> => {
  const url = new URL(request.url);
  const auth = extractAuthContextFromRequest(request);
  const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";

  if (tenantId === "") {
    return toJsonResponse({
      status: 400,
      body: {
        ok: false,
        code: "SCHEMA_VALIDATION_ERROR",
        message: "Query parameter tenantId is required",
        issues: [
          {
            field: "tenantId",
            code: "REQUIRED",
            message: "Query parameter tenantId is required",
          },
        ],
      },
      headers: { "content-type": "application/json" },
    });
  }

  const rawEdgePop = url.searchParams.get("clientEdgePop");
  let clientEdgePop: EdgePopId | undefined;
  if (rawEdgePop !== null && rawEdgePop.trim() !== "") {
    if (!isEdgePopId(rawEdgePop.trim())) {
      return toJsonResponse({
        status: 400,
        body: {
          ok: false,
          code: "SCHEMA_VALIDATION_ERROR",
          message: `Invalid clientEdgePop "${rawEdgePop}"`,
          issues: [
            {
              field: "clientEdgePop",
              code: "INVALID_EDGE_POP",
              message: `clientEdgePop must be one of: ${SUPPORTED_EDGE_POPS.join(", ")}`,
            },
          ],
        },
        headers: { "content-type": "application/json" },
      });
    }
    clientEdgePop = rawEdgePop.trim() as EdgePopId;
  }

  const geoDnsHeader = request.headers.get("x-geodns-control-plane");
  const simulateOutageParam = url.searchParams.get("simulateGeoDnsOutage");
  const geoDnsAvailable =
    geoDnsHeader === "unavailable" || simulateOutageParam === "true"
      ? false
      : undefined;

  const queryResult = service.queryShard(tenantId, auth, {
    clientEdgePop,
    geoDnsAvailable,
  });

  return toJsonResponse(queryResult);
};

export const handleGeoReplicationAction = async (
  request: Request,
  service: GeoReplicationService = defaultGeoReplicationService
): Promise<Response> => {
  const method = request.method.toUpperCase();
  if (method !== "POST" && method !== "PUT") {
    return toJsonResponse({
      status: 405,
      body: {
        ok: false,
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method "${method}" is not allowed; use POST or PUT`,
      },
      headers: {
        "content-type": "application/json",
        allow: "POST, PUT",
      },
    });
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return toJsonResponse({
      status: 400,
      body: {
        ok: false,
        code: "INVALID_JSON",
        message: "Request body must be valid JSON",
      },
      headers: { "content-type": "application/json" },
    });
  }

  const auth = extractAuthContextFromRequest(request);
  const geoDnsHeader = request.headers.get("x-geodns-control-plane");
  const geoDnsAvailable = geoDnsHeader === "unavailable" ? false : undefined;

  const actionResult = service.execute(parsedBody, auth, {
    geoDnsAvailable,
  });

  return toJsonResponse(actionResult);
};

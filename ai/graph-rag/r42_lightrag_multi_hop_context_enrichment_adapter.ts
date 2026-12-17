import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const R05_F28_FEATURE_ID = "R05-F28" as const;
export const R05_F28_CONTRACT_ID = "OWN-08" as const;
export const R05_F28_CONTRACT_SCHEMA = "contracts.rag.graph.http.v1" as const;
export const R05_F28_ROUTE =
  "/api/v2/rj_webstudio/r42-lightrag-multi-hop-context-enrichment" as const;
export const R05_F28_ENTITY = "rj_webstudio_graph_sync_entities_f28" as const;
export const R05_F28_EVENT_TYPE =
  "com.atelier.r05.r42_lightrag_multi_hop_context_enrichment.v1" as const;
export const R05_F28_MAX_HOPS_LIMIT = 2 as const;
export const R05_F28_MAX_TOP_K = 50 as const;
export const R05_F28_DEFAULT_TOP_K = 10 as const;
export const R05_F28_SLA_P95_MS = 200 as const;

export type LightRagOperation = "ingest" | "enrich" | "sync_and_enrich";

export type GraphEntityInput = {
  entityId: string;
  name: string;
  entityType: string;
  summary?: string;
  keywords?: readonly string[];
  sourceRef: string;
  weight?: number;
  metadata?: Record<string, string | number | boolean>;
  tenantId?: string;
};

export type GraphEdgeInput = {
  edgeId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  weight?: number;
  evidence: string;
  sourceRef: string;
  tenantId?: string;
};

export type Own08GraphRequest = {
  contractVersion?: typeof R05_F28_CONTRACT_SCHEMA;
  operation?: LightRagOperation;
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
  entities?: readonly GraphEntityInput[];
  edges?: readonly GraphEdgeInput[];
  query?: string;
  maxHops?: number;
  topK?: number;
};

export type ValidatedOwn08Request = {
  contractVersion: typeof R05_F28_CONTRACT_SCHEMA;
  operation: LightRagOperation;
  tenantId: string;
  actorId: string;
  idempotencyKey: string;
  entities: readonly NormalizedGraphEntity[];
  edges: readonly NormalizedGraphEdge[];
  query: string | undefined;
  maxHops: number;
  topK: number;
};

export type NormalizedGraphEntity = {
  entityId: string;
  tenantId: string;
  name: string;
  entityType: string;
  summary: string;
  keywords: readonly string[];
  sourceRef: string;
  weight: number;
  metadata: Record<string, string | number | boolean>;
};

export type NormalizedGraphEdge = {
  edgeId: string;
  tenantId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  weight: number;
  evidence: string;
  sourceRef: string;
};

export type StoredGraphEntity = NormalizedGraphEntity & {
  version: number;
  updatedAt: string;
  searchTokens: ReadonlySet<string>;
};

export type StoredGraphEdge = NormalizedGraphEdge & {
  version: number;
  updatedAt: string;
  relationTokens: ReadonlySet<string>;
};

export type RebacAuthContext = {
  tenantId: string;
  actorId: string;
  allowedTenants?: readonly string[];
  roles?: readonly string[];
};

export type CitationProvenance = {
  sourceRef: string;
  entityId: string;
  hop: number;
  edgeId?: string;
  relationType?: string;
  evidence?: string;
};

export type ContextPackEdge = {
  edgeId: string;
  sourceEntityId: string;
  targetEntityId: string;
  relationType: string;
  weight: number;
  evidence: string;
  sourceRef: string;
};

export type ContextPackItem = {
  entityId: string;
  tenantId: string;
  name: string;
  entityType: string;
  summary: string;
  hop: number;
  lexicalScore: number;
  graphScore: number;
  hybridScore: number;
  path: readonly string[];
  citations: readonly CitationProvenance[];
};

export type LightRagCloudEvent = {
  specversion: "1.0";
  id: string;
  type: typeof R05_F28_EVENT_TYPE;
  source: typeof R05_F28_ROUTE;
  subject: typeof R05_F28_ENTITY;
  time: string;
  datacontenttype: "application/json";
  data: {
    featureId: typeof R05_F28_FEATURE_ID;
    contractId: typeof R05_F28_CONTRACT_ID;
    contractSchema: typeof R05_F28_CONTRACT_SCHEMA;
    entity: typeof R05_F28_ENTITY;
    tenantId: string;
    actorId: string;
    operation: LightRagOperation;
    idempotencyKey: string;
    ingestedEntities: number;
    ingestedEdges: number;
    returnedContextCount: number;
    maxHopReached: number;
    degraded: boolean;
    fallbackReason: string | null;
    latencyMs: number;
  };
};

export type LightRagEnrichmentResponse = {
  ok: true;
  status: 200;
  contractId: typeof R05_F28_CONTRACT_ID;
  contractSchema: typeof R05_F28_CONTRACT_SCHEMA;
  entity: typeof R05_F28_ENTITY;
  tenantId: string;
  actorId: string;
  operation: LightRagOperation;
  idempotencyKey: string;
  idempotencyReplay: boolean;
  degraded: boolean;
  fallbackReason: string | null;
  ingestion: {
    entitiesUpserted: number;
    edgesUpserted: number;
  };
  enrichment: {
    query: string | null;
    maxHopsRequested: number;
    maxHopsExecuted: number;
    maxHopReached: number;
    topK: number;
    contextPack: readonly ContextPackItem[];
    subgraph: {
      nodeCount: number;
      edgeCount: number;
      edges: readonly ContextPackEdge[];
    };
    renderedContext: string;
  };
  latencyMs: number;
  eventId: string;
};

export type LightRagErrorCode =
  | "VALIDATION_ERROR"
  | "TENANT_ACCESS_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "METHOD_NOT_ALLOWED";

export type LightRagErrorResponse = {
  ok: false;
  status: 400 | 403 | 405 | 409;
  code: LightRagErrorCode;
  message: string;
  contractId: typeof R05_F28_CONTRACT_ID;
  contractSchema: typeof R05_F28_CONTRACT_SCHEMA;
  details?: readonly string[];
};

export type LightRagAdapterResult =
  | LightRagEnrichmentResponse
  | LightRagErrorResponse;

export type LightRagStatusResponse = {
  ok: true;
  status: 200;
  featureId: typeof R05_F28_FEATURE_ID;
  contractId: typeof R05_F28_CONTRACT_ID;
  contractSchema: typeof R05_F28_CONTRACT_SCHEMA;
  entity: typeof R05_F28_ENTITY;
  route: typeof R05_F28_ROUTE;
  eventType: typeof R05_F28_EVENT_TYPE;
  tenantId: string;
  actorId: string;
  engineAvailable: boolean;
  graphStats: {
    entityCount: number;
    edgeCount: number;
  };
};

export type LightRagEngineProbe = () => {
  available: boolean;
  reason?: string;
};

export type LightRagAdapterOptions = {
  engineProbe?: LightRagEngineProbe;
  onEvent?: (event: LightRagCloudEvent) => void;
};

type TenantGraphPartition = {
  entities: Map<string, StoredGraphEntity>;
  edges: Map<string, StoredGraphEdge>;
  adjacency: Map<string, Set<string>>;
};

type IdempotencyRecord = {
  requestHash: string;
  response: LightRagEnrichmentResponse;
};

type ValidationSuccess = {
  ok: true;
  value: ValidatedOwn08Request;
};

type ValidationFailure = {
  ok: false;
  status: 400 | 403;
  code: "VALIDATION_ERROR" | "TENANT_ACCESS_DENIED";
  message: string;
  details: readonly string[];
};

export type Own08ValidationResult = ValidationSuccess | ValidationFailure;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown, maxLen = 256): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLen;
};

const tokenize = (text: string): string[] => {
  const raw = text.toLowerCase().match(/[a-z0-9_]+/g);
  if (!raw) {
    return [];
  }
  const unique = new Set<string>();
  for (const token of raw) {
    if (token.length >= 2) {
      unique.add(token);
    }
  }
  return Array.from(unique);
};

const buildEntityTokenSet = (entity: NormalizedGraphEntity): Set<string> => {
  const combined = [
    entity.name,
    entity.entityType,
    entity.summary,
    ...entity.keywords,
  ].join(" ");
  return new Set(tokenize(combined));
};

const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const sortedKeys = Object.keys(value).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const val = value[key];
      if (val !== undefined) {
        out[key] = canonicalizeValue(val);
      }
    }
    return out;
  }
  return value;
};

const hashRequestPayload = (validated: ValidatedOwn08Request): string => {
  const canonical = canonicalizeValue({
    contractVersion: validated.contractVersion,
    operation: validated.operation,
    tenantId: validated.tenantId,
    actorId: validated.actorId,
    entities: validated.entities,
    edges: validated.edges,
    query: validated.query ?? null,
    maxHops: validated.maxHops,
    topK: validated.topK,
  });
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
};

const parseMetadata = (
  raw: unknown,
  path: string,
  errors: string[]
): Record<string, string | number | boolean> => {
  if (raw === undefined) {
    return {};
  }
  if (!isRecord(raw)) {
    errors.push(`${path} must be a flat key-value object`);
    return {};
  }
  const result: Record<string, string | number | boolean> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (
      typeof v === "string" ||
      (typeof v === "number" && Number.isFinite(v)) ||
      typeof v === "boolean"
    ) {
      result[k] = v;
    } else {
      errors.push(`${path}.${k} must be a string, finite number, or boolean`);
    }
  }
  return result;
};

export const validateOwn08Request = (raw: unknown): Own08ValidationResult => {
  if (!isRecord(raw)) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      message: "OWN-08 request payload must be a JSON object",
      details: ["payload must be an object"],
    };
  }

  const errors: string[] = [];

  if (
    raw.contractVersion !== undefined &&
    raw.contractVersion !== R05_F28_CONTRACT_SCHEMA
  ) {
    errors.push(`contractVersion must be "${R05_F28_CONTRACT_SCHEMA}"`);
  }

  if (!isNonEmptyString(raw.tenantId, 128)) {
    errors.push("tenantId must be a non-empty string (<= 128 chars)");
  }
  if (!isNonEmptyString(raw.actorId, 128)) {
    errors.push("actorId must be a non-empty string (<= 128 chars)");
  }
  if (!isNonEmptyString(raw.idempotencyKey, 128)) {
    errors.push("idempotencyKey must be a non-empty string (<= 128 chars)");
  } else if (raw.idempotencyKey.trim().length < 4) {
    errors.push("idempotencyKey must be at least 4 characters long");
  }

  const tenantId = isNonEmptyString(raw.tenantId, 128)
    ? raw.tenantId.trim()
    : "";
  const actorId = isNonEmptyString(raw.actorId, 128) ? raw.actorId.trim() : "";
  const idempotencyKey = isNonEmptyString(raw.idempotencyKey, 128)
    ? raw.idempotencyKey.trim()
    : "";

  let maxHops: number = R05_F28_MAX_HOPS_LIMIT;
  if (raw.maxHops !== undefined) {
    if (
      typeof raw.maxHops !== "number" ||
      !Number.isInteger(raw.maxHops) ||
      raw.maxHops < 1 ||
      raw.maxHops > R05_F28_MAX_HOPS_LIMIT
    ) {
      errors.push(
        `maxHops must be an integer between 1 and ${String(R05_F28_MAX_HOPS_LIMIT)}`
      );
    } else {
      maxHops = raw.maxHops;
    }
  }

  let topK: number = R05_F28_DEFAULT_TOP_K;
  if (raw.topK !== undefined) {
    if (
      typeof raw.topK !== "number" ||
      !Number.isInteger(raw.topK) ||
      raw.topK < 1 ||
      raw.topK > R05_F28_MAX_TOP_K
    ) {
      errors.push(
        `topK must be an integer between 1 and ${String(R05_F28_MAX_TOP_K)}`
      );
    } else {
      topK = raw.topK;
    }
  }

  let query: string | undefined;
  if (raw.query !== undefined) {
    if (!isNonEmptyString(raw.query, 2000)) {
      errors.push("query must be a non-empty string (<= 2000 chars)");
    } else {
      query = raw.query.trim();
    }
  }

  const normalizedEntities: NormalizedGraphEntity[] = [];
  if (raw.entities !== undefined) {
    if (!Array.isArray(raw.entities)) {
      errors.push("entities must be an array");
    } else {
      for (let i = 0; i < raw.entities.length; i += 1) {
        const entry: unknown = raw.entities[i];
        const prefix = `entities[${String(i)}]`;
        if (!isRecord(entry)) {
          errors.push(`${prefix} must be an object`);
          continue;
        }
        if (entry.tenantId !== undefined) {
          if (!isNonEmptyString(entry.tenantId, 128)) {
            errors.push(`${prefix}.tenantId must be a non-empty string`);
            continue;
          }
          if (tenantId.length > 0 && entry.tenantId.trim() !== tenantId) {
            return {
              ok: false,
              status: 403,
              code: "TENANT_ACCESS_DENIED",
              message: `Cross-tenant entity rejected at ${prefix}`,
              details: [`${prefix}.tenantId does not match request tenantId`],
            };
          }
        }
        if (!isNonEmptyString(entry.entityId, 128)) {
          errors.push(`${prefix}.entityId must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.name, 256)) {
          errors.push(`${prefix}.name must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.entityType, 64)) {
          errors.push(`${prefix}.entityType must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.sourceRef, 512)) {
          errors.push(`${prefix}.sourceRef must be a non-empty string`);
        }
        const summary =
          entry.summary === undefined
            ? ""
            : typeof entry.summary === "string"
              ? entry.summary.trim()
              : "";
        if (entry.summary !== undefined && typeof entry.summary !== "string") {
          errors.push(`${prefix}.summary must be a string`);
        }

        const keywords: string[] = [];
        if (entry.keywords !== undefined) {
          if (!Array.isArray(entry.keywords)) {
            errors.push(`${prefix}.keywords must be an array of strings`);
          } else {
            for (const kw of entry.keywords) {
              if (!isNonEmptyString(kw, 128)) {
                errors.push(
                  `${prefix}.keywords entries must be non-empty strings`
                );
              } else {
                keywords.push(kw.trim());
              }
            }
          }
        }

        let weight = 1;
        if (entry.weight !== undefined) {
          if (
            typeof entry.weight !== "number" ||
            !Number.isFinite(entry.weight) ||
            entry.weight <= 0 ||
            entry.weight > 10
          ) {
            errors.push(`${prefix}.weight must be a finite number in (0, 10]`);
          } else {
            weight = entry.weight;
          }
        }

        const metadata = parseMetadata(
          entry.metadata,
          `${prefix}.metadata`,
          errors
        );

        if (
          isNonEmptyString(entry.entityId, 128) &&
          isNonEmptyString(entry.name, 256) &&
          isNonEmptyString(entry.entityType, 64) &&
          isNonEmptyString(entry.sourceRef, 512)
        ) {
          normalizedEntities.push({
            entityId: entry.entityId.trim(),
            tenantId,
            name: entry.name.trim(),
            entityType: entry.entityType.trim(),
            summary,
            keywords,
            sourceRef: entry.sourceRef.trim(),
            weight,
            metadata,
          });
        }
      }
    }
  }

  const normalizedEdges: NormalizedGraphEdge[] = [];
  if (raw.edges !== undefined) {
    if (!Array.isArray(raw.edges)) {
      errors.push("edges must be an array");
    } else {
      for (let i = 0; i < raw.edges.length; i += 1) {
        const entry: unknown = raw.edges[i];
        const prefix = `edges[${String(i)}]`;
        if (!isRecord(entry)) {
          errors.push(`${prefix} must be an object`);
          continue;
        }
        if (entry.tenantId !== undefined) {
          if (!isNonEmptyString(entry.tenantId, 128)) {
            errors.push(`${prefix}.tenantId must be a non-empty string`);
            continue;
          }
          if (tenantId.length > 0 && entry.tenantId.trim() !== tenantId) {
            return {
              ok: false,
              status: 403,
              code: "TENANT_ACCESS_DENIED",
              message: `Cross-tenant edge rejected at ${prefix}`,
              details: [`${prefix}.tenantId does not match request tenantId`],
            };
          }
        }
        if (!isNonEmptyString(entry.edgeId, 128)) {
          errors.push(`${prefix}.edgeId must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.sourceEntityId, 128)) {
          errors.push(`${prefix}.sourceEntityId must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.targetEntityId, 128)) {
          errors.push(`${prefix}.targetEntityId must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.relationType, 64)) {
          errors.push(`${prefix}.relationType must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.evidence, 1000)) {
          errors.push(`${prefix}.evidence must be a non-empty string`);
        }
        if (!isNonEmptyString(entry.sourceRef, 512)) {
          errors.push(`${prefix}.sourceRef must be a non-empty string`);
        }

        let weight = 1;
        if (entry.weight !== undefined) {
          if (
            typeof entry.weight !== "number" ||
            !Number.isFinite(entry.weight) ||
            entry.weight <= 0 ||
            entry.weight > 10
          ) {
            errors.push(`${prefix}.weight must be a finite number in (0, 10]`);
          } else {
            weight = entry.weight;
          }
        }

        if (
          isNonEmptyString(entry.edgeId, 128) &&
          isNonEmptyString(entry.sourceEntityId, 128) &&
          isNonEmptyString(entry.targetEntityId, 128) &&
          isNonEmptyString(entry.relationType, 64) &&
          isNonEmptyString(entry.evidence, 1000) &&
          isNonEmptyString(entry.sourceRef, 512)
        ) {
          normalizedEdges.push({
            edgeId: entry.edgeId.trim(),
            tenantId,
            sourceEntityId: entry.sourceEntityId.trim(),
            targetEntityId: entry.targetEntityId.trim(),
            relationType: entry.relationType.trim(),
            weight,
            evidence: entry.evidence.trim(),
            sourceRef: entry.sourceRef.trim(),
          });
        }
      }
    }
  }

  let operation: LightRagOperation;
  if (raw.operation !== undefined) {
    if (
      raw.operation !== "ingest" &&
      raw.operation !== "enrich" &&
      raw.operation !== "sync_and_enrich"
    ) {
      errors.push('operation must be "ingest", "enrich", or "sync_and_enrich"');
      operation = "enrich";
    } else {
      operation = raw.operation;
    }
  } else {
    const hasGraphWrites =
      normalizedEntities.length > 0 || normalizedEdges.length > 0;
    const hasQuery = query !== undefined;
    if (hasGraphWrites && hasQuery) {
      operation = "sync_and_enrich";
    } else if (hasGraphWrites) {
      operation = "ingest";
    } else {
      operation = "enrich";
    }
  }

  if (
    operation === "ingest" &&
    normalizedEntities.length === 0 &&
    normalizedEdges.length === 0
  ) {
    errors.push(
      "ingest operation requires at least one entity or edge to upsert"
    );
  }
  if (
    (operation === "enrich" || operation === "sync_and_enrich") &&
    query === undefined
  ) {
    errors.push(`${operation} operation requires a non-empty query string`);
  }

  if (errors.length > 0) {
    return {
      ok: false,
      status: 400,
      code: "VALIDATION_ERROR",
      message: "OWN-08 schema validation failed",
      details: errors,
    };
  }

  return {
    ok: true,
    value: {
      contractVersion: R05_F28_CONTRACT_SCHEMA,
      operation,
      tenantId,
      actorId,
      idempotencyKey,
      entities: normalizedEntities,
      edges: normalizedEdges,
      query,
      maxHops,
      topK,
    },
  };
};

const roundScore = (value: number): number => {
  return Math.round(value * 10000) / 10000;
};

const computeLexicalScore = (
  entity: StoredGraphEntity,
  queryTokens: readonly string[],
  normalizedQuery: string
): number => {
  if (queryTokens.length === 0) {
    return 0;
  }
  let matched = 0;
  const lowerName = entity.name.toLowerCase();
  const lowerSummary = entity.summary.toLowerCase();
  let fieldBoost = 0;

  for (const token of queryTokens) {
    if (entity.searchTokens.has(token)) {
      matched += 1;
      if (lowerName.includes(token)) {
        fieldBoost += 0.35;
      }
      if (lowerSummary.includes(token)) {
        fieldBoost += 0.15;
      }
    }
  }

  if (matched === 0) {
    return 0;
  }

  const coverage = matched / queryTokens.length;
  const exactPhraseBonus = lowerName.includes(normalizedQuery) ? 0.5 : 0;
  const normalizedEntityWeight = Math.min(entity.weight, 10) / 2 + 0.5;
  return roundScore(
    (coverage + fieldBoost + exactPhraseBonus) * normalizedEntityWeight
  );
};

export class LightRagMultiHopAdapter {
  private readonly partitions: Map<string, TenantGraphPartition>;
  private readonly idempotencyStore: Map<string, IdempotencyRecord>;
  private readonly emittedEvents: LightRagCloudEvent[];
  private readonly onEvent: ((event: LightRagCloudEvent) => void) | undefined;
  private engineProbe: LightRagEngineProbe;

  constructor(options: LightRagAdapterOptions = {}) {
    this.partitions = new Map();
    this.idempotencyStore = new Map();
    this.emittedEvents = [];
    this.onEvent = options.onEvent;
    this.engineProbe = options.engineProbe ?? (() => ({ available: true }));
  }

  setEngineAvailability = (available: boolean, reason?: string): void => {
    this.engineProbe = () => ({ available, reason });
  };

  getEmittedEvents = (tenantId?: string): readonly LightRagCloudEvent[] => {
    if (tenantId === undefined) {
      return [...this.emittedEvents];
    }
    return this.emittedEvents.filter(
      (event) => event.data.tenantId === tenantId
    );
  };

  getTenantGraphStats = (
    tenantId: string
  ): { entityCount: number; edgeCount: number } => {
    const partition = this.partitions.get(tenantId);
    if (!partition) {
      return { entityCount: 0, edgeCount: 0 };
    }
    return {
      entityCount: partition.entities.size,
      edgeCount: partition.edges.size,
    };
  };

  private getOrCreatePartition = (tenantId: string): TenantGraphPartition => {
    const existing = this.partitions.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantGraphPartition = {
      entities: new Map(),
      edges: new Map(),
      adjacency: new Map(),
    };
    this.partitions.set(tenantId, created);
    return created;
  };

  private checkRebacAccess = (
    auth: RebacAuthContext,
    targetTenantId: string,
    targetActorId: string
  ): LightRagErrorResponse | null => {
    if (auth.tenantId !== targetTenantId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Actor "${auth.actorId}" in tenant "${auth.tenantId}" is denied access to tenant "${targetTenantId}"`,
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      };
    }
    if (
      auth.allowedTenants !== undefined &&
      !auth.allowedTenants.includes(targetTenantId)
    ) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Tenant "${targetTenantId}" is not in actor's authorized ReBAC scope`,
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      };
    }
    if (auth.actorId !== targetActorId) {
      return {
        ok: false,
        status: 403,
        code: "TENANT_ACCESS_DENIED",
        message: `Authenticated actor "${auth.actorId}" cannot impersonate actor "${targetActorId}"`,
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      };
    }
    return null;
  };

  private upsertGraphData = (
    tenantId: string,
    entities: readonly NormalizedGraphEntity[],
    edges: readonly NormalizedGraphEdge[]
  ): { entitiesUpserted: number; edgesUpserted: number } => {
    const partition = this.getOrCreatePartition(tenantId);
    const now = new Date().toISOString();

    for (const incoming of entities) {
      if (incoming.tenantId !== tenantId) {
        continue;
      }
      const existing = partition.entities.get(incoming.entityId);
      const mergedKeywords = existing
        ? Array.from(new Set([...existing.keywords, ...incoming.keywords]))
        : [...incoming.keywords];
      const mergedMetadata = existing
        ? { ...existing.metadata, ...incoming.metadata }
        : { ...incoming.metadata };
      const normalized: NormalizedGraphEntity = {
        ...incoming,
        tenantId,
        keywords: mergedKeywords,
        metadata: mergedMetadata,
      };
      const stored: StoredGraphEntity = {
        ...normalized,
        version: existing ? existing.version + 1 : 1,
        updatedAt: now,
        searchTokens: buildEntityTokenSet(normalized),
      };
      partition.entities.set(stored.entityId, stored);
      if (!partition.adjacency.has(stored.entityId)) {
        partition.adjacency.set(stored.entityId, new Set());
      }
    }

    for (const incomingEdge of edges) {
      if (incomingEdge.tenantId !== tenantId) {
        continue;
      }
      const existingEdge = partition.edges.get(incomingEdge.edgeId);
      const storedEdge: StoredGraphEdge = {
        ...incomingEdge,
        tenantId,
        version: existingEdge ? existingEdge.version + 1 : 1,
        updatedAt: now,
        relationTokens: new Set(
          tokenize(`${incomingEdge.relationType} ${incomingEdge.evidence}`)
        ),
      };
      partition.edges.set(storedEdge.edgeId, storedEdge);

      const sourceAdj =
        partition.adjacency.get(storedEdge.sourceEntityId) ?? new Set<string>();
      sourceAdj.add(storedEdge.edgeId);
      partition.adjacency.set(storedEdge.sourceEntityId, sourceAdj);

      const targetAdj =
        partition.adjacency.get(storedEdge.targetEntityId) ?? new Set<string>();
      targetAdj.add(storedEdge.edgeId);
      partition.adjacency.set(storedEdge.targetEntityId, targetAdj);
    }

    return {
      entitiesUpserted: entities.length,
      edgesUpserted: edges.length,
    };
  };

  private runMultiHopQuery = (
    tenantId: string,
    query: string,
    maxHops: number,
    topK: number,
    degradedMode: boolean
  ): {
    maxHopsExecuted: number;
    maxHopReached: number;
    contextPack: readonly ContextPackItem[];
    subgraphEdges: readonly ContextPackEdge[];
    renderedContext: string;
  } => {
    const partition = this.partitions.get(tenantId);
    const effectiveMaxHops = degradedMode
      ? 1
      : Math.min(maxHops, R05_F28_MAX_HOPS_LIMIT);

    if (!partition || partition.entities.size === 0) {
      return {
        maxHopsExecuted: effectiveMaxHops,
        maxHopReached: 0,
        contextPack: [],
        subgraphEdges: [],
        renderedContext: "",
      };
    }

    const queryTokens = tokenize(query);
    const normalizedQuery = query.trim().toLowerCase();

    const lexicalScores = new Map<string, number>();
    const seedCandidates: { entityId: string; score: number }[] = [];

    for (const entity of partition.entities.values()) {
      if (entity.tenantId !== tenantId) {
        continue;
      }
      const score = computeLexicalScore(entity, queryTokens, normalizedQuery);
      if (score > 0) {
        lexicalScores.set(entity.entityId, score);
        seedCandidates.push({ entityId: entity.entityId, score });
      }
    }

    seedCandidates.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      return a.entityId.localeCompare(b.entityId);
    });

    const maxSeeds = Math.min(seedCandidates.length, Math.max(topK, 12));
    const seeds = seedCandidates.slice(0, maxSeeds);

    type DiscoveryState = {
      entityId: string;
      hop: number;
      lexicalScore: number;
      graphScore: number;
      path: string[];
      citations: CitationProvenance[];
    };

    const discovered = new Map<string, DiscoveryState>();
    const queue: { entityId: string; hop: number; carriedScore: number }[] = [];
    const collectedEdges = new Map<string, ContextPackEdge>();

    for (const seed of seeds) {
      const entity = partition.entities.get(seed.entityId);
      if (!entity || entity.tenantId !== tenantId) {
        continue;
      }
      discovered.set(seed.entityId, {
        entityId: seed.entityId,
        hop: 0,
        lexicalScore: seed.score,
        graphScore: 0,
        path: [seed.entityId],
        citations: [
          {
            sourceRef: entity.sourceRef,
            entityId: entity.entityId,
            hop: 0,
          },
        ],
      });
      queue.push({
        entityId: seed.entityId,
        hop: 0,
        carriedScore: seed.score,
      });
    }

    const hopDecay = (hop: number): number => {
      if (hop === 1) {
        return 0.72;
      }
      return 0.48;
    };

    let head = 0;
    let maxHopReached = 0;

    while (head < queue.length) {
      const current = queue[head];
      head += 1;
      if (!current || current.hop >= effectiveMaxHops) {
        continue;
      }

      const incidentEdgeIds = partition.adjacency.get(current.entityId);
      if (!incidentEdgeIds) {
        continue;
      }

      const currentState = discovered.get(current.entityId);
      if (!currentState) {
        continue;
      }

      for (const edgeId of incidentEdgeIds) {
        const edge = partition.edges.get(edgeId);
        if (!edge || edge.tenantId !== tenantId) {
          continue;
        }

        const neighborId =
          edge.sourceEntityId === current.entityId
            ? edge.targetEntityId
            : edge.sourceEntityId;

        const neighbor = partition.entities.get(neighborId);
        if (!neighbor || neighbor.tenantId !== tenantId) {
          continue;
        }

        const nextHop = current.hop + 1;
        if (nextHop > effectiveMaxHops) {
          continue;
        }

        // In degraded mode, local 1-hop fallback only includes direct 1-hop neighbors
        // without deep multi-hop R42 LightRAG graph propagation.
        if (degradedMode && nextHop > 1) {
          continue;
        }

        let relationOverlap = 0;
        for (const token of queryTokens) {
          if (edge.relationTokens.has(token)) {
            relationOverlap += 0.2;
          }
        }

        const normalizedEdgeWeight = Math.min(edge.weight, 10) / 5 + 0.4;
        const propagatedGraphScore = roundScore(
          current.carriedScore * hopDecay(nextHop) * normalizedEdgeWeight +
            relationOverlap
        );

        collectedEdges.set(edge.edgeId, {
          edgeId: edge.edgeId,
          sourceEntityId: edge.sourceEntityId,
          targetEntityId: edge.targetEntityId,
          relationType: edge.relationType,
          weight: edge.weight,
          evidence: edge.evidence,
          sourceRef: edge.sourceRef,
        });

        const neighborLexical = lexicalScores.get(neighborId) ?? 0;
        const existingNeighbor = discovered.get(neighborId);

        const edgeCitation: CitationProvenance = {
          sourceRef: edge.sourceRef,
          entityId: neighbor.entityId,
          hop: nextHop,
          edgeId: edge.edgeId,
          relationType: edge.relationType,
          evidence: edge.evidence,
        };
        const entityCitation: CitationProvenance = {
          sourceRef: neighbor.sourceRef,
          entityId: neighbor.entityId,
          hop: nextHop,
        };

        if (!existingNeighbor) {
          discovered.set(neighborId, {
            entityId: neighborId,
            hop: nextHop,
            lexicalScore: neighborLexical,
            graphScore: propagatedGraphScore,
            path: [...currentState.path, neighborId],
            citations: [entityCitation, edgeCitation],
          });
          if (nextHop > maxHopReached) {
            maxHopReached = nextHop;
          }
          if (nextHop < effectiveMaxHops) {
            queue.push({
              entityId: neighborId,
              hop: nextHop,
              carriedScore: Math.max(propagatedGraphScore, neighborLexical),
            });
          }
        } else {
          const alreadyHasEdgeCitation = existingNeighbor.citations.some(
            (c) => c.edgeId === edge.edgeId
          );
          if (!alreadyHasEdgeCitation) {
            existingNeighbor.citations.push(edgeCitation);
          }
          if (propagatedGraphScore > existingNeighbor.graphScore) {
            existingNeighbor.graphScore = propagatedGraphScore;
            if (nextHop < existingNeighbor.hop) {
              existingNeighbor.hop = nextHop;
              existingNeighbor.path = [...currentState.path, neighborId];
            }
          }
        }
      }
    }

    const rankedItems: ContextPackItem[] = [];
    for (const state of discovered.values()) {
      const entity = partition.entities.get(state.entityId);
      if (!entity || entity.tenantId !== tenantId) {
        continue;
      }
      const hybridScore = roundScore(state.lexicalScore + state.graphScore);
      rankedItems.push({
        entityId: entity.entityId,
        tenantId: entity.tenantId,
        name: entity.name,
        entityType: entity.entityType,
        summary: entity.summary,
        hop: state.hop,
        lexicalScore: state.lexicalScore,
        graphScore: state.graphScore,
        hybridScore,
        path: state.path,
        citations: state.citations,
      });
    }

    rankedItems.sort((a, b) => {
      if (b.hybridScore !== a.hybridScore) {
        return b.hybridScore - a.hybridScore;
      }
      if (a.hop !== b.hop) {
        return a.hop - b.hop;
      }
      return a.entityId.localeCompare(b.entityId);
    });

    const topItems = rankedItems.slice(0, topK);
    const topIds = new Set(topItems.map((item) => item.entityId));
    const filteredEdges = Array.from(collectedEdges.values()).filter(
      (edge) =>
        topIds.has(edge.sourceEntityId) && topIds.has(edge.targetEntityId)
    );

    const renderedContext = topItems
      .map((item) => {
        const refs = Array.from(
          new Set(item.citations.map((c) => c.sourceRef))
        ).join(", ");
        return `[hop:${String(item.hop)}] ${item.name} (${item.entityType}): ${item.summary} [citations: ${refs}]`;
      })
      .join("\n");

    return {
      maxHopsExecuted: effectiveMaxHops,
      maxHopReached,
      contextPack: topItems,
      subgraphEdges: filteredEdges,
      renderedContext,
    };
  };

  execute = (
    rawRequest: unknown,
    auth: RebacAuthContext
  ): LightRagAdapterResult => {
    const startMs = performance.now();

    const validation = validateOwn08Request(rawRequest);
    if (!validation.ok) {
      return {
        ok: false,
        status: validation.status,
        code: validation.code,
        message: validation.message,
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
        details: validation.details,
      };
    }

    const validated = validation.value;

    const rebacFailure = this.checkRebacAccess(
      auth,
      validated.tenantId,
      validated.actorId
    );
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    const idempotencyScopeKey = `${validated.tenantId}::${validated.idempotencyKey}`;
    const requestHash = hashRequestPayload(validated);
    const existingRecord = this.idempotencyStore.get(idempotencyScopeKey);

    if (existingRecord) {
      if (existingRecord.requestHash !== requestHash) {
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${validated.idempotencyKey}" was already used with a different payload`,
          contractId: R05_F28_CONTRACT_ID,
          contractSchema: R05_F28_CONTRACT_SCHEMA,
        };
      }
      return {
        ...existingRecord.response,
        idempotencyReplay: true,
      };
    }

    const ingestion = this.upsertGraphData(
      validated.tenantId,
      validated.entities,
      validated.edges
    );

    let degraded = false;
    let fallbackReason: string | null = null;
    try {
      const probeResult = this.engineProbe();
      if (!probeResult.available) {
        degraded = true;
        fallbackReason =
          probeResult.reason ?? "R42_LIGHTRAG_ENGINE_UNAVAILABLE";
      }
    } catch (error: unknown) {
      degraded = true;
      fallbackReason =
        error instanceof Error && error.message.length > 0
          ? error.message
          : "R42_LIGHTRAG_ENGINE_UNAVAILABLE";
    }

    const queryResult =
      validated.query !== undefined
        ? this.runMultiHopQuery(
            validated.tenantId,
            validated.query,
            validated.maxHops,
            validated.topK,
            degraded
          )
        : {
            maxHopsExecuted: 0,
            maxHopReached: 0,
            contextPack: [] as readonly ContextPackItem[],
            subgraphEdges: [] as readonly ContextPackEdge[],
            renderedContext: "",
          };

    const latencyMs = roundScore(performance.now() - startMs);
    const eventId = randomUUID();

    const cloudEvent: LightRagCloudEvent = {
      specversion: "1.0",
      id: eventId,
      type: R05_F28_EVENT_TYPE,
      source: R05_F28_ROUTE,
      subject: R05_F28_ENTITY,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        featureId: R05_F28_FEATURE_ID,
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
        entity: R05_F28_ENTITY,
        tenantId: validated.tenantId,
        actorId: validated.actorId,
        operation: validated.operation,
        idempotencyKey: validated.idempotencyKey,
        ingestedEntities: ingestion.entitiesUpserted,
        ingestedEdges: ingestion.edgesUpserted,
        returnedContextCount: queryResult.contextPack.length,
        maxHopReached: queryResult.maxHopReached,
        degraded,
        fallbackReason,
        latencyMs,
      },
    };

    this.emittedEvents.push(cloudEvent);
    if (this.onEvent) {
      this.onEvent(cloudEvent);
    }

    const response: LightRagEnrichmentResponse = {
      ok: true,
      status: 200,
      contractId: R05_F28_CONTRACT_ID,
      contractSchema: R05_F28_CONTRACT_SCHEMA,
      entity: R05_F28_ENTITY,
      tenantId: validated.tenantId,
      actorId: validated.actorId,
      operation: validated.operation,
      idempotencyKey: validated.idempotencyKey,
      idempotencyReplay: false,
      degraded,
      fallbackReason,
      ingestion,
      enrichment: {
        query: validated.query ?? null,
        maxHopsRequested: validated.maxHops,
        maxHopsExecuted: queryResult.maxHopsExecuted,
        maxHopReached: queryResult.maxHopReached,
        topK: validated.topK,
        contextPack: queryResult.contextPack,
        subgraph: {
          nodeCount: queryResult.contextPack.length,
          edgeCount: queryResult.subgraphEdges.length,
          edges: queryResult.subgraphEdges,
        },
        renderedContext: queryResult.renderedContext,
      },
      latencyMs,
      eventId,
    };

    this.idempotencyStore.set(idempotencyScopeKey, {
      requestHash,
      response,
    });

    return response;
  };

  getStatus = (
    targetTenantId: string,
    targetActorId: string,
    auth: RebacAuthContext
  ): LightRagStatusResponse | LightRagErrorResponse => {
    const rebacFailure = this.checkRebacAccess(
      auth,
      targetTenantId,
      targetActorId
    );
    if (rebacFailure !== null) {
      return rebacFailure;
    }

    let engineAvailable = true;
    try {
      engineAvailable = this.engineProbe().available;
    } catch {
      engineAvailable = false;
    }

    return {
      ok: true,
      status: 200,
      featureId: R05_F28_FEATURE_ID,
      contractId: R05_F28_CONTRACT_ID,
      contractSchema: R05_F28_CONTRACT_SCHEMA,
      entity: R05_F28_ENTITY,
      route: R05_F28_ROUTE,
      eventType: R05_F28_EVENT_TYPE,
      tenantId: targetTenantId,
      actorId: targetActorId,
      engineAvailable,
      graphStats: this.getTenantGraphStats(targetTenantId),
    };
  };
}

export const defaultLightRagMultiHopAdapter = new LightRagMultiHopAdapter();

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract-id": R05_F28_CONTRACT_ID,
      "x-contract-schema": R05_F28_CONTRACT_SCHEMA,
    },
  });
};

const extractAuthFromHeaders = (
  headers: Headers
): RebacAuthContext | LightRagErrorResponse => {
  const tenantId = headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return {
      ok: false,
      status: 403,
      code: "TENANT_ACCESS_DENIED",
      message: "Missing required ReBAC headers: x-tenant-id and x-actor-id",
      contractId: R05_F28_CONTRACT_ID,
      contractSchema: R05_F28_CONTRACT_SCHEMA,
    };
  }
  const allowedHeader = headers.get("x-allowed-tenants")?.trim();
  const allowedTenants =
    allowedHeader && allowedHeader.length > 0
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    tenantId,
    actorId,
    allowedTenants,
  };
};

export type RouteHandlerArgs = {
  request: Request;
};

export const handleLightRagLoader = async (
  args: RouteHandlerArgs,
  adapter: LightRagMultiHopAdapter = defaultLightRagMultiHopAdapter
): Promise<Response> => {
  if (args.request.method.toUpperCase() !== "GET") {
    return jsonResponse(
      {
        ok: false,
        status: 405,
        code: "METHOD_NOT_ALLOWED",
        message: "Loader only accepts GET requests",
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      } satisfies LightRagErrorResponse,
      405
    );
  }

  const auth = extractAuthFromHeaders(args.request.headers);
  if ("ok" in auth) {
    return jsonResponse(auth, auth.status);
  }

  const url = new URL(args.request.url);
  const tenantId = url.searchParams.get("tenantId")?.trim() || auth.tenantId;
  const actorId = url.searchParams.get("actorId")?.trim() || auth.actorId;
  const query = url.searchParams.get("query")?.trim();

  if (!query) {
    const statusResult = adapter.getStatus(tenantId, actorId, auth);
    return jsonResponse(statusResult, statusResult.status);
  }

  const maxHopsParam = url.searchParams.get("maxHops");
  const topKParam = url.searchParams.get("topK");
  const idempotencyKey =
    args.request.headers.get("x-idempotency-key")?.trim() ||
    url.searchParams.get("idempotencyKey")?.trim() ||
    `get-${createHash("sha256")
      .update(
        `${tenantId}:${actorId}:${query}:${maxHopsParam ?? ""}:${topKParam ?? ""}`
      )
      .digest("hex")
      .slice(0, 16)}`;

  const payload: Record<string, unknown> = {
    contractVersion: R05_F28_CONTRACT_SCHEMA,
    operation: "enrich",
    tenantId,
    actorId,
    idempotencyKey,
    query,
  };

  if (maxHopsParam !== null) {
    payload.maxHops = Number.parseInt(maxHopsParam, 10);
  }
  if (topKParam !== null) {
    payload.topK = Number.parseInt(topKParam, 10);
  }

  const result = adapter.execute(payload, auth);
  return jsonResponse(result, result.status);
};

export const handleLightRagAction = async (
  args: RouteHandlerArgs,
  adapter: LightRagMultiHopAdapter = defaultLightRagMultiHopAdapter
): Promise<Response> => {
  if (args.request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        status: 405,
        code: "METHOD_NOT_ALLOWED",
        message: "Action only accepts POST requests",
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      } satisfies LightRagErrorResponse,
      405
    );
  }

  const auth = extractAuthFromHeaders(args.request.headers);
  if ("ok" in auth) {
    return jsonResponse(auth, auth.status);
  }

  let parsedBody: unknown;
  try {
    parsedBody = await args.request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        status: 400,
        code: "VALIDATION_ERROR",
        message: "Request body must be valid JSON",
        contractId: R05_F28_CONTRACT_ID,
        contractSchema: R05_F28_CONTRACT_SCHEMA,
      } satisfies LightRagErrorResponse,
      400
    );
  }

  if (isRecord(parsedBody) && parsedBody.idempotencyKey === undefined) {
    const headerKey = args.request.headers.get("x-idempotency-key")?.trim();
    if (headerKey) {
      parsedBody = {
        ...parsedBody,
        idempotencyKey: headerKey,
      };
    }
  }

  const result = adapter.execute(parsedBody, auth);
  return jsonResponse(result, result.status);
};

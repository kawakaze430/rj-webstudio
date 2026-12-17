import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CONTRACT_ID = "contracts.search.hybrid.http.v1" as const;
export const CONTRACT_OWNER = "OWN-07" as const;
export const ADAPTER_ROUTE =
  "/api/v2/rj_webstudio/r24-hybrid-lexical-vector-search-adapter" as const;
export const SYNC_CHECKPOINT_ENTITY =
  "rj_webstudio_search_sync_checkpoints_f14" as const;
export const CLOUD_EVENT_TYPE =
  "com.atelier.r05.r24_hybrid_lexical_vector_search_adapter.v1" as const;

export const BM25_K1 = 1.5;
export const BM25_B = 0.75;
export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 100;
export const DEFAULT_RRF_K = 60;
export const DEFAULT_LEXICAL_WEIGHT = 0.5;
export const DEFAULT_VECTOR_WEIGHT = 0.5;

export type FilterScalar = string | number | boolean;
export type FilterMap = Readonly<Record<string, FilterScalar>>;
export type DocumentMetadata = Readonly<Record<string, FilterScalar>>;

export type SearchDocumentInput = {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly vector?: readonly number[];
  readonly metadata?: DocumentMetadata;
};

export type IndexSyncRequestInput = {
  readonly contract?: string;
  readonly operation?: "index" | "sync";
  readonly tenantId: string;
  readonly actorId: string;
  readonly idempotencyKey: string;
  readonly cursor?: string;
  readonly documents: readonly SearchDocumentInput[];
};

export type ValidatedIndexSyncRequest = {
  readonly contract: typeof CONTRACT_ID;
  readonly operation: "index" | "sync";
  readonly tenantId: string;
  readonly actorId: string;
  readonly idempotencyKey: string;
  readonly cursor: string;
  readonly documents: readonly SearchDocumentInput[];
};

export type HybridSearchRequestInput = {
  readonly contract?: string;
  readonly operation?: "search";
  readonly tenantId: string;
  readonly actorId: string;
  readonly query: string;
  readonly queryVector?: readonly number[];
  readonly limit?: number;
  readonly rrfK?: number;
  readonly lexicalWeight?: number;
  readonly vectorWeight?: number;
  readonly filters?: FilterMap;
  readonly idempotencyKey?: string;
};

export type ValidatedHybridSearchRequest = {
  readonly contract: typeof CONTRACT_ID;
  readonly tenantId: string;
  readonly actorId: string;
  readonly query: string;
  readonly queryVector?: readonly number[];
  readonly limit: number;
  readonly rrfK: number;
  readonly lexicalWeight: number;
  readonly vectorWeight: number;
  readonly filters?: FilterMap;
  readonly idempotencyKey?: string;
};

export type QuantizedInt8Vector = {
  readonly values: Int8Array;
  readonly scale: number;
  readonly l2Norm: number;
  readonly dimensions: number;
};

export type IndexedDocumentRecord = {
  readonly id: string;
  readonly tenantId: string;
  readonly title: string;
  readonly content: string;
  readonly metadata: DocumentMetadata;
  readonly termFrequencies: ReadonlyMap<string, number>;
  readonly tokenCount: number;
  readonly quantizedVector?: QuantizedInt8Vector;
  readonly updatedAt: string;
};

export type SearchSyncCheckpointRecord = {
  readonly checkpointId: string;
  readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
  readonly tenantId: string;
  readonly actorId: string;
  readonly idempotencyKey: string;
  readonly cursor: string;
  readonly documentCount: number;
  readonly indexedDocumentIds: readonly string[];
  readonly payloadHash: string;
  readonly syncedAt: string;
};

export type HybridSearchHit = {
  readonly id: string;
  readonly tenantId: string;
  readonly title: string;
  readonly content: string;
  readonly metadata: DocumentMetadata;
  readonly rrfScore: number;
  readonly bm25Score: number;
  readonly vectorScore: number;
  readonly lexicalRank: number | null;
  readonly vectorRank: number | null;
};

export type HybridSearchCloudEventData = {
  readonly contract: typeof CONTRACT_ID;
  readonly owner: typeof CONTRACT_OWNER;
  readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
  readonly tenantId: string;
  readonly actorId: string;
  readonly operation: "index" | "sync" | "search";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly resultCount: number;
  readonly latencyMs: number;
  readonly checkpointId: string | null;
  readonly idempotentReplay: boolean;
};

export type HybridSearchCloudEvent = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof ADAPTER_ROUTE;
  readonly type: typeof CLOUD_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: HybridSearchCloudEventData;
};

export type AdapterErrorCode =
  | "SCHEMA_VALIDATION_ERROR"
  | "TENANT_ACCESS_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "INVALID_JSON"
  | "METHOD_NOT_ALLOWED";

export type AdapterErrorBody = {
  readonly ok: false;
  readonly contract: typeof CONTRACT_ID;
  readonly error: {
    readonly code: AdapterErrorCode;
    readonly message: string;
    readonly details?: readonly string[];
    readonly tenantId?: string;
    readonly actorId?: string;
    readonly idempotencyKey?: string;
  };
};

export type IndexSyncSuccessBody = {
  readonly ok: true;
  readonly contract: typeof CONTRACT_ID;
  readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
  readonly idempotentReplay: boolean;
  readonly checkpoint: SearchSyncCheckpointRecord;
  readonly latencyMs: number;
  readonly event: HybridSearchCloudEvent;
};

export type HybridSearchSuccessBody = {
  readonly ok: true;
  readonly contract: typeof CONTRACT_ID;
  readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
  readonly tenantId: string;
  readonly query: string;
  readonly mode: "hybrid" | "lexical_only" | "lexical_fallback";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly totalCandidates: number;
  readonly hits: readonly HybridSearchHit[];
  readonly latencyMs: number;
  readonly event: HybridSearchCloudEvent;
};

export type AdapterResult<TBody> =
  | { readonly status: number; readonly body: TBody }
  | { readonly status: number; readonly body: AdapterErrorBody };

export type AuthContext = {
  readonly actorTenantId?: string;
};

export type UpstreamVectorBackend = {
  readonly isAvailable: () => boolean;
  readonly unavailableReason?: () => string;
  readonly scoreCandidates?: (
    queryVector: QuantizedInt8Vector,
    candidates: readonly IndexedDocumentRecord[]
  ) => ReadonlyArray<{ readonly id: string; readonly score: number }>;
};

export type AdapterOptions = {
  readonly onEvent?: (event: HybridSearchCloudEvent) => void;
  readonly upstreamVectorBackend?: UpstreamVectorBackend;
};

export type ValidationResult<T> =
  | { readonly valid: true; readonly data: T }
  | { readonly valid: false; readonly errors: readonly string[] };

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isFiniteNumber = (value: unknown): value is number => {
  return typeof value === "number" && Number.isFinite(value);
};

const isFilterScalar = (value: unknown): value is FilterScalar => {
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  return isFiniteNumber(value);
};

const validateScalarMap = (
  value: unknown,
  fieldName: string,
  errors: string[]
): Record<string, FilterScalar> | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!isPlainRecord(value)) {
    errors.push(
      `${fieldName} must be a flat object of string, number, or boolean values`
    );
    return undefined;
  }
  const result: Record<string, FilterScalar> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.trim().length === 0) {
      errors.push(`${fieldName} contains an empty key`);
      continue;
    }
    if (!isFilterScalar(entry)) {
      errors.push(
        `${fieldName}.${key} must be a string, finite number, or boolean`
      );
      continue;
    }
    result[key] = entry;
  }
  return result;
};

const validateVector = (
  value: unknown,
  fieldName: string,
  errors: string[]
): number[] | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value) || value.length === 0) {
    errors.push(`${fieldName} must be a non-empty array of finite numbers`);
    return undefined;
  }
  const validated: number[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (!isFiniteNumber(item)) {
      errors.push(`${fieldName}[${String(i)}] must be a finite number`);
      return undefined;
    }
    validated.push(item);
  }
  return validated;
};

export const validateOwn07IndexSyncRequest = (
  payload: unknown
): ValidationResult<ValidatedIndexSyncRequest> => {
  if (!isPlainRecord(payload)) {
    return { valid: false, errors: ["Payload must be a JSON object"] };
  }

  const errors: string[] = [];

  if (payload.contract !== undefined && payload.contract !== CONTRACT_ID) {
    errors.push(`contract must be "${CONTRACT_ID}"`);
  }

  const operationRaw = payload.operation ?? "index";
  if (operationRaw !== "index" && operationRaw !== "sync") {
    errors.push('operation must be "index" or "sync"');
  }

  if (!isNonEmptyString(payload.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(payload.actorId)) {
    errors.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(payload.idempotencyKey)) {
    errors.push("idempotencyKey must be a non-empty string");
  }

  let cursor = "checkpoint-0";
  if (payload.cursor !== undefined) {
    if (!isNonEmptyString(payload.cursor)) {
      errors.push("cursor must be a non-empty string when provided");
    } else {
      cursor = payload.cursor.trim();
    }
  }

  const validatedDocuments: SearchDocumentInput[] = [];
  if (!Array.isArray(payload.documents) || payload.documents.length === 0) {
    errors.push("documents must be a non-empty array");
  } else {
    for (let i = 0; i < payload.documents.length; i += 1) {
      const rawDoc = payload.documents[i];
      if (!isPlainRecord(rawDoc)) {
        errors.push(`documents[${String(i)}] must be an object`);
        continue;
      }
      if (!isNonEmptyString(rawDoc.id)) {
        errors.push(`documents[${String(i)}].id must be a non-empty string`);
      }
      if (!isNonEmptyString(rawDoc.title)) {
        errors.push(`documents[${String(i)}].title must be a non-empty string`);
      }
      if (!isNonEmptyString(rawDoc.content)) {
        errors.push(
          `documents[${String(i)}].content must be a non-empty string`
        );
      }
      const vector = validateVector(
        rawDoc.vector,
        `documents[${String(i)}].vector`,
        errors
      );
      const metadata = validateScalarMap(
        rawDoc.metadata,
        `documents[${String(i)}].metadata`,
        errors
      );

      if (
        isNonEmptyString(rawDoc.id) &&
        isNonEmptyString(rawDoc.title) &&
        isNonEmptyString(rawDoc.content)
      ) {
        validatedDocuments.push({
          id: rawDoc.id.trim(),
          title: rawDoc.title.trim(),
          content: rawDoc.content.trim(),
          ...(vector !== undefined ? { vector } : {}),
          ...(metadata !== undefined ? { metadata } : {}),
        });
      }
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      contract: CONTRACT_ID,
      operation: operationRaw === "sync" ? "sync" : "index",
      tenantId: (payload.tenantId as string).trim(),
      actorId: (payload.actorId as string).trim(),
      idempotencyKey: (payload.idempotencyKey as string).trim(),
      cursor,
      documents: validatedDocuments,
    },
  };
};

export const validateOwn07HybridSearchRequest = (
  payload: unknown
): ValidationResult<ValidatedHybridSearchRequest> => {
  if (!isPlainRecord(payload)) {
    return { valid: false, errors: ["Payload must be a JSON object"] };
  }

  const errors: string[] = [];

  if (payload.contract !== undefined && payload.contract !== CONTRACT_ID) {
    errors.push(`contract must be "${CONTRACT_ID}"`);
  }

  if (payload.operation !== undefined && payload.operation !== "search") {
    errors.push('operation must be "search"');
  }

  if (!isNonEmptyString(payload.tenantId)) {
    errors.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(payload.actorId)) {
    errors.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(payload.query)) {
    errors.push("query must be a non-empty string");
  }

  const queryVector = validateVector(
    payload.queryVector,
    "queryVector",
    errors
  );

  let limit = DEFAULT_LIMIT;
  if (payload.limit !== undefined) {
    if (
      !isFiniteNumber(payload.limit) ||
      !Number.isInteger(payload.limit) ||
      payload.limit < 1 ||
      payload.limit > MAX_LIMIT
    ) {
      errors.push(
        `limit must be an integer between 1 and ${String(MAX_LIMIT)}`
      );
    } else {
      limit = payload.limit;
    }
  }

  let rrfK = DEFAULT_RRF_K;
  if (payload.rrfK !== undefined) {
    if (
      !isFiniteNumber(payload.rrfK) ||
      payload.rrfK < 1 ||
      payload.rrfK > 1000
    ) {
      errors.push("rrfK must be a finite number between 1 and 1000");
    } else {
      rrfK = payload.rrfK;
    }
  }

  let lexicalWeight = DEFAULT_LEXICAL_WEIGHT;
  if (payload.lexicalWeight !== undefined) {
    if (!isFiniteNumber(payload.lexicalWeight) || payload.lexicalWeight < 0) {
      errors.push("lexicalWeight must be a non-negative finite number");
    } else {
      lexicalWeight = payload.lexicalWeight;
    }
  }

  let vectorWeight = DEFAULT_VECTOR_WEIGHT;
  if (payload.vectorWeight !== undefined) {
    if (!isFiniteNumber(payload.vectorWeight) || payload.vectorWeight < 0) {
      errors.push("vectorWeight must be a non-negative finite number");
    } else {
      vectorWeight = payload.vectorWeight;
    }
  }

  if (lexicalWeight === 0 && vectorWeight === 0) {
    errors.push(
      "At least one of lexicalWeight or vectorWeight must be greater than 0"
    );
  }

  const filters = validateScalarMap(payload.filters, "filters", errors);

  let idempotencyKey: string | undefined;
  if (payload.idempotencyKey !== undefined) {
    if (!isNonEmptyString(payload.idempotencyKey)) {
      errors.push("idempotencyKey must be a non-empty string when provided");
    } else {
      idempotencyKey = payload.idempotencyKey.trim();
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    data: {
      contract: CONTRACT_ID,
      tenantId: (payload.tenantId as string).trim(),
      actorId: (payload.actorId as string).trim(),
      query: (payload.query as string).trim(),
      ...(queryVector !== undefined ? { queryVector } : {}),
      limit,
      rrfK,
      lexicalWeight,
      vectorWeight,
      ...(filters !== undefined ? { filters } : {}),
      ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    },
  };
};

export const tokenizeText = (text: string): string[] => {
  const normalized = text.toLowerCase().trim();
  if (normalized.length === 0) {
    return [];
  }
  return normalized.split(/[^a-z0-9]+/).filter((token) => token.length > 0);
};

const computeTermFrequencies = (
  tokens: readonly string[]
): Map<string, number> => {
  const frequencies = new Map<string, number>();
  for (const token of tokens) {
    const existing = frequencies.get(token) ?? 0;
    frequencies.set(token, existing + 1);
  }
  return frequencies;
};

export const quantizeVectorInt8 = (
  vector: readonly number[]
): QuantizedInt8Vector => {
  const dimensions = vector.length;
  const values = new Int8Array(dimensions);

  let maxAbs = 0;
  for (let i = 0; i < dimensions; i += 1) {
    const absVal = Math.abs(vector[i] ?? 0);
    if (absVal > maxAbs) {
      maxAbs = absVal;
    }
  }

  if (maxAbs === 0) {
    return {
      values,
      scale: 1,
      l2Norm: 0,
      dimensions,
    };
  }

  const scale = maxAbs / 127;
  let sumSq = 0;
  for (let i = 0; i < dimensions; i += 1) {
    const raw = (vector[i] ?? 0) / scale;
    const clamped = Math.max(-127, Math.min(127, Math.round(raw)));
    values[i] = clamped;
    sumSq += clamped * clamped;
  }

  return {
    values,
    scale,
    l2Norm: Math.sqrt(sumSq),
    dimensions,
  };
};

export const quantizedCosineSimilarity = (
  a: QuantizedInt8Vector,
  b: QuantizedInt8Vector
): number => {
  if (a.dimensions !== b.dimensions || a.l2Norm === 0 || b.l2Norm === 0) {
    return 0;
  }
  let dot = 0;
  for (let i = 0; i < a.dimensions; i += 1) {
    dot += (a.values[i] ?? 0) * (b.values[i] ?? 0);
  }
  return dot / (a.l2Norm * b.l2Norm);
};

const matchesFilters = (
  metadata: DocumentMetadata,
  filters?: FilterMap
): boolean => {
  if (filters === undefined) {
    return true;
  }
  for (const [key, expected] of Object.entries(filters)) {
    if (metadata[key] !== expected) {
      return false;
    }
  }
  return true;
};

const computeBm25Scores = (
  queryTerms: readonly string[],
  corpusDocs: readonly IndexedDocumentRecord[],
  filteredDocs: readonly IndexedDocumentRecord[]
): Map<string, number> => {
  const scores = new Map<string, number>();
  const totalDocs = corpusDocs.length;
  if (totalDocs === 0 || filteredDocs.length === 0 || queryTerms.length === 0) {
    return scores;
  }

  let totalLength = 0;
  for (const doc of corpusDocs) {
    totalLength += doc.tokenCount;
  }
  const avgDocLength = totalLength > 0 ? totalLength / totalDocs : 1;

  const uniqueQueryTerms = Array.from(new Set(queryTerms));
  const idfMap = new Map<string, number>();

  for (const term of uniqueQueryTerms) {
    let docFreq = 0;
    for (const doc of corpusDocs) {
      if ((doc.termFrequencies.get(term) ?? 0) > 0) {
        docFreq += 1;
      }
    }
    const idf = Math.log(1 + (totalDocs - docFreq + 0.5) / (docFreq + 0.5));
    idfMap.set(term, idf);
  }

  for (const doc of filteredDocs) {
    let docScore = 0;
    for (const term of uniqueQueryTerms) {
      const tf = doc.termFrequencies.get(term) ?? 0;
      if (tf === 0) {
        continue;
      }
      const idf = idfMap.get(term) ?? 0;
      const numerator = tf * (BM25_K1 + 1);
      const denominator =
        tf + BM25_K1 * (1 - BM25_B + BM25_B * (doc.tokenCount / avgDocLength));
      docScore += idf * (numerator / denominator);
    }
    if (docScore > 0) {
      scores.set(doc.id, docScore);
    }
  }

  return scores;
};

const computePayloadHash = (request: ValidatedIndexSyncRequest): string => {
  const canonicalDocuments = request.documents.map((doc) => {
    const sortedMeta =
      doc.metadata !== undefined
        ? Object.keys(doc.metadata)
            .sort()
            .reduce<Record<string, FilterScalar>>((acc, key) => {
              const val = doc.metadata?.[key];
              if (val !== undefined) {
                acc[key] = val;
              }
              return acc;
            }, {})
        : {};
    return {
      id: doc.id,
      title: doc.title,
      content: doc.content,
      vector: doc.vector ?? [],
      metadata: sortedMeta,
    };
  });

  const canonical = JSON.stringify({
    operation: request.operation,
    tenantId: request.tenantId,
    cursor: request.cursor,
    documents: canonicalDocuments,
  });

  return createHash("sha256").update(canonical).digest("hex");
};

export class R24HybridLexicalVectorSearchAdapter {
  private readonly tenantDocuments: Map<
    string,
    Map<string, IndexedDocumentRecord>
  >;
  private readonly tenantCheckpoints: Map<string, SearchSyncCheckpointRecord[]>;
  private readonly idempotencyStore: Map<
    string,
    { readonly payloadHash: string; readonly response: IndexSyncSuccessBody }
  >;
  private readonly rebacGrants: Map<string, Set<string>>;
  private readonly emittedEvents: HybridSearchCloudEvent[];
  private readonly onEvent?: (event: HybridSearchCloudEvent) => void;
  private upstreamVectorBackend: UpstreamVectorBackend;

  constructor(options: AdapterOptions = {}) {
    this.tenantDocuments = new Map();
    this.tenantCheckpoints = new Map();
    this.idempotencyStore = new Map();
    this.rebacGrants = new Map();
    this.emittedEvents = [];
    this.onEvent = options.onEvent;
    this.upstreamVectorBackend = options.upstreamVectorBackend ?? {
      isAvailable: () => true,
    };
  }

  grantTenantAccess(actorId: string, tenantId: string): void {
    const normalizedActor = actorId.trim();
    const normalizedTenant = tenantId.trim();
    const existing = this.rebacGrants.get(normalizedActor) ?? new Set<string>();
    existing.add(normalizedTenant);
    this.rebacGrants.set(normalizedActor, existing);
  }

  revokeTenantAccess(actorId: string, tenantId: string): void {
    const normalizedActor = actorId.trim();
    const normalizedTenant = tenantId.trim();
    const existing = this.rebacGrants.get(normalizedActor);
    if (existing !== undefined) {
      existing.delete(normalizedTenant);
    }
  }

  setUpstreamVectorBackend(backend: UpstreamVectorBackend): void {
    this.upstreamVectorBackend = backend;
  }

  getEmittedEvents(): readonly HybridSearchCloudEvent[] {
    return [...this.emittedEvents];
  }

  getCheckpoints(
    tenantId: string,
    actorId: string,
    authContext?: AuthContext
  ): AdapterResult<{
    readonly ok: true;
    readonly contract: typeof CONTRACT_ID;
    readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
    readonly tenantId: string;
    readonly checkpoints: readonly SearchSyncCheckpointRecord[];
  }> {
    const accessDenial = this.verifyRebacAccess(actorId, tenantId, authContext);
    if (accessDenial !== null) {
      return accessDenial;
    }
    const checkpoints = this.tenantCheckpoints.get(tenantId) ?? [];
    return {
      status: 200,
      body: {
        ok: true,
        contract: CONTRACT_ID,
        entity: SYNC_CHECKPOINT_ENTITY,
        tenantId,
        checkpoints: [...checkpoints],
      },
    };
  }

  getHealth(): {
    readonly ok: true;
    readonly contract: typeof CONTRACT_ID;
    readonly owner: typeof CONTRACT_OWNER;
    readonly route: typeof ADAPTER_ROUTE;
    readonly entity: typeof SYNC_CHECKPOINT_ENTITY;
    readonly eventType: typeof CLOUD_EVENT_TYPE;
    readonly upstreamVectorAvailable: boolean;
  } {
    return {
      ok: true,
      contract: CONTRACT_ID,
      owner: CONTRACT_OWNER,
      route: ADAPTER_ROUTE,
      entity: SYNC_CHECKPOINT_ENTITY,
      eventType: CLOUD_EVENT_TYPE,
      upstreamVectorAvailable: this.upstreamVectorBackend.isAvailable(),
    };
  }

  indexDocuments(
    input: unknown,
    authContext?: AuthContext
  ): AdapterResult<IndexSyncSuccessBody> {
    const startMs = performance.now();
    const validation = validateOwn07IndexSyncRequest(input);
    if (!validation.valid) {
      return {
        status: 400,
        body: {
          ok: false,
          contract: CONTRACT_ID,
          error: {
            code: "SCHEMA_VALIDATION_ERROR",
            message: "Invalid OWN-07 index/sync request payload",
            details: validation.errors,
          },
        },
      };
    }

    const req = validation.data;
    const accessDenial = this.verifyRebacAccess(
      req.actorId,
      req.tenantId,
      authContext
    );
    if (accessDenial !== null) {
      return accessDenial;
    }

    const scopedKey = `${req.tenantId}::${req.idempotencyKey}`;
    const payloadHash = computePayloadHash(req);
    const existingEntry = this.idempotencyStore.get(scopedKey);

    if (existingEntry !== undefined) {
      if (existingEntry.payloadHash !== payloadHash) {
        return {
          status: 409,
          body: {
            ok: false,
            contract: CONTRACT_ID,
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different index/sync payload",
              tenantId: req.tenantId,
              actorId: req.actorId,
              idempotencyKey: req.idempotencyKey,
            },
          },
        };
      }

      const replayLatencyMs = Number((performance.now() - startMs).toFixed(3));
      const replayEvent = this.emitCloudEvent({
        tenantId: req.tenantId,
        actorId: req.actorId,
        operation: req.operation,
        degraded: false,
        fallbackReason: null,
        resultCount: existingEntry.response.checkpoint.documentCount,
        latencyMs: replayLatencyMs,
        checkpointId: existingEntry.response.checkpoint.checkpointId,
        idempotentReplay: true,
      });

      return {
        status: 200,
        body: {
          ...existingEntry.response,
          idempotentReplay: true,
          latencyMs: replayLatencyMs,
          event: replayEvent,
        },
      };
    }

    const tenantIndex =
      this.tenantDocuments.get(req.tenantId) ??
      new Map<string, IndexedDocumentRecord>();
    this.tenantDocuments.set(req.tenantId, tenantIndex);

    const nowIso = new Date().toISOString();
    const indexedIds: string[] = [];

    for (const doc of req.documents) {
      const tokens = tokenizeText(`${doc.title} ${doc.content}`);
      const termFrequencies = computeTermFrequencies(tokens);
      const quantizedVector =
        doc.vector !== undefined ? quantizeVectorInt8(doc.vector) : undefined;

      const record: IndexedDocumentRecord = {
        id: doc.id,
        tenantId: req.tenantId,
        title: doc.title,
        content: doc.content,
        metadata: doc.metadata ?? {},
        termFrequencies,
        tokenCount: tokens.length,
        ...(quantizedVector !== undefined ? { quantizedVector } : {}),
        updatedAt: nowIso,
      };
      tenantIndex.set(doc.id, record);
      indexedIds.push(doc.id);
    }

    const checkpoint: SearchSyncCheckpointRecord = {
      checkpointId: randomUUID(),
      entity: SYNC_CHECKPOINT_ENTITY,
      tenantId: req.tenantId,
      actorId: req.actorId,
      idempotencyKey: req.idempotencyKey,
      cursor: req.cursor,
      documentCount: indexedIds.length,
      indexedDocumentIds: indexedIds,
      payloadHash,
      syncedAt: nowIso,
    };

    const existingCheckpoints = this.tenantCheckpoints.get(req.tenantId) ?? [];
    existingCheckpoints.push(checkpoint);
    this.tenantCheckpoints.set(req.tenantId, existingCheckpoints);

    const latencyMs = Number((performance.now() - startMs).toFixed(3));
    const event = this.emitCloudEvent({
      tenantId: req.tenantId,
      actorId: req.actorId,
      operation: req.operation,
      degraded: false,
      fallbackReason: null,
      resultCount: indexedIds.length,
      latencyMs,
      checkpointId: checkpoint.checkpointId,
      idempotentReplay: false,
    });

    const responseBody: IndexSyncSuccessBody = {
      ok: true,
      contract: CONTRACT_ID,
      entity: SYNC_CHECKPOINT_ENTITY,
      idempotentReplay: false,
      checkpoint,
      latencyMs,
      event,
    };

    this.idempotencyStore.set(scopedKey, {
      payloadHash,
      response: responseBody,
    });

    return {
      status: 201,
      body: responseBody,
    };
  }

  hybridSearch(
    input: unknown,
    authContext?: AuthContext
  ): AdapterResult<HybridSearchSuccessBody> {
    const startMs = performance.now();
    const validation = validateOwn07HybridSearchRequest(input);
    if (!validation.valid) {
      return {
        status: 400,
        body: {
          ok: false,
          contract: CONTRACT_ID,
          error: {
            code: "SCHEMA_VALIDATION_ERROR",
            message: "Invalid OWN-07 hybrid search request payload",
            details: validation.errors,
          },
        },
      };
    }

    const req = validation.data;
    const accessDenial = this.verifyRebacAccess(
      req.actorId,
      req.tenantId,
      authContext
    );
    if (accessDenial !== null) {
      return accessDenial;
    }

    const tenantMap = this.tenantDocuments.get(req.tenantId);
    const corpusDocs =
      tenantMap !== undefined ? Array.from(tenantMap.values()) : [];
    const filteredDocs = corpusDocs.filter((doc) =>
      matchesFilters(doc.metadata, req.filters)
    );

    const queryTerms = tokenizeText(req.query);
    const bm25Scores = computeBm25Scores(queryTerms, corpusDocs, filteredDocs);

    const lexicalRanked = filteredDocs
      .filter((doc) => (bm25Scores.get(doc.id) ?? 0) > 0)
      .sort((a, b) => {
        const diff = (bm25Scores.get(b.id) ?? 0) - (bm25Scores.get(a.id) ?? 0);
        if (diff !== 0) {
          return diff;
        }
        return a.id.localeCompare(b.id);
      });

    const lexicalRankMap = new Map<string, number>();
    for (let i = 0; i < lexicalRanked.length; i += 1) {
      const doc = lexicalRanked[i];
      if (doc !== undefined) {
        lexicalRankMap.set(doc.id, i + 1);
      }
    }

    let degraded = false;
    let fallbackReason: string | null = null;
    let mode: "hybrid" | "lexical_only" | "lexical_fallback" = "lexical_only";

    const vectorScoreMap = new Map<string, number>();
    const vectorRankMap = new Map<string, number>();

    const wantsVectorSearch =
      req.queryVector !== undefined && req.vectorWeight > 0;

    if (wantsVectorSearch && req.queryVector !== undefined) {
      const upstreamAvailable = this.upstreamVectorBackend.isAvailable();
      if (!upstreamAvailable) {
        degraded = true;
        mode = "lexical_fallback";
        fallbackReason =
          this.upstreamVectorBackend.unavailableReason?.() ??
          "R24_UPSTREAM_VECTOR_ENGINE_UNAVAILABLE";
      } else {
        try {
          const quantizedQuery = quantizeVectorInt8(req.queryVector);
          const scoredVectorCandidates: Array<{
            readonly id: string;
            readonly score: number;
          }> = [];

          if (this.upstreamVectorBackend.scoreCandidates !== undefined) {
            const customScored = this.upstreamVectorBackend.scoreCandidates(
              quantizedQuery,
              filteredDocs
            );
            for (const item of customScored) {
              if (item.score > 0) {
                scoredVectorCandidates.push(item);
              }
            }
          } else {
            for (const doc of filteredDocs) {
              if (doc.quantizedVector === undefined) {
                continue;
              }
              const similarity = quantizedCosineSimilarity(
                quantizedQuery,
                doc.quantizedVector
              );
              if (similarity > 0) {
                scoredVectorCandidates.push({ id: doc.id, score: similarity });
              }
            }
          }

          scoredVectorCandidates.sort((a, b) => {
            const diff = b.score - a.score;
            if (diff !== 0) {
              return diff;
            }
            return a.id.localeCompare(b.id);
          });

          for (let i = 0; i < scoredVectorCandidates.length; i += 1) {
            const entry = scoredVectorCandidates[i];
            if (entry !== undefined) {
              vectorScoreMap.set(entry.id, entry.score);
              vectorRankMap.set(entry.id, i + 1);
            }
          }

          mode = "hybrid";
        } catch (error) {
          degraded = true;
          mode = "lexical_fallback";
          fallbackReason =
            error instanceof Error && error.message.length > 0
              ? error.message
              : "R24_UPSTREAM_VECTOR_ENGINE_ERROR";
        }
      }
    }

    const candidateIds = new Set<string>();
    for (const id of lexicalRankMap.keys()) {
      candidateIds.add(id);
    }
    if (!degraded) {
      for (const id of vectorRankMap.keys()) {
        candidateIds.add(id);
      }
    }

    const docById = new Map<string, IndexedDocumentRecord>();
    for (const doc of filteredDocs) {
      docById.set(doc.id, doc);
    }

    const effectiveLexicalWeight = degraded
      ? req.lexicalWeight > 0
        ? req.lexicalWeight
        : 1
      : req.lexicalWeight;

    const hits: HybridSearchHit[] = [];
    for (const id of candidateIds) {
      const doc = docById.get(id);
      if (doc === undefined) {
        continue;
      }
      const lexicalRank = lexicalRankMap.get(id) ?? null;
      const vectorRank = degraded ? null : (vectorRankMap.get(id) ?? null);
      const bm25Score = bm25Scores.get(id) ?? 0;
      const vectorScore = degraded ? 0 : (vectorScoreMap.get(id) ?? 0);

      let rrfScore = 0;
      if (lexicalRank !== null && effectiveLexicalWeight > 0) {
        rrfScore += effectiveLexicalWeight / (req.rrfK + lexicalRank);
      }
      if (!degraded && vectorRank !== null && req.vectorWeight > 0) {
        rrfScore += req.vectorWeight / (req.rrfK + vectorRank);
      }

      hits.push({
        id: doc.id,
        tenantId: doc.tenantId,
        title: doc.title,
        content: doc.content,
        metadata: doc.metadata,
        rrfScore: Number(rrfScore.toFixed(6)),
        bm25Score: Number(bm25Score.toFixed(6)),
        vectorScore: Number(vectorScore.toFixed(6)),
        lexicalRank,
        vectorRank,
      });
    }

    hits.sort((a, b) => {
      if (b.rrfScore !== a.rrfScore) {
        return b.rrfScore - a.rrfScore;
      }
      if (b.bm25Score !== a.bm25Score) {
        return b.bm25Score - a.bm25Score;
      }
      if (b.vectorScore !== a.vectorScore) {
        return b.vectorScore - a.vectorScore;
      }
      return a.id.localeCompare(b.id);
    });

    const slicedHits = hits.slice(0, req.limit);
    const latencyMs = Number((performance.now() - startMs).toFixed(3));

    const event = this.emitCloudEvent({
      tenantId: req.tenantId,
      actorId: req.actorId,
      operation: "search",
      degraded,
      fallbackReason,
      resultCount: slicedHits.length,
      latencyMs,
      checkpointId: null,
      idempotentReplay: false,
    });

    return {
      status: 200,
      body: {
        ok: true,
        contract: CONTRACT_ID,
        entity: SYNC_CHECKPOINT_ENTITY,
        tenantId: req.tenantId,
        query: req.query,
        mode,
        degraded,
        fallbackReason,
        totalCandidates: hits.length,
        hits: slicedHits,
        latencyMs,
        event,
      },
    };
  }

  private verifyRebacAccess(
    actorId: string,
    tenantId: string,
    authContext?: AuthContext
  ): { readonly status: 403; readonly body: AdapterErrorBody } | null {
    const normalizedActor = actorId.trim();
    const normalizedTenant = tenantId.trim();

    if (
      authContext?.actorTenantId !== undefined &&
      authContext.actorTenantId.trim().length > 0 &&
      authContext.actorTenantId.trim() !== normalizedTenant
    ) {
      return {
        status: 403,
        body: {
          ok: false,
          contract: CONTRACT_ID,
          error: {
            code: "TENANT_ACCESS_DENIED",
            message:
              "Cross-tenant IDOR access denied by ReBAC tenant isolation policy",
            tenantId: normalizedTenant,
            actorId: normalizedActor,
          },
        },
      };
    }

    const grantedTenants = this.rebacGrants.get(normalizedActor);
    if (grantedTenants !== undefined) {
      if (!grantedTenants.has(normalizedTenant)) {
        return {
          status: 403,
          body: {
            ok: false,
            contract: CONTRACT_ID,
            error: {
              code: "TENANT_ACCESS_DENIED",
              message: "Actor lacks ReBAC permission for the requested tenant",
              tenantId: normalizedTenant,
              actorId: normalizedActor,
            },
          },
        };
      }
      return null;
    }

    if (
      authContext?.actorTenantId !== undefined &&
      authContext.actorTenantId.trim() === normalizedTenant
    ) {
      return null;
    }

    return {
      status: 403,
      body: {
        ok: false,
        contract: CONTRACT_ID,
        error: {
          code: "TENANT_ACCESS_DENIED",
          message: "Actor is not authorized for the requested tenant",
          tenantId: normalizedTenant,
          actorId: normalizedActor,
        },
      },
    };
  }

  private emitCloudEvent(
    data: Omit<HybridSearchCloudEventData, "contract" | "owner" | "entity">
  ): HybridSearchCloudEvent {
    const event: HybridSearchCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      source: ADAPTER_ROUTE,
      type: CLOUD_EVENT_TYPE,
      subject: `${data.tenantId}:${data.operation}`,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        contract: CONTRACT_ID,
        owner: CONTRACT_OWNER,
        entity: SYNC_CHECKPOINT_ENTITY,
        ...data,
      },
    };
    this.emittedEvents.push(event);
    if (this.onEvent !== undefined) {
      this.onEvent(event);
    }
    return event;
  }
}

export const defaultHybridSearchAdapter =
  new R24HybridLexicalVectorSearchAdapter();

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract-id": CONTRACT_ID,
      "x-contract-owner": CONTRACT_OWNER,
    },
  });
};

const extractAuthContext = (request: Request): AuthContext => {
  const actorTenantId = request.headers.get("x-actor-tenant-id") ?? undefined;
  return actorTenantId !== undefined ? { actorTenantId } : {};
};

const parseQueryVectorParam = (raw: string | null): number[] | undefined => {
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith("[")) {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => Number(item));
    }
  }
  return trimmed.split(",").map((part) => Number(part.trim()));
};

const parseOptionalNumberParam = (raw: string | null): number | undefined => {
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  return Number(raw);
};

export const handleHybridSearchLoader = async (
  request: Request,
  adapter: R24HybridLexicalVectorSearchAdapter = defaultHybridSearchAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const view = url.searchParams.get("view");

  if (view === "health") {
    return jsonResponse(adapter.getHealth(), 200);
  }

  const tenantId = url.searchParams.get("tenantId") ?? "";
  const actorId = url.searchParams.get("actorId") ?? "";
  const authContext = extractAuthContext(request);

  if (view === "checkpoints") {
    if (tenantId.trim().length === 0 || actorId.trim().length === 0) {
      return jsonResponse(
        {
          ok: false,
          contract: CONTRACT_ID,
          error: {
            code: "SCHEMA_VALIDATION_ERROR",
            message: "tenantId and actorId query parameters are required",
          },
        } satisfies AdapterErrorBody,
        400
      );
    }
    const checkpointResult = adapter.getCheckpoints(
      tenantId.trim(),
      actorId.trim(),
      authContext
    );
    return jsonResponse(checkpointResult.body, checkpointResult.status);
  }

  let parsedVector: number[] | undefined;
  let parsedFilters: Record<string, FilterScalar> | undefined;
  try {
    parsedVector = parseQueryVectorParam(url.searchParams.get("queryVector"));
    const filtersRaw = url.searchParams.get("filters");
    if (filtersRaw !== null && filtersRaw.trim().length > 0) {
      const parsed: unknown = JSON.parse(filtersRaw);
      parsedFilters = parsed as Record<string, FilterScalar>;
    }
  } catch {
    return jsonResponse(
      {
        ok: false,
        contract: CONTRACT_ID,
        error: {
          code: "INVALID_JSON",
          message: "Malformed queryVector or filters query parameter",
        },
      } satisfies AdapterErrorBody,
      400
    );
  }

  const searchPayload: Record<string, unknown> = {
    contract: url.searchParams.get("contract") ?? CONTRACT_ID,
    tenantId,
    actorId,
    query: url.searchParams.get("query") ?? "",
    limit: parseOptionalNumberParam(url.searchParams.get("limit")),
    rrfK: parseOptionalNumberParam(url.searchParams.get("rrfK")),
    lexicalWeight: parseOptionalNumberParam(
      url.searchParams.get("lexicalWeight")
    ),
    vectorWeight: parseOptionalNumberParam(
      url.searchParams.get("vectorWeight")
    ),
    queryVector: parsedVector,
    filters: parsedFilters,
    idempotencyKey: url.searchParams.get("idempotencyKey") ?? undefined,
  };

  const result = adapter.hybridSearch(searchPayload, authContext);
  return jsonResponse(result.body, result.status);
};

export const handleHybridSearchAction = async (
  request: Request,
  adapter: R24HybridLexicalVectorSearchAdapter = defaultHybridSearchAdapter
): Promise<Response> => {
  if (request.method.toUpperCase() !== "POST") {
    return jsonResponse(
      {
        ok: false,
        contract: CONTRACT_ID,
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: "Only POST is supported on this endpoint",
        },
      } satisfies AdapterErrorBody,
      405
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        contract: CONTRACT_ID,
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON",
        },
      } satisfies AdapterErrorBody,
      400
    );
  }

  if (!isPlainRecord(rawBody)) {
    return jsonResponse(
      {
        ok: false,
        contract: CONTRACT_ID,
        error: {
          code: "SCHEMA_VALIDATION_ERROR",
          message: "Request body must be a JSON object",
        },
      } satisfies AdapterErrorBody,
      400
    );
  }

  const headerIdempotencyKey = request.headers.get("x-idempotency-key");
  const mergedPayload: Record<string, unknown> =
    rawBody.idempotencyKey === undefined && headerIdempotencyKey !== null
      ? { ...rawBody, idempotencyKey: headerIdempotencyKey }
      : rawBody;

  const authContext = extractAuthContext(request);
  const operation = mergedPayload.operation;

  if (
    operation === "index" ||
    operation === "sync" ||
    (operation === undefined && mergedPayload.documents !== undefined)
  ) {
    const result = adapter.indexDocuments(mergedPayload, authContext);
    return jsonResponse(result.body, result.status);
  }

  const result = adapter.hybridSearch(mergedPayload, authContext);
  return jsonResponse(result.body, result.status);
};

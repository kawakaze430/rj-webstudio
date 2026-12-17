import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  F04_STATE_STATUSES,
  R05_F04_METADATA,
} from "./headless_cms_graphql_binding_schema";
import type {
  BindingExecutionMode,
  CmsFieldSchema,
  CmsFieldType,
  F04StateStatus,
  GraphQlBindingMapping,
  GraphQlScalarType,
  HeadlessCmsBindingPayload,
  HeadlessCmsBindingRequest,
  PersistedF04StateRecord,
  SchemaComplianceReport,
  SourceSpanGround,
} from "./headless_cms_graphql_binding_schema";

export interface R38BindingSuggestion {
  readonly cmsFieldName: string;
  readonly graphqlFieldPath: string;
  readonly graphqlType?: GraphQlScalarType;
  readonly astTag?: string;
  readonly designTokenRef?: string | null;
  readonly rawConfidence: number;
}

export interface R38StructuredOutputProvider {
  readonly extractBindings: (input: {
    readonly tenantId: string;
    readonly operationName: string;
    readonly rootTypeName: string;
    readonly sourceDocument: string;
    readonly fields: readonly CmsFieldSchema[];
    readonly signal?: AbortSignal;
  }) => Promise<readonly R38BindingSuggestion[]>;
}

export interface WebhookDispatcher {
  readonly dispatch: (input: {
    readonly url: string;
    readonly eventType: string;
    readonly payload: HeadlessCmsBindingPayload;
    readonly correlationId: string;
    readonly signal?: AbortSignal;
  }) => Promise<{ readonly delivered: boolean; readonly statusCode: number }>;
}

export interface ExecuteBindingOptions {
  readonly signal?: AbortSignal;
  readonly forceFallback?: boolean;
  readonly correlationId?: string;
}

export interface HeadlessCmsServiceConfig {
  readonly r38Provider?: R38StructuredOutputProvider;
  readonly webhookDispatcher?: WebhookDispatcher;
  readonly now?: () => Date;
}

const CMS_TYPE_TO_GRAPHQL: Readonly<Record<CmsFieldType, GraphQlScalarType>> = {
  string: "String",
  number: "Float",
  boolean: "Boolean",
  richtext: "JSON",
  asset: "Asset",
  reference: "Reference",
  date: "DateTime",
  json: "JSON",
  list: "List",
};

const VALID_GRAPHQL_PATH_PATTERN =
  /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

export const computeSha256 = (value: string): string => {
  return createHash("sha256").update(value, "utf8").digest("hex");
};

export const mapCmsTypeToGraphQlScalar = (
  cmsType: CmsFieldType
): GraphQlScalarType => {
  return CMS_TYPE_TO_GRAPHQL[cmsType];
};

export const calibrateConfidence = (
  rawScore: number,
  evidence: {
    readonly exactSourceMatch: boolean;
    readonly typeMatch: boolean;
    readonly astTagged: boolean;
    readonly mode: BindingExecutionMode;
  }
): number => {
  const clampedRaw = Math.max(0, Math.min(1, rawScore));
  let logit = (clampedRaw - 0.5) * 4.2;
  if (evidence.exactSourceMatch) {
    logit += 0.9;
  }
  if (evidence.typeMatch) {
    logit += 0.5;
  }
  if (evidence.astTagged) {
    logit += 0.25;
  }
  if (evidence.mode === "hybrid-r38") {
    logit += 0.35;
  }
  const sigmoid = 1 / (1 + Math.exp(-logit));
  const bounded = Math.max(0.05, Math.min(0.99, sigmoid));
  return Number(bounded.toFixed(4));
};

export const groundFieldToSourceSpan = (
  sourceDocument: string,
  fieldName: string
): SourceSpanGround => {
  const escaped = fieldName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const boundaryRegex = new RegExp(`\\b${escaped}\\b`);
  const exactMatch = boundaryRegex.exec(sourceDocument);

  let startOffset = -1;
  let endOffset = -1;

  if (exactMatch !== null && exactMatch.index >= 0) {
    startOffset = exactMatch.index;
    endOffset = startOffset + exactMatch[0].length;
  } else {
    const lowerIndex = sourceDocument
      .toLowerCase()
      .indexOf(fieldName.toLowerCase());
    if (lowerIndex >= 0) {
      startOffset = lowerIndex;
      endOffset = lowerIndex + fieldName.length;
    } else {
      startOffset = 0;
      endOffset = Math.min(sourceDocument.length, 32);
    }
  }

  const exactSlice = sourceDocument.slice(startOffset, endOffset);
  return {
    sourceField: fieldName,
    startOffset,
    endOffset,
    exactSlice,
    sha256: computeSha256(exactSlice),
  };
};

export const verifySourceSpanGround = (
  sourceDocument: string,
  ground: SourceSpanGround
): boolean => {
  if (
    ground.startOffset < 0 ||
    ground.endOffset < ground.startOffset ||
    ground.endOffset > sourceDocument.length
  ) {
    return false;
  }
  const actualSlice = sourceDocument.slice(
    ground.startOffset,
    ground.endOffset
  );
  if (actualSlice !== ground.exactSlice) {
    return false;
  }
  return computeSha256(actualSlice) === ground.sha256;
};

const toCamelCaseSegment = (value: string): string => {
  const cleaned = value.replace(/[^A-Za-z0-9_]/g, "");
  if (cleaned.length === 0) {
    return "field";
  }
  return cleaned.charAt(0).toLowerCase() + cleaned.slice(1);
};

const inferAstTag = (field: CmsFieldSchema): string => {
  if (field.astTag !== undefined && field.astTag.trim().length > 0) {
    return field.astTag.trim();
  }
  switch (field.type) {
    case "asset": {
      return "ast.media.asset";
    }
    case "richtext": {
      return "ast.content.richtext";
    }
    case "reference": {
      return "ast.graph.reference";
    }
    case "list": {
      return "ast.collection.list";
    }
    default: {
      return `ast.field.${field.type}`;
    }
  }
};

export const extractDeterministicOfflineBindings = (
  request: HeadlessCmsBindingRequest
): readonly GraphQlBindingMapping[] => {
  const rootPrefix = toCamelCaseSegment(request.rootTypeName);
  const availableTokens = request.dtcgTokenRefs ?? [];

  return request.fields.map((field, index) => {
    const graphqlType = mapCmsTypeToGraphQlScalar(field.type);
    const grounding = groundFieldToSourceSpan(
      request.sourceDocument,
      field.name
    );
    const exactSourceMatch =
      grounding.exactSlice.toLowerCase() === field.name.toLowerCase();
    const astTag = inferAstTag(field);
    const designTokenRef =
      field.designTokenRef ?? availableTokens[index] ?? null;
    const rawConfidence = exactSourceMatch ? 0.88 : 0.72;
    const calibratedConfidence = calibrateConfidence(rawConfidence, {
      exactSourceMatch,
      typeMatch: true,
      astTagged: astTag.length > 0,
      mode: "deterministic-heuristic",
    });

    return {
      cmsFieldName: field.name,
      graphqlFieldPath: `${rootPrefix}.${field.name}`,
      graphqlType,
      nullable: !field.required,
      astTag,
      designTokenRef,
      rawConfidence,
      calibratedConfidence,
      extractionMode: "deterministic-heuristic",
      grounding,
    };
  });
};

export const generateDeterministicGraphQlQuery = (
  operationName: string,
  rootTypeName: string,
  mappings: readonly GraphQlBindingMapping[]
): string => {
  const rootField = toCamelCaseSegment(rootTypeName);
  const sorted = [...mappings].sort((left, right) =>
    left.cmsFieldName.localeCompare(right.cmsFieldName)
  );

  const selectionLines = sorted.map((mapping) => {
    const leafName = mapping.graphqlFieldPath.includes(".")
      ? mapping.graphqlFieldPath.slice(
          mapping.graphqlFieldPath.lastIndexOf(".") + 1
        )
      : mapping.graphqlFieldPath;

    if (mapping.graphqlType === "Asset") {
      return `    ${leafName} {\n      url\n      alt\n      width\n      height\n    }`;
    }
    if (mapping.graphqlType === "Reference") {
      return `    ${leafName} {\n      id\n      __typename\n    }`;
    }
    return `    ${leafName}`;
  });

  return [
    `query ${operationName}($id: ID!) {`,
    `  ${rootField}(id: $id) {`,
    ...selectionLines,
    "  }",
    "}",
  ].join("\n");
};

export const evaluateSchemaCompliance = (
  fields: readonly CmsFieldSchema[],
  mappings: readonly GraphQlBindingMapping[],
  sourceDocument: string
): SchemaComplianceReport => {
  const mappingByField = new Map<string, GraphQlBindingMapping>();
  for (const mapping of mappings) {
    mappingByField.set(mapping.cmsFieldName, mapping);
  }

  const violations: string[] = [];
  let compliantFields = 0;

  for (const field of fields) {
    const mapping = mappingByField.get(field.name);
    if (mapping === undefined) {
      violations.push(`Missing GraphQL binding for field "${field.name}".`);
      continue;
    }

    const fieldViolations: string[] = [];
    if (!VALID_GRAPHQL_PATH_PATTERN.test(mapping.graphqlFieldPath)) {
      fieldViolations.push(
        `Invalid GraphQL path "${mapping.graphqlFieldPath}" for "${field.name}".`
      );
    }
    if (mapping.calibratedConfidence < 0 || mapping.calibratedConfidence > 1) {
      fieldViolations.push(
        `Calibrated confidence out of [0,1] range for "${field.name}".`
      );
    }
    if (!verifySourceSpanGround(sourceDocument, mapping.grounding)) {
      fieldViolations.push(
        `Source-span grounding verification failed for "${field.name}".`
      );
    }
    if (mapping.astTag.trim().length === 0) {
      fieldViolations.push(`Missing AST tag for "${field.name}".`);
    }

    if (fieldViolations.length === 0) {
      compliantFields += 1;
    } else {
      violations.push(...fieldViolations);
    }
  }

  const totalFields = fields.length;
  const complianceScore =
    totalFields === 0
      ? 0
      : Number(((compliantFields / totalFields) * 100).toFixed(2));

  return {
    totalFields,
    compliantFields,
    complianceScore,
    meetsSla: complianceScore > 95,
    violations,
  };
};

export const computeStateAuditChecksum = (record: {
  readonly id: string;
  readonly tenant_id: string;
  readonly idempotency_key: string;
  readonly status: F04StateStatus;
  readonly payload_json: string;
  readonly previous_checksum: string | null;
}): string => {
  const canonical = JSON.stringify({
    id: record.id,
    tenant_id: record.tenant_id,
    idempotency_key: record.idempotency_key,
    status: record.status,
    payload_json: record.payload_json,
    previous_checksum: record.previous_checksum,
  });
  return computeSha256(canonical);
};

export const verifyStateChecksumChain = (
  records: readonly PersistedF04StateRecord[]
): { readonly valid: boolean; readonly brokenAtIndex: number | null } => {
  let expectedPrevious: string | null = null;
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index];
    if (record === undefined) {
      return { valid: false, brokenAtIndex: index };
    }
    if (record.previous_checksum !== expectedPrevious) {
      return { valid: false, brokenAtIndex: index };
    }
    const recomputed = computeStateAuditChecksum({
      id: record.id,
      tenant_id: record.tenant_id,
      idempotency_key: record.idempotency_key,
      status: record.status,
      payload_json: record.payload_json,
      previous_checksum: record.previous_checksum,
    });
    if (recomputed !== record.audit_checksum) {
      return { valid: false, brokenAtIndex: index };
    }
    expectedPrevious = record.audit_checksum;
  }
  return { valid: true, brokenAtIndex: null };
};

export class HeadlessCmsGraphQlBindingService {
  private readonly r38Provider?: R38StructuredOutputProvider;
  private readonly webhookDispatcher?: WebhookDispatcher;
  private readonly now: () => Date;
  private readonly recordsById: Map<string, PersistedF04StateRecord>;
  private readonly idByTenantIdempotency: Map<string, string>;
  private readonly auditChainsById: Map<string, PersistedF04StateRecord[]>;
  private readonly inFlightByTenantIdempotency: Map<
    string,
    Promise<HeadlessCmsBindingPayload>
  >;

  constructor(config: HeadlessCmsServiceConfig = {}) {
    this.r38Provider = config.r38Provider;
    this.webhookDispatcher = config.webhookDispatcher;
    this.now = config.now ?? (() => new Date());
    this.recordsById = new Map<string, PersistedF04StateRecord>();
    this.idByTenantIdempotency = new Map<string, string>();
    this.auditChainsById = new Map<string, PersistedF04StateRecord[]>();
    this.inFlightByTenantIdempotency = new Map<
      string,
      Promise<HeadlessCmsBindingPayload>
    >();
  }

  private buildCompositeKey(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  private recordStateTransition(input: {
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F04StateStatus;
    readonly payloadJson: string;
    readonly createdAt: string;
  }): PersistedF04StateRecord {
    const chain = this.auditChainsById.get(input.id) ?? [];
    const previous = chain.length > 0 ? chain[chain.length - 1] : undefined;
    const previousChecksum =
      previous !== undefined ? previous.audit_checksum : null;
    const updatedAt = this.now().toISOString();

    const auditChecksum = computeStateAuditChecksum({
      id: input.id,
      tenant_id: input.tenantId,
      idempotency_key: input.idempotencyKey,
      status: input.status,
      payload_json: input.payloadJson,
      previous_checksum: previousChecksum,
    });

    const record: PersistedF04StateRecord = {
      id: input.id,
      tenant_id: input.tenantId,
      idempotency_key: input.idempotencyKey,
      status: input.status,
      payload_json: input.payloadJson,
      audit_checksum: auditChecksum,
      previous_checksum: previousChecksum,
      created_at: input.createdAt,
      updated_at: updatedAt,
    };

    chain.push(record);
    this.auditChainsById.set(input.id, chain);
    this.recordsById.set(input.id, record);
    return record;
  }

  public executeOfflineFallback(
    request: HeadlessCmsBindingRequest
  ): HeadlessCmsBindingPayload {
    const startedAt = performance.now();
    const compositeKey = this.buildCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );
    const existingId = this.idByTenantIdempotency.get(compositeKey);
    if (existingId !== undefined) {
      const existingRecord = this.recordsById.get(existingId);
      if (existingRecord !== undefined) {
        const parsed = JSON.parse(
          existingRecord.payload_json
        ) as HeadlessCmsBindingPayload;
        return { ...parsed, deduplicated: true };
      }
    }

    const bindingId = `f04_${randomUUID()}`;
    const createdAt = this.now().toISOString();

    this.recordStateTransition({
      id: bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status: F04_STATE_STATUSES.PENDING,
      payloadJson: JSON.stringify({
        phase: "pending",
        mode: "deterministic-heuristic",
      }),
      createdAt,
    });

    const mappings = extractDeterministicOfflineBindings(request);
    const graphqlQuery = generateDeterministicGraphQlQuery(
      request.operationName,
      request.rootTypeName,
      mappings
    );
    const compliance = evaluateSchemaCompliance(
      request.fields,
      mappings,
      request.sourceDocument
    );
    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const updatedAt = this.now().toISOString();

    const provisionalPayload: HeadlessCmsBindingPayload = {
      bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      eventType: R05_F04_METADATA.eventType,
      owner: R05_F04_METADATA.owner,
      contracts: R05_F04_METADATA.contracts,
      status: F04_STATE_STATUSES.DEGRADED_FALLBACK,
      executionMode: "deterministic-heuristic",
      graphqlQuery,
      mappings,
      compliance,
      latencyMs,
      deduplicated: false,
      auditChecksum: "",
      previousChecksum: null,
      webhookDispatched: false,
      createdAt,
      updatedAt,
    };

    const persisted = this.recordStateTransition({
      id: bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status: F04_STATE_STATUSES.DEGRADED_FALLBACK,
      payloadJson: JSON.stringify(provisionalPayload),
      createdAt,
    });

    const finalPayload: HeadlessCmsBindingPayload = {
      ...provisionalPayload,
      auditChecksum: persisted.audit_checksum,
      previousChecksum: persisted.previous_checksum,
      updatedAt: persisted.updated_at,
    };

    this.idByTenantIdempotency.set(compositeKey, bindingId);
    return finalPayload;
  }

  public async executeBinding(
    request: HeadlessCmsBindingRequest,
    options: ExecuteBindingOptions = {}
  ): Promise<HeadlessCmsBindingPayload> {
    const compositeKey = this.buildCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );

    const existingId = this.idByTenantIdempotency.get(compositeKey);
    if (existingId !== undefined) {
      const existingRecord = this.recordsById.get(existingId);
      if (existingRecord !== undefined) {
        const parsed = JSON.parse(
          existingRecord.payload_json
        ) as HeadlessCmsBindingPayload;
        return {
          ...parsed,
          auditChecksum: existingRecord.audit_checksum,
          previousChecksum: existingRecord.previous_checksum,
          deduplicated: true,
        };
      }
    }

    const inFlight = this.inFlightByTenantIdempotency.get(compositeKey);
    if (inFlight !== undefined) {
      const shared = await inFlight;
      return { ...shared, deduplicated: true };
    }

    const work = this.runSingleFlightBinding(request, options);
    this.inFlightByTenantIdempotency.set(compositeKey, work);
    try {
      return await work;
    } finally {
      this.inFlightByTenantIdempotency.delete(compositeKey);
    }
  }

  private async runSingleFlightBinding(
    request: HeadlessCmsBindingRequest,
    options: ExecuteBindingOptions
  ): Promise<HeadlessCmsBindingPayload> {
    const startedAt = performance.now();
    const bindingId = `f04_${randomUUID()}`;
    const createdAt = this.now().toISOString();

    this.recordStateTransition({
      id: bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status: F04_STATE_STATUSES.PENDING,
      payloadJson: JSON.stringify({
        phase: "pending",
        provider: request.cmsProvider,
      }),
      createdAt,
    });

    this.recordStateTransition({
      id: bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status: F04_STATE_STATUSES.EXTRACTING,
      payloadJson: JSON.stringify({
        phase: "extracting",
        fieldCount: request.fields.length,
      }),
      createdAt,
    });

    const heuristicMappings = extractDeterministicOfflineBindings(request);
    let finalMappings: readonly GraphQlBindingMapping[] = heuristicMappings;
    let executionMode: BindingExecutionMode = "deterministic-heuristic";
    let finalStatus: F04StateStatus = F04_STATE_STATUSES.DEGRADED_FALLBACK;

    const shouldUseR38 =
      this.r38Provider !== undefined &&
      request.forceOfflineFallback !== true &&
      options.forceFallback !== true;

    if (shouldUseR38 && this.r38Provider !== undefined) {
      const suggestions = await this.r38Provider.extractBindings({
        tenantId: request.tenantId,
        operationName: request.operationName,
        rootTypeName: request.rootTypeName,
        sourceDocument: request.sourceDocument,
        fields: request.fields,
        signal: options.signal,
      });

      const suggestionByField = new Map<string, R38BindingSuggestion>();
      for (const suggestion of suggestions) {
        suggestionByField.set(suggestion.cmsFieldName, suggestion);
      }

      finalMappings = heuristicMappings.map((heuristic) => {
        const suggestion = suggestionByField.get(heuristic.cmsFieldName);
        if (suggestion === undefined) {
          return heuristic;
        }
        const candidatePath = VALID_GRAPHQL_PATH_PATTERN.test(
          suggestion.graphqlFieldPath
        )
          ? suggestion.graphqlFieldPath
          : heuristic.graphqlFieldPath;
        const graphqlType = suggestion.graphqlType ?? heuristic.graphqlType;
        const astTag =
          suggestion.astTag !== undefined && suggestion.astTag.trim().length > 0
            ? suggestion.astTag.trim()
            : heuristic.astTag;
        const exactSourceMatch =
          heuristic.grounding.exactSlice.toLowerCase() ===
          heuristic.cmsFieldName.toLowerCase();
        const calibratedConfidence = calibrateConfidence(
          suggestion.rawConfidence,
          {
            exactSourceMatch,
            typeMatch: graphqlType === heuristic.graphqlType,
            astTagged: astTag.length > 0,
            mode: "hybrid-r38",
          }
        );

        return {
          ...heuristic,
          graphqlFieldPath: candidatePath,
          graphqlType,
          astTag,
          designTokenRef:
            suggestion.designTokenRef !== undefined
              ? suggestion.designTokenRef
              : heuristic.designTokenRef,
          rawConfidence: suggestion.rawConfidence,
          calibratedConfidence,
          extractionMode: "hybrid-r38",
        };
      });

      executionMode = "hybrid-r38";
      finalStatus = F04_STATE_STATUSES.BOUND;
    }

    const graphqlQuery = generateDeterministicGraphQlQuery(
      request.operationName,
      request.rootTypeName,
      finalMappings
    );
    const compliance = evaluateSchemaCompliance(
      request.fields,
      finalMappings,
      request.sourceDocument
    );
    const latencyMs = Number((performance.now() - startedAt).toFixed(3));
    const updatedAt = this.now().toISOString();

    const basePayload: HeadlessCmsBindingPayload = {
      bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      eventType: R05_F04_METADATA.eventType,
      owner: R05_F04_METADATA.owner,
      contracts: R05_F04_METADATA.contracts,
      status: finalStatus,
      executionMode,
      graphqlQuery,
      mappings: finalMappings,
      compliance,
      latencyMs,
      deduplicated: false,
      auditChecksum: "",
      previousChecksum: null,
      webhookDispatched: false,
      createdAt,
      updatedAt,
    };

    let webhookDispatched = false;
    if (
      request.webhookCallbackUrl !== undefined &&
      this.webhookDispatcher !== undefined
    ) {
      const dispatchResult = await this.webhookDispatcher.dispatch({
        url: request.webhookCallbackUrl,
        eventType: R05_F04_METADATA.eventType,
        payload: basePayload,
        correlationId: options.correlationId ?? bindingId,
        signal: options.signal,
      });
      webhookDispatched = dispatchResult.delivered;
    }

    const payloadToPersist: HeadlessCmsBindingPayload = {
      ...basePayload,
      webhookDispatched,
    };

    const persisted = this.recordStateTransition({
      id: bindingId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      status: finalStatus,
      payloadJson: JSON.stringify(payloadToPersist),
      createdAt,
    });

    const compositeKey = this.buildCompositeKey(
      request.tenantId,
      request.idempotencyKey
    );
    this.idByTenantIdempotency.set(compositeKey, bindingId);

    return {
      ...payloadToPersist,
      auditChecksum: persisted.audit_checksum,
      previousChecksum: persisted.previous_checksum,
      updatedAt: persisted.updated_at,
    };
  }

  public getStateRecord(
    tenantId: string,
    bindingId: string
  ): PersistedF04StateRecord | null {
    const record = this.recordsById.get(bindingId);
    if (record === undefined || record.tenant_id !== tenantId) {
      return null;
    }
    return record;
  }

  public getStateRecordByIdRaw(
    bindingId: string
  ): PersistedF04StateRecord | null {
    return this.recordsById.get(bindingId) ?? null;
  }

  public listTenantRecords(
    tenantId: string
  ): readonly PersistedF04StateRecord[] {
    const result: PersistedF04StateRecord[] = [];
    for (const record of this.recordsById.values()) {
      if (record.tenant_id === tenantId) {
        result.push(record);
      }
    }
    return result;
  }

  public getAuditChain(
    tenantId: string,
    bindingId: string
  ): readonly PersistedF04StateRecord[] {
    const chain = this.auditChainsById.get(bindingId);
    if (chain === undefined || chain.length === 0) {
      return [];
    }
    const first = chain[0];
    if (first === undefined || first.tenant_id !== tenantId) {
      return [];
    }
    return [...chain];
  }
}

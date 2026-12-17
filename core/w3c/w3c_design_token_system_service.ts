/* oxlint-disable unicorn/filename-case */

import {
  canonicalStringify,
  createChecksumStateMachine,
  sha256Hex,
  verifyTransitionChain,
} from "./checksum-state-machine.js";
import {
  buildAndValidateDag,
  compileAstTags,
  extractTokenEntries,
  resolveTokenGraph,
} from "./compiler-dag.js";
import {
  AST_TAGGER_CONTRACT_ID,
  COMPLEXITY_BOUNDS,
  DTCG_CONTRACT_ID,
  validateCompileTokensRequest,
} from "./w3c_design_token_system_schema.js";
import type {
  CompileTokensOutput,
  CompileTokensRequest,
  PersistedStateRecord,
  StateMachineStatus,
  ValidationIssue,
} from "./w3c_design_token_system_schema.js";

export type StateRepositoryPort = {
  findByTenantAndKey: (
    tenantId: string,
    idempotencyKey: string
  ) => Promise<PersistedStateRecord | null>;
  findByIdForTenant: (
    tenantId: string,
    id: string
  ) => Promise<PersistedStateRecord | null>;
  listByTenant: (
    tenantId: string,
    limit?: number
  ) => Promise<PersistedStateRecord[]>;
  upsertAtomic: (
    record: PersistedStateRecord
  ) => Promise<{ record: PersistedStateRecord; created: boolean }>;
};

export type ProgressHook = (event: {
  stage: StateMachineStatus;
  progressPercent: number;
  checksum: string;
  executionId: string;
  tenantId: string;
  timestamp: string;
  message: string;
}) => void;

export type CompileHooks = {
  onProgress?: ProgressHook;
  forceDegradedFallback?: boolean;
};

export class W3cServiceError extends Error {
  readonly code: string;
  readonly statusCode: number;
  readonly issues: ValidationIssue[];

  constructor(
    code: string,
    statusCode: number,
    message: string,
    issues: ValidationIssue[] = []
  ) {
    super(message);
    this.name = "W3cServiceError";
    this.code = code;
    this.statusCode = statusCode;
    this.issues = issues;
  }
}

const deriveExecutionId = (
  tenantId: string,
  idempotencyKey: string
): string => {
  const digest = sha256Hex(
    canonicalStringify({
      tenantId,
      idempotencyKey,
      contractId: DTCG_CONTRACT_ID,
    })
  );
  return `w3c_${digest.slice(0, 24)}`;
};

const countEdges = (edges: Record<string, string[]>): number => {
  let total = 0;
  for (const key of Object.keys(edges)) {
    const list = edges[key];
    if (list !== undefined) {
      total += list.length;
    }
  }
  return total;
};

const parseAndVerifyPersistedOutput = (
  record: PersistedStateRecord,
  expectedTenantId: string
): CompileTokensOutput | null => {
  if (record.tenant_id !== expectedTenantId) {
    return null;
  }
  try {
    const parsed = JSON.parse(record.payload_json) as CompileTokensOutput;
    if (
      parsed.tenantId !== expectedTenantId ||
      parsed.auditChecksum !== record.audit_checksum
    ) {
      return null;
    }
    const validChain = verifyTransitionChain(
      {
        executionId: parsed.executionId,
        tenantId: parsed.tenantId,
        idempotencyKey: parsed.idempotencyKey,
      },
      parsed.transitions
    );
    if (!validChain) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
};

export class W3cDesignTokenSystemService {
  private readonly repository: StateRepositoryPort;
  private readonly clock: () => Date;
  private readonly inFlight: Map<string, Promise<CompileTokensOutput>>;

  constructor(deps: { repository: StateRepositoryPort; clock?: () => Date }) {
    this.repository = deps.repository;
    this.clock = deps.clock ?? (() => new Date());
    this.inFlight = new Map<string, Promise<CompileTokensOutput>>();
  }

  private emitProgress(
    hook: ProgressHook | undefined,
    stage: StateMachineStatus,
    progressPercent: number,
    checksum: string,
    executionId: string,
    tenantId: string,
    timestamp: string,
    message: string
  ): void {
    if (hook === undefined) {
      return;
    }
    hook({
      stage,
      progressPercent,
      checksum,
      executionId,
      tenantId,
      timestamp,
      message,
    });
  }

  public compileDeterministicOfflineFallback(
    request: CompileTokensRequest,
    reason: string,
    onProgress?: ProgressHook
  ): CompileTokensOutput {
    const executionId = deriveExecutionId(
      request.tenantId,
      request.idempotencyKey
    );
    const machine = createChecksumStateMachine({
      executionId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
    });

    const maxDepth = request.options?.maxDepth ?? COMPLEXITY_BOUNDS.MAX_DEPTH;
    const maxNodes = request.options?.maxNodes ?? COMPLEXITY_BOUNDS.MAX_NODES;
    const cssPrefix = request.options?.cssPrefix ?? "dt";

    const t1 = machine.transition(
      "VALIDATING",
      { mode: "offline_fallback", reason, maxDepth, maxNodes },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "VALIDATING",
      10,
      t1.nextChecksum,
      executionId,
      request.tenantId,
      t1.timestamp,
      "Validating DTCG token schema in offline fallback mode."
    );

    const entries = extractTokenEntries(request.tokens, maxDepth, maxNodes);
    const dag = buildAndValidateDag(entries, COMPLEXITY_BOUNDS.MAX_ALIAS_HOPS);

    const t2 = machine.transition(
      "COMPILING",
      {
        nodeCount: dag.nodes.length,
        edgeCount: countEdges(dag.edges),
        maxDepth: dag.maxDepth,
      },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "COMPILING",
      35,
      t2.nextChecksum,
      executionId,
      request.tenantId,
      t2.timestamp,
      "Compiling token DAG and AST bindings offline."
    );

    const resolvedGraph = resolveTokenGraph(entries, dag, cssPrefix);
    const astTags = compileAstTags(
      request.astRules ?? [],
      resolvedGraph.tokenMap
    );

    const t3 = machine.transition(
      "CHECKPOINTED",
      {
        tokenCount: resolvedGraph.tokens.length,
        astTagCount: astTags.length,
        cssDigest: sha256Hex(resolvedGraph.cssText),
      },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "CHECKPOINTED",
      70,
      t3.nextChecksum,
      executionId,
      request.tenantId,
      t3.timestamp,
      "Checkpointed offline compilation output."
    );

    this.emitProgress(
      onProgress,
      "CHECKPOINTED",
      90,
      t3.nextChecksum,
      executionId,
      request.tenantId,
      this.clock().toISOString(),
      "Finalizing degraded fallback transition chain."
    );

    const compiledAt = this.clock().toISOString();
    const t4 = machine.transition(
      "DEGRADED_FALLBACK",
      {
        reason,
        fallbackUsed: true,
        tokenCount: resolvedGraph.tokens.length,
        astTagCount: astTags.length,
      },
      compiledAt
    );

    this.emitProgress(
      onProgress,
      "DEGRADED_FALLBACK",
      100,
      t4.nextChecksum,
      executionId,
      request.tenantId,
      t4.timestamp,
      "Completed deterministic offline fallback compilation."
    );

    return {
      executionId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      contractId: DTCG_CONTRACT_ID,
      astContractId: AST_TAGGER_CONTRACT_ID,
      status: "DEGRADED_FALLBACK",
      deduplicated: false,
      fallbackUsed: true,
      compiledAt,
      tokens: resolvedGraph.tokens,
      cssVariables: resolvedGraph.cssVariables,
      cssText: resolvedGraph.cssText,
      astTags,
      dagStats: {
        nodeCount: dag.nodes.length,
        edgeCount: countEdges(dag.edges),
        maxDepth: dag.maxDepth,
        topologicalOrder: dag.topologicalOrder,
      },
      transitions: machine.getTransitions(),
      auditChecksum: machine.getAuditChecksum(),
    };
  }

  private async executeCompile(
    request: CompileTokensRequest,
    hooks?: CompileHooks
  ): Promise<CompileTokensOutput> {
    const onProgress = hooks?.onProgress;

    if (hooks?.forceDegradedFallback === true) {
      const fallbackOutput = this.compileDeterministicOfflineFallback(
        request,
        "forced_degraded_fallback",
        onProgress
      );
      const record: PersistedStateRecord = {
        id: fallbackOutput.executionId,
        tenant_id: fallbackOutput.tenantId,
        idempotency_key: fallbackOutput.idempotencyKey,
        status: fallbackOutput.status,
        payload_json: canonicalStringify(fallbackOutput),
        audit_checksum: fallbackOutput.auditChecksum,
        created_at: fallbackOutput.compiledAt,
        updated_at: fallbackOutput.compiledAt,
      };
      try {
        const persisted = await this.repository.upsertAtomic(record);
        if (!persisted.created) {
          const existingParsed = parseAndVerifyPersistedOutput(
            persisted.record,
            request.tenantId
          );
          if (existingParsed !== null) {
            return { ...existingParsed, deduplicated: true };
          }
        }
      } catch {
        // Degraded fallback remains self-sufficient even if persistence is unavailable
      }
      return fallbackOutput;
    }

    let existingRecord: PersistedStateRecord | null = null;
    try {
      existingRecord = await this.repository.findByTenantAndKey(
        request.tenantId,
        request.idempotencyKey
      );
    } catch (error) {
      if (request.options?.offlineFallback === true) {
        return this.compileDeterministicOfflineFallback(
          request,
          "repository_lookup_unavailable",
          onProgress
        );
      }
      throw error;
    }

    if (
      existingRecord !== null &&
      (existingRecord.status === "COMPLETED" ||
        existingRecord.status === "DEGRADED_FALLBACK")
    ) {
      const verified = parseAndVerifyPersistedOutput(
        existingRecord,
        request.tenantId
      );
      if (verified !== null) {
        this.emitProgress(
          onProgress,
          verified.status,
          100,
          verified.auditChecksum,
          verified.executionId,
          verified.tenantId,
          this.clock().toISOString(),
          "Returned deduplicated idempotent compilation result."
        );
        return { ...verified, deduplicated: true };
      }
    }

    const executionId = deriveExecutionId(
      request.tenantId,
      request.idempotencyKey
    );
    const machine = createChecksumStateMachine({
      executionId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
    });

    const maxDepth = request.options?.maxDepth ?? COMPLEXITY_BOUNDS.MAX_DEPTH;
    const maxNodes = request.options?.maxNodes ?? COMPLEXITY_BOUNDS.MAX_NODES;
    const cssPrefix = request.options?.cssPrefix ?? "dt";

    const t1 = machine.transition(
      "VALIDATING",
      {
        schemaVersion: request.schemaVersion,
        maxDepth,
        maxNodes,
        cssPrefix,
      },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "VALIDATING",
      10,
      t1.nextChecksum,
      executionId,
      request.tenantId,
      t1.timestamp,
      "Validating DTCG token hierarchy and complexity bounds."
    );

    const entries = extractTokenEntries(request.tokens, maxDepth, maxNodes);
    const dag = buildAndValidateDag(entries, COMPLEXITY_BOUNDS.MAX_ALIAS_HOPS);

    const t2 = machine.transition(
      "COMPILING",
      {
        nodeCount: dag.nodes.length,
        edgeCount: countEdges(dag.edges),
        maxDepth: dag.maxDepth,
      },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "COMPILING",
      35,
      t2.nextChecksum,
      executionId,
      request.tenantId,
      t2.timestamp,
      "Resolving alias DAG and compiling AST tag bindings."
    );

    const resolvedGraph = resolveTokenGraph(entries, dag, cssPrefix);
    const astTags = compileAstTags(
      request.astRules ?? [],
      resolvedGraph.tokenMap
    );

    const t3 = machine.transition(
      "CHECKPOINTED",
      {
        tokenCount: resolvedGraph.tokens.length,
        astTagCount: astTags.length,
        cssDigest: sha256Hex(resolvedGraph.cssText),
      },
      this.clock().toISOString()
    );
    this.emitProgress(
      onProgress,
      "CHECKPOINTED",
      70,
      t3.nextChecksum,
      executionId,
      request.tenantId,
      t3.timestamp,
      "Checkpointed compiled design tokens and AST nodes."
    );

    this.emitProgress(
      onProgress,
      "CHECKPOINTED",
      90,
      t3.nextChecksum,
      executionId,
      request.tenantId,
      this.clock().toISOString(),
      "Persisting atomic state record with audit checksum."
    );

    const compiledAt = this.clock().toISOString();
    const t4 = machine.transition(
      "COMPLETED",
      {
        tokenCount: resolvedGraph.tokens.length,
        astTagCount: astTags.length,
        cssVarCount: Object.keys(resolvedGraph.cssVariables).length,
      },
      compiledAt
    );

    const output: CompileTokensOutput = {
      executionId,
      tenantId: request.tenantId,
      idempotencyKey: request.idempotencyKey,
      contractId: DTCG_CONTRACT_ID,
      astContractId: AST_TAGGER_CONTRACT_ID,
      status: "COMPLETED",
      deduplicated: false,
      fallbackUsed: false,
      compiledAt,
      tokens: resolvedGraph.tokens,
      cssVariables: resolvedGraph.cssVariables,
      cssText: resolvedGraph.cssText,
      astTags,
      dagStats: {
        nodeCount: dag.nodes.length,
        edgeCount: countEdges(dag.edges),
        maxDepth: dag.maxDepth,
        topologicalOrder: dag.topologicalOrder,
      },
      transitions: machine.getTransitions(),
      auditChecksum: machine.getAuditChecksum(),
    };

    const persistedRecord: PersistedStateRecord = {
      id: output.executionId,
      tenant_id: output.tenantId,
      idempotency_key: output.idempotencyKey,
      status: output.status,
      payload_json: canonicalStringify(output),
      audit_checksum: output.auditChecksum,
      created_at: compiledAt,
      updated_at: compiledAt,
    };

    try {
      const persisted = await this.repository.upsertAtomic(persistedRecord);
      if (!persisted.created) {
        const existingParsed = parseAndVerifyPersistedOutput(
          persisted.record,
          request.tenantId
        );
        if (existingParsed !== null) {
          this.emitProgress(
            onProgress,
            existingParsed.status,
            100,
            existingParsed.auditChecksum,
            existingParsed.executionId,
            existingParsed.tenantId,
            this.clock().toISOString(),
            "Returned deduplicated result from atomic persistence conflict."
          );
          return { ...existingParsed, deduplicated: true };
        }
      }
    } catch (error) {
      if (request.options?.offlineFallback === true) {
        return this.compileDeterministicOfflineFallback(
          request,
          "repository_persist_unavailable",
          onProgress
        );
      }
      throw error;
    }

    this.emitProgress(
      onProgress,
      "COMPLETED",
      100,
      t4.nextChecksum,
      executionId,
      request.tenantId,
      t4.timestamp,
      "W3C design token compilation completed."
    );

    return output;
  }

  public async compile(
    rawRequest: unknown,
    hooks?: CompileHooks
  ): Promise<CompileTokensOutput> {
    const validation = validateCompileTokensRequest(rawRequest);
    if (!validation.ok) {
      throw new W3cServiceError(
        "VALIDATION_FAILED",
        400,
        "Invalid W3C design token compile request.",
        validation.issues
      );
    }

    const request = validation.data;
    const flightKey = `${request.tenantId}\0${request.idempotencyKey}`;
    const activePromise = this.inFlight.get(flightKey);
    if (activePromise !== undefined) {
      const sharedResult = await activePromise;
      return { ...sharedResult, deduplicated: true };
    }

    const executionPromise = this.executeCompile(request, hooks);
    this.inFlight.set(flightKey, executionPromise);

    try {
      return await executionPromise;
    } finally {
      this.inFlight.delete(flightKey);
    }
  }

  public async getExecution(
    tenantId: string,
    executionId: string
  ): Promise<CompileTokensOutput | null> {
    const record = await this.repository.findByIdForTenant(
      tenantId,
      executionId
    );
    if (record === null) {
      return null;
    }
    return parseAndVerifyPersistedOutput(record, tenantId);
  }

  public async listExecutions(
    tenantId: string,
    limit?: number
  ): Promise<PersistedStateRecord[]> {
    const records = await this.repository.listByTenant(tenantId, limit);
    return records.filter((record) => record.tenant_id === tenantId);
  }
}

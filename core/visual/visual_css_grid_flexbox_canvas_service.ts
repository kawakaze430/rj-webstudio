/* oxlint-disable unicorn/filename-case */
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type {
  CompiledNodeRule,
  F02StateStatus,
  FlexLayoutSpec,
  GridLayoutSpec,
  GridTrackSpec,
  PersistedF02StateRecord,
  ResponsiveBreakpointOverride,
  StateTransitionAuditEntry,
  VisualCanvasTransformOptions,
  VisualCanvasTransformRequest,
  VisualCanvasTransformResult,
  VisualLayoutNode,
} from "./visual_css_grid_flexbox_canvas_schema";
import {
  ALLOWED_STATE_TRANSITIONS,
  F02_STATE_STATUS,
  VISUAL_CANVAS_ERROR_CODES,
  VISUAL_CANVAS_EVENT_TYPE,
} from "./visual_css_grid_flexbox_canvas_schema";

export interface VisualCanvasProgressEvent {
  readonly event: typeof VISUAL_CANVAS_EVENT_TYPE;
  readonly recordId: string;
  readonly tenantId: string;
  readonly correlationId: string;
  readonly status: F02StateStatus;
  readonly progressPct: number;
  readonly processedNodes: number;
  readonly totalNodes: number;
  readonly auditChecksum: string;
  readonly timestamp: string;
  readonly chunkCss?: string;
}

export interface BackpressureConfig {
  readonly maxInFlight: number;
  readonly highWatermark: number;
  readonly lowWatermark: number;
  readonly maxQueueDepth: number;
  readonly targetLatencyMs: number;
}

export interface BackpressureMetrics {
  readonly inFlight: number;
  readonly queued: number;
  readonly adaptiveLimit: number;
  readonly maxInFlight: number;
  readonly peakInFlight: number;
  readonly peakQueueDepth: number;
  readonly throttledCount: number;
  readonly rejectedCount: number;
}

export interface CacheMetrics {
  readonly size: number;
  readonly maxEntries: number;
  readonly hits: number;
  readonly misses: number;
  readonly evictions: number;
  readonly hitRate: number;
}

export interface CachedCompilationPayload {
  readonly cssText: string;
  readonly compiledNodes: readonly CompiledNodeRule[];
  readonly contentHash: string;
  readonly nodeCount: number;
}

export interface F02StateRepository {
  save: (record: PersistedF02StateRecord) => void;
  getByIdForTenant: (
    tenantId: string,
    recordId: string
  ) => PersistedF02StateRecord | null;
  findByTenantAndIdempotencyKey: (
    tenantId: string,
    idempotencyKey: string
  ) => PersistedF02StateRecord | null;
  hasRecordId: (recordId: string) => boolean;
}

export type WorkerCompileHook = (
  nodes: readonly VisualLayoutNode[],
  options: VisualCanvasTransformOptions
) => Promise<CachedCompilationPayload> | CachedCompilationPayload;

export interface VisualCanvasServiceConfig {
  readonly backpressure?: Partial<BackpressureConfig>;
  readonly maxCacheEntries?: number;
  readonly stateStore?: F02StateRepository;
  readonly workerCompileHook?: WorkerCompileHook;
  readonly nowIso?: () => string;
}

export class VisualCanvasServiceError extends Error {
  public readonly code: string;
  public readonly status: number;
  public readonly retryable: boolean;

  constructor(
    code: string,
    message: string,
    status: number,
    retryable: boolean
  ) {
    super(message);
    this.name = "VisualCanvasServiceError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

export const canonicalizeJson = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (const item of value) {
      items.push(canonicalizeJson(item));
    }
    return `[${items.join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of keys) {
    const val = record[key];
    if (val !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${canonicalizeJson(val)}`);
    }
  }
  return `{${pairs.join(",")}}`;
};

export const computeSha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

export const computeStateAuditChecksum = (params: {
  readonly recordId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F02StateStatus;
  readonly contentHash: string;
  readonly previousChecksum: string;
}): string => {
  const canonicalPayload = canonicalizeJson({
    recordId: params.recordId,
    tenantId: params.tenantId,
    idempotencyKey: params.idempotencyKey,
    status: params.status,
    contentHash: params.contentHash,
    previousChecksum: params.previousChecksum,
  });
  return computeSha256Hex(canonicalPayload);
};

interface PersistedPayloadDocument {
  readonly result: VisualCanvasTransformResult;
}

export const verifyAuditChecksum = (
  record: PersistedF02StateRecord
): boolean => {
  try {
    const parsed = JSON.parse(record.payload_json) as PersistedPayloadDocument;
    if (!parsed || typeof parsed !== "object" || !parsed.result) {
      return false;
    }
    const { result } = parsed;
    if (
      result.recordId !== record.id ||
      result.tenantId !== record.tenant_id ||
      result.idempotencyKey !== record.idempotency_key ||
      result.status !== record.status ||
      result.auditChecksum !== record.audit_checksum
    ) {
      return false;
    }
    if (!Array.isArray(result.transitions) || result.transitions.length === 0) {
      return false;
    }
    let previousChecksum = "GENESIS";
    let previousStatus: F02StateStatus | null = null;
    for (const entry of result.transitions) {
      if (entry.from !== previousStatus) {
        return false;
      }
      if (previousStatus !== null) {
        const allowed = ALLOWED_STATE_TRANSITIONS[previousStatus];
        if (!allowed.includes(entry.to)) {
          return false;
        }
      }
      const expected = computeStateAuditChecksum({
        recordId: record.id,
        tenantId: record.tenant_id,
        idempotencyKey: record.idempotency_key,
        status: entry.to,
        contentHash:
          entry.to === F02_STATE_STATUS.CHECKPOINTED ||
          entry.to === F02_STATE_STATUS.COMPLETED ||
          entry.to === F02_STATE_STATUS.DEGRADED_FALLBACK
            ? result.contentHash
            : "PENDING_HASH",
        previousChecksum,
      });
      if (entry.checksum !== expected) {
        return false;
      }
      previousChecksum = entry.checksum;
      previousStatus = entry.to;
    }
    return (
      previousStatus === record.status &&
      previousChecksum === record.audit_checksum
    );
  } catch {
    return false;
  }
};

export const compileGridTrack = (track: GridTrackSpec): string => {
  let base: string;
  if (track.unit === "minmax") {
    base = `minmax(${track.min ?? "0"}, ${track.max ?? "1fr"})`;
  } else if (
    track.unit === "auto" ||
    track.unit === "min-content" ||
    track.unit === "max-content"
  ) {
    base = track.unit;
  } else {
    const numericSize = track.size ?? 1;
    base = `${numericSize}${track.unit}`;
  }
  const named = track.name ? `[${track.name}] ${base}` : base;
  if (track.repeat !== undefined && track.repeat > 1) {
    return `repeat(${track.repeat}, ${named})`;
  }
  return named;
};

export const compileGridDeclarations = (spec: GridLayoutSpec): string[] => {
  const declarations: string[] = [];
  if (spec.columns.length > 0) {
    const cols = spec.columns.map(compileGridTrack).join(" ");
    declarations.push(`grid-template-columns: ${cols}`);
  }
  if (spec.rows.length > 0) {
    const rows = spec.rows.map(compileGridTrack).join(" ");
    declarations.push(`grid-template-rows: ${rows}`);
  }
  if (spec.areas && spec.areas.length > 0) {
    const formattedAreas = spec.areas
      .map((row) => `"${row.join(" ")}"`)
      .join(" ");
    declarations.push(`grid-template-areas: ${formattedAreas}`);
  }
  if (spec.autoFlow) {
    declarations.push(`grid-auto-flow: ${spec.autoFlow}`);
  }
  if (spec.gap) {
    declarations.push(`gap: ${spec.gap}`);
  }
  if (spec.rowGap) {
    declarations.push(`row-gap: ${spec.rowGap}`);
  }
  if (spec.columnGap) {
    declarations.push(`column-gap: ${spec.columnGap}`);
  }
  if (spec.justifyItems) {
    declarations.push(`justify-items: ${spec.justifyItems}`);
  }
  if (spec.alignItems) {
    declarations.push(`align-items: ${spec.alignItems}`);
  }
  if (spec.justifyContent) {
    declarations.push(`justify-content: ${spec.justifyContent}`);
  }
  if (spec.alignContent) {
    declarations.push(`align-content: ${spec.alignContent}`);
  }
  return declarations;
};

export const compileFlexDeclarations = (spec: FlexLayoutSpec): string[] => {
  const declarations: string[] = [`flex-direction: ${spec.direction}`];
  if (spec.wrap) {
    declarations.push(`flex-wrap: ${spec.wrap}`);
  }
  if (spec.justifyContent) {
    declarations.push(`justify-content: ${spec.justifyContent}`);
  }
  if (spec.alignItems) {
    declarations.push(`align-items: ${spec.alignItems}`);
  }
  if (spec.alignContent) {
    declarations.push(`align-content: ${spec.alignContent}`);
  }
  if (spec.gap) {
    declarations.push(`gap: ${spec.gap}`);
  }
  if (spec.rowGap) {
    declarations.push(`row-gap: ${spec.rowGap}`);
  }
  if (spec.columnGap) {
    declarations.push(`column-gap: ${spec.columnGap}`);
  }
  if (spec.grow !== undefined) {
    declarations.push(`flex-grow: ${spec.grow}`);
  }
  if (spec.shrink !== undefined) {
    declarations.push(`flex-shrink: ${spec.shrink}`);
  }
  if (spec.basis) {
    declarations.push(`flex-basis: ${spec.basis}`);
  }
  return declarations;
};

const compileBreakpointMediaQuery = (
  selector: string,
  breakpoint: ResponsiveBreakpointOverride,
  minify: boolean
): string => {
  const conditions = [`(min-width: ${breakpoint.minWidthPx}px)`];
  if (breakpoint.maxWidthPx !== undefined) {
    conditions.push(`(max-width: ${breakpoint.maxWidthPx}px)`);
  }
  const declarations: string[] = [];
  if (breakpoint.grid) {
    declarations.push(...compileGridDeclarations(breakpoint.grid));
  }
  if (breakpoint.flex) {
    declarations.push(...compileFlexDeclarations(breakpoint.flex));
  }
  if (declarations.length === 0) {
    return "";
  }
  const body = declarations.join(minify ? ";" : "; ");
  if (minify) {
    return `@media ${conditions.join(" and ")}{${selector}{${body};}}`;
  }
  return `@media ${conditions.join(" and ")} {\n  ${selector} { ${body}; }\n}`;
};

export const compileVisualNode = (
  node: VisualLayoutNode,
  minify = false
): CompiledNodeRule => {
  const selector = node.selector ?? `[data-ws-node="${node.id}"]`;
  const declarations: string[] = [`display: ${node.display}`];

  if (node.grid) {
    declarations.push(...compileGridDeclarations(node.grid));
  }
  if (node.flex) {
    declarations.push(...compileFlexDeclarations(node.flex));
  }

  const tokenRefs: string[] = [];
  if (node.tokenBindings && node.tokenBindings.length > 0) {
    const sortedBindings = [...node.tokenBindings].sort((a, b) =>
      a.cssProperty.localeCompare(b.cssProperty)
    );
    for (const binding of sortedBindings) {
      const cssVar = `--dtcg-${binding.tokenPath.replaceAll(".", "-")}`;
      tokenRefs.push(binding.tokenPath);
      const value = binding.fallbackValue
        ? `var(${cssVar}, ${binding.fallbackValue})`
        : `var(${cssVar})`;
      declarations.push(`${binding.cssProperty}: ${value}`);
    }
  }

  const mediaQueries: string[] = [];
  if (node.breakpoints && node.breakpoints.length > 0) {
    const sortedBreakpoints = [...node.breakpoints].sort((a, b) => {
      if (a.minWidthPx !== b.minWidthPx) {
        return a.minWidthPx - b.minWidthPx;
      }
      return a.name.localeCompare(b.name);
    });
    for (const bp of sortedBreakpoints) {
      const mq = compileBreakpointMediaQuery(selector, bp, minify);
      if (mq.length > 0) {
        mediaQueries.push(mq);
      }
    }
  }

  return {
    nodeId: node.id,
    selector,
    display: node.display,
    cssDeclarations: declarations,
    mediaQueries,
    tokenRefs,
    astId: node.astTag?.astId ?? null,
  };
};

export const formatCompiledRuleCss = (
  rule: CompiledNodeRule,
  options: VisualCanvasTransformOptions
): string => {
  const minify = options.minify === true;
  const parts: string[] = [];
  if (options.includeSourceMapComments && !minify) {
    const astSuffix = rule.astId ? ` ast=${rule.astId}` : "";
    parts.push(`/* node=${rule.nodeId}${astSuffix} */`);
  }
  const decls = rule.cssDeclarations.join(minify ? ";" : "; ");
  if (minify) {
    parts.push(`${rule.selector}{${decls};}`);
  } else {
    parts.push(`${rule.selector} { ${decls}; }`);
  }
  for (const mq of rule.mediaQueries) {
    parts.push(mq);
  }
  return parts.join(minify ? "" : "\n");
};

export const flattenLayoutNodesZeroCopy = (
  roots: readonly VisualLayoutNode[]
): VisualLayoutNode[] => {
  const flattened: VisualLayoutNode[] = [];
  const stack: VisualLayoutNode[] = [];
  for (let i = roots.length - 1; i >= 0; i -= 1) {
    const root = roots[i];
    if (root) {
      stack.push(root);
    }
  }
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current) {
      continue;
    }
    flattened.push(current);
    if (current.children && current.children.length > 0) {
      for (let i = current.children.length - 1; i >= 0; i -= 1) {
        const child = current.children[i];
        if (child) {
          stack.push(child);
        }
      }
    }
  }
  return flattened;
};

export class DeterministicLayoutCache {
  private readonly entries: Map<string, CachedCompilationPayload>;
  private readonly maxEntries: number;
  private hits: number;
  private misses: number;
  private evictions: number;

  constructor(maxEntries = 512) {
    this.entries = new Map();
    this.maxEntries = Math.max(16, maxEntries);
    this.hits = 0;
    this.misses = 0;
    this.evictions = 0;
  }

  public computeKey(
    nodes: readonly VisualLayoutNode[],
    options: VisualCanvasTransformOptions
  ): string {
    return computeSha256Hex(
      canonicalizeJson({
        nodes,
        minify: options.minify === true,
        includeSourceMapComments: options.includeSourceMapComments === true,
      })
    );
  }

  public get(key: string): CachedCompilationPayload | undefined {
    const existing = this.entries.get(key);
    if (!existing) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  public set(key: string, payload: CachedCompilationPayload): void {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (typeof oldestKey === "string") {
        this.entries.delete(oldestKey);
        this.evictions += 1;
      }
    }
    this.entries.set(key, payload);
  }

  public getMetrics(): CacheMetrics {
    const total = this.hits + this.misses;
    return {
      size: this.entries.size,
      maxEntries: this.maxEntries,
      hits: this.hits,
      misses: this.misses,
      evictions: this.evictions,
      hitRate: total === 0 ? 1 : this.hits / total,
    };
  }
}

interface PendingWaiter {
  readonly resolve: () => void;
  readonly reject: (err: Error) => void;
}

export class AdaptiveBackpressureController {
  private readonly maxInFlight: number;
  private readonly highWatermark: number;
  private readonly lowWatermark: number;
  private readonly maxQueueDepth: number;
  private readonly targetLatencyMs: number;
  private adaptiveLimit: number;
  private inFlight: number;
  private readonly queue: PendingWaiter[];
  private peakInFlight: number;
  private peakQueueDepth: number;
  private throttledCount: number;
  private rejectedCount: number;
  private ewmaLatencyMs: number;

  constructor(config?: Partial<BackpressureConfig>) {
    this.maxInFlight = Math.max(1, config?.maxInFlight ?? 16);
    this.highWatermark = Math.max(
      1,
      config?.highWatermark ?? Math.ceil(this.maxInFlight * 0.75)
    );
    this.lowWatermark = Math.max(
      1,
      Math.min(
        this.highWatermark,
        config?.lowWatermark ?? Math.max(2, Math.floor(this.maxInFlight * 0.5))
      )
    );
    this.maxQueueDepth = Math.max(
      this.maxInFlight,
      config?.maxQueueDepth ?? this.maxInFlight * 16
    );
    this.targetLatencyMs = config?.targetLatencyMs ?? 120;
    this.adaptiveLimit = this.maxInFlight;
    this.inFlight = 0;
    this.queue = [];
    this.peakInFlight = 0;
    this.peakQueueDepth = 0;
    this.throttledCount = 0;
    this.rejectedCount = 0;
    this.ewmaLatencyMs = 0;
  }

  public async acquire(): Promise<void> {
    if (this.inFlight < this.adaptiveLimit && this.queue.length === 0) {
      this.inFlight += 1;
      if (this.inFlight > this.peakInFlight) {
        this.peakInFlight = this.inFlight;
      }
      return;
    }

    if (this.queue.length >= this.maxQueueDepth) {
      this.rejectedCount += 1;
      throw new VisualCanvasServiceError(
        VISUAL_CANVAS_ERROR_CODES.BACKPRESSURE_OVERLOAD,
        `Adaptive backpressure queue exceeded max depth (${this.maxQueueDepth})`,
        503,
        true
      );
    }

    this.throttledCount += 1;
    return new Promise<void>((resolve, reject) => {
      this.queue.push({ resolve, reject });
      if (this.queue.length > this.peakQueueDepth) {
        this.peakQueueDepth = this.queue.length;
      }
    });
  }

  public release(durationMs: number): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.ewmaLatencyMs =
      this.ewmaLatencyMs === 0
        ? durationMs
        : this.ewmaLatencyMs * 0.7 + durationMs * 0.3;

    if (
      this.ewmaLatencyMs > this.targetLatencyMs ||
      this.queue.length > this.highWatermark
    ) {
      this.adaptiveLimit = Math.max(this.lowWatermark, this.adaptiveLimit - 1);
    } else if (
      this.queue.length === 0 &&
      this.adaptiveLimit < this.maxInFlight
    ) {
      this.adaptiveLimit = Math.min(this.maxInFlight, this.adaptiveLimit + 1);
    }

    while (this.inFlight < this.adaptiveLimit && this.queue.length > 0) {
      const next = this.queue.shift();
      if (!next) {
        break;
      }
      this.inFlight += 1;
      if (this.inFlight > this.peakInFlight) {
        this.peakInFlight = this.inFlight;
      }
      next.resolve();
    }
  }

  public getMetrics(): BackpressureMetrics {
    return {
      inFlight: this.inFlight,
      queued: this.queue.length,
      adaptiveLimit: this.adaptiveLimit,
      maxInFlight: this.maxInFlight,
      peakInFlight: this.peakInFlight,
      peakQueueDepth: this.peakQueueDepth,
      throttledCount: this.throttledCount,
      rejectedCount: this.rejectedCount,
    };
  }
}

export class InMemoryF02StateStore implements F02StateRepository {
  private readonly recordsById: Map<string, PersistedF02StateRecord>;
  private readonly idByTenantIdempotency: Map<string, string>;

  constructor() {
    this.recordsById = new Map();
    this.idByTenantIdempotency = new Map();
  }

  private compositeKey(tenantId: string, idempotencyKey: string): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  public save(record: PersistedF02StateRecord): void {
    this.recordsById.set(record.id, record);
    this.idByTenantIdempotency.set(
      this.compositeKey(record.tenant_id, record.idempotency_key),
      record.id
    );
  }

  public getByIdForTenant(
    tenantId: string,
    recordId: string
  ): PersistedF02StateRecord | null {
    const record = this.recordsById.get(recordId);
    if (!record || record.tenant_id !== tenantId) {
      return null;
    }
    return record;
  }

  public findByTenantAndIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): PersistedF02StateRecord | null {
    const recordId = this.idByTenantIdempotency.get(
      this.compositeKey(tenantId, idempotencyKey)
    );
    if (!recordId) {
      return null;
    }
    return this.getByIdForTenant(tenantId, recordId);
  }

  public hasRecordId(recordId: string): boolean {
    return this.recordsById.has(recordId);
  }
}

export class VisualCssGridFlexboxCanvasService {
  private readonly backpressure: AdaptiveBackpressureController;
  private readonly cache: DeterministicLayoutCache;
  private readonly stateStore: F02StateRepository;
  private readonly inFlightByTenantKey: Map<
    string,
    Promise<VisualCanvasTransformResult>
  >;
  private readonly workerCompileHook: WorkerCompileHook | undefined;
  private readonly nowIso: () => string;

  constructor(config?: VisualCanvasServiceConfig) {
    this.backpressure = new AdaptiveBackpressureController(
      config?.backpressure
    );
    this.cache = new DeterministicLayoutCache(config?.maxCacheEntries ?? 512);
    this.stateStore = config?.stateStore ?? new InMemoryF02StateStore();
    this.inFlightByTenantKey = new Map();
    this.workerCompileHook = config?.workerCompileHook;
    this.nowIso = config?.nowIso ?? (() => new Date().toISOString());
  }

  private tenantIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): string {
    return `${tenantId}::${idempotencyKey}`;
  }

  private compileDeterministicInProcess(
    nodes: readonly VisualLayoutNode[],
    options: VisualCanvasTransformOptions
  ): CachedCompilationPayload {
    const flattened = flattenLayoutNodesZeroCopy(nodes);
    const compiledNodes: CompiledNodeRule[] = [];
    const cssParts: string[] = [];
    const minify = options.minify === true;

    for (const node of flattened) {
      const compiled = compileVisualNode(node, minify);
      compiledNodes.push(compiled);
      cssParts.push(formatCompiledRuleCss(compiled, options));
    }

    const cssText = cssParts.join(minify ? "" : "\n");
    const contentHash = computeSha256Hex(
      canonicalizeJson({ cssText, compiledNodes })
    );

    return {
      cssText,
      compiledNodes,
      contentHash,
      nodeCount: flattened.length,
    };
  }

  private persistResult(
    result: VisualCanvasTransformResult,
    createdAt: string
  ): PersistedF02StateRecord {
    const updatedAt = this.nowIso();
    const record: PersistedF02StateRecord = {
      id: result.recordId,
      tenant_id: result.tenantId,
      idempotency_key: result.idempotencyKey,
      status: result.status,
      payload_json: JSON.stringify({ result }),
      audit_checksum: result.auditChecksum,
      created_at: createdAt,
      updated_at: updatedAt,
    };
    this.stateStore.save(record);
    return record;
  }

  public getStateRecordForTenant(
    tenantId: string,
    recordId: string
  ): PersistedF02StateRecord | null {
    return this.stateStore.getByIdForTenant(tenantId, recordId);
  }

  public hasRecordId(recordId: string): boolean {
    return this.stateStore.hasRecordId(recordId);
  }

  public getMetrics(): {
    readonly cache: CacheMetrics;
    readonly backpressure: BackpressureMetrics;
  } {
    return {
      cache: this.cache.getMetrics(),
      backpressure: this.backpressure.getMetrics(),
    };
  }

  public computeDeterministicOfflineFallback(
    request: VisualCanvasTransformRequest,
    reason: string
  ): VisualCanvasTransformResult {
    const startedAt = performance.now();
    const createdAt = this.nowIso();
    const recordId = `f02_${randomUUID().replaceAll("-", "")}`;
    const options: VisualCanvasTransformOptions = {
      minify: request.options?.minify ?? true,
      includeSourceMapComments: false,
      deterministicCache: false,
    };

    const compiled = this.compileDeterministicInProcess(request.nodes, options);
    const transitions: StateTransitionAuditEntry[] = [];
    let previousChecksum = "GENESIS";

    const pushTransition = (
      from: F02StateStatus | null,
      to: F02StateStatus,
      contentHash: string,
      note?: string
    ): string => {
      const checksum = computeStateAuditChecksum({
        recordId,
        tenantId: request.tenantId,
        idempotencyKey: request.idempotencyKey,
        status: to,
        contentHash,
        previousChecksum,
      });
      transitions.push({
        from,
        to,
        timestamp: this.nowIso(),
        checksum,
        ...(note !== undefined ? { note } : {}),
      });
      previousChecksum = checksum;
      return checksum;
    };

    pushTransition(null, F02_STATE_STATUS.PENDING, "PENDING_HASH");
    pushTransition(
      F02_STATE_STATUS.PENDING,
      F02_STATE_STATUS.VALIDATING,
      "PENDING_HASH"
    );
    const finalChecksum = pushTransition(
      F02_STATE_STATUS.VALIDATING,
      F02_STATE_STATUS.DEGRADED_FALLBACK,
      compiled.contentHash,
      `deterministic_offline_fallback:${reason}`
    );

    const durationMs = Math.max(0, performance.now() - startedAt);
    const result: VisualCanvasTransformResult = {
      recordId,
      tenantId: request.tenantId,
      canvasId: request.canvasId,
      idempotencyKey: request.idempotencyKey,
      status: F02_STATE_STATUS.DEGRADED_FALLBACK,
      cssText: compiled.cssText,
      compiledNodes: compiled.compiledNodes,
      contentHash: compiled.contentHash,
      auditChecksum: finalChecksum,
      cacheHit: false,
      degradedFallback: true,
      durationMs,
      nodeCount: compiled.nodeCount,
      transitions,
    };

    this.persistResult(result, createdAt);
    return result;
  }

  public async transformCanvas(
    request: VisualCanvasTransformRequest
  ): Promise<VisualCanvasTransformResult> {
    const existingRecord = this.stateStore.findByTenantAndIdempotencyKey(
      request.tenantId,
      request.idempotencyKey
    );
    if (existingRecord) {
      const parsed = JSON.parse(
        existingRecord.payload_json
      ) as PersistedPayloadDocument;
      return parsed.result;
    }

    const compositeKey = this.tenantIdempotencyKey(
      request.tenantId,
      request.idempotencyKey
    );
    const inFlight = this.inFlightByTenantKey.get(compositeKey);
    if (inFlight) {
      return inFlight;
    }

    const executionPromise = this.executeTransformInternal(request).finally(
      () => {
        this.inFlightByTenantKey.delete(compositeKey);
      }
    );
    this.inFlightByTenantKey.set(compositeKey, executionPromise);
    return executionPromise;
  }

  private async executeTransformInternal(
    request: VisualCanvasTransformRequest
  ): Promise<VisualCanvasTransformResult> {
    const startedAt = performance.now();
    await this.backpressure.acquire();
    let releaseDurationMs = 0;

    try {
      const createdAt = this.nowIso();
      const recordId = `f02_${randomUUID().replaceAll("-", "")}`;
      const options: VisualCanvasTransformOptions = request.options ?? {};
      const useCache = options.deterministicCache !== false;
      const transitions: StateTransitionAuditEntry[] = [];
      let previousChecksum = "GENESIS";

      const pushTransition = (
        from: F02StateStatus | null,
        to: F02StateStatus,
        contentHash: string,
        note?: string
      ): string => {
        const checksum = computeStateAuditChecksum({
          recordId,
          tenantId: request.tenantId,
          idempotencyKey: request.idempotencyKey,
          status: to,
          contentHash,
          previousChecksum,
        });
        transitions.push({
          from,
          to,
          timestamp: this.nowIso(),
          checksum,
          ...(note !== undefined ? { note } : {}),
        });
        previousChecksum = checksum;
        return checksum;
      };

      pushTransition(null, F02_STATE_STATUS.PENDING, "PENDING_HASH");
      pushTransition(
        F02_STATE_STATUS.PENDING,
        F02_STATE_STATUS.VALIDATING,
        "PENDING_HASH"
      );
      pushTransition(
        F02_STATE_STATUS.VALIDATING,
        F02_STATE_STATUS.TRANSFORMING,
        "PENDING_HASH"
      );

      const cacheKey = this.cache.computeKey(request.nodes, options);
      const cached = useCache ? this.cache.get(cacheKey) : undefined;
      let compiled: CachedCompilationPayload;
      let cacheHit = false;

      if (cached) {
        compiled = cached;
        cacheHit = true;
      } else if (this.workerCompileHook) {
        compiled = await this.workerCompileHook(request.nodes, options);
        if (useCache) {
          this.cache.set(cacheKey, compiled);
        }
      } else {
        compiled = this.compileDeterministicInProcess(request.nodes, options);
        if (useCache) {
          this.cache.set(cacheKey, compiled);
        }
      }

      pushTransition(
        F02_STATE_STATUS.TRANSFORMING,
        F02_STATE_STATUS.CHECKPOINTED,
        compiled.contentHash
      );
      const finalChecksum = pushTransition(
        F02_STATE_STATUS.CHECKPOINTED,
        F02_STATE_STATUS.COMPLETED,
        compiled.contentHash
      );

      releaseDurationMs = Math.max(0, performance.now() - startedAt);
      const result: VisualCanvasTransformResult = {
        recordId,
        tenantId: request.tenantId,
        canvasId: request.canvasId,
        idempotencyKey: request.idempotencyKey,
        status: F02_STATE_STATUS.COMPLETED,
        cssText: compiled.cssText,
        compiledNodes: compiled.compiledNodes,
        contentHash: compiled.contentHash,
        auditChecksum: finalChecksum,
        cacheHit,
        degradedFallback: false,
        durationMs: releaseDurationMs,
        nodeCount: compiled.nodeCount,
        transitions,
      };

      this.persistResult(result, createdAt);
      return result;
    } finally {
      this.backpressure.release(releaseDurationMs);
    }
  }

  public async *transformCanvasStream(
    request: VisualCanvasTransformRequest,
    correlationId: string
  ): AsyncGenerator<VisualCanvasProgressEvent, VisualCanvasTransformResult> {
    const flattened = flattenLayoutNodesZeroCopy(request.nodes);
    const totalNodes = flattened.length;
    const chunkSize = Math.max(1, request.options?.streamChunkSize ?? 25);

    const existingRecord = this.stateStore.findByTenantAndIdempotencyKey(
      request.tenantId,
      request.idempotencyKey
    );
    if (existingRecord) {
      const parsed = JSON.parse(
        existingRecord.payload_json
      ) as PersistedPayloadDocument;
      yield {
        event: VISUAL_CANVAS_EVENT_TYPE,
        recordId: parsed.result.recordId,
        tenantId: request.tenantId,
        correlationId,
        status: parsed.result.status,
        progressPct: 100,
        processedNodes: parsed.result.nodeCount,
        totalNodes: parsed.result.nodeCount,
        auditChecksum: parsed.result.auditChecksum,
        timestamp: this.nowIso(),
        chunkCss: parsed.result.cssText,
      };
      return parsed.result;
    }

    const result = await this.transformCanvas(request);
    const options: VisualCanvasTransformOptions = request.options ?? {};
    const pendingTransition = result.transitions[0];
    if (pendingTransition) {
      yield {
        event: VISUAL_CANVAS_EVENT_TYPE,
        recordId: result.recordId,
        tenantId: result.tenantId,
        correlationId,
        status: F02_STATE_STATUS.VALIDATING,
        progressPct: 10,
        processedNodes: 0,
        totalNodes,
        auditChecksum: pendingTransition.checksum,
        timestamp: this.nowIso(),
      };
    }

    const rules = result.compiledNodes;
    for (let offset = 0; offset < rules.length; offset += chunkSize) {
      const slice = rules.slice(offset, offset + chunkSize);
      const chunkCss = slice
        .map((rule) => formatCompiledRuleCss(rule, options))
        .join(options.minify ? "" : "\n");
      const processedNodes = Math.min(totalNodes, offset + slice.length);
      const progressPct = Math.min(
        95,
        10 + Math.floor((processedNodes / Math.max(1, totalNodes)) * 85)
      );
      yield {
        event: VISUAL_CANVAS_EVENT_TYPE,
        recordId: result.recordId,
        tenantId: result.tenantId,
        correlationId,
        status: F02_STATE_STATUS.TRANSFORMING,
        progressPct,
        processedNodes,
        totalNodes,
        auditChecksum: result.auditChecksum,
        timestamp: this.nowIso(),
        chunkCss,
      };
    }

    yield {
      event: VISUAL_CANVAS_EVENT_TYPE,
      recordId: result.recordId,
      tenantId: result.tenantId,
      correlationId,
      status: result.status,
      progressPct: 100,
      processedNodes: result.nodeCount,
      totalNodes: result.nodeCount,
      auditChecksum: result.auditChecksum,
      timestamp: this.nowIso(),
    };

    return result;
  }
}

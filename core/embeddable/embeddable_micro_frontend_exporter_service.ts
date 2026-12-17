import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
import {
  EXPORTER_ERROR_CODES,
  LIFECYCLE_HOOKS,
  R05_F08_METADATA,
  type AbiLensDescriptor,
  type AstTaggedNode,
  type CapabilityGrant,
  type CapabilityName,
  type DtcgDesignToken,
  type EmbeddableExportResult,
  type ExportArtifactManifest,
  type ExporterErrorCode,
  type F08StateStatus,
  type IsolateExportSpec,
  type IsolateLifecycleTraceEntry,
  type LifecycleHookName,
  type PersistedF08StateRecord,
} from "./embeddable_micro_frontend_exporter_schema";

export class ExporterDomainError extends Error {
  public readonly code: ExporterErrorCode;
  public readonly status: number;
  public readonly retryable: boolean;
  public readonly details?: Readonly<Record<string, unknown>>;

  public constructor(
    code: ExporterErrorCode,
    message: string,
    status: number,
    retryable = false,
    details?: Readonly<Record<string, unknown>>
  ) {
    super(message);
    this.name = "ExporterDomainError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
    this.details = details;
  }
}

export interface ProjectedAbiPayload {
  readonly abiVersion: string;
  readonly cssVariables: Readonly<Record<string, string>>;
  readonly renderedMarkup: string;
  readonly nodeCount: number;
  readonly contractDigest: string;
}

export interface IsolateHookExecutionMetrics {
  readonly cpuMs: number;
  readonly memoryMb: number;
}

export interface IsolateHookContext {
  readonly isolateId: string;
  readonly spec: IsolateExportSpec;
  readonly hook: LifecycleHookName;
  readonly projectedPayload: ProjectedAbiPayload;
  readonly grantedCapabilities: ReadonlySet<CapabilityName>;
}

export type IsolateHookExecutor = (
  context: IsolateHookContext
) => Promise<IsolateHookExecutionMetrics> | IsolateHookExecutionMetrics;

export interface StateTransitionEntry {
  readonly record: PersistedF08StateRecord;
  readonly previousChecksum: string;
}

export interface F08StateStore {
  getByIdempotencyKey: (
    tenantId: string,
    idempotencyKey: string
  ) => PersistedF08StateRecord | undefined;
  getById: (
    tenantId: string,
    recordId: string
  ) => PersistedF08StateRecord | undefined;
  listByTenant: (tenantId: string) => readonly PersistedF08StateRecord[];
  saveTransition: (
    record: PersistedF08StateRecord,
    previousChecksum: string
  ) => void;
  getHistory: (
    tenantId: string,
    recordId: string
  ) => readonly StateTransitionEntry[];
  saveResultCache: (
    tenantId: string,
    idempotencyKey: string,
    result: EmbeddableExportResult
  ) => void;
  getResultCache: (
    tenantId: string,
    idempotencyKey: string
  ) => EmbeddableExportResult | undefined;
}

export interface ExportExecutionContext {
  readonly idempotencyKey: string;
  readonly traceId: string;
  readonly correlationId: string;
  readonly onLifecycleEvent?: (entry: IsolateLifecycleTraceEntry) => void;
}

export interface EmbeddableExporterServiceOptions {
  readonly store?: F08StateStore;
  readonly hookExecutor?: IsolateHookExecutor;
  readonly nowIso?: () => string;
}

const GENESIS_CHECKSUM = "0".repeat(64);

export const canonicalJsonStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJsonStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const pairs = sortedKeys.map((key) => {
    return `${JSON.stringify(key)}:${canonicalJsonStringify(record[key])}`;
  });
  return `{${pairs.join(",")}}`;
};

export const computeSha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

export const computeStateAuditChecksum = (params: {
  readonly previousChecksum: string;
  readonly id: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F08StateStatus;
  readonly payloadJson: string;
}): string => {
  const canonical = canonicalJsonStringify({
    previousChecksum: params.previousChecksum,
    id: params.id,
    tenant_id: params.tenantId,
    idempotency_key: params.idempotencyKey,
    status: params.status,
    payload_json: params.payloadJson,
  });
  return computeSha256Hex(canonical);
};

export class InMemoryF08StateStore implements F08StateStore {
  private readonly recordsById = new Map<string, PersistedF08StateRecord>();
  private readonly recordsByKey = new Map<string, PersistedF08StateRecord>();
  private readonly historiesById = new Map<string, StateTransitionEntry[]>();
  private readonly resultCacheByKey = new Map<string, EmbeddableExportResult>();

  private makeCompositeKey(tenantId: string, key: string): string {
    return `${tenantId}::${key}`;
  }

  public getByIdempotencyKey(
    tenantId: string,
    idempotencyKey: string
  ): PersistedF08StateRecord | undefined {
    return this.recordsByKey.get(
      this.makeCompositeKey(tenantId, idempotencyKey)
    );
  }

  public getById(
    tenantId: string,
    recordId: string
  ): PersistedF08StateRecord | undefined {
    return this.recordsById.get(this.makeCompositeKey(tenantId, recordId));
  }

  public listByTenant(tenantId: string): readonly PersistedF08StateRecord[] {
    const prefix = `${tenantId}::`;
    const items: PersistedF08StateRecord[] = [];
    for (const [compositeKey, record] of this.recordsById.entries()) {
      if (compositeKey.startsWith(prefix)) {
        items.push(record);
      }
    }
    return items;
  }

  public saveTransition(
    record: PersistedF08StateRecord,
    previousChecksum: string
  ): void {
    const idKey = this.makeCompositeKey(record.tenant_id, record.id);
    const idemKey = this.makeCompositeKey(
      record.tenant_id,
      record.idempotency_key
    );
    this.recordsById.set(idKey, record);
    this.recordsByKey.set(idemKey, record);
    const existingHistory = this.historiesById.get(idKey) ?? [];
    existingHistory.push({ record, previousChecksum });
    this.historiesById.set(idKey, existingHistory);
  }

  public getHistory(
    tenantId: string,
    recordId: string
  ): readonly StateTransitionEntry[] {
    return (
      this.historiesById.get(this.makeCompositeKey(tenantId, recordId)) ?? []
    );
  }

  public saveResultCache(
    tenantId: string,
    idempotencyKey: string,
    result: EmbeddableExportResult
  ): void {
    this.resultCacheByKey.set(
      this.makeCompositeKey(tenantId, idempotencyKey),
      result
    );
  }

  public getResultCache(
    tenantId: string,
    idempotencyKey: string
  ): EmbeddableExportResult | undefined {
    return this.resultCacheByKey.get(
      this.makeCompositeKey(tenantId, idempotencyKey)
    );
  }
}

const escapeHtmlText = (input: string): string => {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
};

const toPascalCase = (value: string): string => {
  return value
    .split(/[^a-zA-Z0-9]+/)
    .filter((segment) => segment.length > 0)
    .map((segment) => {
      return `${segment.charAt(0).toUpperCase()}${segment.slice(1)}`;
    })
    .join("");
};

const toCssVarName = (tokenKey: string): string => {
  const sanitized = tokenKey
    .toLowerCase()
    .replaceAll(/[^a-z0-9-]+/g, "-")
    .replaceAll(/^-+|-+$/g, "");
  return `--rj-${sanitized || "token"}`;
};

export const applyVersionedAbiLens = (
  abiLens: AbiLensDescriptor,
  designTokens: Readonly<Record<string, DtcgDesignToken>>,
  astNodes: readonly AstTaggedNode[]
): ProjectedAbiPayload => {
  const cssVariables: Record<string, string> = {};
  const sortedTokenKeys = Object.keys(designTokens).sort();
  for (const tokenKey of sortedTokenKeys) {
    const token = designTokens[tokenKey];
    if (token !== undefined) {
      cssVariables[toCssVarName(tokenKey)] = String(token.$value);
    }
  }

  const markupParts: string[] = [];
  for (const node of astNodes) {
    const safeTag = node.tag.toLowerCase().replaceAll(/[^a-z0-9-]/g, "");
    const resolvedTag = safeTag.length > 0 ? safeTag : "div";
    const attrs: string[] = [
      `data-rj-id="${escapeHtmlText(node.id)}"`,
      `data-rj-contract="${escapeHtmlText(node.contractTag)}"`,
      `data-rj-abi="${escapeHtmlText(abiLens.abiVersion)}"`,
    ];
    if (node.props !== undefined) {
      const sortedPropKeys = Object.keys(node.props).sort();
      for (const propKey of sortedPropKeys) {
        const propVal = node.props[propKey];
        if (propVal !== undefined) {
          const safeProp = propKey.replaceAll(/[^a-zA-Z0-9_-]/g, "");
          if (safeProp.length > 0) {
            attrs.push(
              `data-prop-${safeProp}="${escapeHtmlText(String(propVal))}"`
            );
          }
        }
      }
    }
    const content =
      node.textContent !== undefined ? escapeHtmlText(node.textContent) : "";
    markupParts.push(
      `<${resolvedTag} ${attrs.join(" ")}>${content}</${resolvedTag}>`
    );
  }

  const renderedMarkup = markupParts.join("");
  const contractDigest = computeSha256Hex(
    canonicalJsonStringify({
      abiVersion: abiLens.abiVersion,
      sourceContract: abiLens.sourceContract,
      targetContract: abiLens.targetContract,
      cssVariables,
      renderedMarkup,
    })
  );

  return {
    abiVersion: abiLens.abiVersion,
    cssVariables,
    renderedMarkup,
    nodeCount: astNodes.length,
    contractDigest,
  };
};

const HOOK_REQUIRED_CAPABILITIES: Readonly<
  Record<LifecycleHookName, readonly CapabilityName[]>
> = {
  init: ["tokens.dtcg.read"],
  mount: ["dom.shadow-root"],
  render: ["ast.tagger.read"],
  unmount: [],
};

const defaultHookExecutor: IsolateHookExecutor = (context) => {
  const start = performance.now();
  const tokenCount = Object.keys(context.projectedPayload.cssVariables).length;
  const markupBytes = Buffer.byteLength(
    context.projectedPayload.renderedMarkup,
    "utf8"
  );
  const estimatedMemoryMb = Number(
    (4 + tokenCount * 0.02 + markupBytes / (1024 * 1024)).toFixed(3)
  );
  const cpuMs = Math.max(0.05, Number((performance.now() - start).toFixed(3)));
  return { cpuMs, memoryMb: estimatedMemoryMb };
};

export const buildDeterministicExportManifest = (
  spec: IsolateExportSpec,
  projected: ProjectedAbiPayload,
  offlineFallback: boolean
): ExportArtifactManifest => {
  const className = `${toPascalCase(spec.componentName)}Element`;
  const cssDeclarations = Object.entries(projected.cssVariables)
    .map(([name, val]) => `${name}: ${val};`)
    .join(" ");

  const webComponentSource =
    spec.exportFormat === "web-component" || spec.exportFormat === "dual"
      ? [
          `export class ${className} extends HTMLElement {`,
          `  connectedCallback() {`,
          `    const root = this.shadowRoot ?? this.attachShadow({ mode: ${JSON.stringify(spec.shadowDomMode)} });`,
          `    root.innerHTML = ${JSON.stringify(`<style>:host { ${cssDeclarations} }</style>${projected.renderedMarkup}`)};`,
          `  }`,
          `}`,
          `if (typeof customElements !== "undefined" && !customElements.get(${JSON.stringify(spec.customElementTag)})) {`,
          `  customElements.define(${JSON.stringify(spec.customElementTag)}, ${className});`,
          `}`,
        ].join("\n")
      : undefined;

  const esmModuleSource =
    spec.exportFormat === "esm-bundle" || spec.exportFormat === "dual"
      ? [
          `export const abiVersion = ${JSON.stringify(projected.abiVersion)};`,
          `export const customElementTag = ${JSON.stringify(spec.customElementTag)};`,
          `export const designTokens = ${canonicalJsonStringify(projected.cssVariables)};`,
          `export const renderTemplate = () => ${JSON.stringify(projected.renderedMarkup)};`,
          `export const offlineFallback = ${String(offlineFallback)};`,
        ].join("\n")
      : undefined;

  const esmExports: string[] = [];
  if (webComponentSource !== undefined) {
    esmExports.push(className);
  }
  if (esmModuleSource !== undefined) {
    esmExports.push(
      "abiVersion",
      "customElementTag",
      "designTokens",
      "renderTemplate",
      "offlineFallback"
    );
  }

  const combinedBundle = `${webComponentSource ?? ""}\n${esmModuleSource ?? ""}`;
  const bundleBytes = Buffer.byteLength(combinedBundle, "utf8");
  const contentHash = computeSha256Hex(
    canonicalJsonStringify({
      componentName: spec.componentName,
      customElementTag: spec.customElementTag,
      abiVersion: projected.abiVersion,
      shadowDomMode: spec.shadowDomMode,
      offlineFallback,
      webComponentSource: webComponentSource ?? "",
      esmModuleSource: esmModuleSource ?? "",
    })
  );

  return {
    manifestVersion: "1.0.0",
    entryPoint: `./${spec.customElementTag}.mjs`,
    customElementTag: spec.customElementTag,
    esmExports,
    abiVersion: projected.abiVersion,
    contracts: R05_F08_METADATA.canonicalContracts,
    contentHash,
    bundleBytes,
    shadowDomMode: spec.shadowDomMode,
    offlineFallback,
    ...(webComponentSource !== undefined ? { webComponentSource } : {}),
    ...(esmModuleSource !== undefined ? { esmModuleSource } : {}),
  };
};

export class EmbeddableMicroFrontendExporterService {
  private readonly store: F08StateStore;
  private readonly hookExecutor: IsolateHookExecutor;
  private readonly nowIso: () => string;
  private readonly inFlightExports = new Map<
    string,
    Promise<EmbeddableExportResult>
  >();
  private readonly quarantinedIsolates = new Map<string, string>();

  public constructor(options: EmbeddableExporterServiceOptions = {}) {
    this.store = options.store ?? new InMemoryF08StateStore();
    this.hookExecutor = options.hookExecutor ?? defaultHookExecutor;
    this.nowIso = options.nowIso ?? (() => new Date().toISOString());
  }

  public getRecordById(
    tenantId: string,
    recordId: string
  ): PersistedF08StateRecord | undefined {
    return this.store.getById(tenantId, recordId);
  }

  public listTenantRecords(
    tenantId: string
  ): readonly PersistedF08StateRecord[] {
    return this.store.listByTenant(tenantId);
  }

  public getQuarantineReason(isolateId: string): string | undefined {
    return this.quarantinedIsolates.get(isolateId);
  }

  public verifyStateChecksumChain(
    tenantId: string,
    recordId: string
  ): { readonly valid: boolean; readonly transitionsChecked: number } {
    const history = this.store.getHistory(tenantId, recordId);
    if (history.length === 0) {
      return { valid: false, transitionsChecked: 0 };
    }
    let expectedPrev = GENESIS_CHECKSUM;
    for (const entry of history) {
      if (entry.previousChecksum !== expectedPrev) {
        return { valid: false, transitionsChecked: history.length };
      }
      const recomputed = computeStateAuditChecksum({
        previousChecksum: entry.previousChecksum,
        id: entry.record.id,
        tenantId: entry.record.tenant_id,
        idempotencyKey: entry.record.idempotency_key,
        status: entry.record.status,
        payloadJson: entry.record.payload_json,
      });
      if (recomputed !== entry.record.audit_checksum) {
        return { valid: false, transitionsChecked: history.length };
      }
      expectedPrev = entry.record.audit_checksum;
    }
    return { valid: true, transitionsChecked: history.length };
  }

  private persistStateTransition(params: {
    readonly id: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F08StateStatus;
    readonly payload: Record<string, unknown>;
    readonly previousChecksum: string;
    readonly createdAt: string;
  }): PersistedF08StateRecord {
    const updatedAt = this.nowIso();
    const payloadJson = canonicalJsonStringify(params.payload);
    const auditChecksum = computeStateAuditChecksum({
      previousChecksum: params.previousChecksum,
      id: params.id,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: params.status,
      payloadJson,
    });
    const record: PersistedF08StateRecord = {
      id: params.id,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: payloadJson,
      audit_checksum: auditChecksum,
      created_at: params.createdAt,
      updated_at: updatedAt,
    };
    this.store.saveTransition(record, params.previousChecksum);
    return record;
  }

  private assertCapabilitiesForHook(
    hook: LifecycleHookName,
    grantedCapabilities: ReadonlySet<CapabilityName>
  ): void {
    const required = HOOK_REQUIRED_CAPABILITIES[hook];
    for (const capability of required) {
      if (!grantedCapabilities.has(capability)) {
        throw new ExporterDomainError(
          EXPORTER_ERROR_CODES.CAPABILITY_DENIED,
          `Isolate hook '${hook}' requires capability '${capability}'.`,
          403,
          false,
          { hook, missingCapability: capability }
        );
      }
    }
  }

  public exportOfflineFallback(
    spec: IsolateExportSpec,
    context: ExportExecutionContext,
    fallbackReason = "provider_unavailable_offline_fallback"
  ): EmbeddableExportResult {
    const startMs = performance.now();
    const projected = applyVersionedAbiLens(
      spec.abiLens,
      spec.designTokens,
      spec.astNodes
    );
    const manifest = buildDeterministicExportManifest(spec, projected, true);
    const recordId = `f08_${randomUUID()}`;
    const createdAt = this.nowIso();

    const pending = this.persistStateTransition({
      id: recordId,
      tenantId: spec.tenantId,
      idempotencyKey: context.idempotencyKey,
      status: "PENDING",
      payload: {
        projectId: spec.projectId,
        componentName: spec.componentName,
        mode: "offline-fallback",
      },
      previousChecksum: GENESIS_CHECKSUM,
      createdAt,
    });

    const exported = this.persistStateTransition({
      id: recordId,
      tenantId: spec.tenantId,
      idempotencyKey: context.idempotencyKey,
      status: "FALLBACK_EXPORTED",
      payload: {
        projectId: spec.projectId,
        componentName: spec.componentName,
        customElementTag: spec.customElementTag,
        contentHash: manifest.contentHash,
        fallbackReason,
        offlineFallback: true,
      },
      previousChecksum: pending.audit_checksum,
      createdAt,
    });

    const elapsedMs = Number((performance.now() - startMs).toFixed(3));
    const traceEntry: IsolateLifecycleTraceEntry = {
      hook: "render",
      durationMs: elapsedMs,
      quotaCheckMs: 0.1,
      memoryMb: 2,
      status: "ok",
    };
    if (context.onLifecycleEvent !== undefined) {
      context.onLifecycleEvent(traceEntry);
    }

    const result: EmbeddableExportResult = {
      record: exported,
      manifest,
      lifecycleTrace: [traceEntry],
      coldStartMs: 0,
      maxQuotaCheckMs: 0.1,
      quarantined: false,
      degraded: true,
      idempotentReplay: false,
      traceId: context.traceId,
      correlationId: context.correlationId,
    };

    this.store.saveResultCache(spec.tenantId, context.idempotencyKey, result);
    return result;
  }

  public async executeExport(
    spec: IsolateExportSpec,
    context: ExportExecutionContext
  ): Promise<EmbeddableExportResult> {
    const cached = this.store.getResultCache(
      spec.tenantId,
      context.idempotencyKey
    );
    if (cached !== undefined) {
      return {
        ...cached,
        idempotentReplay: true,
        traceId: context.traceId,
        correlationId: context.correlationId,
      };
    }

    const flightKey = `${spec.tenantId}::${context.idempotencyKey}`;
    const existingFlight = this.inFlightExports.get(flightKey);
    if (existingFlight !== undefined) {
      const sharedResult = await existingFlight;
      return {
        ...sharedResult,
        idempotentReplay: true,
        traceId: context.traceId,
        correlationId: context.correlationId,
      };
    }

    const executionPromise = this.runIsolatedExport(spec, context);
    this.inFlightExports.set(flightKey, executionPromise);
    try {
      const result = await executionPromise;
      return result;
    } finally {
      this.inFlightExports.delete(flightKey);
    }
  }

  private async runIsolatedExport(
    spec: IsolateExportSpec,
    context: ExportExecutionContext
  ): Promise<EmbeddableExportResult> {
    const isolateId = `iso_${spec.runtime}_${randomUUID()}`;
    const recordId = `f08_${randomUUID()}`;
    const createdAt = this.nowIso();

    const coldStartBegin = performance.now();
    const grantedCapabilities = new Set<CapabilityName>(
      spec.capabilities.map((grant: CapabilityGrant) => grant.capability)
    );
    const projected = applyVersionedAbiLens(
      spec.abiLens,
      spec.designTokens,
      spec.astNodes
    );
    const coldStartMs = Number((performance.now() - coldStartBegin).toFixed(3));

    const pendingRecord = this.persistStateTransition({
      id: recordId,
      tenantId: spec.tenantId,
      idempotencyKey: context.idempotencyKey,
      status: "PENDING",
      payload: {
        isolateId,
        projectId: spec.projectId,
        componentName: spec.componentName,
        runtime: spec.runtime,
        abiVersion: spec.abiLens.abiVersion,
      },
      previousChecksum: GENESIS_CHECKSUM,
      createdAt,
    });

    const readyRecord = this.persistStateTransition({
      id: recordId,
      tenantId: spec.tenantId,
      idempotencyKey: context.idempotencyKey,
      status: "ISOLATE_READY",
      payload: {
        isolateId,
        coldStartMs,
        contractDigest: projected.contractDigest,
      },
      previousChecksum: pendingRecord.audit_checksum,
      createdAt,
    });

    const lifecycleTrace: IsolateLifecycleTraceEntry[] = [];
    let cumulativeCpuMs = 0;
    let maxQuotaCheckMs = 0;

    for (const hook of LIFECYCLE_HOOKS) {
      this.assertCapabilitiesForHook(hook, grantedCapabilities);

      const hookStart = performance.now();
      let metrics: IsolateHookExecutionMetrics;
      try {
        metrics = await this.hookExecutor({
          isolateId,
          spec,
          hook,
          projectedPayload: projected,
          grantedCapabilities,
        });
      } catch (caughtError: unknown) {
        if (caughtError instanceof ExporterDomainError) {
          throw caughtError;
        }
        const faultMessage =
          caughtError instanceof Error
            ? caughtError.message
            : String(caughtError);
        const durationMs = Number((performance.now() - hookStart).toFixed(3));
        const faultEntry: IsolateLifecycleTraceEntry = {
          hook,
          durationMs,
          quotaCheckMs: 0.1,
          memoryMb: 0,
          status: "faulted",
        };
        lifecycleTrace.push(faultEntry);
        if (context.onLifecycleEvent !== undefined) {
          context.onLifecycleEvent(faultEntry);
        }

        this.quarantinedIsolates.set(isolateId, faultMessage);
        const quarantinedRecord = this.persistStateTransition({
          id: recordId,
          tenantId: spec.tenantId,
          idempotencyKey: context.idempotencyKey,
          status: "QUARANTINED",
          payload: {
            isolateId,
            faultHook: hook,
            quarantineReason: faultMessage,
          },
          previousChecksum: readyRecord.audit_checksum,
          createdAt,
        });

        const fallbackManifest = buildDeterministicExportManifest(
          spec,
          projected,
          true
        );
        const quarantinedResult: EmbeddableExportResult = {
          record: quarantinedRecord,
          manifest: fallbackManifest,
          lifecycleTrace,
          coldStartMs,
          maxQuotaCheckMs,
          quarantined: true,
          quarantineReason: faultMessage,
          degraded: true,
          idempotentReplay: false,
          traceId: context.traceId,
          correlationId: context.correlationId,
        };
        this.store.saveResultCache(
          spec.tenantId,
          context.idempotencyKey,
          quarantinedResult
        );
        return quarantinedResult;
      }

      const hookWallMs = Number((performance.now() - hookStart).toFixed(3));
      const quotaCheckStart = performance.now();
      cumulativeCpuMs += Math.max(metrics.cpuMs, hookWallMs);
      const cpuExceeded = cumulativeCpuMs > spec.quotaLimits.maxCpuMs;
      const memoryExceeded = metrics.memoryMb > spec.quotaLimits.maxMemoryMb;
      const quotaCheckMs = Number(
        (performance.now() - quotaCheckStart).toFixed(3)
      );
      if (quotaCheckMs > maxQuotaCheckMs) {
        maxQuotaCheckMs = quotaCheckMs;
      }

      if (cpuExceeded || memoryExceeded) {
        const quotaEntry: IsolateLifecycleTraceEntry = {
          hook,
          durationMs: hookWallMs,
          quotaCheckMs,
          memoryMb: metrics.memoryMb,
          status: "quota-exceeded",
        };
        lifecycleTrace.push(quotaEntry);
        if (context.onLifecycleEvent !== undefined) {
          context.onLifecycleEvent(quotaEntry);
        }

        const reason = cpuExceeded
          ? `CPU quota exceeded on hook '${hook}': ${cumulativeCpuMs.toFixed(2)}ms > ${spec.quotaLimits.maxCpuMs}ms`
          : `Memory quota exceeded on hook '${hook}': ${metrics.memoryMb.toFixed(2)}MB > ${spec.quotaLimits.maxMemoryMb}MB`;

        this.quarantinedIsolates.set(isolateId, reason);
        this.persistStateTransition({
          id: recordId,
          tenantId: spec.tenantId,
          idempotencyKey: context.idempotencyKey,
          status: "FAILED",
          payload: {
            isolateId,
            hook,
            reason,
            cumulativeCpuMs,
            memoryMb: metrics.memoryMb,
            quotaCheckMs,
          },
          previousChecksum: readyRecord.audit_checksum,
          createdAt,
        });

        throw new ExporterDomainError(
          EXPORTER_ERROR_CODES.QUOTA_EXCEEDED,
          reason,
          429,
          false,
          {
            hook,
            cumulativeCpuMs,
            maxCpuMs: spec.quotaLimits.maxCpuMs,
            memoryMb: metrics.memoryMb,
            maxMemoryMb: spec.quotaLimits.maxMemoryMb,
            quotaCheckMs,
          }
        );
      }

      const okEntry: IsolateLifecycleTraceEntry = {
        hook,
        durationMs: hookWallMs,
        quotaCheckMs,
        memoryMb: metrics.memoryMb,
        status: "ok",
      };
      lifecycleTrace.push(okEntry);
      if (context.onLifecycleEvent !== undefined) {
        context.onLifecycleEvent(okEntry);
      }
    }

    const manifest = buildDeterministicExportManifest(spec, projected, false);
    const exportedRecord = this.persistStateTransition({
      id: recordId,
      tenantId: spec.tenantId,
      idempotencyKey: context.idempotencyKey,
      status: "EXPORTED",
      payload: {
        isolateId,
        projectId: spec.projectId,
        componentName: spec.componentName,
        customElementTag: spec.customElementTag,
        abiVersion: spec.abiLens.abiVersion,
        contentHash: manifest.contentHash,
        bundleBytes: manifest.bundleBytes,
      },
      previousChecksum: readyRecord.audit_checksum,
      createdAt,
    });

    const result: EmbeddableExportResult = {
      record: exportedRecord,
      manifest,
      lifecycleTrace,
      coldStartMs,
      maxQuotaCheckMs,
      quarantined: false,
      degraded: false,
      idempotentReplay: false,
      traceId: context.traceId,
      correlationId: context.correlationId,
    };

    this.store.saveResultCache(spec.tenantId, context.idempotencyKey, result);
    return result;
  }
}

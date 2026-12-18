import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  F07_CIRCUIT_BREAKER_DEFAULTS,
  F07_ERROR_CODES,
  F07_RECORD_STATUS,
  THEME_MODES,
} from "./multi_brand_theme_switcher_schema";
import type {
  BrandThemeLayer,
  F07ErrorCode,
  F07RecordStatus,
  PersistedF07StateRecord,
  ResolvedBrandTheme,
  ThemeMode,
  ThemeSwitchTrigger,
} from "./multi_brand_theme_switcher_schema";

export const CIRCUIT_STATE = {
  CLOSED: "CLOSED",
  OPEN: "OPEN",
  HALF_OPEN: "HALF_OPEN",
} as const;

export type CircuitState = (typeof CIRCUIT_STATE)[keyof typeof CIRCUIT_STATE];

export interface CircuitBreakerSnapshot {
  readonly targetId: string;
  readonly state: CircuitState;
  readonly consecutiveFailures: number;
  readonly openedAtMs: number | null;
  readonly nextRetryAtMs: number | null;
}

export interface CircuitBreakerConfig {
  readonly failureThreshold: number;
  readonly resetTimeoutMs: number;
}

interface InternalCircuitEntry {
  state: CircuitState;
  consecutiveFailures: number;
  openedAtMs: number | null;
}

export class PerTargetCircuitBreakerRegistry {
  private readonly breakers = new Map<string, InternalCircuitEntry>();
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly nowMs: () => number;

  constructor(
    config: Partial<CircuitBreakerConfig> = {},
    nowMs: () => number = () => Date.now()
  ) {
    this.failureThreshold =
      config.failureThreshold ?? F07_CIRCUIT_BREAKER_DEFAULTS.failureThreshold;
    this.resetTimeoutMs =
      config.resetTimeoutMs ?? F07_CIRCUIT_BREAKER_DEFAULTS.resetTimeoutMs;
    this.nowMs = nowMs;
  }

  private getOrCreate(targetId: string): InternalCircuitEntry {
    const existing = this.breakers.get(targetId);
    if (existing !== undefined) {
      return existing;
    }
    const created: InternalCircuitEntry = {
      state: CIRCUIT_STATE.CLOSED,
      consecutiveFailures: 0,
      openedAtMs: null,
    };
    this.breakers.set(targetId, created);
    return created;
  }

  public canExecute(targetId: string): boolean {
    const entry = this.getOrCreate(targetId);
    if (entry.state === CIRCUIT_STATE.CLOSED) {
      return true;
    }
    if (entry.state === CIRCUIT_STATE.OPEN && entry.openedAtMs !== null) {
      const elapsed = this.nowMs() - entry.openedAtMs;
      if (elapsed >= this.resetTimeoutMs) {
        entry.state = CIRCUIT_STATE.HALF_OPEN;
        return true;
      }
      return false;
    }
    return entry.state === CIRCUIT_STATE.HALF_OPEN;
  }

  public recordSuccess(targetId: string): void {
    const entry = this.getOrCreate(targetId);
    entry.state = CIRCUIT_STATE.CLOSED;
    entry.consecutiveFailures = 0;
    entry.openedAtMs = null;
  }

  public recordFailure(targetId: string): CircuitBreakerSnapshot {
    const entry = this.getOrCreate(targetId);
    entry.consecutiveFailures += 1;
    if (
      entry.state === CIRCUIT_STATE.HALF_OPEN ||
      entry.consecutiveFailures >= this.failureThreshold
    ) {
      entry.state = CIRCUIT_STATE.OPEN;
      entry.openedAtMs = this.nowMs();
    }
    return this.getSnapshot(targetId);
  }

  public getSnapshot(targetId: string): CircuitBreakerSnapshot {
    const entry = this.getOrCreate(targetId);
    const nextRetryAtMs =
      entry.state === CIRCUIT_STATE.OPEN && entry.openedAtMs !== null
        ? entry.openedAtMs + this.resetTimeoutMs
        : null;
    return {
      targetId,
      state: entry.state,
      consecutiveFailures: entry.consecutiveFailures,
      openedAtMs: entry.openedAtMs,
      nextRetryAtMs,
    };
  }
}

export interface AuditTransition {
  readonly recordId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F07RecordStatus;
  readonly previousChecksum: string;
  readonly checksum: string;
  readonly payloadJson: string;
  readonly timestamp: string;
}

export interface SideEffectLedgerEntry {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly recordId: string;
  readonly targetId: string;
  readonly executionCount: number;
  readonly executedAt: string;
  readonly auditChecksum: string;
}

export interface ThemeDispatchInput {
  readonly trigger: ThemeSwitchTrigger;
  readonly theme: ResolvedBrandTheme;
  readonly recordId: string;
}

export type ThemeDownstreamDispatcher = (
  input: ThemeDispatchInput
) => Promise<void>;

export interface ThemeSwitchExecutionResult {
  readonly record: PersistedF07StateRecord;
  readonly theme: ResolvedBrandTheme;
  readonly replayed: boolean;
  readonly fallbackApplied: boolean;
  readonly fallbackReason?: F07ErrorCode;
  readonly dispatchLagMs: number;
  readonly sideEffectCount: number;
}

export interface MultiBrandThemeServiceOptions {
  readonly circuitBreaker?: PerTargetCircuitBreakerRegistry;
  readonly dispatcher?: ThemeDownstreamDispatcher;
  readonly now?: () => Date;
}

const GENESIS_CHECKSUM = "0".repeat(64);

const DEFAULT_OFFLINE_TOKENS: Readonly<
  Record<ThemeMode, Readonly<Record<string, string>>>
> = {
  [THEME_MODES.LIGHT]: {
    "color.bg.canvas": "#ffffff",
    "color.bg.surface": "#f8fafc",
    "color.fg.primary": "#0f172a",
    "color.fg.muted": "#475569",
    "color.accent.primary": "#2563eb",
    "radius.base": "6px",
  },
  [THEME_MODES.DARK]: {
    "color.bg.canvas": "#0b1120",
    "color.bg.surface": "#111827",
    "color.fg.primary": "#f8fafc",
    "color.fg.muted": "#94a3b8",
    "color.accent.primary": "#60a5fa",
    "radius.base": "6px",
  },
  [THEME_MODES.HIGH_CONTRAST]: {
    "color.bg.canvas": "#000000",
    "color.bg.surface": "#111111",
    "color.fg.primary": "#ffffff",
    "color.fg.muted": "#e5e7eb",
    "color.accent.primary": "#ffff00",
    "radius.base": "4px",
  },
  [THEME_MODES.SYSTEM]: {
    "color.bg.canvas": "#ffffff",
    "color.bg.surface": "#f8fafc",
    "color.fg.primary": "#0f172a",
    "color.fg.muted": "#475569",
    "color.accent.primary": "#2563eb",
    "radius.base": "6px",
  },
};

const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const toCssVarName = (tokenKey: string): string => {
  return `--dtcg-${tokenKey.replace(/[^a-zA-Z0-9-]/g, "-").toLowerCase()}`;
};

const canonicalStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const sortedKeys = Object.keys(record).sort();
  const pairs: string[] = [];
  for (const key of sortedKeys) {
    const val = record[key];
    if (val !== undefined) {
      pairs.push(`${JSON.stringify(key)}:${canonicalStringify(val)}`);
    }
  }
  return `{${pairs.join(",")}}`;
};

export const computeTransitionChecksum = (params: {
  readonly previousChecksum: string;
  readonly recordId: string;
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly status: F07RecordStatus;
  readonly payloadJson: string;
  readonly timestamp: string;
}): string => {
  const preimage = [
    params.previousChecksum,
    params.recordId,
    params.tenantId,
    params.idempotencyKey,
    params.status,
    params.payloadJson,
    params.timestamp,
  ].join("|");
  return sha256Hex(preimage);
};

const resolveInheritanceChain = (
  targetBrandId: string,
  layers: readonly BrandThemeLayer[]
): readonly string[] => {
  const parentByBrand = new Map<string, string>();
  for (const layer of layers) {
    if (
      layer.parentBrandId !== undefined &&
      !parentByBrand.has(layer.brandId)
    ) {
      parentByBrand.set(layer.brandId, layer.parentBrandId);
    }
  }
  const chain: string[] = [];
  const visited = new Set<string>();
  let current: string | undefined = targetBrandId;
  while (current !== undefined && !visited.has(current)) {
    visited.add(current);
    chain.push(current);
    current = parentByBrand.get(current);
  }
  chain.reverse();
  return chain;
};

const formatLayerCssBlock = (
  layerName: string,
  selector: string,
  tokens: Readonly<Record<string, string>>
): string => {
  const keys = Object.keys(tokens).sort();
  if (keys.length === 0) {
    return "";
  }
  const decls = keys
    .map((key) => `    ${toCssVarName(key)}: ${tokens[key]};`)
    .join("\n");
  return `@layer ${layerName} {\n  ${selector} {\n${decls}\n  }\n}`;
};

export const resolveMultiBrandTheme = (
  trigger: ThemeSwitchTrigger,
  options: { readonly fallbackApplied?: boolean } = {}
): ResolvedBrandTheme => {
  const fallbackApplied = options.fallbackApplied ?? false;
  const inheritanceChain = resolveInheritanceChain(
    trigger.brandId,
    trigger.layers
  );
  const chainRank = new Map<string, number>();
  for (let i = 0; i < inheritanceChain.length; i += 1) {
    const brand = inheritanceChain[i];
    if (brand !== undefined) {
      chainRank.set(brand, i);
    }
  }

  const baseTokens: Record<string, string> = {};
  const defaults = DEFAULT_OFFLINE_TOKENS[trigger.mode];
  for (const [k, v] of Object.entries(defaults)) {
    baseTokens[k] = v;
  }

  const brandInheritTokens: Record<string, string> = {};
  const modeTokens: Record<string, string> = {};
  const localeTokens: Record<string, string> = {};
  const overrideTokens: Record<string, string> = {};

  const applicableLayers = trigger.layers
    .filter((layer) => chainRank.has(layer.brandId))
    .slice()
    .sort((a, b) => {
      const rankDiff =
        (chainRank.get(a.brandId) ?? 0) - (chainRank.get(b.brandId) ?? 0);
      if (rankDiff !== 0) {
        return rankDiff;
      }
      return a.layerOrder - b.layerOrder;
    });

  const layersApplied: string[] = ["brand-base"];

  for (const layer of applicableLayers) {
    const matchesLocale =
      layer.locale === undefined || layer.locale === trigger.locale;
    if (!matchesLocale) {
      continue;
    }
    const matchesMode =
      layer.mode === trigger.mode || layer.mode === THEME_MODES.SYSTEM;
    if (!matchesMode) {
      continue;
    }

    const layerTag = `${layer.brandId}:${layer.mode}:${layer.locale ?? "*"}#${String(layer.layerOrder)}`;
    layersApplied.push(layerTag);

    for (const [tokenKey, tokenVal] of Object.entries(layer.tokens)) {
      const strVal = String(tokenVal);
      if (layer.locale !== undefined) {
        localeTokens[tokenKey] = strVal;
      } else if (
        layer.mode === trigger.mode &&
        layer.mode !== THEME_MODES.SYSTEM
      ) {
        modeTokens[tokenKey] = strVal;
      } else {
        brandInheritTokens[tokenKey] = strVal;
      }
    }
  }

  const overrideEntries = Object.entries(trigger.overrideTokens);
  if (overrideEntries.length > 0) {
    layersApplied.push("theme-override");
    for (const [tokenKey, tokenVal] of overrideEntries) {
      overrideTokens[tokenKey] = String(tokenVal);
    }
  }

  const resolvedTokens: Record<string, string> = {};
  const mergeInto = (src: Readonly<Record<string, string>>): void => {
    for (const [k, v] of Object.entries(src)) {
      resolvedTokens[k] = v;
    }
  };
  mergeInto(baseTokens);
  mergeInto(brandInheritTokens);
  mergeInto(modeTokens);
  mergeInto(localeTokens);
  mergeInto(overrideTokens);

  const astTaggerSelector = `:root[data-brand="${trigger.brandId}"][data-mode="${trigger.mode}"][lang="${trigger.locale}"]`;
  const cssBlocks = [
    "@layer brand-base, brand-inherit, theme-mode, theme-locale, theme-override;",
    formatLayerCssBlock("brand-base", astTaggerSelector, baseTokens),
    formatLayerCssBlock("brand-inherit", astTaggerSelector, brandInheritTokens),
    formatLayerCssBlock("theme-mode", astTaggerSelector, modeTokens),
    formatLayerCssBlock("theme-locale", astTaggerSelector, localeTokens),
    formatLayerCssBlock("theme-override", astTaggerSelector, overrideTokens),
  ].filter((block) => block.length > 0);

  const cssCustomProperties = cssBlocks.join("\n");
  const tokenDigest = sha256Hex(canonicalStringify(resolvedTokens));

  return {
    brandId: trigger.brandId,
    mode: trigger.mode,
    locale: trigger.locale,
    inheritanceChain,
    layersApplied,
    resolvedTokens,
    cssCustomProperties,
    dtcgTokenCount: Object.keys(resolvedTokens).length,
    astTaggerSelector,
    tokenDigest,
    fallbackApplied,
  };
};

export const resolveOfflineFallbackTheme = (
  trigger: ThemeSwitchTrigger
): ResolvedBrandTheme => {
  return resolveMultiBrandTheme(trigger, { fallbackApplied: true });
};

const makeTenantIdempotencyKey = (
  tenantId: string,
  idempotencyKey: string
): string => {
  return `${tenantId}::${idempotencyKey}`;
};

export class MultiBrandThemeSwitcherService {
  private readonly recordsById = new Map<string, PersistedF07StateRecord>();
  private readonly recordIdByIdempotency = new Map<string, string>();
  private readonly themeByRecordId = new Map<string, ResolvedBrandTheme>();
  private readonly auditChains = new Map<string, AuditTransition[]>();
  private readonly sideEffectLedger = new Map<string, SideEffectLedgerEntry>();
  private readonly singleFlightLocks = new Map<
    string,
    Promise<ThemeSwitchExecutionResult>
  >();
  private readonly circuitBreaker: PerTargetCircuitBreakerRegistry;
  private readonly dispatcher: ThemeDownstreamDispatcher;
  private readonly now: () => Date;

  constructor(options: MultiBrandThemeServiceOptions = {}) {
    this.circuitBreaker =
      options.circuitBreaker ?? new PerTargetCircuitBreakerRegistry();
    this.dispatcher = options.dispatcher ?? (async () => {});
    this.now = options.now ?? (() => new Date());
  }

  public getCircuitBreakerRegistry(): PerTargetCircuitBreakerRegistry {
    return this.circuitBreaker;
  }

  public getSideEffectCount(tenantId: string, idempotencyKey: string): number {
    const key = makeTenantIdempotencyKey(tenantId, idempotencyKey);
    return this.sideEffectLedger.get(key)?.executionCount ?? 0;
  }

  public getRecordOwnerTenant(recordId: string): string | null {
    const record = this.recordsById.get(recordId);
    return record === undefined ? null : record.tenant_id;
  }

  public getRecordForTenant(
    tenantId: string,
    recordId: string
  ): PersistedF07StateRecord | null {
    const record = this.recordsById.get(recordId);
    if (record === undefined || record.tenant_id !== tenantId) {
      return null;
    }
    return record;
  }

  public listRecordsForTenant(
    tenantId: string
  ): readonly PersistedF07StateRecord[] {
    const result: PersistedF07StateRecord[] = [];
    for (const record of this.recordsById.values()) {
      if (record.tenant_id === tenantId) {
        result.push(record);
      }
    }
    return result;
  }

  public getAuditChain(recordId: string): readonly AuditTransition[] {
    return this.auditChains.get(recordId) ?? [];
  }

  public verifyChecksumChain(recordId: string): boolean {
    const chain = this.auditChains.get(recordId);
    const record = this.recordsById.get(recordId);
    if (chain === undefined || chain.length === 0 || record === undefined) {
      return false;
    }
    let expectedPrev = GENESIS_CHECKSUM;
    for (const transition of chain) {
      if (transition.previousChecksum !== expectedPrev) {
        return false;
      }
      const recomputed = computeTransitionChecksum({
        previousChecksum: transition.previousChecksum,
        recordId: transition.recordId,
        tenantId: transition.tenantId,
        idempotencyKey: transition.idempotencyKey,
        status: transition.status,
        payloadJson: transition.payloadJson,
        timestamp: transition.timestamp,
      });
      if (recomputed !== transition.checksum) {
        return false;
      }
      expectedPrev = transition.checksum;
    }
    return expectedPrev === record.audit_checksum;
  }

  private appendTransition(params: {
    readonly recordId: string;
    readonly tenantId: string;
    readonly idempotencyKey: string;
    readonly status: F07RecordStatus;
    readonly payloadJson: string;
    readonly createdAt: string;
  }): PersistedF07StateRecord {
    const timestamp = this.now().toISOString();
    const chain = this.auditChains.get(params.recordId) ?? [];
    const previousChecksum =
      chain.length > 0
        ? (chain[chain.length - 1]?.checksum ?? GENESIS_CHECKSUM)
        : GENESIS_CHECKSUM;
    const checksum = computeTransitionChecksum({
      previousChecksum,
      recordId: params.recordId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: params.status,
      payloadJson: params.payloadJson,
      timestamp,
    });
    const transition: AuditTransition = {
      recordId: params.recordId,
      tenantId: params.tenantId,
      idempotencyKey: params.idempotencyKey,
      status: params.status,
      previousChecksum,
      checksum,
      payloadJson: params.payloadJson,
      timestamp,
    };
    chain.push(transition);
    this.auditChains.set(params.recordId, chain);

    const record: PersistedF07StateRecord = {
      id: params.recordId,
      tenant_id: params.tenantId,
      idempotency_key: params.idempotencyKey,
      status: params.status,
      payload_json: params.payloadJson,
      audit_checksum: checksum,
      created_at: params.createdAt,
      updated_at: timestamp,
    };
    this.recordsById.set(params.recordId, record);
    return record;
  }

  public async executeSwitch(
    trigger: ThemeSwitchTrigger,
    customDispatch?: ThemeDownstreamDispatcher
  ): Promise<ThemeSwitchExecutionResult> {
    const dedupKey = makeTenantIdempotencyKey(
      trigger.tenantId,
      trigger.idempotencyKey
    );

    const existingRecordId = this.recordIdByIdempotency.get(dedupKey);
    if (existingRecordId !== undefined) {
      const existingRecord = this.recordsById.get(existingRecordId);
      const existingTheme = this.themeByRecordId.get(existingRecordId);
      if (existingRecord !== undefined && existingTheme !== undefined) {
        return {
          record: existingRecord,
          theme: existingTheme,
          replayed: true,
          fallbackApplied: existingTheme.fallbackApplied,
          dispatchLagMs: 0,
          sideEffectCount: this.getSideEffectCount(
            trigger.tenantId,
            trigger.idempotencyKey
          ),
        };
      }
    }

    const inFlight = this.singleFlightLocks.get(dedupKey);
    if (inFlight !== undefined) {
      const awaited = await inFlight;
      return {
        ...awaited,
        replayed: true,
      };
    }

    const executionPromise = this.runDurableExecution(
      trigger,
      dedupKey,
      customDispatch ?? this.dispatcher
    );
    this.singleFlightLocks.set(dedupKey, executionPromise);
    try {
      return await executionPromise;
    } finally {
      this.singleFlightLocks.delete(dedupKey);
    }
  }

  private async runDurableExecution(
    trigger: ThemeSwitchTrigger,
    dedupKey: string,
    dispatchFn: ThemeDownstreamDispatcher
  ): Promise<ThemeSwitchExecutionResult> {
    const startPerf = performance.now();
    const recordId = `f07_${randomUUID()}`;
    const createdAt = this.now().toISOString();

    const queuedPayload = canonicalStringify({
      brandId: trigger.brandId,
      mode: trigger.mode,
      locale: trigger.locale,
      targetId: trigger.targetId,
      scheduledAt: trigger.scheduledAt,
    });

    this.appendTransition({
      recordId,
      tenantId: trigger.tenantId,
      idempotencyKey: trigger.idempotencyKey,
      status: F07_RECORD_STATUS.QUEUED,
      payloadJson: queuedPayload,
      createdAt,
    });

    const resolvedTheme = resolveMultiBrandTheme(trigger, {
      fallbackApplied: false,
    });
    const processingPayload = canonicalStringify({
      brandId: resolvedTheme.brandId,
      mode: resolvedTheme.mode,
      locale: resolvedTheme.locale,
      targetId: trigger.targetId,
      tokenDigest: resolvedTheme.tokenDigest,
      dtcgTokenCount: resolvedTheme.dtcgTokenCount,
    });

    this.appendTransition({
      recordId,
      tenantId: trigger.tenantId,
      idempotencyKey: trigger.idempotencyKey,
      status: F07_RECORD_STATUS.PROCESSING,
      payloadJson: processingPayload,
      createdAt,
    });

    if (!this.circuitBreaker.canExecute(trigger.targetId)) {
      return this.handleDownstreamUnavailable({
        trigger,
        dedupKey,
        recordId,
        createdAt,
        startPerf,
      });
    }

    try {
      const existingLedger = this.sideEffectLedger.get(dedupKey);
      if (existingLedger === undefined) {
        await dispatchFn({
          trigger,
          theme: resolvedTheme,
          recordId,
        });
        this.circuitBreaker.recordSuccess(trigger.targetId);
        const completedPayload = canonicalStringify({
          theme: resolvedTheme,
          targetId: trigger.targetId,
          fallbackApplied: false,
        });
        const completedRecord = this.appendTransition({
          recordId,
          tenantId: trigger.tenantId,
          idempotencyKey: trigger.idempotencyKey,
          status: F07_RECORD_STATUS.COMPLETED,
          payloadJson: completedPayload,
          createdAt,
        });
        this.sideEffectLedger.set(dedupKey, {
          tenantId: trigger.tenantId,
          idempotencyKey: trigger.idempotencyKey,
          recordId,
          targetId: trigger.targetId,
          executionCount: 1,
          executedAt: completedRecord.updated_at,
          auditChecksum: completedRecord.audit_checksum,
        });
        this.recordIdByIdempotency.set(dedupKey, recordId);
        this.themeByRecordId.set(recordId, resolvedTheme);

        return {
          record: completedRecord,
          theme: resolvedTheme,
          replayed: false,
          fallbackApplied: false,
          dispatchLagMs: Math.max(0, performance.now() - startPerf),
          sideEffectCount: 1,
        };
      }

      const existingRecord = this.recordsById.get(existingLedger.recordId);
      const existingTheme = this.themeByRecordId.get(existingLedger.recordId);
      if (existingRecord !== undefined && existingTheme !== undefined) {
        return {
          record: existingRecord,
          theme: existingTheme,
          replayed: true,
          fallbackApplied: existingTheme.fallbackApplied,
          dispatchLagMs: Math.max(0, performance.now() - startPerf),
          sideEffectCount: existingLedger.executionCount,
        };
      }

      throw new Error("Side-effect ledger state mismatch.");
    } catch {
      this.circuitBreaker.recordFailure(trigger.targetId);
      return this.handleDownstreamUnavailable({
        trigger,
        dedupKey,
        recordId,
        createdAt,
        startPerf,
      });
    }
  }

  private handleDownstreamUnavailable(params: {
    readonly trigger: ThemeSwitchTrigger;
    readonly dedupKey: string;
    readonly recordId: string;
    readonly createdAt: string;
    readonly startPerf: number;
  }): ThemeSwitchExecutionResult {
    const { trigger, dedupKey, recordId, createdAt, startPerf } = params;
    if (!trigger.allowOfflineFallback) {
      const failedPayload = canonicalStringify({
        targetId: trigger.targetId,
        errorCode: F07_ERROR_CODES.PROVIDER_UNAVAILABLE,
      });
      const failedRecord = this.appendTransition({
        recordId,
        tenantId: trigger.tenantId,
        idempotencyKey: trigger.idempotencyKey,
        status: F07_RECORD_STATUS.FAILED,
        payloadJson: failedPayload,
        createdAt,
      });
      const fallbackTheme = resolveOfflineFallbackTheme(trigger);
      return {
        record: failedRecord,
        theme: fallbackTheme,
        replayed: false,
        fallbackApplied: false,
        fallbackReason: F07_ERROR_CODES.PROVIDER_UNAVAILABLE,
        dispatchLagMs: Math.max(0, performance.now() - startPerf),
        sideEffectCount: 0,
      };
    }

    const fallbackTheme = resolveOfflineFallbackTheme(trigger);
    const fallbackPayload = canonicalStringify({
      theme: fallbackTheme,
      targetId: trigger.targetId,
      fallbackApplied: true,
      fallbackReason: F07_ERROR_CODES.PROVIDER_UNAVAILABLE,
    });
    const fallbackRecord = this.appendTransition({
      recordId,
      tenantId: trigger.tenantId,
      idempotencyKey: trigger.idempotencyKey,
      status: F07_RECORD_STATUS.FALLBACK,
      payloadJson: fallbackPayload,
      createdAt,
    });
    this.recordIdByIdempotency.set(dedupKey, recordId);
    this.themeByRecordId.set(recordId, fallbackTheme);

    return {
      record: fallbackRecord,
      theme: fallbackTheme,
      replayed: false,
      fallbackApplied: true,
      fallbackReason: F07_ERROR_CODES.PROVIDER_UNAVAILABLE,
      dispatchLagMs: Math.max(0, performance.now() - startPerf),
      sideEffectCount: 0,
    };
  }
}

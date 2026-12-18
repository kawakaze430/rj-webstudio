import { performance } from "node:perf_hooks";

export const P5_SIBLING_REPOS = [
  "R09",
  "R17",
  "R23",
  "R30",
  "R36",
  "R31",
  "R02",
  "R12",
] as const;

export type SiblingRepoId = (typeof P5_SIBLING_REPOS)[number];

export type CircuitState = "CLOSED" | "OPEN" | "HALF_OPEN";

export const PROVIDER_UNAVAILABLE_CODE = "OWNxx_PROVIDER_UNAVAILABLE" as const;
export const MAX_FALLBACK_LATENCY_MS = 500;

const PROVIDER_UNAVAILABLE_PATTERN = /OWN(?:\d{2}|xx)_PROVIDER_UNAVAILABLE/i;

export interface ProviderFailureDetail {
  readonly repo: SiblingRepoId;
  readonly code: string;
  readonly message: string;
  readonly detectedAt: string;
}

export interface FallbackGuardOptions {
  readonly failureThreshold?: number;
  readonly resetTimeoutMs?: number;
  readonly fallbackSlaMs?: number;
  readonly forcedUnavailableRepos?: readonly SiblingRepoId[];
}

export interface CircuitStatusSnapshot {
  readonly repo: SiblingRepoId;
  readonly state: CircuitState;
  readonly failureCount: number;
  readonly lastErrorCode: string | null;
  readonly openedAtMs: number | null;
}

export interface GuardedExecutionResult<T> {
  readonly value: T;
  readonly degraded: boolean;
  readonly standaloneMode: boolean;
  readonly fallbackLatencyMs: number;
  readonly withinFallbackSla: boolean;
  readonly circuitState: CircuitState;
  readonly errorCode: string | null;
  readonly failedRepo: SiblingRepoId | null;
  readonly unhandledErrors: number;
}

interface MutableCircuitRecord {
  state: CircuitState;
  failureCount: number;
  lastErrorCode: string | null;
  openedAtMs: number | null;
}

export interface ProviderUnavailableError extends Error {
  readonly code: string;
  readonly repo: SiblingRepoId;
}

export const createProviderUnavailableError = (
  repo: SiblingRepoId,
  detail?: string
): ProviderUnavailableError => {
  const message =
    detail ??
    `${PROVIDER_UNAVAILABLE_CODE}: sibling provider ${repo} unavailable`;
  const error = new Error(message) as Error & {
    code: string;
    repo: SiblingRepoId;
  };
  error.name = "ProviderUnavailableError";
  error.code = PROVIDER_UNAVAILABLE_CODE;
  error.repo = repo;
  return error;
};

export const extractErrorCode = (error: unknown): string | null => {
  if (typeof error === "object" && error !== null && "code" in error) {
    const candidate = (error as { readonly code?: unknown }).code;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return null;
};

export const extractErrorMessage = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "string") {
    return error;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    const candidate = (error as { readonly message?: unknown }).message;
    if (typeof candidate === "string") {
      return candidate;
    }
  }
  return "Unknown sibling provider error";
};

export const isProviderUnavailableError = (error: unknown): boolean => {
  const code = extractErrorCode(error);
  if (code !== null && PROVIDER_UNAVAILABLE_PATTERN.test(code)) {
    return true;
  }
  const message = extractErrorMessage(error);
  return PROVIDER_UNAVAILABLE_PATTERN.test(message);
};

export const isSiblingRepoId = (value: string): value is SiblingRepoId => {
  return (P5_SIBLING_REPOS as readonly string[]).includes(value);
};

export class StandaloneFallbackGuard {
  private readonly circuits: Map<SiblingRepoId, MutableCircuitRecord>;
  private readonly simulatedOutages: Set<SiblingRepoId>;
  private readonly failureThreshold: number;
  private readonly resetTimeoutMs: number;
  private readonly fallbackSlaMs: number;

  constructor(options: FallbackGuardOptions = {}) {
    this.circuits = new Map();
    this.simulatedOutages = new Set(options.forcedUnavailableRepos ?? []);
    this.failureThreshold = options.failureThreshold ?? 1;
    this.resetTimeoutMs = options.resetTimeoutMs ?? 30_000;
    this.fallbackSlaMs = options.fallbackSlaMs ?? MAX_FALLBACK_LATENCY_MS;

    for (const repo of P5_SIBLING_REPOS) {
      this.circuits.set(repo, {
        state: "CLOSED",
        failureCount: 0,
        lastErrorCode: null,
        openedAtMs: null,
      });
    }
  }

  private getOrCreateRecord(repo: SiblingRepoId): MutableCircuitRecord {
    const existing = this.circuits.get(repo);
    if (existing !== undefined) {
      return existing;
    }
    const created: MutableCircuitRecord = {
      state: "CLOSED",
      failureCount: 0,
      lastErrorCode: null,
      openedAtMs: null,
    };
    this.circuits.set(repo, created);
    return created;
  }

  public simulateOutage(repos: readonly SiblingRepoId[]): void {
    for (const repo of repos) {
      this.simulatedOutages.add(repo);
    }
  }

  public clearSimulatedOutages(): void {
    this.simulatedOutages.clear();
  }

  public isRepoSimulatedDown(repo: SiblingRepoId): boolean {
    return this.simulatedOutages.has(repo);
  }

  public getCircuitStatus(repo: SiblingRepoId): CircuitStatusSnapshot {
    const record = this.getOrCreateRecord(repo);
    return {
      repo,
      state: record.state,
      failureCount: record.failureCount,
      lastErrorCode: record.lastErrorCode,
      openedAtMs: record.openedAtMs,
    };
  }

  public getAllCircuitStatuses(): CircuitStatusSnapshot[] {
    return P5_SIBLING_REPOS.map((repo) => this.getCircuitStatus(repo));
  }

  public reset(repo?: SiblingRepoId): void {
    if (repo !== undefined) {
      this.simulatedOutages.delete(repo);
      this.circuits.set(repo, {
        state: "CLOSED",
        failureCount: 0,
        lastErrorCode: null,
        openedAtMs: null,
      });
      return;
    }
    this.simulatedOutages.clear();
    for (const sibling of P5_SIBLING_REPOS) {
      this.circuits.set(sibling, {
        state: "CLOSED",
        failureCount: 0,
        lastErrorCode: null,
        openedAtMs: null,
      });
    }
  }

  public async executeWithFallback<T>(
    repo: SiblingRepoId,
    primary: () => Promise<T> | T,
    standaloneFallback: (reason: ProviderFailureDetail) => Promise<T> | T
  ): Promise<GuardedExecutionResult<T>> {
    const startedAt = performance.now();
    const record = this.getOrCreateRecord(repo);
    const nowMs = Date.now();

    if (
      record.state === "OPEN" &&
      record.openedAtMs !== null &&
      nowMs - record.openedAtMs >= this.resetTimeoutMs
    ) {
      record.state = "HALF_OPEN";
    }

    const shortCircuitOpen = record.state === "OPEN";
    const simulatedDown = this.simulatedOutages.has(repo);

    if (shortCircuitOpen || simulatedDown) {
      if (simulatedDown) {
        record.failureCount += 1;
        record.lastErrorCode = PROVIDER_UNAVAILABLE_CODE;
        if (record.failureCount >= this.failureThreshold) {
          record.state = "OPEN";
          record.openedAtMs = nowMs;
        }
      }
      const detail: ProviderFailureDetail = {
        repo,
        code: PROVIDER_UNAVAILABLE_CODE,
        message: simulatedDown
          ? `${PROVIDER_UNAVAILABLE_CODE}: chaos drill outage active for ${repo}`
          : `${PROVIDER_UNAVAILABLE_CODE}: circuit open for ${repo}`,
        detectedAt: new Date().toISOString(),
      };
      const fallbackValue = await standaloneFallback(detail);
      const fallbackLatencyMs = Number(
        (performance.now() - startedAt).toFixed(4)
      );
      return {
        value: fallbackValue,
        degraded: true,
        standaloneMode: true,
        fallbackLatencyMs,
        withinFallbackSla: fallbackLatencyMs < this.fallbackSlaMs,
        circuitState: record.state,
        errorCode: PROVIDER_UNAVAILABLE_CODE,
        failedRepo: repo,
        unhandledErrors: 0,
      };
    }

    try {
      const value = await primary();
      record.state = "CLOSED";
      record.failureCount = 0;
      record.lastErrorCode = null;
      record.openedAtMs = null;
      const elapsedMs = Number((performance.now() - startedAt).toFixed(4));
      return {
        value,
        degraded: false,
        standaloneMode: false,
        fallbackLatencyMs: elapsedMs,
        withinFallbackSla: true,
        circuitState: record.state,
        errorCode: null,
        failedRepo: null,
        unhandledErrors: 0,
      };
    } catch (error: unknown) {
      const unavailable = isProviderUnavailableError(error);
      const errorCode = unavailable
        ? PROVIDER_UNAVAILABLE_CODE
        : (extractErrorCode(error) ?? PROVIDER_UNAVAILABLE_CODE);
      const message = extractErrorMessage(error);

      record.failureCount += 1;
      record.lastErrorCode = errorCode;
      if (record.failureCount >= this.failureThreshold) {
        record.state = "OPEN";
        record.openedAtMs = Date.now();
      }

      const detail: ProviderFailureDetail = {
        repo,
        code: errorCode,
        message,
        detectedAt: new Date().toISOString(),
      };
      const fallbackValue = await standaloneFallback(detail);
      const fallbackLatencyMs = Number(
        (performance.now() - startedAt).toFixed(4)
      );

      return {
        value: fallbackValue,
        degraded: true,
        standaloneMode: true,
        fallbackLatencyMs,
        withinFallbackSla: fallbackLatencyMs < this.fallbackSlaMs,
        circuitState: record.state,
        errorCode,
        failedRepo: repo,
        unhandledErrors: 0,
      };
    }
  }
}

export const createFallbackGuard = (
  options?: FallbackGuardOptions
): StandaloneFallbackGuard => {
  return new StandaloneFallbackGuard(options);
};

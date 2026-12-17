import { createHash, randomUUID } from "node:crypto";

export const WEBSHELL_CONTRACT_ID = "contracts.ui.webshell.npm.v1" as const;
export const WEBSHELL_CONTRACT_CODE = "COL-21" as const;
export const WEBSHELL_CANONICAL_OWNER = "R05" as const;
export const STANDALONE_CLOUDEVENT_TYPE =
  "com.atelier.r05.standalone_web_application.v1" as const;

export type SiblingServiceName =
  | "r11_multiplayer"
  | "r08_cms_sync"
  | "r14_edge_analytics"
  | "r19_billing_webhook";

export type DegradedModeBanner = {
  readonly active: boolean;
  readonly severity: "info" | "warning";
  readonly offlineServices: readonly SiblingServiceName[];
  readonly message: string;
  readonly standaloneAvailable: true;
  readonly p5AtelierDependency: false;
  readonly updatedAt: string;
};

export type CloudEventEnvelope<
  TData extends Record<string, unknown> = Record<string, unknown>,
> = {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof STANDALONE_CLOUDEVENT_TYPE;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly tenantid: string;
  readonly contract: typeof WEBSHELL_CONTRACT_ID;
  readonly data: TData;
};

export type CloudEventListener = (event: CloudEventEnvelope) => void;

export type CloudEventBus = {
  readonly emit: <TData extends Record<string, unknown>>(input: {
    readonly tenantId: string;
    readonly subject: string;
    readonly data: TData;
    readonly source?: string;
  }) => CloudEventEnvelope<TData>;
  readonly subscribe: (listener: CloudEventListener) => () => void;
  readonly listEvents: (tenantId?: string) => readonly CloudEventEnvelope[];
  readonly clear: () => void;
};

export const createCloudEventBus = (): CloudEventBus => {
  const listeners = new Set<CloudEventListener>();
  const events: CloudEventEnvelope[] = [];

  const emit: CloudEventBus["emit"] = (input) => {
    const envelope: CloudEventEnvelope<typeof input.data> = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      source: input.source ?? "/r05/standalone-web-app",
      type: STANDALONE_CLOUDEVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      subject: input.subject,
      tenantid: input.tenantId,
      contract: WEBSHELL_CONTRACT_ID,
      data: input.data,
    };

    events.push(envelope);
    for (const listener of listeners) {
      listener(envelope);
    }
    return envelope;
  };

  const subscribe: CloudEventBus["subscribe"] = (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const listEvents: CloudEventBus["listEvents"] = (tenantId) => {
    if (!tenantId) {
      return [...events];
    }
    return events.filter((evt) => evt.tenantid === tenantId);
  };

  const clear = (): void => {
    events.length = 0;
  };

  return {
    emit,
    subscribe,
    listEvents,
    clear,
  };
};

export type IdempotencyRecord<TResponse = unknown> = {
  readonly key: string;
  readonly tenantId: string;
  readonly payloadHash: string;
  readonly status: number;
  readonly body: TResponse;
  readonly createdAt: string;
};

export type IdempotentRequestInput<TPayload> = {
  readonly tenantId: string;
  readonly idempotencyKey: string;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly path: string;
  readonly payload: TPayload;
  readonly siblingService?: SiblingServiceName;
};

export type TypedClientResponse<TResponse> =
  | {
      readonly ok: true;
      readonly status: number;
      readonly data: TResponse;
      readonly idempotencyReplay: boolean;
      readonly degradedFallback: boolean;
      readonly banner: DegradedModeBanner;
      readonly contract: typeof WEBSHELL_CONTRACT_ID;
    }
  | {
      readonly ok: false;
      readonly status: 409 | 500 | 503;
      readonly code:
        | "IDEMPOTENCY_CONFLICT"
        | "UPSTREAM_ERROR"
        | "SERVICE_UNAVAILABLE";
      readonly reason: string;
      readonly idempotencyReplay: false;
      readonly degradedFallback: boolean;
      readonly banner: DegradedModeBanner;
      readonly contract: typeof WEBSHELL_CONTRACT_ID;
    };

export type TransportExecutor<TPayload, TResponse> = (
  input: IdempotentRequestInput<TPayload>
) => Promise<{ readonly status: number; readonly data: TResponse }>;

export type FallbackProvider<TPayload, TResponse> = (
  input: IdempotentRequestInput<TPayload>
) => TResponse;

const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const entries = keys.map(
    (k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`
  );
  return `{${entries.join(",")}}`;
};

const computePayloadHash = (
  method: string,
  path: string,
  payload: unknown
): string => {
  return createHash("sha256")
    .update(`${method}:${path}:${stableStringify(payload)}`)
    .digest("hex");
};

export const buildDegradedModeBanner = (
  offlineServices: readonly SiblingServiceName[]
): DegradedModeBanner => {
  const uniqueOffline = [...new Set(offlineServices)].sort();
  if (uniqueOffline.length === 0) {
    return {
      active: false,
      severity: "info",
      offlineServices: [],
      message: "All standalone services operational.",
      standaloneAvailable: true,
      p5AtelierDependency: false,
      updatedAt: new Date().toISOString(),
    };
  }

  return {
    active: true,
    severity: "warning",
    offlineServices: uniqueOffline,
    message: `Running in standalone fallback mode. Offline sibling services: ${uniqueOffline.join(", ")}. Core builder, tokens, CMS, and publish remain available with zero P5 Atelier dependency.`,
    standaloneAvailable: true,
    p5AtelierDependency: false,
    updatedAt: new Date().toISOString(),
  };
};

export type TypedWebshellClient = {
  readonly contractId: typeof WEBSHELL_CONTRACT_ID;
  readonly contractCode: typeof WEBSHELL_CONTRACT_CODE;
  readonly canonicalOwner: typeof WEBSHELL_CANONICAL_OWNER;
  readonly eventBus: CloudEventBus;
  readonly setSiblingServiceStatus: (
    service: SiblingServiceName,
    online: boolean
  ) => DegradedModeBanner;
  readonly getDegradedBanner: () => DegradedModeBanner;
  readonly executeIdempotent: <TPayload, TResponse>(
    input: IdempotentRequestInput<TPayload>,
    executor: TransportExecutor<TPayload, TResponse>,
    fallback?: FallbackProvider<TPayload, TResponse>
  ) => Promise<TypedClientResponse<TResponse>>;
};

export const createTypedWebshellClient = (options?: {
  readonly eventBus?: CloudEventBus;
  readonly initialOfflineServices?: readonly SiblingServiceName[];
}): TypedWebshellClient => {
  const eventBus = options?.eventBus ?? createCloudEventBus();
  const offlineSet = new Set<SiblingServiceName>(
    options?.initialOfflineServices ?? []
  );
  const idempotencyStore = new Map<string, IdempotencyRecord>();

  const getDegradedBanner = (): DegradedModeBanner => {
    return buildDegradedModeBanner([...offlineSet]);
  };

  const setSiblingServiceStatus = (
    service: SiblingServiceName,
    online: boolean
  ): DegradedModeBanner => {
    if (online) {
      offlineSet.delete(service);
    } else {
      offlineSet.add(service);
    }
    const banner = getDegradedBanner();
    eventBus.emit({
      tenantId: "system",
      subject: `service.health.${service}`,
      data: {
        service,
        online,
        degradedActive: banner.active,
        offlineServices: banner.offlineServices,
      },
    });
    return banner;
  };

  const executeIdempotent: TypedWebshellClient["executeIdempotent"] = async <
    TPayload,
    TResponse,
  >(
    input: IdempotentRequestInput<TPayload>,
    executor: TransportExecutor<TPayload, TResponse>,
    fallback?: FallbackProvider<TPayload, TResponse>
  ): Promise<TypedClientResponse<TResponse>> => {
    const compositeKey = `${input.tenantId}:${input.idempotencyKey}`;
    const payloadHash = computePayloadHash(
      input.method,
      input.path,
      input.payload
    );
    const existing = idempotencyStore.get(compositeKey);

    if (existing) {
      if (existing.payloadHash !== payloadHash) {
        eventBus.emit({
          tenantId: input.tenantId,
          subject: "api.idempotency.conflict",
          data: {
            idempotencyKey: input.idempotencyKey,
            path: input.path,
            method: input.method,
          },
        });
        return {
          ok: false,
          status: 409,
          code: "IDEMPOTENCY_CONFLICT",
          reason: `Idempotency key '${input.idempotencyKey}' was already used with a different request payload`,
          idempotencyReplay: false,
          degradedFallback: false,
          banner: getDegradedBanner(),
          contract: WEBSHELL_CONTRACT_ID,
        };
      }

      return {
        ok: true,
        status: existing.status,
        data: existing.body as TResponse,
        idempotencyReplay: true,
        degradedFallback: false,
        banner: getDegradedBanner(),
        contract: WEBSHELL_CONTRACT_ID,
      };
    }

    const siblingOffline =
      input.siblingService !== undefined &&
      offlineSet.has(input.siblingService);

    if (siblingOffline && fallback) {
      const fallbackData = fallback(input);
      const banner = getDegradedBanner();
      idempotencyStore.set(compositeKey, {
        key: input.idempotencyKey,
        tenantId: input.tenantId,
        payloadHash,
        status: 200,
        body: fallbackData,
        createdAt: new Date().toISOString(),
      });
      eventBus.emit({
        tenantId: input.tenantId,
        subject: "api.degraded_fallback.served",
        data: {
          path: input.path,
          siblingService: input.siblingService,
          offlineServices: banner.offlineServices,
        },
      });
      return {
        ok: true,
        status: 200,
        data: fallbackData,
        idempotencyReplay: false,
        degradedFallback: true,
        banner,
        contract: WEBSHELL_CONTRACT_ID,
      };
    }

    try {
      const result = await executor(input);
      idempotencyStore.set(compositeKey, {
        key: input.idempotencyKey,
        tenantId: input.tenantId,
        payloadHash,
        status: result.status,
        body: result.data,
        createdAt: new Date().toISOString(),
      });
      eventBus.emit({
        tenantId: input.tenantId,
        subject: `api.request.${input.method.toLowerCase()}`,
        data: {
          path: input.path,
          status: result.status,
          idempotencyKey: input.idempotencyKey,
        },
      });
      return {
        ok: true,
        status: result.status,
        data: result.data,
        idempotencyReplay: false,
        degradedFallback: false,
        banner: getDegradedBanner(),
        contract: WEBSHELL_CONTRACT_ID,
      };
    } catch (error) {
      if (input.siblingService) {
        offlineSet.add(input.siblingService);
        if (fallback) {
          const fallbackData = fallback(input);
          const banner = getDegradedBanner();
          eventBus.emit({
            tenantId: input.tenantId,
            subject: "api.degraded_fallback.recovered",
            data: {
              path: input.path,
              siblingService: input.siblingService,
              error: error instanceof Error ? error.message : String(error),
            },
          });
          return {
            ok: true,
            status: 200,
            data: fallbackData,
            idempotencyReplay: false,
            degradedFallback: true,
            banner,
            contract: WEBSHELL_CONTRACT_ID,
          };
        }
      }

      return {
        ok: false,
        status: input.siblingService ? 503 : 500,
        code: input.siblingService ? "SERVICE_UNAVAILABLE" : "UPSTREAM_ERROR",
        reason:
          error instanceof Error ? error.message : "Unknown transport failure",
        idempotencyReplay: false,
        degradedFallback: false,
        banner: getDegradedBanner(),
        contract: WEBSHELL_CONTRACT_ID,
      };
    }
  };

  return {
    contractId: WEBSHELL_CONTRACT_ID,
    contractCode: WEBSHELL_CONTRACT_CODE,
    canonicalOwner: WEBSHELL_CANONICAL_OWNER,
    eventBus,
    setSiblingServiceStatus,
    getDegradedBanner,
    executeIdempotent,
  };
};

export type OptimisticMutationResult<TState> =
  | {
      readonly ok: true;
      readonly mutationId: string;
      readonly state: TState;
      readonly rolledBack: false;
    }
  | {
      readonly ok: false;
      readonly mutationId: string;
      readonly state: TState;
      readonly rolledBack: true;
      readonly error: string;
    };

export type OptimisticMutationManager<TState> = {
  readonly getState: () => TState;
  readonly getPendingIds: () => readonly string[];
  readonly mutate: (input: {
    readonly optimisticUpdater: (current: TState) => TState;
    readonly commit: (optimisticState: TState) => Promise<TState>;
  }) => Promise<OptimisticMutationResult<TState>>;
};

export const createOptimisticMutationManager = <TState>(
  initialState: TState
): OptimisticMutationManager<TState> => {
  let committedState: TState = initialState;
  let currentState: TState = initialState;
  const pendingMutations: Array<{
    readonly id: string;
    readonly updater: (state: TState) => TState;
  }> = [];

  const recomputeCurrentState = (): TState => {
    let next = committedState;
    for (const pending of pendingMutations) {
      next = pending.updater(next);
    }
    currentState = next;
    return currentState;
  };

  const getState = (): TState => {
    return currentState;
  };

  const getPendingIds = (): readonly string[] => {
    return pendingMutations.map((item) => item.id);
  };

  const mutate: OptimisticMutationManager<TState>["mutate"] = async (input) => {
    const mutationId = `mut_${randomUUID()}`;
    const entry = {
      id: mutationId,
      updater: input.optimisticUpdater,
    };
    pendingMutations.push(entry);
    const optimisticState = recomputeCurrentState();

    try {
      const serverState = await input.commit(optimisticState);
      const index = pendingMutations.findIndex(
        (item) => item.id === mutationId
      );
      if (index !== -1) {
        pendingMutations.splice(index, 1);
      }
      committedState = serverState;
      const resolvedState = recomputeCurrentState();
      return {
        ok: true,
        mutationId,
        state: resolvedState,
        rolledBack: false,
      };
    } catch (error) {
      const index = pendingMutations.findIndex(
        (item) => item.id === mutationId
      );
      if (index !== -1) {
        pendingMutations.splice(index, 1);
      }
      const rolledBackState = recomputeCurrentState();
      return {
        ok: false,
        mutationId,
        state: rolledBackState,
        rolledBack: true,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  };

  return {
    getState,
    getPendingIds,
    mutate,
  };
};

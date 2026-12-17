import { createHash, randomUUID } from "node:crypto";
import {
  DESKTOP_ADAPTER_TAG,
  DESKTOP_COL_TAG,
  DESKTOP_SHELL_CONTRACT,
  IPC_SCHEME_PREFIX,
} from "./native_bridge";
import {
  createEncryptedOfflineStore,
  importDesignTokens,
  type EncryptedOfflineStore,
  type TokenImportInput,
} from "./offline_store";

export const DESKTOP_SYNC_ENTITY =
  "rj_webstudio_desktop_sync_state_f39" as const;
export const DESKTOP_CLOUDEVENT_TYPE =
  "com.atelier.r05.standalone_desktop_application.v1" as const;
export const DESKTOP_API_ROUTE =
  "/api/v2/rj_webstudio/standalone-desktop-app" as const;

export const DESKTOP_SLA_BUDGETS = {
  maxColdLaunchMs: 1500,
  maxIdleRamMb: 180,
} as const;

export interface PendingSyncOp {
  readonly opId: string;
  readonly recordId: string;
  readonly collection: string;
  readonly fieldPath: string;
  readonly baseSeq: number;
  readonly clientSeq: number;
  readonly baseValue: unknown;
  readonly localValue: unknown;
  readonly opType: "UPSERT" | "DELETE";
  readonly timestamp: string;
}

export interface DesktopSyncStateRecordF39 {
  readonly device_id: string;
  readonly tenant_id: string;
  readonly last_seq: number;
  readonly pending_ops_jsonb: readonly PendingSyncOp[];
  readonly updated_at: string;
}

export interface SyncConflictDiffItem {
  readonly conflictId: string;
  readonly opId: string;
  readonly recordId: string;
  readonly collection: string;
  readonly fieldPath: string;
  readonly baseValue: unknown;
  readonly localValue: unknown;
  readonly remoteValue: unknown;
  readonly localSeq: number;
  readonly remoteSeq: number;
  readonly recommendedResolution: "keep_local" | "keep_remote" | "manual_merge";
  readonly diffLines: readonly string[];
}

export interface ConflictResolutionDecision {
  readonly conflictId: string;
  readonly strategy: "keep_local" | "keep_remote" | "custom";
  readonly customValue?: unknown;
}

export interface DesktopCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: string;
  readonly type: typeof DESKTOP_CLOUDEVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly tenantid: string;
  readonly data: Record<string, unknown>;
}

export interface DesktopSlaVerificationResult {
  readonly passed: boolean;
  readonly coldLaunchMs: number;
  readonly maxColdLaunchMs: number;
  readonly coldLaunchPassed: boolean;
  readonly idleRamMb: number;
  readonly maxIdleRamMb: number;
  readonly idleRamPassed: boolean;
  readonly violations: readonly string[];
}

export interface RebacActorContext {
  readonly actorTenantId: string;
  readonly actorUserId?: string;
  readonly allowedTenantIds?: readonly string[];
}

export interface DeltaSyncRequest {
  readonly device_id: string;
  readonly tenant_id: string;
  readonly last_seq: number;
  readonly pending_ops_jsonb: readonly PendingSyncOp[];
  readonly idempotencyKey?: string;
  readonly airGappedMode?: boolean;
  readonly cloudReachable?: boolean;
}

export interface DeltaSyncOutcome {
  readonly statusCode: 200 | 403 | 409;
  readonly ok: boolean;
  readonly errorCode?: "TENANT_ACCESS_DENIED" | "IDEMPOTENCY_KEY_CONFLICT";
  readonly errorMessage?: string;
  readonly replayed?: boolean;
  readonly degradedFallback?: boolean;
  readonly mode?: "online_synced" | "conflict_detected" | "air_gapped_degraded";
  readonly cloudSignInRequired?: false;
  readonly entity?: typeof DESKTOP_SYNC_ENTITY;
  readonly syncState?: DesktopSyncStateRecordF39;
  readonly appliedOpIds?: readonly string[];
  readonly conflicts?: readonly SyncConflictDiffItem[];
  readonly emittedEvent?: DesktopCloudEvent;
}

interface ServerFieldRecord {
  readonly tenantId: string;
  readonly collection: string;
  readonly recordId: string;
  readonly fieldPath: string;
  readonly seq: number;
  readonly value: unknown;
  readonly updatedAt: string;
}

interface IdempotencyCacheEntry {
  readonly requestHash: string;
  readonly outcome: DeltaSyncOutcome;
  readonly createdAt: string;
}

export interface DeltaSyncWorker {
  readonly assertTenantAccess: (
    actor: RebacActorContext,
    targetTenantId: string,
    deviceId?: string
  ) => {
    readonly allowed: boolean;
    readonly errorCode?: "TENANT_ACCESS_DENIED";
  };
  readonly seedServerRecord: (input: {
    readonly tenantId: string;
    readonly collection: string;
    readonly recordId: string;
    readonly fieldPath: string;
    readonly seq: number;
    readonly value: unknown;
  }) => void;
  readonly getServerFieldValue: (
    tenantId: string,
    collection: string,
    recordId: string,
    fieldPath: string
  ) => { readonly seq: number; readonly value: unknown } | null;
  readonly getSyncState: (
    actor: RebacActorContext,
    tenantId: string,
    deviceId: string
  ) =>
    | { readonly ok: true; readonly state: DesktopSyncStateRecordF39 }
    | {
        readonly ok: false;
        readonly statusCode: 403;
        readonly errorCode: "TENANT_ACCESS_DENIED";
      };
  readonly reconcileDelta: (
    actor: RebacActorContext,
    request: DeltaSyncRequest
  ) => DeltaSyncOutcome;
  readonly resolveConflicts: (
    actor: RebacActorContext,
    input: {
      readonly tenant_id: string;
      readonly device_id: string;
      readonly resolutions: readonly ConflictResolutionDecision[];
    }
  ) => DeltaSyncOutcome;
  readonly verifySlaBudget: (input: {
    readonly tenantId: string;
    readonly deviceId: string;
    readonly coldLaunchMs: number;
    readonly idleRamMb: number;
  }) => {
    readonly sla: DesktopSlaVerificationResult;
    readonly event: DesktopCloudEvent;
  };
  readonly listEmittedCloudEvents: (
    tenantId?: string
  ) => readonly DesktopCloudEvent[];
  readonly getOfflineStore: () => EncryptedOfflineStore;
}

export const verifyDesktopSlaBudget = (input: {
  readonly coldLaunchMs: number;
  readonly idleRamMb: number;
}): DesktopSlaVerificationResult => {
  const coldLaunchPassed =
    input.coldLaunchMs >= 0 &&
    input.coldLaunchMs < DESKTOP_SLA_BUDGETS.maxColdLaunchMs;
  const idleRamPassed =
    input.idleRamMb >= 0 && input.idleRamMb < DESKTOP_SLA_BUDGETS.maxIdleRamMb;
  const violations: string[] = [];

  if (!coldLaunchPassed) {
    violations.push(
      `Cold launch ${input.coldLaunchMs}ms exceeds < ${DESKTOP_SLA_BUDGETS.maxColdLaunchMs}ms budget`
    );
  }
  if (!idleRamPassed) {
    violations.push(
      `Idle RAM ${input.idleRamMb}MB exceeds < ${DESKTOP_SLA_BUDGETS.maxIdleRamMb}MB budget`
    );
  }

  return {
    passed: coldLaunchPassed && idleRamPassed,
    coldLaunchMs: input.coldLaunchMs,
    maxColdLaunchMs: DESKTOP_SLA_BUDGETS.maxColdLaunchMs,
    coldLaunchPassed,
    idleRamMb: input.idleRamMb,
    maxIdleRamMb: DESKTOP_SLA_BUDGETS.maxIdleRamMb,
    idleRamPassed,
    violations,
  };
};

export const measureRuntimeSlaSnapshot = (
  coldLaunchMs: number
): DesktopSlaVerificationResult => {
  const idleRamMb = Number(
    (process.memoryUsage().rss / (1024 * 1024)).toFixed(2)
  );
  return verifyDesktopSlaBudget({ coldLaunchMs, idleRamMb });
};

const computePayloadHash = (payload: unknown): string => {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
};

const valuesEqual = (left: unknown, right: unknown): boolean => {
  return JSON.stringify(left) === JSON.stringify(right);
};

const buildConflictDiffLines = (
  fieldPath: string,
  baseValue: unknown,
  localValue: unknown,
  remoteValue: unknown
): readonly string[] => {
  return [
    `@@ ${fieldPath} @@`,
    ` base:   ${JSON.stringify(baseValue)}`,
    `-remote: ${JSON.stringify(remoteValue)}`,
    `+local:  ${JSON.stringify(localValue)}`,
  ];
};

export const createDeltaSyncWorker = (
  offlineStore?: EncryptedOfflineStore
): DeltaSyncWorker => {
  const store = offlineStore ?? createEncryptedOfflineStore();
  const deviceStates = new Map<string, DesktopSyncStateRecordF39>();
  const deviceTenantOwners = new Map<string, string>();
  const serverFields = new Map<string, ServerFieldRecord>();
  const openConflicts = new Map<string, SyncConflictDiffItem>();
  const idempotencyCache = new Map<string, IdempotencyCacheEntry>();
  const emittedEvents: DesktopCloudEvent[] = [];

  const fieldKey = (
    tenantId: string,
    collection: string,
    recordId: string,
    fieldPath: string
  ): string => {
    return `${tenantId}:${collection}:${recordId}:${fieldPath}`;
  };

  const stateKey = (tenantId: string, deviceId: string): string => {
    return `${tenantId}:${deviceId}`;
  };

  const emitCloudEvent = (
    tenantId: string,
    subject: string,
    data: Record<string, unknown>
  ): DesktopCloudEvent => {
    const event: DesktopCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      source: DESKTOP_API_ROUTE,
      type: DESKTOP_CLOUDEVENT_TYPE,
      subject,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      tenantid: tenantId,
      data,
    };
    emittedEvents.push(event);
    return event;
  };

  const assertTenantAccess = (
    actor: RebacActorContext,
    targetTenantId: string,
    deviceId?: string
  ): {
    readonly allowed: boolean;
    readonly errorCode?: "TENANT_ACCESS_DENIED";
  } => {
    const allowedSet = new Set<string>([
      actor.actorTenantId,
      ...(actor.allowedTenantIds ?? []),
    ]);
    if (!allowedSet.has(targetTenantId)) {
      return { allowed: false, errorCode: "TENANT_ACCESS_DENIED" };
    }
    if (deviceId) {
      const existingOwner = deviceTenantOwners.get(deviceId);
      if (existingOwner && existingOwner !== targetTenantId) {
        return { allowed: false, errorCode: "TENANT_ACCESS_DENIED" };
      }
    }
    return { allowed: true };
  };

  const seedServerRecord = (input: {
    readonly tenantId: string;
    readonly collection: string;
    readonly recordId: string;
    readonly fieldPath: string;
    readonly seq: number;
    readonly value: unknown;
  }): void => {
    const key = fieldKey(
      input.tenantId,
      input.collection,
      input.recordId,
      input.fieldPath
    );
    serverFields.set(key, {
      tenantId: input.tenantId,
      collection: input.collection,
      recordId: input.recordId,
      fieldPath: input.fieldPath,
      seq: input.seq,
      value: input.value,
      updatedAt: new Date().toISOString(),
    });
  };

  const getServerFieldValue = (
    tenantId: string,
    collection: string,
    recordId: string,
    fieldPath: string
  ): { readonly seq: number; readonly value: unknown } | null => {
    const rec = serverFields.get(
      fieldKey(tenantId, collection, recordId, fieldPath)
    );
    if (!rec) {
      return null;
    }
    return { seq: rec.seq, value: rec.value };
  };

  const getSyncState = (
    actor: RebacActorContext,
    tenantId: string,
    deviceId: string
  ):
    | { readonly ok: true; readonly state: DesktopSyncStateRecordF39 }
    | {
        readonly ok: false;
        readonly statusCode: 403;
        readonly errorCode: "TENANT_ACCESS_DENIED";
      } => {
    const auth = assertTenantAccess(actor, tenantId, deviceId);
    if (!auth.allowed) {
      return {
        ok: false,
        statusCode: 403,
        errorCode: "TENANT_ACCESS_DENIED",
      };
    }

    const existing = deviceStates.get(stateKey(tenantId, deviceId));
    if (existing) {
      return { ok: true, state: existing };
    }

    const initial: DesktopSyncStateRecordF39 = {
      device_id: deviceId,
      tenant_id: tenantId,
      last_seq: 0,
      pending_ops_jsonb: [],
      updated_at: new Date().toISOString(),
    };
    return { ok: true, state: initial };
  };

  const reconcileDelta = (
    actor: RebacActorContext,
    request: DeltaSyncRequest
  ): DeltaSyncOutcome => {
    // [SES-1] ReBAC Tenant Isolation & IDOR 403
    const auth = assertTenantAccess(
      actor,
      request.tenant_id,
      request.device_id
    );
    if (!auth.allowed) {
      return {
        statusCode: 403,
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        errorMessage:
          "Cross-tenant access denied for rj_webstudio_desktop_sync_state_f39",
      };
    }

    // Idempotency Replay & 409 Conflict Detection
    const scopedIdemKey = request.idempotencyKey
      ? `${request.tenant_id}:${request.device_id}:${request.idempotencyKey}`
      : null;
    const requestHash = computePayloadHash({
      device_id: request.device_id,
      tenant_id: request.tenant_id,
      last_seq: request.last_seq,
      pending_ops_jsonb: request.pending_ops_jsonb,
      airGappedMode: request.airGappedMode ?? false,
      cloudReachable: request.cloudReachable ?? true,
    });

    if (scopedIdemKey) {
      const cached = idempotencyCache.get(scopedIdemKey);
      if (cached) {
        if (cached.requestHash !== requestHash) {
          return {
            statusCode: 409,
            ok: false,
            errorCode: "IDEMPOTENCY_KEY_CONFLICT",
            errorMessage:
              "Idempotency key reused with a different delta sync payload",
          };
        }
        return {
          ...cached.outcome,
          replayed: true,
        };
      }
    }

    deviceTenantOwners.set(request.device_id, request.tenant_id);
    const existingState = deviceStates.get(
      stateKey(request.tenant_id, request.device_id)
    );
    let currentSeq = Math.max(existingState?.last_seq ?? 0, request.last_seq);

    // [SES-2] Air-gapped / offline degraded fallback
    const isDegraded =
      request.airGappedMode === true || request.cloudReachable === false;
    if (isDegraded) {
      const mergedPending = [
        ...(existingState?.pending_ops_jsonb ?? []),
        ...request.pending_ops_jsonb,
      ];
      const degradedState: DesktopSyncStateRecordF39 = {
        device_id: request.device_id,
        tenant_id: request.tenant_id,
        last_seq: currentSeq,
        pending_ops_jsonb: mergedPending,
        updated_at: new Date().toISOString(),
      };
      deviceStates.set(
        stateKey(request.tenant_id, request.device_id),
        degradedState
      );

      for (const op of request.pending_ops_jsonb) {
        store.putRecord(request.tenant_id, op.collection, op.recordId, {
          fieldPath: op.fieldPath,
          value: op.localValue,
          queuedOffline: true,
        });
      }

      const event = emitCloudEvent(
        request.tenant_id,
        `device/${request.device_id}/air_gapped_degraded`,
        {
          entity: DESKTOP_SYNC_ENTITY,
          device_id: request.device_id,
          mode: "air_gapped_degraded",
          queuedOps: mergedPending.length,
          cloudSignInRequired: false,
        }
      );

      const outcome: DeltaSyncOutcome = {
        statusCode: 200,
        ok: true,
        replayed: false,
        degradedFallback: true,
        mode: "air_gapped_degraded",
        cloudSignInRequired: false,
        entity: DESKTOP_SYNC_ENTITY,
        syncState: degradedState,
        appliedOpIds: [],
        conflicts: [],
        emittedEvent: event,
      };
      if (scopedIdemKey) {
        idempotencyCache.set(scopedIdemKey, {
          requestHash,
          outcome,
          createdAt: new Date().toISOString(),
        });
      }
      return outcome;
    }

    // Deterministic reconciliation sorted by (clientSeq, opId)
    const sortedOps = [...request.pending_ops_jsonb].sort((a, b) => {
      if (a.clientSeq !== b.clientSeq) {
        return a.clientSeq - b.clientSeq;
      }
      return a.opId.localeCompare(b.opId);
    });

    const appliedOpIds: string[] = [];
    const conflicts: SyncConflictDiffItem[] = [];
    const unresolvedPendingOps: PendingSyncOp[] = [];

    for (const op of sortedOps) {
      const key = fieldKey(
        request.tenant_id,
        op.collection,
        op.recordId,
        op.fieldPath
      );
      const serverRec = serverFields.get(key);

      if (
        serverRec &&
        op.baseSeq < serverRec.seq &&
        !valuesEqual(op.localValue, serverRec.value)
      ) {
        const conflictId = createHash("sha256")
          .update(
            `${request.tenant_id}:${request.device_id}:${op.opId}:${serverRec.seq}`
          )
          .digest("hex")
          .slice(0, 16);

        const conflict: SyncConflictDiffItem = {
          conflictId,
          opId: op.opId,
          recordId: op.recordId,
          collection: op.collection,
          fieldPath: op.fieldPath,
          baseValue: op.baseValue,
          localValue: op.localValue,
          remoteValue: serverRec.value,
          localSeq: op.clientSeq,
          remoteSeq: serverRec.seq,
          recommendedResolution: valuesEqual(op.baseValue, serverRec.value)
            ? "keep_local"
            : "manual_merge",
          diffLines: buildConflictDiffLines(
            op.fieldPath,
            op.baseValue,
            op.localValue,
            serverRec.value
          ),
        };
        conflicts.push(conflict);
        openConflicts.set(conflictId, conflict);
        unresolvedPendingOps.push(op);
        continue;
      }

      currentSeq += 1;
      if (op.opType === "DELETE") {
        serverFields.delete(key);
        store.deleteRecord(request.tenant_id, op.collection, op.recordId);
      } else {
        serverFields.set(key, {
          tenantId: request.tenant_id,
          collection: op.collection,
          recordId: op.recordId,
          fieldPath: op.fieldPath,
          seq: currentSeq,
          value: op.localValue,
          updatedAt: new Date().toISOString(),
        });
        store.putRecord(request.tenant_id, op.collection, op.recordId, {
          fieldPath: op.fieldPath,
          value: op.localValue,
          syncedSeq: currentSeq,
        });
      }
      appliedOpIds.push(op.opId);
    }

    const updatedState: DesktopSyncStateRecordF39 = {
      device_id: request.device_id,
      tenant_id: request.tenant_id,
      last_seq: currentSeq,
      pending_ops_jsonb: unresolvedPendingOps,
      updated_at: new Date().toISOString(),
    };
    deviceStates.set(
      stateKey(request.tenant_id, request.device_id),
      updatedState
    );

    const mode = conflicts.length > 0 ? "conflict_detected" : "online_synced";
    const event = emitCloudEvent(
      request.tenant_id,
      `device/${request.device_id}/${mode}`,
      {
        entity: DESKTOP_SYNC_ENTITY,
        device_id: request.device_id,
        last_seq: currentSeq,
        appliedCount: appliedOpIds.length,
        conflictCount: conflicts.length,
        mode,
      }
    );

    const outcome: DeltaSyncOutcome = {
      statusCode: 200,
      ok: true,
      replayed: false,
      degradedFallback: false,
      mode,
      cloudSignInRequired: false,
      entity: DESKTOP_SYNC_ENTITY,
      syncState: updatedState,
      appliedOpIds,
      conflicts,
      emittedEvent: event,
    };

    if (scopedIdemKey) {
      idempotencyCache.set(scopedIdemKey, {
        requestHash,
        outcome,
        createdAt: new Date().toISOString(),
      });
    }

    return outcome;
  };

  const resolveConflicts = (
    actor: RebacActorContext,
    input: {
      readonly tenant_id: string;
      readonly device_id: string;
      readonly resolutions: readonly ConflictResolutionDecision[];
    }
  ): DeltaSyncOutcome => {
    const auth = assertTenantAccess(actor, input.tenant_id, input.device_id);
    if (!auth.allowed) {
      return {
        statusCode: 403,
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        errorMessage: "Cross-tenant conflict resolution denied",
      };
    }

    const existingState = deviceStates.get(
      stateKey(input.tenant_id, input.device_id)
    );
    let currentSeq = existingState?.last_seq ?? 0;
    const resolvedOpIds = new Set<string>();
    const appliedOpIds: string[] = [];

    for (const decision of input.resolutions) {
      const conflict = openConflicts.get(decision.conflictId);
      if (!conflict) {
        continue;
      }
      currentSeq += 1;
      const chosenValue =
        decision.strategy === "keep_local"
          ? conflict.localValue
          : decision.strategy === "keep_remote"
            ? conflict.remoteValue
            : decision.customValue;

      const key = fieldKey(
        input.tenant_id,
        conflict.collection,
        conflict.recordId,
        conflict.fieldPath
      );
      serverFields.set(key, {
        tenantId: input.tenant_id,
        collection: conflict.collection,
        recordId: conflict.recordId,
        fieldPath: conflict.fieldPath,
        seq: currentSeq,
        value: chosenValue,
        updatedAt: new Date().toISOString(),
      });
      store.putRecord(input.tenant_id, conflict.collection, conflict.recordId, {
        fieldPath: conflict.fieldPath,
        value: chosenValue,
        syncedSeq: currentSeq,
      });

      openConflicts.delete(decision.conflictId);
      resolvedOpIds.add(conflict.opId);
      appliedOpIds.push(conflict.opId);
    }

    const remainingPending = (existingState?.pending_ops_jsonb ?? []).filter(
      (op) => !resolvedOpIds.has(op.opId)
    );
    const updatedState: DesktopSyncStateRecordF39 = {
      device_id: input.device_id,
      tenant_id: input.tenant_id,
      last_seq: currentSeq,
      pending_ops_jsonb: remainingPending,
      updated_at: new Date().toISOString(),
    };
    deviceStates.set(stateKey(input.tenant_id, input.device_id), updatedState);

    const event = emitCloudEvent(
      input.tenant_id,
      `device/${input.device_id}/conflicts_resolved`,
      {
        entity: DESKTOP_SYNC_ENTITY,
        device_id: input.device_id,
        last_seq: currentSeq,
        resolvedCount: appliedOpIds.length,
        remainingPending: remainingPending.length,
      }
    );

    return {
      statusCode: 200,
      ok: true,
      replayed: false,
      degradedFallback: false,
      mode: "online_synced",
      cloudSignInRequired: false,
      entity: DESKTOP_SYNC_ENTITY,
      syncState: updatedState,
      appliedOpIds,
      conflicts: [],
      emittedEvent: event,
    };
  };

  const verifySlaBudget = (input: {
    readonly tenantId: string;
    readonly deviceId: string;
    readonly coldLaunchMs: number;
    readonly idleRamMb: number;
  }): {
    readonly sla: DesktopSlaVerificationResult;
    readonly event: DesktopCloudEvent;
  } => {
    const sla = verifyDesktopSlaBudget({
      coldLaunchMs: input.coldLaunchMs,
      idleRamMb: input.idleRamMb,
    });
    const event = emitCloudEvent(
      input.tenantId,
      `device/${input.deviceId}/sla_budget_check`,
      {
        entity: DESKTOP_SYNC_ENTITY,
        device_id: input.deviceId,
        passed: sla.passed,
        coldLaunchMs: sla.coldLaunchMs,
        idleRamMb: sla.idleRamMb,
        violations: sla.violations,
      }
    );
    return { sla, event };
  };

  const listEmittedCloudEvents = (
    tenantId?: string
  ): readonly DesktopCloudEvent[] => {
    if (!tenantId) {
      return [...emittedEvents];
    }
    return emittedEvents.filter((evt) => evt.tenantid === tenantId);
  };

  const getOfflineStore = (): EncryptedOfflineStore => {
    return store;
  };

  return {
    assertTenantAccess,
    seedServerRecord,
    getServerFieldValue,
    getSyncState,
    reconcileDelta,
    resolveConflicts,
    verifySlaBudget,
    listEmittedCloudEvents,
    getOfflineStore,
  };
};

const defaultWorker = createDeltaSyncWorker();

export const getDefaultDeltaSyncWorker = (): DeltaSyncWorker => {
  return defaultWorker;
};

const jsonResponse = (body: unknown, status = 200): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-desktop-contract": DESKTOP_SHELL_CONTRACT,
    },
  });
};

const extractActorFromRequest = (request: Request): RebacActorContext => {
  const actorTenantId =
    request.headers.get("x-actor-tenant-id") ??
    request.headers.get("x-tenant-id") ??
    "";
  const actorUserId = request.headers.get("x-actor-user-id") ?? undefined;
  return {
    actorTenantId,
    actorUserId,
  };
};

export const handleStandaloneDesktopLoader = async (
  args: { readonly request: Request },
  worker: DeltaSyncWorker = defaultWorker
): Promise<Response> => {
  const url = new URL(args.request.url);
  const tenantId =
    url.searchParams.get("tenant_id") ??
    args.request.headers.get("x-tenant-id") ??
    "";
  const deviceId =
    url.searchParams.get("device_id") ??
    args.request.headers.get("x-device-id") ??
    "default-device";
  const actor = extractActorFromRequest(args.request);

  if (!tenantId || !actor.actorTenantId) {
    return jsonResponse(
      {
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        message: "Missing tenant_id or authenticated actor tenant header",
      },
      403
    );
  }

  const stateResult = worker.getSyncState(actor, tenantId, deviceId);
  if (!stateResult.ok) {
    return jsonResponse(
      {
        ok: false,
        errorCode: stateResult.errorCode,
        message: "Cross-tenant read denied for standalone desktop sync state",
      },
      stateResult.statusCode
    );
  }

  return jsonResponse({
    ok: true,
    contract: DESKTOP_SHELL_CONTRACT,
    colTag: DESKTOP_COL_TAG,
    adapterTag: DESKTOP_ADAPTER_TAG,
    ipcPrefix: IPC_SCHEME_PREFIX,
    route: DESKTOP_API_ROUTE,
    entity: DESKTOP_SYNC_ENTITY,
    eventType: DESKTOP_CLOUDEVENT_TYPE,
    cloudSignInRequired: false,
    slaBudgets: DESKTOP_SLA_BUDGETS,
    syncState: stateResult.state,
    recentEvents: worker.listEmittedCloudEvents(tenantId),
  });
};

interface ActionPayload {
  readonly action?: string;
  readonly device_id?: string;
  readonly tenant_id?: string;
  readonly last_seq?: number;
  readonly pending_ops_jsonb?: readonly PendingSyncOp[];
  readonly idempotencyKey?: string;
  readonly airGappedMode?: boolean;
  readonly cloudReachable?: boolean;
  readonly resolutions?: readonly ConflictResolutionDecision[];
  readonly coldLaunchMs?: number;
  readonly idleRamMb?: number;
  readonly tokenImport?: TokenImportInput;
}

export const handleStandaloneDesktopAction = async (
  args: { readonly request: Request },
  worker: DeltaSyncWorker = defaultWorker
): Promise<Response> => {
  let payload: ActionPayload;
  try {
    payload = (await args.request.json()) as ActionPayload;
  } catch {
    return jsonResponse(
      { ok: false, errorCode: "INVALID_JSON", message: "Malformed JSON body" },
      400
    );
  }

  const actor = extractActorFromRequest(args.request);
  const tenantId =
    payload.tenant_id ?? args.request.headers.get("x-tenant-id") ?? "";
  const deviceId =
    payload.device_id ??
    args.request.headers.get("x-device-id") ??
    "default-device";

  if (!tenantId || !actor.actorTenantId) {
    return jsonResponse(
      {
        ok: false,
        errorCode: "TENANT_ACCESS_DENIED",
        message: "Missing tenant_id or authenticated actor tenant header",
      },
      403
    );
  }

  const actionType = payload.action ?? "delta_sync";

  if (actionType === "resolve_conflicts") {
    const outcome = worker.resolveConflicts(actor, {
      tenant_id: tenantId,
      device_id: deviceId,
      resolutions: payload.resolutions ?? [],
    });
    return jsonResponse(outcome, outcome.statusCode);
  }

  if (actionType === "verify_sla") {
    const auth = worker.assertTenantAccess(actor, tenantId, deviceId);
    if (!auth.allowed) {
      return jsonResponse(
        {
          ok: false,
          errorCode: "TENANT_ACCESS_DENIED",
          message: "Cross-tenant SLA verification denied",
        },
        403
      );
    }
    const result = worker.verifySlaBudget({
      tenantId,
      deviceId,
      coldLaunchMs: payload.coldLaunchMs ?? 0,
      idleRamMb: payload.idleRamMb ?? 0,
    });
    return jsonResponse(
      {
        ok: result.sla.passed,
        entity: DESKTOP_SYNC_ENTITY,
        sla: result.sla,
        emittedEvent: result.event,
      },
      200
    );
  }

  if (actionType === "import_tokens") {
    const auth = worker.assertTenantAccess(actor, tenantId, deviceId);
    if (!auth.allowed) {
      return jsonResponse(
        {
          ok: false,
          errorCode: "TENANT_ACCESS_DENIED",
          message: "Cross-tenant token import denied",
        },
        403
      );
    }
    if (!payload.tokenImport) {
      return jsonResponse(
        {
          ok: false,
          errorCode: "MISSING_TOKEN_IMPORT",
          message: "tokenImport payload is required",
        },
        400
      );
    }
    const importResult = importDesignTokens(
      worker.getOfflineStore(),
      tenantId,
      payload.tokenImport
    );
    return jsonResponse({ ok: true, importResult }, 200);
  }

  const idempotencyKey =
    payload.idempotencyKey ??
    args.request.headers.get("x-idempotency-key") ??
    undefined;

  const outcome = worker.reconcileDelta(actor, {
    device_id: deviceId,
    tenant_id: tenantId,
    last_seq: payload.last_seq ?? 0,
    pending_ops_jsonb: payload.pending_ops_jsonb ?? [],
    idempotencyKey,
    airGappedMode: payload.airGappedMode,
    cloudReachable: payload.cloudReachable,
  });

  return jsonResponse(outcome, outcome.statusCode);
};

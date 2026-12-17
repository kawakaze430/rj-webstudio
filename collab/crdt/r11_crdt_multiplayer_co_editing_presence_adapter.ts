import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const R11_CRDT_CONTRACT_ID = "contracts.collab.yjs.ws.v1" as const;
export const R11_CRDT_ROUTE_PATH =
  "/api/v2/rj_webstudio/r11-crdt-multiplayer-co-editing-presence" as const;
export const R11_CRDT_ENTITY_NAME =
  "rj_webstudio_collab_crdt_snapshots_f22" as const;
export const R11_CRDT_CLOUD_EVENT_TYPE =
  "com.atelier.r05.r11_crdt_multiplayer_co_editing_presence.v1" as const;
export const R11_CRDT_SLA_P95_MS = 40 as const;

export type CrdtOperationType =
  | "sync_delta"
  | "compact_snapshot"
  | "presence_heartbeat";

export type CrdtDeltaOpKind = "lww_set" | "rga_insert" | "rga_delete";

export type CrdtPrimitiveValue = string | number | boolean | null;

export interface CrdtDeltaOp {
  readonly opId: string;
  readonly kind: CrdtDeltaOpKind;
  readonly targetKey: string;
  readonly lamport: number;
  readonly clientId: string;
  readonly value?: CrdtPrimitiveValue;
  readonly afterId?: string | null;
  readonly targetOpId?: string;
}

export interface EditorCursor {
  readonly x: number;
  readonly y: number;
  readonly selectionStart?: number;
  readonly selectionEnd?: number;
  readonly nodeId?: string;
  readonly color?: string;
  readonly label?: string;
}

export type StateVector = Record<string, number>;

export interface Own06RequestPayload {
  readonly contract?: string;
  readonly operation?: CrdtOperationType;
  readonly tenantId: string;
  readonly actorId: string;
  readonly documentId: string;
  readonly clientId: string;
  readonly stateVector: StateVector;
  readonly deltaOps: readonly CrdtDeltaOp[];
  readonly cursor: EditorCursor | null;
  readonly idempotencyKey: string;
  readonly ttlMs?: number;
  readonly timestampMs?: number;
}

export interface ValidatedOwn06Request {
  readonly contract: typeof R11_CRDT_CONTRACT_ID;
  readonly operation: CrdtOperationType;
  readonly tenantId: string;
  readonly actorId: string;
  readonly documentId: string;
  readonly clientId: string;
  readonly stateVector: StateVector;
  readonly deltaOps: readonly CrdtDeltaOp[];
  readonly cursor: EditorCursor | null;
  readonly idempotencyKey: string;
  readonly ttlMs: number;
  readonly timestampMs: number;
}

export type ValidationResult =
  | { readonly ok: true; readonly data: ValidatedOwn06Request }
  | { readonly ok: false; readonly errors: readonly string[] };

export interface LwwRegisterEntry {
  readonly opId: string;
  readonly lamport: number;
  readonly clientId: string;
  readonly value: CrdtPrimitiveValue;
}

export interface RgaNode {
  readonly opId: string;
  readonly targetKey: string;
  readonly lamport: number;
  readonly clientId: string;
  readonly afterId: string | null;
  readonly value: CrdtPrimitiveValue;
}

export interface CrdtDocumentState {
  readonly stateVector: StateVector;
  readonly lww: Record<string, LwwRegisterEntry>;
  readonly rgaNodes: Record<string, RgaNode>;
  readonly tombstones: Record<string, boolean>;
}

export interface PresenceEntry {
  readonly clientId: string;
  readonly actorId: string;
  readonly cursor: EditorCursor | null;
  readonly lastSeenMs: number;
  readonly expiresAtMs: number;
  readonly status: "active";
}

export interface CrdtSnapshotRecord {
  readonly entity: typeof R11_CRDT_ENTITY_NAME;
  readonly tenantId: string;
  readonly documentId: string;
  readonly revision: number;
  readonly compactionEpoch: number;
  readonly state: CrdtDocumentState;
  readonly stateHash: string;
  readonly updatedAt: string;
  readonly compactedAt: string | null;
  readonly degradedBuffer: readonly CrdtDeltaOp[];
}

export interface CloudEventEnvelope {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof R11_CRDT_CLOUD_EVENT_TYPE;
  readonly source: typeof R11_CRDT_ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly entity: typeof R11_CRDT_ENTITY_NAME;
    readonly contract: typeof R11_CRDT_CONTRACT_ID;
    readonly operation: CrdtOperationType;
    readonly tenantId: string;
    readonly actorId: string;
    readonly documentId: string;
    readonly clientId: string;
    readonly revision: number;
    readonly compactionEpoch: number;
    readonly stateHash: string;
    readonly activeEditors: number;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
    readonly propagationMs: number;
  };
}

export interface RebacAuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly allowedTenants?: readonly string[];
  readonly permissions?: readonly string[];
}

export interface RelayBroadcastPayload {
  readonly contract: typeof R11_CRDT_CONTRACT_ID;
  readonly tenantId: string;
  readonly documentId: string;
  readonly clientId: string;
  readonly revision: number;
  readonly stateVector: StateVector;
  readonly deltaOps: readonly CrdtDeltaOp[];
  readonly cursor: EditorCursor | null;
}

export interface RelayBroadcastResult {
  readonly available: boolean;
  readonly reason?: string;
}

export interface YjsWsRelayClient {
  readonly broadcastDelta: (
    payload: RelayBroadcastPayload
  ) => RelayBroadcastResult | Promise<RelayBroadcastResult>;
}

export interface CrdtSuccessResponse {
  readonly ok: true;
  readonly status: 200;
  readonly contract: typeof R11_CRDT_CONTRACT_ID;
  readonly entity: typeof R11_CRDT_ENTITY_NAME;
  readonly operation: CrdtOperationType;
  readonly tenantId: string;
  readonly documentId: string;
  readonly clientId: string;
  readonly revision: number;
  readonly compactionEpoch: number;
  readonly stateVector: StateVector;
  readonly stateHash: string;
  readonly lwwValues: Record<string, CrdtPrimitiveValue>;
  readonly rgaSequences: Record<string, readonly CrdtPrimitiveValue[]>;
  readonly activePresence: readonly PresenceEntry[];
  readonly activeEditorCount: number;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly bufferedDeltaCount: number;
  readonly propagationMs: number;
  readonly eventId: string | null;
}

export type CrdtErrorCode =
  | "OWN06_SCHEMA_INVALID"
  | "TENANT_ACCESS_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "METHOD_NOT_ALLOWED"
  | "DOCUMENT_NOT_FOUND";

export interface CrdtErrorResponse {
  readonly ok: false;
  readonly status: 400 | 403 | 404 | 405 | 409;
  readonly contract: typeof R11_CRDT_CONTRACT_ID;
  readonly errorCode: CrdtErrorCode;
  readonly message: string;
  readonly details?: readonly string[];
}

export type CrdtAdapterResponse = CrdtSuccessResponse | CrdtErrorResponse;

export interface CrdtAdapterOptions {
  readonly defaultPresenceTtlMs?: number;
  readonly relayClient?: YjsWsRelayClient;
  readonly onCloudEvent?: (event: CloudEventEnvelope) => void;
  readonly now?: () => number;
}

export interface RouteRequestArgs {
  readonly request: Request;
}

interface IdempotencyRecord {
  readonly payloadHash: string;
  readonly response: CrdtSuccessResponse;
}

const DEFAULT_PRESENCE_TTL_MS = 30_000;
const MAX_IDENTIFIER_LEN = 128;
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:@/-]+$/;

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyIdentifier = (value: unknown): value is string => {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  return (
    trimmed.length > 0 &&
    trimmed.length <= MAX_IDENTIFIER_LEN &&
    SAFE_ID_PATTERN.test(trimmed)
  );
};

const isPrimitiveValue = (value: unknown): value is CrdtPrimitiveValue => {
  return (
    value === null ||
    typeof value === "string" ||
    (typeof value === "number" && Number.isFinite(value)) ||
    typeof value === "boolean"
  );
};

const isValidOperationType = (value: unknown): value is CrdtOperationType => {
  return (
    value === "sync_delta" ||
    value === "compact_snapshot" ||
    value === "presence_heartbeat"
  );
};

const isValidDeltaOpKind = (value: unknown): value is CrdtDeltaOpKind => {
  return (
    value === "lww_set" || value === "rga_insert" || value === "rga_delete"
  );
};

export const validateOwn06Payload = (
  input: unknown,
  nowMs: number = Date.now(),
  defaultTtlMs: number = DEFAULT_PRESENCE_TTL_MS
): ValidationResult => {
  const errors: string[] = [];

  if (!isPlainRecord(input)) {
    return {
      ok: false,
      errors: [
        "Payload must be a JSON object conforming to contracts.collab.yjs.ws.v1.",
      ],
    };
  }

  if (input.contract !== undefined && input.contract !== R11_CRDT_CONTRACT_ID) {
    errors.push(`contract must be "${R11_CRDT_CONTRACT_ID}".`);
  }

  let operation: CrdtOperationType = "sync_delta";
  if (input.operation !== undefined) {
    if (isValidOperationType(input.operation)) {
      operation = input.operation;
    } else {
      errors.push(
        "operation must be one of sync_delta, compact_snapshot, or presence_heartbeat."
      );
    }
  }

  if (!isNonEmptyIdentifier(input.tenantId)) {
    errors.push("tenantId must be a non-empty valid identifier.");
  }
  if (!isNonEmptyIdentifier(input.actorId)) {
    errors.push("actorId must be a non-empty valid identifier.");
  }
  if (!isNonEmptyIdentifier(input.documentId)) {
    errors.push("documentId must be a non-empty valid identifier.");
  }
  if (!isNonEmptyIdentifier(input.clientId)) {
    errors.push("clientId must be a non-empty valid identifier.");
  }
  if (!isNonEmptyIdentifier(input.idempotencyKey)) {
    errors.push("idempotencyKey must be a non-empty valid identifier.");
  }

  const normalizedStateVector: StateVector = {};
  if (!isPlainRecord(input.stateVector)) {
    errors.push(
      "stateVector must be a map of clientId to non-negative integer clock."
    );
  } else {
    for (const [key, clock] of Object.entries(input.stateVector)) {
      if (!isNonEmptyIdentifier(key)) {
        errors.push(
          `stateVector key "${key}" is not a valid client identifier.`
        );
      } else if (
        typeof clock !== "number" ||
        !Number.isInteger(clock) ||
        clock < 0
      ) {
        errors.push(
          `stateVector["${key}"] must be a non-negative integer clock.`
        );
      } else {
        normalizedStateVector[key] = clock;
      }
    }
  }

  const normalizedOps: CrdtDeltaOp[] = [];
  if (!Array.isArray(input.deltaOps)) {
    errors.push("deltaOps must be an array of CRDT delta operations.");
  } else {
    for (let i = 0; i < input.deltaOps.length; i += 1) {
      const rawOp: unknown = input.deltaOps[i];
      if (!isPlainRecord(rawOp)) {
        errors.push(`deltaOps[${i}] must be an object.`);
        continue;
      }
      if (!isNonEmptyIdentifier(rawOp.opId)) {
        errors.push(`deltaOps[${i}].opId must be a non-empty identifier.`);
      }
      if (!isValidDeltaOpKind(rawOp.kind)) {
        errors.push(
          `deltaOps[${i}].kind must be lww_set, rga_insert, or rga_delete.`
        );
      }
      if (!isNonEmptyIdentifier(rawOp.targetKey)) {
        errors.push(`deltaOps[${i}].targetKey must be a non-empty identifier.`);
      }
      if (
        typeof rawOp.lamport !== "number" ||
        !Number.isInteger(rawOp.lamport) ||
        rawOp.lamport < 0
      ) {
        errors.push(`deltaOps[${i}].lamport must be a non-negative integer.`);
      }
      if (!isNonEmptyIdentifier(rawOp.clientId)) {
        errors.push(`deltaOps[${i}].clientId must be a non-empty identifier.`);
      }
      if (rawOp.value !== undefined && !isPrimitiveValue(rawOp.value)) {
        errors.push(
          `deltaOps[${i}].value must be a finite number, string, boolean, or null.`
        );
      }
      if (
        rawOp.afterId !== undefined &&
        rawOp.afterId !== null &&
        !isNonEmptyIdentifier(rawOp.afterId)
      ) {
        errors.push(
          `deltaOps[${i}].afterId must be null or a valid operation identifier.`
        );
      }
      if (
        rawOp.kind === "rga_delete" &&
        !isNonEmptyIdentifier(rawOp.targetOpId)
      ) {
        errors.push(
          `deltaOps[${i}].targetOpId is required for rga_delete operations.`
        );
      }

      if (
        isNonEmptyIdentifier(rawOp.opId) &&
        isValidDeltaOpKind(rawOp.kind) &&
        isNonEmptyIdentifier(rawOp.targetKey) &&
        typeof rawOp.lamport === "number" &&
        Number.isInteger(rawOp.lamport) &&
        rawOp.lamport >= 0 &&
        isNonEmptyIdentifier(rawOp.clientId)
      ) {
        normalizedOps.push({
          opId: rawOp.opId.trim(),
          kind: rawOp.kind,
          targetKey: rawOp.targetKey.trim(),
          lamport: rawOp.lamport,
          clientId: rawOp.clientId.trim(),
          value: isPrimitiveValue(rawOp.value) ? rawOp.value : undefined,
          afterId:
            rawOp.afterId === null
              ? null
              : isNonEmptyIdentifier(rawOp.afterId)
                ? rawOp.afterId.trim()
                : undefined,
          targetOpId: isNonEmptyIdentifier(rawOp.targetOpId)
            ? rawOp.targetOpId.trim()
            : undefined,
        });
      }
    }
  }

  let normalizedCursor: EditorCursor | null = null;
  if (input.cursor !== null) {
    if (!isPlainRecord(input.cursor)) {
      errors.push("cursor must be null or an EditorCursor object.");
    } else {
      const { x, y, selectionStart, selectionEnd, nodeId, color, label } =
        input.cursor;
      if (typeof x !== "number" || !Number.isFinite(x)) {
        errors.push("cursor.x must be a finite number.");
      }
      if (typeof y !== "number" || !Number.isFinite(y)) {
        errors.push("cursor.y must be a finite number.");
      }
      if (
        selectionStart !== undefined &&
        (typeof selectionStart !== "number" ||
          !Number.isInteger(selectionStart) ||
          selectionStart < 0)
      ) {
        errors.push("cursor.selectionStart must be a non-negative integer.");
      }
      if (
        selectionEnd !== undefined &&
        (typeof selectionEnd !== "number" ||
          !Number.isInteger(selectionEnd) ||
          selectionEnd < 0)
      ) {
        errors.push("cursor.selectionEnd must be a non-negative integer.");
      }
      if (nodeId !== undefined && typeof nodeId !== "string") {
        errors.push("cursor.nodeId must be a string.");
      }
      if (color !== undefined && typeof color !== "string") {
        errors.push("cursor.color must be a string.");
      }
      if (label !== undefined && typeof label !== "string") {
        errors.push("cursor.label must be a string.");
      }
      if (
        typeof x === "number" &&
        Number.isFinite(x) &&
        typeof y === "number" &&
        Number.isFinite(y)
      ) {
        normalizedCursor = {
          x,
          y,
          selectionStart:
            typeof selectionStart === "number" ? selectionStart : undefined,
          selectionEnd:
            typeof selectionEnd === "number" ? selectionEnd : undefined,
          nodeId: typeof nodeId === "string" ? nodeId : undefined,
          color: typeof color === "string" ? color : undefined,
          label: typeof label === "string" ? label : undefined,
        };
      }
    }
  }

  let ttlMs = defaultTtlMs;
  if (input.ttlMs !== undefined) {
    if (
      typeof input.ttlMs !== "number" ||
      !Number.isFinite(input.ttlMs) ||
      input.ttlMs <= 0
    ) {
      errors.push("ttlMs must be a positive finite number.");
    } else {
      ttlMs = Math.floor(input.ttlMs);
    }
  }

  let timestampMs = nowMs;
  if (input.timestampMs !== undefined) {
    if (
      typeof input.timestampMs !== "number" ||
      !Number.isFinite(input.timestampMs) ||
      input.timestampMs < 0
    ) {
      errors.push("timestampMs must be a non-negative finite number.");
    } else {
      timestampMs = Math.floor(input.timestampMs);
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    data: {
      contract: R11_CRDT_CONTRACT_ID,
      operation,
      tenantId: (input.tenantId as string).trim(),
      actorId: (input.actorId as string).trim(),
      documentId: (input.documentId as string).trim(),
      clientId: (input.clientId as string).trim(),
      stateVector: normalizedStateVector,
      deltaOps: normalizedOps,
      cursor: normalizedCursor,
      idempotencyKey: (input.idempotencyKey as string).trim(),
      ttlMs,
      timestampMs,
    },
  };
};

export const createEmptyCrdtState = (): CrdtDocumentState => {
  return {
    stateVector: {},
    lww: {},
    rgaNodes: {},
    tombstones: {},
  };
};

const compareOpPriority = (
  a: {
    readonly lamport: number;
    readonly clientId: string;
    readonly opId: string;
  },
  b: {
    readonly lamport: number;
    readonly clientId: string;
    readonly opId: string;
  }
): number => {
  if (a.lamport !== b.lamport) {
    return a.lamport - b.lamport;
  }
  if (a.clientId !== b.clientId) {
    return a.clientId < b.clientId ? -1 : 1;
  }
  if (a.opId !== b.opId) {
    return a.opId < b.opId ? -1 : 1;
  }
  return 0;
};

export const mergeStateVectors = (
  base: StateVector,
  incoming: StateVector
): StateVector => {
  const merged: StateVector = { ...base };
  for (const [clientId, clock] of Object.entries(incoming)) {
    const existing = merged[clientId] ?? 0;
    if (clock > existing) {
      merged[clientId] = clock;
    }
  }
  return merged;
};

export const mergeCrdtDelta = (
  base: CrdtDocumentState,
  incomingStateVector: StateVector,
  deltaOps: readonly CrdtDeltaOp[]
): CrdtDocumentState => {
  const nextVector = mergeStateVectors(base.stateVector, incomingStateVector);
  const nextLww: Record<string, LwwRegisterEntry> = { ...base.lww };
  const nextRgaNodes: Record<string, RgaNode> = { ...base.rgaNodes };
  const nextTombstones: Record<string, boolean> = { ...base.tombstones };

  for (const op of deltaOps) {
    const currentClock = nextVector[op.clientId] ?? 0;
    if (op.lamport > currentClock) {
      nextVector[op.clientId] = op.lamport;
    }

    if (op.kind === "lww_set") {
      const existing = nextLww[op.targetKey];
      const candidate: LwwRegisterEntry = {
        opId: op.opId,
        lamport: op.lamport,
        clientId: op.clientId,
        value: op.value ?? null,
      };
      if (
        existing === undefined ||
        compareOpPriority(candidate, existing) > 0
      ) {
        nextLww[op.targetKey] = candidate;
      }
    } else if (op.kind === "rga_insert") {
      if (nextRgaNodes[op.opId] === undefined) {
        nextRgaNodes[op.opId] = {
          opId: op.opId,
          targetKey: op.targetKey,
          lamport: op.lamport,
          clientId: op.clientId,
          afterId: op.afterId ?? null,
          value: op.value ?? null,
        };
      }
    } else if (op.kind === "rga_delete") {
      if (op.targetOpId !== undefined) {
        nextTombstones[op.targetOpId] = true;
      }
    }
  }

  return {
    stateVector: nextVector,
    lww: nextLww,
    rgaNodes: nextRgaNodes,
    tombstones: nextTombstones,
  };
};

export const materializeLwwValues = (
  state: CrdtDocumentState
): Record<string, CrdtPrimitiveValue> => {
  const result: Record<string, CrdtPrimitiveValue> = {};
  const keys = Object.keys(state.lww).sort();
  for (const key of keys) {
    const entry = state.lww[key];
    if (entry !== undefined) {
      result[key] = entry.value;
    }
  }
  return result;
};

export const materializeRgaSequences = (
  state: CrdtDocumentState
): Record<string, readonly CrdtPrimitiveValue[]> => {
  const byTarget = new Map<string, RgaNode[]>();
  for (const node of Object.values(state.rgaNodes)) {
    const bucket = byTarget.get(node.targetKey);
    if (bucket === undefined) {
      byTarget.set(node.targetKey, [node]);
    } else {
      bucket.push(node);
    }
  }

  const sequences: Record<string, readonly CrdtPrimitiveValue[]> = {};
  const sortedTargets = Array.from(byTarget.keys()).sort();

  for (const targetKey of sortedTargets) {
    const nodes = byTarget.get(targetKey) ?? [];
    const nodeIds = new Set<string>(nodes.map((n) => n.opId));
    const childrenByParent = new Map<string, RgaNode[]>();
    const rootKey = "__ROOT__";

    for (const node of nodes) {
      const parentKey =
        node.afterId !== null && nodeIds.has(node.afterId)
          ? node.afterId
          : rootKey;
      const list = childrenByParent.get(parentKey);
      if (list === undefined) {
        childrenByParent.set(parentKey, [node]);
      } else {
        list.push(node);
      }
    }

    for (const list of childrenByParent.values()) {
      list.sort((a, b) => compareOpPriority(b, a));
    }

    const orderedValues: CrdtPrimitiveValue[] = [];
    const visited = new Set<string>();
    const stack: RgaNode[] = [];
    const roots = childrenByParent.get(rootKey) ?? [];
    for (let i = roots.length - 1; i >= 0; i -= 1) {
      const rootNode = roots[i];
      if (rootNode !== undefined) {
        stack.push(rootNode);
      }
    }

    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined || visited.has(current.opId)) {
        continue;
      }
      visited.add(current.opId);
      if (state.tombstones[current.opId] !== true) {
        orderedValues.push(current.value);
      }
      const children = childrenByParent.get(current.opId);
      if (children !== undefined) {
        for (let i = children.length - 1; i >= 0; i -= 1) {
          const child = children[i];
          if (child !== undefined) {
            stack.push(child);
          }
        }
      }
    }

    sequences[targetKey] = orderedValues;
  }

  return sequences;
};

export const computeCrdtStateHash = (state: CrdtDocumentState): string => {
  const sortedVector = Object.keys(state.stateVector)
    .sort()
    .map((key) => [key, state.stateVector[key]]);
  const sortedLww = Object.keys(state.lww)
    .sort()
    .map((key) => [key, state.lww[key]]);
  const sortedRga = Object.keys(state.rgaNodes)
    .sort()
    .map((key) => [key, state.rgaNodes[key]]);
  const sortedTombstones = Object.keys(state.tombstones)
    .filter((key) => state.tombstones[key] === true)
    .sort();

  const canonical = JSON.stringify({
    stateVector: sortedVector,
    lww: sortedLww,
    rgaNodes: sortedRga,
    tombstones: sortedTombstones,
  });

  return createHash("sha256").update(canonical).digest("hex");
};

export const compactCrdtState = (
  state: CrdtDocumentState
): CrdtDocumentState => {
  const liveNodes: Record<string, RgaNode> = {};
  const retainedTombstones: Record<string, boolean> = {};

  const childParentRefs = new Set<string>();
  for (const node of Object.values(state.rgaNodes)) {
    if (state.tombstones[node.opId] !== true && node.afterId !== null) {
      childParentRefs.add(node.afterId);
    }
  }

  for (const [opId, node] of Object.entries(state.rgaNodes)) {
    const isDeleted = state.tombstones[opId] === true;
    if (!isDeleted) {
      liveNodes[opId] = node;
    } else if (childParentRefs.has(opId)) {
      liveNodes[opId] = node;
      retainedTombstones[opId] = true;
    }
  }

  return {
    stateVector: { ...state.stateVector },
    lww: { ...state.lww },
    rgaNodes: liveNodes,
    tombstones: retainedTombstones,
  };
};

const computeRequestFingerprint = (request: ValidatedOwn06Request): string => {
  const canonical = JSON.stringify({
    operation: request.operation,
    tenantId: request.tenantId,
    actorId: request.actorId,
    documentId: request.documentId,
    clientId: request.clientId,
    stateVector: Object.keys(request.stateVector)
      .sort()
      .map((k) => [k, request.stateVector[k]]),
    deltaOps: request.deltaOps,
    cursor: request.cursor,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

const makeDocKey = (tenantId: string, documentId: string): string => {
  return `${tenantId}::${documentId}`;
};

const makeIdempotencyKey = (
  tenantId: string,
  documentId: string,
  idempotencyKey: string
): string => {
  return `${tenantId}::${documentId}::${idempotencyKey}`;
};

const authorizeRebacAccess = (
  authContext: RebacAuthContext | null,
  targetTenantId: string,
  targetActorId?: string
): boolean => {
  if (authContext === null) {
    return false;
  }
  if (!isNonEmptyIdentifier(authContext.tenantId)) {
    return false;
  }
  if (!isNonEmptyIdentifier(authContext.actorId)) {
    return false;
  }
  if (authContext.tenantId !== targetTenantId) {
    const allowed = authContext.allowedTenants ?? [];
    if (!allowed.includes(targetTenantId)) {
      return false;
    }
  }
  if (
    targetActorId !== undefined &&
    authContext.actorId !== targetActorId &&
    !(authContext.permissions ?? []).includes("collab:impersonate")
  ) {
    return false;
  }
  if (
    authContext.permissions !== undefined &&
    !authContext.permissions.includes("collab:write") &&
    !authContext.permissions.includes("collab:read") &&
    !authContext.permissions.includes("collab:*")
  ) {
    return false;
  }
  return true;
};

const defaultHealthyRelay: YjsWsRelayClient = {
  broadcastDelta: () => ({ available: true }),
};

export interface R11CrdtCollabAdapter {
  readonly handleMutation: (
    rawPayload: unknown,
    authContext: RebacAuthContext | null,
    overrideRelay?: YjsWsRelayClient
  ) => Promise<CrdtAdapterResponse>;
  readonly getDocumentSnapshot: (
    tenantId: string,
    documentId: string,
    authContext: RebacAuthContext | null
  ) => CrdtAdapterResponse;
  readonly getRawSnapshotRecord: (
    tenantId: string,
    documentId: string
  ) => CrdtSnapshotRecord | undefined;
  readonly evictExpiredPresence: (
    tenantId: string,
    documentId: string,
    nowMs?: number
  ) => readonly PresenceEntry[];
  readonly getEmittedEvents: () => readonly CloudEventEnvelope[];
  readonly handleLoaderRequest: (args: RouteRequestArgs) => Promise<Response>;
  readonly handleActionRequest: (args: RouteRequestArgs) => Promise<Response>;
}

const extractAuthContextFromRequest = (
  request: Request
): RebacAuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }
  const permissionsHeader = request.headers.get("x-rebac-permissions");
  const permissions =
    permissionsHeader !== null && permissionsHeader.trim().length > 0
      ? permissionsHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;
  const allowedTenantsHeader = request.headers.get("x-allowed-tenants");
  const allowedTenants =
    allowedTenantsHeader !== null && allowedTenantsHeader.trim().length > 0
      ? allowedTenantsHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    tenantId,
    actorId,
    permissions,
    allowedTenants,
  };
};

const toJsonResponse = (body: CrdtAdapterResponse): Response => {
  return new Response(JSON.stringify(body), {
    status: body.status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-r11-contract": R11_CRDT_CONTRACT_ID,
    },
  });
};

export const createR11CrdtCollabAdapter = (
  options: CrdtAdapterOptions = {}
): R11CrdtCollabAdapter => {
  const defaultTtlMs = options.defaultPresenceTtlMs ?? DEFAULT_PRESENCE_TTL_MS;
  const relayClient = options.relayClient ?? defaultHealthyRelay;
  const nowFn = options.now ?? (() => Date.now());
  const onCloudEvent = options.onCloudEvent;

  const snapshots = new Map<string, CrdtSnapshotRecord>();
  const presenceRegistry = new Map<string, Map<string, PresenceEntry>>();
  const idempotencyStore = new Map<string, IdempotencyRecord>();
  const documentOwnerTenant = new Map<string, string>();
  const emittedEvents: CloudEventEnvelope[] = [];

  const evictExpiredPresence = (
    tenantId: string,
    documentId: string,
    nowMs: number = nowFn()
  ): readonly PresenceEntry[] => {
    const docKey = makeDocKey(tenantId, documentId);
    const room = presenceRegistry.get(docKey);
    if (room === undefined) {
      return [];
    }
    const active: PresenceEntry[] = [];
    for (const [clientId, entry] of room.entries()) {
      if (nowMs >= entry.expiresAtMs) {
        room.delete(clientId);
      } else {
        active.push(entry);
      }
    }
    active.sort((a, b) =>
      a.clientId < b.clientId ? -1 : a.clientId > b.clientId ? 1 : 0
    );
    return active;
  };

  const handleMutation = async (
    rawPayload: unknown,
    authContext: RebacAuthContext | null,
    overrideRelay?: YjsWsRelayClient
  ): Promise<CrdtAdapterResponse> => {
    const startedAt = performance.now();
    const currentNowMs = nowFn();

    const validation = validateOwn06Payload(
      rawPayload,
      currentNowMs,
      defaultTtlMs
    );
    if (!validation.ok) {
      return {
        ok: false,
        status: 400,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "OWN06_SCHEMA_INVALID",
        message:
          "Payload failed OWN-06 (contracts.collab.yjs.ws.v1) schema validation.",
        details: validation.errors,
      };
    }

    const req = validation.data;

    // [SES-1] ReBAC tenant isolation & IDOR check
    const existingOwner = documentOwnerTenant.get(req.documentId);
    if (existingOwner !== undefined && existingOwner !== req.tenantId) {
      return {
        ok: false,
        status: 403,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Access denied for tenant "${req.tenantId}" on document "${req.documentId}".`,
      };
    }
    if (!authorizeRebacAccess(authContext, req.tenantId, req.actorId)) {
      return {
        ok: false,
        status: 403,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `ReBAC tenant isolation denied access for actor "${req.actorId}" in tenant "${req.tenantId}".`,
      };
    }

    // Idempotency replay & 409 conflict detection
    const idemKey = makeIdempotencyKey(
      req.tenantId,
      req.documentId,
      req.idempotencyKey
    );
    const payloadHash = computeRequestFingerprint(req);
    const previousIdem = idempotencyStore.get(idemKey);
    if (previousIdem !== undefined) {
      if (previousIdem.payloadHash !== payloadHash) {
        return {
          ok: false,
          status: 409,
          contract: R11_CRDT_CONTRACT_ID,
          errorCode: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key "${req.idempotencyKey}" was already used with a different payload.`,
        };
      }
      return {
        ...previousIdem.response,
        idempotentReplay: true,
        propagationMs: Number((performance.now() - startedAt).toFixed(3)),
      };
    }

    const docKey = makeDocKey(req.tenantId, req.documentId);
    documentOwnerTenant.set(req.documentId, req.tenantId);

    const existingSnapshot = snapshots.get(docKey);
    const baseState =
      existingSnapshot !== undefined
        ? existingSnapshot.state
        : createEmptyCrdtState();
    let nextState = mergeCrdtDelta(baseState, req.stateVector, req.deltaOps);
    let nextCompactionEpoch =
      existingSnapshot !== undefined ? existingSnapshot.compactionEpoch : 0;
    let compactedAt =
      existingSnapshot !== undefined ? existingSnapshot.compactedAt : null;

    if (req.operation === "compact_snapshot") {
      nextState = compactCrdtState(nextState);
      nextCompactionEpoch += 1;
      compactedAt = new Date(currentNowMs).toISOString();
    }

    const nextRevision =
      existingSnapshot !== undefined ? existingSnapshot.revision + 1 : 1;
    const nextStateHash = computeCrdtStateHash(nextState);

    // Update presence registry and evict expired editors
    let room = presenceRegistry.get(docKey);
    if (room === undefined) {
      room = new Map<string, PresenceEntry>();
      presenceRegistry.set(docKey, room);
    }
    const presenceNow = req.timestampMs;
    room.set(req.clientId, {
      clientId: req.clientId,
      actorId: req.actorId,
      cursor: req.cursor,
      lastSeenMs: presenceNow,
      expiresAtMs: presenceNow + req.ttlMs,
      status: "active",
    });
    const activePresence = evictExpiredPresence(
      req.tenantId,
      req.documentId,
      currentNowMs
    );

    // [SES-2] Relay broadcast with degraded local snapshot log fallback
    const activeRelay = overrideRelay ?? relayClient;
    let degraded = false;
    let fallbackReason: string | null = null;
    try {
      const relayResult = await activeRelay.broadcastDelta({
        contract: R11_CRDT_CONTRACT_ID,
        tenantId: req.tenantId,
        documentId: req.documentId,
        clientId: req.clientId,
        revision: nextRevision,
        stateVector: nextState.stateVector,
        deltaOps: req.deltaOps,
        cursor: req.cursor,
      });
      if (!relayResult.available) {
        degraded = true;
        fallbackReason = relayResult.reason ?? "R11_YJS_WS_RELAY_UNAVAILABLE";
      }
    } catch (err: unknown) {
      degraded = true;
      const errMsg = err instanceof Error ? err.message : "Unknown relay error";
      fallbackReason = `R11_YJS_WS_RELAY_UNAVAILABLE: ${errMsg}`;
    }

    const previousBuffer =
      existingSnapshot !== undefined ? existingSnapshot.degradedBuffer : [];
    const nextBuffer = degraded
      ? [...previousBuffer, ...req.deltaOps]
      : req.operation === "compact_snapshot"
        ? []
        : previousBuffer;

    const snapshotRecord: CrdtSnapshotRecord = {
      entity: R11_CRDT_ENTITY_NAME,
      tenantId: req.tenantId,
      documentId: req.documentId,
      revision: nextRevision,
      compactionEpoch: nextCompactionEpoch,
      state: nextState,
      stateHash: nextStateHash,
      updatedAt: new Date(currentNowMs).toISOString(),
      compactedAt,
      degradedBuffer: nextBuffer,
    };
    snapshots.set(docKey, snapshotRecord);

    const propagationMs = Number((performance.now() - startedAt).toFixed(3));

    // [SES-3] CloudEvents emission
    const eventId = randomUUID();
    const cloudEvent: CloudEventEnvelope = {
      specversion: "1.0",
      id: eventId,
      type: R11_CRDT_CLOUD_EVENT_TYPE,
      source: R11_CRDT_ROUTE_PATH,
      subject: `${req.tenantId}/${req.documentId}`,
      time: new Date(currentNowMs).toISOString(),
      datacontenttype: "application/json",
      data: {
        entity: R11_CRDT_ENTITY_NAME,
        contract: R11_CRDT_CONTRACT_ID,
        operation: req.operation,
        tenantId: req.tenantId,
        actorId: req.actorId,
        documentId: req.documentId,
        clientId: req.clientId,
        revision: nextRevision,
        compactionEpoch: nextCompactionEpoch,
        stateHash: nextStateHash,
        activeEditors: activePresence.length,
        degraded,
        fallbackReason,
        propagationMs,
      },
    };
    emittedEvents.push(cloudEvent);
    if (onCloudEvent !== undefined) {
      onCloudEvent(cloudEvent);
    }

    const response: CrdtSuccessResponse = {
      ok: true,
      status: 200,
      contract: R11_CRDT_CONTRACT_ID,
      entity: R11_CRDT_ENTITY_NAME,
      operation: req.operation,
      tenantId: req.tenantId,
      documentId: req.documentId,
      clientId: req.clientId,
      revision: nextRevision,
      compactionEpoch: nextCompactionEpoch,
      stateVector: nextState.stateVector,
      stateHash: nextStateHash,
      lwwValues: materializeLwwValues(nextState),
      rgaSequences: materializeRgaSequences(nextState),
      activePresence,
      activeEditorCount: activePresence.length,
      idempotentReplay: false,
      degraded,
      fallbackReason,
      bufferedDeltaCount: nextBuffer.length,
      propagationMs,
      eventId,
    };

    idempotencyStore.set(idemKey, {
      payloadHash,
      response,
    });

    return response;
  };

  const getDocumentSnapshot = (
    tenantId: string,
    documentId: string,
    authContext: RebacAuthContext | null
  ): CrdtAdapterResponse => {
    const startedAt = performance.now();

    if (!isNonEmptyIdentifier(tenantId) || !isNonEmptyIdentifier(documentId)) {
      return {
        ok: false,
        status: 400,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "OWN06_SCHEMA_INVALID",
        message: "tenantId and documentId query parameters are required.",
      };
    }

    const existingOwner = documentOwnerTenant.get(documentId);
    if (existingOwner !== undefined && existingOwner !== tenantId) {
      return {
        ok: false,
        status: 403,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Access denied for tenant "${tenantId}" on document "${documentId}".`,
      };
    }
    if (!authorizeRebacAccess(authContext, tenantId)) {
      return {
        ok: false,
        status: 403,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `ReBAC tenant isolation denied read access for tenant "${tenantId}".`,
      };
    }

    const docKey = makeDocKey(tenantId, documentId);
    const snapshot = snapshots.get(docKey);
    if (snapshot === undefined) {
      return {
        ok: false,
        status: 404,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "DOCUMENT_NOT_FOUND",
        message: `Snapshot not found for document "${documentId}" in tenant "${tenantId}".`,
      };
    }

    const activePresence = evictExpiredPresence(tenantId, documentId, nowFn());

    return {
      ok: true,
      status: 200,
      contract: R11_CRDT_CONTRACT_ID,
      entity: R11_CRDT_ENTITY_NAME,
      operation: "sync_delta",
      tenantId: snapshot.tenantId,
      documentId: snapshot.documentId,
      clientId: authContext?.actorId ?? "system",
      revision: snapshot.revision,
      compactionEpoch: snapshot.compactionEpoch,
      stateVector: snapshot.state.stateVector,
      stateHash: snapshot.stateHash,
      lwwValues: materializeLwwValues(snapshot.state),
      rgaSequences: materializeRgaSequences(snapshot.state),
      activePresence,
      activeEditorCount: activePresence.length,
      idempotentReplay: false,
      degraded: snapshot.degradedBuffer.length > 0,
      fallbackReason:
        snapshot.degradedBuffer.length > 0
          ? "DEGRADED_BUFFER_PENDING_SYNC"
          : null,
      bufferedDeltaCount: snapshot.degradedBuffer.length,
      propagationMs: Number((performance.now() - startedAt).toFixed(3)),
      eventId: null,
    };
  };

  const getRawSnapshotRecord = (
    tenantId: string,
    documentId: string
  ): CrdtSnapshotRecord | undefined => {
    return snapshots.get(makeDocKey(tenantId, documentId));
  };

  const getEmittedEvents = (): readonly CloudEventEnvelope[] => {
    return emittedEvents;
  };

  const handleLoaderRequest = async ({
    request,
  }: RouteRequestArgs): Promise<Response> => {
    if (request.method.toUpperCase() !== "GET") {
      return toJsonResponse({
        ok: false,
        status: 405,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "METHOD_NOT_ALLOWED",
        message: "Only GET is supported on loader.",
      });
    }
    const url = new URL(request.url);
    const tenantId = url.searchParams.get("tenantId") ?? "";
    const documentId = url.searchParams.get("documentId") ?? "";
    const authContext = extractAuthContextFromRequest(request);
    const result = getDocumentSnapshot(tenantId, documentId, authContext);
    return toJsonResponse(result);
  };

  const handleActionRequest = async ({
    request,
  }: RouteRequestArgs): Promise<Response> => {
    const method = request.method.toUpperCase();
    if (method !== "POST" && method !== "PUT" && method !== "PATCH") {
      return toJsonResponse({
        ok: false,
        status: 405,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "METHOD_NOT_ALLOWED",
        message: "Only POST, PUT, or PATCH are supported on action.",
      });
    }

    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      return toJsonResponse({
        ok: false,
        status: 400,
        contract: R11_CRDT_CONTRACT_ID,
        errorCode: "OWN06_SCHEMA_INVALID",
        message: "Request body must be valid JSON.",
      });
    }

    const authContext = extractAuthContextFromRequest(request);
    const relayHeader = request.headers.get("x-r11-relay-status");
    const overrideRelay: YjsWsRelayClient | undefined =
      relayHeader === "unavailable"
        ? {
            broadcastDelta: () => ({
              available: false,
              reason:
                "R11_YJS_WS_RELAY_UNAVAILABLE: upstream relay unavailable",
            }),
          }
        : undefined;

    const result = await handleMutation(parsedBody, authContext, overrideRelay);
    return toJsonResponse(result);
  };

  return {
    handleMutation,
    getDocumentSnapshot,
    getRawSnapshotRecord,
    evictExpiredPresence,
    getEmittedEvents,
    handleLoaderRequest,
    handleActionRequest,
  };
};

export const defaultR11CrdtCollabAdapter = createR11CrdtCollabAdapter();

export const loader = async (args: RouteRequestArgs): Promise<Response> => {
  return defaultR11CrdtCollabAdapter.handleLoaderRequest(args);
};

export const action = async (args: RouteRequestArgs): Promise<Response> => {
  return defaultR11CrdtCollabAdapter.handleActionRequest(args);
};

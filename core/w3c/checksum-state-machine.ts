import { createHash } from "node:crypto";
import type {
  StateMachineStatus,
  StateTransitionRecord,
} from "./w3c_design_token_system_schema.js";

export type StateMachineInitialContext = {
  executionId: string;
  tenantId: string;
  idempotencyKey: string;
};

export type ChecksumStateMachine = {
  getStatus: () => StateMachineStatus;
  getAuditChecksum: () => string;
  getTransitions: () => StateTransitionRecord[];
  transition: (
    nextStatus: StateMachineStatus,
    payload: unknown,
    nowIso?: string
  ) => StateTransitionRecord;
};

export const ALLOWED_TRANSITIONS: Readonly<
  Record<StateMachineStatus, readonly StateMachineStatus[]>
> = {
  PENDING: ["VALIDATING", "DEGRADED_FALLBACK", "FAILED"],
  VALIDATING: ["COMPILING", "DEGRADED_FALLBACK", "FAILED"],
  COMPILING: ["CHECKPOINTED", "DEGRADED_FALLBACK", "FAILED"],
  CHECKPOINTED: ["COMPLETED", "DEGRADED_FALLBACK", "FAILED"],
  COMPLETED: [],
  DEGRADED_FALLBACK: [],
  FAILED: [],
};

const compareLex = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

const serializeCanonicalValue = (
  value: unknown,
  activeStack: Set<object>
): string => {
  if (value === null) {
    return "null";
  }

  const valueType = typeof value;
  if (valueType === "boolean") {
    return value ? "true" : "false";
  }
  if (valueType === "number") {
    return Number.isFinite(value as number) ? String(value) : "null";
  }
  if (valueType === "string") {
    return JSON.stringify(value);
  }
  if (valueType === "bigint") {
    return JSON.stringify((value as bigint).toString());
  }
  if (
    valueType === "undefined" ||
    valueType === "function" ||
    valueType === "symbol"
  ) {
    return "null";
  }

  const obj = value as object;
  if (obj instanceof Date) {
    return JSON.stringify(obj.toISOString());
  }

  if (activeStack.has(obj)) {
    return '"[Circular]"';
  }

  activeStack.add(obj);

  if (Array.isArray(obj)) {
    const parts: string[] = [];
    for (let i = 0; i < obj.length; i += 1) {
      parts.push(serializeCanonicalValue(obj[i], activeStack));
    }
    activeStack.delete(obj);
    return `[${parts.join(",")}]`;
  }

  const record = obj as Record<string, unknown>;
  const keys = Object.keys(record).sort(compareLex);
  const entries: string[] = [];

  for (const key of keys) {
    const propVal = record[key];
    if (
      propVal === undefined ||
      typeof propVal === "function" ||
      typeof propVal === "symbol"
    ) {
      continue;
    }
    entries.push(
      `${JSON.stringify(key)}:${serializeCanonicalValue(propVal, activeStack)}`
    );
  }

  activeStack.delete(obj);
  return `{${entries.join(",")}}`;
};

export const canonicalStringify = (value: unknown): string => {
  return serializeCanonicalValue(value, new Set<object>());
};

export const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const computeTransitionChecksum = (
  previousChecksum: string,
  from: StateMachineStatus,
  to: StateMachineStatus,
  payloadDigest: string
): string => {
  return sha256Hex(`${previousChecksum}:${from}->${to}:${payloadDigest}`);
};

export const createChecksumStateMachine = (
  initialContext: StateMachineInitialContext
): ChecksumStateMachine => {
  let currentStatus: StateMachineStatus = "PENDING";
  let auditChecksum = sha256Hex(canonicalStringify(initialContext));
  const transitions: StateTransitionRecord[] = [];

  const getStatus = (): StateMachineStatus => {
    return currentStatus;
  };

  const getAuditChecksum = (): string => {
    return auditChecksum;
  };

  const getTransitions = (): StateTransitionRecord[] => {
    return transitions.map((record) => ({ ...record }));
  };

  const transition = (
    nextStatus: StateMachineStatus,
    payload: unknown,
    nowIso?: string
  ): StateTransitionRecord => {
    const allowed = ALLOWED_TRANSITIONS[currentStatus];
    if (!allowed.includes(nextStatus)) {
      throw new Error(
        `Illegal state machine transition from "${currentStatus}" to "${nextStatus}".`
      );
    }

    const from = currentStatus;
    const previousChecksum = auditChecksum;
    const payloadDigest = sha256Hex(canonicalStringify(payload));
    const nextChecksum = computeTransitionChecksum(
      previousChecksum,
      from,
      nextStatus,
      payloadDigest
    );
    const timestamp = nowIso ?? new Date().toISOString();

    const record: StateTransitionRecord = {
      from,
      to: nextStatus,
      timestamp,
      previousChecksum,
      nextChecksum,
      payloadDigest,
    };

    transitions.push(record);
    currentStatus = nextStatus;
    auditChecksum = nextChecksum;

    return { ...record };
  };

  return {
    getStatus,
    getAuditChecksum,
    getTransitions,
    transition,
  };
};

export const verifyTransitionChain = (
  initialContext: StateMachineInitialContext,
  transitions: readonly StateTransitionRecord[]
): boolean => {
  let expectedStatus: StateMachineStatus = "PENDING";
  let expectedPreviousChecksum = sha256Hex(canonicalStringify(initialContext));

  for (const record of transitions) {
    if (record.from !== expectedStatus) {
      return false;
    }
    const allowed: readonly StateMachineStatus[] =
      ALLOWED_TRANSITIONS[record.from];
    if (!allowed.includes(record.to)) {
      return false;
    }
    if (record.previousChecksum !== expectedPreviousChecksum) {
      return false;
    }
    const recomputedNext = computeTransitionChecksum(
      record.previousChecksum,
      record.from,
      record.to,
      record.payloadDigest
    );
    if (record.nextChecksum !== recomputedNext) {
      return false;
    }
    expectedStatus = record.to;
    expectedPreviousChecksum = record.nextChecksum;
  }

  return true;
};

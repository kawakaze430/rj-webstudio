import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const ENTERPRISE_SSO_ROUTE =
  "/api/v2/rj_webstudio/sso-saml-oidc-scim-immutable-audit-log" as const;
export const ENTERPRISE_SCIM_SYNC_ENTITY =
  "rj_webstudio_enterprise_scim_sync_f27" as const;
export const ENTERPRISE_SSO_EVENT_TYPE =
  "com.atelier.r05.sso_saml_oidc_scim_immutable_audit_log.v1" as const;
export const OWN_19_CONTRACT_ID = "OWN-19" as const;
export const OWN_19_SCHEMA_VERSION = "contracts.auth.rebac.grpc.v1" as const;
export const SCIM_PROPAGATION_SLA_MS = 50;
export const GENESIS_AUDIT_HASH = "0".repeat(64);

export type EnterpriseProtocol = "saml" | "oidc" | "scim";
export type ScimOperation = "POST" | "PATCH" | "DELETE";

export interface ScimGroupMember {
  readonly userId: string;
  readonly active: boolean;
  readonly email?: string;
  readonly externalId?: string;
}

export interface SamlAssertionPayload {
  readonly assertionId: string;
  readonly issuer: string;
  readonly audience: string;
  readonly nameId: string;
  readonly sessionIndex: string;
  readonly notBefore: string;
  readonly notOnOrAfter: string;
  readonly signatureDigest: string;
  readonly groups?: readonly string[];
  readonly attributes?: Readonly<Record<string, string>>;
}

export interface OidcAssertionPayload {
  readonly tokenId: string;
  readonly issuer: string;
  readonly audience: string;
  readonly subject: string;
  readonly email: string;
  readonly nonce: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly signatureDigest: string;
  readonly groups?: readonly string[];
}

export interface Own19RequestPayload {
  readonly contractVersion: typeof OWN_19_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol: EnterpriseProtocol;
  readonly externalGroupId: string;
  readonly roleMapping: string;
  readonly members: readonly ScimGroupMember[];
  readonly idempotencyKey: string;
  readonly scimOperation?: ScimOperation;
  readonly patchMode?: "incremental" | "replace";
  readonly samlAssertion?: SamlAssertionPayload;
  readonly oidcAssertion?: OidcAssertionPayload;
  readonly expectedIssuer?: string;
  readonly expectedAudience?: string;
}

export interface Own19AuditQuery {
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol?: EnterpriseProtocol;
  readonly externalGroupId?: string;
  readonly limit: number;
  readonly verifyChain: boolean;
  readonly checkUserId?: string;
  readonly checkRole?: string;
}

export interface ValidationIssue {
  readonly field: string;
  readonly code: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export interface RebacTuple {
  readonly namespace: "tenant";
  readonly object: string;
  readonly relation: string;
  readonly subject: string;
  readonly externalGroupId: string;
}

export interface RebacTupleDiff {
  readonly tenantId: string;
  readonly externalGroupId: string;
  readonly roleMapping: string;
  readonly addTuples: readonly RebacTuple[];
  readonly removeTuples: readonly RebacTuple[];
  readonly activeTuples: readonly RebacTuple[];
  readonly deprovisionedUserIds: readonly string[];
  readonly propagationMs: number;
  readonly slaMet: boolean;
}

export interface AuditLogSummary {
  readonly outcome: "verified" | "synced" | "staged_degraded";
  readonly addedCount: number;
  readonly removedCount: number;
  readonly deprovisionedCount: number;
  readonly subjectId?: string;
  readonly assertionId?: string;
  readonly propagationMs?: number;
}

export interface AuditLogEntry {
  readonly sequence: number;
  readonly entryId: string;
  readonly entity: typeof ENTERPRISE_SCIM_SYNC_ENTITY;
  readonly contractVersion: typeof OWN_19_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol: EnterpriseProtocol;
  readonly operation: string;
  readonly externalGroupId: string;
  readonly roleMapping: string;
  readonly idempotencyKey: string;
  readonly degraded: boolean;
  readonly summary: AuditLogSummary;
  readonly timestamp: string;
  readonly previousHash: string;
  readonly entryHash: string;
}

export interface AuditChainVerificationResult {
  readonly valid: boolean;
  readonly checkedCount: number;
  readonly brokenAtSequence: number | null;
  readonly reason: string | null;
  readonly headHash: string;
}

export interface DegradedScimQueueItem {
  readonly queueItemId: string;
  readonly tenantId: string;
  readonly externalGroupId: string;
  readonly roleMapping: string;
  readonly idempotencyKey: string;
  readonly addTuples: readonly RebacTuple[];
  readonly removeTuples: readonly RebacTuple[];
  readonly stagedAt: string;
  readonly errorMessage: string;
}

export interface EnterpriseSsoEventData {
  readonly entity: typeof ENTERPRISE_SCIM_SYNC_ENTITY;
  readonly contractId: typeof OWN_19_CONTRACT_ID;
  readonly contractVersion: typeof OWN_19_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol: EnterpriseProtocol;
  readonly operation: string;
  readonly externalGroupId: string;
  readonly roleMapping: string;
  readonly idempotencyKey: string;
  readonly degraded: boolean;
  readonly auditEntryHash: string;
  readonly auditSequence: number;
  readonly addedTuplesCount: number;
  readonly removedTuplesCount: number;
  readonly propagationMs: number;
}

export interface CloudEventEnvelope<TData = EnterpriseSsoEventData> {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof ENTERPRISE_SSO_ROUTE;
  readonly type: typeof ENTERPRISE_SSO_EVENT_TYPE;
  readonly datacontenttype: "application/json";
  readonly subject: string;
  readonly time: string;
  readonly data: TData;
}

export interface EnterpriseOperationResponse {
  readonly ok: true;
  readonly entity: typeof ENTERPRISE_SCIM_SYNC_ENTITY;
  readonly contractId: typeof OWN_19_CONTRACT_ID;
  readonly contractVersion: typeof OWN_19_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly protocol: EnterpriseProtocol;
  readonly operation: string;
  readonly idempotencyKey: string;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly queuedItemId?: string;
  readonly ssoVerification?: {
    readonly verified: true;
    readonly subjectId: string;
    readonly issuer: string;
    readonly audience: string;
    readonly assertionId: string;
    readonly groups: readonly string[];
  };
  readonly scimSync?: RebacTupleDiff;
  readonly auditEntry: AuditLogEntry;
  readonly event: CloudEventEnvelope;
}

export interface EnterpriseErrorResponse {
  readonly ok: false;
  readonly entity: typeof ENTERPRISE_SCIM_SYNC_ENTITY;
  readonly contractVersion: typeof OWN_19_SCHEMA_VERSION;
  readonly errorCode:
    | "VALIDATION_ERROR"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "SSO_ASSERTION_INVALID"
    | "METHOD_NOT_ALLOWED"
    | "INVALID_JSON";
  readonly message: string;
  readonly issues?: readonly ValidationIssue[];
}

export interface EnterpriseActionResult {
  readonly status: number;
  readonly body: EnterpriseOperationResponse | EnterpriseErrorResponse;
}

export interface AuthContext {
  readonly authenticatedTenantId: string | null;
  readonly authenticatedActorId?: string | null;
}

export type RebacTransport = (diff: RebacTupleDiff) => Promise<void> | void;
export type CloudEventListener = (event: CloudEventEnvelope) => void;

export interface ExecuteEnterpriseOptions {
  readonly store?: EnterpriseScimSyncStore;
  readonly authContext: AuthContext;
  readonly rebacTransport?: RebacTransport;
  readonly onEvent?: CloudEventListener;
  readonly now?: () => Date;
}

interface IdempotencyRecord {
  readonly requestHash: string;
  readonly status: number;
  readonly response: EnterpriseOperationResponse;
}

interface TenantBucket {
  readonly groupTuples: Map<string, Map<string, RebacTuple>>;
  readonly auditLog: AuditLogEntry[];
  readonly idempotencyRecords: Map<string, IdempotencyRecord>;
  readonly degradedQueue: DegradedScimQueueItem[];
  readonly emittedEvents: CloudEventEnvelope[];
}

export interface EnterpriseScimSyncStore {
  readonly entity: typeof ENTERPRISE_SCIM_SYNC_ENTITY;
  readonly getGroupTuples: (
    tenantId: string,
    externalGroupId: string
  ) => readonly RebacTuple[];
  readonly getAllTenantTuples: (tenantId: string) => readonly RebacTuple[];
  readonly setGroupTuples: (
    tenantId: string,
    externalGroupId: string,
    tuples: readonly RebacTuple[]
  ) => void;
  readonly hasRebacAccess: (
    tenantId: string,
    userId: string,
    relation?: string
  ) => boolean;
  readonly appendAuditEntry: (
    tenantId: string,
    draft: Omit<
      AuditLogEntry,
      | "sequence"
      | "entryId"
      | "entity"
      | "contractVersion"
      | "previousHash"
      | "entryHash"
    >
  ) => AuditLogEntry;
  readonly getAuditLog: (
    tenantId: string,
    filters?: {
      readonly protocol?: EnterpriseProtocol;
      readonly externalGroupId?: string;
      readonly limit?: number;
    }
  ) => readonly AuditLogEntry[];
  readonly getIdempotencyRecord: (
    tenantId: string,
    idempotencyKey: string
  ) => IdempotencyRecord | undefined;
  readonly setIdempotencyRecord: (
    tenantId: string,
    idempotencyKey: string,
    record: IdempotencyRecord
  ) => void;
  readonly enqueueDegradedDiff: (
    tenantId: string,
    item: DegradedScimQueueItem
  ) => void;
  readonly getDegradedQueue: (
    tenantId: string
  ) => readonly DegradedScimQueueItem[];
  readonly recordEvent: (tenantId: string, event: CloudEventEnvelope) => void;
  readonly getEmittedEvents: (
    tenantId: string
  ) => readonly CloudEventEnvelope[];
  readonly clear: () => void;
}

const TENANT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/;
const ROLE_MAPPING_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const stableSerialize = (value: unknown): string => {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableSerialize(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const pairs = keys
    .filter((key) => record[key] !== undefined)
    .map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`);
  return `{${pairs.join(",")}}`;
};

const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const tupleKey = (tuple: RebacTuple): string => {
  return `${tuple.object}|${tuple.relation}|${tuple.subject}`;
};

const sortTuples = (tuples: readonly RebacTuple[]): readonly RebacTuple[] => {
  return [...tuples].sort((a, b) => {
    const keyA = tupleKey(a);
    const keyB = tupleKey(b);
    if (keyA < keyB) {
      return -1;
    }
    if (keyA > keyB) {
      return 1;
    }
    return 0;
  });
};

export const computeAuditEntryHash = (
  entry: Omit<AuditLogEntry, "entryHash">
): string => {
  const canonical = stableSerialize({
    sequence: entry.sequence,
    entryId: entry.entryId,
    entity: entry.entity,
    contractVersion: entry.contractVersion,
    tenantId: entry.tenantId,
    actorId: entry.actorId,
    protocol: entry.protocol,
    operation: entry.operation,
    externalGroupId: entry.externalGroupId,
    roleMapping: entry.roleMapping,
    idempotencyKey: entry.idempotencyKey,
    degraded: entry.degraded,
    summary: entry.summary,
    timestamp: entry.timestamp,
    previousHash: entry.previousHash,
  });
  return sha256Hex(canonical);
};

export const verifyImmutableAuditChain = (
  entries: readonly AuditLogEntry[]
): AuditChainVerificationResult => {
  if (entries.length === 0) {
    return {
      valid: true,
      checkedCount: 0,
      brokenAtSequence: null,
      reason: null,
      headHash: GENESIS_AUDIT_HASH,
    };
  }

  let expectedPreviousHash = GENESIS_AUDIT_HASH;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const expectedSequence = index + 1;

    if (entry.sequence !== expectedSequence) {
      return {
        valid: false,
        checkedCount: index,
        brokenAtSequence: entry.sequence,
        reason: `Expected sequence ${expectedSequence} but found ${entry.sequence}`,
        headHash: expectedPreviousHash,
      };
    }

    if (entry.previousHash !== expectedPreviousHash) {
      return {
        valid: false,
        checkedCount: index,
        brokenAtSequence: entry.sequence,
        reason: `Previous hash mismatch at sequence ${entry.sequence}`,
        headHash: expectedPreviousHash,
      };
    }

    const recomputedHash = computeAuditEntryHash({
      sequence: entry.sequence,
      entryId: entry.entryId,
      entity: entry.entity,
      contractVersion: entry.contractVersion,
      tenantId: entry.tenantId,
      actorId: entry.actorId,
      protocol: entry.protocol,
      operation: entry.operation,
      externalGroupId: entry.externalGroupId,
      roleMapping: entry.roleMapping,
      idempotencyKey: entry.idempotencyKey,
      degraded: entry.degraded,
      summary: entry.summary,
      timestamp: entry.timestamp,
      previousHash: entry.previousHash,
    });

    if (entry.entryHash !== recomputedHash) {
      return {
        valid: false,
        checkedCount: index,
        brokenAtSequence: entry.sequence,
        reason: `SHA-256 entry hash mismatch at sequence ${entry.sequence}`,
        headHash: expectedPreviousHash,
      };
    }

    expectedPreviousHash = entry.entryHash;
  }

  return {
    valid: true,
    checkedCount: entries.length,
    brokenAtSequence: null,
    reason: null,
    headHash: expectedPreviousHash,
  };
};

export const createEnterpriseScimSyncStore = (): EnterpriseScimSyncStore => {
  const buckets = new Map<string, TenantBucket>();

  const getOrCreateBucket = (tenantId: string): TenantBucket => {
    const existing = buckets.get(tenantId);
    if (existing) {
      return existing;
    }
    const created: TenantBucket = {
      groupTuples: new Map(),
      auditLog: [],
      idempotencyRecords: new Map(),
      degradedQueue: [],
      emittedEvents: [],
    };
    buckets.set(tenantId, created);
    return created;
  };

  return {
    entity: ENTERPRISE_SCIM_SYNC_ENTITY,

    getGroupTuples: (tenantId, externalGroupId) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return [];
      }
      const groupMap = bucket.groupTuples.get(externalGroupId);
      if (!groupMap) {
        return [];
      }
      return sortTuples(Array.from(groupMap.values()));
    },

    getAllTenantTuples: (tenantId) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return [];
      }
      const all: RebacTuple[] = [];
      for (const groupMap of bucket.groupTuples.values()) {
        for (const tuple of groupMap.values()) {
          all.push(tuple);
        }
      }
      return sortTuples(all);
    },

    setGroupTuples: (tenantId, externalGroupId, tuples) => {
      const bucket = getOrCreateBucket(tenantId);
      if (tuples.length === 0) {
        bucket.groupTuples.delete(externalGroupId);
        return;
      }
      const nextMap = new Map<string, RebacTuple>();
      for (const tuple of tuples) {
        nextMap.set(tupleKey(tuple), tuple);
      }
      bucket.groupTuples.set(externalGroupId, nextMap);
    },

    hasRebacAccess: (tenantId, userId, relation) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return false;
      }
      const targetSubject = `user:${userId}`;
      const targetObject = `tenant:${tenantId}`;
      for (const groupMap of bucket.groupTuples.values()) {
        for (const tuple of groupMap.values()) {
          if (
            tuple.object === targetObject &&
            tuple.subject === targetSubject &&
            (relation === undefined || tuple.relation === relation)
          ) {
            return true;
          }
        }
      }
      return false;
    },

    appendAuditEntry: (tenantId, draft) => {
      const bucket = getOrCreateBucket(tenantId);
      const sequence = bucket.auditLog.length + 1;
      const previousHash =
        bucket.auditLog.length === 0
          ? GENESIS_AUDIT_HASH
          : bucket.auditLog[bucket.auditLog.length - 1].entryHash;
      const entryId = `audit_${tenantId}_${sequence}_${sha256Hex(`${draft.idempotencyKey}:${sequence}:${draft.timestamp}`).slice(0, 12)}`;
      const unsignedEntry: Omit<AuditLogEntry, "entryHash"> = {
        sequence,
        entryId,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        tenantId: draft.tenantId,
        actorId: draft.actorId,
        protocol: draft.protocol,
        operation: draft.operation,
        externalGroupId: draft.externalGroupId,
        roleMapping: draft.roleMapping,
        idempotencyKey: draft.idempotencyKey,
        degraded: draft.degraded,
        summary: draft.summary,
        timestamp: draft.timestamp,
        previousHash,
      };
      const entryHash = computeAuditEntryHash(unsignedEntry);
      const fullEntry: AuditLogEntry = {
        ...unsignedEntry,
        entryHash,
      };
      bucket.auditLog.push(fullEntry);
      return fullEntry;
    },

    getAuditLog: (tenantId, filters) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return [];
      }
      let entries: readonly AuditLogEntry[] = bucket.auditLog;
      if (filters?.protocol) {
        entries = entries.filter(
          (entry) => entry.protocol === filters.protocol
        );
      }
      if (filters?.externalGroupId) {
        entries = entries.filter(
          (entry) => entry.externalGroupId === filters.externalGroupId
        );
      }
      if (filters?.limit !== undefined && filters.limit > 0) {
        entries = entries.slice(-filters.limit);
      }
      return [...entries];
    },

    getIdempotencyRecord: (tenantId, idempotencyKey) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return undefined;
      }
      return bucket.idempotencyRecords.get(idempotencyKey);
    },

    setIdempotencyRecord: (tenantId, idempotencyKey, record) => {
      const bucket = getOrCreateBucket(tenantId);
      bucket.idempotencyRecords.set(idempotencyKey, record);
    },

    enqueueDegradedDiff: (tenantId, item) => {
      const bucket = getOrCreateBucket(tenantId);
      bucket.degradedQueue.push(item);
    },

    getDegradedQueue: (tenantId) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return [];
      }
      return [...bucket.degradedQueue];
    },

    recordEvent: (tenantId, event) => {
      const bucket = getOrCreateBucket(tenantId);
      bucket.emittedEvents.push(event);
    },

    getEmittedEvents: (tenantId) => {
      const bucket = buckets.get(tenantId);
      if (!bucket) {
        return [];
      }
      return [...bucket.emittedEvents];
    },

    clear: () => {
      buckets.clear();
    },
  };
};

export const defaultEnterpriseScimSyncStore = createEnterpriseScimSyncStore();

export const resetDefaultEnterpriseScimSyncStore = (): void => {
  defaultEnterpriseScimSyncStore.clear();
};

const validateScimMembers = (
  rawMembers: unknown,
  issues: ValidationIssue[]
): ScimGroupMember[] => {
  if (!Array.isArray(rawMembers)) {
    issues.push({
      field: "members",
      code: "INVALID_TYPE",
      message: "members must be an array",
    });
    return [];
  }

  const members: ScimGroupMember[] = [];
  for (let index = 0; index < rawMembers.length; index += 1) {
    const item = rawMembers[index];
    if (!isRecord(item)) {
      issues.push({
        field: `members[${index}]`,
        code: "INVALID_TYPE",
        message: "Each member must be an object",
      });
      continue;
    }
    if (!isNonEmptyString(item.userId)) {
      issues.push({
        field: `members[${index}].userId`,
        code: "REQUIRED",
        message: "Member userId must be a non-empty string",
      });
    }
    if (typeof item.active !== "boolean") {
      issues.push({
        field: `members[${index}].active`,
        code: "INVALID_TYPE",
        message: "Member active flag must be a boolean",
      });
    }
    if (
      item.email !== undefined &&
      (!isNonEmptyString(item.email) || !EMAIL_PATTERN.test(item.email))
    ) {
      issues.push({
        field: `members[${index}].email`,
        code: "INVALID_FORMAT",
        message: "Member email must be a valid email address",
      });
    }
    if (isNonEmptyString(item.userId) && typeof item.active === "boolean") {
      members.push({
        userId: item.userId.trim(),
        active: item.active,
        email: isNonEmptyString(item.email) ? item.email.trim() : undefined,
        externalId: isNonEmptyString(item.externalId)
          ? item.externalId.trim()
          : undefined,
      });
    }
  }
  return members;
};

const validateSamlAssertion = (
  raw: unknown,
  issues: ValidationIssue[]
): SamlAssertionPayload | undefined => {
  if (!isRecord(raw)) {
    issues.push({
      field: "samlAssertion",
      code: "REQUIRED",
      message: "samlAssertion object is required for protocol 'saml'",
    });
    return undefined;
  }

  const requiredStringFields = [
    "assertionId",
    "issuer",
    "audience",
    "nameId",
    "sessionIndex",
    "notBefore",
    "notOnOrAfter",
    "signatureDigest",
  ] as const;

  for (const field of requiredStringFields) {
    if (!isNonEmptyString(raw[field])) {
      issues.push({
        field: `samlAssertion.${field}`,
        code: "REQUIRED",
        message: `samlAssertion.${field} must be a non-empty string`,
      });
    }
  }

  const groups: string[] = [];
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups)) {
      issues.push({
        field: "samlAssertion.groups",
        code: "INVALID_TYPE",
        message: "samlAssertion.groups must be an array of strings",
      });
    } else {
      for (const group of raw.groups) {
        if (isNonEmptyString(group)) {
          groups.push(group.trim());
        }
      }
    }
  }

  if (issues.some((issue) => issue.field.startsWith("samlAssertion."))) {
    return undefined;
  }

  return {
    assertionId: (raw.assertionId as string).trim(),
    issuer: (raw.issuer as string).trim(),
    audience: (raw.audience as string).trim(),
    nameId: (raw.nameId as string).trim(),
    sessionIndex: (raw.sessionIndex as string).trim(),
    notBefore: (raw.notBefore as string).trim(),
    notOnOrAfter: (raw.notOnOrAfter as string).trim(),
    signatureDigest: (raw.signatureDigest as string).trim(),
    groups,
    attributes: isRecord(raw.attributes)
      ? Object.fromEntries(
          Object.entries(raw.attributes).filter(
            (entry): entry is [string, string] => typeof entry[1] === "string"
          )
        )
      : undefined,
  };
};

const validateOidcAssertion = (
  raw: unknown,
  issues: ValidationIssue[]
): OidcAssertionPayload | undefined => {
  if (!isRecord(raw)) {
    issues.push({
      field: "oidcAssertion",
      code: "REQUIRED",
      message: "oidcAssertion object is required for protocol 'oidc'",
    });
    return undefined;
  }

  const requiredStringFields = [
    "tokenId",
    "issuer",
    "audience",
    "subject",
    "email",
    "nonce",
    "signatureDigest",
  ] as const;

  for (const field of requiredStringFields) {
    if (!isNonEmptyString(raw[field])) {
      issues.push({
        field: `oidcAssertion.${field}`,
        code: "REQUIRED",
        message: `oidcAssertion.${field} must be a non-empty string`,
      });
    }
  }

  if (isNonEmptyString(raw.email) && !EMAIL_PATTERN.test(raw.email)) {
    issues.push({
      field: "oidcAssertion.email",
      code: "INVALID_FORMAT",
      message: "oidcAssertion.email must be a valid email address",
    });
  }

  if (typeof raw.issuedAt !== "number" || !Number.isFinite(raw.issuedAt)) {
    issues.push({
      field: "oidcAssertion.issuedAt",
      code: "INVALID_TYPE",
      message: "oidcAssertion.issuedAt must be a finite epoch seconds number",
    });
  }

  if (typeof raw.expiresAt !== "number" || !Number.isFinite(raw.expiresAt)) {
    issues.push({
      field: "oidcAssertion.expiresAt",
      code: "INVALID_TYPE",
      message: "oidcAssertion.expiresAt must be a finite epoch seconds number",
    });
  }

  const groups: string[] = [];
  if (raw.groups !== undefined) {
    if (!Array.isArray(raw.groups)) {
      issues.push({
        field: "oidcAssertion.groups",
        code: "INVALID_TYPE",
        message: "oidcAssertion.groups must be an array of strings",
      });
    } else {
      for (const group of raw.groups) {
        if (isNonEmptyString(group)) {
          groups.push(group.trim());
        }
      }
    }
  }

  if (issues.some((issue) => issue.field.startsWith("oidcAssertion."))) {
    return undefined;
  }

  return {
    tokenId: (raw.tokenId as string).trim(),
    issuer: (raw.issuer as string).trim(),
    audience: (raw.audience as string).trim(),
    subject: (raw.subject as string).trim(),
    email: (raw.email as string).trim(),
    nonce: (raw.nonce as string).trim(),
    issuedAt: raw.issuedAt as number,
    expiresAt: raw.expiresAt as number,
    signatureDigest: (raw.signatureDigest as string).trim(),
    groups,
  };
};

export const validateOwn19Payload = (
  input: unknown,
  defaultScimOp?: ScimOperation
): ValidationResult<Own19RequestPayload> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      issues: [
        {
          field: "body",
          code: "INVALID_TYPE",
          message: "Request payload must be a JSON object",
        },
      ],
    };
  }

  const issues: ValidationIssue[] = [];

  if (input.contractVersion !== OWN_19_SCHEMA_VERSION) {
    issues.push({
      field: "contractVersion",
      code: "INVALID_CONTRACT",
      message: `contractVersion must be '${OWN_19_SCHEMA_VERSION}'`,
    });
  }

  if (
    !isNonEmptyString(input.tenantId) ||
    !TENANT_ID_PATTERN.test(input.tenantId)
  ) {
    issues.push({
      field: "tenantId",
      code: "INVALID_TENANT_ID",
      message: "tenantId must match /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,127}$/",
    });
  }

  if (!isNonEmptyString(input.actorId)) {
    issues.push({
      field: "actorId",
      code: "REQUIRED",
      message: "actorId must be a non-empty string",
    });
  }

  const protocol = input.protocol;
  if (protocol !== "saml" && protocol !== "oidc" && protocol !== "scim") {
    issues.push({
      field: "protocol",
      code: "INVALID_ENUM",
      message: "protocol must be one of 'saml', 'oidc', or 'scim'",
    });
  }

  if (
    !isNonEmptyString(input.idempotencyKey) ||
    input.idempotencyKey.trim().length < 4
  ) {
    issues.push({
      field: "idempotencyKey",
      code: "REQUIRED",
      message: "idempotencyKey must be a non-empty string (min 4 characters)",
    });
  }

  const externalGroupId = isNonEmptyString(input.externalGroupId)
    ? input.externalGroupId.trim()
    : "";
  const roleMapping = isNonEmptyString(input.roleMapping)
    ? input.roleMapping.trim()
    : "";

  if (protocol === "scim") {
    if (externalGroupId.length === 0) {
      issues.push({
        field: "externalGroupId",
        code: "REQUIRED",
        message: "externalGroupId is required for SCIM operations",
      });
    }
    if (!ROLE_MAPPING_PATTERN.test(roleMapping)) {
      issues.push({
        field: "roleMapping",
        code: "INVALID_ROLE_MAPPING",
        message:
          "roleMapping must be a valid snake_case ReBAC relation for SCIM operations",
      });
    }
  } else if (
    roleMapping.length > 0 &&
    !ROLE_MAPPING_PATTERN.test(roleMapping)
  ) {
    issues.push({
      field: "roleMapping",
      code: "INVALID_ROLE_MAPPING",
      message: "roleMapping must be a valid snake_case ReBAC relation",
    });
  }

  const members =
    input.members === undefined && protocol !== "scim"
      ? []
      : validateScimMembers(input.members, issues);

  let scimOperation: ScimOperation | undefined;
  if (protocol === "scim") {
    const rawOp = input.scimOperation ?? defaultScimOp ?? "POST";
    if (rawOp !== "POST" && rawOp !== "PATCH" && rawOp !== "DELETE") {
      issues.push({
        field: "scimOperation",
        code: "INVALID_ENUM",
        message: "scimOperation must be 'POST', 'PATCH', or 'DELETE'",
      });
    } else {
      scimOperation = rawOp;
    }
  }

  let patchMode: "incremental" | "replace" | undefined;
  if (input.patchMode !== undefined) {
    if (input.patchMode !== "incremental" && input.patchMode !== "replace") {
      issues.push({
        field: "patchMode",
        code: "INVALID_ENUM",
        message: "patchMode must be 'incremental' or 'replace'",
      });
    } else {
      patchMode = input.patchMode;
    }
  }

  const samlAssertion =
    protocol === "saml"
      ? validateSamlAssertion(input.samlAssertion, issues)
      : undefined;

  const oidcAssertion =
    protocol === "oidc"
      ? validateOidcAssertion(input.oidcAssertion, issues)
      : undefined;

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    data: {
      contractVersion: OWN_19_SCHEMA_VERSION,
      tenantId: (input.tenantId as string).trim(),
      actorId: (input.actorId as string).trim(),
      protocol: protocol as EnterpriseProtocol,
      externalGroupId,
      roleMapping,
      members,
      idempotencyKey: (input.idempotencyKey as string).trim(),
      scimOperation,
      patchMode,
      samlAssertion,
      oidcAssertion,
      expectedIssuer: isNonEmptyString(input.expectedIssuer)
        ? input.expectedIssuer.trim()
        : undefined,
      expectedAudience: isNonEmptyString(input.expectedAudience)
        ? input.expectedAudience.trim()
        : undefined,
    },
  };
};

export const validateOwn19AuditQuery = (
  url: URL,
  fallbackActorId?: string | null
): ValidationResult<Own19AuditQuery> => {
  const issues: ValidationIssue[] = [];
  const tenantId = url.searchParams.get("tenantId")?.trim() ?? "";
  const actorId =
    url.searchParams.get("actorId")?.trim() ?? fallbackActorId?.trim() ?? "";
  const protocolParam = url.searchParams.get("protocol")?.trim();
  const externalGroupId =
    url.searchParams.get("externalGroupId")?.trim() || undefined;
  const limitParam = url.searchParams.get("limit")?.trim();
  const verifyChainParam = url.searchParams.get("verifyChain")?.trim();
  const checkUserId = url.searchParams.get("checkUserId")?.trim() || undefined;
  const checkRole = url.searchParams.get("checkRole")?.trim() || undefined;

  if (!TENANT_ID_PATTERN.test(tenantId)) {
    issues.push({
      field: "tenantId",
      code: "INVALID_TENANT_ID",
      message: "tenantId query parameter is required and must be valid",
    });
  }

  if (actorId.length === 0) {
    issues.push({
      field: "actorId",
      code: "REQUIRED",
      message: "actorId query parameter or x-actor-id header is required",
    });
  }

  let protocol: EnterpriseProtocol | undefined;
  if (protocolParam && protocolParam.length > 0) {
    if (
      protocolParam !== "saml" &&
      protocolParam !== "oidc" &&
      protocolParam !== "scim"
    ) {
      issues.push({
        field: "protocol",
        code: "INVALID_ENUM",
        message: "protocol must be 'saml', 'oidc', or 'scim'",
      });
    } else {
      protocol = protocolParam;
    }
  }

  let limit = 100;
  if (limitParam && limitParam.length > 0) {
    const parsed = Number.parseInt(limitParam, 10);
    if (Number.isNaN(parsed) || parsed < 1 || parsed > 500) {
      issues.push({
        field: "limit",
        code: "OUT_OF_RANGE",
        message: "limit must be an integer between 1 and 500",
      });
    } else {
      limit = parsed;
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    data: {
      tenantId,
      actorId,
      protocol,
      externalGroupId,
      limit,
      verifyChain: verifyChainParam !== "false",
      checkUserId,
      checkRole,
    },
  };
};

export const verifySamlAssertion = (
  assertion: SamlAssertionPayload,
  now: Date,
  expectedIssuer?: string,
  expectedAudience?: string
):
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string } => {
  const notBeforeMs = Date.parse(assertion.notBefore);
  const notOnOrAfterMs = Date.parse(assertion.notOnOrAfter);
  const nowMs = now.getTime();

  if (Number.isNaN(notBeforeMs) || Number.isNaN(notOnOrAfterMs)) {
    return {
      valid: false,
      reason: "SAML assertion timestamps are not valid ISO-8601 dates",
    };
  }
  if (notBeforeMs >= notOnOrAfterMs) {
    return {
      valid: false,
      reason: "SAML assertion notBefore must precede notOnOrAfter",
    };
  }
  if (nowMs < notBeforeMs) {
    return {
      valid: false,
      reason: "SAML assertion is not yet valid (notBefore in future)",
    };
  }
  if (nowMs >= notOnOrAfterMs) {
    return {
      valid: false,
      reason: "SAML assertion has expired (notOnOrAfter exceeded)",
    };
  }
  if (assertion.signatureDigest.length < 16) {
    return {
      valid: false,
      reason: "SAML assertion signatureDigest is too short",
    };
  }
  if (expectedIssuer && assertion.issuer !== expectedIssuer) {
    return {
      valid: false,
      reason: `SAML issuer '${assertion.issuer}' does not match expected '${expectedIssuer}'`,
    };
  }
  if (expectedAudience && assertion.audience !== expectedAudience) {
    return {
      valid: false,
      reason: `SAML audience '${assertion.audience}' does not match expected '${expectedAudience}'`,
    };
  }
  return { valid: true };
};

export const verifyOidcAssertion = (
  assertion: OidcAssertionPayload,
  now: Date,
  expectedIssuer?: string,
  expectedAudience?: string
):
  | { readonly valid: true }
  | { readonly valid: false; readonly reason: string } => {
  const nowSec = Math.floor(now.getTime() / 1000);
  if (assertion.issuedAt >= assertion.expiresAt) {
    return {
      valid: false,
      reason: "OIDC token issuedAt must precede expiresAt",
    };
  }
  if (nowSec < assertion.issuedAt) {
    return { valid: false, reason: "OIDC token issuedAt is in the future" };
  }
  if (nowSec >= assertion.expiresAt) {
    return { valid: false, reason: "OIDC token has expired" };
  }
  if (assertion.signatureDigest.length < 16) {
    return { valid: false, reason: "OIDC token signatureDigest is too short" };
  }
  if (expectedIssuer && assertion.issuer !== expectedIssuer) {
    return {
      valid: false,
      reason: `OIDC issuer '${assertion.issuer}' does not match expected '${expectedIssuer}'`,
    };
  }
  if (expectedAudience && assertion.audience !== expectedAudience) {
    return {
      valid: false,
      reason: `OIDC audience '${assertion.audience}' does not match expected '${expectedAudience}'`,
    };
  }
  return { valid: true };
};

export const syncScimGroupToRebacTuples = (
  store: EnterpriseScimSyncStore,
  params: {
    readonly tenantId: string;
    readonly externalGroupId: string;
    readonly roleMapping: string;
    readonly operation: ScimOperation;
    readonly patchMode?: "incremental" | "replace";
    readonly members: readonly ScimGroupMember[];
  }
): RebacTupleDiff => {
  const startedAt = performance.now();
  const previousTuples = store.getGroupTuples(
    params.tenantId,
    params.externalGroupId
  );
  const previousMap = new Map<string, RebacTuple>();
  for (const tuple of previousTuples) {
    previousMap.set(tupleKey(tuple), tuple);
  }

  const desiredMap = new Map<string, RebacTuple>();
  const targetObject = `tenant:${params.tenantId}`;

  const makeTuple = (userId: string): RebacTuple => {
    return {
      namespace: "tenant",
      object: targetObject,
      relation: params.roleMapping,
      subject: `user:${userId}`,
      externalGroupId: params.externalGroupId,
    };
  };

  if (params.operation === "POST") {
    for (const member of params.members) {
      if (member.active) {
        const tuple = makeTuple(member.userId);
        desiredMap.set(tupleKey(tuple), tuple);
      }
    }
  } else if (params.operation === "PATCH") {
    if (params.patchMode === "replace") {
      for (const member of params.members) {
        if (member.active) {
          const tuple = makeTuple(member.userId);
          desiredMap.set(tupleKey(tuple), tuple);
        }
      }
    } else {
      for (const [key, tuple] of previousMap.entries()) {
        desiredMap.set(key, tuple);
      }
      for (const member of params.members) {
        const tuple = makeTuple(member.userId);
        const key = tupleKey(tuple);
        if (member.active) {
          desiredMap.set(key, tuple);
        } else {
          desiredMap.delete(key);
        }
      }
    }
  } else if (params.operation === "DELETE") {
    if (params.members.length > 0) {
      for (const [key, tuple] of previousMap.entries()) {
        desiredMap.set(key, tuple);
      }
      for (const member of params.members) {
        const tuple = makeTuple(member.userId);
        desiredMap.delete(tupleKey(tuple));
      }
    }
    // When DELETE has an empty members list, desiredMap stays empty to deprovision the entire group.
  }

  const addList: RebacTuple[] = [];
  const removeList: RebacTuple[] = [];

  for (const [key, tuple] of desiredMap.entries()) {
    if (!previousMap.has(key)) {
      addList.push(tuple);
    }
  }

  for (const [key, tuple] of previousMap.entries()) {
    if (!desiredMap.has(key)) {
      removeList.push(tuple);
    }
  }

  const sortedActive = sortTuples(Array.from(desiredMap.values()));
  const sortedAdds = sortTuples(addList);
  const sortedRemoves = sortTuples(removeList);

  // Atomic commit to tenant-scoped store so deprovisioned users lose access immediately.
  store.setGroupTuples(params.tenantId, params.externalGroupId, sortedActive);

  const deprovisionedUserIds = sortedRemoves
    .map((tuple) => tuple.subject.replace(/^user:/, ""))
    .filter((userId, index, arr) => arr.indexOf(userId) === index);

  const propagationMs = Number((performance.now() - startedAt).toFixed(4));

  return {
    tenantId: params.tenantId,
    externalGroupId: params.externalGroupId,
    roleMapping: params.roleMapping,
    addTuples: sortedAdds,
    removeTuples: sortedRemoves,
    activeTuples: sortedActive,
    deprovisionedUserIds,
    propagationMs,
    slaMet: propagationMs < SCIM_PROPAGATION_SLA_MS,
  };
};

const emitCloudEvent = (
  store: EnterpriseScimSyncStore,
  params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly protocol: EnterpriseProtocol;
    readonly operation: string;
    readonly externalGroupId: string;
    readonly roleMapping: string;
    readonly idempotencyKey: string;
    readonly degraded: boolean;
    readonly auditEntry: AuditLogEntry;
    readonly addedTuplesCount: number;
    readonly removedTuplesCount: number;
    readonly propagationMs: number;
    readonly timestamp: string;
  },
  onEvent?: CloudEventListener
): CloudEventEnvelope => {
  const event: CloudEventEnvelope = {
    specversion: "1.0",
    id: `evt_${randomUUID()}`,
    source: ENTERPRISE_SSO_ROUTE,
    type: ENTERPRISE_SSO_EVENT_TYPE,
    datacontenttype: "application/json",
    subject: `${params.tenantId}:${params.protocol}:${params.externalGroupId || params.actorId}`,
    time: params.timestamp,
    data: {
      entity: ENTERPRISE_SCIM_SYNC_ENTITY,
      contractId: OWN_19_CONTRACT_ID,
      contractVersion: OWN_19_SCHEMA_VERSION,
      tenantId: params.tenantId,
      actorId: params.actorId,
      protocol: params.protocol,
      operation: params.operation,
      externalGroupId: params.externalGroupId,
      roleMapping: params.roleMapping,
      idempotencyKey: params.idempotencyKey,
      degraded: params.degraded,
      auditEntryHash: params.auditEntry.entryHash,
      auditSequence: params.auditEntry.sequence,
      addedTuplesCount: params.addedTuplesCount,
      removedTuplesCount: params.removedTuplesCount,
      propagationMs: params.propagationMs,
    },
  };
  store.recordEvent(params.tenantId, event);
  if (onEvent) {
    onEvent(event);
  }
  return event;
};

const enforceTenantIsolation = (
  authContext: AuthContext,
  targetTenantId: string
): EnterpriseActionResult | null => {
  if (
    !authContext.authenticatedTenantId ||
    authContext.authenticatedTenantId !== targetTenantId
  ) {
    return {
      status: 403,
      body: {
        ok: false,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        errorCode: "TENANT_ACCESS_DENIED",
        message: `Access denied for tenant '${targetTenantId}'`,
      },
    };
  }
  return null;
};

export const executeEnterpriseSsoOrScimOperation = async (
  rawPayload: unknown,
  options: ExecuteEnterpriseOptions,
  defaultScimOp?: ScimOperation
): Promise<EnterpriseActionResult> => {
  const store = options.store ?? defaultEnterpriseScimSyncStore;
  const nowFn = options.now ?? (() => new Date());
  const now = nowFn();
  const timestamp = now.toISOString();

  const validation = validateOwn19Payload(rawPayload, defaultScimOp);
  if (!validation.ok) {
    return {
      status: 400,
      body: {
        ok: false,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        errorCode: "VALIDATION_ERROR",
        message: "OWN-19 schema validation failed",
        issues: validation.issues,
      },
    };
  }

  const payload = validation.data;

  // [SES-1] Strict ReBAC tenant isolation & IDOR protection
  const tenantDenial = enforceTenantIsolation(
    options.authContext,
    payload.tenantId
  );
  if (tenantDenial) {
    return tenantDenial;
  }

  // Idempotency replay & 409 conflict detection
  const requestHash = sha256Hex(stableSerialize(payload));
  const existingRecord = store.getIdempotencyRecord(
    payload.tenantId,
    payload.idempotencyKey
  );
  if (existingRecord) {
    if (existingRecord.requestHash !== requestHash) {
      return {
        status: 409,
        body: {
          ok: false,
          entity: ENTERPRISE_SCIM_SYNC_ENTITY,
          contractVersion: OWN_19_SCHEMA_VERSION,
          errorCode: "IDEMPOTENCY_CONFLICT",
          message: `Idempotency key '${payload.idempotencyKey}' was already used with a different payload`,
        },
      };
    }
    return {
      status: existingRecord.status,
      body: {
        ...existingRecord.response,
        idempotentReplay: true,
      },
    };
  }

  if (payload.protocol === "saml" && payload.samlAssertion) {
    const startedAt = performance.now();
    const check = verifySamlAssertion(
      payload.samlAssertion,
      now,
      payload.expectedIssuer,
      payload.expectedAudience
    );
    if (!check.valid) {
      return {
        status: 400,
        body: {
          ok: false,
          entity: ENTERPRISE_SCIM_SYNC_ENTITY,
          contractVersion: OWN_19_SCHEMA_VERSION,
          errorCode: "SSO_ASSERTION_INVALID",
          message: check.reason,
        },
      };
    }

    const propagationMs = Number((performance.now() - startedAt).toFixed(4));
    const operation = "SAML_ASSERTION_VERIFY";
    const auditEntry = store.appendAuditEntry(payload.tenantId, {
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      protocol: "saml",
      operation,
      externalGroupId: payload.externalGroupId,
      roleMapping: payload.roleMapping,
      idempotencyKey: payload.idempotencyKey,
      degraded: false,
      summary: {
        outcome: "verified",
        addedCount: 0,
        removedCount: 0,
        deprovisionedCount: 0,
        subjectId: payload.samlAssertion.nameId,
        assertionId: payload.samlAssertion.assertionId,
        propagationMs,
      },
      timestamp,
    });

    const event = emitCloudEvent(
      store,
      {
        tenantId: payload.tenantId,
        actorId: payload.actorId,
        protocol: "saml",
        operation,
        externalGroupId: payload.externalGroupId,
        roleMapping: payload.roleMapping,
        idempotencyKey: payload.idempotencyKey,
        degraded: false,
        auditEntry,
        addedTuplesCount: 0,
        removedTuplesCount: 0,
        propagationMs,
        timestamp,
      },
      options.onEvent
    );

    const response: EnterpriseOperationResponse = {
      ok: true,
      entity: ENTERPRISE_SCIM_SYNC_ENTITY,
      contractId: OWN_19_CONTRACT_ID,
      contractVersion: OWN_19_SCHEMA_VERSION,
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      protocol: "saml",
      operation,
      idempotencyKey: payload.idempotencyKey,
      idempotentReplay: false,
      degraded: false,
      ssoVerification: {
        verified: true,
        subjectId: payload.samlAssertion.nameId,
        issuer: payload.samlAssertion.issuer,
        audience: payload.samlAssertion.audience,
        assertionId: payload.samlAssertion.assertionId,
        groups: payload.samlAssertion.groups ?? [],
      },
      auditEntry,
      event,
    };

    store.setIdempotencyRecord(payload.tenantId, payload.idempotencyKey, {
      requestHash,
      status: 200,
      response,
    });

    return { status: 200, body: response };
  }

  if (payload.protocol === "oidc" && payload.oidcAssertion) {
    const startedAt = performance.now();
    const check = verifyOidcAssertion(
      payload.oidcAssertion,
      now,
      payload.expectedIssuer,
      payload.expectedAudience
    );
    if (!check.valid) {
      return {
        status: 400,
        body: {
          ok: false,
          entity: ENTERPRISE_SCIM_SYNC_ENTITY,
          contractVersion: OWN_19_SCHEMA_VERSION,
          errorCode: "SSO_ASSERTION_INVALID",
          message: check.reason,
        },
      };
    }

    const propagationMs = Number((performance.now() - startedAt).toFixed(4));
    const operation = "OIDC_ASSERTION_VERIFY";
    const auditEntry = store.appendAuditEntry(payload.tenantId, {
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      protocol: "oidc",
      operation,
      externalGroupId: payload.externalGroupId,
      roleMapping: payload.roleMapping,
      idempotencyKey: payload.idempotencyKey,
      degraded: false,
      summary: {
        outcome: "verified",
        addedCount: 0,
        removedCount: 0,
        deprovisionedCount: 0,
        subjectId: payload.oidcAssertion.subject,
        assertionId: payload.oidcAssertion.tokenId,
        propagationMs,
      },
      timestamp,
    });

    const event = emitCloudEvent(
      store,
      {
        tenantId: payload.tenantId,
        actorId: payload.actorId,
        protocol: "oidc",
        operation,
        externalGroupId: payload.externalGroupId,
        roleMapping: payload.roleMapping,
        idempotencyKey: payload.idempotencyKey,
        degraded: false,
        auditEntry,
        addedTuplesCount: 0,
        removedTuplesCount: 0,
        propagationMs,
        timestamp,
      },
      options.onEvent
    );

    const response: EnterpriseOperationResponse = {
      ok: true,
      entity: ENTERPRISE_SCIM_SYNC_ENTITY,
      contractId: OWN_19_CONTRACT_ID,
      contractVersion: OWN_19_SCHEMA_VERSION,
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      protocol: "oidc",
      operation,
      idempotencyKey: payload.idempotencyKey,
      idempotentReplay: false,
      degraded: false,
      ssoVerification: {
        verified: true,
        subjectId: payload.oidcAssertion.subject,
        issuer: payload.oidcAssertion.issuer,
        audience: payload.oidcAssertion.audience,
        assertionId: payload.oidcAssertion.tokenId,
        groups: payload.oidcAssertion.groups ?? [],
      },
      auditEntry,
      event,
    };

    store.setIdempotencyRecord(payload.tenantId, payload.idempotencyKey, {
      requestHash,
      status: 200,
      response,
    });

    return { status: 200, body: response };
  }

  // SCIM 2.0 provisioning & deprovisioning -> Atomic R22 ReBAC tuple sync
  const scimOperation = payload.scimOperation ?? "POST";
  const operation = `SCIM_${scimOperation}_GROUP_SYNC`;
  const diff = syncScimGroupToRebacTuples(store, {
    tenantId: payload.tenantId,
    externalGroupId: payload.externalGroupId,
    roleMapping: payload.roleMapping,
    operation: scimOperation,
    patchMode: payload.patchMode,
    members: payload.members,
  });

  // [SES-2] Upstream R22 ReBAC sync with degraded local durable queue fallback
  let degraded = false;
  let queuedItemId: string | undefined;

  if (options.rebacTransport) {
    try {
      await options.rebacTransport(diff);
    } catch (error: unknown) {
      degraded = true;
      queuedItemId = `dq_${randomUUID()}`;
      const errorMessage =
        error instanceof Error
          ? error.message
          : "Upstream R22 ReBAC unavailable";
      store.enqueueDegradedDiff(payload.tenantId, {
        queueItemId: queuedItemId,
        tenantId: payload.tenantId,
        externalGroupId: payload.externalGroupId,
        roleMapping: payload.roleMapping,
        idempotencyKey: payload.idempotencyKey,
        addTuples: diff.addTuples,
        removeTuples: diff.removeTuples,
        stagedAt: timestamp,
        errorMessage,
      });
    }
  }

  const auditEntry = store.appendAuditEntry(payload.tenantId, {
    tenantId: payload.tenantId,
    actorId: payload.actorId,
    protocol: "scim",
    operation,
    externalGroupId: payload.externalGroupId,
    roleMapping: payload.roleMapping,
    idempotencyKey: payload.idempotencyKey,
    degraded,
    summary: {
      outcome: degraded ? "staged_degraded" : "synced",
      addedCount: diff.addTuples.length,
      removedCount: diff.removeTuples.length,
      deprovisionedCount: diff.deprovisionedUserIds.length,
      propagationMs: diff.propagationMs,
    },
    timestamp,
  });

  const event = emitCloudEvent(
    store,
    {
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      protocol: "scim",
      operation,
      externalGroupId: payload.externalGroupId,
      roleMapping: payload.roleMapping,
      idempotencyKey: payload.idempotencyKey,
      degraded,
      auditEntry,
      addedTuplesCount: diff.addTuples.length,
      removedTuplesCount: diff.removeTuples.length,
      propagationMs: diff.propagationMs,
      timestamp,
    },
    options.onEvent
  );

  const status = degraded ? 202 : 200;
  const response: EnterpriseOperationResponse = {
    ok: true,
    entity: ENTERPRISE_SCIM_SYNC_ENTITY,
    contractId: OWN_19_CONTRACT_ID,
    contractVersion: OWN_19_SCHEMA_VERSION,
    tenantId: payload.tenantId,
    actorId: payload.actorId,
    protocol: "scim",
    operation,
    idempotencyKey: payload.idempotencyKey,
    idempotentReplay: false,
    degraded,
    queuedItemId,
    scimSync: diff,
    auditEntry,
    event,
  };

  store.setIdempotencyRecord(payload.tenantId, payload.idempotencyKey, {
    requestHash,
    status,
    response,
  });

  return { status, body: response };
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-own-contract": OWN_19_CONTRACT_ID,
      "x-own-schema": OWN_19_SCHEMA_VERSION,
    },
  });
};

export interface RouteHandlerArgs {
  readonly request: Request;
}

export interface RouteHandlerOptions {
  readonly store?: EnterpriseScimSyncStore;
  readonly rebacTransport?: RebacTransport;
  readonly onEvent?: CloudEventListener;
  readonly now?: () => Date;
}

export const handleEnterpriseSsoLoader = async (
  args: RouteHandlerArgs,
  options?: RouteHandlerOptions
): Promise<Response> => {
  const store = options?.store ?? defaultEnterpriseScimSyncStore;
  const url = new URL(args.request.url);
  const authenticatedTenantId = args.request.headers.get(
    "x-authenticated-tenant-id"
  );
  const headerActorId = args.request.headers.get("x-actor-id");

  const validation = validateOwn19AuditQuery(url, headerActorId);
  if (!validation.ok) {
    return jsonResponse(
      {
        ok: false,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        errorCode: "VALIDATION_ERROR",
        message: "OWN-19 audit query validation failed",
        issues: validation.issues,
      } satisfies EnterpriseErrorResponse,
      400
    );
  }

  const query = validation.data;
  const tenantDenial = enforceTenantIsolation(
    { authenticatedTenantId, authenticatedActorId: headerActorId },
    query.tenantId
  );
  if (tenantDenial) {
    return jsonResponse(tenantDenial.body, tenantDenial.status);
  }

  const fullAuditLog = store.getAuditLog(query.tenantId);
  const filteredAuditLog = store.getAuditLog(query.tenantId, {
    protocol: query.protocol,
    externalGroupId: query.externalGroupId,
    limit: query.limit,
  });

  const chainVerification = query.verifyChain
    ? verifyImmutableAuditChain(fullAuditLog)
    : undefined;

  const activeTuples = query.externalGroupId
    ? store.getGroupTuples(query.tenantId, query.externalGroupId)
    : store.getAllTenantTuples(query.tenantId);

  const accessCheck = query.checkUserId
    ? {
        userId: query.checkUserId,
        role: query.checkRole ?? null,
        allowed: store.hasRebacAccess(
          query.tenantId,
          query.checkUserId,
          query.checkRole
        ),
      }
    : undefined;

  return jsonResponse(
    {
      ok: true,
      entity: ENTERPRISE_SCIM_SYNC_ENTITY,
      contractId: OWN_19_CONTRACT_ID,
      contractVersion: OWN_19_SCHEMA_VERSION,
      tenantId: query.tenantId,
      actorId: query.actorId,
      auditEntries: filteredAuditLog,
      chainVerification,
      activeTuples,
      degradedQueueDepth: store.getDegradedQueue(query.tenantId).length,
      accessCheck,
    },
    200
  );
};

export const handleEnterpriseSsoAction = async (
  args: RouteHandlerArgs,
  options?: RouteHandlerOptions
): Promise<Response> => {
  const method = args.request.method.toUpperCase();
  if (method !== "POST" && method !== "PATCH" && method !== "DELETE") {
    return jsonResponse(
      {
        ok: false,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        errorCode: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not allowed; expected POST, PATCH, or DELETE`,
      } satisfies EnterpriseErrorResponse,
      405
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await args.request.json();
  } catch {
    return jsonResponse(
      {
        ok: false,
        entity: ENTERPRISE_SCIM_SYNC_ENTITY,
        contractVersion: OWN_19_SCHEMA_VERSION,
        errorCode: "INVALID_JSON",
        message: "Request body must be valid JSON",
      } satisfies EnterpriseErrorResponse,
      400
    );
  }

  const headerIdempotencyKey = args.request.headers.get("x-idempotency-key");
  const normalizedBody =
    isRecord(rawBody) &&
    !isNonEmptyString(rawBody.idempotencyKey) &&
    isNonEmptyString(headerIdempotencyKey)
      ? { ...rawBody, idempotencyKey: headerIdempotencyKey }
      : rawBody;

  const authenticatedTenantId = args.request.headers.get(
    "x-authenticated-tenant-id"
  );
  const authenticatedActorId = args.request.headers.get("x-actor-id");
  const simulateOutage =
    args.request.headers.get("x-simulate-rebac-outage") === "true";

  const rebacTransport: RebacTransport | undefined = simulateOutage
    ? () => {
        throw new Error("Simulated R22 ReBAC endpoint outage");
      }
    : options?.rebacTransport;

  const result = await executeEnterpriseSsoOrScimOperation(
    normalizedBody,
    {
      store: options?.store ?? defaultEnterpriseScimSyncStore,
      authContext: {
        authenticatedTenantId,
        authenticatedActorId,
      },
      rebacTransport,
      onEvent: options?.onEvent,
      now: options?.now,
    },
    method as ScimOperation
  );

  return jsonResponse(result.body, result.status);
};

import {
  createHash,
  createHmac,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { performance } from "node:perf_hooks";

export const FEDERATION_ROUTE =
  "/api/v2/rj_webstudio/cross-org-federated-sharing-data-marketplace" as const;
export const FEDERATION_ENTITY =
  "rj_webstudio_ecosystem_federation_links_f37" as const;
export const FEDERATION_EVENT_TYPE =
  "com.atelier.r05.cross_org_federated_sharing_data_marketplace.v1" as const;
export const CORE_UNIQUE_SCHEMA_VERSION = "internal.core.v1" as const;
export const FEDERATION_SLA_MS = 50;

export type FederationOperation =
  | "create_link"
  | "negotiate_handshake"
  | "revoke_link"
  | "subscribe_listing";

export type FederationLinkStatus = "active" | "revoked" | "expired";

export type FederationApiErrorCode =
  | "SCHEMA_VALIDATION_ERROR"
  | "TENANT_ACCESS_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "LINK_NOT_FOUND"
  | "LINK_REVOKED"
  | "CAPABILITY_INTERSECTION_EMPTY"
  | "FEDERATION_DISCOVERY_UNAVAILABLE"
  | "INVALID_JSON"
  | "METHOD_NOT_ALLOWED";

export interface CoreUniqueFederationRequest {
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: FederationOperation;
  readonly tenantId: string;
  readonly actorId: string;
  readonly partnerOrgId: string;
  readonly offeredCapabilities: readonly string[];
  readonly requestedCapabilities: readonly string[];
  readonly expiresAtIso: string;
  readonly idempotencyKey: string;
  readonly linkId?: string;
  readonly listingId?: string;
  readonly revocationReason?: string;
}

export interface CapabilityNegotiationInput {
  readonly tenantId: string;
  readonly partnerOrgId: string;
  readonly offeredCapabilities: readonly string[];
  readonly requestedCapabilities: readonly string[];
  readonly expiresAtIso: string;
  readonly signingSecret: string;
}

export interface CapabilityNegotiationResult {
  readonly negotiatedCapabilities: readonly string[];
  readonly grantSignature: string;
  readonly signatureAlgorithm: "HMAC-SHA256";
  readonly negotiatedAtIso: string;
  readonly durationMs: number;
  readonly withinSla: boolean;
}

export interface FederationLinkRecord {
  readonly linkId: string;
  readonly entity: typeof FEDERATION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly tenantId: string;
  readonly actorId: string;
  readonly partnerOrgId: string;
  readonly offeredCapabilities: readonly string[];
  readonly requestedCapabilities: readonly string[];
  readonly negotiatedCapabilities: readonly string[];
  readonly grantSignature: string;
  readonly signatureAlgorithm: "HMAC-SHA256";
  readonly status: FederationLinkStatus;
  readonly expiresAtIso: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly revokedAtIso: string | null;
  readonly revokedByActorId: string | null;
  readonly revocationReason: string | null;
  readonly subscribedListingIds: readonly string[];
  readonly idempotencyKey: string;
  readonly negotiationDurationMs: number;
}

export interface FederationCloudEventData {
  readonly entity: typeof FEDERATION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly operation: FederationOperation | "read_links";
  readonly tenantId: string;
  readonly actorId: string;
  readonly partnerOrgId: string;
  readonly linkId: string | null;
  readonly status: FederationLinkStatus | "denied" | "degraded";
  readonly negotiatedCapabilities: readonly string[];
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
}

export interface FederationCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof FEDERATION_ROUTE;
  readonly type: typeof FEDERATION_EVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: FederationCloudEventData;
}

export interface ValidationSuccess {
  readonly ok: true;
  readonly value: CoreUniqueFederationRequest;
}

export interface ValidationFailure {
  readonly ok: false;
  readonly errors: readonly string[];
}

export type ValidationResult = ValidationSuccess | ValidationFailure;

export interface ExecutionContext {
  readonly authenticatedTenantId: string;
  readonly discoveryAvailable?: boolean;
  readonly nowMs?: number;
}

export interface FederationActionResult {
  readonly statusCode: number;
  readonly ok: boolean;
  readonly entity: typeof FEDERATION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly code?: FederationApiErrorCode;
  readonly error?: string;
  readonly validationErrors?: readonly string[];
  readonly link?: FederationLinkRecord;
  readonly negotiation?: CapabilityNegotiationResult;
  readonly idempotentReplay?: boolean;
  readonly degraded: boolean;
  readonly readOnly?: boolean;
  readonly fallbackReason: string | null;
  readonly event?: FederationCloudEvent;
}

export interface FederationQueryResult {
  readonly statusCode: number;
  readonly ok: boolean;
  readonly entity: typeof FEDERATION_ENTITY;
  readonly schemaVersion: typeof CORE_UNIQUE_SCHEMA_VERSION;
  readonly code?: FederationApiErrorCode;
  readonly error?: string;
  readonly links?: readonly FederationLinkRecord[];
  readonly link?: FederationLinkRecord;
  readonly degraded: boolean;
  readonly readOnly: boolean;
  readonly fallbackReason: string | null;
  readonly event?: FederationCloudEvent;
}

export interface FederationAdapterOptions {
  readonly signingSecret?: string;
  readonly discoveryHealthCheck?: () => boolean;
  readonly eventSink?: (event: FederationCloudEvent) => void;
}

interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly result: FederationActionResult;
}

const VALID_OPERATIONS: ReadonlySet<string> = new Set<string>([
  "create_link",
  "negotiate_handshake",
  "revoke_link",
  "subscribe_listing",
]);

const CAPABILITY_PATTERN = /^[a-z0-9][a-z0-9._:-]{1,63}$/i;
const DEFAULT_SIGNING_SECRET = "rj-webstudio-r05-f37-federation-hmac-secret";
const DISCOVERY_FALLBACK_REASON = "PARTNER_DISCOVERY_UNAVAILABLE";

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const normalizeCapabilities = (items: readonly string[]): string[] => {
  const unique = new Set<string>();
  for (const item of items) {
    unique.add(item.trim());
  }
  return Array.from(unique).sort();
};

const buildCanonicalGrantPayload = (
  tenantId: string,
  partnerOrgId: string,
  negotiatedCapabilities: readonly string[],
  expiresAtIso: string
): string => {
  return [
    CORE_UNIQUE_SCHEMA_VERSION,
    FEDERATION_ENTITY,
    tenantId,
    partnerOrgId,
    negotiatedCapabilities.join(","),
    expiresAtIso,
  ].join("|");
};

export const signFederationGrant = (
  tenantId: string,
  partnerOrgId: string,
  negotiatedCapabilities: readonly string[],
  expiresAtIso: string,
  signingSecret: string
): string => {
  const payload = buildCanonicalGrantPayload(
    tenantId,
    partnerOrgId,
    negotiatedCapabilities,
    expiresAtIso
  );
  return createHmac("sha256", signingSecret).update(payload).digest("hex");
};

export const verifyFederationGrantSignature = (
  tenantId: string,
  partnerOrgId: string,
  negotiatedCapabilities: readonly string[],
  expiresAtIso: string,
  signatureHex: string,
  signingSecret: string
): boolean => {
  const expectedHex = signFederationGrant(
    tenantId,
    partnerOrgId,
    negotiatedCapabilities,
    expiresAtIso,
    signingSecret
  );
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(signatureHex, "hex");
  if (expectedBuf.length !== actualBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, actualBuf);
};

export const negotiateFederationCapabilities = (
  input: CapabilityNegotiationInput
): CapabilityNegotiationResult => {
  const startMs = performance.now();
  const offeredSet = new Set<string>(
    normalizeCapabilities(input.offeredCapabilities)
  );
  const requestedNormalized = normalizeCapabilities(
    input.requestedCapabilities
  );
  const intersection: string[] = [];

  for (const cap of requestedNormalized) {
    if (offeredSet.has(cap)) {
      intersection.push(cap);
    }
  }

  const grantSignature = signFederationGrant(
    input.tenantId,
    input.partnerOrgId,
    intersection,
    input.expiresAtIso,
    input.signingSecret
  );

  const durationMs = Number((performance.now() - startMs).toFixed(4));
  return {
    negotiatedCapabilities: intersection,
    grantSignature,
    signatureAlgorithm: "HMAC-SHA256",
    negotiatedAtIso: new Date().toISOString(),
    durationMs,
    withinSla: durationMs < FEDERATION_SLA_MS,
  };
};

export const validateCoreUniqueFederationPayload = (
  rawPayload: unknown,
  nowMs: number = Date.now()
): ValidationResult => {
  if (!isPlainObject(rawPayload)) {
    return {
      ok: false,
      errors: ["Payload must be a JSON object."],
    };
  }

  const errors: string[] = [];

  if (rawPayload.schemaVersion !== CORE_UNIQUE_SCHEMA_VERSION) {
    errors.push(`schemaVersion must equal '${CORE_UNIQUE_SCHEMA_VERSION}'.`);
  }

  const operation = rawPayload.operation;
  if (typeof operation !== "string" || !VALID_OPERATIONS.has(operation)) {
    errors.push(
      "operation must be one of create_link, negotiate_handshake, revoke_link, subscribe_listing."
    );
  }

  if (!isNonEmptyString(rawPayload.tenantId)) {
    errors.push("tenantId must be a non-empty string.");
  }

  if (!isNonEmptyString(rawPayload.actorId)) {
    errors.push("actorId must be a non-empty string.");
  }

  if (!isNonEmptyString(rawPayload.partnerOrgId)) {
    errors.push("partnerOrgId must be a non-empty string.");
  }

  if (
    isNonEmptyString(rawPayload.tenantId) &&
    isNonEmptyString(rawPayload.partnerOrgId) &&
    rawPayload.tenantId.trim() === rawPayload.partnerOrgId.trim()
  ) {
    errors.push(
      "partnerOrgId must differ from tenantId for cross-org federation."
    );
  }

  if (!isNonEmptyString(rawPayload.idempotencyKey)) {
    errors.push("idempotencyKey must be a non-empty string.");
  }

  if (!isNonEmptyString(rawPayload.expiresAtIso)) {
    errors.push("expiresAtIso must be a valid ISO-8601 timestamp.");
  } else {
    const parsedExpires = Date.parse(rawPayload.expiresAtIso);
    if (Number.isNaN(parsedExpires)) {
      errors.push("expiresAtIso must be a parseable ISO-8601 timestamp.");
    } else if (operation !== "revoke_link" && parsedExpires <= nowMs) {
      errors.push("expiresAtIso must be in the future.");
    }
  }

  const validateCapArray = (fieldName: string, value: unknown): string[] => {
    if (!Array.isArray(value)) {
      errors.push(`${fieldName} must be an array of capability strings.`);
      return [];
    }
    const validItems: string[] = [];
    for (const item of value) {
      if (!isNonEmptyString(item) || !CAPABILITY_PATTERN.test(item.trim())) {
        errors.push(`${fieldName} contains an invalid capability identifier.`);
      } else {
        validItems.push(item.trim());
      }
    }
    if (operation !== "revoke_link" && validItems.length === 0) {
      errors.push(`${fieldName} must contain at least one capability.`);
    }
    return normalizeCapabilities(validItems);
  };

  const offeredCapabilities = validateCapArray(
    "offeredCapabilities",
    rawPayload.offeredCapabilities
  );
  const requestedCapabilities = validateCapArray(
    "requestedCapabilities",
    rawPayload.requestedCapabilities
  );

  if (operation === "revoke_link" && !isNonEmptyString(rawPayload.linkId)) {
    errors.push("linkId is required for revoke_link.");
  }

  if (operation === "subscribe_listing") {
    if (!isNonEmptyString(rawPayload.linkId)) {
      errors.push("linkId is required for subscribe_listing.");
    }
    if (!isNonEmptyString(rawPayload.listingId)) {
      errors.push("listingId is required for subscribe_listing.");
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
    };
  }

  const validated: CoreUniqueFederationRequest = {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    operation: operation as FederationOperation,
    tenantId: (rawPayload.tenantId as string).trim(),
    actorId: (rawPayload.actorId as string).trim(),
    partnerOrgId: (rawPayload.partnerOrgId as string).trim(),
    offeredCapabilities,
    requestedCapabilities,
    expiresAtIso: (rawPayload.expiresAtIso as string).trim(),
    idempotencyKey: (rawPayload.idempotencyKey as string).trim(),
    linkId: isNonEmptyString(rawPayload.linkId)
      ? rawPayload.linkId.trim()
      : undefined,
    listingId: isNonEmptyString(rawPayload.listingId)
      ? rawPayload.listingId.trim()
      : undefined,
    revocationReason: isNonEmptyString(rawPayload.revocationReason)
      ? rawPayload.revocationReason.trim()
      : undefined,
  };

  return {
    ok: true,
    value: validated,
  };
};

const computeRequestFingerprint = (
  req: CoreUniqueFederationRequest
): string => {
  const canonical = JSON.stringify({
    schemaVersion: req.schemaVersion,
    operation: req.operation,
    tenantId: req.tenantId,
    actorId: req.actorId,
    partnerOrgId: req.partnerOrgId,
    offeredCapabilities: req.offeredCapabilities,
    requestedCapabilities: req.requestedCapabilities,
    expiresAtIso: req.expiresAtIso,
    linkId: req.linkId ?? null,
    listingId: req.listingId ?? null,
    revocationReason: req.revocationReason ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

export class CrossOrgFederationMarketplaceAdapter {
  private readonly signingSecret: string;
  private readonly discoveryHealthCheck: () => boolean;
  private readonly eventSink: ((event: FederationCloudEvent) => void) | null;
  private readonly linksById: Map<string, FederationLinkRecord>;
  private readonly idempotencyStore: Map<string, IdempotencyEntry>;
  private readonly emittedEvents: FederationCloudEvent[];

  constructor(options: FederationAdapterOptions = {}) {
    this.signingSecret = options.signingSecret ?? DEFAULT_SIGNING_SECRET;
    this.discoveryHealthCheck = options.discoveryHealthCheck ?? (() => true);
    this.eventSink = options.eventSink ?? null;
    this.linksById = new Map<string, FederationLinkRecord>();
    this.idempotencyStore = new Map<string, IdempotencyEntry>();
    this.emittedEvents = [];
  }

  public getEmittedEvents(): readonly FederationCloudEvent[] {
    return [...this.emittedEvents];
  }

  public reset(): void {
    this.linksById.clear();
    this.idempotencyStore.clear();
    this.emittedEvents.length = 0;
  }

  public getSigningSecret(): string {
    return this.signingSecret;
  }

  private emitEvent(data: FederationCloudEventData): FederationCloudEvent {
    const event: FederationCloudEvent = {
      specversion: "1.0",
      id: `evt_${randomUUID()}`,
      source: FEDERATION_ROUTE,
      type: FEDERATION_EVENT_TYPE,
      subject: `${FEDERATION_ENTITY}/${data.linkId ?? data.tenantId}`,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data,
    };
    this.emittedEvents.push(event);
    if (this.eventSink !== null) {
      this.eventSink(event);
    }
    return event;
  }

  private isDiscoveryAvailable(context: ExecutionContext): boolean {
    if (typeof context.discoveryAvailable === "boolean") {
      return context.discoveryAvailable;
    }
    return this.discoveryHealthCheck();
  }

  public queryLinks(
    authenticatedTenantId: string,
    options: {
      readonly requestedTenantId?: string;
      readonly linkId?: string;
      readonly discoveryAvailable?: boolean;
      readonly nowMs?: number;
    } = {}
  ): FederationQueryResult {
    const nowMs = options.nowMs ?? Date.now();
    if (!isNonEmptyString(authenticatedTenantId)) {
      return {
        statusCode: 403,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        error: "Missing authenticated tenant context.",
        degraded: false,
        readOnly: true,
        fallbackReason: null,
      };
    }

    const normalizedAuthTenant = authenticatedTenantId.trim();
    if (
      isNonEmptyString(options.requestedTenantId) &&
      options.requestedTenantId.trim() !== normalizedAuthTenant
    ) {
      return {
        statusCode: 403,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        error: "Cross-tenant read access denied by ReBAC isolation.",
        degraded: false,
        readOnly: true,
        fallbackReason: null,
      };
    }

    const discoveryAvailable =
      typeof options.discoveryAvailable === "boolean"
        ? options.discoveryAvailable
        : this.discoveryHealthCheck();
    const degraded = !discoveryAvailable;
    const fallbackReason = degraded ? DISCOVERY_FALLBACK_REASON : null;

    if (isNonEmptyString(options.linkId)) {
      const record = this.linksById.get(options.linkId.trim());
      if (record === undefined) {
        return {
          statusCode: 404,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "LINK_NOT_FOUND",
          error: "Federation link not found.",
          degraded,
          readOnly: true,
          fallbackReason,
        };
      }
      if (record.tenantId !== normalizedAuthTenant) {
        return {
          statusCode: 403,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "TENANT_ACCESS_DENIED",
          error: "IDOR denied: federation link belongs to a different tenant.",
          degraded,
          readOnly: true,
          fallbackReason,
        };
      }
      if (
        degraded &&
        (record.status !== "active" || Date.parse(record.expiresAtIso) <= nowMs)
      ) {
        return {
          statusCode: 503,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "FEDERATION_DISCOVERY_UNAVAILABLE",
          error:
            "Partner discovery is unavailable and the requested link is not an active cached link.",
          degraded: true,
          readOnly: true,
          fallbackReason,
        };
      }
      const event = this.emitEvent({
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: "read_links",
        tenantId: normalizedAuthTenant,
        actorId: record.actorId,
        partnerOrgId: record.partnerOrgId,
        linkId: record.linkId,
        status: degraded ? "degraded" : record.status,
        negotiatedCapabilities: record.negotiatedCapabilities,
        degraded,
        fallbackReason,
      });
      return {
        statusCode: 200,
        ok: true,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        link: record,
        degraded,
        readOnly: true,
        fallbackReason,
        event,
      };
    }

    const tenantLinks: FederationLinkRecord[] = [];
    for (const record of this.linksById.values()) {
      if (record.tenantId !== normalizedAuthTenant) {
        continue;
      }
      if (degraded) {
        if (
          record.status === "active" &&
          Date.parse(record.expiresAtIso) > nowMs
        ) {
          tenantLinks.push(record);
        }
      } else {
        tenantLinks.push(record);
      }
    }

    const event = this.emitEvent({
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "read_links",
      tenantId: normalizedAuthTenant,
      actorId: "system",
      partnerOrgId: "all",
      linkId: null,
      status: degraded ? "degraded" : "active",
      negotiatedCapabilities: [],
      degraded,
      fallbackReason,
    });

    return {
      statusCode: 200,
      ok: true,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      links: tenantLinks,
      degraded,
      readOnly: true,
      fallbackReason,
      event,
    };
  }

  public execute(
    rawPayload: unknown,
    context: ExecutionContext
  ): FederationActionResult {
    const nowMs = context.nowMs ?? Date.now();
    const validation = validateCoreUniqueFederationPayload(rawPayload, nowMs);
    if (!validation.ok) {
      return {
        statusCode: 400,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "SCHEMA_VALIDATION_ERROR",
        error: "Core-Unique (internal.core.v1) schema validation failed.",
        validationErrors: validation.errors,
        degraded: false,
        fallbackReason: null,
      };
    }

    const req = validation.value;

    if (
      !isNonEmptyString(context.authenticatedTenantId) ||
      context.authenticatedTenantId.trim() !== req.tenantId
    ) {
      return {
        statusCode: 403,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        error: "ReBAC tenant isolation denied cross-tenant mutation.",
        degraded: false,
        fallbackReason: null,
      };
    }

    const idemKey = `${req.tenantId}:${req.idempotencyKey}`;
    const fingerprint = computeRequestFingerprint(req);
    const existingIdem = this.idempotencyStore.get(idemKey);
    if (existingIdem !== undefined) {
      if (existingIdem.fingerprint !== fingerprint) {
        return {
          statusCode: 409,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "IDEMPOTENCY_CONFLICT",
          error:
            "Idempotency key was already used with a different request payload.",
          degraded: false,
          fallbackReason: null,
        };
      }
      return {
        ...existingIdem.result,
        idempotentReplay: true,
      };
    }

    const discoveryAvailable = this.isDiscoveryAvailable(context);
    if (!discoveryAvailable && req.operation !== "revoke_link") {
      const event = this.emitEvent({
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        operation: req.operation,
        tenantId: req.tenantId,
        actorId: req.actorId,
        partnerOrgId: req.partnerOrgId,
        linkId: req.linkId ?? null,
        status: "denied",
        negotiatedCapabilities: [],
        degraded: true,
        fallbackReason: DISCOVERY_FALLBACK_REASON,
      });
      return {
        statusCode: 503,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "FEDERATION_DISCOVERY_UNAVAILABLE",
        error:
          "Partner federation discovery endpoint is unavailable; failing closed on new grants.",
        degraded: true,
        readOnly: true,
        fallbackReason: DISCOVERY_FALLBACK_REASON,
        event,
      };
    }

    const degraded = !discoveryAvailable;
    const fallbackReason = degraded ? DISCOVERY_FALLBACK_REASON : null;

    let result: FederationActionResult;

    switch (req.operation) {
      case "create_link": {
        result = this.handleCreateLink(req);
        break;
      }
      case "negotiate_handshake": {
        result = this.handleNegotiateHandshake(req);
        break;
      }
      case "revoke_link": {
        result = this.handleRevokeLink(req, degraded, fallbackReason);
        break;
      }
      case "subscribe_listing": {
        result = this.handleSubscribeListing(req);
        break;
      }
    }

    if (result.ok) {
      this.idempotencyStore.set(idemKey, { fingerprint, result });
    }

    return result;
  }

  private handleCreateLink(
    req: CoreUniqueFederationRequest
  ): FederationActionResult {
    const negotiation = negotiateFederationCapabilities({
      tenantId: req.tenantId,
      partnerOrgId: req.partnerOrgId,
      offeredCapabilities: req.offeredCapabilities,
      requestedCapabilities: req.requestedCapabilities,
      expiresAtIso: req.expiresAtIso,
      signingSecret: this.signingSecret,
    });

    if (negotiation.negotiatedCapabilities.length === 0) {
      return {
        statusCode: 422,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "CAPABILITY_INTERSECTION_EMPTY",
        error:
          "No overlapping capabilities found between offeredCapabilities and requestedCapabilities.",
        negotiation,
        degraded: false,
        fallbackReason: null,
      };
    }

    const nowIso = new Date().toISOString();
    const linkId = req.linkId ?? `fedlink_${randomUUID()}`;
    const record: FederationLinkRecord = {
      linkId,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      tenantId: req.tenantId,
      actorId: req.actorId,
      partnerOrgId: req.partnerOrgId,
      offeredCapabilities: [...req.offeredCapabilities],
      requestedCapabilities: [...req.requestedCapabilities],
      negotiatedCapabilities: [...negotiation.negotiatedCapabilities],
      grantSignature: negotiation.grantSignature,
      signatureAlgorithm: negotiation.signatureAlgorithm,
      status: "active",
      expiresAtIso: req.expiresAtIso,
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      revokedAtIso: null,
      revokedByActorId: null,
      revocationReason: null,
      subscribedListingIds: [],
      idempotencyKey: req.idempotencyKey,
      negotiationDurationMs: negotiation.durationMs,
    };

    this.linksById.set(linkId, record);

    const event = this.emitEvent({
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "create_link",
      tenantId: record.tenantId,
      actorId: record.actorId,
      partnerOrgId: record.partnerOrgId,
      linkId: record.linkId,
      status: record.status,
      negotiatedCapabilities: record.negotiatedCapabilities,
      degraded: false,
      fallbackReason: null,
    });

    return {
      statusCode: 201,
      ok: true,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      link: record,
      negotiation,
      idempotentReplay: false,
      degraded: false,
      fallbackReason: null,
      event,
    };
  }

  private handleNegotiateHandshake(
    req: CoreUniqueFederationRequest
  ): FederationActionResult {
    if (req.linkId !== undefined) {
      const existing = this.linksById.get(req.linkId);
      if (existing === undefined) {
        return {
          statusCode: 404,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "LINK_NOT_FOUND",
          error: "Federation link not found.",
          degraded: false,
          fallbackReason: null,
        };
      }
      if (existing.tenantId !== req.tenantId) {
        return {
          statusCode: 403,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "TENANT_ACCESS_DENIED",
          error:
            "IDOR denied: cannot renegotiate link owned by another tenant.",
          degraded: false,
          fallbackReason: null,
        };
      }
      if (existing.status === "revoked") {
        return {
          statusCode: 409,
          ok: false,
          entity: FEDERATION_ENTITY,
          schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
          code: "LINK_REVOKED",
          error: "Federation link has been revoked and cannot be renegotiated.",
          degraded: false,
          fallbackReason: null,
        };
      }
    }

    const negotiation = negotiateFederationCapabilities({
      tenantId: req.tenantId,
      partnerOrgId: req.partnerOrgId,
      offeredCapabilities: req.offeredCapabilities,
      requestedCapabilities: req.requestedCapabilities,
      expiresAtIso: req.expiresAtIso,
      signingSecret: this.signingSecret,
    });

    if (negotiation.negotiatedCapabilities.length === 0) {
      return {
        statusCode: 422,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "CAPABILITY_INTERSECTION_EMPTY",
        error:
          "No overlapping capabilities found between offeredCapabilities and requestedCapabilities.",
        negotiation,
        degraded: false,
        fallbackReason: null,
      };
    }

    let updatedLink: FederationLinkRecord | undefined;
    if (req.linkId !== undefined) {
      const existing = this.linksById.get(req.linkId);
      if (existing !== undefined) {
        updatedLink = {
          ...existing,
          offeredCapabilities: [...req.offeredCapabilities],
          requestedCapabilities: [...req.requestedCapabilities],
          negotiatedCapabilities: [...negotiation.negotiatedCapabilities],
          grantSignature: negotiation.grantSignature,
          expiresAtIso: req.expiresAtIso,
          updatedAtIso: new Date().toISOString(),
          negotiationDurationMs: negotiation.durationMs,
        };
        this.linksById.set(existing.linkId, updatedLink);
      }
    }

    const event = this.emitEvent({
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "negotiate_handshake",
      tenantId: req.tenantId,
      actorId: req.actorId,
      partnerOrgId: req.partnerOrgId,
      linkId: updatedLink?.linkId ?? null,
      status: updatedLink?.status ?? "active",
      negotiatedCapabilities: negotiation.negotiatedCapabilities,
      degraded: false,
      fallbackReason: null,
    });

    return {
      statusCode: 200,
      ok: true,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      link: updatedLink,
      negotiation,
      idempotentReplay: false,
      degraded: false,
      fallbackReason: null,
      event,
    };
  }

  private handleRevokeLink(
    req: CoreUniqueFederationRequest,
    degraded: boolean,
    fallbackReason: string | null
  ): FederationActionResult {
    const linkId = req.linkId as string;
    const existing = this.linksById.get(linkId);
    if (existing === undefined) {
      return {
        statusCode: 404,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "LINK_NOT_FOUND",
        error: "Federation link not found.",
        degraded,
        fallbackReason,
      };
    }

    if (existing.tenantId !== req.tenantId) {
      return {
        statusCode: 403,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        error: "IDOR denied: cannot revoke link owned by another tenant.",
        degraded,
        fallbackReason,
      };
    }

    const nowIso = new Date().toISOString();
    const revoked: FederationLinkRecord = {
      ...existing,
      status: "revoked",
      updatedAtIso: nowIso,
      revokedAtIso: nowIso,
      revokedByActorId: req.actorId,
      revocationReason: req.revocationReason ?? "bilateral_revocation",
    };

    this.linksById.set(linkId, revoked);

    const event = this.emitEvent({
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "revoke_link",
      tenantId: revoked.tenantId,
      actorId: req.actorId,
      partnerOrgId: revoked.partnerOrgId,
      linkId: revoked.linkId,
      status: "revoked",
      negotiatedCapabilities: revoked.negotiatedCapabilities,
      degraded,
      fallbackReason,
    });

    return {
      statusCode: 200,
      ok: true,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      link: revoked,
      idempotentReplay: false,
      degraded,
      fallbackReason,
      event,
    };
  }

  private handleSubscribeListing(
    req: CoreUniqueFederationRequest
  ): FederationActionResult {
    const linkId = req.linkId as string;
    const listingId = req.listingId as string;
    const existing = this.linksById.get(linkId);

    if (existing === undefined) {
      return {
        statusCode: 404,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "LINK_NOT_FOUND",
        error: "Federation link not found.",
        degraded: false,
        fallbackReason: null,
      };
    }

    if (existing.tenantId !== req.tenantId) {
      return {
        statusCode: 403,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "TENANT_ACCESS_DENIED",
        error:
          "IDOR denied: cannot subscribe listing on link owned by another tenant.",
        degraded: false,
        fallbackReason: null,
      };
    }

    if (existing.status === "revoked") {
      return {
        statusCode: 409,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "LINK_REVOKED",
        error: "Cannot subscribe to a marketplace listing on a revoked link.",
        degraded: false,
        fallbackReason: null,
      };
    }

    const negotiation = negotiateFederationCapabilities({
      tenantId: req.tenantId,
      partnerOrgId: req.partnerOrgId,
      offeredCapabilities: req.offeredCapabilities,
      requestedCapabilities: req.requestedCapabilities,
      expiresAtIso: req.expiresAtIso,
      signingSecret: this.signingSecret,
    });

    if (negotiation.negotiatedCapabilities.length === 0) {
      return {
        statusCode: 422,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "CAPABILITY_INTERSECTION_EMPTY",
        error:
          "Listing subscription requires at least one intersecting capability.",
        negotiation,
        degraded: false,
        fallbackReason: null,
      };
    }

    const updatedListings = existing.subscribedListingIds.includes(listingId)
      ? [...existing.subscribedListingIds]
      : [...existing.subscribedListingIds, listingId];

    const updated: FederationLinkRecord = {
      ...existing,
      subscribedListingIds: updatedListings,
      updatedAtIso: new Date().toISOString(),
    };

    this.linksById.set(linkId, updated);

    const event = this.emitEvent({
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      operation: "subscribe_listing",
      tenantId: updated.tenantId,
      actorId: req.actorId,
      partnerOrgId: updated.partnerOrgId,
      linkId: updated.linkId,
      status: updated.status,
      negotiatedCapabilities: negotiation.negotiatedCapabilities,
      degraded: false,
      fallbackReason: null,
    });

    return {
      statusCode: 200,
      ok: true,
      entity: FEDERATION_ENTITY,
      schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
      link: updated,
      negotiation,
      idempotentReplay: false,
      degraded: false,
      fallbackReason: null,
      event,
    };
  }
}

export const defaultFederationMarketplaceAdapter =
  new CrossOrgFederationMarketplaceAdapter();

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
    },
  });
};

const parseDiscoveryHeader = (request: Request): boolean | undefined => {
  const header = request.headers.get("x-federation-discovery-status");
  if (header === null) {
    return undefined;
  }
  const normalized = header.trim().toLowerCase();
  if (
    normalized === "unavailable" ||
    normalized === "down" ||
    normalized === "degraded"
  ) {
    return false;
  }
  if (
    normalized === "available" ||
    normalized === "up" ||
    normalized === "healthy"
  ) {
    return true;
  }
  return undefined;
};

export const handleFederationLoader = async (
  request: Request,
  adapter: CrossOrgFederationMarketplaceAdapter = defaultFederationMarketplaceAdapter
): Promise<Response> => {
  const url = new URL(request.url);
  const authenticatedTenantId = request.headers.get("x-tenant-id") ?? "";
  const requestedTenantId = url.searchParams.get("tenantId") ?? undefined;
  const linkId = url.searchParams.get("linkId") ?? undefined;
  const discoveryAvailable = parseDiscoveryHeader(request);

  const result = adapter.queryLinks(authenticatedTenantId, {
    requestedTenantId,
    linkId,
    discoveryAvailable,
  });

  return jsonResponse(result, result.statusCode);
};

export const handleFederationAction = async (
  request: Request,
  adapter: CrossOrgFederationMarketplaceAdapter = defaultFederationMarketplaceAdapter
): Promise<Response> => {
  const method = request.method.toUpperCase();
  if (method !== "POST" && method !== "DELETE") {
    return jsonResponse(
      {
        statusCode: 405,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "METHOD_NOT_ALLOWED",
        error: `HTTP method ${method} is not allowed on ${FEDERATION_ROUTE}.`,
        degraded: false,
        fallbackReason: null,
      },
      405
    );
  }

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return jsonResponse(
      {
        statusCode: 400,
        ok: false,
        entity: FEDERATION_ENTITY,
        schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
        code: "INVALID_JSON",
        error: "Request body must be valid JSON.",
        degraded: false,
        fallbackReason: null,
      },
      400
    );
  }

  const authenticatedTenantId = request.headers.get("x-tenant-id") ?? "";
  const discoveryAvailable = parseDiscoveryHeader(request);

  const result = adapter.execute(parsedBody, {
    authenticatedTenantId,
    discoveryAvailable,
  });

  return jsonResponse(result, result.statusCode);
};

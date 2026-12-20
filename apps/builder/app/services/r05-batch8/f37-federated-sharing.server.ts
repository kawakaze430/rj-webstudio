import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  canonicalJson,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  verifyHmacConstantTime,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch8RuntimeDeps } from "./runtime-composition.server";

export const F37_FEATURE_ID = "R05-F37" as const;
export const F37_CONTRACT_ID = "internal.core.v1" as const;
export const F37_MODEL_KEY = "r05EcosystemFederationLinksF37" as const;
export const F37_EVENT_TYPE =
  "com.atelier.r05.cross_org_federated_sharing_data_marketplace.v1" as const;
export const F37_ROUTE_SOURCE = "/api/v2/federated-sharing" as const;
export const F37_NEGOTIATION_SLA_MS = 50;

export const ALLOWED_FEDERATION_SCOPES = [
  "tokens:read",
  "cms:read",
  "components:read",
  "assets:read",
  "analytics:read",
] as const;

const ALLOWED_SCOPE_SET: ReadonlySet<string> = new Set(
  ALLOWED_FEDERATION_SCOPES
);

export const f37FederationRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  partnerOrgId: z.string().min(1).max(120),
  requestedScopes: z.array(z.string().min(1).max(80)).min(1).max(10),
  supportedScopes: z
    .array(z.string().min(1).max(80))
    .min(1)
    .max(10)
    .default(["tokens:read", "cms:read", "components:read"]),
  expiresInHours: z.number().int().min(1).max(720).default(24),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F37FederationRequest = z.infer<typeof f37FederationRequestSchema>;

export type FederationNegotiationResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly partnerOrgId: string;
      readonly agreedScopes: readonly string[];
      readonly negotiationMs: number;
      readonly slaWithinBudget: boolean;
      readonly linkDigest: string;
    }
  | {
      readonly ok: false;
      readonly deniedScopes: readonly string[];
    };

export const negotiateFederationCapabilities = (
  tenantId: string,
  input: F37FederationRequest
): FederationNegotiationResult => {
  const startMs = performance.now();
  const deniedScopes: string[] = [];
  const seenDenied = new Set<string>();
  for (const scope of input.requestedScopes) {
    if (!ALLOWED_SCOPE_SET.has(scope) && !seenDenied.has(scope)) {
      seenDenied.add(scope);
      deniedScopes.push(scope);
    }
  }
  if (deniedScopes.length > 0) {
    return {
      ok: false,
      deniedScopes,
    };
  }

  const supportedSet = new Set(input.supportedScopes);
  const agreedScopes = [...new Set(input.requestedScopes)].filter(
    (scope) => ALLOWED_SCOPE_SET.has(scope) && supportedSet.has(scope)
  );
  const negotiationMs = measureServerMs(startMs);
  const linkDigest = sha256Canonical({
    tenantId,
    partnerOrgId: input.partnerOrgId,
    agreedScopes,
    expiresInHours: input.expiresInHours,
  });

  return {
    ok: true,
    tenantId,
    partnerOrgId: input.partnerOrgId,
    agreedScopes,
    negotiationMs,
    slaWithinBudget: negotiationMs < F37_NEGOTIATION_SLA_MS,
    linkDigest,
  };
};

export const signFederationGrant = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyFederationGrant = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF37Audit = async (
  deps: Batch8RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F37_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF37Loader = async (
  request: Request,
  deps: Batch8RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F37.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "1" ||
    url.searchParams.get("stream") === "sse" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F37_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F37_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Federated sharing link not found for tenant.",
        },
        remaining: rate.remaining,
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F37_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "federated_sharing.snapshot",
        data: {
          featureId: F37_FEATURE_ID,
          contract: F37_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "federated_sharing.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F37_FEATURE_ID,
      contract: F37_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      remaining: rate.remaining,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF37Action = async (
  request: Request,
  deps: Batch8RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F37.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const streamQuery =
    url.searchParams.get("stream") === "sse" ||
    url.searchParams.get("stream") === "1";

  if (method === "DELETE") {
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Query param 'id' required.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F37_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Federated sharing link not found.",
          },
          remaining: rate.remaining,
        },
        404
      );
    }
    const auditChecksum = await appendF37Audit(
      deps,
      auth.principal,
      "DELETE_FEDERATION_LINK",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F37_FEATURE_ID,
        contract: F37_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const parsed = f37FederationRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid federated sharing request payload.",
          issues: parsed.error.issues,
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payload = parsed.data;
  const negotiation = negotiateFederationCapabilities(
    auth.principal.tenantId,
    payload
  );
  if (!negotiation.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "FEDERATION_SCOPE_DENIED",
          message: "One or more requested federation scopes are not allowed.",
          deniedScopes: negotiation.deniedScopes,
        },
        remaining: rate.remaining,
      },
      403
    );
  }

  const payloadHash = sha256Canonical({
    partnerOrgId: payload.partnerOrgId,
    requestedScopes: payload.requestedScopes,
    supportedScopes: payload.supportedScopes,
    expiresInHours: payload.expiresInHours,
  });

  let degraded = false;
  if (
    payload.simulateUpstreamFailure ||
    deps.circuitBreaker.isOpen(auth.principal.tenantId)
  ) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const shouldStreamSse = Boolean(payload.streamSse || streamQuery);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
          remaining: rate.remaining,
        },
        400
      );
    }

    const auditChecksum = await appendF37Audit(
      deps,
      auth.principal,
      "UPDATE_FEDERATION_LINK",
      payloadHash
    );
    const grantSignature = signFederationGrant(
      {
        tenantId: auth.principal.tenantId,
        partnerOrgId: payload.partnerOrgId,
        agreedScopes: negotiation.agreedScopes,
        expiresInHours: payload.expiresInHours,
        linkDigest: negotiation.linkDigest,
        auditChecksum,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F37_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_LINK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        negotiation,
        grantSignature,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      if (updated.reason === "NOT_FOUND") {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Federated sharing link not found.",
            },
            remaining: rate.remaining,
          },
          404
        );
      }
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F37 record.",
          },
          remaining: rate.remaining,
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F37_EVENT_TYPE,
      source: F37_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        partnerOrgId: payload.partnerOrgId,
        agreedScopes: negotiation.agreedScopes,
        expiresInHours: payload.expiresInHours,
        negotiationMs: negotiation.negotiationMs,
        slaWithinBudget: negotiation.slaWithinBudget,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "federated_sharing.updated",
          data: {
            recordId: updated.record.id,
            linkDigest: negotiation.linkDigest,
            negotiationMs: negotiation.negotiationMs,
            slaWithinBudget: negotiation.slaWithinBudget,
            remaining: rate.remaining,
          },
        },
        {
          id: randomUUID(),
          event: "federated_sharing.completed",
          data: { eventId: event.id, grantSignature, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F37_FEATURE_ID,
        contract: F37_CONTRACT_ID,
        record: updated.record,
        negotiation,
        grantSignature,
        event,
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() || randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F37_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== payloadHash) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
          remaining: rate.remaining,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F37_FEATURE_ID,
        contract: F37_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF37Audit(
    deps,
    auth.principal,
    "CREATE_FEDERATION_LINK",
    payloadHash
  );
  const grantSignature = signFederationGrant(
    {
      tenantId: auth.principal.tenantId,
      partnerOrgId: payload.partnerOrgId,
      agreedScopes: negotiation.agreedScopes,
      expiresInHours: payload.expiresInHours,
      linkDigest: negotiation.linkDigest,
      auditChecksum,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F37_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_LINK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      negotiation,
      grantSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F37_EVENT_TYPE,
    source: F37_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      partnerOrgId: payload.partnerOrgId,
      agreedScopes: negotiation.agreedScopes,
      expiresInHours: payload.expiresInHours,
      negotiationMs: negotiation.negotiationMs,
      slaWithinBudget: negotiation.slaWithinBudget,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "federated_sharing.negotiated",
        data: {
          recordId: created.id,
          linkDigest: negotiation.linkDigest,
          negotiationMs: negotiation.negotiationMs,
          slaWithinBudget: negotiation.slaWithinBudget,
          remaining: rate.remaining,
        },
      },
      {
        id: randomUUID(),
        event: "federated_sharing.completed",
        data: { eventId: event.id, grantSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F37_FEATURE_ID,
      contract: F37_CONTRACT_ID,
      record: created,
      negotiation,
      grantSignature,
      event,
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

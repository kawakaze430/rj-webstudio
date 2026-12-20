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
import type { Batch10RuntimeDeps } from "./runtime-composition.server";

export const F47_FEATURE_ID = "R05-F47" as const;
export const F47_CONTRACT_ID = "internal.core.v1" as const;
export const F47_MODEL_KEY = "r05GeoEdgeRoutingF47" as const;
export const F47_EVENT_TYPE =
  "com.atelier.r05.geo_aware_edge_routing_regional_compliance_banners.v1" as const;
export const F47_ROUTE_SOURCE = "/api/v2/geo-routing" as const;
export const F47_EDGE_ROUTE_SLA_MS = 10;

const ISO_COUNTRY_CODE_REGEX = /^[A-Z]{2}$/;
const EU_COUNTRY_CODES = new Set([
  "DE",
  "FR",
  "IT",
  "ES",
  "NL",
  "SE",
  "PL",
  "IE",
]);

export const f47GeoRoutingRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  countryCode: z.string().min(1).max(8),
  currency: z.enum(["USD", "EUR", "INR", "GBP", "JPY"]).default("USD"),
  locale: z.string().min(2).max(16).default("en-US"),
  variantSlug: z.string().min(1).max(80).default("default"),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F47GeoRoutingRequest = z.infer<typeof f47GeoRoutingRequestSchema>;

export type ComplianceBanner =
  | "GDPR_OPT_IN"
  | "DPDP_CONSENT"
  | "CCPA_NOTICE"
  | "STANDARD_BANNER";

export type GeoEdgeRouteResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly countryCode: string;
      readonly currency: F47GeoRoutingRequest["currency"];
      readonly locale: string;
      readonly variantSlug: string;
      readonly complianceBanner: ComplianceBanner;
      readonly clsShift: 0;
      readonly routeMs: number;
      readonly slaWithinBudget: boolean;
      readonly routeDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "INVALID_COUNTRY_CODE";
    };

const resolveComplianceBanner = (countryCode: string): ComplianceBanner => {
  if (EU_COUNTRY_CODES.has(countryCode)) {
    return "GDPR_OPT_IN";
  }
  if (countryCode === "IN") {
    return "DPDP_CONSENT";
  }
  if (countryCode === "US") {
    return "CCPA_NOTICE";
  }
  return "STANDARD_BANNER";
};

export const evaluateGeoEdgeRoute = (
  tenantId: string,
  input: F47GeoRoutingRequest
): GeoEdgeRouteResult => {
  const startMs = performance.now();
  if (!ISO_COUNTRY_CODE_REGEX.test(input.countryCode)) {
    return {
      ok: false,
      reason: "INVALID_COUNTRY_CODE",
    };
  }

  const complianceBanner = resolveComplianceBanner(input.countryCode);
  const routeMs = measureServerMs(startMs);
  const slaWithinBudget = routeMs < F47_EDGE_ROUTE_SLA_MS;
  const routeDigest = sha256Canonical({
    tenantId,
    countryCode: input.countryCode,
    currency: input.currency,
    locale: input.locale,
    variantSlug: input.variantSlug,
    complianceBanner,
    clsShift: 0,
  });

  return {
    ok: true,
    tenantId,
    countryCode: input.countryCode,
    currency: input.currency,
    locale: input.locale,
    variantSlug: input.variantSlug,
    complianceBanner,
    clsShift: 0,
    routeMs,
    slaWithinBudget,
    routeDigest,
  };
};

export const signGeoRouteDecision = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyGeoRouteDecision = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF47Audit = async (
  deps: Batch10RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F47_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF47Loader = async (
  request: Request,
  deps: Batch10RuntimeDeps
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
          message: "Rate limit exceeded for R05-F47.",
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
          F47_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F47_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Geo edge routing decision not found for tenant.",
        },
        remaining: rate.remaining,
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F47_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "geo_routing.snapshot",
        data: {
          featureId: F47_FEATURE_ID,
          contract: F47_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "geo_routing.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F47_FEATURE_ID,
      contract: F47_CONTRACT_ID,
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

export const handleF47Action = async (
  request: Request,
  deps: Batch10RuntimeDeps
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
          message: "Rate limit exceeded for R05-F47.",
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
      F47_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Geo edge routing decision not found.",
          },
          remaining: rate.remaining,
        },
        404
      );
    }
    const auditChecksum = await appendF47Audit(
      deps,
      auth.principal,
      "DELETE_GEO_EDGE_ROUTE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F47_FEATURE_ID,
        contract: F47_CONTRACT_ID,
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

  const parsed = f47GeoRoutingRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid geo routing request payload.",
          issues: parsed.error.issues,
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payload = parsed.data;
  const decision = evaluateGeoEdgeRoute(auth.principal.tenantId, payload);
  if (!decision.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: decision.reason,
          message:
            "countryCode must be a valid ISO-3166-1 alpha-2 code matching /^[A-Z]{2}$/.",
        },
        remaining: rate.remaining,
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    countryCode: payload.countryCode,
    currency: payload.currency,
    locale: payload.locale,
    variantSlug: payload.variantSlug,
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

    const auditChecksum = await appendF47Audit(
      deps,
      auth.principal,
      "UPDATE_GEO_EDGE_ROUTE",
      payloadHash
    );
    const routeSignature = signGeoRouteDecision(
      {
        tenantId: auth.principal.tenantId,
        countryCode: decision.countryCode,
        currency: decision.currency,
        locale: decision.locale,
        variantSlug: decision.variantSlug,
        complianceBanner: decision.complianceBanner,
        clsShift: decision.clsShift,
        routeDigest: decision.routeDigest,
        auditChecksum,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F47_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_ROUTE" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        decision,
        routeSignature,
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
              message: "Geo edge routing decision not found.",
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
            message: "Optimistic lock conflict on R05-F47 record.",
          },
          remaining: rate.remaining,
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F47_EVENT_TYPE,
      source: F47_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        countryCode: decision.countryCode,
        currency: decision.currency,
        locale: decision.locale,
        variantSlug: decision.variantSlug,
        complianceBanner: decision.complianceBanner,
        clsShift: decision.clsShift,
        routeMs: decision.routeMs,
        slaWithinBudget: decision.slaWithinBudget,
        routeDigest: decision.routeDigest,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "geo_routing.updated",
          data: {
            recordId: updated.record.id,
            routeDigest: decision.routeDigest,
            routeMs: decision.routeMs,
            complianceBanner: decision.complianceBanner,
            remaining: rate.remaining,
          },
        },
        {
          id: randomUUID(),
          event: "geo_routing.completed",
          data: { eventId: event.id, routeSignature, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F47_FEATURE_ID,
        contract: F47_CONTRACT_ID,
        record: updated.record,
        decision,
        routeSignature,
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
    F47_MODEL_KEY,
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
        featureId: F47_FEATURE_ID,
        contract: F47_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF47Audit(
    deps,
    auth.principal,
    "CREATE_GEO_EDGE_ROUTE",
    payloadHash
  );
  const routeSignature = signGeoRouteDecision(
    {
      tenantId: auth.principal.tenantId,
      countryCode: decision.countryCode,
      currency: decision.currency,
      locale: decision.locale,
      variantSlug: decision.variantSlug,
      complianceBanner: decision.complianceBanner,
      clsShift: decision.clsShift,
      routeDigest: decision.routeDigest,
      auditChecksum,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F47_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_ROUTE" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      decision,
      routeSignature,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F47_EVENT_TYPE,
    source: F47_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      countryCode: decision.countryCode,
      currency: decision.currency,
      locale: decision.locale,
      variantSlug: decision.variantSlug,
      complianceBanner: decision.complianceBanner,
      clsShift: decision.clsShift,
      routeMs: decision.routeMs,
      slaWithinBudget: decision.slaWithinBudget,
      routeDigest: decision.routeDigest,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "geo_routing.evaluated",
        data: {
          recordId: created.id,
          routeDigest: decision.routeDigest,
          routeMs: decision.routeMs,
          complianceBanner: decision.complianceBanner,
          remaining: rate.remaining,
        },
      },
      {
        id: randomUUID(),
        event: "geo_routing.completed",
        data: { eventId: event.id, routeSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F47_FEATURE_ID,
      contract: F47_CONTRACT_ID,
      record: created,
      decision,
      routeSignature,
      event,
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

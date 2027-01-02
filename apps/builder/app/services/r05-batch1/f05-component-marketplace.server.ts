import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  evaluateMarketplaceRules,
  verifyPublisher,
} from "./marketplace-policy.server";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import type { AuthGuardDependencies } from "../r05-auth-guard.server";
import type {
  Batch1StateRecord,
  PrismaR05Batch1Repository,
} from "./prisma-repositories.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  hmacSha256Hex,
  measureServerMs,
  sha256Canonical,
  type TenantCircuitBreaker,
  type TenantRateLimiter,
  validateDagKahn,
  verifyHmacConstantTime,
} from "./resilience-and-crypto.server";
import type { CloudEventEnvelope } from "./resilience-and-crypto.server";

const FEATURE_KEY = "r05CoreF05State" as const;
const FEATURE_ID = "R05-F05" as const;
const EVENT_TYPE = "com.atelier.r05.component_marketplace_variants.v1" as const;
const EVENT_SOURCE = "/api/v2/component-marketplace" as const;

const SLUG_REGEX = /^[a-z0-9]+(?:[-_/][a-z0-9]+)*$/;
const SEMVER_REGEX =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const F05VariantSchema = z.object({
  id: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(160).optional(),
  props: z.record(z.string(), z.unknown()).optional(),
  tokens: z.record(z.string(), z.string()).optional(),
  status: z.enum(["draft", "published", "deprecated"]).optional(),
});

export const F05DependencyEdgeSchema = z.object({
  from: z.string().trim().min(1).max(120),
  to: z.string().trim().min(1).max(120),
  kind: z.enum(["inherits", "requires", "overrides", "composes"]).optional(),
});

export const F05PolicyRuleSchema = z.object({
  id: z.string().trim().min(1).max(120),
  effect: z.enum(["allow", "deny", "warn"]),
  condition: z.string().trim().min(1).max(500),
  targetVariantId: z.string().trim().min(1).max(120).optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
});

export const F05ComponentMarketplacePayloadSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  componentSlug: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .regex(SLUG_REGEX, "componentSlug must be a lowercase slug"),
  semver: z
    .string()
    .trim()
    .regex(SEMVER_REGEX, "semver must be a valid semantic version"),
  variants: z.array(F05VariantSchema).min(1).max(200),
  dependencyEdges: z.array(F05DependencyEdgeSchema).max(500).default([]),
  policyRules: z.array(F05PolicyRuleSchema).max(200).default([]),
  expectedVersion: z.number().int().min(1).optional(),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export const validateVariants = (
  payload: z.infer<typeof F05ComponentMarketplacePayloadSchema>
) => {
  const nodes = payload.variants.map((variant) => variant.id);
  const ids = new Set(nodes);
  const missing = payload.dependencyEdges
    .flatMap(({ from, to }) => [from, to])
    .filter((id) => !ids.has(id));
  if (ids.size !== nodes.length || missing.length > 0) {
    return { acyclic: false as const, cycleNodes: missing };
  }
  return validateDagKahn(nodes, payload.dependencyEdges);
};

export const F05ComponentMarketplacePatchSchema =
  F05ComponentMarketplacePayloadSchema.extend({
    id: z.string().trim().min(1).max(128).optional(),
  });

export type F05ComponentMarketplacePayload = z.infer<
  typeof F05ComponentMarketplacePayloadSchema
>;

export type F05ComponentMarketplacePatchPayload = z.infer<
  typeof F05ComponentMarketplacePatchSchema
>;

export interface F05ComponentMarketplaceDeps extends AuthGuardDependencies {
  readonly repository: PrismaR05Batch1Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly publishCloudEvent?: (
    event: CloudEventEnvelope
  ) => Promise<void> | void;
}

export interface F05ComponentMarketplaceHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly handlePatch: (request: Request) => Promise<Response>;
  readonly handleDelete: (request: Request) => Promise<Response>;
}

interface CanonicalArtifact {
  readonly componentSlug: string;
  readonly semver: string;
  readonly variants: F05ComponentMarketplacePayload["variants"];
  readonly dependencyEdges: F05ComponentMarketplacePayload["dependencyEdges"];
  readonly policyRules: F05ComponentMarketplacePayload["policyRules"];
}

const buildCanonicalArtifact = (
  payload: F05ComponentMarketplacePayload
): CanonicalArtifact => ({
  componentSlug: payload.componentSlug,
  semver: payload.semver,
  variants: payload.variants,
  dependencyEdges: payload.dependencyEdges,
  policyRules: payload.policyRules,
});

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const body: unknown = await request.json();
    return { ok: true, body };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      ),
    };
  }
};

const parseExpectedVersion = (
  request: Request,
  bodyExpectedVersion?: number
): number | null => {
  if (typeof bodyExpectedVersion === "number") {
    return bodyExpectedVersion;
  }
  const ifMatch = request.headers.get("if-match")?.trim();
  if (!ifMatch) {
    return null;
  }
  const cleaned = ifMatch.replace(/^W\//, "").replace(/^"|"$/g, "");
  const parsed = Number(cleaned);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return null;
  }
  return parsed;
};

const extractStoredDigest = (record: Batch1StateRecord): string => {
  if (
    record.extraMetaJson &&
    typeof record.extraMetaJson === "object" &&
    "contentDigest" in record.extraMetaJson
  ) {
    const candidate = (record.extraMetaJson as Record<string, unknown>)
      .contentDigest;
    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
  }
  return sha256Canonical(record.payloadJson);
};

const sanitizeRecord = (record: Batch1StateRecord) => ({
  id: record.id,
  tenantId: record.tenantId,
  idempotencyKey: record.idempotencyKey,
  status: record.status,
  version: record.version,
  payload: record.payloadJson,
  auditChecksum: record.auditChecksum,
  degraded: record.degraded,
  meta: record.extraMetaJson ?? null,
  createdAt:
    record.createdAt instanceof Date
      ? record.createdAt.toISOString()
      : record.createdAt,
  updatedAt:
    record.updatedAt instanceof Date
      ? record.updatedAt.toISOString()
      : record.updatedAt,
});

const computeCostUnits = (payload: F05ComponentMarketplacePayload): number =>
  Math.max(
    1,
    payload.variants.length +
      payload.dependencyEdges.length +
      payload.policyRules.length
  );

export const createF05ComponentMarketplaceHandlers = (
  deps: F05ComponentMarketplaceDeps
): F05ComponentMarketplaceHandlers => {
  const circuitBreaker = deps.circuitBreaker;
  const rateLimiter = deps.rateLimiter;

  const checkRateLimit = (tenantId: string): Response | null => {
    const rate = rateLimiter.consume(tenantId);
    if (!rate.allowed) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "RATE_LIMITED",
            message:
              "Per-tenant rate limit exceeded for component marketplace operations.",
            remaining: rate.remaining,
          },
        },
        429
      );
    }
    return null;
  };

  const emitCloudEvent = async (event: CloudEventEnvelope): Promise<void> => {
    if (deps.publishCloudEvent) {
      await deps.publishCloudEvent(event);
    }
  };

  const handleGet = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps, {
      requiredRole: "viewer",
    });
    if (!auth.ok) {
      return auth.response;
    }
    const rateResponse = checkRateLimit(auth.principal.tenantId);
    if (rateResponse) {
      return rateResponse;
    }

    const url = new URL(request.url);
    const id = url.searchParams.get("id")?.trim();
    const includeLedger = url.searchParams.get("includeLedger") === "true";

    if (id) {
      const record = await deps.repository.findById(
        FEATURE_KEY,
        auth.principal.tenantId,
        id
      );
      if (!record) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: `Component marketplace record '${id}' was not found.`,
            },
          },
          404
        );
      }
      const ledger = includeLedger
        ? await deps.repository.listLedgerEntries(
            auth.principal.tenantId,
            FEATURE_ID,
            25
          )
        : undefined;
      return buildNoStoreJsonResponse(
        {
          ok: true,
          featureId: FEATURE_ID,
          record: sanitizeRecord(record),
          ...(ledger !== undefined ? { ledger } : {}),
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    const rawLimit = url.searchParams.get("limit")?.trim();
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
    const limit =
      Number.isInteger(parsedLimit) && parsedLimit >= 1 && parsedLimit <= 200
        ? parsedLimit
        : 50;

    const records = await deps.repository.listByTenant(
      FEATURE_KEY,
      auth.principal.tenantId,
      limit
    );
    const ledger = includeLedger
      ? await deps.repository.listLedgerEntries(
          auth.principal.tenantId,
          FEATURE_ID,
          limit
        )
      : undefined;

    return buildNoStoreJsonResponse(
      {
        ok: true,
        featureId: FEATURE_ID,
        count: records.length,
        records: records.map((rec) => sanitizeRecord(rec)),
        ...(ledger !== undefined ? { ledger } : {}),
        serverMs: measureServerMs(startMs),
      },
      200
    );
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }
    const { tenantId, actorId } = auth.principal;

    const rateResponse = checkRateLimit(tenantId);
    if (rateResponse) {
      return rateResponse;
    }

    if (circuitBreaker.isOpen(tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CIRCUIT_OPEN",
            message:
              "Component marketplace circuit breaker is open for this tenant.",
          },
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validated = F05ComponentMarketplacePayloadSchema.safeParse(
      parsedBody.body
    );
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid component marketplace payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const payload = validated.data;
    const dagResult = validateVariants(payload);
    if (!dagResult.acyclic) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CYCLIC_GRAPH",
            message:
              "Cyclic variant dependency graph detected and rejected by Kahn topological validation.",
            cycleNodes: dagResult.cycleNodes,
          },
        },
        400
      );
    }

    const artifact = buildCanonicalArtifact(payload);
    const contentDigest = sha256Canonical(artifact);
    const policy = evaluateMarketplaceRules(
      artifact.variants,
      artifact.policyRules
    );
    const publisher = request.headers.get("x-r05-ed25519");
    const trustedKey = process.env.R05_MARKETPLACE_PUBLIC_KEY_PEM;
    const verified = verifyPublisher(contentDigest, publisher, trustedKey);
    if (!policy.allowed || !verified) {
      return buildNoStoreJsonResponse(
        { error: { code: "PUBLISH_POLICY_DENIED" } },
        403
      );
    }
    const signature = hmacSha256Hex(contentDigest, deps.signingSecret);
    const providedSignature =
      request.headers.get("x-r05-signature")?.trim() ||
      request.headers.get("x-component-signature")?.trim() ||
      "";
    if (
      providedSignature.length > 0 &&
      !verifyHmacConstantTime(
        contentDigest,
        providedSignature,
        deps.signingSecret
      )
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_SIGNATURE",
            message:
              "Provided HMAC-SHA256 signature does not match component payload digest.",
          },
        },
        400
      );
    }
    const signatureVerified = providedSignature !== "" || !!publisher;

    const headerIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      "";
    const idempotencyKey =
      headerIdempotencyKey.length > 0
        ? headerIdempotencyKey
        : `auto-${randomUUID()}`;

    if (headerIdempotencyKey.length > 0) {
      const existing = await deps.repository.findByIdempotencyKey(
        FEATURE_KEY,
        tenantId,
        headerIdempotencyKey
      );
      if (existing) {
        const existingDigest = extractStoredDigest(existing);
        if (existingDigest !== contentDigest) {
          return buildNoStoreJsonResponse(
            {
              error: {
                code: "IDEMPOTENCY_CONFLICT",
                message:
                  "Idempotency-Key was already used with a different component marketplace payload.",
              },
            },
            409
          );
        }
        const replayData = {
          ok: true,
          featureId: FEATURE_ID,
          idempotentReplay: true,
          record: sanitizeRecord(existing),
          contentDigest: existingDigest,
          signature,
          signatureVerified,
          topologicalOrder: dagResult.order,
          serverMs: measureServerMs(startMs),
        };
        if (payload.stream === true) {
          return createSseProgressResponse([
            {
              id: randomUUID(),
              event: "idempotent_replay",
              data: replayData,
            },
          ]);
        }
        return buildNoStoreJsonResponse(replayData, 200);
      }
    }

    let degraded = false;
    let circuitOpen = false;
    if (payload.simulatePoolDegraded === true) {
      degraded = true;
      circuitOpen = circuitBreaker.recordFailure(tenantId);
    } else {
      circuitBreaker.recordSuccess(tenantId);
    }

    const recordId = randomUUID();
    const status = degraded ? "DEGRADED" : "PUBLISHED";
    const latestLedger = await deps.repository.getLatestLedgerEntry(
      tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      actorId,
      action: "CREATE",
      recordId,
      version: 1,
      contentDigest,
      prevChecksum,
    });

    const extraMetaJson = {
      componentSlug: payload.componentSlug,
      semver: payload.semver,
      contentDigest,
      signature,
      signatureVerified,
      topologicalOrder: dagResult.order,
      policyRuleCount: payload.policyRules.length,
      policyWarnings: policy.warnings,
      prevChecksum,
    };

    const created = await deps.repository.createRecord(FEATURE_KEY, {
      id: recordId,
      tenantId,
      idempotencyKey,
      status,
      payloadJson: artifact,
      auditChecksum,
      degraded,
      extraMetaJson,
    });

    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "CREATE",
      costUnits: computeCostUnits(payload),
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${created.id}`,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "CREATE",
        recordId: created.id,
        componentSlug: payload.componentSlug,
        semver: payload.semver,
        version: created.version,
        status: created.status,
        degraded: created.degraded,
        contentDigest,
        signature,
        signatureVerified,
        auditChecksum,
        prevChecksum,
      },
    });
    await emitCloudEvent(cloudEvent);

    const responseBody = {
      ok: true,
      featureId: FEATURE_ID,
      record: sanitizeRecord(created),
      contentDigest,
      signature,
      signatureVerified,
      topologicalOrder: dagResult.order,
      auditChecksum,
      prevChecksum,
      degraded,
      circuitOpen,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    };

    if (payload.stream === true) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "validated",
          data: {
            componentSlug: payload.componentSlug,
            semver: payload.semver,
            variantCount: payload.variants.length,
          },
        },
        {
          id: randomUUID(),
          event: "dag_verified",
          data: {
            acyclic: true,
            topologicalOrder: dagResult.order,
          },
        },
        {
          id: randomUUID(),
          event: "signed",
          data: {
            contentDigest,
            signature,
            signatureVerified,
          },
        },
        {
          id: randomUUID(),
          event: "completed",
          data: responseBody,
        },
      ]);
    }

    return buildNoStoreJsonResponse(responseBody, 201);
  };

  const handlePatch = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }
    const { tenantId, actorId } = auth.principal;

    const rateResponse = checkRateLimit(tenantId);
    if (rateResponse) {
      return rateResponse;
    }

    if (circuitBreaker.isOpen(tenantId)) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CIRCUIT_OPEN",
            message:
              "Component marketplace circuit breaker is open for this tenant.",
          },
          degraded: true,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validated = F05ComponentMarketplacePatchSchema.safeParse(
      parsedBody.body
    );
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid component marketplace update payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const payload = validated.data;
    const url = new URL(request.url);
    const recordId = payload.id ?? url.searchParams.get("id")?.trim() ?? "";
    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message:
              "Record id is required via query parameter or request body.",
          },
        },
        400
      );
    }

    const expectedVersion = parseExpectedVersion(
      request,
      payload.expectedVersion
    );
    if (expectedVersion === null) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_EXPECTED_VERSION",
            message:
              "Optimistic locking requires expectedVersion in body or If-Match header.",
          },
        },
        400
      );
    }

    const dagResult = validateVariants(payload);
    if (!dagResult.acyclic) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "CYCLIC_GRAPH",
            message:
              "Cyclic variant dependency graph detected and rejected by Kahn topological validation.",
            cycleNodes: dagResult.cycleNodes,
          },
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      FEATURE_KEY,
      tenantId,
      recordId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Component marketplace record '${recordId}' was not found.`,
          },
        },
        404
      );
    }

    if (existing.version !== expectedVersion) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic locking version mismatch.",
            expectedVersion,
            currentVersion: existing.version,
          },
        },
        409
      );
    }

    const artifact = buildCanonicalArtifact(payload);
    const contentDigest = sha256Canonical(artifact);
    const policy = evaluateMarketplaceRules(
      artifact.variants,
      artifact.policyRules
    );
    const publisher = request.headers.get("x-r05-ed25519");
    const trustedKey = process.env.R05_MARKETPLACE_PUBLIC_KEY_PEM;
    const verified = verifyPublisher(contentDigest, publisher, trustedKey);
    if (!policy.allowed || !verified) {
      return buildNoStoreJsonResponse(
        { error: { code: "PUBLISH_POLICY_DENIED" } },
        403
      );
    }
    const signature = hmacSha256Hex(contentDigest, deps.signingSecret);
    const providedSignature =
      request.headers.get("x-r05-signature")?.trim() ||
      request.headers.get("x-component-signature")?.trim() ||
      "";
    if (
      providedSignature.length > 0 &&
      !verifyHmacConstantTime(
        contentDigest,
        providedSignature,
        deps.signingSecret
      )
    ) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_SIGNATURE",
            message:
              "Provided HMAC-SHA256 signature does not match component payload digest.",
          },
        },
        400
      );
    }
    const signatureVerified = providedSignature !== "" || !!publisher;

    let degraded = false;
    let circuitOpen = false;
    if (payload.simulatePoolDegraded === true) {
      degraded = true;
      circuitOpen = circuitBreaker.recordFailure(tenantId);
    } else {
      circuitBreaker.recordSuccess(tenantId);
    }

    const nextVersion = expectedVersion + 1;
    const status = degraded ? "DEGRADED" : "PUBLISHED";
    const latestLedger = await deps.repository.getLatestLedgerEntry(
      tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      actorId,
      action: "UPDATE",
      recordId,
      version: nextVersion,
      contentDigest,
      prevChecksum,
    });

    const extraMetaJson = {
      componentSlug: payload.componentSlug,
      semver: payload.semver,
      contentDigest,
      signature,
      signatureVerified,
      topologicalOrder: dagResult.order,
      policyRuleCount: payload.policyRules.length,
      policyWarnings: policy.warnings,
      prevChecksum,
    };

    const updateResult = await deps.repository.updateOptimistic(FEATURE_KEY, {
      id: recordId,
      tenantId,
      expectedVersion,
      status,
      payloadJson: artifact,
      auditChecksum,
      degraded,
      extraMetaJson,
    });

    if (!updateResult.updated || !updateResult.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message:
              "Concurrent modification detected during optimistic update.",
            expectedVersion,
          },
        },
        409
      );
    }

    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "UPDATE",
      costUnits: computeCostUnits(payload),
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${updateResult.record.id}`,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "UPDATE",
        recordId: updateResult.record.id,
        componentSlug: payload.componentSlug,
        semver: payload.semver,
        version: updateResult.record.version,
        status: updateResult.record.status,
        degraded: updateResult.record.degraded,
        contentDigest,
        signature,
        signatureVerified,
        auditChecksum,
        prevChecksum,
      },
    });
    await emitCloudEvent(cloudEvent);

    const responseBody = {
      ok: true,
      featureId: FEATURE_ID,
      record: sanitizeRecord(updateResult.record),
      contentDigest,
      signature,
      signatureVerified,
      topologicalOrder: dagResult.order,
      auditChecksum,
      prevChecksum,
      degraded,
      circuitOpen,
      cloudEvent,
      serverMs: measureServerMs(startMs),
    };

    if (payload.stream === true) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "dag_verified",
          data: {
            acyclic: true,
            topologicalOrder: dagResult.order,
          },
        },
        {
          id: randomUUID(),
          event: "completed",
          data: responseBody,
        },
      ]);
    }

    return buildNoStoreJsonResponse(responseBody, 200);
  };

  const handleDelete = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps, {
      requiredRole: "admin",
    });
    if (!auth.ok) {
      return auth.response;
    }
    const { tenantId, actorId } = auth.principal;

    const rateResponse = checkRateLimit(tenantId);
    if (rateResponse) {
      return rateResponse;
    }

    const url = new URL(request.url);
    let recordId = url.searchParams.get("id")?.trim() ?? "";
    if (recordId.length === 0) {
      try {
        const body: unknown = await request.json();
        if (body && typeof body === "object" && "id" in body) {
          const candidate = (body as Record<string, unknown>).id;
          if (typeof candidate === "string") {
            recordId = candidate.trim();
          }
        }
      } catch {
        // Ignore empty or non-JSON DELETE body when id is absent
      }
    }

    if (recordId.length === 0) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message:
              "Record id is required via query parameter or request body.",
          },
        },
        400
      );
    }

    const existing = await deps.repository.findById(
      FEATURE_KEY,
      tenantId,
      recordId
    );
    if (!existing) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Component marketplace record '${recordId}' was not found.`,
          },
        },
        404
      );
    }

    const deleted = await deps.repository.softDelete(
      FEATURE_KEY,
      tenantId,
      recordId
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: `Component marketplace record '${recordId}' was already deleted.`,
          },
        },
        404
      );
    }

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      actorId,
      action: "DELETE",
      recordId,
      version: existing.version,
      prevChecksum,
    });

    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "DELETE",
      costUnits: 0,
      auditChecksum,
      prevChecksum,
    });

    const cloudEvent = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: `${tenantId}/${recordId}`,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        featureId: FEATURE_ID,
        action: "DELETE",
        recordId,
        version: existing.version,
        status: "DELETED",
        auditChecksum,
        prevChecksum,
      },
    });
    await emitCloudEvent(cloudEvent);

    return buildNoStoreJsonResponse(
      {
        ok: true,
        featureId: FEATURE_ID,
        deleted: true,
        id: recordId,
        status: "DELETED",
        auditChecksum,
        prevChecksum,
        cloudEvent,
        serverMs: measureServerMs(startMs),
      },
      200
    );
  };

  return {
    handleGet,
    handlePost,
    handlePatch,
    handleDelete,
  };
};

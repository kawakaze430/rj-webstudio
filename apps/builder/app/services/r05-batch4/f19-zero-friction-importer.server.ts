import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
  type R05Role,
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
  type SseProgressEvent,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch4RuntimeDeps } from "./runtime-composition.server";

export const F19_CONTRACT_ID = "internal.core.v1" as const;
export const F19_FEATURE_ID = "R05-F19" as const;
export const F19_MODEL_KEY = "r05OnboardingProgressF19" as const;
export const F19_EVENT_TYPE =
  "com.atelier.r05.zero_friction_importer_interactive_templates.v1" as const;
export const F19_ROUTE_SOURCE = "/api/v2/zero-friction-importer" as const;

export const ONBOARDING_STAGES = [
  "INIT",
  "SOURCE_VALIDATED",
  "TEMPLATE_MAPPED",
  "PREVIEW_READY",
  "PUBLISHED",
] as const;

export type OnboardingStage = (typeof ONBOARDING_STAGES)[number];

export const IMPORT_SOURCE_FORMATS = [
  "webflow",
  "figma",
  "html",
  "json-template",
] as const;

export type ImportSourceFormat = (typeof IMPORT_SOURCE_FORMATS)[number];

export const f19ImporterRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  sourceFormat: z.enum(["webflow", "figma", "html", "json-template"]),
  templateSlug: z
    .string()
    .min(1)
    .max(80)
    .regex(/^[a-z0-9-]+$/i),
  currentStage: z
    .enum([
      "INIT",
      "SOURCE_VALIDATED",
      "TEMPLATE_MAPPED",
      "PREVIEW_READY",
      "PUBLISHED",
    ])
    .default("INIT"),
  targetStage: z
    .enum([
      "INIT",
      "SOURCE_VALIDATED",
      "TEMPLATE_MAPPED",
      "PREVIEW_READY",
      "PUBLISHED",
    ])
    .default("SOURCE_VALIDATED"),
  markupSnippet: z.string().min(1).max(32_000),
  estimatedLcpMs: z.number().min(50).max(10_000).default(850),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F19ImporterRequest = z.infer<typeof f19ImporterRequestSchema>;

export interface ImportManifestPayload {
  readonly recordId: string;
  readonly tenantId: string;
  readonly sourceFormat: ImportSourceFormat;
  readonly templateSlug: string;
  readonly stage: OnboardingStage;
  readonly markupSha256: string;
  readonly estimatedLcpMs: number;
  readonly lcpBudgetPassed: boolean;
}

const UNSAFE_MARKUP_RULES: readonly {
  readonly token: string;
  readonly pattern: RegExp;
}[] = [
  { token: "<script", pattern: /<\s*script\b/i },
  { token: "javascript:", pattern: /javascript\s*:/i },
  { token: "onerror=", pattern: /\bonerror\s*=/i },
  { token: "onload=", pattern: /\bonload\s*=/i },
  { token: "eval(", pattern: /\beval\s*\(/i },
  { token: "new Function", pattern: /\bnew\s+Function\b/i },
];

const ALLOWED_STAGE_TRANSITIONS: Readonly<
  Record<OnboardingStage, readonly OnboardingStage[]>
> = {
  INIT: ["INIT", "SOURCE_VALIDATED"],
  SOURCE_VALIDATED: ["SOURCE_VALIDATED", "TEMPLATE_MAPPED"],
  TEMPLATE_MAPPED: ["TEMPLATE_MAPPED", "PREVIEW_READY"],
  PREVIEW_READY: ["PREVIEW_READY", "PUBLISHED"],
  PUBLISHED: ["PUBLISHED"],
};

export const detectUnsafeImportMarkup = (markup: string): readonly string[] => {
  const matched: string[] = [];
  for (const rule of UNSAFE_MARKUP_RULES) {
    if (rule.pattern.test(markup)) {
      matched.push(rule.token);
    }
  }
  return matched;
};

export const validateOnboardingTransition = (
  from: OnboardingStage,
  to: OnboardingStage
): {
  readonly allowed: boolean;
  readonly allowedNext: readonly OnboardingStage[];
} => {
  const allowedNext = ALLOWED_STAGE_TRANSITIONS[from];
  return {
    allowed: allowedNext.includes(to),
    allowedNext,
  };
};

export const signImportManifest = (
  manifest: ImportManifestPayload,
  secret: string
): string => hmacSha256Hex(canonicalJson(manifest), secret);

export const verifyImportManifest = (
  manifest: ImportManifestPayload,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(manifest), signatureHex, secret);

const isOnboardingStage = (value: unknown): value is OnboardingStage =>
  typeof value === "string" &&
  (ONBOARDING_STAGES as readonly string[]).includes(value);

const extractRequestHash = (extraMetaJson: unknown): string | null => {
  if (!extraMetaJson || typeof extraMetaJson !== "object") {
    return null;
  }
  const meta = extraMetaJson as Record<string, unknown>;
  return typeof meta.requestHash === "string" ? meta.requestHash : null;
};

const extractPersistedStage = (
  status: string,
  payloadJson: unknown
): OnboardingStage | null => {
  if (isOnboardingStage(status)) {
    return status;
  }
  if (payloadJson && typeof payloadJson === "object") {
    const obj = payloadJson as Record<string, unknown>;
    if (isOnboardingStage(obj.targetStage)) {
      return obj.targetStage;
    }
  }
  return null;
};

const resolveRequiredRole = (method: string): R05Role => {
  if (method === "DELETE") {
    return "admin";
  }
  if (method === "POST" || method === "PUT" || method === "PATCH") {
    return "editor";
  }
  return "viewer";
};

const parseBoundedLimit = (rawLimit: string | null): number => {
  if (!rawLimit) {
    return 50;
  }
  const parsed = Number.parseInt(rawLimit, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return 50;
  }
  return Math.min(parsed, 100);
};

const buildErrorResponse = (
  status: number,
  code: string,
  message: string,
  startedAt: number,
  details?: Record<string, unknown>
): Response =>
  buildNoStoreJsonResponse(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
      contractId: F19_CONTRACT_ID,
      featureId: F19_FEATURE_ID,
      serverMs: measureServerMs(startedAt),
    },
    status
  );

const computeRequestHash = (payload: F19ImporterRequest): string =>
  sha256Canonical({
    sourceFormat: payload.sourceFormat,
    templateSlug: payload.templateSlug,
    currentStage: payload.currentStage,
    targetStage: payload.targetStage,
    markupSnippet: payload.markupSnippet,
    estimatedLcpMs: payload.estimatedLcpMs,
  });

const appendAuditEntry = async (
  deps: Batch4RuntimeDeps,
  principal: VerifiedPrincipal,
  params: {
    readonly action: string;
    readonly recordId: string;
    readonly stage: string;
    readonly costUnits: number;
    readonly signature: string;
  }
): Promise<string> => {
  const latest = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F19_FEATURE_ID
  );
  const prevChecksum = latest?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F19_FEATURE_ID,
    actorId: principal.actorId,
    action: params.action,
    recordId: params.recordId,
    stage: params.stage,
    signature: params.signature,
  });
  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F19_FEATURE_ID,
    actorId: principal.actorId,
    action: params.action,
    costUnits: params.costUnits,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

const parseJsonBodySafe = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return { ok: false };
  }
};

export const handleF19Loader = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const authOutcome = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!authOutcome.ok) {
    return authOutcome.response;
  }
  const { principal } = authOutcome;

  const rate = deps.rateLimiter.consume(principal.tenantId);
  if (!rate.allowed) {
    return buildErrorResponse(
      429,
      "RATE_LIMIT_EXCEEDED",
      "Per-tenant rate limit exceeded.",
      startedAt,
      { remaining: rate.remaining }
    );
  }

  const url = new URL(request.url);
  const recordId = url.searchParams.get("id")?.trim();
  if (recordId) {
    const record = await deps.repository.findById(
      F19_MODEL_KEY,
      principal.tenantId,
      recordId
    );
    if (!record) {
      return buildErrorResponse(
        404,
        "NOT_FOUND",
        "Onboarding import record not found for tenant.",
        startedAt
      );
    }
    return buildNoStoreJsonResponse(
      {
        contractId: F19_CONTRACT_ID,
        featureId: F19_FEATURE_ID,
        tenantId: principal.tenantId,
        record,
        items: [record],
        records: [record],
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      200
    );
  }

  const limit = parseBoundedLimit(url.searchParams.get("limit"));
  const records = await deps.repository.listByTenant(
    F19_MODEL_KEY,
    principal.tenantId,
    limit
  );

  const wantsStream =
    url.searchParams.get("stream") === "1" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  if (wantsStream) {
    const events: SseProgressEvent[] = [
      {
        id: randomUUID(),
        event: "importer.snapshot",
        data: {
          contractId: F19_CONTRACT_ID,
          featureId: F19_FEATURE_ID,
          tenantId: principal.tenantId,
          count: records.length,
          items: records,
          records,
        },
      },
      {
        id: randomUUID(),
        event: "importer.complete",
        data: {
          status: "STREAM_COMPLETE",
          serverMs: measureServerMs(startedAt),
        },
      },
    ];
    return createSseProgressResponse(events);
  }

  return buildNoStoreJsonResponse(
    {
      contractId: F19_CONTRACT_ID,
      featureId: F19_FEATURE_ID,
      tenantId: principal.tenantId,
      count: records.length,
      items: records,
      records,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

export const handleF19Action = async (
  request: Request,
  deps: Batch4RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const method = request.method.toUpperCase();
  const requiredRole = resolveRequiredRole(method);

  const authOutcome = await authenticateR05Request(request, deps.auth, {
    requiredRole,
  });
  if (!authOutcome.ok) {
    return authOutcome.response;
  }
  const { principal } = authOutcome;

  const rate = deps.rateLimiter.consume(principal.tenantId);
  if (!rate.allowed) {
    return buildErrorResponse(
      429,
      "RATE_LIMIT_EXCEEDED",
      "Per-tenant rate limit exceeded.",
      startedAt,
      { remaining: rate.remaining }
    );
  }

  if (
    method !== "POST" &&
    method !== "PUT" &&
    method !== "PATCH" &&
    method !== "DELETE"
  ) {
    return buildErrorResponse(
      405,
      "METHOD_NOT_ALLOWED",
      `HTTP method '${method}' is not supported.`,
      startedAt
    );
  }

  const url = new URL(request.url);

  if (method === "DELETE") {
    let deleteId = url.searchParams.get("id")?.trim() ?? "";
    if (!deleteId) {
      const parsedBody = await parseJsonBodySafe(request);
      if (
        parsedBody.ok &&
        parsedBody.data &&
        typeof parsedBody.data === "object"
      ) {
        const rawId = (parsedBody.data as Record<string, unknown>).id;
        if (typeof rawId === "string") {
          deleteId = rawId.trim();
        }
      }
    }
    if (!deleteId) {
      return buildErrorResponse(
        400,
        "MISSING_RECORD_ID",
        "Record id is required for DELETE.",
        startedAt
      );
    }

    const deleted = await deps.repository.softDelete(
      F19_MODEL_KEY,
      principal.tenantId,
      deleteId
    );
    if (!deleted) {
      return buildErrorResponse(
        404,
        "NOT_FOUND",
        "Onboarding import record not found for tenant.",
        startedAt
      );
    }

    const auditChecksum = await appendAuditEntry(deps, principal, {
      action: "DELETE",
      recordId: deleteId,
      stage: "DELETED",
      costUnits: 1,
      signature: sha256Canonical({ deleteId, tenantId: principal.tenantId }),
    });

    const event = buildCloudEvent({
      type: F19_EVENT_TYPE,
      source: F19_ROUTE_SOURCE,
      subject: deleteId,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        action: "DELETE",
        recordId: deleteId,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        contractId: F19_CONTRACT_ID,
        featureId: F19_FEATURE_ID,
        deleted: true,
        id: deleteId,
        auditChecksum,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      200
    );
  }

  const parsedJson = await parseJsonBodySafe(request);
  if (!parsedJson.ok) {
    return buildErrorResponse(
      400,
      "INVALID_JSON",
      "Request body must be valid JSON.",
      startedAt
    );
  }

  const validated = f19ImporterRequestSchema.safeParse(parsedJson.data);
  if (!validated.success) {
    return buildErrorResponse(
      400,
      "VALIDATION_ERROR",
      "Request payload failed schema validation.",
      startedAt,
      { issues: validated.error.issues }
    );
  }

  const payload = validated.data;

  const unsafePatterns = detectUnsafeImportMarkup(payload.markupSnippet);
  if (unsafePatterns.length > 0) {
    return buildErrorResponse(
      400,
      "UNSAFE_IMPORT_MARKUP",
      "Import markup contains disallowed executable patterns.",
      startedAt,
      { blockedPatterns: unsafePatterns }
    );
  }

  const requestHash = computeRequestHash(payload);
  const explicitIdempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    request.headers.get("x-idempotency-key")?.trim() ||
    "";

  if (method === "POST" && explicitIdempotencyKey.length > 0) {
    const existingByKey = await deps.repository.findByIdempotencyKey(
      F19_MODEL_KEY,
      principal.tenantId,
      explicitIdempotencyKey
    );
    if (existingByKey) {
      const priorHash = extractRequestHash(existingByKey.extraMetaJson);
      if (priorHash && priorHash !== requestHash) {
        return buildErrorResponse(
          409,
          "IDEMPOTENCY_KEY_CONFLICT",
          "Idempotency key was already used with a different request payload.",
          startedAt,
          { idempotencyKey: explicitIdempotencyKey }
        );
      }
      return buildNoStoreJsonResponse(
        {
          contractId: F19_CONTRACT_ID,
          featureId: F19_FEATURE_ID,
          idempotentReplay: true,
          record: existingByKey,
          rateLimitRemaining: rate.remaining,
          serverMs: measureServerMs(startedAt),
        },
        200
      );
    }
  }

  const recordId =
    method === "POST"
      ? (payload.id ?? randomUUID())
      : (payload.id ?? url.searchParams.get("id")?.trim() ?? "");

  if (method !== "POST" && !recordId) {
    return buildErrorResponse(
      400,
      "MISSING_RECORD_ID",
      `Record id is required for ${method}.`,
      startedAt
    );
  }

  const existingRecord =
    method === "POST"
      ? null
      : await deps.repository.findById(
          F19_MODEL_KEY,
          principal.tenantId,
          recordId
        );

  if (method !== "POST" && !existingRecord) {
    return buildErrorResponse(
      404,
      "NOT_FOUND",
      "Onboarding import record not found for tenant.",
      startedAt
    );
  }

  const fromStage: OnboardingStage =
    existingRecord !== null
      ? (extractPersistedStage(
          existingRecord.status,
          existingRecord.payloadJson
        ) ?? payload.currentStage)
      : payload.currentStage;

  const transition = validateOnboardingTransition(
    fromStage,
    payload.targetStage
  );
  if (!transition.allowed) {
    return buildErrorResponse(
      409,
      "INVALID_STAGE_TRANSITION",
      `Illegal onboarding stage transition from '${fromStage}' to '${payload.targetStage}'.`,
      startedAt,
      {
        from: fromStage,
        to: payload.targetStage,
        allowedNext: transition.allowedNext,
      }
    );
  }

  let degraded = false;
  let circuitBreakerOpen = false;
  if (payload.simulateUpstreamFailure === true) {
    circuitBreakerOpen = deps.circuitBreaker.recordFailure(principal.tenantId);
    degraded = true;
  } else if (deps.circuitBreaker.isOpen(principal.tenantId)) {
    circuitBreakerOpen = true;
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(principal.tenantId);
  }

  const lcpBudgetPassed = payload.estimatedLcpMs < 1200;
  const markupSha256 = sha256Canonical(payload.markupSnippet);
  const manifest: ImportManifestPayload = {
    recordId,
    tenantId: principal.tenantId,
    sourceFormat: payload.sourceFormat,
    templateSlug: payload.templateSlug,
    stage: payload.targetStage,
    markupSha256,
    estimatedLcpMs: payload.estimatedLcpMs,
    lcpBudgetPassed,
  };
  const manifestSignature = signImportManifest(manifest, deps.encryptionSecret);
  const manifestVerified = verifyImportManifest(
    manifest,
    manifestSignature,
    deps.encryptionSecret
  );

  const persistedPayload = {
    sourceFormat: payload.sourceFormat,
    templateSlug: payload.templateSlug,
    currentStage: fromStage,
    targetStage: payload.targetStage,
    markupSnippet: payload.markupSnippet,
    markupSha256,
    estimatedLcpMs: payload.estimatedLcpMs,
    lcpBudgetPassed,
    manifest,
    manifestSignature,
    manifestVerified,
    fallbackTemplate: degraded
      ? {
          mode: "degraded-static-template",
          templateSlug: payload.templateSlug,
          reason: circuitBreakerOpen
            ? "CIRCUIT_BREAKER_OPEN"
            : "UPSTREAM_IMPORT_FAILURE",
        }
      : null,
  };

  const extraMetaJson = {
    requestHash,
    lcpBudgetPassed,
    manifestSignature,
    manifestVerified,
    circuitBreakerOpen,
    actorId: principal.actorId,
  };

  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    F19_FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F19_FEATURE_ID,
    actorId: principal.actorId,
    action: method,
    recordId,
    stage: payload.targetStage,
    manifestSignature,
    degraded,
  });

  if (method === "POST") {
    const idempotencyKey = explicitIdempotencyKey || randomUUID();
    const created = await deps.repository.createRecord(F19_MODEL_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey,
      status: payload.targetStage,
      payloadJson: persistedPayload,
      extraMetaJson,
      auditChecksum,
      degraded,
    });

    await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: F19_FEATURE_ID,
      actorId: principal.actorId,
      action: "CREATE",
      costUnits: degraded ? 0 : 1,
      auditChecksum,
      prevChecksum,
    });

    const event = buildCloudEvent({
      type: F19_EVENT_TYPE,
      source: F19_ROUTE_SOURCE,
      subject: created.id,
      traceparent: request.headers.get("traceparent") ?? undefined,
      data: {
        action: "CREATE",
        recordId: created.id,
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        sourceFormat: payload.sourceFormat,
        templateSlug: payload.templateSlug,
        stage: payload.targetStage,
        lcpBudgetPassed,
        degraded,
        circuitBreakerOpen,
        manifestSignature,
      },
    });

    if (payload.streamSse === true) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "importer.validated",
          data: {
            recordId: created.id,
            sourceFormat: payload.sourceFormat,
            templateSlug: payload.templateSlug,
            lcpBudgetPassed,
          },
        },
        {
          id: randomUUID(),
          event: "importer.persisted",
          data: {
            record: created,
            manifest,
            manifestSignature,
            manifestVerified,
            degraded,
            circuitBreakerOpen,
            event,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        contractId: F19_CONTRACT_ID,
        featureId: F19_FEATURE_ID,
        idempotentReplay: false,
        record: created,
        manifest,
        manifestSignature,
        manifestVerified,
        lcpBudgetPassed,
        degraded,
        circuitBreakerOpen,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      201
    );
  }

  if (!existingRecord) {
    return buildErrorResponse(
      404,
      "NOT_FOUND",
      "Onboarding import record not found for tenant.",
      startedAt
    );
  }

  const expectedVersion = payload.expectedVersion ?? existingRecord.version;
  const updateResult = await deps.repository.updateOptimistic(F19_MODEL_KEY, {
    id: recordId,
    tenantId: principal.tenantId,
    expectedVersion,
    status: payload.targetStage,
    payloadJson: persistedPayload,
    extraMetaJson,
    auditChecksum,
    degraded,
  });

  if (!updateResult.updated || !updateResult.record) {
    return buildErrorResponse(
      409,
      "OPTIMISTIC_LOCK_CONFLICT",
      "Record version conflict during optimistic update.",
      startedAt,
      {
        expectedVersion,
        currentVersion: existingRecord.version,
      }
    );
  }

  await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F19_FEATURE_ID,
    actorId: principal.actorId,
    action: "UPDATE",
    costUnits: degraded ? 0 : 1,
    auditChecksum,
    prevChecksum,
  });

  const event = buildCloudEvent({
    type: F19_EVENT_TYPE,
    source: F19_ROUTE_SOURCE,
    subject: updateResult.record.id,
    traceparent: request.headers.get("traceparent") ?? undefined,
    data: {
      action: "UPDATE",
      recordId: updateResult.record.id,
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      sourceFormat: payload.sourceFormat,
      templateSlug: payload.templateSlug,
      stage: payload.targetStage,
      version: updateResult.record.version,
      lcpBudgetPassed,
      degraded,
      circuitBreakerOpen,
      manifestSignature,
    },
  });

  if (payload.streamSse === true) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "importer.stage_advanced",
        data: {
          recordId: updateResult.record.id,
          from: fromStage,
          to: payload.targetStage,
          version: updateResult.record.version,
        },
      },
      {
        id: randomUUID(),
        event: "importer.persisted",
        data: {
          record: updateResult.record,
          manifest,
          manifestSignature,
          manifestVerified,
          lcpBudgetPassed,
          degraded,
          circuitBreakerOpen,
          event,
          serverMs: measureServerMs(startedAt),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      contractId: F19_CONTRACT_ID,
      featureId: F19_FEATURE_ID,
      record: updateResult.record,
      manifest,
      manifestSignature,
      manifestVerified,
      lcpBudgetPassed,
      degraded,
      circuitBreakerOpen,
      event,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

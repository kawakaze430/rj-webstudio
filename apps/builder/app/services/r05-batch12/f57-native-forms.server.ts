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
  validateDagKahn,
} from "../r05-batch1/resilience-and-crypto.server";
import {
  getBatch12RuntimeDeps,
  type Batch12RuntimeDeps,
} from "./runtime-composition.server";

export const F57_FEATURE_ID = "R05-F57" as const;
export const F57_CONTRACT_ID = "internal.core.v1" as const;
export const F57_MODEL_KEY = "r05NativeFormsF57" as const;
export const F57_EVENT_TYPE =
  "com.atelier.r05.r22_native_forms_surveys_r26_lead_capture_blocks.v1" as const;
export const F57_ROUTE_SOURCE = "/api/v2/native-forms" as const;
export const F57_SUBMIT_SLA_MS = 150 as const;

const SAFE_FIELD_NAME_RE = /^[a-zA-Z0-9_.-]+$/;
const SAFE_CSS_TOKEN_RE = /^--[a-zA-Z0-9_-]+$/;
const SAFE_CSS_VALUE_RE = /^[a-zA-Z0-9#%(),.\s_/-]+$/;

export const f57FormStepSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  nextStepId: z.string().min(1).max(120).nullable().optional(),
  conditionExpr: z.string().max(400).optional(),
});

export const f57NativeFormsRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  formSlug: z.string().min(2).max(120),
  steps: z.array(f57FormStepSchema).default([]),
  r26CrmMapping: z.record(z.string(), z.string()).default({}),
  designTokens: z.record(z.string(), z.string()).default({}),
  honeypotField: z.string().min(1).max(80).default("_hp_trap"),
  honeypotValue: z.string().optional(),
  expectedSubmitMs: z.number().nonnegative().default(85),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F57FormStep = z.infer<typeof f57FormStepSchema>;
export type F57NativeFormsRequest = z.infer<typeof f57NativeFormsRequestSchema>;

const extractLedgerHash = (entry: {
  readonly auditChecksum?: string;
  readonly entryHash?: string;
}): string => entry.entryHash ?? entry.auditChecksum ?? "";

export const validateFormStepsDag = (
  steps: readonly F57FormStep[]
):
  | { readonly acyclic: true; readonly order: readonly string[] }
  | { readonly acyclic: false; readonly cycleNodes: readonly string[] } => {
  const nodes = steps.map((step) => step.id);
  const edges = steps.flatMap((step) =>
    step.nextStepId ? [{ from: step.id, to: step.nextStepId }] : []
  );
  return validateDagKahn(nodes, edges);
};

export const computeSchemaSyncRatio = (
  r26CrmMapping: Readonly<Record<string, string>>
): {
  readonly schemaSyncRatio: number;
  readonly validMappings: number;
  readonly totalMappings: number;
} => {
  const entries = Object.entries(r26CrmMapping);
  if (entries.length === 0) {
    return { schemaSyncRatio: 1.0, validMappings: 0, totalMappings: 0 };
  }
  const validMappings = entries.filter(([formField, crmField]) => {
    const k = formField.trim();
    const v = crmField.trim();
    return SAFE_FIELD_NAME_RE.test(k) && SAFE_FIELD_NAME_RE.test(v);
  }).length;
  return {
    schemaSyncRatio: Number((validMappings / entries.length).toFixed(4)),
    validMappings,
    totalMappings: entries.length,
  };
};

export const buildShadowDomTokenCss = (
  designTokens: Readonly<Record<string, string>>
): string => {
  const declarations = Object.entries(designTokens).flatMap(
    ([token, value]) => {
      const trimmedToken = token.trim();
      const trimmedValue = value.trim();
      const cssName = trimmedToken.startsWith("--")
        ? trimmedToken
        : `--r05-${trimmedToken}`;
      if (
        !SAFE_CSS_TOKEN_RE.test(cssName) ||
        !SAFE_CSS_VALUE_RE.test(trimmedValue)
      ) {
        return [];
      }
      return [`  ${cssName}: ${trimmedValue};`];
    }
  );
  return `:host {\n  display: block;\n  contain: content;\n${declarations.join("\n")}\n}`;
};

const evaluateFormPayload = (
  payload: F57NativeFormsRequest
):
  | {
      readonly ok: true;
      readonly stepOrder: readonly string[];
      readonly schemaSyncRatio: number;
      readonly validMappings: number;
      readonly totalMappings: number;
      readonly shadowDomTokenCss: string;
      readonly spamBlocked: boolean;
      readonly slaWithinBudget: boolean;
      readonly payloadDigest: string;
    }
  | {
      readonly ok: false;
      readonly cycleNodes: readonly string[];
    } => {
  const dag = validateFormStepsDag(payload.steps);
  if (!dag.acyclic) {
    return { ok: false, cycleNodes: dag.cycleNodes };
  }
  const sync = computeSchemaSyncRatio(payload.r26CrmMapping);
  const shadowDomTokenCss = buildShadowDomTokenCss(payload.designTokens);
  const spamBlocked =
    typeof payload.honeypotValue === "string" &&
    payload.honeypotValue.trim().length > 0;
  const slaWithinBudget = payload.expectedSubmitMs < F57_SUBMIT_SLA_MS;
  const payloadDigest = sha256Canonical({
    formSlug: payload.formSlug,
    steps: payload.steps,
    r26CrmMapping: payload.r26CrmMapping,
    designTokens: payload.designTokens,
    honeypotField: payload.honeypotField,
    spamBlocked,
    expectedSubmitMs: payload.expectedSubmitMs,
    schemaSyncRatio: sync.schemaSyncRatio,
  });
  return {
    ok: true,
    stepOrder: dag.order,
    schemaSyncRatio: sync.schemaSyncRatio,
    validMappings: sync.validMappings,
    totalMappings: sync.totalMappings,
    shadowDomTokenCss,
    spamBlocked,
    slaWithinBudget,
    payloadDigest,
  };
};

const appendF57Audit = async (
  deps: Batch12RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  entityId: string,
  detailJson: unknown
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F57_FEATURE_ID,
    actorId: principal.actorId,
    action,
    entityId,
    detailJson,
  });
  return extractLedgerHash(entry);
};

export const handleF57Loader = async (
  request: Request,
  deps: Batch12RuntimeDeps = getBatch12RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return buildNoStoreJsonResponse(
      {
        error: { code: auth.code, message: auth.message },
        degraded: false,
      },
      auth.status
    );
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F57.",
        },
        degraded: false,
        remaining: rate.remaining,
      },
      429
    );
  }

  const url = new URL(request.url);
  const idParam = url.searchParams.get("id")?.trim();
  const streamSse =
    url.searchParams.get("stream") === "sse" ||
    url.searchParams.get("stream") === "1" ||
    (request.headers.get("accept")?.includes("text/event-stream") ?? false);

  const records = idParam
    ? [
        await deps.repository.findById(
          F57_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F57_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Native form definition not found for tenant.",
        },
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
        remaining: rate.remaining,
      },
      404
    );
  }

  const ledger = await deps.repository.listAuditLedger(
    auth.principal.tenantId,
    F57_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "native_forms.snapshot",
        data: {
          featureId: F57_FEATURE_ID,
          contract: F57_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          remaining: rate.remaining,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "native_forms.complete",
        data: {
          status: "ok",
          ledgerCount: ledger.length,
          degraded: circuitOpen,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F57_FEATURE_ID,
      contract: F57_CONTRACT_ID,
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

export const handleF57Action = async (
  request: Request,
  deps: Batch12RuntimeDeps = getBatch12RuntimeDeps()
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const requiredRole = method === "DELETE" ? "admin" : "editor";
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole,
  });
  if (!auth.ok) {
    return buildNoStoreJsonResponse(
      {
        error: { code: auth.code, message: auth.message },
        degraded: false,
      },
      auth.status
    );
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F57.",
        },
        degraded: false,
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
          degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
          remaining: rate.remaining,
        },
        400
      );
    }
    const deleted = await deps.repository.softDeleteCascade(
      F57_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "Native form definition not found.",
          },
          degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
          remaining: rate.remaining,
        },
        404
      );
    }
    const auditChecksum = await appendF57Audit(
      deps,
      auth.principal,
      "DELETE_NATIVE_FORM",
      idParam,
      { id: idParam, softDeleted: true }
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F57_FEATURE_ID,
        contract: F57_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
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
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
        remaining: rate.remaining,
      },
      400
    );
  }

  const parsed = f57NativeFormsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid native forms request payload.",
          issues: parsed.error.issues,
        },
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
        remaining: rate.remaining,
      },
      400
    );
  }

  const payload = parsed.data;
  const evaluation = evaluateFormPayload(payload);
  if (!evaluation.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "CYCLIC_STEP_GRAPH",
          message: "Form steps graph contains a cycle and must be a DAG.",
          cycleNodes: evaluation.cycleNodes,
        },
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
        remaining: rate.remaining,
      },
      400
    );
  }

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

  const recordStatus = evaluation.spamBlocked
    ? "SPAM_BLOCKED"
    : degraded
      ? "DEGRADED"
      : "ACTIVE";
  const shouldStreamSse = Boolean(payload.streamSse || streamQuery);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
          degraded,
          remaining: rate.remaining,
        },
        400
      );
    }

    const auditChecksum = await appendF57Audit(
      deps,
      auth.principal,
      "UPDATE_NATIVE_FORM",
      payload.id,
      {
        formSlug: payload.formSlug,
        payloadDigest: evaluation.payloadDigest,
        spamBlocked: evaluation.spamBlocked,
      }
    );

    const submissionReceiptSig = hmacSha256Hex(
      canonicalJson({
        tenantId: auth.principal.tenantId,
        id: payload.id,
        formSlug: payload.formSlug,
        status: recordStatus,
        schemaSyncRatio: evaluation.schemaSyncRatio,
        spamBlocked: evaluation.spamBlocked,
        payloadDigest: evaluation.payloadDigest,
        auditChecksum,
      }),
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F57_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: recordStatus,
      payloadJson: payload,
      extraMetaJson: {
        payloadHash: evaluation.payloadDigest,
        stepOrder: evaluation.stepOrder,
        schemaSyncRatio: evaluation.schemaSyncRatio,
        validMappings: evaluation.validMappings,
        totalMappings: evaluation.totalMappings,
        shadowDomTokenCss: evaluation.shadowDomTokenCss,
        spamBlocked: evaluation.spamBlocked,
        slaWithinBudget: evaluation.slaWithinBudget,
        submissionReceiptSig,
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
              message: "Native form definition not found.",
            },
            degraded,
            remaining: rate.remaining,
          },
          404
        );
      }
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F57 record.",
          },
          degraded,
          remaining: rate.remaining,
        },
        409
      );
    }

    const event = buildCloudEvent({
      type: F57_EVENT_TYPE,
      source: F57_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        formSlug: payload.formSlug,
        status: recordStatus,
        spamBlocked: evaluation.spamBlocked,
        schemaSyncRatio: evaluation.schemaSyncRatio,
        expectedSubmitMs: payload.expectedSubmitMs,
        slaWithinBudget: evaluation.slaWithinBudget,
        stepOrder: evaluation.stepOrder,
        degraded,
      },
    });

    if (shouldStreamSse) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "native_forms.updated",
          data: {
            recordId: updated.record.id,
            formSlug: payload.formSlug,
            schemaSyncRatio: evaluation.schemaSyncRatio,
            spamBlocked: evaluation.spamBlocked,
            remaining: rate.remaining,
          },
        },
        {
          id: randomUUID(),
          event: "native_forms.completed",
          data: { eventId: event.id, submissionReceiptSig, degraded },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: F57_FEATURE_ID,
        contract: F57_CONTRACT_ID,
        record: updated.record,
        stepOrder: evaluation.stepOrder,
        schemaSyncRatio: evaluation.schemaSyncRatio,
        shadowDomTokenCss: evaluation.shadowDomTokenCss,
        spamBlocked: evaluation.spamBlocked,
        slaWithinBudget: evaluation.slaWithinBudget,
        submissionReceiptSig,
        auditChecksum,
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
    F57_MODEL_KEY,
    auth.principal.tenantId,
    idempotencyKey
  );
  if (existing) {
    const existingHash = (
      existing.extraMetaJson as { readonly payloadHash?: string } | null
    )?.payloadHash;
    if (existingHash && existingHash !== evaluation.payloadDigest) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: "Idempotency-Key reused with different payload.",
          },
          degraded,
          remaining: rate.remaining,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F57_FEATURE_ID,
        contract: F57_CONTRACT_ID,
        replayed: true,
        record: existing,
        degraded: existing.degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF57Audit(
    deps,
    auth.principal,
    evaluation.spamBlocked ? "BLOCK_SPAM_NATIVE_FORM" : "CREATE_NATIVE_FORM",
    recordId,
    {
      formSlug: payload.formSlug,
      payloadDigest: evaluation.payloadDigest,
      spamBlocked: evaluation.spamBlocked,
    }
  );

  const submissionReceiptSig = hmacSha256Hex(
    canonicalJson({
      tenantId: auth.principal.tenantId,
      id: recordId,
      formSlug: payload.formSlug,
      status: recordStatus,
      schemaSyncRatio: evaluation.schemaSyncRatio,
      spamBlocked: evaluation.spamBlocked,
      payloadDigest: evaluation.payloadDigest,
      auditChecksum,
    }),
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F57_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: recordStatus,
    payloadJson: payload,
    extraMetaJson: {
      payloadHash: evaluation.payloadDigest,
      stepOrder: evaluation.stepOrder,
      schemaSyncRatio: evaluation.schemaSyncRatio,
      validMappings: evaluation.validMappings,
      totalMappings: evaluation.totalMappings,
      shadowDomTokenCss: evaluation.shadowDomTokenCss,
      spamBlocked: evaluation.spamBlocked,
      slaWithinBudget: evaluation.slaWithinBudget,
      submissionReceiptSig,
    },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F57_EVENT_TYPE,
    source: F57_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      formSlug: payload.formSlug,
      status: recordStatus,
      spamBlocked: evaluation.spamBlocked,
      schemaSyncRatio: evaluation.schemaSyncRatio,
      expectedSubmitMs: payload.expectedSubmitMs,
      slaWithinBudget: evaluation.slaWithinBudget,
      stepOrder: evaluation.stepOrder,
      degraded,
    },
  });

  if (shouldStreamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "native_forms.created",
        data: {
          recordId: created.id,
          formSlug: payload.formSlug,
          schemaSyncRatio: evaluation.schemaSyncRatio,
          spamBlocked: evaluation.spamBlocked,
          remaining: rate.remaining,
        },
      },
      {
        id: randomUUID(),
        event: "native_forms.completed",
        data: { eventId: event.id, submissionReceiptSig, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F57_FEATURE_ID,
      contract: F57_CONTRACT_ID,
      record: created,
      stepOrder: evaluation.stepOrder,
      schemaSyncRatio: evaluation.schemaSyncRatio,
      shadowDomTokenCss: evaluation.shadowDomTokenCss,
      spamBlocked: evaluation.spamBlocked,
      slaWithinBudget: evaluation.slaWithinBudget,
      submissionReceiptSig,
      auditChecksum,
      event,
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

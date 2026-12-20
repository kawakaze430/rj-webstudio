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

export const F48_FEATURE_ID = "R05-F48" as const;
export const F48_CONTRACT_ID = "internal.core.v1" as const;
export const F48_MODEL_KEY = "r05CwvCarbonGatesF48" as const;
export const F48_EVENT_TYPE =
  "com.atelier.r05.core_web_vitals_carbon_budget_publish_gate.v1" as const;
export const F48_ROUTE_SOURCE = "/api/v2/cwv-carbon-gate" as const;
export const F48_MAX_LCP_MS = 2500;
export const F48_MAX_INP_MS = 200;
export const F48_MAX_CLS = 0.1;
export const F48_MAX_CARBON_G_CO2 = 0.5;

export const f48CwvCarbonGateRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  deploymentId: z.string().min(1).max(80),
  lcpMs: z.number().min(0),
  inpMs: z.number().min(0),
  cls: z.number().min(0),
  bundleKb: z.number().min(0),
  gCo2PerView: z.number().min(0),
  enforceGate: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F48CwvCarbonGateRequest = z.infer<
  typeof f48CwvCarbonGateRequestSchema
>;

export type EvaluateCwvCarbonGateResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly deploymentId: string;
      readonly lcpMs: number;
      readonly inpMs: number;
      readonly cls: number;
      readonly bundleKb: number;
      readonly gCo2PerView: number;
      readonly passed: true;
      readonly checkMs: number;
      readonly gateDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "CWV_CARBON_GATE_BLOCKED";
      readonly violations: readonly string[];
    };

export const evaluateCwvCarbonGate = (
  tenantId: string,
  input: F48CwvCarbonGateRequest
): EvaluateCwvCarbonGateResult => {
  const startMs = performance.now();
  const violations: string[] = [];

  if (input.lcpMs > F48_MAX_LCP_MS) {
    violations.push(
      `LCP ${input.lcpMs}ms exceeds budget of ${F48_MAX_LCP_MS}ms`
    );
  }
  if (input.inpMs > F48_MAX_INP_MS) {
    violations.push(
      `INP ${input.inpMs}ms exceeds budget of ${F48_MAX_INP_MS}ms`
    );
  }
  if (input.cls > F48_MAX_CLS) {
    violations.push(`CLS ${input.cls} exceeds budget of ${F48_MAX_CLS}`);
  }
  if (input.gCo2PerView > F48_MAX_CARBON_G_CO2) {
    violations.push(
      `Carbon ${input.gCo2PerView}g CO2/view exceeds budget of ${F48_MAX_CARBON_G_CO2}g CO2/view`
    );
  }

  if (violations.length > 0 && input.enforceGate) {
    return {
      ok: false,
      reason: "CWV_CARBON_GATE_BLOCKED",
      violations,
    };
  }

  const gateDigest = sha256Canonical({
    tenantId,
    deploymentId: input.deploymentId,
    lcpMs: input.lcpMs,
    inpMs: input.inpMs,
    cls: input.cls,
    bundleKb: input.bundleKb,
    gCo2PerView: input.gCo2PerView,
    enforceGate: input.enforceGate,
    passed: true,
  });
  const checkMs = measureServerMs(startMs);

  return {
    ok: true,
    tenantId,
    deploymentId: input.deploymentId,
    lcpMs: input.lcpMs,
    inpMs: input.inpMs,
    cls: input.cls,
    bundleKb: input.bundleKb,
    gCo2PerView: input.gCo2PerView,
    passed: true,
    checkMs,
    gateDigest,
  };
};

export const signCwvGateAttestation = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyCwvGateAttestation = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF48Audit = async (
  deps: Batch10RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F48_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF48Loader = async (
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
          message: "Rate limit exceeded for R05-F48.",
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
          F48_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F48_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "CWV & carbon gate record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F48_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  const thresholds = {
    maxLcpMs: F48_MAX_LCP_MS,
    maxInpMs: F48_MAX_INP_MS,
    maxCls: F48_MAX_CLS,
    maxCarbonGCo2: F48_MAX_CARBON_G_CO2,
  };

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "cwv_carbon_gate.snapshot",
        data: {
          featureId: F48_FEATURE_ID,
          contract: F48_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          thresholds,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "cwv_carbon_gate.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F48_FEATURE_ID,
      contract: F48_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      thresholds,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF48Action = async (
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
          message: "Rate limit exceeded for R05-F48.",
        },
        remaining: rate.remaining,
      },
      429
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const idParam = url.searchParams.get("id")?.trim();
    if (!idParam) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F48_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF48Audit(
      deps,
      auth.principal,
      "DELETE_CWV_CARBON_GATE",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F48_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f48CwvCarbonGateRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid CWV & carbon gate request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const evaluation = evaluateCwvCarbonGate(auth.principal.tenantId, payload);
  if (!evaluation.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: evaluation.reason,
          message:
            "Publish blocked due to Core Web Vitals or carbon budget violations.",
          violations: evaluation.violations,
        },
      },
      422
    );
  }

  const payloadHash = sha256Canonical({
    deploymentId: payload.deploymentId,
    lcpMs: payload.lcpMs,
    inpMs: payload.inpMs,
    cls: payload.cls,
    bundleKb: payload.bundleKb,
    gCo2PerView: payload.gCo2PerView,
    enforceGate: payload.enforceGate,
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

  const attestationSignature = signCwvGateAttestation(
    evaluation,
    deps.signingSecret
  );

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF48Audit(
      deps,
      auth.principal,
      "UPDATE_CWV_CARBON_GATE",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F48_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, evaluation, attestationSignature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message:
              updated.reason === "NOT_FOUND"
                ? "R05-F48 record not found for tenant."
                : "Optimistic lock conflict on R05-F48 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F48_FEATURE_ID,
        contract: F48_CONTRACT_ID,
        record: updated.record,
        evaluation,
        attestationSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F48_MODEL_KEY,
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
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F48_FEATURE_ID,
        contract: F48_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF48Audit(
    deps,
    auth.principal,
    "CREATE_CWV_CARBON_GATE",
    payloadHash
  );
  const created = await deps.repository.createRecord(F48_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, evaluation, attestationSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F48_EVENT_TYPE,
    source: F48_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      deploymentId: evaluation.deploymentId,
      lcpMs: evaluation.lcpMs,
      inpMs: evaluation.inpMs,
      cls: evaluation.cls,
      bundleKb: evaluation.bundleKb,
      gCo2PerView: evaluation.gCo2PerView,
      passed: evaluation.passed,
      gateDigest: evaluation.gateDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "cwv_carbon_gate.evaluated",
        data: {
          recordId: created.id,
          deploymentId: evaluation.deploymentId,
          lcpMs: evaluation.lcpMs,
          inpMs: evaluation.inpMs,
          cls: evaluation.cls,
          bundleKb: evaluation.bundleKb,
          gCo2PerView: evaluation.gCo2PerView,
          passed: evaluation.passed,
          gateDigest: evaluation.gateDigest,
        },
      },
      {
        id: randomUUID(),
        event: "cwv_carbon_gate.completed",
        data: { eventId: event.id, attestationSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F48_FEATURE_ID,
      contract: F48_CONTRACT_ID,
      record: created,
      evaluation,
      attestationSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch3FeatureKey } from "./prisma-repositories.server";
import type { Batch3RuntimeDeps } from "./runtime-composition.server";

const FEATURE_KEY: Batch3FeatureKey = "r05CiQualitySnapshotsF15";
const FEATURE_ID = "R05-F15";
const CONTRACT_VERSION = "internal.core.v1";
const EVENT_TYPE =
  "com.atelier.r05.automated_contract_load_regression_ci_suite.v1";
const EVENT_SOURCE = "/api/v2/ci-quality-gate";

export const f15CiQualityGateSchema = z.object({
  suiteName: z.string().trim().min(1).max(160),
  commitSha: z.string().trim().min(7).max(64),
  passedTests: z.number().int().min(0).default(0),
  failedTests: z.number().int().min(0).default(0),
  skippedTests: z.number().int().min(0).default(0),
  p95LatencyMs: z.number().min(0).default(0),
  schemaDriftDetected: z.boolean().default(false),
  idorTestsPassed: z.boolean().default(true),
  expectedVersion: z.number().int().min(1).optional(),
  simulateUpstreamFailure: z.boolean().default(false),
  streamSse: z.boolean().default(false),
});

export type F15CiQualityGateInput = z.infer<typeof f15CiQualityGateSchema>;

export interface CiQualityGateEvaluation {
  readonly verdict: "PASSED" | "FAILED";
  readonly totalTests: number;
  readonly passRatePct: number;
  readonly failureReasons: readonly string[];
}

export const evaluateCiQualityGate = (
  input: Pick<
    F15CiQualityGateInput,
    | "passedTests"
    | "failedTests"
    | "skippedTests"
    | "schemaDriftDetected"
    | "idorTestsPassed"
  >
): CiQualityGateEvaluation => {
  const failureReasons: string[] = [];
  if (input.failedTests > 0) {
    failureReasons.push("FAILED_TESTS_PRESENT");
  }
  if (input.skippedTests > 0) {
    failureReasons.push("SKIPPED_TESTS_PRESENT");
  }
  if (input.schemaDriftDetected) {
    failureReasons.push("SCHEMA_DRIFT_DETECTED");
  }
  if (!input.idorTestsPassed) {
    failureReasons.push("IDOR_TESTS_FAILED");
  }

  const verdict: "PASSED" | "FAILED" =
    input.failedTests === 0 &&
    input.skippedTests === 0 &&
    !input.schemaDriftDetected &&
    input.idorTestsPassed
      ? "PASSED"
      : "FAILED";

  const totalTests = input.passedTests + input.failedTests + input.skippedTests;
  const passRatePct =
    totalTests === 0
      ? 100
      : Number(((input.passedTests / totalTests) * 100).toFixed(2));

  return {
    verdict,
    totalTests,
    passRatePct,
    failureReasons,
  };
};

const parseJsonBody = async (
  request: Request
): Promise<
  { readonly ok: true; readonly data: unknown } | { readonly ok: false }
> => {
  try {
    const parsed: unknown = await request.json();
    return { ok: true, data: parsed };
  } catch {
    return { ok: false };
  }
};

const extractRecordId = (url: URL, rawBody: unknown): string | null => {
  const queryId = url.searchParams.get("id")?.trim();
  if (queryId && queryId.length > 0) {
    return queryId;
  }
  if (rawBody !== null && typeof rawBody === "object") {
    const bodyObj = rawBody as Record<string, unknown>;
    if (typeof bodyObj.id === "string" && bodyObj.id.trim().length > 0) {
      return bodyObj.id.trim();
    }
  }
  return null;
};

const readStoredFingerprint = (extraMetaJson: unknown): string | null => {
  if (extraMetaJson !== null && typeof extraMetaJson === "object") {
    const meta = extraMetaJson as Record<string, unknown>;
    if (typeof meta.requestFingerprint === "string") {
      return meta.requestFingerprint;
    }
  }
  return null;
};

const parseLimit = (rawLimit: string | null): number => {
  if (!rawLimit) {
    return 50;
  }
  const parsed = Number.parseInt(rawLimit, 10);
  if (Number.isNaN(parsed) || parsed < 1) {
    return 50;
  }
  if (parsed > 100) {
    return 100;
  }
  return parsed;
};

const wantsSseStream = (request: Request, url: URL): boolean => {
  if (url.searchParams.get("stream") === "true") {
    return true;
  }
  const accept = request.headers.get("accept") ?? "";
  return accept.includes("text/event-stream");
};

const buildRequestFingerprint = (input: F15CiQualityGateInput): string =>
  sha256Canonical({
    suiteName: input.suiteName,
    commitSha: input.commitSha,
    passedTests: input.passedTests,
    failedTests: input.failedTests,
    skippedTests: input.skippedTests,
    p95LatencyMs: input.p95LatencyMs,
    schemaDriftDetected: input.schemaDriftDetected,
    idorTestsPassed: input.idorTestsPassed,
  });

export const handleF15Loader = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const { principal } = auth;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Per-tenant rate limit exceeded.",
        },
        remaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      429
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  const streamRequested = wantsSseStream(request, url);

  if (id && id.length > 0) {
    const record = await deps.repository.findById(
      FEATURE_KEY,
      principal.tenantId,
      id
    );
    if (!record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "CI quality snapshot not found.",
          },
          serverMs: measureServerMs(startedAt),
        },
        404
      );
    }
    if (streamRequested) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "ci.snapshot.started",
          data: {
            featureId: FEATURE_ID,
            contractVersion: CONTRACT_VERSION,
            tenantId: principal.tenantId,
            recordId: record.id,
          },
        },
        {
          id: randomUUID(),
          event: "ci.snapshot.completed",
          data: {
            featureId: FEATURE_ID,
            contractVersion: CONTRACT_VERSION,
            record,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }
    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contractVersion: CONTRACT_VERSION,
        tenantId: principal.tenantId,
        record,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      200
    );
  }

  const limit = parseLimit(url.searchParams.get("limit"));
  const [records, ledger] = await Promise.all([
    deps.repository.listByTenant(FEATURE_KEY, principal.tenantId, limit),
    deps.repository.listLedgerEntries(principal.tenantId, FEATURE_ID, 20),
  ]);

  if (streamRequested) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "ci.snapshots.started",
        data: {
          featureId: FEATURE_ID,
          contractVersion: CONTRACT_VERSION,
          tenantId: principal.tenantId,
          limit,
        },
      },
      {
        id: randomUUID(),
        event: "ci.snapshots.loaded",
        data: {
          count: records.length,
          ledgerCount: ledger.length,
        },
      },
      {
        id: randomUUID(),
        event: "ci.snapshots.completed",
        data: {
          featureId: FEATURE_ID,
          contractVersion: CONTRACT_VERSION,
          records,
          ledger,
          serverMs: measureServerMs(startedAt),
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contractVersion: CONTRACT_VERSION,
      tenantId: principal.tenantId,
      count: records.length,
      items: records,
      records,
      ledger,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

export const handleF15Action = async (
  request: Request,
  deps: Batch3RuntimeDeps
): Promise<Response> => {
  const startedAt = performance.now();
  const method = request.method.toUpperCase();

  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: "editor",
  });
  if (!auth.ok) {
    return auth.response;
  }
  const { principal } = auth;

  const rate = deps.rateLimiter.consume(principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Per-tenant rate limit exceeded.",
        },
        remaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      429
    );
  }

  const url = new URL(request.url);
  const traceparent = request.headers.get("traceparent") ?? undefined;

  if (method === "DELETE") {
    const bodyResult = await parseJsonBody(request);
    const id = extractRecordId(url, bodyResult.ok ? bodyResult.data : null);
    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_ID",
            message: "Record id is required for soft-delete.",
          },
          serverMs: measureServerMs(startedAt),
        },
        400
      );
    }

    const deleted = await deps.repository.softDelete(
      FEATURE_KEY,
      principal.tenantId,
      id
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "NOT_FOUND",
            message: "CI quality snapshot not found or already deleted.",
          },
          serverMs: measureServerMs(startedAt),
        },
        404
      );
    }

    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      recordId: id,
      action: "SOFT_DELETE",
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "SOFT_DELETE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const event = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: id,
      traceparent,
      data: {
        featureId: FEATURE_ID,
        contractVersion: CONTRACT_VERSION,
        action: "SOFT_DELETE",
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        recordId: id,
        auditChecksum,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contractVersion: CONTRACT_VERSION,
        deleted: true,
        id,
        auditChecksum,
        ledgerEntry,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      200
    );
  }

  if (method !== "POST" && method !== "PUT" && method !== "PATCH") {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "METHOD_NOT_ALLOWED",
          message: `HTTP method ${method} is not supported.`,
        },
        serverMs: measureServerMs(startedAt),
      },
      405
    );
  }

  const parsedBody = await parseJsonBody(request);
  if (!parsedBody.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "INVALID_JSON",
          message: "Request body must be valid JSON.",
        },
        serverMs: measureServerMs(startedAt),
      },
      400
    );
  }

  const validation = f15CiQualityGateSchema.safeParse(parsedBody.data);
  if (!validation.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "CI quality snapshot payload failed schema validation.",
          issues: validation.error.issues,
        },
        serverMs: measureServerMs(startedAt),
      },
      400
    );
  }

  const input = validation.data;
  const gate = evaluateCiQualityGate(input);
  const requestFingerprint = buildRequestFingerprint(input);

  if (method === "POST") {
    const rawIdempotencyKey =
      request.headers.get("idempotency-key")?.trim() ||
      request.headers.get("x-idempotency-key")?.trim() ||
      sha256Canonical({
        tenantId: principal.tenantId,
        suiteName: input.suiteName,
        commitSha: input.commitSha,
      });

    const existing = await deps.repository.findByIdempotencyKey(
      FEATURE_KEY,
      principal.tenantId,
      rawIdempotencyKey
    );
    if (existing) {
      const storedFingerprint = readStoredFingerprint(existing.extraMetaJson);
      if (
        storedFingerprint !== null &&
        storedFingerprint !== requestFingerprint
      ) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message:
                "Idempotency key was already used with a different CI snapshot payload.",
            },
            existingId: existing.id,
            serverMs: measureServerMs(startedAt),
          },
          409
        );
      }
      return buildNoStoreJsonResponse(
        {
          featureId: FEATURE_ID,
          contractVersion: CONTRACT_VERSION,
          idempotentReplay: true,
          record: existing,
          rateLimitRemaining: rate.remaining,
          serverMs: measureServerMs(startedAt),
        },
        200
      );
    }

    let degraded = false;
    let breakerOpen = deps.circuitBreaker.isOpen(principal.tenantId);
    if (breakerOpen) {
      degraded = true;
    } else if (input.simulateUpstreamFailure) {
      breakerOpen = deps.circuitBreaker.recordFailure(principal.tenantId);
      degraded = true;
    } else {
      deps.circuitBreaker.recordSuccess(principal.tenantId);
    }

    const status = degraded ? "DEGRADED" : gate.verdict;
    const recordId = randomUUID();
    const latestLedger = await deps.repository.getLatestLedgerEntry(
      principal.tenantId,
      FEATURE_ID
    );
    const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
    const auditChecksum = sha256Canonical({
      prevChecksum,
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      recordId,
      action: degraded ? "CREATE_DEGRADED" : "CREATE",
      requestFingerprint,
      verdict: gate.verdict,
      degraded,
    });

    const payloadJson = {
      contractVersion: CONTRACT_VERSION,
      suiteName: input.suiteName,
      commitSha: input.commitSha,
      passedTests: input.passedTests,
      failedTests: input.failedTests,
      skippedTests: input.skippedTests,
      p95LatencyMs: input.p95LatencyMs,
      schemaDriftDetected: input.schemaDriftDetected,
      idorTestsPassed: input.idorTestsPassed,
      gateVerdict: gate.verdict,
      totalTests: gate.totalTests,
      passRatePct: gate.passRatePct,
      failureReasons: gate.failureReasons,
    };

    const extraMetaJson = {
      contractVersion: CONTRACT_VERSION,
      requestFingerprint,
      breakerOpen,
      actorId: principal.actorId,
    };

    const record = await deps.repository.createRecord(FEATURE_KEY, {
      id: recordId,
      tenantId: principal.tenantId,
      idempotencyKey: rawIdempotencyKey,
      status,
      payloadJson,
      auditChecksum,
      degraded,
      extraMetaJson,
    });

    const ledgerEntry = await deps.repository.appendLedgerEntry({
      id: randomUUID(),
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: degraded ? "CREATE_DEGRADED" : "CREATE",
      costUnits: 1,
      auditChecksum,
      prevChecksum,
    });

    const event = buildCloudEvent({
      type: EVENT_TYPE,
      source: EVENT_SOURCE,
      subject: record.id,
      traceparent,
      data: {
        featureId: FEATURE_ID,
        contractVersion: CONTRACT_VERSION,
        action: degraded ? "CREATE_DEGRADED" : "CREATE",
        tenantId: principal.tenantId,
        actorId: principal.actorId,
        recordId: record.id,
        suiteName: input.suiteName,
        commitSha: input.commitSha,
        status: record.status,
        verdict: gate.verdict,
        degraded,
        breakerOpen,
        auditChecksum,
      },
    });

    if (input.streamSse || wantsSseStream(request, url)) {
      return createSseProgressResponse([
        {
          id: randomUUID(),
          event: "ci.gate.validated",
          data: {
            featureId: FEATURE_ID,
            suiteName: input.suiteName,
            commitSha: input.commitSha,
          },
        },
        {
          id: randomUUID(),
          event: "ci.gate.evaluated",
          data: {
            verdict: gate.verdict,
            totalTests: gate.totalTests,
            passRatePct: gate.passRatePct,
            failureReasons: gate.failureReasons,
            degraded,
            breakerOpen,
          },
        },
        {
          id: randomUUID(),
          event: "ci.gate.persisted",
          data: {
            record,
            ledgerEntry,
            event,
            serverMs: measureServerMs(startedAt),
          },
        },
      ]);
    }

    return buildNoStoreJsonResponse(
      {
        featureId: FEATURE_ID,
        contractVersion: CONTRACT_VERSION,
        idempotentReplay: false,
        degraded,
        breakerOpen,
        verdict: gate.verdict,
        gate,
        record,
        ledgerEntry,
        event,
        rateLimitRemaining: rate.remaining,
        serverMs: measureServerMs(startedAt),
      },
      201
    );
  }

  // PUT / PATCH with optimistic locking
  const id = extractRecordId(url, parsedBody.data);
  if (!id) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "MISSING_ID",
          message: "Record id is required for update.",
        },
        serverMs: measureServerMs(startedAt),
      },
      400
    );
  }

  if (input.expectedVersion === undefined) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "MISSING_EXPECTED_VERSION",
          message: "expectedVersion is required for optimistic lock updates.",
        },
        serverMs: measureServerMs(startedAt),
      },
      400
    );
  }

  const existingRecord = await deps.repository.findById(
    FEATURE_KEY,
    principal.tenantId,
    id
  );
  if (!existingRecord) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "CI quality snapshot not found.",
        },
        serverMs: measureServerMs(startedAt),
      },
      404
    );
  }

  let degraded = false;
  let breakerOpen = deps.circuitBreaker.isOpen(principal.tenantId);
  if (breakerOpen) {
    degraded = true;
  } else if (input.simulateUpstreamFailure) {
    breakerOpen = deps.circuitBreaker.recordFailure(principal.tenantId);
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(principal.tenantId);
  }

  const status = degraded ? "DEGRADED" : gate.verdict;
  const latestLedger = await deps.repository.getLatestLedgerEntry(
    principal.tenantId,
    FEATURE_ID
  );
  const prevChecksum = latestLedger?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: FEATURE_ID,
    actorId: principal.actorId,
    recordId: id,
    action: degraded ? "UPDATE_DEGRADED" : "UPDATE",
    expectedVersion: input.expectedVersion,
    requestFingerprint,
    verdict: gate.verdict,
    degraded,
  });

  const payloadJson = {
    contractVersion: CONTRACT_VERSION,
    suiteName: input.suiteName,
    commitSha: input.commitSha,
    passedTests: input.passedTests,
    failedTests: input.failedTests,
    skippedTests: input.skippedTests,
    p95LatencyMs: input.p95LatencyMs,
    schemaDriftDetected: input.schemaDriftDetected,
    idorTestsPassed: input.idorTestsPassed,
    gateVerdict: gate.verdict,
    totalTests: gate.totalTests,
    passRatePct: gate.passRatePct,
    failureReasons: gate.failureReasons,
  };

  const extraMetaJson = {
    contractVersion: CONTRACT_VERSION,
    requestFingerprint,
    breakerOpen,
    actorId: principal.actorId,
  };

  const updateResult = await deps.repository.updateOptimistic(FEATURE_KEY, {
    id,
    tenantId: principal.tenantId,
    expectedVersion: input.expectedVersion,
    status,
    payloadJson,
    auditChecksum,
    degraded,
    extraMetaJson,
  });

  if (!updateResult.updated || !updateResult.record) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "OPTIMISTIC_LOCK_CONFLICT",
          message:
            "CI quality snapshot version mismatch during optimistic lock update.",
        },
        id,
        expectedVersion: input.expectedVersion,
        currentVersion: existingRecord.version,
        serverMs: measureServerMs(startedAt),
      },
      409
    );
  }

  const ledgerEntry = await deps.repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: FEATURE_ID,
    actorId: principal.actorId,
    action: degraded ? "UPDATE_DEGRADED" : "UPDATE",
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });

  const event = buildCloudEvent({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: updateResult.record.id,
    traceparent,
    data: {
      featureId: FEATURE_ID,
      contractVersion: CONTRACT_VERSION,
      action: degraded ? "UPDATE_DEGRADED" : "UPDATE",
      tenantId: principal.tenantId,
      actorId: principal.actorId,
      recordId: updateResult.record.id,
      version: updateResult.record.version,
      status: updateResult.record.status,
      verdict: gate.verdict,
      degraded,
      breakerOpen,
      auditChecksum,
    },
  });

  return buildNoStoreJsonResponse(
    {
      featureId: FEATURE_ID,
      contractVersion: CONTRACT_VERSION,
      degraded,
      breakerOpen,
      verdict: gate.verdict,
      gate,
      record: updateResult.record,
      ledgerEntry,
      event,
      rateLimitRemaining: rate.remaining,
      serverMs: measureServerMs(startedAt),
    },
    200
  );
};

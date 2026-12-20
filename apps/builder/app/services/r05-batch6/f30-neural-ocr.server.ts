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
import type { Batch6RuntimeDeps } from "./runtime-composition.server";

export const F30_FEATURE_ID = "R05-F30" as const;
export const F30_CONTRACT_ID = "contracts.pdf.ops.http.v1" as const;
export const F30_MODEL_KEY = "r05OcrExtractionJobsF30" as const;
export const F30_EVENT_TYPE =
  "com.atelier.r05.r34_neural_ocr_r43_attachment_ingestion.v1" as const;
export const F30_ROUTE_SOURCE = "/api/v2/neural-ocr" as const;
export const F30_CPU_SLA_MS_PER_PAGE = 180;

export const ALLOWED_OCR_MIMES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/tiff",
] as const;

export type AllowedOcrMime = (typeof ALLOWED_OCR_MIMES)[number];

export type OcrEngine =
  | "tesseract-cpu-fast"
  | "surya-layout"
  | "paddle-ocr-v4"
  | "minicpm-v-vision";

export const f30OcrRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  attachmentName: z.string().min(1).max(160),
  mimeType: z.string().min(3).max(80),
  pageCount: z.number().int().min(1).max(500).default(1),
  confidenceScore: z.number().min(0).max(1).default(0.92),
  sampleText: z.string().min(1).max(8_000),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F30OcrRequest = z.infer<typeof f30OcrRequestSchema>;

export interface OcrWordBox {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly confidence: number;
}

export interface OcrExtractionResult {
  readonly tenantId: string;
  readonly attachmentName: string;
  readonly mimeType: string;
  readonly pageCount: number;
  readonly confidenceScore: number;
  readonly engine: OcrEngine;
  readonly boundingBoxes: readonly OcrWordBox[];
  readonly markdownTable: string;
  readonly totalMs: number;
  readonly perPageMs: number;
  readonly slaWithinBudget: boolean;
}

const allowedMimeSet = new Set<string>(ALLOWED_OCR_MIMES);

export const isAllowedOcrMime = (
  mimeType: string
): mimeType is AllowedOcrMime => {
  const normalized = (mimeType.split(";")[0] ?? "").trim().toLowerCase();
  return allowedMimeSet.has(normalized);
};

const selectOcrEngine = (confidenceScore: number): OcrEngine => {
  if (confidenceScore >= 0.9) {
    return "tesseract-cpu-fast";
  }
  if (confidenceScore >= 0.75) {
    return "surya-layout";
  }
  if (confidenceScore >= 0.55) {
    return "paddle-ocr-v4";
  }
  return "minicpm-v-vision";
};

const round4 = (value: number): number => Math.round(value * 10_000) / 10_000;

export const routeOcrExtractionPipeline = (
  tenantId: string,
  input: F30OcrRequest
): OcrExtractionResult => {
  const startMs = performance.now();
  const normalizedMime = (input.mimeType.split(";")[0] ?? "")
    .trim()
    .toLowerCase();
  const engine = selectOcrEngine(input.confidenceScore);
  const words = input.sampleText
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0)
    .slice(0, 128);

  const cols = 8;
  const rows = Math.max(1, Math.ceil(words.length / cols));
  const cellWidth = 1 / cols;
  const cellHeight = 1 / rows;

  const boundingBoxes: readonly OcrWordBox[] = words.map((text, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    return {
      text,
      x: round4(col * cellWidth),
      y: round4(row * cellHeight),
      width: round4(cellWidth * 0.92),
      height: round4(cellHeight * 0.8),
      confidence: round4(input.confidenceScore),
    };
  });

  const safeName = input.attachmentName.replaceAll("|", "\\|");
  const markdownTable = [
    "| Attachment | MIME | Pages | Engine | Words | Confidence |",
    "| --- | --- | --- | --- | --- | --- |",
    `| ${safeName} | ${normalizedMime} | ${input.pageCount} | ${engine} | ${words.length} | ${input.confidenceScore.toFixed(2)} |`,
  ].join("\n");

  const totalMs = measureServerMs(startMs);
  const perPageMs =
    Math.round((totalMs / Math.max(1, input.pageCount)) * 100) / 100;

  return {
    tenantId,
    attachmentName: input.attachmentName,
    mimeType: normalizedMime,
    pageCount: input.pageCount,
    confidenceScore: input.confidenceScore,
    engine,
    boundingBoxes,
    markdownTable,
    totalMs,
    perPageMs,
    slaWithinBudget: perPageMs < F30_CPU_SLA_MS_PER_PAGE,
  };
};

export const signOcrResult = (
  result: OcrExtractionResult,
  secret: string
): string => hmacSha256Hex(canonicalJson(result), secret);

export const verifyOcrResult = (
  result: OcrExtractionResult,
  signatureHex: string,
  secret: string
): boolean =>
  verifyHmacConstantTime(canonicalJson(result), signatureHex, secret);

const appendF30Audit = async (
  deps: Batch6RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadHash: string
): Promise<string> => {
  const prevChecksum = await deps.repository.getLatestLedgerChecksum(
    principal.tenantId,
    F30_FEATURE_ID
  );
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: principal.tenantId,
    featureId: F30_FEATURE_ID,
    actorId: principal.actorId,
    action,
    payloadHash,
  });
  await deps.repository.appendAuditLedger({
    id: randomUUID(),
    tenantId: principal.tenantId,
    featureId: F30_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    auditChecksum,
    prevChecksum,
  });
  return auditChecksum;
};

export const handleF30Loader = async (
  request: Request,
  deps: Batch6RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const auth = await authenticateR05Request(request, deps.auth, {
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
          message: "Rate limit exceeded for R05-F30.",
        },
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
          F30_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listByTenant(
        F30_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "OCR extraction job not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F30_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "neural_ocr.snapshot",
        data: {
          featureId: F30_FEATURE_ID,
          contract: F30_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "neural_ocr.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F30_FEATURE_ID,
      contract: F30_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF30Action = async (
  request: Request,
  deps: Batch6RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const auth = await authenticateR05Request(request, deps.auth, {
    requiredRole: method === "DELETE" ? "admin" : "editor",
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
          message: "Rate limit exceeded for R05-F30.",
        },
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
      F30_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF30Audit(
      deps,
      auth.principal,
      "DELETE_OCR_EXTRACTION_JOB",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F30_FEATURE_ID,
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

  const parsed = f30OcrRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid neural OCR ingestion payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  if (!isAllowedOcrMime(payload.mimeType)) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "UNSUPPORTED_ATTACHMENT_MIME",
          message: `Unsupported attachment MIME type: ${payload.mimeType}`,
          allowedMimes: ALLOWED_OCR_MIMES,
        },
      },
      400
    );
  }

  const result = routeOcrExtractionPipeline(auth.principal.tenantId, payload);
  const signature = signOcrResult(result, deps.encryptionSecret);

  const payloadHash = sha256Canonical({
    attachmentName: payload.attachmentName,
    mimeType: result.mimeType,
    pageCount: payload.pageCount,
    confidenceScore: payload.confidenceScore,
    sampleText: payload.sampleText,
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

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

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
    const auditChecksum = await appendF30Audit(
      deps,
      auth.principal,
      "UPDATE_OCR_EXTRACTION_JOB",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F30_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, result, signature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated || !updated.record) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F30 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F30_FEATURE_ID,
        contract: F30_CONTRACT_ID,
        record: updated.record,
        result,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F30_MODEL_KEY,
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
        featureId: F30_FEATURE_ID,
        contract: F30_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF30Audit(
    deps,
    auth.principal,
    "CREATE_OCR_EXTRACTION_JOB",
    payloadHash
  );
  const created = await deps.repository.createRecord(F30_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, result, signature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F30_EVENT_TYPE,
    source: F30_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      attachmentName: payload.attachmentName,
      mimeType: result.mimeType,
      engine: result.engine,
      pageCount: result.pageCount,
      perPageMs: result.perPageMs,
      slaWithinBudget: result.slaWithinBudget,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "neural_ocr.extracted",
        data: {
          recordId: created.id,
          engine: result.engine,
          perPageMs: result.perPageMs,
          slaWithinBudget: result.slaWithinBudget,
        },
      },
      {
        id: randomUUID(),
        event: "neural_ocr.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F30_FEATURE_ID,
      contract: F30_CONTRACT_ID,
      record: created,
      result,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

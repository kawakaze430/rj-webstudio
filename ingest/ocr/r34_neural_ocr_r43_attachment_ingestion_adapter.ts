import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const OCR_FEATURE_ID = "R05-F30" as const;
export const OCR_OWNERSHIP_CODE = "OWN-02" as const;
export const OCR_CONTRACT_ID = "contracts.pdf.ops.http.v1" as const;
export const OCR_ROUTE_PATH =
  "/api/v2/rj_webstudio/r34-neural-ocr-r43-attachment-ingestion" as const;
export const OCR_ENTITY_NAME = "rj_webstudio_ocr_extraction_jobs_f30" as const;
export const OCR_CLOUDEVENT_TYPE =
  "com.atelier.r05.r34_neural_ocr_r43_attachment_ingestion.v1" as const;
export const OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE = 180 as const;

export const SUPPORTED_MIME_TYPES = [
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
] as const;

export type SupportedMimeType = (typeof SUPPORTED_MIME_TYPES)[number];

export const OCR_ENGINES = [
  "tesseract",
  "surya",
  "paddle",
  "minicpm-v",
] as const;

export type OcrEngine = (typeof OCR_ENGINES)[number];

export const PREFERRED_OCR_ENGINES = ["auto", ...OCR_ENGINES] as const;

export type PreferredOcrEngine = (typeof PREFERRED_OCR_ENGINES)[number];

export interface OcrPageInput {
  readonly pageNumber: number;
  readonly width: number;
  readonly height: number;
  readonly clarityScore: number;
  readonly layoutComplexity: number;
  readonly handwritingRatio: number;
  readonly rawText?: string;
  readonly tableRows?: readonly (readonly string[])[];
  readonly language?: string;
}

export interface OcrExtractionJobRequest {
  readonly tenantId: string;
  readonly actorId: string;
  readonly attachmentId: string;
  readonly mimeType: SupportedMimeType;
  readonly pages: readonly OcrPageInput[];
  readonly confidenceThreshold: number;
  readonly preferredEngine: PreferredOcrEngine;
  readonly idempotencyKey: string;
}

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] };

export interface EngineAvailability {
  readonly tesseract: boolean;
  readonly surya: boolean;
  readonly paddle: boolean;
  readonly "minicpm-v": boolean;
}

export interface EngineRoutingDecision {
  readonly requestedEngine: OcrEngine;
  readonly selectedEngine: OcrEngine;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly routingReason: string;
}

export interface NormalizedWordBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly text: string;
  readonly confidence: number;
}

export interface OcrPageExtractionResult {
  readonly pageNumber: number;
  readonly language: string;
  readonly requestedEngine: OcrEngine;
  readonly selectedEngine: OcrEngine;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly routingReason: string;
  readonly words: readonly NormalizedWordBox[];
  readonly markdownTables: readonly string[];
  readonly plainText: string;
  readonly averageConfidence: number;
  readonly meetsConfidenceThreshold: boolean;
  readonly processingTimeMs: number;
}

export interface OcrExtractionJobRecord {
  readonly jobId: string;
  readonly entity: typeof OCR_ENTITY_NAME;
  readonly contract: typeof OCR_CONTRACT_ID;
  readonly ownership: typeof OCR_OWNERSHIP_CODE;
  readonly tenantId: string;
  readonly actorId: string;
  readonly attachmentId: string;
  readonly mimeType: SupportedMimeType;
  readonly confidenceThreshold: number;
  readonly preferredEngine: PreferredOcrEngine;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly status: "completed" | "degraded_completed";
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly engineSummary: Readonly<Record<OcrEngine, number>>;
  readonly pages: readonly OcrPageExtractionResult[];
  readonly totalProcessingMs: number;
  readonly avgMsPerPage: number;
  readonly slaMet: boolean;
  readonly createdAt: string;
  readonly eventId: string;
}

export interface OcrExtractionCloudEventData {
  readonly entity: typeof OCR_ENTITY_NAME;
  readonly contract: typeof OCR_CONTRACT_ID;
  readonly ownership: typeof OCR_OWNERSHIP_CODE;
  readonly jobId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly attachmentId: string;
  readonly mimeType: SupportedMimeType;
  readonly pageCount: number;
  readonly enginesUsed: readonly OcrEngine[];
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly avgMsPerPage: number;
  readonly slaMet: boolean;
}

export interface OcrExtractionCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly source: typeof OCR_ROUTE_PATH;
  readonly type: typeof OCR_CLOUDEVENT_TYPE;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: OcrExtractionCloudEventData;
}

export interface CallerAuthContext {
  readonly tenantId: string;
  readonly actorId: string;
  readonly allowedTenants?: readonly string[];
}

export interface AdapterResult<T> {
  readonly status: number;
  readonly body: T;
  readonly headers?: Readonly<Record<string, string>>;
}

export interface AdapterErrorBody {
  readonly error: {
    readonly code:
      | "VALIDATION_ERROR"
      | "UNAUTHORIZED"
      | "TENANT_ACCESS_DENIED"
      | "NOT_FOUND"
      | "METHOD_NOT_ALLOWED"
      | "IDEMPOTENCY_CONFLICT"
      | "SERVICE_UNAVAILABLE";
    readonly message: string;
    readonly contract: typeof OCR_CONTRACT_ID;
    readonly issues?: readonly ValidationIssue[];
  };
}

export interface SubmitJobSuccessBody {
  readonly job: OcrExtractionJobRecord;
  readonly idempotentReplay: boolean;
  readonly event: OcrExtractionCloudEvent | null;
}

export interface GetJobSuccessBody {
  readonly job: OcrExtractionJobRecord;
}

export interface ListJobsSuccessBody {
  readonly entity: typeof OCR_ENTITY_NAME;
  readonly tenantId: string;
  readonly jobs: readonly OcrExtractionJobRecord[];
}

export interface OcrIngestionAdapterOptions {
  readonly engineAvailability?: Partial<EngineAvailability>;
  readonly onEvent?: (event: OcrExtractionCloudEvent) => void;
  readonly now?: () => Date;
}

export interface OcrIngestionAdapter {
  readonly getEngineAvailability: () => EngineAvailability;
  readonly setEngineAvailability: (
    patch: Partial<EngineAvailability>
  ) => EngineAvailability;
  readonly submitJob: (
    payload: unknown,
    auth: CallerAuthContext
  ) => AdapterResult<SubmitJobSuccessBody | AdapterErrorBody>;
  readonly getJob: (
    jobId: string,
    auth: CallerAuthContext
  ) => AdapterResult<GetJobSuccessBody | AdapterErrorBody>;
  readonly listJobs: (
    requestedTenantId: string | null,
    auth: CallerAuthContext
  ) => AdapterResult<ListJobsSuccessBody | AdapterErrorBody>;
  readonly getEmittedEvents: () => readonly OcrExtractionCloudEvent[];
  readonly handleLoader: (request: Request) => Promise<Response>;
  readonly handleAction: (request: Request) => Promise<Response>;
}

const DEFAULT_ENGINE_AVAILABILITY: EngineAvailability = {
  tesseract: true,
  surya: true,
  paddle: true,
  "minicpm-v": true,
};

const IDENTIFIER_PATTERN = /^[a-zA-Z0-9._:@/-]{2,256}$/;
const IDEMPOTENCY_KEY_PATTERN = /^[a-zA-Z0-9._:-]{8,128}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isFiniteNumber = (value: unknown): value is number => {
  return typeof value === "number" && Number.isFinite(value);
};

const isSupportedMimeType = (value: unknown): value is SupportedMimeType => {
  return (
    typeof value === "string" &&
    (SUPPORTED_MIME_TYPES as readonly string[]).includes(value)
  );
};

const isPreferredOcrEngine = (value: unknown): value is PreferredOcrEngine => {
  return (
    typeof value === "string" &&
    (PREFERRED_OCR_ENGINES as readonly string[]).includes(value)
  );
};

const round4 = (value: number): number => {
  return Math.round(value * 10_000) / 10_000;
};

const clamp01 = (value: number): number => {
  if (value < 0) {
    return 0;
  }
  if (value > 1) {
    return 1;
  }
  return value;
};

const escapeMarkdownCell = (cell: string): string => {
  return cell.trim().replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
};

export const formatMarkdownTable = (
  rows: readonly (readonly string[])[]
): string => {
  if (rows.length === 0) {
    return "";
  }
  let maxCols = 0;
  for (const row of rows) {
    if (row.length > maxCols) {
      maxCols = row.length;
    }
  }
  if (maxCols === 0) {
    return "";
  }
  const normalizeRow = (row: readonly string[]): string => {
    const padded: string[] = [];
    for (let col = 0; col < maxCols; col += 1) {
      padded.push(escapeMarkdownCell(row[col] ?? ""));
    }
    return `| ${padded.join(" | ")} |`;
  };

  const headerLine = normalizeRow(rows[0] ?? []);
  const separatorCells: string[] = [];
  for (let col = 0; col < maxCols; col += 1) {
    separatorCells.push("---");
  }
  const separatorLine = `| ${separatorCells.join(" | ")} |`;
  const bodyLines = rows.slice(1).map((row) => normalizeRow(row));
  return [headerLine, separatorLine, ...bodyLines].join("\n");
};

const extractPipeTablesFromText = (
  rawText: string
): readonly (readonly string[])[][] => {
  const lines = rawText.split(/\r?\n/);
  const tables: (readonly string[])[][] = [];
  let current: (readonly string[])[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.includes("|") && trimmed.split("|").length >= 3) {
      const cells = trimmed
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((part) => part.trim());
      const isSeparator = cells.every((cell) => /^:?-{3,}:?$/.test(cell));
      if (!isSeparator) {
        current.push(cells);
      }
    } else if (current.length > 0) {
      if (current.length >= 2) {
        tables.push(current);
      }
      current = [];
    }
  }
  if (current.length >= 2) {
    tables.push(current);
  }
  return tables;
};

export const validateOcrExtractionRequest = (
  payload: unknown
): ValidationResult<OcrExtractionJobRequest> => {
  if (!isRecord(payload)) {
    return {
      ok: false,
      issues: [
        { field: "body", message: "Request body must be a JSON object." },
      ],
    };
  }

  const issues: ValidationIssue[] = [];

  const tenantId =
    typeof payload["tenantId"] === "string" ? payload["tenantId"].trim() : "";
  if (!IDENTIFIER_PATTERN.test(tenantId)) {
    issues.push({
      field: "tenantId",
      message: "tenantId must be a valid non-empty identifier (2-256 chars).",
    });
  }

  const actorId =
    typeof payload["actorId"] === "string" ? payload["actorId"].trim() : "";
  if (!IDENTIFIER_PATTERN.test(actorId)) {
    issues.push({
      field: "actorId",
      message: "actorId must be a valid non-empty identifier (2-256 chars).",
    });
  }

  const attachmentId =
    typeof payload["attachmentId"] === "string"
      ? payload["attachmentId"].trim()
      : "";
  if (!IDENTIFIER_PATTERN.test(attachmentId)) {
    issues.push({
      field: "attachmentId",
      message:
        "attachmentId must be a valid non-empty identifier (2-256 chars).",
    });
  }

  const mimeTypeRaw = payload["mimeType"];
  if (!isSupportedMimeType(mimeTypeRaw)) {
    issues.push({
      field: "mimeType",
      message: `mimeType must be one of: ${SUPPORTED_MIME_TYPES.join(", ")}.`,
    });
  }

  const confidenceThresholdRaw = payload["confidenceThreshold"];
  if (
    !isFiniteNumber(confidenceThresholdRaw) ||
    confidenceThresholdRaw < 0.1 ||
    confidenceThresholdRaw > 1
  ) {
    issues.push({
      field: "confidenceThreshold",
      message:
        "confidenceThreshold must be a finite number between 0.1 and 1.0.",
    });
  }

  const preferredEngineRaw =
    payload["preferredEngine"] === undefined
      ? "auto"
      : payload["preferredEngine"];
  if (!isPreferredOcrEngine(preferredEngineRaw)) {
    issues.push({
      field: "preferredEngine",
      message: `preferredEngine must be one of: ${PREFERRED_OCR_ENGINES.join(", ")}.`,
    });
  }

  const idempotencyKey =
    typeof payload["idempotencyKey"] === "string"
      ? payload["idempotencyKey"].trim()
      : "";
  if (!IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    issues.push({
      field: "idempotencyKey",
      message:
        "idempotencyKey must be 8-128 characters matching [a-zA-Z0-9._:-].",
    });
  }

  const pagesRaw = payload["pages"];
  const validatedPages: OcrPageInput[] = [];
  if (
    !Array.isArray(pagesRaw) ||
    pagesRaw.length === 0 ||
    pagesRaw.length > 500
  ) {
    issues.push({
      field: "pages",
      message: "pages must be a non-empty array of 1 to 500 page descriptors.",
    });
  } else {
    const seenPageNumbers = new Set<number>();
    for (let index = 0; index < pagesRaw.length; index += 1) {
      const pageCandidate = pagesRaw[index];
      const prefix = `pages[${index}]`;
      if (!isRecord(pageCandidate)) {
        issues.push({
          field: prefix,
          message: "Each page entry must be an object.",
        });
        continue;
      }

      const pageNumber = pageCandidate["pageNumber"];
      if (
        typeof pageNumber !== "number" ||
        !Number.isInteger(pageNumber) ||
        pageNumber < 1
      ) {
        issues.push({
          field: `${prefix}.pageNumber`,
          message: "pageNumber must be a positive integer.",
        });
      } else if (seenPageNumbers.has(pageNumber)) {
        issues.push({
          field: `${prefix}.pageNumber`,
          message: `Duplicate pageNumber ${pageNumber} is not permitted.`,
        });
      } else {
        seenPageNumbers.add(pageNumber);
      }

      const width = pageCandidate["width"];
      if (!isFiniteNumber(width) || width <= 0) {
        issues.push({
          field: `${prefix}.width`,
          message: "width must be a positive finite number.",
        });
      }

      const height = pageCandidate["height"];
      if (!isFiniteNumber(height) || height <= 0) {
        issues.push({
          field: `${prefix}.height`,
          message: "height must be a positive finite number.",
        });
      }

      const clarityScore = pageCandidate["clarityScore"];
      if (
        !isFiniteNumber(clarityScore) ||
        clarityScore < 0 ||
        clarityScore > 1
      ) {
        issues.push({
          field: `${prefix}.clarityScore`,
          message: "clarityScore must be a finite number between 0 and 1.",
        });
      }

      const layoutComplexity = pageCandidate["layoutComplexity"];
      if (
        !isFiniteNumber(layoutComplexity) ||
        layoutComplexity < 0 ||
        layoutComplexity > 1
      ) {
        issues.push({
          field: `${prefix}.layoutComplexity`,
          message: "layoutComplexity must be a finite number between 0 and 1.",
        });
      }

      const handwritingRatio = pageCandidate["handwritingRatio"];
      if (
        !isFiniteNumber(handwritingRatio) ||
        handwritingRatio < 0 ||
        handwritingRatio > 1
      ) {
        issues.push({
          field: `${prefix}.handwritingRatio`,
          message: "handwritingRatio must be a finite number between 0 and 1.",
        });
      }

      const rawText = pageCandidate["rawText"];
      if (rawText !== undefined && typeof rawText !== "string") {
        issues.push({
          field: `${prefix}.rawText`,
          message: "rawText must be a string when provided.",
        });
      }

      const language = pageCandidate["language"];
      if (
        language !== undefined &&
        (typeof language !== "string" || language.trim().length === 0)
      ) {
        issues.push({
          field: `${prefix}.language`,
          message: "language must be a non-empty string when provided.",
        });
      }

      const tableRowsRaw = pageCandidate["tableRows"];
      let validatedTableRows: readonly (readonly string[])[] | undefined;
      if (tableRowsRaw !== undefined) {
        if (!Array.isArray(tableRowsRaw)) {
          issues.push({
            field: `${prefix}.tableRows`,
            message:
              "tableRows must be an array of string arrays when provided.",
          });
        } else {
          const parsedRows: (readonly string[])[] = [];
          for (
            let rowIndex = 0;
            rowIndex < tableRowsRaw.length;
            rowIndex += 1
          ) {
            const row = tableRowsRaw[rowIndex];
            if (
              !Array.isArray(row) ||
              !row.every((cell) => typeof cell === "string")
            ) {
              issues.push({
                field: `${prefix}.tableRows[${rowIndex}]`,
                message: "Each table row must be an array of strings.",
              });
            } else {
              parsedRows.push(row);
            }
          }
          validatedTableRows = parsedRows;
        }
      }

      if (
        typeof pageNumber === "number" &&
        Number.isInteger(pageNumber) &&
        pageNumber >= 1 &&
        isFiniteNumber(width) &&
        width > 0 &&
        isFiniteNumber(height) &&
        height > 0 &&
        isFiniteNumber(clarityScore) &&
        clarityScore >= 0 &&
        clarityScore <= 1 &&
        isFiniteNumber(layoutComplexity) &&
        layoutComplexity >= 0 &&
        layoutComplexity <= 1 &&
        isFiniteNumber(handwritingRatio) &&
        handwritingRatio >= 0 &&
        handwritingRatio <= 1
      ) {
        validatedPages.push({
          pageNumber,
          width,
          height,
          clarityScore,
          layoutComplexity,
          handwritingRatio,
          ...(typeof rawText === "string" ? { rawText } : {}),
          ...(validatedTableRows !== undefined
            ? { tableRows: validatedTableRows }
            : {}),
          ...(typeof language === "string"
            ? { language: language.trim() }
            : {}),
        });
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    value: {
      tenantId,
      actorId,
      attachmentId,
      mimeType: mimeTypeRaw as SupportedMimeType,
      pages: validatedPages,
      confidenceThreshold: confidenceThresholdRaw as number,
      preferredEngine: preferredEngineRaw as PreferredOcrEngine,
      idempotencyKey,
    },
  };
};

export const routeOcrEngine = (
  page: OcrPageInput,
  confidenceThreshold: number,
  preferredEngine: PreferredOcrEngine,
  availability: EngineAvailability = DEFAULT_ENGINE_AVAILABILITY
): EngineRoutingDecision => {
  let requestedEngine: OcrEngine;
  let routingReason: string;

  if (preferredEngine !== "auto") {
    requestedEngine = preferredEngine;
    routingReason = `explicit_preferred_engine:${preferredEngine}`;
  } else if (
    page.handwritingRatio >= 0.35 ||
    page.clarityScore < 0.55 ||
    page.clarityScore < confidenceThreshold * 0.65
  ) {
    requestedEngine = "minicpm-v";
    routingReason = "low_confidence_or_handwritten_vlm_route";
  } else if (
    (page.tableRows !== undefined && page.tableRows.length > 0) ||
    page.layoutComplexity >= 0.65
  ) {
    requestedEngine = "surya";
    routingReason = "layout_heavy_or_tabular_surya_route";
  } else if (page.layoutComplexity >= 0.35 || page.clarityScore < 0.85) {
    requestedEngine = "paddle";
    routingReason = "medium_layout_or_clarity_paddle_route";
  } else {
    requestedEngine = "tesseract";
    routingReason = "high_clarity_printed_cpu_fast_path";
  }

  if (availability[requestedEngine]) {
    return {
      requestedEngine,
      selectedEngine: requestedEngine,
      degraded: false,
      fallbackReason: null,
      routingReason,
    };
  }

  if (availability.tesseract) {
    return {
      requestedEngine,
      selectedEngine: "tesseract",
      degraded: true,
      fallbackReason: `ENGINE_UNAVAILABLE: ${requestedEngine} unavailable; degraded to CPU tesseract fast-path`,
      routingReason,
    };
  }

  throw new Error(
    "OCR_ENGINES_EXHAUSTED: No OCR engine available including CPU tesseract fast-path."
  );
};

const computeEngineConfidenceBoost = (
  engine: OcrEngine,
  degraded: boolean
): number => {
  if (degraded) {
    return -0.08;
  }
  switch (engine) {
    case "minicpm-v":
      return 0.14;
    case "surya":
      return 0.08;
    case "paddle":
      return 0.05;
    case "tesseract":
      return 0.02;
  }
};

const extractPageContent = (
  page: OcrPageInput,
  confidenceThreshold: number,
  preferredEngine: PreferredOcrEngine,
  availability: EngineAvailability
): OcrPageExtractionResult => {
  const startedAt = performance.now();
  const decision = routeOcrEngine(
    page,
    confidenceThreshold,
    preferredEngine,
    availability
  );

  const markdownTables: string[] = [];
  if (page.tableRows !== undefined && page.tableRows.length > 0) {
    const formatted = formatMarkdownTable(page.tableRows);
    if (formatted.length > 0) {
      markdownTables.push(formatted);
    }
  }

  const rawText = page.rawText?.trim() ?? "";
  if (rawText.length > 0) {
    const parsedPipeTables = extractPipeTablesFromText(rawText);
    for (const table of parsedPipeTables) {
      const formatted = formatMarkdownTable(table);
      if (formatted.length > 0) {
        markdownTables.push(formatted);
      }
    }
  }

  const textLines: string[] = [];
  if (rawText.length > 0) {
    for (const line of rawText.split(/\r?\n/)) {
      const cleaned = line.trim();
      if (cleaned.length > 0) {
        textLines.push(cleaned);
      }
    }
  } else if (page.tableRows !== undefined && page.tableRows.length > 0) {
    for (const row of page.tableRows) {
      const joined = row.join(" ").trim();
      if (joined.length > 0) {
        textLines.push(joined);
      }
    }
  } else {
    textLines.push(`Page ${page.pageNumber} extracted content`);
  }

  const boost = computeEngineConfidenceBoost(
    decision.selectedEngine,
    decision.degraded
  );
  const baseConfidence = clamp01(
    page.clarityScore * (1 - page.handwritingRatio * 0.25) + boost
  );

  const words: NormalizedWordBox[] = [];
  const lineCount = Math.max(textLines.length, 1);
  const marginX = 0.05;
  const marginY = 0.05;
  const usableWidth = 1 - marginX * 2;
  const usableHeight = 1 - marginY * 2;
  const lineSlotHeight = usableHeight / lineCount;
  const boxHeight = round4(Math.min(0.06, lineSlotHeight * 0.72));

  for (let lineIdx = 0; lineIdx < textLines.length; lineIdx += 1) {
    const lineText = textLines[lineIdx] ?? "";
    const tokens = lineText
      .replaceAll("|", " ")
      .split(/\s+/)
      .filter((token) => token.length > 0 && !/^:?-{3,}:?$/.test(token));

    if (tokens.length === 0) {
      continue;
    }

    const totalChars = tokens.reduce((acc, token) => acc + token.length, 0);
    const gap = Math.min(0.012, usableWidth / Math.max(tokens.length * 6, 1));
    const availableWordWidth = Math.max(
      0.01,
      usableWidth - gap * Math.max(tokens.length - 1, 0)
    );
    let cursorX = marginX;
    const y = round4(clamp01(marginY + lineIdx * lineSlotHeight));

    for (let tokenIdx = 0; tokenIdx < tokens.length; tokenIdx += 1) {
      const token = tokens[tokenIdx] ?? "";
      const proportion = token.length / Math.max(totalChars, 1);
      const rawWidth = availableWordWidth * proportion;
      const x = round4(clamp01(cursorX));
      const maxWidth = Math.max(0.0001, 1 - x);
      const width = round4(Math.min(maxWidth, Math.max(0.005, rawWidth)));
      const clampedHeight = round4(
        Math.min(Math.max(0.0001, 1 - y), boxHeight)
      );
      const tokenConfidence = round4(
        clamp01(baseConfidence - (tokenIdx % 3) * 0.005)
      );

      words.push({
        x,
        y,
        width,
        height: clampedHeight,
        text: token,
        confidence: tokenConfidence,
      });

      cursorX += width + gap;
    }
  }

  const averageConfidence =
    words.length > 0
      ? round4(
          words.reduce((acc, word) => acc + word.confidence, 0) / words.length
        )
      : round4(baseConfidence);

  const processingTimeMs = round4(performance.now() - startedAt);

  return {
    pageNumber: page.pageNumber,
    language: page.language ?? "en",
    requestedEngine: decision.requestedEngine,
    selectedEngine: decision.selectedEngine,
    degraded: decision.degraded,
    fallbackReason: decision.fallbackReason,
    routingReason: decision.routingReason,
    words,
    markdownTables,
    plainText: textLines.join("\n"),
    averageConfidence,
    meetsConfidenceThreshold: averageConfidence >= confidenceThreshold,
    processingTimeMs,
  };
};

const computeRequestHash = (request: OcrExtractionJobRequest): string => {
  const canonicalPayload = JSON.stringify({
    tenantId: request.tenantId,
    actorId: request.actorId,
    attachmentId: request.attachmentId,
    mimeType: request.mimeType,
    confidenceThreshold: request.confidenceThreshold,
    preferredEngine: request.preferredEngine,
    pages: request.pages.map((page) => ({
      pageNumber: page.pageNumber,
      width: page.width,
      height: page.height,
      clarityScore: page.clarityScore,
      layoutComplexity: page.layoutComplexity,
      handwritingRatio: page.handwritingRatio,
      rawText: page.rawText ?? null,
      tableRows: page.tableRows ?? null,
      language: page.language ?? null,
    })),
  });
  return createHash("sha256").update(canonicalPayload).digest("hex");
};

const isTenantAuthorized = (
  auth: CallerAuthContext,
  targetTenantId: string
): boolean => {
  if (auth.tenantId === targetTenantId) {
    return true;
  }
  if (
    auth.allowedTenants !== undefined &&
    auth.allowedTenants.includes(targetTenantId)
  ) {
    return true;
  }
  return false;
};

const parseAuthFromRequest = (request: Request): CallerAuthContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }
  const allowedHeader = request.headers.get("x-rebac-tenants");
  const allowedTenants =
    allowedHeader !== null && allowedHeader.trim().length > 0
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    tenantId,
    actorId,
    ...(allowedTenants !== undefined ? { allowedTenants } : {}),
  };
};

const toJsonResponse = <T>(result: AdapterResult<T>): Response => {
  const headers = new Headers({
    "content-type": "application/json; charset=utf-8",
    "x-contract-id": OCR_CONTRACT_ID,
    "x-ownership-code": OCR_OWNERSHIP_CODE,
  });
  if (result.headers !== undefined) {
    for (const [key, value] of Object.entries(result.headers)) {
      headers.set(key, value);
    }
  }
  return new Response(JSON.stringify(result.body), {
    status: result.status,
    headers,
  });
};

export const createOcrIngestionAdapter = (
  options: OcrIngestionAdapterOptions = {}
): OcrIngestionAdapter => {
  let availability: EngineAvailability = {
    ...DEFAULT_ENGINE_AVAILABILITY,
    ...options.engineAvailability,
  };

  const nowFn = options.now ?? (() => new Date());
  const jobsById = new Map<string, OcrExtractionJobRecord>();
  const jobIdByIdempotency = new Map<string, string>();
  const emittedEvents: OcrExtractionCloudEvent[] = [];

  const getEngineAvailability = (): EngineAvailability => {
    return { ...availability };
  };

  const setEngineAvailability = (
    patch: Partial<EngineAvailability>
  ): EngineAvailability => {
    availability = {
      ...availability,
      ...patch,
    };
    return { ...availability };
  };

  const submitJob = (
    payload: unknown,
    auth: CallerAuthContext
  ): AdapterResult<SubmitJobSuccessBody | AdapterErrorBody> => {
    const validated = validateOcrExtractionRequest(payload);
    if (!validated.ok) {
      return {
        status: 400,
        body: {
          error: {
            code: "VALIDATION_ERROR",
            message:
              "Payload failed OWN-02 (contracts.pdf.ops.http.v1) schema validation.",
            contract: OCR_CONTRACT_ID,
            issues: validated.issues,
          },
        },
      };
    }

    const req = validated.value;

    // [SES-1] ReBAC tenant isolation & IDOR protection
    if (!isTenantAuthorized(auth, req.tenantId)) {
      return {
        status: 403,
        body: {
          error: {
            code: "TENANT_ACCESS_DENIED",
            message: `Actor ${auth.actorId} is not authorized to access tenant ${req.tenantId}.`,
            contract: OCR_CONTRACT_ID,
          },
        },
      };
    }

    const requestHash = computeRequestHash(req);
    const idempotencyCompositeKey = `${req.tenantId}::${req.idempotencyKey}`;
    const existingJobId = jobIdByIdempotency.get(idempotencyCompositeKey);

    if (existingJobId !== undefined) {
      const existingJob = jobsById.get(existingJobId);
      if (existingJob !== undefined) {
        if (existingJob.requestHash === requestHash) {
          return {
            status: 200,
            headers: { "x-idempotent-replay": "true" },
            body: {
              job: existingJob,
              idempotentReplay: true,
              event: null,
            },
          };
        }
        return {
          status: 409,
          body: {
            error: {
              code: "IDEMPOTENCY_CONFLICT",
              message: `Idempotency key '${req.idempotencyKey}' was already used with a different request payload.`,
              contract: OCR_CONTRACT_ID,
            },
          },
        };
      }
    }

    let extractedPages: OcrPageExtractionResult[];
    try {
      extractedPages = req.pages.map((page) =>
        extractPageContent(
          page,
          req.confidenceThreshold,
          req.preferredEngine,
          availability
        )
      );
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "OCR engines unavailable.";
      return {
        status: 503,
        body: {
          error: {
            code: "SERVICE_UNAVAILABLE",
            message,
            contract: OCR_CONTRACT_ID,
          },
        },
      };
    }

    const engineSummary: Record<OcrEngine, number> = {
      tesseract: 0,
      surya: 0,
      paddle: 0,
      "minicpm-v": 0,
    };
    const fallbackReasons: string[] = [];
    let totalProcessingMs = 0;

    for (const pageResult of extractedPages) {
      engineSummary[pageResult.selectedEngine] += 1;
      totalProcessingMs += pageResult.processingTimeMs;
      if (pageResult.degraded && pageResult.fallbackReason !== null) {
        if (!fallbackReasons.includes(pageResult.fallbackReason)) {
          fallbackReasons.push(pageResult.fallbackReason);
        }
      }
    }

    const degraded = fallbackReasons.length > 0;
    const fallbackReason =
      fallbackReasons.length > 0 ? fallbackReasons.join("; ") : null;
    const avgMsPerPage = round4(
      totalProcessingMs / Math.max(extractedPages.length, 1)
    );
    const slaMet = avgMsPerPage < OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE;

    const jobId = `ocr_f30_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const eventId = randomUUID();
    const createdAt = nowFn().toISOString();

    const record: OcrExtractionJobRecord = {
      jobId,
      entity: OCR_ENTITY_NAME,
      contract: OCR_CONTRACT_ID,
      ownership: OCR_OWNERSHIP_CODE,
      tenantId: req.tenantId,
      actorId: req.actorId,
      attachmentId: req.attachmentId,
      mimeType: req.mimeType,
      confidenceThreshold: req.confidenceThreshold,
      preferredEngine: req.preferredEngine,
      idempotencyKey: req.idempotencyKey,
      requestHash,
      status: degraded ? "degraded_completed" : "completed",
      degraded,
      fallbackReason,
      engineSummary,
      pages: extractedPages,
      totalProcessingMs: round4(totalProcessingMs),
      avgMsPerPage,
      slaMet,
      createdAt,
      eventId,
    };

    jobsById.set(jobId, record);
    jobIdByIdempotency.set(idempotencyCompositeKey, jobId);

    const enginesUsed = OCR_ENGINES.filter(
      (engine) => engineSummary[engine] > 0
    );

    const cloudEvent: OcrExtractionCloudEvent = {
      specversion: "1.0",
      id: eventId,
      source: OCR_ROUTE_PATH,
      type: OCR_CLOUDEVENT_TYPE,
      subject: `${OCR_ENTITY_NAME}/${jobId}`,
      time: createdAt,
      datacontenttype: "application/json",
      data: {
        entity: OCR_ENTITY_NAME,
        contract: OCR_CONTRACT_ID,
        ownership: OCR_OWNERSHIP_CODE,
        jobId,
        tenantId: req.tenantId,
        actorId: req.actorId,
        attachmentId: req.attachmentId,
        mimeType: req.mimeType,
        pageCount: extractedPages.length,
        enginesUsed,
        degraded,
        fallbackReason,
        avgMsPerPage,
        slaMet,
      },
    };

    emittedEvents.push(cloudEvent);
    if (options.onEvent !== undefined) {
      options.onEvent(cloudEvent);
    }

    return {
      status: 201,
      headers: { "x-idempotent-replay": "false" },
      body: {
        job: record,
        idempotentReplay: false,
        event: cloudEvent,
      },
    };
  };

  const getJob = (
    jobId: string,
    auth: CallerAuthContext
  ): AdapterResult<GetJobSuccessBody | AdapterErrorBody> => {
    const job = jobsById.get(jobId);
    if (job === undefined) {
      return {
        status: 404,
        body: {
          error: {
            code: "NOT_FOUND",
            message: `OCR extraction job '${jobId}' was not found.`,
            contract: OCR_CONTRACT_ID,
          },
        },
      };
    }

    // [SES-1] Strict IDOR protection across tenants
    if (!isTenantAuthorized(auth, job.tenantId)) {
      return {
        status: 403,
        body: {
          error: {
            code: "TENANT_ACCESS_DENIED",
            message: `Actor ${auth.actorId} is not authorized to access job '${jobId}'.`,
            contract: OCR_CONTRACT_ID,
          },
        },
      };
    }

    return {
      status: 200,
      body: { job },
    };
  };

  const listJobs = (
    requestedTenantId: string | null,
    auth: CallerAuthContext
  ): AdapterResult<ListJobsSuccessBody | AdapterErrorBody> => {
    const targetTenantId =
      requestedTenantId !== null && requestedTenantId.trim().length > 0
        ? requestedTenantId.trim()
        : auth.tenantId;

    if (!isTenantAuthorized(auth, targetTenantId)) {
      return {
        status: 403,
        body: {
          error: {
            code: "TENANT_ACCESS_DENIED",
            message: `Actor ${auth.actorId} is not authorized to list jobs for tenant ${targetTenantId}.`,
            contract: OCR_CONTRACT_ID,
          },
        },
      };
    }

    const tenantJobs: OcrExtractionJobRecord[] = [];
    for (const job of jobsById.values()) {
      if (job.tenantId === targetTenantId) {
        tenantJobs.push(job);
      }
    }

    return {
      status: 200,
      body: {
        entity: OCR_ENTITY_NAME,
        tenantId: targetTenantId,
        jobs: tenantJobs,
      },
    };
  };

  const getEmittedEvents = (): readonly OcrExtractionCloudEvent[] => {
    return [...emittedEvents];
  };

  const handleLoader = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "GET") {
      return toJsonResponse<AdapterErrorBody>({
        status: 405,
        body: {
          error: {
            code: "METHOD_NOT_ALLOWED",
            message: "Only GET requests are supported by this loader.",
            contract: OCR_CONTRACT_ID,
          },
        },
      });
    }

    const auth = parseAuthFromRequest(request);
    if (auth === null) {
      return toJsonResponse<AdapterErrorBody>({
        status: 401,
        body: {
          error: {
            code: "UNAUTHORIZED",
            message:
              "Missing required x-tenant-id or x-actor-id authentication headers.",
            contract: OCR_CONTRACT_ID,
          },
        },
      });
    }

    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId");
    if (jobId !== null && jobId.trim().length > 0) {
      return toJsonResponse(getJob(jobId.trim(), auth));
    }

    const tenantIdParam = url.searchParams.get("tenantId");
    return toJsonResponse(listJobs(tenantIdParam, auth));
  };

  const handleAction = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return toJsonResponse<AdapterErrorBody>({
        status: 405,
        body: {
          error: {
            code: "METHOD_NOT_ALLOWED",
            message: "Only POST requests are supported by this action.",
            contract: OCR_CONTRACT_ID,
          },
        },
      });
    }

    const auth = parseAuthFromRequest(request);
    if (auth === null) {
      return toJsonResponse<AdapterErrorBody>({
        status: 401,
        body: {
          error: {
            code: "UNAUTHORIZED",
            message:
              "Missing required x-tenant-id or x-actor-id authentication headers.",
            contract: OCR_CONTRACT_ID,
          },
        },
      });
    }

    let parsedBody: unknown;
    try {
      parsedBody = await request.json();
    } catch {
      return toJsonResponse<AdapterErrorBody>({
        status: 400,
        body: {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request body must be valid JSON.",
            contract: OCR_CONTRACT_ID,
          },
        },
      });
    }

    return toJsonResponse(submitJob(parsedBody, auth));
  };

  return {
    getEngineAvailability,
    setEngineAvailability,
    submitJob,
    getJob,
    listJobs,
    getEmittedEvents,
    handleLoader,
    handleAction,
  };
};

let defaultAdapter: OcrIngestionAdapter = createOcrIngestionAdapter();

export const getDefaultOcrIngestionAdapter = (): OcrIngestionAdapter => {
  return defaultAdapter;
};

export const resetDefaultOcrIngestionAdapter = (
  options?: OcrIngestionAdapterOptions
): OcrIngestionAdapter => {
  defaultAdapter = createOcrIngestionAdapter(options);
  return defaultAdapter;
};

export const handleOcrIngestionLoader = async (
  request: Request
): Promise<Response> => {
  return defaultAdapter.handleLoader(request);
};

export const handleOcrIngestionAction = async (
  request: Request
): Promise<Response> => {
  return defaultAdapter.handleAction(request);
};

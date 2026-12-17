import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";

export const PDF_EXPORT_CONTRACT = "contracts.pdf.render.http.v1" as const;
export const PDF_EXPORT_OWNER = "OWN-01" as const;
export const PDF_EXPORT_ROUTE =
  "/api/v2/rj_webstudio/r01-deterministic-pdf-branded-report-export" as const;
export const PDF_EXPORT_ENTITY =
  "rj_webstudio_document_export_jobs_f24" as const;
export const PDF_EXPORT_EVENT_TYPE =
  "com.atelier.r05.r01_deterministic_pdf_branded_report_export.v1" as const;
export const PDF_EXPORT_SLA_P95_MS = 900 as const;

export type PdfPageSize = "A4" | "Letter";
export type PdfExportJobStatus = "queued" | "rendered" | "failed";
export type PdfRendererEngine = "chromium" | "libreoffice";
export type ScalarMetadataValue = string | number | boolean;

export interface BrandTheme {
  brandName: string;
  primaryColor: string;
  secondaryColor?: string;
  fontFamily?: string;
  logoUrl?: string;
  footerText?: string;
  metadata?: Record<string, ScalarMetadataValue>;
}

export interface ReportSection {
  id: string;
  heading: string;
  body: string;
  order?: number;
  callout?: string;
  pageBreakBefore?: boolean;
  metrics?: Record<string, ScalarMetadataValue>;
}

export interface PdfExportRequestPayload {
  tenantId: string;
  actorId: string;
  templateId: string;
  brandTheme: BrandTheme;
  sections: ReportSection[];
  pageSize: PdfPageSize;
  pdfACompliant: boolean;
  idempotencyKey: string;
}

export type SchemaValidationResult =
  | {
      ok: true;
      data: PdfExportRequestPayload;
    }
  | {
      ok: false;
      code: "SCHEMA_VALIDATION_FAILED";
      contract: typeof PDF_EXPORT_CONTRACT;
      issues: string[];
    };

export interface DeterministicAstNode {
  tag: string;
  attrs: Record<string, string>;
  text?: string;
  children?: DeterministicAstNode[];
}

export interface DeterministicSerializationResult {
  contract: typeof PDF_EXPORT_CONTRACT;
  html: string;
  ast: DeterministicAstNode;
  canonicalAstJson: string;
  contentDigest: string;
  jobFingerprint: string;
  byteLength: number;
}

export interface R01RenderRequest {
  jobId: string;
  tenantId: string;
  templateId: string;
  html: string;
  ast: DeterministicAstNode;
  pageSize: PdfPageSize;
  pdfACompliant: boolean;
  contentDigest: string;
  jobFingerprint: string;
}

export interface R01RenderArtifact {
  engine: PdfRendererEngine;
  pdfBytesBase64: string;
  pdfSha256: string;
  pageCount: number;
  pdfAProfile: "PDF/A-2b" | "PDF-1.7";
  renderedAt: string;
}

export type R01RenderOutcome =
  | ({ available: true } & R01RenderArtifact)
  | {
      available: false;
      fallbackReason: string;
    };

export type R01PdfRendererHook = (
  input: R01RenderRequest
) => Promise<R01RenderOutcome> | R01RenderOutcome;

export interface DocumentExportJobRecord {
  entity: typeof PDF_EXPORT_ENTITY;
  jobId: string;
  tenantId: string;
  actorId: string;
  templateId: string;
  idempotencyKey: string;
  status: PdfExportJobStatus;
  pageSize: PdfPageSize;
  pdfACompliant: boolean;
  contentDigest: string;
  jobFingerprint: string;
  degraded: boolean;
  fallbackReason: string | null;
  printableHtml: string;
  ast: DeterministicAstNode;
  artifact: R01RenderArtifact | null;
  errorMessage: string | null;
  durationMs: number;
  createdAt: string;
  updatedAt: string;
}

export interface PdfExportCloudEvent {
  specversion: "1.0";
  id: string;
  source: typeof PDF_EXPORT_ROUTE;
  type: typeof PDF_EXPORT_EVENT_TYPE;
  subject: string;
  time: string;
  datacontenttype: "application/json";
  data: {
    entity: typeof PDF_EXPORT_ENTITY;
    contract: typeof PDF_EXPORT_CONTRACT;
    owner: typeof PDF_EXPORT_OWNER;
    jobId: string;
    tenantId: string;
    actorId: string;
    templateId: string;
    status: PdfExportJobStatus;
    degraded: boolean;
    fallbackReason: string | null;
    contentDigest: string;
    jobFingerprint: string;
    pageSize: PdfPageSize;
    pdfACompliant: boolean;
    durationMs: number;
  };
}

export interface RebacActorContext {
  tenantId: string;
  actorId: string;
  allowedTenantIds?: readonly string[];
}

export type RebacAuthorizer = (
  actor: RebacActorContext,
  targetTenantId: string
) => boolean;

export interface PdfExportAdapterOptions {
  renderer?: R01PdfRendererHook;
  authorizer?: RebacAuthorizer;
  onEvent?: (event: PdfExportCloudEvent) => void;
  now?: () => Date;
}

export interface ExportSuccessBody {
  ok: true;
  contract: typeof PDF_EXPORT_CONTRACT;
  entity: typeof PDF_EXPORT_ENTITY;
  idempotentReplay: boolean;
  degraded: boolean;
  fallbackReason: string | null;
  job: DocumentExportJobRecord;
  printableHtml: string;
  ast: DeterministicAstNode;
  event: PdfExportCloudEvent | null;
}

export interface ExportErrorBody {
  ok: false;
  contract: typeof PDF_EXPORT_CONTRACT;
  code:
    | "SCHEMA_VALIDATION_FAILED"
    | "TENANT_ACCESS_DENIED"
    | "IDEMPOTENCY_CONFLICT"
    | "JOB_NOT_FOUND"
    | "UNAUTHORIZED"
    | "METHOD_NOT_ALLOWED"
    | "INVALID_JSON"
    | "PDF_RENDER_FAILED";
  message: string;
  issues?: string[];
  jobId?: string;
}

export interface JobLookupBody {
  ok: true;
  contract: typeof PDF_EXPORT_CONTRACT;
  entity: typeof PDF_EXPORT_ENTITY;
  job: DocumentExportJobRecord;
}

export interface JobListBody {
  ok: true;
  contract: typeof PDF_EXPORT_CONTRACT;
  entity: typeof PDF_EXPORT_ENTITY;
  tenantId: string;
  jobs: DocumentExportJobRecord[];
}

export interface AdapterResult<T> {
  status: number;
  body: T;
  headers: Record<string, string>;
}

export interface PdfExportAdapter {
  createExportJob: (
    rawPayload: unknown,
    actor: RebacActorContext
  ) => Promise<AdapterResult<ExportSuccessBody | ExportErrorBody>>;
  getExportJob: (
    jobId: string,
    actor: RebacActorContext
  ) => AdapterResult<JobLookupBody | ExportErrorBody>;
  listExportJobs: (
    targetTenantId: string,
    actor: RebacActorContext
  ) => AdapterResult<JobListBody | ExportErrorBody>;
  getEmittedEvents: () => readonly PdfExportCloudEvent[];
  handleLoader: (request: Request) => Promise<Response>;
  handleAction: (request: Request) => Promise<Response>;
  reset: () => void;
}

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SAFE_FONT_FAMILY_PATTERN = /^[a-zA-Z0-9,\s\-"]+$/;
const UNAVAILABLE_ERROR_PATTERN =
  /unavailable|econnrefused|etimedout|timeout|503|circuit|offline|renderer down/i;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isNonEmptyString = (value: unknown): value is string => {
  return typeof value === "string" && value.trim().length > 0;
};

const isScalarMetadataValue = (
  value: unknown
): value is ScalarMetadataValue => {
  if (typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return true;
  }
  return false;
};

const isValidHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
};

const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
};

export const escapeHtml = (input: string): string => {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
    .replaceAll("`", "&#96;");
};

export const canonicalizeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isRecord(value)) {
    const sortedKeys = Object.keys(value).sort(compareCodeUnits);
    const normalized: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      const entry = value[key];
      if (entry !== undefined) {
        normalized[key] = canonicalizeValue(entry);
      }
    }
    return normalized;
  }
  return value;
};

export const sha256Hex = (input: string): string => {
  return createHash("sha256").update(input, "utf8").digest("hex");
};

const validateScalarRecord = (
  value: unknown,
  fieldPath: string,
  issues: string[]
): Record<string, ScalarMetadataValue> | undefined => {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    issues.push(
      `${fieldPath} must be an object of string/number/boolean values`
    );
    return undefined;
  }
  const result: Record<string, ScalarMetadataValue> = {};
  const keys = Object.keys(value).sort(compareCodeUnits);
  for (const key of keys) {
    const entry = value[key];
    if (!isScalarMetadataValue(entry)) {
      issues.push(
        `${fieldPath}.${key} must be a string, finite number, or boolean`
      );
      continue;
    }
    result[key] = entry;
  }
  return result;
};

export const validatePdfExportRequest = (
  rawPayload: unknown
): SchemaValidationResult => {
  const issues: string[] = [];

  if (!isRecord(rawPayload)) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_FAILED",
      contract: PDF_EXPORT_CONTRACT,
      issues: ["Payload must be a JSON object"],
    };
  }

  const tenantId = rawPayload.tenantId;
  const actorId = rawPayload.actorId;
  const templateId = rawPayload.templateId;
  const pageSize = rawPayload.pageSize;
  const pdfACompliant = rawPayload.pdfACompliant;
  const idempotencyKey = rawPayload.idempotencyKey;
  const rawBrandTheme = rawPayload.brandTheme;
  const rawSections = rawPayload.sections;

  if (!isNonEmptyString(tenantId)) {
    issues.push("tenantId must be a non-empty string");
  }
  if (!isNonEmptyString(actorId)) {
    issues.push("actorId must be a non-empty string");
  }
  if (!isNonEmptyString(templateId)) {
    issues.push("templateId must be a non-empty string");
  }
  if (pageSize !== "A4" && pageSize !== "Letter") {
    issues.push('pageSize must be "A4" or "Letter"');
  }
  if (typeof pdfACompliant !== "boolean") {
    issues.push("pdfACompliant must be a boolean");
  }
  if (!isNonEmptyString(idempotencyKey) || idempotencyKey.trim().length > 128) {
    issues.push("idempotencyKey must be a non-empty string (max 128 chars)");
  }

  let validatedTheme: BrandTheme | null = null;
  if (!isRecord(rawBrandTheme)) {
    issues.push("brandTheme must be an object");
  } else {
    const brandName = rawBrandTheme.brandName;
    const primaryColor = rawBrandTheme.primaryColor;
    const secondaryColor = rawBrandTheme.secondaryColor;
    const fontFamily = rawBrandTheme.fontFamily;
    const logoUrl = rawBrandTheme.logoUrl;
    const footerText = rawBrandTheme.footerText;

    if (!isNonEmptyString(brandName)) {
      issues.push("brandTheme.brandName must be a non-empty string");
    }
    if (
      typeof primaryColor !== "string" ||
      !HEX_COLOR_PATTERN.test(primaryColor)
    ) {
      issues.push(
        "brandTheme.primaryColor must be a valid hex color (#RGB or #RRGGBB)"
      );
    }
    if (
      secondaryColor !== undefined &&
      (typeof secondaryColor !== "string" ||
        !HEX_COLOR_PATTERN.test(secondaryColor))
    ) {
      issues.push(
        "brandTheme.secondaryColor must be a valid hex color (#RGB or #RRGGBB)"
      );
    }
    if (
      fontFamily !== undefined &&
      (!isNonEmptyString(fontFamily) ||
        !SAFE_FONT_FAMILY_PATTERN.test(fontFamily))
    ) {
      issues.push("brandTheme.fontFamily contains unsupported characters");
    }
    if (
      logoUrl !== undefined &&
      (typeof logoUrl !== "string" || !isValidHttpUrl(logoUrl))
    ) {
      issues.push("brandTheme.logoUrl must be a valid http(s) URL");
    }
    if (footerText !== undefined && typeof footerText !== "string") {
      issues.push("brandTheme.footerText must be a string");
    }

    const metadata = validateScalarRecord(
      rawBrandTheme.metadata,
      "brandTheme.metadata",
      issues
    );

    if (
      isNonEmptyString(brandName) &&
      typeof primaryColor === "string" &&
      HEX_COLOR_PATTERN.test(primaryColor)
    ) {
      validatedTheme = {
        brandName: brandName.trim(),
        primaryColor,
        ...(typeof secondaryColor === "string" ? { secondaryColor } : {}),
        ...(typeof fontFamily === "string"
          ? { fontFamily: fontFamily.trim() }
          : {}),
        ...(typeof logoUrl === "string" ? { logoUrl } : {}),
        ...(typeof footerText === "string" ? { footerText } : {}),
        ...(metadata !== undefined ? { metadata } : {}),
      };
    }
  }

  const validatedSections: ReportSection[] = [];
  if (!Array.isArray(rawSections) || rawSections.length === 0) {
    issues.push("sections must be a non-empty array");
  } else {
    for (let index = 0; index < rawSections.length; index += 1) {
      const rawSection = rawSections[index];
      const prefix = `sections[${index}]`;
      if (!isRecord(rawSection)) {
        issues.push(`${prefix} must be an object`);
        continue;
      }

      const id = rawSection.id;
      const heading = rawSection.heading;
      const body = rawSection.body;
      const order = rawSection.order;
      const callout = rawSection.callout;
      const pageBreakBefore = rawSection.pageBreakBefore;

      if (!isNonEmptyString(id)) {
        issues.push(`${prefix}.id must be a non-empty string`);
      }
      if (!isNonEmptyString(heading)) {
        issues.push(`${prefix}.heading must be a non-empty string`);
      }
      if (typeof body !== "string") {
        issues.push(`${prefix}.body must be a string`);
      }
      if (
        order !== undefined &&
        (typeof order !== "number" || !Number.isInteger(order))
      ) {
        issues.push(`${prefix}.order must be an integer`);
      }
      if (callout !== undefined && typeof callout !== "string") {
        issues.push(`${prefix}.callout must be a string`);
      }
      if (
        pageBreakBefore !== undefined &&
        typeof pageBreakBefore !== "boolean"
      ) {
        issues.push(`${prefix}.pageBreakBefore must be a boolean`);
      }

      const metrics = validateScalarRecord(
        rawSection.metrics,
        `${prefix}.metrics`,
        issues
      );

      if (
        isNonEmptyString(id) &&
        isNonEmptyString(heading) &&
        typeof body === "string"
      ) {
        validatedSections.push({
          id: id.trim(),
          heading: heading.trim(),
          body,
          ...(typeof order === "number" ? { order } : {}),
          ...(typeof callout === "string" ? { callout } : {}),
          ...(typeof pageBreakBefore === "boolean" ? { pageBreakBefore } : {}),
          ...(metrics !== undefined ? { metrics } : {}),
        });
      }
    }
  }

  if (
    issues.length > 0 ||
    validatedTheme === null ||
    !isNonEmptyString(tenantId) ||
    !isNonEmptyString(actorId) ||
    !isNonEmptyString(templateId) ||
    (pageSize !== "A4" && pageSize !== "Letter") ||
    typeof pdfACompliant !== "boolean" ||
    !isNonEmptyString(idempotencyKey)
  ) {
    return {
      ok: false,
      code: "SCHEMA_VALIDATION_FAILED",
      contract: PDF_EXPORT_CONTRACT,
      issues,
    };
  }

  return {
    ok: true,
    data: {
      tenantId: tenantId.trim(),
      actorId: actorId.trim(),
      templateId: templateId.trim(),
      brandTheme: validatedTheme,
      sections: validatedSections,
      pageSize,
      pdfACompliant,
      idempotencyKey: idempotencyKey.trim(),
    },
  };
};

const VOID_HTML_TAGS = new Set(["meta", "img", "br", "hr"]);

const renderAstToHtml = (node: DeterministicAstNode): string => {
  const sortedAttrKeys = Object.keys(node.attrs).sort(compareCodeUnits);
  const attrString = sortedAttrKeys
    .map((key) => {
      const rawValue = node.attrs[key] ?? "";
      return ` ${key}="${escapeHtml(rawValue)}"`;
    })
    .join("");

  if (VOID_HTML_TAGS.has(node.tag)) {
    return `<${node.tag}${attrString} />`;
  }

  const textPart =
    node.text !== undefined
      ? node.tag === "style"
        ? node.text
        : escapeHtml(node.text)
      : "";
  const childrenPart = (node.children ?? [])
    .map((child) => renderAstToHtml(child))
    .join("");

  return `<${node.tag}${attrString}>${textPart}${childrenPart}</${node.tag}>`;
};

export const serializeTemplateToDeterministicHtml = (
  payload: PdfExportRequestPayload
): DeterministicSerializationResult => {
  const fontFamily =
    payload.brandTheme.fontFamily ?? "Inter, Helvetica, Arial, sans-serif";
  const secondaryColor = payload.brandTheme.secondaryColor ?? "#1F2937";
  const pdfConformance = payload.pdfACompliant ? "PDF/A-2b" : "PDF-1.7";

  const orderedSections = payload.sections
    .map((section, index) => ({ section, index }))
    .sort((left, right) => {
      const leftOrder = left.section.order ?? left.index;
      const rightOrder = right.section.order ?? right.index;
      if (leftOrder !== rightOrder) {
        return leftOrder - rightOrder;
      }
      return compareCodeUnits(left.section.id, right.section.id);
    })
    .map((entry) => entry.section);

  const cssText = [
    `@page { size: ${payload.pageSize}; margin: 18mm; }`,
    `body { font-family: ${fontFamily}; color: ${secondaryColor}; margin: 0; line-height: 1.5; }`,
    `.brand-header { border-bottom: 2px solid ${payload.brandTheme.primaryColor}; padding-bottom: 12px; margin-bottom: 20px; }`,
    `.brand-title { color: ${payload.brandTheme.primaryColor}; font-size: 22px; margin: 0; }`,
    `.report-section { margin-bottom: 18px; }`,
    `.page-break { page-break-before: always; }`,
    `.section-callout { border-left: 3px solid ${payload.brandTheme.primaryColor}; padding-left: 10px; margin-top: 8px; }`,
    `.report-footer { border-top: 1px solid #D1D5DB; margin-top: 24px; padding-top: 8px; font-size: 11px; }`,
  ].join(" ");

  const headerChildren: DeterministicAstNode[] = [];
  if (payload.brandTheme.logoUrl !== undefined) {
    headerChildren.push({
      tag: "img",
      attrs: {
        alt: `${payload.brandTheme.brandName} logo`,
        class: "brand-logo",
        src: payload.brandTheme.logoUrl,
      },
    });
  }
  headerChildren.push({
    tag: "h1",
    attrs: { class: "brand-title" },
    text: payload.brandTheme.brandName,
  });

  if (payload.brandTheme.metadata !== undefined) {
    const metaKeys = Object.keys(payload.brandTheme.metadata).sort(
      compareCodeUnits
    );
    if (metaKeys.length > 0) {
      headerChildren.push({
        tag: "dl",
        attrs: { class: "brand-metadata" },
        children: metaKeys.flatMap((key) => [
          { tag: "dt", attrs: {}, text: key },
          {
            tag: "dd",
            attrs: {},
            text: String(payload.brandTheme.metadata?.[key] ?? ""),
          },
        ]),
      });
    }
  }

  const sectionNodes: DeterministicAstNode[] = orderedSections.map(
    (section) => {
      const children: DeterministicAstNode[] = [
        {
          tag: "h2",
          attrs: { class: "section-heading" },
          text: section.heading,
        },
        {
          tag: "p",
          attrs: { class: "section-body" },
          text: section.body,
        },
      ];

      if (section.callout !== undefined) {
        children.push({
          tag: "aside",
          attrs: { class: "section-callout" },
          text: section.callout,
        });
      }

      if (section.metrics !== undefined) {
        const metricKeys = Object.keys(section.metrics).sort(compareCodeUnits);
        if (metricKeys.length > 0) {
          children.push({
            tag: "ul",
            attrs: { class: "section-metrics" },
            children: metricKeys.map((metricKey) => ({
              tag: "li",
              attrs: { "data-metric-key": metricKey },
              text: `${metricKey}: ${String(section.metrics?.[metricKey] ?? "")}`,
            })),
          });
        }
      }

      return {
        tag: "section",
        attrs: {
          class: section.pageBreakBefore
            ? "report-section page-break"
            : "report-section",
          "data-section-id": section.id,
        },
        children,
      };
    }
  );

  const bodyChildren: DeterministicAstNode[] = [
    {
      tag: "header",
      attrs: { class: "brand-header" },
      children: headerChildren,
    },
    {
      tag: "main",
      attrs: { class: "report-body" },
      children: sectionNodes,
    },
  ];

  if (payload.brandTheme.footerText !== undefined) {
    bodyChildren.push({
      tag: "footer",
      attrs: { class: "report-footer" },
      text: payload.brandTheme.footerText,
    });
  }

  const ast: DeterministicAstNode = {
    tag: "html",
    attrs: {
      "data-contract": PDF_EXPORT_CONTRACT,
      "data-page-size": payload.pageSize,
      "data-pdf-conformance": pdfConformance,
      "data-template-id": payload.templateId,
      lang: "en",
    },
    children: [
      {
        tag: "head",
        attrs: {},
        children: [
          { tag: "meta", attrs: { charset: "utf-8" } },
          {
            tag: "meta",
            attrs: { content: pdfConformance, name: "pdf-conformance" },
          },
          {
            tag: "meta",
            attrs: { content: payload.templateId, name: "template-id" },
          },
          {
            tag: "title",
            attrs: {},
            text: `${payload.brandTheme.brandName} — ${payload.templateId}`,
          },
          { tag: "style", attrs: {}, text: cssText },
        ],
      },
      {
        tag: "body",
        attrs: { "data-tenant-id": payload.tenantId },
        children: bodyChildren,
      },
    ],
  };

  const canonicalAstJson = JSON.stringify(canonicalizeValue(ast));
  const html = `<!DOCTYPE html>${renderAstToHtml(ast)}`;
  const contentDigest = sha256Hex(html);
  const jobFingerprint = sha256Hex(
    JSON.stringify(
      canonicalizeValue({
        canonicalAstJson,
        contentDigest,
        contract: PDF_EXPORT_CONTRACT,
        pageSize: payload.pageSize,
        pdfACompliant: payload.pdfACompliant,
        templateId: payload.templateId,
        tenantId: payload.tenantId,
      })
    )
  );

  return {
    contract: PDF_EXPORT_CONTRACT,
    html,
    ast,
    canonicalAstJson,
    contentDigest,
    jobFingerprint,
    byteLength: Buffer.byteLength(html, "utf8"),
  };
};

export const defaultRebacAuthorizer: RebacAuthorizer = (
  actor: RebacActorContext,
  targetTenantId: string
): boolean => {
  if (actor.tenantId === targetTenantId) {
    return true;
  }
  if (actor.allowedTenantIds !== undefined) {
    return actor.allowedTenantIds.includes(targetTenantId);
  }
  return false;
};

export const defaultR01PdfRenderer: R01PdfRendererHook = (
  input: R01RenderRequest
): R01RenderOutcome => {
  const pdfAProfile = input.pdfACompliant ? "PDF/A-2b" : "PDF-1.7";
  const deterministicPdfBody = [
    "%PDF-1.7",
    `% R01 Deterministic Branded Report (${pdfAProfile})`,
    `% Contract: ${PDF_EXPORT_CONTRACT}`,
    `% Template: ${input.templateId}`,
    `% PageSize: ${input.pageSize}`,
    `% ContentDigest: ${input.contentDigest}`,
    `% JobFingerprint: ${input.jobFingerprint}`,
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R >> endobj",
    "%%EOF",
  ].join("\n");

  const pdfBytesBase64 = Buffer.from(deterministicPdfBody, "utf8").toString(
    "base64"
  );
  const pdfSha256 = sha256Hex(deterministicPdfBody);

  return {
    available: true,
    engine: "chromium",
    pdfBytesBase64,
    pdfSha256,
    pageCount: 1,
    pdfAProfile,
    renderedAt: new Date().toISOString(),
  };
};

const buildJsonResponse = (
  status: number,
  body: unknown,
  extraHeaders?: Record<string, string>
): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-contract": PDF_EXPORT_CONTRACT,
      "x-owner": PDF_EXPORT_OWNER,
      ...(extraHeaders ?? {}),
    },
  });
};

const extractActorFromRequest = (
  request: Request
): RebacActorContext | null => {
  const tenantId = request.headers.get("x-tenant-id")?.trim() ?? "";
  const actorId = request.headers.get("x-actor-id")?.trim() ?? "";
  if (tenantId.length === 0 || actorId.length === 0) {
    return null;
  }
  const allowedHeader = request.headers.get("x-allowed-tenants");
  const allowedTenantIds =
    allowedHeader !== null && allowedHeader.trim().length > 0
      ? allowedHeader
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : undefined;

  return {
    tenantId,
    actorId,
    ...(allowedTenantIds !== undefined ? { allowedTenantIds } : {}),
  };
};

const isRendererUnavailableError = (error: unknown): boolean => {
  if (error instanceof Error) {
    return UNAVAILABLE_ERROR_PATTERN.test(error.message);
  }
  return false;
};

export const createPdfExportAdapter = (
  options: PdfExportAdapterOptions = {}
): PdfExportAdapter => {
  const renderer = options.renderer ?? defaultR01PdfRenderer;
  const authorizer = options.authorizer ?? defaultRebacAuthorizer;
  const now = options.now ?? (() => new Date());

  const jobsById = new Map<string, DocumentExportJobRecord>();
  const idempotencyIndex = new Map<
    string,
    { jobId: string; jobFingerprint: string }
  >();
  const emittedEvents: PdfExportCloudEvent[] = [];

  const emitCloudEvent = (
    job: DocumentExportJobRecord
  ): PdfExportCloudEvent => {
    const eventTime = now().toISOString();
    const eventId = `evt_${sha256Hex(`${job.jobId}:${job.status}:${eventTime}`).slice(0, 24)}`;
    const event: PdfExportCloudEvent = {
      specversion: "1.0",
      id: eventId,
      source: PDF_EXPORT_ROUTE,
      type: PDF_EXPORT_EVENT_TYPE,
      subject: job.jobId,
      time: eventTime,
      datacontenttype: "application/json",
      data: {
        entity: PDF_EXPORT_ENTITY,
        contract: PDF_EXPORT_CONTRACT,
        owner: PDF_EXPORT_OWNER,
        jobId: job.jobId,
        tenantId: job.tenantId,
        actorId: job.actorId,
        templateId: job.templateId,
        status: job.status,
        degraded: job.degraded,
        fallbackReason: job.fallbackReason,
        contentDigest: job.contentDigest,
        jobFingerprint: job.jobFingerprint,
        pageSize: job.pageSize,
        pdfACompliant: job.pdfACompliant,
        durationMs: job.durationMs,
      },
    };
    emittedEvents.push(event);
    if (options.onEvent !== undefined) {
      options.onEvent(event);
    }
    return event;
  };

  const createExportJob = async (
    rawPayload: unknown,
    actor: RebacActorContext
  ): Promise<AdapterResult<ExportSuccessBody | ExportErrorBody>> => {
    const startedAt = performance.now();
    const validation = validatePdfExportRequest(rawPayload);

    if (!validation.ok) {
      return {
        status: 400,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: validation.code,
          message: "OWN-01 contracts.pdf.render.http.v1 validation failed",
          issues: validation.issues,
        },
      };
    }

    const payload = validation.data;

    if (!authorizer(actor, payload.tenantId)) {
      return {
        status: 403,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: "TENANT_ACCESS_DENIED",
          message: `Actor ${actor.actorId} is not authorized to access tenant ${payload.tenantId}`,
        },
      };
    }

    const serialized = serializeTemplateToDeterministicHtml(payload);
    const idempotencyCompositeKey = `${payload.tenantId}::${payload.idempotencyKey}`;
    const existingEntry = idempotencyIndex.get(idempotencyCompositeKey);

    if (existingEntry !== undefined) {
      if (existingEntry.jobFingerprint !== serialized.jobFingerprint) {
        return {
          status: 409,
          headers: { "x-contract": PDF_EXPORT_CONTRACT },
          body: {
            ok: false,
            contract: PDF_EXPORT_CONTRACT,
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${payload.idempotencyKey}" already used with a different export payload`,
            jobId: existingEntry.jobId,
          },
        };
      }

      const existingJob = jobsById.get(existingEntry.jobId);
      if (existingJob !== undefined) {
        return {
          status: 200,
          headers: {
            "x-contract": PDF_EXPORT_CONTRACT,
            "x-idempotent-replay": "true",
          },
          body: {
            ok: true,
            contract: PDF_EXPORT_CONTRACT,
            entity: PDF_EXPORT_ENTITY,
            idempotentReplay: true,
            degraded: existingJob.degraded,
            fallbackReason: existingJob.fallbackReason,
            job: existingJob,
            printableHtml: existingJob.printableHtml,
            ast: existingJob.ast,
            event: null,
          },
        };
      }
    }

    const createdIso = now().toISOString();
    const jobId = `pdfjob_${sha256Hex(`${payload.tenantId}:${payload.idempotencyKey}:${serialized.jobFingerprint}`).slice(0, 20)}`;

    const jobRecord: DocumentExportJobRecord = {
      entity: PDF_EXPORT_ENTITY,
      jobId,
      tenantId: payload.tenantId,
      actorId: payload.actorId,
      templateId: payload.templateId,
      idempotencyKey: payload.idempotencyKey,
      status: "queued",
      pageSize: payload.pageSize,
      pdfACompliant: payload.pdfACompliant,
      contentDigest: serialized.contentDigest,
      jobFingerprint: serialized.jobFingerprint,
      degraded: false,
      fallbackReason: null,
      printableHtml: serialized.html,
      ast: serialized.ast,
      artifact: null,
      errorMessage: null,
      durationMs: 0,
      createdAt: createdIso,
      updatedAt: createdIso,
    };

    jobsById.set(jobId, jobRecord);
    idempotencyIndex.set(idempotencyCompositeKey, {
      jobId,
      jobFingerprint: serialized.jobFingerprint,
    });

    try {
      const renderOutcome = await renderer({
        jobId,
        tenantId: payload.tenantId,
        templateId: payload.templateId,
        html: serialized.html,
        ast: serialized.ast,
        pageSize: payload.pageSize,
        pdfACompliant: payload.pdfACompliant,
        contentDigest: serialized.contentDigest,
        jobFingerprint: serialized.jobFingerprint,
      });

      const elapsedMs = Number((performance.now() - startedAt).toFixed(3));
      const updatedIso = now().toISOString();

      if (!renderOutcome.available) {
        jobRecord.status = "queued";
        jobRecord.degraded = true;
        jobRecord.fallbackReason = renderOutcome.fallbackReason;
        jobRecord.durationMs = elapsedMs;
        jobRecord.updatedAt = updatedIso;

        const event = emitCloudEvent(jobRecord);

        return {
          status: 202,
          headers: {
            "x-contract": PDF_EXPORT_CONTRACT,
            "x-degraded-mode": "true",
          },
          body: {
            ok: true,
            contract: PDF_EXPORT_CONTRACT,
            entity: PDF_EXPORT_ENTITY,
            idempotentReplay: false,
            degraded: true,
            fallbackReason: renderOutcome.fallbackReason,
            job: jobRecord,
            printableHtml: serialized.html,
            ast: serialized.ast,
            event,
          },
        };
      }

      jobRecord.status = "rendered";
      jobRecord.degraded = false;
      jobRecord.fallbackReason = null;
      jobRecord.artifact = {
        engine: renderOutcome.engine,
        pdfBytesBase64: renderOutcome.pdfBytesBase64,
        pdfSha256: renderOutcome.pdfSha256,
        pageCount: renderOutcome.pageCount,
        pdfAProfile: renderOutcome.pdfAProfile,
        renderedAt: renderOutcome.renderedAt,
      };
      jobRecord.durationMs = elapsedMs;
      jobRecord.updatedAt = updatedIso;

      const event = emitCloudEvent(jobRecord);

      return {
        status: 201,
        headers: {
          "x-contract": PDF_EXPORT_CONTRACT,
          "x-content-digest": serialized.contentDigest,
        },
        body: {
          ok: true,
          contract: PDF_EXPORT_CONTRACT,
          entity: PDF_EXPORT_ENTITY,
          idempotentReplay: false,
          degraded: false,
          fallbackReason: null,
          job: jobRecord,
          printableHtml: serialized.html,
          ast: serialized.ast,
          event,
        },
      };
    } catch (error) {
      const elapsedMs = Number((performance.now() - startedAt).toFixed(3));
      const updatedIso = now().toISOString();
      const message =
        error instanceof Error ? error.message : "Unknown R01 renderer error";

      if (isRendererUnavailableError(error)) {
        jobRecord.status = "queued";
        jobRecord.degraded = true;
        jobRecord.fallbackReason = message;
        jobRecord.durationMs = elapsedMs;
        jobRecord.updatedAt = updatedIso;

        const event = emitCloudEvent(jobRecord);

        return {
          status: 202,
          headers: {
            "x-contract": PDF_EXPORT_CONTRACT,
            "x-degraded-mode": "true",
          },
          body: {
            ok: true,
            contract: PDF_EXPORT_CONTRACT,
            entity: PDF_EXPORT_ENTITY,
            idempotentReplay: false,
            degraded: true,
            fallbackReason: message,
            job: jobRecord,
            printableHtml: serialized.html,
            ast: serialized.ast,
            event,
          },
        };
      }

      jobRecord.status = "failed";
      jobRecord.errorMessage = message;
      jobRecord.durationMs = elapsedMs;
      jobRecord.updatedAt = updatedIso;

      emitCloudEvent(jobRecord);

      return {
        status: 500,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: "PDF_RENDER_FAILED",
          message,
          jobId,
        },
      };
    }
  };

  const getExportJob = (
    jobId: string,
    actor: RebacActorContext
  ): AdapterResult<JobLookupBody | ExportErrorBody> => {
    const job = jobsById.get(jobId);
    if (job === undefined) {
      return {
        status: 404,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: "JOB_NOT_FOUND",
          message: `Export job "${jobId}" not found`,
          jobId,
        },
      };
    }

    if (!authorizer(actor, job.tenantId)) {
      return {
        status: 403,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: "TENANT_ACCESS_DENIED",
          message: `Actor ${actor.actorId} cannot access job "${jobId}" belonging to another tenant`,
          jobId,
        },
      };
    }

    return {
      status: 200,
      headers: { "x-contract": PDF_EXPORT_CONTRACT },
      body: {
        ok: true,
        contract: PDF_EXPORT_CONTRACT,
        entity: PDF_EXPORT_ENTITY,
        job,
      },
    };
  };

  const listExportJobs = (
    targetTenantId: string,
    actor: RebacActorContext
  ): AdapterResult<JobListBody | ExportErrorBody> => {
    if (!authorizer(actor, targetTenantId)) {
      return {
        status: 403,
        headers: { "x-contract": PDF_EXPORT_CONTRACT },
        body: {
          ok: false,
          contract: PDF_EXPORT_CONTRACT,
          code: "TENANT_ACCESS_DENIED",
          message: `Actor ${actor.actorId} is not authorized to list jobs for tenant ${targetTenantId}`,
        },
      };
    }

    const jobs: DocumentExportJobRecord[] = [];
    for (const job of jobsById.values()) {
      if (job.tenantId === targetTenantId) {
        jobs.push(job);
      }
    }

    return {
      status: 200,
      headers: { "x-contract": PDF_EXPORT_CONTRACT },
      body: {
        ok: true,
        contract: PDF_EXPORT_CONTRACT,
        entity: PDF_EXPORT_ENTITY,
        tenantId: targetTenantId,
        jobs,
      },
    };
  };

  const handleLoader = async (request: Request): Promise<Response> => {
    const actor = extractActorFromRequest(request);
    if (actor === null) {
      return buildJsonResponse(401, {
        ok: false,
        contract: PDF_EXPORT_CONTRACT,
        code: "UNAUTHORIZED",
        message: "Missing required x-tenant-id or x-actor-id header",
      } satisfies ExportErrorBody);
    }

    const url = new URL(request.url);
    const jobId = url.searchParams.get("jobId");
    if (jobId !== null && jobId.trim().length > 0) {
      const result = getExportJob(jobId.trim(), actor);
      return buildJsonResponse(result.status, result.body, result.headers);
    }

    const requestedTenantId =
      url.searchParams.get("tenantId")?.trim() || actor.tenantId;
    const result = listExportJobs(requestedTenantId, actor);
    return buildJsonResponse(result.status, result.body, result.headers);
  };

  const handleAction = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return buildJsonResponse(405, {
        ok: false,
        contract: PDF_EXPORT_CONTRACT,
        code: "METHOD_NOT_ALLOWED",
        message: `Method ${request.method} is not allowed; use POST`,
      } satisfies ExportErrorBody);
    }

    const actor = extractActorFromRequest(request);
    if (actor === null) {
      return buildJsonResponse(401, {
        ok: false,
        contract: PDF_EXPORT_CONTRACT,
        code: "UNAUTHORIZED",
        message: "Missing required x-tenant-id or x-actor-id header",
      } satisfies ExportErrorBody);
    }

    let rawPayload: unknown;
    try {
      rawPayload = await request.json();
    } catch {
      return buildJsonResponse(400, {
        ok: false,
        contract: PDF_EXPORT_CONTRACT,
        code: "INVALID_JSON",
        message: "Request body must be valid JSON",
      } satisfies ExportErrorBody);
    }

    const result = await createExportJob(rawPayload, actor);
    return buildJsonResponse(result.status, result.body, result.headers);
  };

  const getEmittedEvents = (): readonly PdfExportCloudEvent[] => {
    return [...emittedEvents];
  };

  const reset = (): void => {
    jobsById.clear();
    idempotencyIndex.clear();
    emittedEvents.length = 0;
  };

  return {
    createExportJob,
    getExportJob,
    listExportJobs,
    getEmittedEvents,
    handleLoader,
    handleAction,
    reset,
  };
};

export const defaultPdfExportAdapter = createPdfExportAdapter();

export const handlePdfExportLoader = async (
  request: Request
): Promise<Response> => {
  return defaultPdfExportAdapter.handleLoader(request);
};

export const handlePdfExportAction = async (
  request: Request
): Promise<Response> => {
  return defaultPdfExportAdapter.handleAction(request);
};

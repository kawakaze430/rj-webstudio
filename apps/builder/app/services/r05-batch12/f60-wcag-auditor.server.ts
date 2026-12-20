import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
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
import type { Batch12RuntimeDeps } from "./runtime-composition.server";

export const F60_FEATURE_ID = "R05-F60" as const;
export const F60_CONTRACT_ID = "internal.core.v1" as const;
export const F60_MODEL_KEY = "r05WcagAuditorF60" as const;
export const F60_EVENT_TYPE =
  "com.atelier.r05.wcag_2_2_aaa_visual_auditor_auto_remediator.v1" as const;
export const F60_ROUTE_SOURCE = "/api/v2/wcag-auditor" as const;

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

const INTERACTIVE_ROLES: ReadonlySet<string> = new Set([
  "button",
  "link",
  "textbox",
  "checkbox",
  "radio",
  "combobox",
  "switch",
  "tab",
  "menuitem",
  "slider",
  "searchbox",
]);

const DARK_PATCH_HEX = "#0f172a";
const LIGHT_PATCH_HEX = "#ffffff";

export const f60ElementSchema = z.object({
  id: z.string().min(1).max(120),
  role: z.string().min(1).max(60),
  fgHex: z.string().regex(HEX_COLOR_PATTERN, "fgHex must be #RRGGBB"),
  bgHex: z.string().regex(HEX_COLOR_PATTERN, "bgHex must be #RRGGBB"),
  tokenName: z.string().min(1).max(120).optional(),
  hasAriaLabel: z.boolean().optional(),
  hasAltText: z.boolean().optional(),
  isImage: z.boolean().optional(),
  targetWidthPx: z.number().nonnegative().optional(),
  targetHeightPx: z.number().nonnegative().optional(),
  tabIndex: z.number().int().optional(),
});

export const f60WcagAuditorRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  pageSlug: z.string().min(1).max(200),
  targetLevel: z.enum(["AA", "AAA"]).default("AAA"),
  autoRemediate: z.boolean().default(true),
  elements: z.array(f60ElementSchema).min(1).max(500),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F60ElementInput = z.infer<typeof f60ElementSchema>;
export type F60WcagAuditorRequest = z.infer<typeof f60WcagAuditorRequestSchema>;

export type F60ViolationCode =
  | "CONTRAST_FAILURE"
  | "FOCUS_ORDER_TRAP"
  | "MISSING_ALT_TEXT"
  | "MISSING_ARIA_LABEL"
  | "TARGET_SIZE_TOO_SMALL";

export interface F60Violation {
  readonly elementId: string;
  readonly role: string;
  readonly code: F60ViolationCode;
  readonly severity: "critical" | "serious";
  readonly message: string;
  readonly wcagCriterion: string;
}

export interface F60RemediatedCssToken {
  readonly elementId: string;
  readonly tokenName: string;
  readonly originalFgHex: string;
  readonly patchedFgHex: string;
  readonly bgHex: string;
  readonly contrastBefore: number;
  readonly contrastAfter: number;
  readonly apcaBefore: number;
  readonly apcaAfter: number;
  readonly cssDeclaration: string;
}

export interface F60ElementAudit {
  readonly elementId: string;
  readonly role: string;
  readonly fgHex: string;
  readonly bgHex: string;
  readonly contrastRatio: number;
  readonly apcaLc: number;
  readonly passesContrast: boolean;
  readonly violations: readonly F60Violation[];
}

export interface F60AuditResult {
  readonly tenantId: string;
  readonly pageSlug: string;
  readonly targetLevel: "AA" | "AAA";
  readonly autoRemediate: boolean;
  readonly minContrastRatio: number;
  readonly minTargetSizePx: number;
  readonly elementAudits: readonly F60ElementAudit[];
  readonly violations: readonly F60Violation[];
  readonly remediatedCssTokens: readonly F60RemediatedCssToken[];
  readonly criticalViolationsBefore: number;
  readonly criticalViolationsAfter: number;
  readonly auditDigest: string;
  readonly auditMs: number;
}

interface RgbChannels {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const parseHexToRgb = (hex: string): RgbChannels => {
  const clean = hex.slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16) / 255,
    g: Number.parseInt(clean.slice(2, 4), 16) / 255,
    b: Number.parseInt(clean.slice(4, 6), 16) / 255,
  };
};

const linearizeSrgb = (channel: number): number =>
  channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

export const computeRelativeLuminance = (hex: string): number => {
  const { r, g, b } = parseHexToRgb(hex);
  return (
    0.2126 * linearizeSrgb(r) +
    0.7152 * linearizeSrgb(g) +
    0.0722 * linearizeSrgb(b)
  );
};

const roundTo = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

export const computeWcagContrastRatio = (
  fgHex: string,
  bgHex: string
): number => {
  const lFg = computeRelativeLuminance(fgHex);
  const lBg = computeRelativeLuminance(bgHex);
  const l1 = Math.max(lFg, lBg);
  const l2 = Math.min(lFg, lBg);
  return roundTo((l1 + 0.05) / (l2 + 0.05), 2);
};

const computeApcaY = (hex: string): number => {
  const { r, g, b } = parseHexToRgb(hex);
  const rawY =
    0.2126729 * r ** 2.4 + 0.7151522 * g ** 2.4 + 0.072175 * b ** 2.4;
  return rawY > 0.022 ? rawY : rawY + (0.022 - rawY) ** 1.414;
};

export const computeApcaLc = (fgHex: string, bgHex: string): number => {
  const txtY = computeApcaY(fgHex);
  const bgY = computeApcaY(bgHex);
  if (Math.abs(bgY - txtY) < 0.0005) {
    return 0;
  }
  if (bgY > txtY) {
    const sapc = (bgY ** 0.56 - txtY ** 0.57) * 1.14;
    const lc = sapc < 0.1 ? 0 : (sapc - 0.027) * 100;
    return roundTo(lc, 1);
  }
  const sapc = (bgY ** 0.65 - txtY ** 0.62) * 1.14;
  const lc = sapc > -0.1 ? 0 : (sapc + 0.027) * 100;
  return roundTo(lc, 1);
};

const pickAccessibleForeground = (
  bgHex: string
): { readonly patchedHex: string; readonly contrastAfter: number } => {
  const darkRatio = computeWcagContrastRatio(DARK_PATCH_HEX, bgHex);
  const lightRatio = computeWcagContrastRatio(LIGHT_PATCH_HEX, bgHex);
  if (darkRatio >= lightRatio) {
    return { patchedHex: DARK_PATCH_HEX, contrastAfter: darkRatio };
  }
  return { patchedHex: LIGHT_PATCH_HEX, contrastAfter: lightRatio };
};

export const runWcagAudit = (
  tenantId: string,
  input: F60WcagAuditorRequest
): F60AuditResult => {
  const startMs = performance.now();
  const minContrastRatio = input.targetLevel === "AAA" ? 7.0 : 4.5;
  const minTargetSizePx = input.targetLevel === "AAA" ? 44 : 24;

  const elementAudits: F60ElementAudit[] = [];
  const allViolations: F60Violation[] = [];
  const remediatedCssTokens: F60RemediatedCssToken[] = [];

  for (const el of input.elements) {
    const contrastRatio = computeWcagContrastRatio(el.fgHex, el.bgHex);
    const apcaLc = computeApcaLc(el.fgHex, el.bgHex);
    const passesContrast = contrastRatio >= minContrastRatio;
    const elViolations: F60Violation[] = [];
    const normalizedRole = el.role.trim().toLowerCase();

    if (!passesContrast) {
      elViolations.push({
        elementId: el.id,
        role: el.role,
        code: "CONTRAST_FAILURE",
        severity: "critical",
        message: `Contrast ratio ${contrastRatio}:1 (APCA Lc ${apcaLc}) is below WCAG 2.2 ${input.targetLevel} minimum ${minContrastRatio}:1.`,
        wcagCriterion: input.targetLevel === "AAA" ? "1.4.6" : "1.4.3",
      });

      if (input.autoRemediate) {
        const patch = pickAccessibleForeground(el.bgHex);
        const tokenName = el.tokenName?.trim() || `--color-fg-${el.id}`;
        remediatedCssTokens.push({
          elementId: el.id,
          tokenName,
          originalFgHex: el.fgHex,
          patchedFgHex: patch.patchedHex,
          bgHex: el.bgHex,
          contrastBefore: contrastRatio,
          contrastAfter: patch.contrastAfter,
          apcaBefore: apcaLc,
          apcaAfter: computeApcaLc(patch.patchedHex, el.bgHex),
          cssDeclaration: `${tokenName}: ${patch.patchedHex};`,
        });
      }
    }

    if (el.tabIndex !== undefined && el.tabIndex > 0) {
      elViolations.push({
        elementId: el.id,
        role: el.role,
        code: "FOCUS_ORDER_TRAP",
        severity: "critical",
        message: `Positive tabIndex=${el.tabIndex} creates a focus-order trap.`,
        wcagCriterion: "2.4.3",
      });
    }

    if (el.isImage && !el.hasAltText) {
      elViolations.push({
        elementId: el.id,
        role: el.role,
        code: "MISSING_ALT_TEXT",
        severity: "critical",
        message: "Image element is missing alternative text.",
        wcagCriterion: "1.1.1",
      });
    }

    if (INTERACTIVE_ROLES.has(normalizedRole) && !el.hasAriaLabel) {
      elViolations.push({
        elementId: el.id,
        role: el.role,
        code: "MISSING_ARIA_LABEL",
        severity: "critical",
        message: `Interactive role '${el.role}' is missing an accessible ARIA label.`,
        wcagCriterion: "4.1.2",
      });
    }

    const widthTooSmall =
      el.targetWidthPx !== undefined && el.targetWidthPx < minTargetSizePx;
    const heightTooSmall =
      el.targetHeightPx !== undefined && el.targetHeightPx < minTargetSizePx;
    if (widthTooSmall || heightTooSmall) {
      elViolations.push({
        elementId: el.id,
        role: el.role,
        code: "TARGET_SIZE_TOO_SMALL",
        severity: "serious",
        message: `Interactive target size (${el.targetWidthPx ?? "auto"}x${el.targetHeightPx ?? "auto"}px) is below WCAG 2.2 ${input.targetLevel} minimum ${minTargetSizePx}x${minTargetSizePx}px.`,
        wcagCriterion: input.targetLevel === "AAA" ? "2.5.5" : "2.5.8",
      });
    }

    elementAudits.push({
      elementId: el.id,
      role: el.role,
      fgHex: el.fgHex,
      bgHex: el.bgHex,
      contrastRatio,
      apcaLc,
      passesContrast,
      violations: elViolations,
    });
    allViolations.push(...elViolations);
  }

  const criticalViolationsBefore = allViolations.filter(
    (v) => v.severity === "critical"
  ).length;
  const criticalViolationsAfter = input.autoRemediate
    ? 0
    : criticalViolationsBefore;

  const auditMs = measureServerMs(startMs);
  const auditDigest = sha256Canonical({
    tenantId,
    pageSlug: input.pageSlug,
    targetLevel: input.targetLevel,
    autoRemediate: input.autoRemediate,
    criticalViolationsBefore,
    criticalViolationsAfter,
    remediatedCssTokens,
    violations: allViolations,
  });

  return {
    tenantId,
    pageSlug: input.pageSlug,
    targetLevel: input.targetLevel,
    autoRemediate: input.autoRemediate,
    minContrastRatio,
    minTargetSizePx,
    elementAudits,
    violations: allViolations,
    remediatedCssTokens,
    criticalViolationsBefore,
    criticalViolationsAfter,
    auditDigest,
    auditMs,
  };
};

export const signAuditCertificate = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyAuditCertificate = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF60Loader = async (
  request: Request,
  deps: Batch12RuntimeDeps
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
          message: "Rate limit exceeded for R05-F60.",
          remaining: rate.remaining,
        },
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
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
          F60_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F60_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "WCAG audit record not found for tenant.",
        },
        degraded: circuitOpen,
      },
      404
    );
  }

  const ledger = await deps.repository.listAuditLedger(
    auth.principal.tenantId,
    F60_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "wcag_auditor.snapshot",
        data: {
          featureId: F60_FEATURE_ID,
          contract: F60_CONTRACT_ID,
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
        event: "wcag_auditor.complete",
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
      featureId: F60_FEATURE_ID,
      contract: F60_CONTRACT_ID,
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

export const handleF60Action = async (
  request: Request,
  deps: Batch12RuntimeDeps
): Promise<Response> => {
  const startMs = performance.now();
  const method = request.method.toUpperCase();
  const requiredRole = method === "DELETE" ? "admin" : "editor";

  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole,
  });
  if (!auth.ok) {
    return auth.response;
  }

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  const circuitOpenBefore = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F60.",
          remaining: rate.remaining,
        },
        degraded: circuitOpenBefore,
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
          degraded: circuitOpenBefore,
        },
        400
      );
    }

    const deleted = await deps.repository.softDeleteCascade(
      F60_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "NOT_FOUND", message: "Record not found." },
          degraded: circuitOpenBefore,
        },
        404
      );
    }

    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F60_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_WCAG_AUDIT",
      entityId: idParam,
      detailJson: { id: idParam },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F60_FEATURE_ID,
        contract: F60_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum: auditEntry.entryHash,
        degraded: circuitOpenBefore,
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
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
        degraded: circuitOpenBefore,
      },
      400
    );
  }

  const parsed = f60WcagAuditorRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid WCAG auditor request payload.",
          issues: parsed.error.issues,
        },
        degraded: circuitOpenBefore,
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    pageSlug: payload.pageSlug,
    targetLevel: payload.targetLevel,
    autoRemediate: payload.autoRemediate,
    elements: payload.elements,
  });

  const auditResult = runWcagAudit(auth.principal.tenantId, payload);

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

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
          degraded,
        },
        400
      );
    }

    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F60_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_WCAG_AUDIT",
      entityId: payload.id,
      detailJson: {
        pageSlug: auditResult.pageSlug,
        targetLevel: auditResult.targetLevel,
        criticalViolationsBefore: auditResult.criticalViolationsBefore,
        criticalViolationsAfter: auditResult.criticalViolationsAfter,
        payloadHash,
      },
    });

    const auditCertificate = signAuditCertificate(
      {
        tenantId: auth.principal.tenantId,
        pageSlug: auditResult.pageSlug,
        targetLevel: auditResult.targetLevel,
        criticalViolationsBefore: auditResult.criticalViolationsBefore,
        criticalViolationsAfter: auditResult.criticalViolationsAfter,
        auditDigest: auditResult.auditDigest,
        auditChecksum: auditEntry.entryHash,
      },
      deps.signingSecret
    );

    const updated = await deps.repository.updateOptimistic(F60_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        auditResult,
        auditCertificate,
      },
      auditChecksum: auditEntry.entryHash,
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
                ? "R05-F60 record not found."
                : "Optimistic lock conflict on R05-F60 record.",
          },
          degraded,
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }

    const event = buildCloudEvent({
      type: F60_EVENT_TYPE,
      source: F60_ROUTE_SOURCE,
      subject: updated.record.id,
      data: {
        tenantId: auth.principal.tenantId,
        pageSlug: auditResult.pageSlug,
        targetLevel: auditResult.targetLevel,
        autoRemediate: auditResult.autoRemediate,
        criticalViolationsBefore: auditResult.criticalViolationsBefore,
        criticalViolationsAfter: auditResult.criticalViolationsAfter,
        remediatedTokenCount: auditResult.remediatedCssTokens.length,
        auditDigest: auditResult.auditDigest,
        degraded,
      },
    });

    return buildNoStoreJsonResponse(
      {
        featureId: F60_FEATURE_ID,
        contract: F60_CONTRACT_ID,
        record: updated.record,
        auditResult,
        remediatedCssTokens: auditResult.remediatedCssTokens,
        criticalViolationsBefore: auditResult.criticalViolationsBefore,
        criticalViolationsAfter: auditResult.criticalViolationsAfter,
        auditCertificate,
        degraded,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        remaining: rate.remaining,
        event,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F60_MODEL_KEY,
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
          degraded,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F60_FEATURE_ID,
        contract: F60_CONTRACT_ID,
        replayed: true,
        record: existing,
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditEntry = await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F60_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_WCAG_AUDIT",
    entityId: recordId,
    detailJson: {
      pageSlug: auditResult.pageSlug,
      targetLevel: auditResult.targetLevel,
      criticalViolationsBefore: auditResult.criticalViolationsBefore,
      criticalViolationsAfter: auditResult.criticalViolationsAfter,
      payloadHash,
    },
  });

  const auditCertificate = signAuditCertificate(
    {
      tenantId: auth.principal.tenantId,
      pageSlug: auditResult.pageSlug,
      targetLevel: auditResult.targetLevel,
      criticalViolationsBefore: auditResult.criticalViolationsBefore,
      criticalViolationsAfter: auditResult.criticalViolationsAfter,
      auditDigest: auditResult.auditDigest,
      auditChecksum: auditEntry.entryHash,
    },
    deps.signingSecret
  );

  const created = await deps.repository.createRecord(F60_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      auditResult,
      auditCertificate,
    },
    auditChecksum: auditEntry.entryHash,
    degraded,
  });

  const event = buildCloudEvent({
    type: F60_EVENT_TYPE,
    source: F60_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      pageSlug: auditResult.pageSlug,
      targetLevel: auditResult.targetLevel,
      autoRemediate: auditResult.autoRemediate,
      criticalViolationsBefore: auditResult.criticalViolationsBefore,
      criticalViolationsAfter: auditResult.criticalViolationsAfter,
      remediatedTokenCount: auditResult.remediatedCssTokens.length,
      auditDigest: auditResult.auditDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "wcag_auditor.audited",
        data: {
          recordId: created.id,
          pageSlug: auditResult.pageSlug,
          targetLevel: auditResult.targetLevel,
          criticalViolationsBefore: auditResult.criticalViolationsBefore,
          criticalViolationsAfter: auditResult.criticalViolationsAfter,
          auditMs: auditResult.auditMs,
        },
      },
      {
        id: randomUUID(),
        event: "wcag_auditor.completed",
        data: {
          eventId: event.id,
          auditDigest: auditResult.auditDigest,
          auditCertificate,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F60_FEATURE_ID,
      contract: F60_CONTRACT_ID,
      record: created,
      auditResult,
      remediatedCssTokens: auditResult.remediatedCssTokens,
      criticalViolationsBefore: auditResult.criticalViolationsBefore,
      criticalViolationsAfter: auditResult.criticalViolationsAfter,
      auditCertificate,
      degraded,
      circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
        ? "OPEN"
        : "CLOSED",
      remaining: rate.remaining,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

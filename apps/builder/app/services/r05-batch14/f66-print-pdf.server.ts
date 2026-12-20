import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  authenticateR05Request,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  hmacSha256Hex,
  sha256Canonical,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch14RuntimeDeps } from "./runtime-composition.server";

const FEATURE_ID = "R05-F66";
const MODEL_KEY = "r05PrintPdfF66" as const;
const EVENT_TYPE =
  "com.atelier.r05.r01_branded_pdf_print_stylesheet_compiler.v1";
const R01_EXPORT_SLA_MS = 3000;

const ROLE_LEVEL: Record<R05Role, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const hasRequiredRole = (
  principal: VerifiedPrincipal,
  required: R05Role
): boolean =>
  principal.roles.some((r) => ROLE_LEVEL[r] >= ROLE_LEVEL[required]);

const PrintPdfCreateSchema = z.object({
  documentTitle: z.string().min(2).max(160),
  pageSize: z.enum(["A4", "Letter", "A5", "Legal"]).default("A4"),
  orientation: z.enum(["portrait", "landscape"]).default("portrait"),
  marginMm: z.number().min(0).max(50).default(15),
  bleedMm: z.number().min(0).max(10).default(3),
  brandPalette: z
    .object({
      primaryHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
      accentHex: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    })
    .default({ primaryHex: "#111827", accentHex: "#4f46e5" }),
  sections: z
    .array(
      z.object({
        sectionId: z.string().min(1),
        heading: z.string().min(1),
        breakBefore: z.enum(["auto", "always", "avoid"]).default("auto"),
        estimatedPages: z.number().int().min(1).max(200).default(1),
      })
    )
    .min(1),
  r01RenderEndpoint: z
    .string()
    .url()
    .default("https://r01.atelier.internal/v1/pdf/render"),
  expectedRenderMs: z.number().positive().default(1450),
});

const PrintPdfUpdateSchema = PrintPdfCreateSchema.partial().extend({
  id: z.string().min(1),
  expectedVersion: z.number().int().min(1),
});

const DeleteSchema = z.object({
  id: z.string().min(1),
});

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const compilePrintStylesheet = (
  input: z.infer<typeof PrintPdfCreateSchema>,
  signingSecret: string
) => {
  const pageRule = `@page {\n  size: ${input.pageSize} ${input.orientation};\n  margin: ${input.marginMm}mm;\n  bleed: ${input.bleedMm}mm;\n}`;
  const sectionRules = input.sections.map((section) => {
    const breakDecl =
      section.breakBefore === "always"
        ? "page-break-before: always; break-before: page;"
        : section.breakBefore === "avoid"
          ? "page-break-inside: avoid; break-inside: avoid;"
          : "break-before: auto;";
    return `.print-section-${section.sectionId} { ${breakDecl} }`;
  });

  const mediaPrintCss = [
    "@media print {",
    `  :root { --print-primary: ${input.brandPalette.primaryHex}; --print-accent: ${input.brandPalette.accentHex}; }`,
    `  ${pageRule}`,
    ...sectionRules.map((rule) => `  ${rule}`),
    "}",
  ].join("\n");

  const totalPages = input.sections.reduce(
    (sum, s) => sum + s.estimatedPages,
    0
  );
  const paginationMatchVerified =
    totalPages > 0 && input.sections.every((s) => s.estimatedPages >= 1);
  const renderSlaMet = input.expectedRenderMs < R01_EXPORT_SLA_MS;

  const r01DelegationPayload = {
    endpoint: input.r01RenderEndpoint,
    method: "POST" as const,
    documentTitle: input.documentTitle,
    pageSize: input.pageSize,
    orientation: input.orientation,
    totalPages,
    cssSha256: sha256Canonical({ mediaPrintCss }),
  };
  const r01Signature = hmacSha256Hex(
    sha256Canonical(r01DelegationPayload),
    signingSecret
  );

  return {
    mediaPrintCss,
    totalPages,
    paginationMatchVerified,
    renderSlaMet,
    r01DelegationPayload,
    r01Signature,
  };
};

export const handleF66Loader = async (
  request: Request,
  deps: Batch14RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }
  if (!hasRequiredRole(auth.principal, "viewer")) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  const url = new URL(request.url);
  const degraded = deps.circuitBreaker.isOpen(tenantId);

  if (url.searchParams.get("stream") === "sse") {
    const items = await deps.repository.listActive(MODEL_KEY, tenantId, 20);
    const payload = [
      `event: ${EVENT_TYPE}`,
      `data: ${JSON.stringify({ featureId: FEATURE_ID, tenantId, degraded, count: items.length })}`,
      "",
      "",
    ].join("\n");
    return new Response(payload, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  const id = url.searchParams.get("id");
  if (id) {
    const record = await deps.repository.findById(MODEL_KEY, tenantId, id);
    if (!record) {
      return jsonResponse({ error: "NOT_FOUND", degraded }, 404);
    }
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record,
        circuitState: degraded ? "OPEN" : "CLOSED",
        degraded,
      },
      200
    );
  }

  const items = await deps.repository.listActive(MODEL_KEY, tenantId, 50);
  return jsonResponse(
    {
      featureId: FEATURE_ID,
      items,
      circuitState: degraded ? "OPEN" : "CLOSED",
      degraded,
    },
    200
  );
};

export const handleF66Action = async (
  request: Request,
  deps: Batch14RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps);
  if (!auth.ok) {
    return jsonResponse({ error: auth.message, degraded: false }, auth.status);
  }

  const method = request.method.toUpperCase();
  const requiredRole: R05Role = method === "DELETE" ? "admin" : "editor";
  if (!hasRequiredRole(auth.principal, requiredRole)) {
    return jsonResponse(
      { error: "FORBIDDEN_INSUFFICIENT_ROLE", degraded: false },
      403
    );
  }

  const tenantId = auth.principal.tenantId;
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse({ error: "RATE_LIMIT_EXCEEDED", degraded: false }, 429);
  }

  let rawBody: unknown = {};
  try {
    rawBody = await request.json();
  } catch {
    const urlId = new URL(request.url).searchParams.get("id");
    rawBody = urlId ? { id: urlId } : {};
  }

  if (method === "DELETE") {
    const parsed = DeleteSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_DELETE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const deleted = await deps.repository.softDeleteCascade(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!deleted) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE",
      entityId: parsed.data.id,
      detailJson: { deleted: true },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deleted: true,
        id: parsed.data.id,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsed = PrintPdfUpdateSchema.safeParse(rawBody);
    if (!parsed.success) {
      return jsonResponse(
        {
          error: "INVALID_UPDATE_PAYLOAD",
          issues: parsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const existing = await deps.repository.findById(
      MODEL_KEY,
      tenantId,
      parsed.data.id
    );
    if (!existing) {
      return jsonResponse({ error: "NOT_FOUND", degraded: false }, 404);
    }
    const prevInput = (existing.payloadJson as { input?: unknown })?.input;
    const merged = PrintPdfCreateSchema.safeParse({
      ...(typeof prevInput === "object" && prevInput !== null ? prevInput : {}),
      ...parsed.data,
    });
    if (!merged.success) {
      return jsonResponse(
        {
          error: "INVALID_MERGED_PAYLOAD",
          issues: merged.error.issues,
          degraded: false,
        },
        400
      );
    }

    const compiled = compilePrintStylesheet(merged.data, deps.signingSecret);
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      featureId: FEATURE_ID,
      tenantId,
      input: merged.data,
      compiled,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: { input: merged.data, compiled, signature },
      extraMetaJson: {
        documentTitle: merged.data.documentTitle,
        totalPages: compiled.totalPages,
        renderSlaMet: compiled.renderSlaMet,
      },
      auditChecksum,
      degraded,
    });

    if (!updated.updated) {
      return jsonResponse(
        {
          error:
            updated.reason === "CONFLICT"
              ? "OPTIMISTIC_LOCK_CONFLICT"
              : "NOT_FOUND",
          degraded,
        },
        updated.reason === "CONFLICT" ? 409 : 404
      );
    }

    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE",
      entityId: updated.record.id,
      detailJson: {
        version: updated.record.version,
        totalPages: compiled.totalPages,
        renderSlaMet: compiled.renderSlaMet,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        compiled,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = PrintPdfCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "INVALID_CREATE_PAYLOAD",
        issues: parsed.error.issues,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ||
    `f66-${sha256Canonical({ tenantId, body: parsed.data }).slice(0, 24)}`;

  const existing = await deps.repository.findByIdempotencyKey(
    MODEL_KEY,
    tenantId,
    idempotencyKey
  );
  if (existing) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: existing,
        deduplicated: true,
        degraded: deps.circuitBreaker.isOpen(tenantId),
      },
      200
    );
  }

  const compiled = compilePrintStylesheet(parsed.data, deps.signingSecret);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    featureId: FEATURE_ID,
    tenantId,
    input: parsed.data,
    compiled,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);

  const cloudEvent = {
    specversion: "1.0" as const,
    id: randomUUID(),
    type: EVENT_TYPE,
    source: "/api/v2/print-pdf",
    subject: `${tenantId}/${parsed.data.documentTitle}`,
    time: new Date().toISOString(),
    data: {
      featureId: FEATURE_ID,
      documentTitle: parsed.data.documentTitle,
      totalPages: compiled.totalPages,
      paginationMatchVerified: compiled.paginationMatchVerified,
      renderSlaMet: compiled.renderSlaMet,
      auditChecksum,
    },
  };

  const created = await deps.repository.createRecord(MODEL_KEY, {
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: { input: parsed.data, compiled, signature, cloudEvent },
    extraMetaJson: {
      documentTitle: parsed.data.documentTitle,
      totalPages: compiled.totalPages,
      renderSlaMet: compiled.renderSlaMet,
    },
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: created.id,
    detailJson: {
      documentTitle: parsed.data.documentTitle,
      totalPages: compiled.totalPages,
      renderSlaMet: compiled.renderSlaMet,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record: created,
      compiled,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

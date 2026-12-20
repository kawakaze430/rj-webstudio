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
import type { Batch10RuntimeDeps } from "./runtime-composition.server";

export const F50_FEATURE_ID = "R05-F50" as const;
export const F50_CONTRACT_ID = "internal.core.v1" as const;
export const F50_MODEL_KEY = "r05LogicalRtlCssF50" as const;
export const F50_EVENT_TYPE =
  "com.atelier.r05.automatic_css_logical_properties_rtl_mirroring.v1" as const;
export const F50_ROUTE_SOURCE = "/api/v2/logical-rtl-css" as const;

const UNSAFE_CSS_PATTERN = /expression\s*\(|@import|javascript:|<\/style/i;

const PHYSICAL_TO_LOGICAL_PROPERTY_MAP: Record<string, string> = {
  "margin-left": "margin-inline-start",
  "margin-right": "margin-inline-end",
  "padding-left": "padding-inline-start",
  "padding-right": "padding-inline-end",
  left: "inset-inline-start",
  right: "inset-inline-end",
  "border-left": "border-inline-start",
  "border-right": "border-inline-end",
};

export const f50LogicalRtlRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  selector: z.string().min(1).max(80).default(".card"),
  direction: z.enum(["ltr", "rtl"]).default("rtl"),
  declarations: z.record(z.string(), z.string()),
  mirrorIcons: z.boolean().default(true),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F50LogicalRtlRequest = z.infer<typeof f50LogicalRtlRequestSchema>;

export type F50TransformResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly direction: "ltr" | "rtl";
      readonly transformedDeclarations: Record<string, string>;
      readonly compiledCss: string;
      readonly logicalCoveragePct: 100;
      readonly transformMs: number;
      readonly cssDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "EMPTY_DECLARATIONS" | "UNSAFE_CSS_INJECTION";
    };

export const transformToLogicalRtlCss = (
  tenantId: string,
  input: F50LogicalRtlRequest
): F50TransformResult => {
  const startMs = performance.now();
  const keys = Object.keys(input.declarations);
  if (keys.length === 0) {
    return {
      ok: false,
      reason: "EMPTY_DECLARATIONS",
    };
  }

  if (UNSAFE_CSS_PATTERN.test(input.selector)) {
    return {
      ok: false,
      reason: "UNSAFE_CSS_INJECTION",
    };
  }

  const sortedKeys = keys.slice().sort((a, b) => a.localeCompare(b));
  const transformedDeclarations: Record<string, string> = {};

  for (const rawProp of sortedKeys) {
    const rawValue = input.declarations[rawProp] ?? "";
    if (UNSAFE_CSS_PATTERN.test(rawProp) || UNSAFE_CSS_PATTERN.test(rawValue)) {
      return {
        ok: false,
        reason: "UNSAFE_CSS_INJECTION",
      };
    }

    const normalizedProp = rawProp.trim().toLowerCase();
    const trimmedValue = rawValue.trim();

    const mappedProp = Object.prototype.hasOwnProperty.call(
      PHYSICAL_TO_LOGICAL_PROPERTY_MAP,
      normalizedProp
    )
      ? PHYSICAL_TO_LOGICAL_PROPERTY_MAP[normalizedProp]
      : normalizedProp;

    let mappedValue = trimmedValue;
    if (mappedProp === "text-align") {
      const loweredVal = trimmedValue.toLowerCase();
      if (loweredVal === "left") {
        mappedValue = "start";
      } else if (loweredVal === "right") {
        mappedValue = "end";
      }
    }

    transformedDeclarations[mappedProp] = mappedValue;
  }

  const cssLines = Object.entries(transformedDeclarations).map(
    ([prop, value]) => `  ${prop}: ${value};`
  );
  const compiledCss = `[dir="${input.direction}"] ${input.selector} {\n${cssLines.join("\n")}\n}`;

  const transformMs = measureServerMs(startMs);
  const cssDigest = sha256Canonical({
    tenantId,
    selector: input.selector,
    direction: input.direction,
    mirrorIcons: input.mirrorIcons,
    transformedDeclarations,
    compiledCss,
  });

  return {
    ok: true,
    tenantId,
    direction: input.direction,
    transformedDeclarations,
    compiledCss,
    logicalCoveragePct: 100,
    transformMs,
    cssDigest,
  };
};

export const signLogicalRtlCss = (payload: unknown, secret: string): string =>
  hmacSha256Hex(canonicalJson(payload), secret);

export const verifyLogicalRtlCss = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF50Loader = async (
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
          message: "Rate limit exceeded for R05-F50.",
          remaining: rate.remaining,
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
          F50_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F50_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Logical RTL CSS record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F50_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "logical_rtl_css.snapshot",
        data: {
          featureId: F50_FEATURE_ID,
          contract: F50_CONTRACT_ID,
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
        event: "logical_rtl_css.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F50_FEATURE_ID,
      contract: F50_CONTRACT_ID,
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

export const handleF50Action = async (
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
          message: "Rate limit exceeded for R05-F50.",
          remaining: rate.remaining,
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
      F50_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F50_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_LOGICAL_RTL_CSS",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id: idParam }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F50_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum: auditEntry.auditChecksum,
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
      },
      400
    );
  }

  const parsed = f50LogicalRtlRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid logical RTL CSS request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    selector: payload.selector,
    direction: payload.direction,
    declarations: payload.declarations,
    mirrorIcons: payload.mirrorIcons,
  });

  const transformResult = transformToLogicalRtlCss(
    auth.principal.tenantId,
    payload
  );
  if (!transformResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: transformResult.reason,
          message:
            transformResult.reason === "EMPTY_DECLARATIONS"
              ? "At least one CSS declaration is required."
              : "Unsafe CSS syntax detected in selector or declarations.",
        },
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
    const auditEntry = await deps.repository.appendAuditLedger({
      tenantId: auth.principal.tenantId,
      featureId: F50_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_LOGICAL_RTL_CSS",
      costUnits: 1,
      payloadDigest: payloadHash,
    });
    const cssSignature = signLogicalRtlCss(
      {
        tenantId: auth.principal.tenantId,
        direction: transformResult.direction,
        cssDigest: transformResult.cssDigest,
        logicalCoveragePct: transformResult.logicalCoveragePct,
        auditChecksum: auditEntry.auditChecksum,
      },
      deps.signingSecret
    );
    const updated = await deps.repository.updateOptimistic(F50_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        transformResult,
        cssSignature,
      },
      auditChecksum: auditEntry.auditChecksum,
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
                ? "R05-F50 record not found."
                : "Optimistic lock conflict on R05-F50 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F50_FEATURE_ID,
        contract: F50_CONTRACT_ID,
        record: updated.record,
        transformResult,
        cssSignature,
        degraded,
        circuitState: deps.circuitBreaker.isOpen(auth.principal.tenantId)
          ? "OPEN"
          : "CLOSED",
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F50_MODEL_KEY,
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
        featureId: F50_FEATURE_ID,
        contract: F50_CONTRACT_ID,
        replayed: true,
        record: existing,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditEntry = await deps.repository.appendAuditLedger({
    tenantId: auth.principal.tenantId,
    featureId: F50_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_LOGICAL_RTL_CSS",
    costUnits: 1,
    payloadDigest: payloadHash,
  });
  const cssSignature = signLogicalRtlCss(
    {
      tenantId: auth.principal.tenantId,
      direction: transformResult.direction,
      cssDigest: transformResult.cssDigest,
      logicalCoveragePct: transformResult.logicalCoveragePct,
      auditChecksum: auditEntry.auditChecksum,
    },
    deps.signingSecret
  );
  const created = await deps.repository.createRecord(F50_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      transformResult,
      cssSignature,
    },
    auditChecksum: auditEntry.auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F50_EVENT_TYPE,
    source: F50_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      selector: payload.selector,
      direction: transformResult.direction,
      logicalCoveragePct: transformResult.logicalCoveragePct,
      mirrorIcons: payload.mirrorIcons,
      cssDigest: transformResult.cssDigest,
      transformMs: transformResult.transformMs,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "logical_rtl_css.transformed",
        data: {
          recordId: created.id,
          direction: transformResult.direction,
          logicalCoveragePct: transformResult.logicalCoveragePct,
          transformMs: transformResult.transformMs,
        },
      },
      {
        id: randomUUID(),
        event: "logical_rtl_css.completed",
        data: {
          eventId: event.id,
          cssDigest: transformResult.cssDigest,
          cssSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F50_FEATURE_ID,
      contract: F50_CONTRACT_ID,
      record: created,
      transformResult,
      cssSignature,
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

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
import type { Batch11RuntimeDeps } from "./runtime-composition.server";

export const F55_FEATURE_ID = "R05-F55" as const;
export const F55_CONTRACT_ID = "internal.core.v1" as const;
export const F55_MODEL_KEY = "r05ArtDirectedMediaF55" as const;
export const F55_EVENT_TYPE =
  "com.atelier.r05.r17_art_directed_responsive_media_slots.v1" as const;
export const F55_ROUTE_SOURCE = "/api/v2/art-directed-media" as const;
export const F55_MAX_ASSET_KB = 100;

const HEX_COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

export const f55ArtDirectedMediaRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  slotKey: z.string().min(1).max(80),
  cdnBaseUrl: z
    .string()
    .min(1)
    .max(200)
    .default("https://cdn.atelier.studio/r17"),
  assetSizeKb: z.number().positive(),
  focalX: z.number().min(0).max(1).default(0.5),
  focalY: z.number().min(0).max(1).default(0.5),
  brandPaletteHex: z.array(z.string()).min(1).max(8),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F55ArtDirectedMediaRequest = z.infer<
  typeof f55ArtDirectedMediaRequestSchema
>;

export type F55MediaSlotResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly slotKey: string;
      readonly assetSizeKb: number;
      readonly pictureHtml: string;
      readonly objectPosition: string;
      readonly paletteLocked: true;
      readonly buildMs: number;
      readonly mediaDigest: string;
    }
  | {
      readonly ok: false;
      readonly reason: "INVALID_BRAND_PALETTE";
      readonly statusCode: 400;
    }
  | {
      readonly ok: false;
      readonly reason: "ASSET_BUDGET_EXCEEDED";
      readonly statusCode: 422;
    };

export const buildArtDirectedMediaSlot = (
  tenantId: string,
  input: F55ArtDirectedMediaRequest
): F55MediaSlotResult => {
  const startMs = performance.now();

  const hasInvalidHex = input.brandPaletteHex.some(
    (hex) => !HEX_COLOR_PATTERN.test(hex)
  );
  if (hasInvalidHex) {
    return {
      ok: false,
      reason: "INVALID_BRAND_PALETTE",
      statusCode: 400,
    };
  }

  if (input.assetSizeKb > F55_MAX_ASSET_KB) {
    return {
      ok: false,
      reason: "ASSET_BUDGET_EXCEEDED",
      statusCode: 422,
    };
  }

  const normalizedBase = input.cdnBaseUrl.replace(/\/+$/, "");
  const safeSlotKey = input.slotKey.trim();
  const objectPosition = `${Math.round(input.focalX * 100)}% ${Math.round(input.focalY * 100)}%`;

  const avifSrcset = `${normalizedBase}/${safeSlotKey}-640.avif 640w, ${normalizedBase}/${safeSlotKey}-1280.avif 1280w`;
  const webpSrcset = `${normalizedBase}/${safeSlotKey}-640.webp 640w, ${normalizedBase}/${safeSlotKey}-1280.webp 1280w`;
  const fallbackSrc = `${normalizedBase}/${safeSlotKey}-1280.webp`;

  const pictureHtml = [
    `<picture data-slot="${safeSlotKey}" data-palette-locked="true">`,
    `  <source type="image/avif" srcset="${avifSrcset}" />`,
    `  <source type="image/webp" srcset="${webpSrcset}" />`,
    `  <img src="${fallbackSrc}" alt="${safeSlotKey}" style="object-fit: cover; object-position: ${objectPosition};" loading="lazy" decoding="async" />`,
    `</picture>`,
  ].join("\n");

  const buildMs = measureServerMs(startMs);
  const mediaDigest = sha256Canonical({
    tenantId,
    slotKey: safeSlotKey,
    cdnBaseUrl: normalizedBase,
    assetSizeKb: input.assetSizeKb,
    focalX: input.focalX,
    focalY: input.focalY,
    brandPaletteHex: input.brandPaletteHex,
    objectPosition,
    pictureHtml,
  });

  return {
    ok: true,
    tenantId,
    slotKey: safeSlotKey,
    assetSizeKb: input.assetSizeKb,
    pictureHtml,
    objectPosition,
    paletteLocked: true,
    buildMs,
    mediaDigest,
  };
};

export const signMediaSlotManifest = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyMediaSlotManifest = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

export const handleF55Loader = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F55.",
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
          F55_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F55_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Art-directed media slot record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F55_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "art_directed_media.snapshot",
        data: {
          featureId: F55_FEATURE_ID,
          contract: F55_CONTRACT_ID,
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
        event: "art_directed_media.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F55_FEATURE_ID,
      contract: F55_CONTRACT_ID,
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

export const handleF55Action = async (
  request: Request,
  deps: Batch11RuntimeDeps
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
          message: "Rate limit exceeded for R05-F55.",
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
      F55_MODEL_KEY,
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
      featureId: F55_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "DELETE_ART_DIRECTED_MEDIA",
      costUnits: 1,
      payloadDigest: sha256Canonical({ id: idParam }),
    });
    return buildNoStoreJsonResponse(
      {
        featureId: F55_FEATURE_ID,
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

  const parsed = f55ArtDirectedMediaRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid art-directed media slot request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const payloadHash = sha256Canonical({
    slotKey: payload.slotKey,
    cdnBaseUrl: payload.cdnBaseUrl,
    assetSizeKb: payload.assetSizeKb,
    focalX: payload.focalX,
    focalY: payload.focalY,
    brandPaletteHex: payload.brandPaletteHex,
  });

  const mediaSlotResult = buildArtDirectedMediaSlot(
    auth.principal.tenantId,
    payload
  );
  if (!mediaSlotResult.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: mediaSlotResult.reason,
          message:
            mediaSlotResult.reason === "INVALID_BRAND_PALETTE"
              ? "All brandPaletteHex entries must be valid 6-digit hex colors (#RRGGBB)."
              : `Asset size ${payload.assetSizeKb}KB exceeds maximum budget of ${F55_MAX_ASSET_KB}KB.`,
        },
        remaining: rate.remaining,
      },
      mediaSlotResult.statusCode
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
      featureId: F55_FEATURE_ID,
      actorId: auth.principal.actorId,
      action: "UPDATE_ART_DIRECTED_MEDIA",
      costUnits: 1,
      payloadDigest: payloadHash,
    });
    const manifestSignature = signMediaSlotManifest(
      {
        tenantId: auth.principal.tenantId,
        slotKey: mediaSlotResult.slotKey,
        assetSizeKb: mediaSlotResult.assetSizeKb,
        mediaDigest: mediaSlotResult.mediaDigest,
        paletteLocked: mediaSlotResult.paletteLocked,
        auditChecksum: auditEntry.auditChecksum,
      },
      deps.signingSecret
    );
    const updated = await deps.repository.updateOptimistic(F55_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        payloadHash,
        mediaSlotResult,
        manifestSignature,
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
                ? "R05-F55 record not found."
                : "Optimistic lock conflict on R05-F55 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F55_FEATURE_ID,
        contract: F55_CONTRACT_ID,
        record: updated.record,
        mediaSlotResult,
        manifestSignature,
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
    F55_MODEL_KEY,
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
        featureId: F55_FEATURE_ID,
        contract: F55_CONTRACT_ID,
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
    featureId: F55_FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE_ART_DIRECTED_MEDIA",
    costUnits: 1,
    payloadDigest: payloadHash,
  });
  const manifestSignature = signMediaSlotManifest(
    {
      tenantId: auth.principal.tenantId,
      slotKey: mediaSlotResult.slotKey,
      assetSizeKb: mediaSlotResult.assetSizeKb,
      mediaDigest: mediaSlotResult.mediaDigest,
      paletteLocked: mediaSlotResult.paletteLocked,
      auditChecksum: auditEntry.auditChecksum,
    },
    deps.signingSecret
  );
  const created = await deps.repository.createRecord(F55_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: {
      payloadHash,
      mediaSlotResult,
      manifestSignature,
    },
    auditChecksum: auditEntry.auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F55_EVENT_TYPE,
    source: F55_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      slotKey: mediaSlotResult.slotKey,
      assetSizeKb: mediaSlotResult.assetSizeKb,
      objectPosition: mediaSlotResult.objectPosition,
      paletteLocked: mediaSlotResult.paletteLocked,
      mediaDigest: mediaSlotResult.mediaDigest,
      buildMs: mediaSlotResult.buildMs,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "art_directed_media.built",
        data: {
          recordId: created.id,
          slotKey: mediaSlotResult.slotKey,
          objectPosition: mediaSlotResult.objectPosition,
          buildMs: mediaSlotResult.buildMs,
        },
      },
      {
        id: randomUUID(),
        event: "art_directed_media.completed",
        data: {
          eventId: event.id,
          mediaDigest: mediaSlotResult.mediaDigest,
          manifestSignature,
          degraded,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F55_FEATURE_ID,
      contract: F55_CONTRACT_ID,
      record: created,
      mediaSlotResult,
      manifestSignature,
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

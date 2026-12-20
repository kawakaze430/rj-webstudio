import { createHash, randomUUID } from "node:crypto";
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

const FEATURE_ID = "R05-F68" as const;
const MODEL_KEY = "r05SovereignExportF68" as const;
const EVENT_TYPE =
  "com.atelier.r05.sovereign_air_gapped_zero_runtime_static_exporter.v1";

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

const AssetFileSchema = z.object({
  path: z.string().min(1),
  mimeType: z.enum([
    "text/html",
    "text/css",
    "image/svg+xml",
    "font/woff2",
    "application/json",
  ]),
  content: z.string().min(1),
});

const SovereignExportCreateSchema = z.object({
  bundleName: z.string().min(2).max(120),
  targetEnvironment: z
    .enum(["s3", "nginx", "gov-intranet", "air-gapped-cdn"])
    .default("gov-intranet"),
  files: z.array(AssetFileSchema).min(1),
  localFontSubsets: z.array(z.string()).default([]),
  strictAirGap: z.boolean().default(true),
});

const SovereignExportUpdateSchema =
  SovereignExportCreateSchema.partial().extend({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
  });

const DeleteSchema = z.object({
  id: z.string().min(1),
});

type SovereignExportInput = z.infer<typeof SovereignExportCreateSchema>;

const EXTERNAL_URL_PATTERN =
  /(?:src|href)\s*=\s*["']?((?:https?:\/\/|\/\/cdn\.)[^"'\s>)]+)|url\(\s*["']?((?:https?:\/\/|\/\/cdn\.)[^"'\s)]+)/gi;

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const scanExternalUrls = (
  files: SovereignExportInput["files"]
): readonly string[] => {
  const found = new Set<string>();
  for (const file of files) {
    EXTERNAL_URL_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = EXTERNAL_URL_PATTERN.exec(file.content);
    while (match !== null) {
      const candidate = match[1] ?? match[2];
      if (candidate) {
        found.add(candidate);
      }
      match = EXTERNAL_URL_PATTERN.exec(file.content);
    }
  }
  return Array.from(found);
};

const computeSriHash = (content: string): string => {
  const digest = createHash("sha384").update(content).digest("base64");
  return `sha384-${digest}`;
};

const buildExportArtifacts = (
  input: SovereignExportInput,
  externalUrls: readonly string[]
) => {
  const assetManifest = input.files.map((file) => {
    const sri = computeSriHash(file.content);
    const sha384 = createHash("sha384").update(file.content).digest("hex");
    return {
      path: file.path,
      mimeType: file.mimeType,
      byteLength: Buffer.byteLength(file.content, "utf8"),
      sri,
      sha384,
    };
  });

  const sbom = {
    bomFormat: "CycloneDX" as const,
    specVersion: "1.5" as const,
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      component: {
        type: "application" as const,
        name: input.bundleName,
      },
      properties: [
        { name: "targetEnvironment", value: input.targetEnvironment },
        { name: "strictAirGap", value: String(input.strictAirGap) },
      ],
    },
    localFontSubsets: input.localFontSubsets,
    components: assetManifest.map((asset) => ({
      type: "file" as const,
      name: asset.path,
      mimeType: asset.mimeType,
      sri: asset.sri,
      sha384: asset.sha384,
      hashes: [
        {
          alg: "SHA-384" as const,
          content: asset.sha384,
        },
      ],
    })),
  };

  return {
    assetManifest,
    sbom,
    externalRequestCount: externalUrls.length,
    externalUrls,
    zeroRuntimeVerified: externalUrls.length === 0,
    totalBytes: assetManifest.reduce((sum, item) => sum + item.byteLength, 0),
  };
};

export const handleF68Loader = async (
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

export const handleF68Action = async (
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
    const parsed = SovereignExportUpdateSchema.safeParse(rawBody);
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
    const mergedRaw = {
      ...(existing.payloadJson as Record<string, unknown>),
      ...parsed.data,
    };
    const mergedParsed = SovereignExportCreateSchema.safeParse(mergedRaw);
    if (!mergedParsed.success) {
      return jsonResponse(
        {
          error: "VALIDATION_ERROR",
          issues: mergedParsed.error.issues,
          degraded: false,
        },
        400
      );
    }
    const externalUrls = scanExternalUrls(mergedParsed.data.files);
    if (mergedParsed.data.strictAirGap && externalUrls.length > 0) {
      return jsonResponse(
        {
          error: "AIR_GAP_EXTERNAL_URL_DETECTED",
          externalUrls,
          degraded: false,
        },
        400
      );
    }
    const artifacts = buildExportArtifacts(mergedParsed.data, externalUrls);
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      payload: mergedParsed.data,
      sbom: artifacts.sbom,
      assetManifest: artifacts.assetManifest,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
    const extraMetaJson = { ...artifacts, signature };
    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: mergedParsed.data,
      extraMetaJson,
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
        externalRequestCount: artifacts.externalRequestCount,
        degraded,
      },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        sbom: artifacts.sbom,
        assetManifest: artifacts.assetManifest,
        externalRequestCount: artifacts.externalRequestCount,
        auditChecksum,
        signature,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = SovereignExportCreateSchema.safeParse(rawBody);
  if (!parsed.success) {
    return jsonResponse(
      {
        error: "VALIDATION_ERROR",
        issues: parsed.error.issues,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f68-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

  const existingIdem = await deps.repository.findByIdempotencyKey(
    MODEL_KEY,
    tenantId,
    idempotencyKey
  );
  if (existingIdem) {
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        deduplicated: true,
        record: existingIdem,
        degraded: existingIdem.degraded,
      },
      200
    );
  }

  const externalUrls = scanExternalUrls(parsed.data.files);
  if (parsed.data.strictAirGap && externalUrls.length > 0) {
    return jsonResponse(
      {
        error: "AIR_GAP_EXTERNAL_URL_DETECTED",
        externalUrls,
        degraded: false,
      },
      400
    );
  }

  const artifacts = buildExportArtifacts(parsed.data, externalUrls);
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    payload: parsed.data,
    sbom: artifacts.sbom,
    assetManifest: artifacts.assetManifest,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/sovereign-export",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      bundleName: parsed.data.bundleName,
      targetEnvironment: parsed.data.targetEnvironment,
      strictAirGap: parsed.data.strictAirGap,
      externalRequestCount: artifacts.externalRequestCount,
      fileCount: artifacts.assetManifest.length,
      sbomSerialNumber: artifacts.sbom.serialNumber,
    },
  };

  const extraMetaJson = { ...artifacts, signature, cloudEvent };
  const record = await deps.repository.createRecord(MODEL_KEY, {
    id: randomUUID(),
    tenantId,
    idempotencyKey,
    status: "ACTIVE",
    payloadJson: parsed.data,
    extraMetaJson,
    auditChecksum,
    degraded,
  });

  await deps.repository.appendAuditLedger({
    tenantId,
    featureId: FEATURE_ID,
    actorId: auth.principal.actorId,
    action: "CREATE",
    entityId: record.id,
    detailJson: {
      bundleName: parsed.data.bundleName,
      targetEnvironment: parsed.data.targetEnvironment,
      externalRequestCount: artifacts.externalRequestCount,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      sbom: artifacts.sbom,
      assetManifest: artifacts.assetManifest,
      externalRequestCount: artifacts.externalRequestCount,
      zeroRuntimeVerified: artifacts.zeroRuntimeVerified,
      auditChecksum,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

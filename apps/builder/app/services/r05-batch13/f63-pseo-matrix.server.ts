import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  authenticateR05Request,
  type R05Role,
  type VerifiedPrincipal,
} from "../r05-auth-guard.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  hmacSha256Hex,
  sha256Canonical,
  type CloudEventEnvelope,
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch13RuntimeDeps } from "./runtime-composition.server";
import type { Batch13StateRecord } from "./prisma-repositories.server";

const readPayload = (record: Batch13StateRecord): PseoMatrixRecord =>
  record.payloadJson as unknown as PseoMatrixRecord;

const MODEL_KEY = "r05PseoMatrixF63" as const;
const FEATURE_ID = "R05-F63" as const;
const EVENT_TYPE =
  "com.atelier.r05.programmatic_seo_pseo_scale_matrix_publisher.v1" as const;
const EVENT_SOURCE = "/api/v2/pseo-matrix" as const;
const EDGE_TTFB_SLA_MS = 50;
const MAX_MANIFEST_ENTRIES = 100;

const ROLE_LEVEL: Readonly<Record<R05Role, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const hasRequiredRole = (
  principal: VerifiedPrincipal,
  requiredRole: R05Role
): boolean => {
  const minLevel = ROLE_LEVEL[requiredRole];
  return principal.roles.some((role) => ROLE_LEVEL[role] >= minLevel);
};

export interface PseoMatrixRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly version: number;
  readonly idempotencyKey?: string | null;
  readonly deletedAt?: Date | string | null;
  readonly matrixName: string;
  readonly baseUrl: string;
  readonly routeTemplate: string;
  readonly dimensions: Readonly<Record<string, readonly string[]>>;
  readonly chunkSize: number;
  readonly expectedEdgeTtfbMs: number;
  readonly sourceKind: "csv" | "cms" | "r24";
  readonly estimatedRoutes: number;
  readonly uniqueRoutes: number;
  readonly duplicateCount: number;
  readonly uniquenessRatio: number;
  readonly edgeTtfbSlaMet: boolean;
  readonly sitemapChunkCount: number;
  readonly sitemapChunks: readonly SitemapChunkManifest[];
  readonly digest: string;
  readonly signature: string;
  readonly cloudEvent: CloudEventEnvelope<PseoMatrixEventPayload>;
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

export interface SitemapChunkManifest {
  readonly chunkIndex: number;
  readonly r2Key: string;
  readonly sitemapUrl: string;
  readonly startOffset: number;
  readonly endOffset: number;
  readonly urlCount: number;
}

export interface PseoMatrixEventPayload {
  readonly featureId: typeof FEATURE_ID;
  readonly modelKey: typeof MODEL_KEY;
  readonly tenantId: string;
  readonly actorId: string;
  readonly matrixId: string;
  readonly matrixName: string;
  readonly sourceKind: "csv" | "cms" | "r24";
  readonly estimatedRoutes: number;
  readonly uniqueRoutes: number;
  readonly duplicateCount: number;
  readonly uniquenessRatio: number;
  readonly sitemapChunkCount: number;
  readonly edgeTtfbSlaMet: boolean;
  readonly digest: string;
  readonly signature: string;
}

export interface AuditLedgerEntryInput {
  readonly tenantId: string;
  readonly featureId: string;
  readonly actorId: string;
  readonly action: string;
  readonly entityId: string;
  readonly detailJson: string;
}

export interface AuditLedgerEntry {
  readonly id?: string;
  readonly tenantId: string;
  readonly featureId: string;
  readonly actorId: string;
  readonly action: string;
  readonly entityId: string;
  readonly detailJson: string;
  readonly createdAt?: string;
}

export interface Batch13Repository {
  readonly findById: (
    modelKey: typeof MODEL_KEY,
    tenantId: string,
    id: string
  ) => Promise<PseoMatrixRecord | null>;
  readonly findByIdempotencyKey: (
    modelKey: typeof MODEL_KEY,
    tenantId: string,
    idempotencyKey: string
  ) => Promise<PseoMatrixRecord | null>;
  readonly listActive: (
    modelKey: typeof MODEL_KEY,
    tenantId: string
  ) => Promise<readonly PseoMatrixRecord[]>;
  readonly createRecord: (
    modelKey: typeof MODEL_KEY,
    data: PseoMatrixRecord
  ) => Promise<PseoMatrixRecord>;
  readonly updateOptimistic: (
    modelKey: typeof MODEL_KEY,
    tenantId: string,
    id: string,
    expectedVersion: number,
    patch: Partial<PseoMatrixRecord>
  ) => Promise<PseoMatrixRecord | null>;
  readonly softDeleteCascade: (
    modelKey: typeof MODEL_KEY,
    tenantId: string,
    id: string,
    actorId: string
  ) => Promise<{ readonly deleted: boolean; readonly id: string }>;
  readonly appendAuditLedger: (entry: AuditLedgerEntryInput) => Promise<void>;
  readonly listAuditLedger: (
    tenantId: string,
    featureId?: string,
    limit?: number
  ) => Promise<readonly AuditLedgerEntry[]>;
}

export interface Batch13RateLimiter {
  readonly consume: (tenantId: string) => { readonly allowed: boolean };
}

export interface Batch13CircuitBreaker {
  readonly isOpen: (tenantId: string) => boolean;
}

const dimensionsSchema = z
  .record(z.string().min(1), z.array(z.string().min(1)).min(1))
  .refine((dims) => Object.keys(dims).length > 0, {
    message: "At least one dimension with non-empty values is required.",
  });

const createPseoMatrixSchema = z.object({
  matrixName: z.string().trim().min(2),
  baseUrl: z.string().trim().url(),
  routeTemplate: z
    .string()
    .trim()
    .min(3)
    .refine((val) => val.includes("{") && val.includes("}"), {
      message: "routeTemplate must contain placeholder tokens like {toolA}.",
    }),
  dimensions: dimensionsSchema,
  chunkSize: z.number().int().min(100).max(50000).default(10000),
  expectedEdgeTtfbMs: z.number().nonnegative().default(32),
  sourceKind: z.enum(["csv", "cms", "r24"]),
});

const updatePseoMatrixSchema = z.object({
  id: z.string().trim().min(1),
  expectedVersion: z.number().int().positive(),
  matrixName: z.string().trim().min(2).optional(),
  baseUrl: z.string().trim().url().optional(),
  routeTemplate: z
    .string()
    .trim()
    .min(3)
    .refine((val) => val.includes("{") && val.includes("}"), {
      message: "routeTemplate must contain placeholder tokens like {toolA}.",
    })
    .optional(),
  dimensions: dimensionsSchema.optional(),
  chunkSize: z.number().int().min(100).max(50000).optional(),
  expectedEdgeTtfbMs: z.number().nonnegative().optional(),
  sourceKind: z.enum(["csv", "cms", "r24"]).optional(),
});

const deletePseoMatrixSchema = z.object({
  id: z.string().trim().min(1),
});

interface MatrixMetrics {
  readonly estimatedRoutes: number;
  readonly uniqueRoutes: number;
  readonly duplicateCount: number;
  readonly uniquenessRatio: number;
  readonly edgeTtfbSlaMet: boolean;
  readonly sitemapChunkCount: number;
  readonly sitemapChunks: readonly SitemapChunkManifest[];
}

const jsonResponse = (
  body: Record<string, unknown>,
  status: number,
  degraded: boolean
): Response =>
  new Response(JSON.stringify({ ...body, degraded }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
  });

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "matrix";

const computeMatrixMetrics = (params: {
  readonly tenantId: string;
  readonly matrixName: string;
  readonly baseUrl: string;
  readonly dimensions: Readonly<Record<string, readonly string[]>>;
  readonly chunkSize: number;
  readonly expectedEdgeTtfbMs: number;
}): MatrixMetrics => {
  const dimEntries = Object.entries(params.dimensions);
  let estimatedRoutes = dimEntries.length > 0 ? 1 : 0;
  let uniqueRoutes = dimEntries.length > 0 ? 1 : 0;

  for (const [, rawValues] of dimEntries) {
    if (rawValues.length === 0) {
      estimatedRoutes = 0;
      uniqueRoutes = 0;
      break;
    }
    estimatedRoutes *= rawValues.length;
    const normalizedSet = new Set(
      rawValues.map((item) => item.trim().toLowerCase())
    );
    uniqueRoutes *= normalizedSet.size;
  }

  const duplicateCount = Math.max(0, estimatedRoutes - uniqueRoutes);
  const uniquenessRatio =
    estimatedRoutes > 0
      ? Number((uniqueRoutes / estimatedRoutes).toFixed(4))
      : 0;
  const edgeTtfbSlaMet = params.expectedEdgeTtfbMs < EDGE_TTFB_SLA_MS;

  const normalizedBaseUrl = params.baseUrl.replace(/\/+$/, "");
  const slug = slugify(params.matrixName);
  const sitemapChunkCount =
    estimatedRoutes > 0 ? Math.ceil(estimatedRoutes / params.chunkSize) : 0;
  const manifestLimit = Math.min(sitemapChunkCount, MAX_MANIFEST_ENTRIES);
  const sitemapChunks: SitemapChunkManifest[] = [];

  for (let i = 0; i < manifestLimit; i += 1) {
    const startOffset = i * params.chunkSize;
    const endOffset = Math.min(estimatedRoutes, startOffset + params.chunkSize);
    const chunkNumber = i + 1;
    sitemapChunks.push({
      chunkIndex: chunkNumber,
      r2Key: `pseo/${params.tenantId}/${slug}/sitemap-${chunkNumber}.xml.gz`,
      sitemapUrl: `${normalizedBaseUrl}/sitemaps/${slug}/sitemap-${chunkNumber}.xml`,
      startOffset,
      endOffset,
      urlCount: Math.max(0, endOffset - startOffset),
    });
  }

  return {
    estimatedRoutes,
    uniqueRoutes,
    duplicateCount,
    uniquenessRatio,
    edgeTtfbSlaMet,
    sitemapChunkCount,
    sitemapChunks,
  };
};

const buildSignedArtifact = (params: {
  readonly tenantId: string;
  readonly actorId: string;
  readonly matrixId: string;
  readonly matrixName: string;
  readonly baseUrl: string;
  readonly routeTemplate: string;
  readonly dimensions: Readonly<Record<string, readonly string[]>>;
  readonly chunkSize: number;
  readonly expectedEdgeTtfbMs: number;
  readonly sourceKind: "csv" | "cms" | "r24";
  readonly metrics: MatrixMetrics;
  readonly signingSecret: string;
}): {
  readonly digest: string;
  readonly signature: string;
  readonly cloudEvent: CloudEventEnvelope<PseoMatrixEventPayload>;
} => {
  const digest = sha256Canonical({
    modelKey: MODEL_KEY,
    tenantId: params.tenantId,
    matrixId: params.matrixId,
    matrixName: params.matrixName,
    baseUrl: params.baseUrl,
    routeTemplate: params.routeTemplate,
    dimensions: params.dimensions,
    chunkSize: params.chunkSize,
    expectedEdgeTtfbMs: params.expectedEdgeTtfbMs,
    sourceKind: params.sourceKind,
    estimatedRoutes: params.metrics.estimatedRoutes,
    uniqueRoutes: params.metrics.uniqueRoutes,
    duplicateCount: params.metrics.duplicateCount,
    uniquenessRatio: params.metrics.uniquenessRatio,
    sitemapChunkCount: params.metrics.sitemapChunkCount,
  });
  const signature = hmacSha256Hex(digest, params.signingSecret);
  const cloudEvent = buildCloudEvent<PseoMatrixEventPayload>({
    type: EVENT_TYPE,
    source: EVENT_SOURCE,
    subject: `${params.tenantId}/${params.matrixId}`,
    data: {
      featureId: FEATURE_ID,
      modelKey: MODEL_KEY,
      tenantId: params.tenantId,
      actorId: params.actorId,
      matrixId: params.matrixId,
      matrixName: params.matrixName,
      sourceKind: params.sourceKind,
      estimatedRoutes: params.metrics.estimatedRoutes,
      uniqueRoutes: params.metrics.uniqueRoutes,
      duplicateCount: params.metrics.duplicateCount,
      uniquenessRatio: params.metrics.uniquenessRatio,
      sitemapChunkCount: params.metrics.sitemapChunkCount,
      edgeTtfbSlaMet: params.metrics.edgeTtfbSlaMet,
      digest,
      signature,
    },
  });

  return { digest, signature, cloudEvent };
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const data: unknown = await request.json();
    return { ok: true, data };
  } catch {
    return {
      ok: false,
      response: jsonResponse(
        { error: { code: "INVALID_JSON", message: "Invalid JSON payload." } },
        400,
        false
      ),
    };
  }
};

const guardTenantHealth = (
  tenantId: string,
  deps: Batch13RuntimeDeps
): Response | null => {
  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant rate limit exceeded.",
        },
      },
      429,
      true
    );
  }
  if (deps.circuitBreaker.isOpen(tenantId)) {
    return jsonResponse(
      {
        error: {
          code: "CIRCUIT_OPEN",
          message: "Upstream publisher circuit breaker is open for tenant.",
        },
      },
      503,
      true
    );
  }
  return null;
};

export const handleF63Loader = async (
  request: Request,
  deps: Batch13RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return jsonResponse(
      { error: { code: "AUTH_ERROR", message: auth.message } },
      auth.status,
      false
    );
  }
  if (!hasRequiredRole(auth.principal, "viewer")) {
    return jsonResponse(
      { error: { code: "FORBIDDEN", message: "Viewer role is required." } },
      403,
      false
    );
  }

  const { tenantId } = auth.principal;
  const degraded = deps.circuitBreaker.isOpen(tenantId);

  if (!deps.rateLimiter.consume(tenantId).allowed) {
    return jsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Tenant rate limit exceeded.",
        },
      },
      429,
      true
    );
  }

  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  const streamMode = url.searchParams.get("stream")?.trim().toLowerCase();

  if (streamMode === "sse") {
    const records = await deps.repository.listActive(MODEL_KEY, tenantId);
    const totalRoutes = records.reduce(
      (sum, item) => sum + readPayload(item).estimatedRoutes,
      0
    );
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "snapshot",
        data: {
          featureId: FEATURE_ID,
          modelKey: MODEL_KEY,
          tenantId,
          count: records.length,
          totalEstimatedRoutes: totalRoutes,
          degraded,
        },
      },
      {
        id: randomUUID(),
        event: "complete",
        data: { status: "ready", degraded },
      },
    ]);
  }

  if (id) {
    const record = await deps.repository.findById(MODEL_KEY, tenantId, id);
    if (!record) {
      return jsonResponse(
        { error: { code: "NOT_FOUND", message: "pSEO matrix not found." } },
        404,
        degraded
      );
    }
    const audit = await deps.repository.listAuditLedger(
      tenantId,
      FEATURE_ID,
      20
    );
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        modelKey: MODEL_KEY,
        item: record,
        audit,
      },
      200,
      degraded
    );
  }

  const items = await deps.repository.listActive(MODEL_KEY, tenantId);
  return jsonResponse(
    {
      featureId: FEATURE_ID,
      modelKey: MODEL_KEY,
      items,
      count: items.length,
    },
    200,
    degraded
  );
};

export const handleF63Action = async (
  request: Request,
  deps: Batch13RuntimeDeps
): Promise<Response> => {
  const method = request.method.toUpperCase();
  const requiredRole: R05Role = method === "DELETE" ? "admin" : "editor";

  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole,
  });
  if (!auth.ok) {
    return jsonResponse(
      { error: { code: "AUTH_ERROR", message: auth.message } },
      auth.status,
      false
    );
  }
  if (!hasRequiredRole(auth.principal, requiredRole)) {
    return jsonResponse(
      {
        error: {
          code: "FORBIDDEN",
          message: `Role '${requiredRole}' or higher is required.`,
        },
      },
      403,
      false
    );
  }

  const { tenantId, actorId } = auth.principal;
  const guardResponse = guardTenantHealth(tenantId, deps);
  if (guardResponse) {
    return guardResponse;
  }

  if (method === "POST") {
    const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
    if (idempotencyKey) {
      const existing = await deps.repository.findByIdempotencyKey(
        MODEL_KEY,
        tenantId,
        idempotencyKey
      );
      if (existing) {
        return jsonResponse(
          {
            featureId: FEATURE_ID,
            modelKey: MODEL_KEY,
            item: existing,
            deduplicated: true,
            event: readPayload(existing).cloudEvent,
          },
          200,
          false
        );
      }
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validation = createPseoMatrixSchema.safeParse(parsedBody.data);
    if (!validation.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid pSEO matrix payload.",
            issues: validation.error.issues,
          },
        },
        400,
        false
      );
    }

    const input = validation.data;
    const metrics = computeMatrixMetrics({
      tenantId,
      matrixName: input.matrixName,
      baseUrl: input.baseUrl,
      dimensions: input.dimensions,
      chunkSize: input.chunkSize,
      expectedEdgeTtfbMs: input.expectedEdgeTtfbMs,
    });

    if (metrics.estimatedRoutes === 0) {
      return jsonResponse(
        {
          error: {
            code: "ZERO_ROUTE_MATRIX",
            message: "Cartesian product produced zero routes.",
          },
        },
        400,
        false
      );
    }

    const matrixId = randomUUID();
    const { digest, signature, cloudEvent } = buildSignedArtifact({
      tenantId,
      actorId,
      matrixId,
      matrixName: input.matrixName,
      baseUrl: input.baseUrl,
      routeTemplate: input.routeTemplate,
      dimensions: input.dimensions,
      chunkSize: input.chunkSize,
      expectedEdgeTtfbMs: input.expectedEdgeTtfbMs,
      sourceKind: input.sourceKind,
      metrics,
      signingSecret: deps.signingSecret,
    });

    const record: PseoMatrixRecord = {
      id: matrixId,
      tenantId,
      version: 1,
      idempotencyKey: idempotencyKey ?? null,
      deletedAt: null,
      matrixName: input.matrixName,
      baseUrl: input.baseUrl,
      routeTemplate: input.routeTemplate,
      dimensions: input.dimensions,
      chunkSize: input.chunkSize,
      expectedEdgeTtfbMs: input.expectedEdgeTtfbMs,
      sourceKind: input.sourceKind,
      estimatedRoutes: metrics.estimatedRoutes,
      uniqueRoutes: metrics.uniqueRoutes,
      duplicateCount: metrics.duplicateCount,
      uniquenessRatio: metrics.uniquenessRatio,
      edgeTtfbSlaMet: metrics.edgeTtfbSlaMet,
      sitemapChunkCount: metrics.sitemapChunkCount,
      sitemapChunks: metrics.sitemapChunks,
      digest,
      signature,
      cloudEvent,
      createdAt: cloudEvent.time,
      updatedAt: cloudEvent.time,
    };

    const created = await deps.repository.createRecord(MODEL_KEY, {
      id: matrixId,
      tenantId,
      idempotencyKey: idempotencyKey ?? `f63-${matrixId}`,
      status: "ACTIVE",
      payloadJson: record,
      extraMetaJson: {
        matrixName: record.matrixName,
        estimatedRoutes: record.estimatedRoutes,
        sitemapChunkCount: record.sitemapChunkCount,
      },
      auditChecksum: digest,
      degraded: false,
    });
    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "CREATE_PSEO_MATRIX",
      entityId: created.id,
      detailJson: {
        matrixName: record.matrixName,
        estimatedRoutes: record.estimatedRoutes,
        duplicateCount: record.duplicateCount,
        uniquenessRatio: record.uniquenessRatio,
        sitemapChunkCount: record.sitemapChunkCount,
        edgeTtfbSlaMet: record.edgeTtfbSlaMet,
        digest: record.digest,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        modelKey: MODEL_KEY,
        item: created,
        event: cloudEvent,
      },
      201,
      false
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validation = updatePseoMatrixSchema.safeParse(parsedBody.data);
    if (!validation.success) {
      return jsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid pSEO matrix update payload.",
            issues: validation.error.issues,
          },
        },
        400,
        false
      );
    }

    const input = validation.data;
    const existing = await deps.repository.findById(
      MODEL_KEY,
      tenantId,
      input.id
    );
    if (!existing) {
      return jsonResponse(
        { error: { code: "NOT_FOUND", message: "pSEO matrix not found." } },
        404,
        false
      );
    }

    const existingPayload = readPayload(existing);
    const nextMatrixName = input.matrixName ?? existingPayload.matrixName;
    const nextBaseUrl = input.baseUrl ?? existingPayload.baseUrl;
    const nextRouteTemplate =
      input.routeTemplate ?? existingPayload.routeTemplate;
    const nextDimensions = input.dimensions ?? existingPayload.dimensions;
    const nextChunkSize = input.chunkSize ?? existingPayload.chunkSize;
    const nextExpectedEdgeTtfbMs =
      input.expectedEdgeTtfbMs ?? existingPayload.expectedEdgeTtfbMs;
    const nextSourceKind = input.sourceKind ?? existingPayload.sourceKind;

    const metrics = computeMatrixMetrics({
      tenantId,
      matrixName: nextMatrixName,
      baseUrl: nextBaseUrl,
      dimensions: nextDimensions,
      chunkSize: nextChunkSize,
      expectedEdgeTtfbMs: nextExpectedEdgeTtfbMs,
    });

    if (metrics.estimatedRoutes === 0) {
      return jsonResponse(
        {
          error: {
            code: "ZERO_ROUTE_MATRIX",
            message: "Cartesian product produced zero routes.",
          },
        },
        400,
        false
      );
    }

    const { digest, signature, cloudEvent } = buildSignedArtifact({
      tenantId,
      actorId,
      matrixId: existing.id,
      matrixName: nextMatrixName,
      baseUrl: nextBaseUrl,
      routeTemplate: nextRouteTemplate,
      dimensions: nextDimensions,
      chunkSize: nextChunkSize,
      expectedEdgeTtfbMs: nextExpectedEdgeTtfbMs,
      sourceKind: nextSourceKind,
      metrics,
      signingSecret: deps.signingSecret,
    });

    const updatedPayload: PseoMatrixRecord = {
      ...existingPayload,
      version: input.expectedVersion + 1,
      matrixName: nextMatrixName,
      baseUrl: nextBaseUrl,
      routeTemplate: nextRouteTemplate,
      dimensions: nextDimensions,
      chunkSize: nextChunkSize,
      expectedEdgeTtfbMs: nextExpectedEdgeTtfbMs,
      sourceKind: nextSourceKind,
      estimatedRoutes: metrics.estimatedRoutes,
      uniqueRoutes: metrics.uniqueRoutes,
      duplicateCount: metrics.duplicateCount,
      uniquenessRatio: metrics.uniquenessRatio,
      edgeTtfbSlaMet: metrics.edgeTtfbSlaMet,
      sitemapChunkCount: metrics.sitemapChunkCount,
      sitemapChunks: metrics.sitemapChunks,
      digest,
      signature,
      cloudEvent,
      updatedAt: cloudEvent.time,
    };

    const updateResult = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: "ACTIVE",
      payloadJson: updatedPayload,
      extraMetaJson: {
        matrixName: nextMatrixName,
        estimatedRoutes: metrics.estimatedRoutes,
        sitemapChunkCount: metrics.sitemapChunkCount,
      },
      auditChecksum: digest,
      degraded: false,
    });

    if (!updateResult.updated) {
      return jsonResponse(
        {
          error: {
            code:
              updateResult.reason === "NOT_FOUND"
                ? "NOT_FOUND"
                : "VERSION_CONFLICT",
            message:
              updateResult.reason === "NOT_FOUND"
                ? "pSEO matrix not found."
                : "Optimistic locking conflict on pSEO matrix version.",
          },
        },
        updateResult.reason === "NOT_FOUND" ? 404 : 409,
        false
      );
    }

    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "UPDATE_PSEO_MATRIX",
      entityId: updateResult.record.id,
      detailJson: {
        expectedVersion: input.expectedVersion,
        newVersion: updateResult.record.version,
        estimatedRoutes: metrics.estimatedRoutes,
        digest,
      },
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        modelKey: MODEL_KEY,
        item: updateResult.record,
        event: cloudEvent,
      },
      200,
      false
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const queryId = url.searchParams.get("id")?.trim();
    let targetId = queryId ?? "";

    if (!targetId) {
      const parsedBody = await parseJsonBody(request);
      if (!parsedBody.ok) {
        return parsedBody.response;
      }
      const validation = deletePseoMatrixSchema.safeParse(parsedBody.data);
      if (!validation.success) {
        return jsonResponse(
          {
            error: {
              code: "VALIDATION_ERROR",
              message: "Matrix id is required for delete.",
              issues: validation.error.issues,
            },
          },
          400,
          false
        );
      }
      targetId = validation.data.id;
    }

    const deleted = await deps.repository.softDeleteCascade(
      MODEL_KEY,
      tenantId,
      targetId
    );
    if (!deleted) {
      return jsonResponse(
        { error: { code: "NOT_FOUND", message: "pSEO matrix not found." } },
        404,
        false
      );
    }

    await deps.repository.appendAuditLedger({
      tenantId,
      featureId: FEATURE_ID,
      actorId,
      action: "DELETE_PSEO_MATRIX",
      entityId: targetId,
      detailJson: JSON.stringify({ softDeleted: true }),
    });

    return jsonResponse(
      {
        featureId: FEATURE_ID,
        modelKey: MODEL_KEY,
        deleted: true,
        id: targetId,
      },
      200,
      false
    );
  }

  return jsonResponse(
    {
      error: {
        code: "METHOD_NOT_ALLOWED",
        message: `HTTP method '${method}' is not supported.`,
      },
    },
    405,
    false
  );
};

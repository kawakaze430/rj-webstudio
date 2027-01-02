import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { z } from "zod";
import {
  authenticateR05Request,
  buildNoStoreJsonResponse,
} from "../r05-auth-guard.server";
import type {
  AuthGuardDependencies,
  VerifiedPrincipal,
} from "../r05-auth-guard.server";
import type {
  AuditLedgerEntry,
  Batch1StateRecord,
  PrismaR05Batch1Repository,
} from "./prisma-repositories.server";
import {
  buildCloudEvent,
  createSseProgressResponse,
  measureServerMs,
  sha256Canonical,
} from "./resilience-and-crypto.server";
import type {
  CloudEventEnvelope,
  SseProgressEvent,
  TenantCircuitBreaker,
  TenantRateLimiter,
} from "./resilience-and-crypto.server";

export const F02_FEATURE_ID = "R05-F02";
export const F02_FEATURE_KEY = "r05CoreF02State" as const;
export const F02_CLOUD_EVENT_TYPE =
  "com.atelier.r05.visual_css_grid_flexbox_canvas.v1";
export const F02_CLOUD_EVENT_SOURCE = "/api/v2/visual-canvas";

const DEFAULT_MAX_NODES_PER_BATCH = 200;
const SAFE_CSS_TOKEN_REGEX = /^[a-zA-Z0-9._#(),%\s/-]{1,80}$/;

const canvasAlignSchema = z.enum([
  "start",
  "end",
  "center",
  "stretch",
  "baseline",
]);

const canvasJustifySchema = z.enum([
  "start",
  "end",
  "center",
  "stretch",
  "space-between",
  "space-around",
  "space-evenly",
]);

export const canvasNodeSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[a-zA-Z0-9_-]+$/),
  tag: z
    .enum(["div", "section", "article", "header", "footer", "aside", "main"])
    .default("div"),
  label: z.string().trim().min(1).max(120).optional(),
  colStart: z.number().int().min(1).max(24).optional(),
  colSpan: z.number().int().min(1).max(24).default(1),
  rowStart: z.number().int().min(1).max(64).optional(),
  rowSpan: z.number().int().min(1).max(64).default(1),
  flexGrow: z.number().min(0).max(24).default(0),
  flexShrink: z.number().min(0).max(24).default(1),
  flexBasis: z
    .string()
    .trim()
    .regex(SAFE_CSS_TOKEN_REGEX, "Invalid CSS flex-basis token")
    .default("auto"),
  order: z.number().int().min(-100).max(100).default(0),
  alignSelf: canvasAlignSchema.optional(),
  justifySelf: canvasAlignSchema.optional(),
  styles: z
    .record(
      z.string().trim().min(1).max(40),
      z.string().trim().regex(SAFE_CSS_TOKEN_REGEX, "Invalid CSS value token")
    )
    .optional(),
});

export const visualCanvasPayloadSchema = z.object({
  schemaVersion: z.literal(1).optional(),
  name: z.string().trim().min(1).max(160),
  layoutMode: z.enum(["grid", "flexbox"]),
  columns: z.number().int().min(1).max(24).default(12),
  rows: z.number().int().min(1).max(64).default(6),
  gapPx: z.number().int().min(0).max(256).default(16),
  flexDirection: z
    .enum(["row", "row-reverse", "column", "column-reverse"])
    .default("row"),
  flexWrap: z.enum(["nowrap", "wrap", "wrap-reverse"]).default("wrap"),
  justifyContent: canvasJustifySchema.default("start"),
  alignItems: canvasAlignSchema.default("stretch"),
  nodes: z
    .array(canvasNodeSchema)
    .max(500)
    .refine((nodes) => {
      const ids = nodes.map((node) => node.id);
      return new Set(ids).size === ids.length;
    })
    .default([]),
  expectedVersion: z.number().int().min(1).optional(),
  simulatePoolDegraded: z.boolean().optional(),
  stream: z.boolean().optional(),
});

export const visualCanvasPatchSchema = visualCanvasPayloadSchema.extend({
  expectedVersion: z.number().int().positive(),
  id: z.string().trim().min(1).max(120).optional(),
});

export type CanvasNodeInput = z.infer<typeof canvasNodeSchema>;
export type VisualCanvasPayload = z.infer<typeof visualCanvasPayloadSchema>;
export type VisualCanvasPatchPayload = z.infer<typeof visualCanvasPatchSchema>;

export interface CompiledCanvasNode {
  readonly id: string;
  readonly tag: CanvasNodeInput["tag"];
  readonly label: string;
  readonly colStart: number;
  readonly colSpan: number;
  readonly rowStart: number;
  readonly rowSpan: number;
  readonly order: number;
  readonly declarations: Readonly<Record<string, string>>;
}

export interface CompiledCanvasAst {
  readonly name: string;
  readonly layoutMode: "grid" | "flexbox";
  readonly columns: number;
  readonly rows: number;
  readonly gapPx: number;
  readonly containerDeclarations: Readonly<Record<string, string>>;
  readonly nodes: readonly CompiledCanvasNode[];
  readonly cssText: string;
  readonly fingerprint: string;
  readonly metrics: {
    readonly nodeCount: number;
    readonly occupiedCells: number;
    readonly gridCapacity: number;
    readonly utilizationRatio: number;
    readonly overlapCount: number;
  };
}

export interface F02VisualCanvasDeps {
  readonly auth: AuthGuardDependencies;
  readonly repository: PrismaR05Batch1Repository;
  readonly circuitBreaker: TenantCircuitBreaker;
  readonly rateLimiter: TenantRateLimiter;
  readonly maxNodesPerBatch?: number;
}

export interface F02VisualCanvasHandlers {
  readonly handleGet: (request: Request) => Promise<Response>;
  readonly handlePost: (request: Request) => Promise<Response>;
  readonly handlePatch: (request: Request) => Promise<Response>;
  readonly handleDelete: (request: Request) => Promise<Response>;
}

interface StoredCanvasExtraMeta {
  readonly requestFingerprint: string;
  readonly astFingerprint: string;
  readonly layoutMode: "grid" | "flexbox";
  readonly nodeCount: number;
  readonly cacheHit: boolean;
  readonly cachedFromRecordId: string | null;
}

const buildJsonWithHeaders = (
  body: unknown,
  status: number,
  extraHeaders: Readonly<Record<string, string>>
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
      ...extraHeaders,
    },
  });

const formatCssBlock = (
  selector: string,
  declarations: Readonly<Record<string, string>>
): string => {
  const sortedKeys = Object.keys(declarations).sort();
  const lines = sortedKeys.map((key) => `  ${key}: ${declarations[key]};`);
  return `${selector} {\n${lines.join("\n")}\n}`;
};

const extractCanonicalInput = (payload: VisualCanvasPayload): unknown => ({
  name: payload.name,
  layoutMode: payload.layoutMode,
  columns: payload.columns,
  rows: payload.rows,
  gapPx: payload.gapPx,
  flexDirection: payload.flexDirection,
  flexWrap: payload.flexWrap,
  justifyContent: payload.justifyContent,
  alignItems: payload.alignItems,
  nodes: payload.nodes,
});

export const compileVisualCanvasAst = (
  payload: VisualCanvasPayload
): CompiledCanvasAst => {
  const containerDeclarations: Record<string, string> =
    payload.layoutMode === "grid"
      ? {
          display: "grid",
          "grid-template-columns": `repeat(${String(payload.columns)}, minmax(0, 1fr))`,
          "grid-template-rows": `repeat(${String(payload.rows)}, minmax(0, auto))`,
          gap: `${String(payload.gapPx)}px`,
          "justify-content": payload.justifyContent,
          "align-items": payload.alignItems,
        }
      : {
          display: "flex",
          "flex-direction": payload.flexDirection,
          "flex-wrap": payload.flexWrap,
          gap: `${String(payload.gapPx)}px`,
          "justify-content": payload.justifyContent,
          "align-items": payload.alignItems,
        };

  const sortedNodes = [...payload.nodes].sort((a, b) => {
    if (a.order !== b.order) {
      return a.order - b.order;
    }
    const rowDiff = (a.rowStart ?? 1) - (b.rowStart ?? 1);
    if (rowDiff !== 0) {
      return rowDiff;
    }
    const colDiff = (a.colStart ?? 1) - (b.colStart ?? 1);
    if (colDiff !== 0) {
      return colDiff;
    }
    return a.id.localeCompare(b.id);
  });

  const occupied = new Set<string>();
  let overlapCount = 0;
  let occupiedCells = 0;

  const compiledNodes: CompiledCanvasNode[] = sortedNodes.map((node, index) => {
    const colStart = Math.min(
      node.colStart ?? (index % payload.columns) + 1,
      payload.columns
    );
    const colSpan = Math.min(node.colSpan, payload.columns - colStart + 1);
    const rowStart = Math.min(
      node.rowStart ?? Math.floor(index / payload.columns) + 1,
      payload.rows
    );
    const rowSpan = Math.min(node.rowSpan, payload.rows - rowStart + 1);

    for (let r = rowStart; r < rowStart + rowSpan; r += 1) {
      for (let c = colStart; c < colStart + colSpan; c += 1) {
        const cellKey = `${String(r)}:${String(c)}`;
        if (occupied.has(cellKey)) {
          overlapCount += 1;
        } else {
          occupied.add(cellKey);
          occupiedCells += 1;
        }
      }
    }

    const declarations: Record<string, string> =
      payload.layoutMode === "grid"
        ? {
            "grid-column": `${String(colStart)} / span ${String(colSpan)}`,
            "grid-row": `${String(rowStart)} / span ${String(rowSpan)}`,
            order: String(node.order),
          }
        : {
            flex: `${String(node.flexGrow)} ${String(node.flexShrink)} ${node.flexBasis}`,
            order: String(node.order),
          };

    if (node.alignSelf) {
      declarations["align-self"] = node.alignSelf;
    }
    if (node.justifySelf && payload.layoutMode === "grid") {
      declarations["justify-self"] = node.justifySelf;
    }
    if (node.styles) {
      const styleKeys = Object.keys(node.styles).sort();
      for (const styleKey of styleKeys) {
        const styleVal = node.styles[styleKey];
        if (styleVal !== undefined) {
          declarations[styleKey] = styleVal;
        }
      }
    }

    return {
      id: node.id,
      tag: node.tag,
      label: node.label ?? node.id,
      colStart,
      colSpan,
      rowStart,
      rowSpan,
      order: node.order,
      declarations,
    };
  });

  const cssBlocks = [
    formatCssBlock(".r05-visual-canvas", containerDeclarations),
    ...compiledNodes.map((node) =>
      formatCssBlock(`.r05-visual-canvas__node--${node.id}`, node.declarations)
    ),
  ];
  const cssText = cssBlocks.join("\n\n");

  const gridCapacity = payload.columns * payload.rows;
  const utilizationRatio =
    gridCapacity > 0 ? Number((occupiedCells / gridCapacity).toFixed(4)) : 0;

  const fingerprint = sha256Canonical({
    layoutMode: payload.layoutMode,
    columns: payload.columns,
    rows: payload.rows,
    gapPx: payload.gapPx,
    containerDeclarations,
    nodes: compiledNodes,
  });

  return {
    name: payload.name,
    layoutMode: payload.layoutMode,
    columns: payload.columns,
    rows: payload.rows,
    gapPx: payload.gapPx,
    containerDeclarations,
    nodes: compiledNodes,
    cssText,
    fingerprint,
    metrics: {
      nodeCount: compiledNodes.length,
      occupiedCells,
      gridCapacity,
      utilizationRatio,
      overlapCount,
    },
  };
};

const readExtraMeta = (
  record: Batch1StateRecord
): Partial<StoredCanvasExtraMeta> => {
  if (!record.extraMetaJson || typeof record.extraMetaJson !== "object") {
    return {};
  }
  return record.extraMetaJson as Partial<StoredCanvasExtraMeta>;
};

const findCachedFingerprintRecord = async (
  repository: PrismaR05Batch1Repository,
  tenantId: string,
  astFingerprint: string
): Promise<Batch1StateRecord | null> => {
  const recent = await repository.listByTenant(F02_FEATURE_KEY, tenantId, 50);
  for (const record of recent) {
    const meta = readExtraMeta(record);
    if (meta.astFingerprint === astFingerprint) {
      return record;
    }
  }
  return null;
};

const appendAuditLedger = async (
  repository: PrismaR05Batch1Repository,
  params: {
    readonly tenantId: string;
    readonly actorId: string;
    readonly action: string;
    readonly recordId: string;
    readonly payloadChecksum: string;
    readonly costUnits: number;
  }
): Promise<AuditLedgerEntry> => {
  const prev = await repository.getLatestLedgerEntry(
    params.tenantId,
    F02_FEATURE_ID
  );
  const prevChecksum = prev?.auditChecksum ?? "GENESIS";
  const auditChecksum = sha256Canonical({
    prevChecksum,
    tenantId: params.tenantId,
    featureId: F02_FEATURE_ID,
    actorId: params.actorId,
    action: params.action,
    recordId: params.recordId,
    payloadChecksum: params.payloadChecksum,
    costUnits: params.costUnits,
  });
  return repository.appendLedgerEntry({
    id: randomUUID(),
    tenantId: params.tenantId,
    featureId: F02_FEATURE_ID,
    actorId: params.actorId,
    action: params.action,
    costUnits: Math.max(0, params.costUnits),
    auditChecksum,
    prevChecksum,
  });
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly body: unknown }
  | { readonly ok: false; readonly response: Response }
> => {
  try {
    const body: unknown = await request.json();
    return { ok: true, body };
  } catch {
    return {
      ok: false,
      response: buildNoStoreJsonResponse(
        {
          error: {
            code: "INVALID_JSON",
            message: "Request body must be valid JSON.",
          },
        },
        400
      ),
    };
  }
};

const checkRateLimitAndBackpressure = (
  deps: F02VisualCanvasDeps,
  tenantId: string,
  nodeCount: number
):
  | {
      readonly ok: true;
      readonly remaining: number;
      readonly costUnits: number;
    }
  | { readonly ok: false; readonly response: Response } => {
  const maxNodes = deps.maxNodesPerBatch ?? DEFAULT_MAX_NODES_PER_BATCH;
  if (nodeCount > maxNodes) {
    return {
      ok: false,
      response: buildJsonWithHeaders(
        {
          error: {
            code: "ADAPTIVE_BACKPRESSURE_EXCEEDED",
            message: `Canvas batch size (${String(nodeCount)}) exceeds adaptive limit (${String(maxNodes)}).`,
          },
        },
        429,
        { "Retry-After": "2" }
      ),
    };
  }

  const adaptiveCost = 1 + Math.floor(nodeCount / 25);
  const quota = deps.rateLimiter.consume(tenantId, adaptiveCost);
  if (!quota.allowed) {
    return {
      ok: false,
      response: buildJsonWithHeaders(
        {
          error: {
            code: "RATE_LIMIT_EXCEEDED",
            message: "Tenant rate limit exceeded for visual canvas transforms.",
          },
        },
        429,
        {
          "Retry-After": "1",
          "X-RateLimit-Remaining": String(quota.remaining),
        }
      ),
    };
  }

  return { ok: true, remaining: quota.remaining, costUnits: adaptiveCost };
};

const buildCanvasCloudEvent = (params: {
  readonly request: Request;
  readonly principal: VerifiedPrincipal;
  readonly recordId: string;
  readonly action: string;
  readonly ast: CompiledCanvasAst;
  readonly degraded: boolean;
  readonly cacheHit: boolean;
  readonly version: number;
}): CloudEventEnvelope<{
  readonly featureId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly recordId: string;
  readonly action: string;
  readonly layoutMode: "grid" | "flexbox";
  readonly fingerprint: string;
  readonly nodeCount: number;
  readonly degraded: boolean;
  readonly cacheHit: boolean;
  readonly version: number;
}> =>
  buildCloudEvent({
    type: F02_CLOUD_EVENT_TYPE,
    source: F02_CLOUD_EVENT_SOURCE,
    subject: `tenant/${params.principal.tenantId}/visual-canvas/${params.recordId}`,
    traceparent: params.request.headers.get("traceparent") ?? undefined,
    data: {
      featureId: F02_FEATURE_ID,
      tenantId: params.principal.tenantId,
      actorId: params.principal.actorId,
      recordId: params.recordId,
      action: params.action,
      layoutMode: params.ast.layoutMode,
      fingerprint: params.ast.fingerprint,
      nodeCount: params.ast.metrics.nodeCount,
      degraded: params.degraded,
      cacheHit: params.cacheHit,
      version: params.version,
    },
  });

const buildStreamEvents = (params: {
  readonly recordId: string;
  readonly ast: CompiledCanvasAst;
  readonly cacheHit: boolean;
  readonly degraded: boolean;
  readonly cloudEvent: CloudEventEnvelope;
  readonly serverMs: number;
  readonly result: unknown;
}): readonly SseProgressEvent[] => [
  {
    id: `${params.recordId}-1`,
    event: "canvas.validated",
    data: {
      progress: 25,
      layoutMode: params.ast.layoutMode,
      nodeCount: params.ast.metrics.nodeCount,
    },
  },
  {
    id: `${params.recordId}-2`,
    event: "canvas.compiled",
    data: {
      progress: 65,
      fingerprint: params.ast.fingerprint,
      cacheHit: params.cacheHit,
      metrics: params.ast.metrics,
    },
  },
  {
    id: `${params.recordId}-3`,
    event: params.degraded ? "canvas.degraded_fallback" : "canvas.persisted",
    data: {
      progress: 90,
      recordId: params.recordId,
      degraded: params.degraded,
    },
  },
  {
    id: `${params.recordId}-4`,
    event: "canvas.completed",
    data: {
      progress: 100,
      serverMs: params.serverMs,
      cloudEvent: params.cloudEvent,
      result: params.result,
    },
  },
];

const respondDegradedFallback = (params: {
  readonly request: Request;
  readonly principal: VerifiedPrincipal;
  readonly ast: CompiledCanvasAst;
  readonly action: string;
  readonly stream: boolean;
  readonly circuitOpen: boolean;
  readonly startMs: number;
  readonly recordId?: string;
}): Response => {
  const fallbackId = params.recordId ?? `preview-${randomUUID()}`;
  const cloudEvent = buildCanvasCloudEvent({
    request: params.request,
    principal: params.principal,
    recordId: fallbackId,
    action: `${params.action}_DEGRADED_FALLBACK`,
    ast: params.ast,
    degraded: true,
    cacheHit: false,
    version: 0,
  });
  const serverMs = measureServerMs(params.startMs);
  const payload = {
    featureId: F02_FEATURE_ID,
    status: "DEGRADED_FALLBACK",
    degraded: true,
    circuitOpen: params.circuitOpen,
    persisted: false,
    fallbackMode: "deterministic_local_ast",
    recordId: fallbackId,
    ast: params.ast,
    cloudEvent,
    serverMs,
  };

  if (params.stream) {
    const response = createSseProgressResponse(
      buildStreamEvents({
        recordId: fallbackId,
        ast: params.ast,
        cacheHit: false,
        degraded: true,
        cloudEvent,
        serverMs,
        result: payload,
      })
    );
    return new Response(response.body, {
      headers: response.headers,
      status: 503,
    });
  }

  return buildNoStoreJsonResponse(payload, 503);
};

export const createF02VisualCanvasHandlers = (
  deps: F02VisualCanvasDeps
): F02VisualCanvasHandlers => {
  const handleGet = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.auth, {
      requiredRole: "viewer",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const quota = checkRateLimitAndBackpressure(
      deps,
      auth.principal.tenantId,
      0
    );
    if (!quota.ok) {
      return quota.response;
    }

    const url = new URL(request.url);
    const id = url.searchParams.get("id")?.trim();
    const rawLimit = url.searchParams.get("limit");
    const parsedLimit = rawLimit ? Number.parseInt(rawLimit, 10) : 50;
    const limit =
      Number.isNaN(parsedLimit) || parsedLimit < 1
        ? 50
        : Math.min(parsedLimit, 100);

    if (deps.circuitBreaker.isOpen(auth.principal.tenantId)) {
      return buildNoStoreJsonResponse(
        {
          featureId: F02_FEATURE_ID,
          status: "DEGRADED_FALLBACK",
          degraded: true,
          circuitOpen: true,
          items: [],
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }

    try {
      if (id) {
        const record = await deps.repository.findById(
          F02_FEATURE_KEY,
          auth.principal.tenantId,
          id
        );
        deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
        if (!record) {
          return buildNoStoreJsonResponse(
            {
              error: {
                code: "NOT_FOUND",
                message: "Visual canvas record not found.",
              },
            },
            404
          );
        }
        return buildNoStoreJsonResponse(
          {
            featureId: F02_FEATURE_ID,
            record,
            serverMs: measureServerMs(startMs),
          },
          200
        );
      }

      const [items, ledger] = await Promise.all([
        deps.repository.listByTenant(
          F02_FEATURE_KEY,
          auth.principal.tenantId,
          limit
        ),
        deps.repository.listLedgerEntries(
          auth.principal.tenantId,
          F02_FEATURE_ID,
          20
        ),
      ]);
      deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: F02_FEATURE_ID,
          items,
          ledgerCount: ledger.length,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    } catch {
      const opened = deps.circuitBreaker.recordFailure(auth.principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: F02_FEATURE_ID,
          status: "DEGRADED_FALLBACK",
          degraded: true,
          circuitOpen: opened,
          items: [],
          serverMs: measureServerMs(startMs),
        },
        200
      );
    }
  };

  const handlePost = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.auth, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validated = visualCanvasPayloadSchema.safeParse(parsedBody.body);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid visual canvas payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const payload = validated.data;
    const quota = checkRateLimitAndBackpressure(
      deps,
      auth.principal.tenantId,
      payload.nodes.length
    );
    if (!quota.ok) {
      return quota.response;
    }

    const ast = compileVisualCanvasAst(payload);
    const requestFingerprint = sha256Canonical(extractCanonicalInput(payload));

    if (
      payload.simulatePoolDegraded === true ||
      deps.circuitBreaker.isOpen(auth.principal.tenantId)
    ) {
      const opened =
        payload.simulatePoolDegraded === true
          ? deps.circuitBreaker.recordFailure(auth.principal.tenantId)
          : true;
      return respondDegradedFallback({
        request,
        principal: auth.principal,
        ast,
        action: "VISUAL_CANVAS_CREATE",
        stream: payload.stream === true,
        circuitOpen: opened,
        startMs,
      });
    }

    const rawIdempotencyKey = request.headers.get("idempotency-key")?.trim();
    const idempotencyKey =
      rawIdempotencyKey && rawIdempotencyKey.length > 0
        ? rawIdempotencyKey
        : `auto-${randomUUID()}`;

    try {
      if (rawIdempotencyKey && rawIdempotencyKey.length > 0) {
        const existing = await deps.repository.findByIdempotencyKey(
          F02_FEATURE_KEY,
          auth.principal.tenantId,
          idempotencyKey
        );
        if (existing) {
          const existingMeta = readExtraMeta(existing);
          if (
            existingMeta.requestFingerprint &&
            existingMeta.requestFingerprint !== requestFingerprint
          ) {
            return buildNoStoreJsonResponse(
              {
                error: {
                  code: "IDEMPOTENCY_PAYLOAD_MISMATCH",
                  message:
                    "Idempotency-Key was already used with a different payload.",
                },
              },
              409
            );
          }

          deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
          const cloudEvent = buildCanvasCloudEvent({
            request,
            principal: auth.principal,
            recordId: existing.id,
            action: "VISUAL_CANVAS_IDEMPOTENT_REPLAY",
            ast,
            degraded: existing.degraded,
            cacheHit: true,
            version: existing.version,
          });
          const serverMs = measureServerMs(startMs);
          const replayBody = {
            featureId: F02_FEATURE_ID,
            idempotentReplay: true,
            cacheHit: true,
            record: existing,
            ast,
            cloudEvent,
            serverMs,
          };

          if (payload.stream === true) {
            return createSseProgressResponse(
              buildStreamEvents({
                recordId: existing.id,
                ast,
                cacheHit: true,
                degraded: existing.degraded,
                cloudEvent,
                serverMs,
                result: replayBody,
              })
            );
          }

          return buildNoStoreJsonResponse(replayBody, 200);
        }
      }

      const cachedRecord = await findCachedFingerprintRecord(
        deps.repository,
        auth.principal.tenantId,
        ast.fingerprint
      );
      const cacheHit = cachedRecord !== null;
      const recordId = randomUUID();

      const extraMeta: StoredCanvasExtraMeta = {
        requestFingerprint,
        astFingerprint: ast.fingerprint,
        layoutMode: ast.layoutMode,
        nodeCount: ast.metrics.nodeCount,
        cacheHit,
        cachedFromRecordId: cachedRecord?.id ?? null,
      };

      const auditEntry = await appendAuditLedger(deps.repository, {
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        action: "VISUAL_CANVAS_CREATE",
        recordId,
        payloadChecksum: ast.fingerprint,
        costUnits: quota.costUnits,
      });

      const record = await deps.repository.createRecord(F02_FEATURE_KEY, {
        id: recordId,
        tenantId: auth.principal.tenantId,
        idempotencyKey,
        status: "COMPILED",
        payloadJson: {
          input: extractCanonicalInput(payload),
          ast,
        },
        auditChecksum: auditEntry.auditChecksum,
        degraded: false,
        extraMetaJson: extraMeta,
      });

      deps.circuitBreaker.recordSuccess(auth.principal.tenantId);

      const cloudEvent = buildCanvasCloudEvent({
        request,
        principal: auth.principal,
        recordId: record.id,
        action: "VISUAL_CANVAS_CREATE",
        ast,
        degraded: false,
        cacheHit,
        version: record.version,
      });
      const serverMs = measureServerMs(startMs);
      const responseBody = {
        featureId: F02_FEATURE_ID,
        idempotentReplay: false,
        cacheHit,
        cachedFromRecordId: cachedRecord?.id ?? null,
        record,
        ast,
        auditEntry,
        cloudEvent,
        serverMs,
      };

      if (payload.stream === true) {
        return createSseProgressResponse(
          buildStreamEvents({
            recordId: record.id,
            ast,
            cacheHit,
            degraded: false,
            cloudEvent,
            serverMs,
            result: responseBody,
          })
        );
      }

      return buildJsonWithHeaders(responseBody, 201, {
        "X-RateLimit-Remaining": String(quota.remaining),
      });
    } catch {
      const opened = deps.circuitBreaker.recordFailure(auth.principal.tenantId);
      return respondDegradedFallback({
        request,
        principal: auth.principal,
        ast,
        action: "VISUAL_CANVAS_CREATE",
        stream: payload.stream === true,
        circuitOpen: opened,
        startMs,
      });
    }
  };

  const handlePatch = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.auth, {
      requiredRole: "editor",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return parsedBody.response;
    }

    const validated = visualCanvasPatchSchema.safeParse(parsedBody.body);
    if (!validated.success) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Invalid visual canvas update payload.",
            issues: validated.error.issues,
          },
        },
        400
      );
    }

    const payload = validated.data;
    const url = new URL(request.url);
    const id = payload.id ?? url.searchParams.get("id")?.trim();
    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "A visual canvas record id is required for PATCH.",
          },
        },
        400
      );
    }

    const quota = checkRateLimitAndBackpressure(
      deps,
      auth.principal.tenantId,
      payload.nodes.length
    );
    if (!quota.ok) {
      return quota.response;
    }

    const ast = compileVisualCanvasAst(payload);
    const requestFingerprint = sha256Canonical(extractCanonicalInput(payload));

    if (
      payload.simulatePoolDegraded === true ||
      deps.circuitBreaker.isOpen(auth.principal.tenantId)
    ) {
      const opened =
        payload.simulatePoolDegraded === true
          ? deps.circuitBreaker.recordFailure(auth.principal.tenantId)
          : true;
      return respondDegradedFallback({
        request,
        principal: auth.principal,
        ast,
        action: "VISUAL_CANVAS_UPDATE",
        stream: payload.stream === true,
        circuitOpen: opened,
        startMs,
        recordId: id,
      });
    }

    try {
      const existing = await deps.repository.findById(
        F02_FEATURE_KEY,
        auth.principal.tenantId,
        id
      );
      if (!existing) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Visual canvas record not found.",
            },
          },
          404
        );
      }

      const expectedVersion = payload.expectedVersion;
      if (expectedVersion !== existing.version) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "VERSION_CONFLICT",
              message: `Optimistic lock failed: expected version ${String(expectedVersion)}, current version is ${String(existing.version)}.`,
              expectedVersion,
              currentVersion: existing.version,
            },
          },
          409
        );
      }

      const prevMeta = readExtraMeta(existing);
      const cacheHit = prevMeta.astFingerprint === ast.fingerprint;
      const extraMeta: StoredCanvasExtraMeta = {
        requestFingerprint,
        astFingerprint: ast.fingerprint,
        layoutMode: ast.layoutMode,
        nodeCount: ast.metrics.nodeCount,
        cacheHit,
        cachedFromRecordId: cacheHit ? existing.id : null,
      };

      const auditEntry = await appendAuditLedger(deps.repository, {
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        action: "VISUAL_CANVAS_UPDATE",
        recordId: existing.id,
        payloadChecksum: ast.fingerprint,
        costUnits: quota.costUnits,
      });

      const updated = await deps.repository.updateOptimistic(F02_FEATURE_KEY, {
        id: existing.id,
        tenantId: auth.principal.tenantId,
        expectedVersion,
        status: "COMPILED",
        payloadJson: {
          input: extractCanonicalInput(payload),
          ast,
        },
        auditChecksum: auditEntry.auditChecksum,
        degraded: false,
        extraMetaJson: extraMeta,
      });

      if (!updated.updated || !updated.record) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "VERSION_CONFLICT",
              message:
                "Concurrent modification detected while updating canvas.",
              expectedVersion,
            },
          },
          409
        );
      }

      deps.circuitBreaker.recordSuccess(auth.principal.tenantId);

      const cloudEvent = buildCanvasCloudEvent({
        request,
        principal: auth.principal,
        recordId: updated.record.id,
        action: "VISUAL_CANVAS_UPDATE",
        ast,
        degraded: false,
        cacheHit,
        version: updated.record.version,
      });
      const serverMs = measureServerMs(startMs);
      const responseBody = {
        featureId: F02_FEATURE_ID,
        cacheHit,
        record: updated.record,
        ast,
        auditEntry,
        cloudEvent,
        serverMs,
      };

      if (payload.stream === true) {
        return createSseProgressResponse(
          buildStreamEvents({
            recordId: updated.record.id,
            ast,
            cacheHit,
            degraded: false,
            cloudEvent,
            serverMs,
            result: responseBody,
          })
        );
      }

      return buildNoStoreJsonResponse(responseBody, 200);
    } catch {
      const opened = deps.circuitBreaker.recordFailure(auth.principal.tenantId);
      return respondDegradedFallback({
        request,
        principal: auth.principal,
        ast,
        action: "VISUAL_CANVAS_UPDATE",
        stream: payload.stream === true,
        circuitOpen: opened,
        startMs,
        recordId: id,
      });
    }
  };

  const handleDelete = async (request: Request): Promise<Response> => {
    const startMs = performance.now();
    const auth = await authenticateR05Request(request, deps.auth, {
      requiredRole: "admin",
    });
    if (!auth.ok) {
      return auth.response;
    }

    const quota = checkRateLimitAndBackpressure(
      deps,
      auth.principal.tenantId,
      0
    );
    if (!quota.ok) {
      return quota.response;
    }

    const url = new URL(request.url);
    let id = url.searchParams.get("id")?.trim();
    if (!id) {
      const contentType = request.headers.get("content-type") ?? "";
      if (contentType.includes("application/json")) {
        const parsed = await parseJsonBody(request);
        if (parsed.ok && parsed.body && typeof parsed.body === "object") {
          const maybeId = (parsed.body as Record<string, unknown>).id;
          if (typeof maybeId === "string" && maybeId.trim().length > 0) {
            id = maybeId.trim();
          }
        }
      }
    }

    if (!id) {
      return buildNoStoreJsonResponse(
        {
          error: {
            code: "MISSING_RECORD_ID",
            message: "A visual canvas record id is required for DELETE.",
          },
        },
        400
      );
    }

    try {
      const deleted = await deps.repository.softDelete(
        F02_FEATURE_KEY,
        auth.principal.tenantId,
        id
      );
      if (!deleted) {
        return buildNoStoreJsonResponse(
          {
            error: {
              code: "NOT_FOUND",
              message: "Visual canvas record not found or already deleted.",
            },
          },
          404
        );
      }

      // Soft-delete appends an immutable audit record with 0 costUnits (never refunds ledger).
      const auditEntry = await appendAuditLedger(deps.repository, {
        tenantId: auth.principal.tenantId,
        actorId: auth.principal.actorId,
        action: "VISUAL_CANVAS_SOFT_DELETE",
        recordId: id,
        payloadChecksum: sha256Canonical({ deletedId: id }),
        costUnits: 0,
      });

      deps.circuitBreaker.recordSuccess(auth.principal.tenantId);

      const cloudEvent = buildCloudEvent({
        type: F02_CLOUD_EVENT_TYPE,
        source: F02_CLOUD_EVENT_SOURCE,
        subject: `tenant/${auth.principal.tenantId}/visual-canvas/${id}`,
        traceparent: request.headers.get("traceparent") ?? undefined,
        data: {
          featureId: F02_FEATURE_ID,
          tenantId: auth.principal.tenantId,
          actorId: auth.principal.actorId,
          recordId: id,
          action: "VISUAL_CANVAS_SOFT_DELETE",
          ledgerRefunded: false,
        },
      });

      return buildNoStoreJsonResponse(
        {
          featureId: F02_FEATURE_ID,
          deleted: true,
          id,
          ledgerRefunded: false,
          auditEntry,
          cloudEvent,
          serverMs: measureServerMs(startMs),
        },
        200
      );
    } catch {
      const opened = deps.circuitBreaker.recordFailure(auth.principal.tenantId);
      return buildNoStoreJsonResponse(
        {
          featureId: F02_FEATURE_ID,
          status: "DEGRADED_FALLBACK",
          degraded: true,
          circuitOpen: opened,
          deleted: false,
          id,
          serverMs: measureServerMs(startMs),
        },
        503
      );
    }
  };

  return {
    handleGet,
    handlePost,
    handlePatch,
    handleDelete,
  };
};

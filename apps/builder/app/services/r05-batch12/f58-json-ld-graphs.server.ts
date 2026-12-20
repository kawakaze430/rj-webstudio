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
import type { Batch12RuntimeDeps } from "./runtime-composition.server";

export const F58_FEATURE_ID = "R05-F58" as const;
export const F58_CONTRACT_ID = "internal.core.v1" as const;
export const F58_MODEL_KEY = "r05JsonLdGraphsF58" as const;
export const F58_EVENT_TYPE =
  "com.atelier.r05.visual_schema_org_json_ld_knowledge_graph_editor.v1" as const;
export const F58_ROUTE_SOURCE = "/api/v2/json-ld-graphs" as const;

export const f58EntityTypeSchema = z.enum([
  "Product",
  "FAQPage",
  "Article",
  "Event",
  "Organization",
]);

export type F58EntityType = z.infer<typeof f58EntityTypeSchema>;

export const f58EntitySchema = z.object({
  id: z.string().min(1).max(120),
  type: f58EntityTypeSchema,
  fields: z.record(z.string(), z.unknown()),
  refs: z.array(z.string().min(1).max(120)).optional(),
});

export type F58Entity = z.infer<typeof f58EntitySchema>;

const httpUrlSchema = z
  .string()
  .url()
  .refine(
    (value) => {
      try {
        const parsed = new URL(value);
        return parsed.protocol === "http:" || parsed.protocol === "https:";
      } catch {
        return false;
      }
    },
    { message: "baseUrl must use http or https protocol." }
  );

export const f58JsonLdGraphRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  pageSlug: z.string().min(1).max(200),
  baseUrl: httpUrlSchema,
  entities: z.array(f58EntitySchema).min(1).max(100),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F58JsonLdGraphRequest = z.infer<typeof f58JsonLdGraphRequestSchema>;

const REQUIRED_FIELDS_BY_TYPE: Readonly<
  Record<F58EntityType, readonly string[]>
> = {
  Product: ["name"],
  FAQPage: ["mainEntity"],
  Article: ["headline"],
  Event: ["name", "startDate"],
  Organization: ["name"],
};

const isPresentFieldValue = (value: unknown): boolean => {
  if (value === null || value === undefined) {
    return false;
  }
  if (typeof value === "string") {
    return value.trim().length > 0;
  }
  if (Array.isArray(value)) {
    return value.length > 0;
  }
  return true;
};

export const detectEntityGraphCycle = (
  entities: readonly F58Entity[]
): readonly string[] | null => {
  const adjacency = new Map<string, readonly string[]>();
  for (const entity of entities) {
    adjacency.set(entity.id, entity.refs ?? []);
  }

  // 0 = unvisited, 1 = visiting, 2 = visited
  const color = new Map<string, number>();
  const stack: string[] = [];

  const dfs = (nodeId: string): readonly string[] | null => {
    color.set(nodeId, 1);
    stack.push(nodeId);

    const neighbors = adjacency.get(nodeId) ?? [];
    for (const nextId of neighbors) {
      if (!adjacency.has(nextId)) {
        continue;
      }
      const nextColor = color.get(nextId) ?? 0;
      if (nextColor === 1) {
        const cycleStartIdx = stack.indexOf(nextId);
        return [...stack.slice(cycleStartIdx), nextId];
      }
      if (nextColor === 0) {
        const found = dfs(nextId);
        if (found) {
          return found;
        }
      }
    }

    stack.pop();
    color.set(nodeId, 2);
    return null;
  };

  for (const entity of entities) {
    if ((color.get(entity.id) ?? 0) === 0) {
      const cycle = dfs(entity.id);
      if (cycle) {
        return cycle;
      }
    }
  }

  return null;
};

export type CompileJsonLdGraphResult =
  | {
      readonly ok: true;
      readonly tenantId: string;
      readonly pageSlug: string;
      readonly baseUrl: string;
      readonly entityCount: number;
      readonly validationPassed: boolean;
      readonly validationErrors: readonly string[];
      readonly jsonLd: {
        readonly "@context": "https://schema.org";
        readonly "@graph": readonly Record<string, unknown>[];
      };
      readonly scriptTag: string;
      readonly graphDigest: string;
      readonly compileMs: number;
    }
  | {
      readonly ok: false;
      readonly reason: "CYCLIC_ENTITY_GRAPH";
      readonly cyclePath: readonly string[];
    };

export const escapeJsonLdForScript = (json: string): string =>
  json.replace(/<\/script/gi, "<\\/script");

export const compileJsonLdGraph = (
  tenantId: string,
  input: F58JsonLdGraphRequest
): CompileJsonLdGraphResult => {
  const startMs = performance.now();

  const cyclePath = detectEntityGraphCycle(input.entities);
  if (cyclePath) {
    return {
      ok: false,
      reason: "CYCLIC_ENTITY_GRAPH",
      cyclePath,
    };
  }

  const normalizedBaseUrl = input.baseUrl.replace(/\/+$/, "");
  const validationErrors: string[] = [];

  const graphNodes: Record<string, unknown>[] = input.entities.map((entity) => {
    const requiredFields = REQUIRED_FIELDS_BY_TYPE[entity.type];
    for (const fieldName of requiredFields) {
      const fieldValue = Object.prototype.hasOwnProperty.call(
        entity.fields,
        fieldName
      )
        ? entity.fields[fieldName]
        : undefined;
      if (!isPresentFieldValue(fieldValue)) {
        validationErrors.push(
          `Entity '${entity.id}' (${entity.type}) is missing required field '${fieldName}'.`
        );
      }
    }

    const nodeId = `${normalizedBaseUrl}/#entity-${entity.id}`;
    const node: Record<string, unknown> = {
      ...entity.fields,
      "@id": nodeId,
      "@type": entity.type,
    };

    if (entity.refs && entity.refs.length > 0) {
      node.mentions = entity.refs.map((refId) => ({
        "@id": `${normalizedBaseUrl}/#entity-${refId}`,
      }));
    }

    return node;
  });

  const jsonLd = {
    "@context": "https://schema.org" as const,
    "@graph": graphNodes,
  };

  const serialized = JSON.stringify(jsonLd);
  const safeSerialized = escapeJsonLdForScript(serialized);
  const scriptTag = `<script type="application/ld+json">${safeSerialized}</script>`;
  const validationPassed = validationErrors.length === 0;

  const graphDigest = sha256Canonical({
    tenantId,
    pageSlug: input.pageSlug,
    baseUrl: normalizedBaseUrl,
    jsonLd,
    validationPassed,
  });

  return {
    ok: true,
    tenantId,
    pageSlug: input.pageSlug,
    baseUrl: normalizedBaseUrl,
    entityCount: input.entities.length,
    validationPassed,
    validationErrors,
    jsonLd,
    scriptTag,
    graphDigest,
    compileMs: measureServerMs(startMs),
  };
};

export const signJsonLdGraphDigest = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyJsonLdGraphDigest = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF58Audit = async (
  deps: Batch12RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F58_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum ?? entry.entryHash;
};

export const handleF58Loader = async (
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

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F58.",
        },
        remaining: rate.remaining,
        degraded: circuitOpen,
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
          F58_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F58_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "JSON-LD knowledge graph record not found for tenant.",
        },
        degraded: circuitOpen,
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F58_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "json_ld_graph.snapshot",
        data: {
          featureId: F58_FEATURE_ID,
          contract: F58_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded: circuitOpen,
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "json_ld_graph.complete",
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
      featureId: F58_FEATURE_ID,
      contract: F58_CONTRACT_ID,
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

export const handleF58Action = async (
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

  const circuitInitiallyOpen = deps.circuitBreaker.isOpen(
    auth.principal.tenantId
  );
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F58.",
        },
        remaining: rate.remaining,
        degraded: circuitInitiallyOpen,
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
          degraded: circuitInitiallyOpen,
        },
        400
      );
    }
    const deleted = await deps.repository.softDelete(
      F58_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          error: { code: "NOT_FOUND", message: "Record not found." },
          degraded: circuitInitiallyOpen,
        },
        404
      );
    }
    const auditChecksum = await appendF58Audit(
      deps,
      auth.principal,
      "DELETE_JSON_LD_GRAPH",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F58_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        degraded: circuitInitiallyOpen,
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
        degraded: circuitInitiallyOpen,
      },
      400
    );
  }

  const parsed = f58JsonLdGraphRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid JSON-LD knowledge graph request payload.",
          issues: parsed.error.issues,
        },
        degraded: circuitInitiallyOpen,
      },
      400
    );
  }

  const payload = parsed.data;
  const compiled = compileJsonLdGraph(auth.principal.tenantId, payload);
  if (!compiled.ok) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: compiled.reason,
          message: "Cyclic @id entity reference detected in knowledge graph.",
          cyclePath: compiled.cyclePath,
        },
        degraded: circuitInitiallyOpen,
      },
      400
    );
  }

  const payloadHash = sha256Canonical({
    pageSlug: payload.pageSlug,
    baseUrl: compiled.baseUrl,
    entities: payload.entities,
  });

  let degraded = false;
  if (payload.simulateUpstreamFailure || circuitInitiallyOpen) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const graphSignature = signJsonLdGraphDigest(
    { graphDigest: compiled.graphDigest, pageSlug: compiled.pageSlug },
    deps.signingSecret
  );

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
    const auditChecksum = await appendF58Audit(
      deps,
      auth.principal,
      "UPDATE_JSON_LD_GRAPH",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F58_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, compiled, graphSignature },
      auditChecksum,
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
                ? "R05-F58 record not found for tenant."
                : "Optimistic lock conflict on R05-F58 record.",
          },
          degraded,
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F58_FEATURE_ID,
        contract: F58_CONTRACT_ID,
        record: updated.record,
        compiled,
        validationPassed: compiled.validationPassed,
        validationErrors: compiled.validationErrors,
        graphSignature,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F58_MODEL_KEY,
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
        featureId: F58_FEATURE_ID,
        contract: F58_CONTRACT_ID,
        replayed: true,
        record: existing,
        degraded,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF58Audit(
    deps,
    auth.principal,
    "CREATE_JSON_LD_GRAPH",
    payloadHash
  );
  const created = await deps.repository.createRecord(F58_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, compiled, graphSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F58_EVENT_TYPE,
    source: F58_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      pageSlug: compiled.pageSlug,
      baseUrl: compiled.baseUrl,
      entityCount: compiled.entityCount,
      validationPassed: compiled.validationPassed,
      graphDigest: compiled.graphDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "json_ld_graph.compiled",
        data: {
          recordId: created.id,
          pageSlug: compiled.pageSlug,
          entityCount: compiled.entityCount,
          validationPassed: compiled.validationPassed,
          graphDigest: compiled.graphDigest,
          degraded,
        },
      },
      {
        id: randomUUID(),
        event: "json_ld_graph.completed",
        data: { eventId: event.id, graphSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F58_FEATURE_ID,
      contract: F58_CONTRACT_ID,
      record: created,
      compiled,
      validationPassed: compiled.validationPassed,
      validationErrors: compiled.validationErrors,
      graphSignature,
      degraded,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

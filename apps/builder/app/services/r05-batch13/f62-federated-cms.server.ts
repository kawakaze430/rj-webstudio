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
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch13RuntimeDeps } from "./runtime-composition.server";

const MODEL_KEY = "r05FederatedCmsF62" as const;
const FEATURE_ID = "R05-F62" as const;
const CLOUD_EVENT_TYPE =
  "com.atelier.r05.federated_headless_cms_graph_composer.v1" as const;
const CLOUD_EVENT_SOURCE = "/api/v2/federated-cms" as const;
const EDGE_RESOLVE_SLA_MS = 100;

const ROLE_LEVEL: Readonly<Record<R05Role, number>> = {
  viewer: 1,
  editor: 2,
  admin: 3,
  owner: 4,
};

const hasRequiredRole = (
  principal: VerifiedPrincipal,
  role: R05Role
): boolean => {
  const minLevel = ROLE_LEVEL[role];
  return principal.roles.some((r) => ROLE_LEVEL[r] >= minLevel);
};

const SourceKindSchema = z.enum([
  "sanity",
  "strapi",
  "postgres",
  "shopify",
  "r26-crm",
]);

const FallbackPolicySchema = z.enum([
  "stale-while-revalidate",
  "empty-shell",
  "fail-fast",
]);

const SourceSchema = z.object({
  id: z.string().trim().min(1),
  kind: SourceKindSchema,
  endpoint: z.string().trim().min(1),
  keys: z.array(z.string().trim().min(1)).readonly(),
});

const JoinSchema = z.object({
  fromSourceId: z.string().trim().min(1),
  fromKey: z.string().trim().min(1),
  toSourceId: z.string().trim().min(1),
  toKey: z.string().trim().min(1),
});

const CreateFederatedCmsSchema = z.object({
  id: z.string().trim().min(1).optional(),
  idempotencyKey: z.string().trim().min(1).optional(),
  graphName: z.string().trim().min(2),
  sources: z.array(SourceSchema).min(1),
  joins: z.array(JoinSchema).default([]),
  fallbackPolicy: FallbackPolicySchema.default("stale-while-revalidate"),
  expectedResolveMs: z.number().nonnegative().default(65),
});

const UpdateFederatedCmsSchema = CreateFederatedCmsSchema.extend({
  id: z.string().trim().min(1),
  expectedVersion: z.number().int().positive(),
});

const DeleteFederatedCmsSchema = z.object({
  id: z.string().trim().min(1),
});

type FederatedCmsInput = z.infer<typeof CreateFederatedCmsSchema>;

interface DataLoaderBatchPlan {
  readonly batchedQueriesCount: number;
  readonly nPlusOneQueries: 0;
  readonly edgeResolveSlaMet: boolean;
  readonly expectedResolveMs: number;
  readonly batchGroups: readonly {
    readonly sourceId: string;
    readonly kind: z.infer<typeof SourceKindSchema>;
    readonly batchedKeys: readonly string[];
  }[];
}

interface SignedGraphManifest {
  readonly manifestVersion: "1.0";
  readonly graphName: string;
  readonly sourceCount: number;
  readonly joinCount: number;
  readonly fallbackPolicy: z.infer<typeof FallbackPolicySchema>;
  readonly digest: string;
  readonly signature: string;
}

const jsonResponse = (
  body: Record<string, unknown>,
  status: number,
  degraded: boolean
): Response =>
  new Response(JSON.stringify({ degraded, ...body }), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      Pragma: "no-cache",
    },
  });

/**
 * Depth-first search cycle detector over federated source join edges.
 * Returns the cycle path when a directed cycle is found, otherwise null.
 */
const detectJoinCycleDfs = (
  sources: readonly { readonly id: string }[],
  joins: readonly {
    readonly fromSourceId: string;
    readonly toSourceId: string;
  }[]
): readonly string[] | null => {
  const adjacency = new Map<string, string[]>();
  for (const source of sources) {
    if (!adjacency.has(source.id)) {
      adjacency.set(source.id, []);
    }
  }
  for (const join of joins) {
    const existing = adjacency.get(join.fromSourceId);
    if (existing) {
      existing.push(join.toSourceId);
    } else {
      adjacency.set(join.fromSourceId, [join.toSourceId]);
    }
    if (!adjacency.has(join.toSourceId)) {
      adjacency.set(join.toSourceId, []);
    }
  }

  // 0 = unvisited, 1 = visiting (on stack), 2 = visited
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];

  const dfs = (node: string): readonly string[] | null => {
    state.set(node, 1);
    stack.push(node);
    const neighbors = adjacency.get(node) ?? [];
    for (const next of neighbors) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const cycleStart = stack.indexOf(next);
        return cycleStart >= 0
          ? [...stack.slice(cycleStart), next]
          : [node, next];
      }
      if (nextState === 0) {
        const found = dfs(next);
        if (found !== null) {
          return found;
        }
      }
    }
    stack.pop();
    state.set(node, 2);
    return null;
  };

  for (const node of adjacency.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      const found = dfs(node);
      if (found !== null) {
        return found;
      }
    }
  }
  return null;
};

const buildDataLoaderPlan = (input: FederatedCmsInput): DataLoaderBatchPlan => {
  const keysBySource = new Map<string, Set<string>>();
  for (const source of input.sources) {
    const set = keysBySource.get(source.id) ?? new Set<string>();
    for (const key of source.keys) {
      set.add(key);
    }
    keysBySource.set(source.id, set);
  }
  for (const join of input.joins) {
    keysBySource.get(join.fromSourceId)?.add(join.fromKey);
    keysBySource.get(join.toSourceId)?.add(join.toKey);
  }

  const batchGroups = input.sources.map((source) => ({
    sourceId: source.id,
    kind: source.kind,
    batchedKeys: [...(keysBySource.get(source.id) ?? new Set<string>())],
  }));

  return {
    batchedQueriesCount: batchGroups.length,
    nPlusOneQueries: 0,
    edgeResolveSlaMet: input.expectedResolveMs < EDGE_RESOLVE_SLA_MS,
    expectedResolveMs: input.expectedResolveMs,
    batchGroups,
  };
};

const buildSignedManifest = (
  input: FederatedCmsInput,
  batchPlan: DataLoaderBatchPlan,
  signingSecret: string
): SignedGraphManifest => {
  const manifestBody = {
    manifestVersion: "1.0" as const,
    graphName: input.graphName,
    sources: input.sources,
    joins: input.joins,
    fallbackPolicy: input.fallbackPolicy,
    batchedQueriesCount: batchPlan.batchedQueriesCount,
    nPlusOneQueries: batchPlan.nPlusOneQueries,
    edgeResolveSlaMet: batchPlan.edgeResolveSlaMet,
  };
  const digest = sha256Canonical(manifestBody);
  const signature = hmacSha256Hex(digest, signingSecret);
  return {
    manifestVersion: "1.0",
    graphName: input.graphName,
    sourceCount: input.sources.length,
    joinCount: input.joins.length,
    fallbackPolicy: input.fallbackPolicy,
    digest,
    signature,
  };
};

const parseJsonBody = async (
  request: Request
): Promise<
  | { readonly ok: true; readonly data: Record<string, unknown> }
  | { readonly ok: false; readonly message: string }
> => {
  try {
    const raw: unknown = await request.json();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { ok: false, message: "Request body must be a JSON object." };
    }
    return { ok: true, data: raw as Record<string, unknown> };
  } catch {
    return { ok: false, message: "Invalid JSON request body." };
  }
};

export const handleF62Loader = async (
  request: Request,
  deps: Batch13RuntimeDeps
): Promise<Response> => {
  const auth = await authenticateR05Request(request, deps.authDeps, {
    requiredRole: "viewer",
  });
  if (!auth.ok) {
    return jsonResponse(
      { error: auth.message, status: auth.status },
      auth.status,
      false
    );
  }
  const { principal } = auth;
  if (!hasRequiredRole(principal, "viewer")) {
    return jsonResponse({ error: "Insufficient role." }, 403, false);
  }

  const rateResult = deps.rateLimiter.consume(principal.tenantId);
  if (!rateResult.allowed) {
    return jsonResponse(
      { error: "Rate limit exceeded for tenant." },
      429,
      false
    );
  }

  const degraded = deps.circuitBreaker.isOpen(principal.tenantId);
  const url = new URL(request.url);
  const id = url.searchParams.get("id")?.trim();
  const stream = url.searchParams.get("stream")?.trim();

  if (stream === "sse") {
    const records = await deps.repository.listActive(
      MODEL_KEY,
      principal.tenantId,
      20
    );
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "graph.snapshot",
        data: {
          degraded,
          featureId: FEATURE_ID,
          tenantId: principal.tenantId,
          count: records.length,
        },
      },
      {
        id: randomUUID(),
        event: "graph.complete",
        data: {
          degraded,
          featureId: FEATURE_ID,
          items: records,
        },
      },
    ]);
  }

  if (id) {
    const record = await deps.repository.findById(
      MODEL_KEY,
      principal.tenantId,
      id
    );
    if (!record) {
      return jsonResponse(
        { error: "Federated CMS graph not found." },
        404,
        degraded
      );
    }
    return jsonResponse({ item: record }, 200, degraded);
  }

  const items = await deps.repository.listActive(
    MODEL_KEY,
    principal.tenantId,
    50
  );
  const auditLedger = await deps.repository.listAuditLedger(
    principal.tenantId,
    FEATURE_ID,
    25
  );
  return jsonResponse(
    { items, count: items.length, auditLedger },
    200,
    degraded
  );
};

export const handleF62Action = async (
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
      { error: auth.message, status: auth.status },
      auth.status,
      false
    );
  }
  const { principal } = auth;
  if (!hasRequiredRole(principal, requiredRole)) {
    return jsonResponse(
      { error: `Role '${requiredRole}' or higher is required.` },
      403,
      false
    );
  }

  const rateResult = deps.rateLimiter.consume(principal.tenantId);
  if (!rateResult.allowed) {
    return jsonResponse(
      { error: "Rate limit exceeded for tenant." },
      429,
      false
    );
  }

  const degraded = deps.circuitBreaker.isOpen(principal.tenantId);

  if (method === "POST") {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.message }, 400, degraded);
    }

    const validated = CreateFederatedCmsSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return jsonResponse(
        {
          error: "Validation failed.",
          issues: validated.error.issues,
        },
        400,
        degraded
      );
    }

    const input = validated.data;
    const idempotencyKey =
      request.headers.get("Idempotency-Key")?.trim() ||
      input.idempotencyKey ||
      randomUUID();

    const existing = await deps.repository.findByIdempotencyKey(
      MODEL_KEY,
      principal.tenantId,
      idempotencyKey
    );
    if (existing) {
      return jsonResponse(
        {
          idempotentReplay: true,
          item: existing,
        },
        200,
        degraded
      );
    }

    const cycle = detectJoinCycleDfs(input.sources, input.joins);
    if (cycle !== null) {
      return jsonResponse(
        {
          error: "Cyclic join detected across federated CMS sources.",
          cycle,
        },
        400,
        degraded
      );
    }

    const batchPlan = buildDataLoaderPlan(input);
    const manifest = buildSignedManifest(input, batchPlan, deps.signingSecret);
    const payload = {
      graphName: input.graphName,
      sources: input.sources,
      joins: input.joins,
      fallbackPolicy: input.fallbackPolicy,
      expectedResolveMs: input.expectedResolveMs,
      batchPlan,
      manifest,
    };
    const auditChecksum = sha256Canonical({
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      payload,
    });

    const record = await deps.repository.createRecord(MODEL_KEY, {
      id: input.id,
      tenantId: principal.tenantId,
      idempotencyKey,
      status: degraded ? "DEGRADED" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        batchPlan,
        manifestSignature: manifest.signature,
      },
      auditChecksum,
      degraded,
    });

    const event = buildCloudEvent({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: `${principal.tenantId}/${FEATURE_ID}/${record.id}`,
      data: {
        action: "CREATE",
        entityId: record.id,
        graphName: input.graphName,
        batchedQueriesCount: batchPlan.batchedQueriesCount,
        nPlusOneQueries: batchPlan.nPlusOneQueries,
        edgeResolveSlaMet: batchPlan.edgeResolveSlaMet,
        manifestSignature: manifest.signature,
        degraded,
      },
    });

    await deps.repository.appendAuditLedger({
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "CREATE_FEDERATED_CMS_GRAPH",
      entityId: record.id,
      detailJson: {
        graphName: input.graphName,
        manifestDigest: manifest.digest,
        eventId: event.id,
      },
    });

    return jsonResponse(
      {
        item: record,
        batchPlan,
        manifest,
        event,
      },
      201,
      degraded
    );
  }

  if (method === "PUT" || method === "PATCH") {
    const parsedBody = await parseJsonBody(request);
    if (!parsedBody.ok) {
      return jsonResponse({ error: parsedBody.message }, 400, degraded);
    }

    const validated = UpdateFederatedCmsSchema.safeParse(parsedBody.data);
    if (!validated.success) {
      return jsonResponse(
        {
          error: "Validation failed.",
          issues: validated.error.issues,
        },
        400,
        degraded
      );
    }

    const input = validated.data;
    const cycle = detectJoinCycleDfs(input.sources, input.joins);
    if (cycle !== null) {
      return jsonResponse(
        {
          error: "Cyclic join detected across federated CMS sources.",
          cycle,
        },
        400,
        degraded
      );
    }

    const batchPlan = buildDataLoaderPlan(input);
    const manifest = buildSignedManifest(input, batchPlan, deps.signingSecret);
    const payload = {
      graphName: input.graphName,
      sources: input.sources,
      joins: input.joins,
      fallbackPolicy: input.fallbackPolicy,
      expectedResolveMs: input.expectedResolveMs,
      batchPlan,
      manifest,
    };
    const auditChecksum = sha256Canonical({
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      expectedVersion: input.expectedVersion,
      payload,
    });

    const result = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId: principal.tenantId,
      id: input.id,
      expectedVersion: input.expectedVersion,
      status: degraded ? "DEGRADED" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: {
        batchPlan,
        manifestSignature: manifest.signature,
      },
      auditChecksum,
      degraded,
    });

    if (!result.updated) {
      if (result.reason === "NOT_FOUND") {
        return jsonResponse(
          { error: "Federated CMS graph not found." },
          404,
          degraded
        );
      }
      return jsonResponse(
        {
          error: "Optimistic locking conflict: expectedVersion does not match.",
        },
        409,
        degraded
      );
    }

    const event = buildCloudEvent({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: `${principal.tenantId}/${FEATURE_ID}/${result.record.id}`,
      data: {
        action: "UPDATE",
        entityId: result.record.id,
        version: result.record.version,
        batchedQueriesCount: batchPlan.batchedQueriesCount,
        nPlusOneQueries: batchPlan.nPlusOneQueries,
        edgeResolveSlaMet: batchPlan.edgeResolveSlaMet,
        manifestSignature: manifest.signature,
        degraded,
      },
    });

    await deps.repository.appendAuditLedger({
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "UPDATE_FEDERATED_CMS_GRAPH",
      entityId: result.record.id,
      detailJson: {
        version: result.record.version,
        manifestDigest: manifest.digest,
        eventId: event.id,
      },
    });

    return jsonResponse(
      {
        item: result.record,
        batchPlan,
        manifest,
        event,
      },
      200,
      degraded
    );
  }

  if (method === "DELETE") {
    const url = new URL(request.url);
    const queryId = url.searchParams.get("id")?.trim();
    let targetId = queryId ?? "";

    if (!targetId) {
      const parsedBody = await parseJsonBody(request);
      if (!parsedBody.ok) {
        return jsonResponse({ error: parsedBody.message }, 400, degraded);
      }
      const validated = DeleteFederatedCmsSchema.safeParse(parsedBody.data);
      if (!validated.success) {
        return jsonResponse(
          {
            error: "Validation failed.",
            issues: validated.error.issues,
          },
          400,
          degraded
        );
      }
      targetId = validated.data.id;
    }

    const deleted = await deps.repository.softDeleteCascade(
      MODEL_KEY,
      principal.tenantId,
      targetId
    );
    if (!deleted) {
      return jsonResponse(
        { error: "Federated CMS graph not found." },
        404,
        degraded
      );
    }

    const event = buildCloudEvent({
      type: CLOUD_EVENT_TYPE,
      source: CLOUD_EVENT_SOURCE,
      subject: `${principal.tenantId}/${FEATURE_ID}/${targetId}`,
      data: {
        action: "DELETE",
        entityId: targetId,
        degraded,
      },
    });

    await deps.repository.appendAuditLedger({
      tenantId: principal.tenantId,
      featureId: FEATURE_ID,
      actorId: principal.actorId,
      action: "DELETE_FEDERATED_CMS_GRAPH",
      entityId: targetId,
      detailJson: { eventId: event.id },
    });

    return jsonResponse({ deleted: true, id: targetId, event }, 200, degraded);
  }

  return jsonResponse(
    { error: `Method ${method} not allowed.` },
    405,
    degraded
  );
};

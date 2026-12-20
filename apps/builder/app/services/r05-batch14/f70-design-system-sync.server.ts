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

const FEATURE_ID = "R05-F70" as const;
const MODEL_KEY = "r05DesignSystemSyncF70" as const;
const EVENT_TYPE =
  "com.atelier.r05.visual_design_system_documentation_storybook_sync.v1";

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

const ComponentPropSchema = z.object({
  name: z.string(),
  type: z.string(),
  defaultValue: z.string().optional(),
});

const DesignSystemComponentSchema = z.object({
  name: z.string().min(1),
  props: z.array(ComponentPropSchema),
  dependsOn: z.array(z.string()).default([]),
  storybookStoryId: z.string().min(1),
});

const DesignSystemSyncCreateSchema = z.object({
  systemName: z.string().min(2).max(120),
  storybookVersion: z.enum(["csf3-8.x", "csf3-7.x"]).default("csf3-8.x"),
  tokens: z.record(z.string(), z.string()),
  components: z.array(DesignSystemComponentSchema).min(1),
});

const DesignSystemSyncUpdateSchema =
  DesignSystemSyncCreateSchema.partial().extend({
    id: z.string().min(1),
    expectedVersion: z.number().int().min(1),
  });

const DeleteSchema = z.object({
  id: z.string().min(1),
});

type DesignSystemSyncInput = z.infer<typeof DesignSystemSyncCreateSchema>;
type DesignSystemComponent = z.infer<typeof DesignSystemComponentSchema>;

interface Csf3StoryArtifact {
  readonly componentName: string;
  readonly storyId: string;
  readonly csf3Source: string;
}

interface DagAnalysisResult {
  readonly hasCycle: boolean;
  readonly cyclePath: readonly string[];
  readonly topologicalOrder: readonly string[];
}

const jsonResponse = (body: unknown, status: number): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });

const analyzeComponentDag = (
  components: readonly DesignSystemComponent[]
): DagAnalysisResult => {
  const adjacency = new Map<string, readonly string[]>();
  for (const component of components) {
    adjacency.set(component.name, component.dependsOn);
  }

  // 0 = unvisited, 1 = visiting (on active stack), 2 = visited
  const state = new Map<string, number>();
  const stack: string[] = [];
  const topologicalOrder: string[] = [];

  const visit = (node: string): readonly string[] | null => {
    state.set(node, 1);
    stack.push(node);

    const deps = adjacency.get(node) ?? [];
    for (const dep of deps) {
      if (!adjacency.has(dep)) {
        continue;
      }
      const depState = state.get(dep) ?? 0;
      if (depState === 1) {
        const cycleStart = stack.indexOf(dep);
        return [...stack.slice(cycleStart), dep];
      }
      if (depState === 0) {
        const cycle = visit(dep);
        if (cycle !== null) {
          return cycle;
        }
      }
    }

    stack.pop();
    state.set(node, 2);
    topologicalOrder.push(node);
    return null;
  };

  for (const component of components) {
    if ((state.get(component.name) ?? 0) === 0) {
      const cycle = visit(component.name);
      if (cycle !== null) {
        return {
          hasCycle: true,
          cyclePath: cycle,
          topologicalOrder: [],
        };
      }
    }
  }

  return {
    hasCycle: false,
    cyclePath: [],
    topologicalOrder,
  };
};

const toSafeIdentifier = (name: string): string => {
  const cleaned = name.replace(/[^a-zA-Z0-9_]/g, "");
  if (cleaned.length === 0) {
    return "DesignSystemComponent";
  }
  if (/^[0-9]/.test(cleaned)) {
    return `Component_${cleaned}`;
  }
  return cleaned;
};

const generateCsf3Story = (
  component: DesignSystemComponent,
  storybookVersion: DesignSystemSyncInput["storybookVersion"]
): Csf3StoryArtifact => {
  const identifier = toSafeIdentifier(component.name);
  const argsEntries = component.props
    .filter((prop) => prop.defaultValue !== undefined)
    .map(
      (prop) =>
        `    ${JSON.stringify(prop.name)}: ${JSON.stringify(prop.defaultValue)},`
    );

  const argTypesEntries = component.props.map(
    (prop) =>
      `    ${JSON.stringify(prop.name)}: { control: "text", description: ${JSON.stringify(`Type: ${prop.type}`)} },`
  );

  const packageName =
    storybookVersion === "csf3-8.x" ? "@storybook/react" : "@storybook/react";

  const lines: string[] = [
    `import type { Meta, StoryObj } from "${packageName}";`,
    `import { ${identifier} } from "./${identifier}";`,
    "",
    `const meta: Meta<typeof ${identifier}> = {`,
    `  id: ${JSON.stringify(component.storybookStoryId)},`,
    `  title: ${JSON.stringify(`DesignSystem/${component.name}`)},`,
    `  component: ${identifier},`,
    `  tags: ["autodocs"],`,
    `  argTypes: {`,
    ...argTypesEntries,
    `  },`,
    `};`,
    "",
    `export default meta;`,
    `type Story = StoryObj<typeof ${identifier}>;`,
    "",
    `export const Default: Story = {`,
    `  args: {`,
    ...argsEntries,
    `  },`,
    `};`,
  ];

  return {
    componentName: component.name,
    storyId: component.storybookStoryId,
    csf3Source: lines.join("\n"),
  };
};

const generateCopyableCss = (
  tokens: Readonly<Record<string, string>>
): string => {
  const entries = Object.entries(tokens)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => {
      const normalizedKey = key.startsWith("--") ? key : `--${key}`;
      return `  ${normalizedKey}: ${value};`;
    });

  return [":root {", ...entries, "}"].join("\n");
};

const buildDesignSystemArtifacts = (
  input: DesignSystemSyncInput,
  topologicalOrder: readonly string[]
) => {
  const csf3Stories = input.components.map((component) =>
    generateCsf3Story(component, input.storybookVersion)
  );
  const copyableCss = generateCopyableCss(input.tokens);
  const coveredCount = input.components.filter((component, index) => {
    const story = csf3Stories[index];
    return (
      component.storybookStoryId.trim().length > 0 &&
      story !== undefined &&
      story.csf3Source.trim().length > 0
    );
  }).length;
  const parityPct =
    input.components.length === 0
      ? 0
      : Math.round((coveredCount / input.components.length) * 100);

  return {
    csf3Stories,
    copyableCss,
    parityPct,
    topologicalOrder,
  };
};

export const handleF70Loader = async (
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

export const handleF70Action = async (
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
    const parsed = DesignSystemSyncUpdateSchema.safeParse(rawBody);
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
    const mergedValidated = DesignSystemSyncCreateSchema.safeParse(mergedRaw);
    if (!mergedValidated.success) {
      return jsonResponse(
        {
          error: "INVALID_UPDATE_PAYLOAD",
          issues: mergedValidated.error.issues,
          degraded: false,
        },
        400
      );
    }
    const dag = analyzeComponentDag(mergedValidated.data.components);
    if (dag.hasCycle) {
      return jsonResponse(
        {
          error: "COMPONENT_DEPENDENCY_CYCLE_DETECTED",
          cyclePath: dag.cyclePath,
          degraded: false,
        },
        400
      );
    }
    const artifacts = buildDesignSystemArtifacts(
      mergedValidated.data,
      dag.topologicalOrder
    );
    const degraded = deps.circuitBreaker.isOpen(tenantId);
    const auditChecksum = sha256Canonical({
      payload: mergedValidated.data,
      artifacts,
    });
    const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
    const cloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      source: "/api/v2/design-system-sync",
      type: EVENT_TYPE,
      time: new Date().toISOString(),
      datacontenttype: "application/json",
      data: {
        tenantId,
        systemName: mergedValidated.data.systemName,
        storybookVersion: mergedValidated.data.storybookVersion,
        componentCount: mergedValidated.data.components.length,
        parityPct: artifacts.parityPct,
      },
    };
    const extraMetaJson = { ...artifacts, signature, cloudEvent };
    const updated = await deps.repository.updateOptimistic(MODEL_KEY, {
      tenantId,
      id: parsed.data.id,
      expectedVersion: parsed.data.expectedVersion,
      status: "ACTIVE",
      payloadJson: mergedValidated.data,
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
        parityPct: artifacts.parityPct,
      },
    });
    return jsonResponse(
      {
        featureId: FEATURE_ID,
        record: updated.record,
        ...artifacts,
        auditChecksum,
        signature,
        cloudEvent,
        degraded,
      },
      200
    );
  }

  if (method !== "POST") {
    return jsonResponse({ error: "METHOD_NOT_ALLOWED", degraded: false }, 405);
  }

  const parsed = DesignSystemSyncCreateSchema.safeParse(rawBody);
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

  const dag = analyzeComponentDag(parsed.data.components);
  if (dag.hasCycle) {
    return jsonResponse(
      {
        error: "COMPONENT_DEPENDENCY_CYCLE_DETECTED",
        cyclePath: dag.cyclePath,
        degraded: false,
      },
      400
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() ||
    `f70-${sha256Canonical(parsed.data).slice(0, 24)}-${randomUUID().slice(0, 8)}`;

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

  const artifacts = buildDesignSystemArtifacts(
    parsed.data,
    dag.topologicalOrder
  );
  const degraded = deps.circuitBreaker.isOpen(tenantId);
  const auditChecksum = sha256Canonical({
    payload: parsed.data,
    artifacts,
  });
  const signature = hmacSha256Hex(auditChecksum, deps.signingSecret);
  const id = randomUUID();
  const cloudEvent = {
    specversion: "1.0",
    id: randomUUID(),
    source: "/api/v2/design-system-sync",
    type: EVENT_TYPE,
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data: {
      tenantId,
      recordId: id,
      systemName: parsed.data.systemName,
      storybookVersion: parsed.data.storybookVersion,
      componentCount: parsed.data.components.length,
      parityPct: artifacts.parityPct,
    },
  };

  const extraMetaJson = { ...artifacts, signature, cloudEvent };
  const record = await deps.repository.createRecord(MODEL_KEY, {
    id,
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
      systemName: parsed.data.systemName,
      storybookVersion: parsed.data.storybookVersion,
      parityPct: artifacts.parityPct,
      degraded,
    },
  });

  return jsonResponse(
    {
      featureId: FEATURE_ID,
      record,
      ...artifacts,
      auditChecksum,
      signature,
      cloudEvent,
      degraded,
    },
    201
  );
};

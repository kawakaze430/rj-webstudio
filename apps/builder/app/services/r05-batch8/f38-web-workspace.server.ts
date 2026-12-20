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
import type { Batch8RuntimeDeps } from "./runtime-composition.server";

export const F38_FEATURE_ID = "R05-F38" as const;
export const F38_CONTRACT_ID = "contracts.ui.webshell.npm.v1" as const;
export const F38_MODEL_KEY = "r05WebWorkspaceSessionsF38" as const;
export const F38_EVENT_TYPE =
  "com.atelier.r05.standalone_web_app_webstudio.v1" as const;
export const F38_ROUTE_SOURCE = "/api/v2/session/bootstrap" as const;
export const F38_SHELL_ROUTES = [
  "/dashboard",
  "/builder/:id",
  "/tokens",
  "/cms",
  "/publish",
] as const;

export const f38WebSessionRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  workspaceName: z.string().min(1).max(120),
  theme: z.enum(["light", "dark", "system"]).default("system"),
  commandPaletteEnabled: z.boolean().default(true),
  onboardingStep: z.number().int().min(0).max(5).default(0),
  activeRoute: z.enum(F38_SHELL_ROUTES).default("/dashboard"),
  featureFlags: z.record(z.string(), z.boolean()).default({}),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F38WebSessionRequest = z.infer<typeof f38WebSessionRequestSchema>;

export interface WebShellBootstrapPayload {
  readonly tenantId: string;
  readonly actorId: string;
  readonly workspaceName: string;
  readonly theme: "light" | "dark" | "system";
  readonly activeRoute: (typeof F38_SHELL_ROUTES)[number];
  readonly availableRoutes: typeof F38_SHELL_ROUTES;
  readonly commandPaletteEnabled: boolean;
  readonly onboardingCompleted: boolean;
  readonly featureFlags: Readonly<Record<string, boolean>>;
  readonly standaloneGuaranteed: true;
  readonly bootstrapMs: number;
  readonly sessionDigest: string;
}

export const buildWebShellBootstrapPayload = (
  tenantId: string,
  actorId: string,
  input: F38WebSessionRequest
): WebShellBootstrapPayload => {
  const startMs = performance.now();
  const onboardingCompleted = input.onboardingStep >= 5;
  const sessionDigest = sha256Canonical({
    tenantId,
    actorId,
    workspaceName: input.workspaceName,
    theme: input.theme,
    activeRoute: input.activeRoute,
    availableRoutes: F38_SHELL_ROUTES,
    commandPaletteEnabled: input.commandPaletteEnabled,
    onboardingCompleted,
    featureFlags: input.featureFlags,
    standaloneGuaranteed: true,
  });
  const bootstrapMs = measureServerMs(startMs);

  return {
    tenantId,
    actorId,
    workspaceName: input.workspaceName,
    theme: input.theme,
    activeRoute: input.activeRoute,
    availableRoutes: F38_SHELL_ROUTES,
    commandPaletteEnabled: input.commandPaletteEnabled,
    onboardingCompleted,
    featureFlags: input.featureFlags,
    standaloneGuaranteed: true,
    bootstrapMs,
    sessionDigest,
  };
};

export const signWebSessionBootstrap = (
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson(payload), secret);

export const verifyWebSessionBootstrap = (
  payload: unknown,
  signature: string,
  secret: string
): boolean => verifyHmacConstantTime(canonicalJson(payload), signature, secret);

const appendF38Audit = async (
  deps: Batch8RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  payloadDigest: string
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F38_FEATURE_ID,
    actorId: principal.actorId,
    action,
    costUnits: 1,
    payloadDigest,
  });
  return entry.auditChecksum;
};

export const handleF38Loader = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F38.",
        },
        remaining: rate.remaining,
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
          F38_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter(
        (record): record is NonNullable<typeof record> => record !== null
      )
    : await deps.repository.listActive(
        F38_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "NOT_FOUND",
          message: "Web workspace session not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listLedgerEntries(
    auth.principal.tenantId,
    F38_FEATURE_ID,
    25
  );
  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "web_session.snapshot",
        data: {
          featureId: F38_FEATURE_ID,
          contract: F38_CONTRACT_ID,
          tenantId: auth.principal.tenantId,
          count: records.length,
          availableRoutes: F38_SHELL_ROUTES,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          latencyMs: measureServerMs(startMs),
        },
      },
      {
        id: randomUUID(),
        event: "web_session.complete",
        data: { status: "ok", ledgerCount: ledger.length },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F38_FEATURE_ID,
      contract: F38_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      availableRoutes: F38_SHELL_ROUTES,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF38Action = async (
  request: Request,
  deps: Batch8RuntimeDeps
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
          message: "Rate limit exceeded for R05-F38.",
        },
        remaining: rate.remaining,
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
      F38_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        { error: { code: "NOT_FOUND", message: "Record not found." } },
        404
      );
    }
    const auditChecksum = await appendF38Audit(
      deps,
      auth.principal,
      "DELETE_WEB_WORKSPACE_SESSION",
      sha256Canonical({ id: idParam })
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F38_FEATURE_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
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

  const parsed = f38WebSessionRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid web session bootstrap request payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const bootstrapPayload = buildWebShellBootstrapPayload(
    auth.principal.tenantId,
    auth.principal.actorId,
    payload
  );
  const payloadHash = sha256Canonical({
    workspaceName: payload.workspaceName,
    theme: payload.theme,
    commandPaletteEnabled: payload.commandPaletteEnabled,
    onboardingStep: payload.onboardingStep,
    activeRoute: payload.activeRoute,
    featureFlags: payload.featureFlags,
  });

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

  const sessionSignature = signWebSessionBootstrap(
    bootstrapPayload,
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
        },
        400
      );
    }
    const auditChecksum = await appendF38Audit(
      deps,
      auth.principal,
      "UPDATE_WEB_WORKSPACE_SESSION",
      payloadHash
    );
    const updated = await deps.repository.updateOptimistic(F38_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
      payloadJson: payload,
      extraMetaJson: { payloadHash, bootstrapPayload, sessionSignature },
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
                ? "R05-F38 record not found for tenant."
                : "Optimistic lock conflict on R05-F38 record.",
          },
        },
        409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F38_FEATURE_ID,
        contract: F38_CONTRACT_ID,
        record: updated.record,
        bootstrapPayload,
        sessionSignature,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F38_MODEL_KEY,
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
        featureId: F38_FEATURE_ID,
        contract: F38_CONTRACT_ID,
        replayed: true,
        record: existing,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF38Audit(
    deps,
    auth.principal,
    "CREATE_WEB_WORKSPACE_SESSION",
    payloadHash
  );
  const created = await deps.repository.createRecord(F38_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_CACHED_FALLBACK" : "ACTIVE",
    payloadJson: payload,
    extraMetaJson: { payloadHash, bootstrapPayload, sessionSignature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F38_EVENT_TYPE,
    source: F38_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      actorId: auth.principal.actorId,
      workspaceName: bootstrapPayload.workspaceName,
      theme: bootstrapPayload.theme,
      activeRoute: bootstrapPayload.activeRoute,
      onboardingCompleted: bootstrapPayload.onboardingCompleted,
      standaloneGuaranteed: bootstrapPayload.standaloneGuaranteed,
      sessionDigest: bootstrapPayload.sessionDigest,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "web_session.bootstrapped",
        data: {
          recordId: created.id,
          workspaceName: bootstrapPayload.workspaceName,
          activeRoute: bootstrapPayload.activeRoute,
          onboardingCompleted: bootstrapPayload.onboardingCompleted,
          sessionDigest: bootstrapPayload.sessionDigest,
        },
      },
      {
        id: randomUUID(),
        event: "web_session.completed",
        data: { eventId: event.id, sessionSignature, degraded },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F38_FEATURE_ID,
      contract: F38_CONTRACT_ID,
      record: created,
      bootstrapPayload,
      sessionSignature,
      event,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

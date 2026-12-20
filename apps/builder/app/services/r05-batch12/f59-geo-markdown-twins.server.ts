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
} from "../r05-batch1/resilience-and-crypto.server";
import type { Batch12RuntimeDeps } from "./runtime-composition.server";

export const F59_FEATURE_ID = "R05-F59" as const;
export const F59_CONTRACT_ID = "internal.core.v1" as const;
export const F59_MODEL_KEY = "r05GeoMarkdownTwinsF59" as const;
export const F59_EVENT_TYPE =
  "com.atelier.r05.geo_llms_txt_agent_readable_markdown_twin.v1" as const;
export const F59_ROUTE_SOURCE = "/api/v2/geo-markdown-twins" as const;

export const F59_AI_CRAWLERS = [
  "GPTBot",
  "ClaudeBot",
  "PerplexityBot",
  "Google-Extended",
] as const;

export const f59AiCrawlerPolicySchema = z.enum([
  "allow-all",
  "selective",
  "disallow-all",
]);

export type F59AiCrawlerPolicy = z.infer<typeof f59AiCrawlerPolicySchema>;

export const f59RouteSchema = z.object({
  path: z.string().min(1).max(240),
  title: z.string().min(1).max(200),
  summary: z.string().min(1).max(600),
  htmlContent: z.string().max(100_000),
  allowAiCrawler: z.boolean(),
  redactPatterns: z.array(z.string().min(1).max(200)).max(25).optional(),
});

export type F59RouteInput = z.infer<typeof f59RouteSchema>;

export const f59GeoMarkdownTwinsRequestSchema = z.object({
  id: z.string().min(1).max(120).optional(),
  siteName: z.string().min(2).max(160),
  siteUrl: z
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
      { message: "siteUrl must use http or https protocol." }
    ),
  siteSummary: z.string().min(4).max(1_000),
  aiCrawlerPolicy: f59AiCrawlerPolicySchema,
  routes: z.array(f59RouteSchema).min(1).max(100),
  expectedVersion: z.number().int().positive().optional(),
  simulateUpstreamFailure: z.boolean().optional(),
  streamSse: z.boolean().optional(),
});

export type F59GeoMarkdownTwinsRequest = z.infer<
  typeof f59GeoMarkdownTwinsRequestSchema
>;

export interface F59CompiledArtifacts {
  readonly llmsTxt: string;
  readonly llmsFullTxt: string;
  readonly markdownTwins: Readonly<Record<string, string>>;
  readonly robotsTxt: string;
  readonly allowedRoutes: readonly string[];
  readonly disallowedRoutes: readonly string[];
  readonly redactionCount: number;
  readonly contentManifest: Readonly<Record<string, string>>;
  readonly manifestHash: string;
}

const EMAIL_PATTERN = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const API_KEY_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{12,}\b/g,
  /\bpk_(?:live|test)_[A-Za-z0-9]{12,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bBearer\s+[A-Za-z0-9._-]{16,}\b/gi,
];

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeRoutePath = (rawPath: string): string => {
  const trimmed = rawPath.trim();
  const withSlash = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (withSlash.length > 1 && withSlash.endsWith("/")) {
    return withSlash.slice(0, -1);
  }
  return withSlash;
};

const toMarkdownTwinPath = (routePath: string): string => {
  const normalized = normalizeRoutePath(routePath);
  if (normalized === "/") {
    return "/index.md";
  }
  if (normalized.endsWith(".md")) {
    return normalized;
  }
  return `${normalized}.md`;
};

const decodeHtmlEntities = (text: string): string =>
  text
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");

const stripHtmlToMarkdown = (html: string): string => {
  let out = html;
  // Remove comments and non-content executable/style blocks
  out = out.replace(/<!--[\s\S]*?-->/g, " ");
  out = out.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ");
  out = out.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
  out = out.replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, " ");

  // Convert semantic HTML elements to clean Markdown
  out = out.replace(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi, "\n# $1\n\n");
  out = out.replace(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi, "\n## $1\n\n");
  out = out.replace(/<h3\b[^>]*>([\s\S]*?)<\/h3>/gi, "\n### $1\n\n");
  out = out.replace(/<h4\b[^>]*>([\s\S]*?)<\/h4>/gi, "\n#### $1\n\n");
  out = out.replace(/<h5\b[^>]*>([\s\S]*?)<\/h5>/gi, "\n##### $1\n\n");
  out = out.replace(/<h6\b[^>]*>([\s\S]*?)<\/h6>/gi, "\n###### $1\n\n");
  out = out.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, "- $1\n");
  out = out.replace(/<br\s*\/?>/gi, "\n");
  out = out.replace(/<\/p>/gi, "\n\n");
  out = out.replace(/<\/div>/gi, "\n");
  out = out.replace(
    /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi,
    "[$2]($1)"
  );
  out = out.replace(
    /<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi,
    "**$1**"
  );
  out = out.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, "*$1*");
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, "`$1`");

  // Strip remaining HTML tags safely
  out = out.replace(/<[^>]+>/g, " ");
  out = decodeHtmlEntities(out);

  // Normalize whitespace and blank lines
  return out
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

const applyRedactions = (
  text: string,
  customPatterns: readonly string[] | undefined
): { readonly redacted: string; readonly count: number } => {
  let redacted = text;
  let count = 0;

  const replaceAndCount = (pattern: RegExp, replacement: string): void => {
    redacted = redacted.replace(pattern, () => {
      count += 1;
      return replacement;
    });
  };

  replaceAndCount(EMAIL_PATTERN, "[REDACTED_EMAIL]");
  for (const keyPattern of API_KEY_PATTERNS) {
    replaceAndCount(keyPattern, "[REDACTED_API_KEY]");
  }

  if (customPatterns) {
    for (const rawPattern of customPatterns) {
      let regex: RegExp;
      try {
        regex = new RegExp(rawPattern, "gi");
      } catch {
        regex = new RegExp(escapeRegExp(rawPattern), "gi");
      }
      replaceAndCount(regex, "[REDACTED]");
    }
  }

  return { redacted, count };
};

const buildRobotsTxt = (
  policy: F59AiCrawlerPolicy,
  allowedRoutes: readonly string[],
  disallowedRoutes: readonly string[]
): string => {
  const blocks: string[] = [];
  for (const crawler of F59_AI_CRAWLERS) {
    const lines: string[] = [`User-agent: ${crawler}`];
    if (policy === "disallow-all") {
      lines.push("Disallow: /");
    } else if (policy === "allow-all") {
      lines.push("Allow: /");
    } else {
      for (const allowed of allowedRoutes) {
        lines.push(`Allow: ${allowed}`);
        lines.push(`Allow: ${toMarkdownTwinPath(allowed)}`);
      }
      for (const disallowed of disallowedRoutes) {
        lines.push(`Disallow: ${disallowed}`);
      }
    }
    blocks.push(lines.join("\n"));
  }
  return `${blocks.join("\n\n")}\n`;
};

export const compileGeoMarkdownTwins = (
  input: F59GeoMarkdownTwinsRequest
): F59CompiledArtifacts => {
  const baseOrigin = input.siteUrl.endsWith("/")
    ? input.siteUrl.slice(0, -1)
    : input.siteUrl;

  const markdownTwins: Record<string, string> = {};
  const allowedRoutes: string[] = [];
  const disallowedRoutes: string[] = [];
  const llmsEntries: string[] = [];
  const llmsFullSections: string[] = [];
  let redactionCount = 0;

  for (const route of input.routes) {
    const normalizedPath = normalizeRoutePath(route.path);
    const isAllowed =
      input.aiCrawlerPolicy === "allow-all"
        ? true
        : input.aiCrawlerPolicy === "disallow-all"
          ? false
          : route.allowAiCrawler;

    if (!isAllowed) {
      disallowedRoutes.push(normalizedPath);
      continue;
    }

    allowedRoutes.push(normalizedPath);
    const twinPath = toMarkdownTwinPath(normalizedPath);
    const rawMarkdown = stripHtmlToMarkdown(route.htmlContent);
    const titleRedaction = applyRedactions(route.title, route.redactPatterns);
    const summaryRedaction = applyRedactions(
      route.summary,
      route.redactPatterns
    );
    const bodyRedaction = applyRedactions(rawMarkdown, route.redactPatterns);
    redactionCount +=
      titleRedaction.count + summaryRedaction.count + bodyRedaction.count;

    const twinDocument = [
      `# ${titleRedaction.redacted}`,
      "",
      `> ${summaryRedaction.redacted}`,
      "",
      `Source: ${baseOrigin}${normalizedPath}`,
      "",
      bodyRedaction.redacted,
    ]
      .join("\n")
      .trim();

    markdownTwins[twinPath] = twinDocument;
    llmsEntries.push(
      `- [${titleRedaction.redacted}](${baseOrigin}${twinPath}): ${summaryRedaction.redacted}`
    );
    llmsFullSections.push(twinDocument);
  }

  const llmsTxtLines: string[] = [
    `# ${input.siteName}`,
    "",
    `> ${input.siteSummary}`,
    "",
  ];
  if (llmsEntries.length > 0) {
    llmsTxtLines.push("## Documentation", "", ...llmsEntries);
  } else {
    llmsTxtLines.push(
      "## Documentation",
      "",
      "No routes permitted for AI indexing."
    );
  }
  const llmsTxt = `${llmsTxtLines.join("\n")}\n`;

  const llmsFullTxtLines: string[] = [
    `# ${input.siteName}`,
    "",
    `> ${input.siteSummary}`,
  ];
  if (llmsFullSections.length > 0) {
    llmsFullTxtLines.push("", ...llmsFullSections.map((s) => `${s}\n`));
  }
  const llmsFullTxt = `${llmsFullTxtLines.join("\n").trim()}\n`;

  const robotsTxt = buildRobotsTxt(
    input.aiCrawlerPolicy,
    allowedRoutes,
    disallowedRoutes
  );

  const contentManifest: Record<string, string> = {
    "/llms.txt": sha256Canonical(llmsTxt),
    "/llms-full.txt": sha256Canonical(llmsFullTxt),
    "/robots.txt": sha256Canonical(robotsTxt),
  };
  for (const [twinPath, content] of Object.entries(markdownTwins)) {
    contentManifest[twinPath] = sha256Canonical(content);
  }
  const manifestHash = sha256Canonical(contentManifest);

  return {
    llmsTxt,
    llmsFullTxt,
    markdownTwins,
    robotsTxt,
    allowedRoutes,
    disallowedRoutes,
    redactionCount,
    contentManifest,
    manifestHash,
  };
};

export const signGeoManifest = (
  manifestHash: string,
  payload: unknown,
  secret: string
): string => hmacSha256Hex(canonicalJson({ manifestHash, payload }), secret);

const appendF59Audit = async (
  deps: Batch12RuntimeDeps,
  principal: VerifiedPrincipal,
  action: string,
  entityId: string,
  detailJson: unknown
): Promise<string> => {
  const entry = await deps.repository.appendAuditLedger({
    tenantId: principal.tenantId,
    featureId: F59_FEATURE_ID,
    actorId: principal.actorId,
    action,
    entityId,
    detailJson,
  });
  return entry.entryHash;
};

const sanitizePayloadForStorage = (
  payload: F59GeoMarkdownTwinsRequest
): Record<string, unknown> => ({
  ...(payload.id !== undefined ? { id: payload.id } : {}),
  siteName: payload.siteName,
  siteUrl: payload.siteUrl,
  siteSummary: payload.siteSummary,
  aiCrawlerPolicy: payload.aiCrawlerPolicy,
  routes: payload.routes,
});

export const handleF59Loader = async (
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

  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        degraded: deps.circuitBreaker.isOpen(auth.principal.tenantId),
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F59.",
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
          F59_MODEL_KEY,
          auth.principal.tenantId,
          idParam
        ),
      ].filter((r): r is NonNullable<typeof r> => r !== null)
    : await deps.repository.listActive(
        F59_MODEL_KEY,
        auth.principal.tenantId,
        50
      );

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (idParam && records.length === 0) {
    return buildNoStoreJsonResponse(
      {
        degraded: circuitOpen,
        error: {
          code: "NOT_FOUND",
          message: "GEO Markdown twin record not found for tenant.",
        },
      },
      404
    );
  }

  const ledger = await deps.repository.listAuditLedger(
    auth.principal.tenantId,
    F59_FEATURE_ID,
    25
  );

  if (streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "geo_markdown_twins.snapshot",
        data: {
          featureId: F59_FEATURE_ID,
          contract: F59_CONTRACT_ID,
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
        event: "geo_markdown_twins.complete",
        data: {
          status: "ok",
          degraded: circuitOpen,
          ledgerCount: ledger.length,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F59_FEATURE_ID,
      contract: F59_CONTRACT_ID,
      tenantId: auth.principal.tenantId,
      items: records,
      records,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded: circuitOpen,
      auditLedgerCount: ledger.length,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    200
  );
};

export const handleF59Action = async (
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

  const circuitOpenBefore = deps.circuitBreaker.isOpen(auth.principal.tenantId);
  const rate = deps.rateLimiter.consume(auth.principal.tenantId, 1);
  if (!rate.allowed) {
    return buildNoStoreJsonResponse(
      {
        degraded: circuitOpenBefore,
        error: {
          code: "RATE_LIMITED",
          message: "Rate limit exceeded for R05-F59.",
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
          degraded: circuitOpenBefore,
          error: { code: "MISSING_ID", message: "Query param 'id' required." },
        },
        400
      );
    }
    const deleted = await deps.repository.softDeleteCascade(
      F59_MODEL_KEY,
      auth.principal.tenantId,
      idParam
    );
    if (!deleted) {
      return buildNoStoreJsonResponse(
        {
          degraded: circuitOpenBefore,
          error: { code: "NOT_FOUND", message: "Record not found." },
        },
        404
      );
    }
    const auditChecksum = await appendF59Audit(
      deps,
      auth.principal,
      "DELETE_GEO_MARKDOWN_TWIN",
      idParam,
      { id: idParam }
    );
    return buildNoStoreJsonResponse(
      {
        featureId: F59_FEATURE_ID,
        contract: F59_CONTRACT_ID,
        deleted: true,
        id: idParam,
        auditChecksum,
        degraded: circuitOpenBefore,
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
        degraded: circuitOpenBefore,
        error: { code: "INVALID_JSON", message: "Request body must be JSON." },
      },
      400
    );
  }

  const parsed = f59GeoMarkdownTwinsRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return buildNoStoreJsonResponse(
      {
        degraded: circuitOpenBefore,
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid GEO Markdown twins payload.",
          issues: parsed.error.issues,
        },
      },
      400
    );
  }

  const payload = parsed.data;
  const artifacts = compileGeoMarkdownTwins(payload);
  const storedPayload = sanitizePayloadForStorage(payload);
  const payloadHash = sha256Canonical(storedPayload);
  const signature = signGeoManifest(
    artifacts.manifestHash,
    storedPayload,
    deps.signingSecret
  );

  let degraded = false;
  if (payload.simulateUpstreamFailure || circuitOpenBefore) {
    if (payload.simulateUpstreamFailure) {
      deps.circuitBreaker.recordFailure(auth.principal.tenantId);
    }
    degraded = true;
  } else {
    deps.circuitBreaker.recordSuccess(auth.principal.tenantId);
  }

  const circuitOpen = deps.circuitBreaker.isOpen(auth.principal.tenantId);

  if (method === "PUT" || method === "PATCH") {
    if (!payload.id || payload.expectedVersion === undefined) {
      return buildNoStoreJsonResponse(
        {
          degraded,
          error: {
            code: "MISSING_VERSION_GUARD",
            message: "PUT/PATCH requires 'id' and 'expectedVersion'.",
          },
        },
        400
      );
    }
    const auditChecksum = await appendF59Audit(
      deps,
      auth.principal,
      "UPDATE_GEO_MARKDOWN_TWIN",
      payload.id,
      { payloadHash, manifestHash: artifacts.manifestHash }
    );
    const updated = await deps.repository.updateOptimistic(F59_MODEL_KEY, {
      id: payload.id,
      tenantId: auth.principal.tenantId,
      expectedVersion: payload.expectedVersion,
      status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
      payloadJson: storedPayload,
      extraMetaJson: { payloadHash, artifacts, signature },
      auditChecksum,
      degraded,
    });
    if (!updated.updated) {
      return buildNoStoreJsonResponse(
        {
          degraded,
          error: {
            code:
              updated.reason === "NOT_FOUND" ? "NOT_FOUND" : "VERSION_CONFLICT",
            message: "Optimistic lock conflict on R05-F59 record.",
          },
        },
        updated.reason === "NOT_FOUND" ? 404 : 409
      );
    }
    return buildNoStoreJsonResponse(
      {
        featureId: F59_FEATURE_ID,
        contract: F59_CONTRACT_ID,
        record: updated.record,
        artifacts,
        signature,
        circuitState: circuitOpen ? "OPEN" : "CLOSED",
        degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("Idempotency-Key")?.trim() ?? randomUUID();
  const existing = await deps.repository.findByIdempotencyKey(
    F59_MODEL_KEY,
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
          degraded,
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
        featureId: F59_FEATURE_ID,
        contract: F59_CONTRACT_ID,
        replayed: true,
        record: existing,
        degraded: existing.degraded || degraded,
        remaining: rate.remaining,
        latencyMs: measureServerMs(startMs),
      },
      200
    );
  }

  const recordId = randomUUID();
  const auditChecksum = await appendF59Audit(
    deps,
    auth.principal,
    "CREATE_GEO_MARKDOWN_TWIN",
    recordId,
    { payloadHash, manifestHash: artifacts.manifestHash }
  );
  const created = await deps.repository.createRecord(F59_MODEL_KEY, {
    id: recordId,
    tenantId: auth.principal.tenantId,
    idempotencyKey,
    status: degraded ? "DEGRADED_FALLBACK" : "ACTIVE",
    payloadJson: storedPayload,
    extraMetaJson: { payloadHash, artifacts, signature },
    auditChecksum,
    degraded,
  });

  const event = buildCloudEvent({
    type: F59_EVENT_TYPE,
    source: F59_ROUTE_SOURCE,
    subject: created.id,
    data: {
      tenantId: auth.principal.tenantId,
      siteName: payload.siteName,
      siteUrl: payload.siteUrl,
      aiCrawlerPolicy: payload.aiCrawlerPolicy,
      allowedRouteCount: artifacts.allowedRoutes.length,
      disallowedRouteCount: artifacts.disallowedRoutes.length,
      redactionCount: artifacts.redactionCount,
      manifestHash: artifacts.manifestHash,
      degraded,
    },
  });

  if (payload.streamSse) {
    return createSseProgressResponse([
      {
        id: randomUUID(),
        event: "geo_markdown_twins.compiled",
        data: {
          recordId: created.id,
          siteName: payload.siteName,
          allowedRouteCount: artifacts.allowedRoutes.length,
          disallowedRouteCount: artifacts.disallowedRoutes.length,
          redactionCount: artifacts.redactionCount,
          manifestHash: artifacts.manifestHash,
          degraded,
        },
      },
      {
        id: randomUUID(),
        event: "geo_markdown_twins.completed",
        data: {
          eventId: event.id,
          signature,
          circuitState: circuitOpen ? "OPEN" : "CLOSED",
          degraded,
          remaining: rate.remaining,
        },
      },
    ]);
  }

  return buildNoStoreJsonResponse(
    {
      featureId: F59_FEATURE_ID,
      contract: F59_CONTRACT_ID,
      record: created,
      artifacts,
      signature,
      event,
      circuitState: circuitOpen ? "OPEN" : "CLOSED",
      degraded,
      remaining: rate.remaining,
      latencyMs: measureServerMs(startMs),
    },
    201
  );
};

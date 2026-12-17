import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";

export const CORE_UNIQUE_PROTOCOL = "internal.core.v1" as const;
export const ONBOARDING_ROUTE_PATH =
  "/api/v2/rj_webstudio/zero-friction-importer-interactive-templates" as const;
export const ONBOARDING_ENTITY_NAME =
  "rj_webstudio_onboarding_progress_f19" as const;
export const ONBOARDING_EVENT_TYPE =
  "com.atelier.r05.zero_friction_importer_interactive_templates.v1" as const;
export const LCP_BUDGET_MS = 1200 as const;

export const SOURCE_FORMATS = [
  "html",
  "figma-tokens",
  "webflow-json",
  "markdown-docs",
] as const;

export const ONBOARDING_STEPS = [
  "not_started",
  "template_selected",
  "source_imported",
  "tokens_mapped",
  "published",
] as const;

export type CoreUniqueProtocol = typeof CORE_UNIQUE_PROTOCOL;
export type SourceFormat = (typeof SOURCE_FORMATS)[number];
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export const ALLOWED_STEP_TRANSITIONS: Record<
  OnboardingStep,
  readonly OnboardingStep[]
> = {
  not_started: ["template_selected"],
  template_selected: ["source_imported"],
  source_imported: ["tokens_mapped"],
  tokens_mapped: ["published"],
  published: [],
};

export interface OnboardingImportRequest {
  readonly protocol: CoreUniqueProtocol;
  readonly tenantId: string;
  readonly actorId: string;
  readonly sourceFormat: SourceFormat;
  readonly sourcePayload: string;
  readonly templateId: string;
  readonly targetStep: OnboardingStep;
  readonly idempotencyKey: string;
  readonly progressId?: string;
}

export interface ValidationIssue {
  readonly field: string;
  readonly message: string;
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly errors: readonly ValidationIssue[] };

export interface WebstudioNode {
  readonly id: string;
  readonly type:
    | "section"
    | "heading"
    | "paragraph"
    | "list"
    | "link"
    | "button"
    | "image"
    | "code"
    | "token-group"
    | "interactive-slot";
  readonly tag: string;
  readonly text?: string;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly WebstudioNode[];
}

export interface InteractiveTemplate {
  readonly templateId: string;
  readonly name: string;
  readonly category: "saas" | "portfolio" | "docs" | "commerce";
  readonly description: string;
  readonly estimatedLcpMs: number;
  readonly interactiveBlocks: readonly string[];
  readonly defaultTokens: Readonly<Record<string, string>>;
  readonly sections: readonly WebstudioNode[];
  readonly offlineCapable: boolean;
}

export interface ImportResult {
  readonly sourceFormat: SourceFormat;
  readonly templateId: string;
  readonly templateName: string;
  readonly nodes: readonly WebstudioNode[];
  readonly mappedTokens: Readonly<Record<string, string>>;
  readonly sanitizedStrippedCount: number;
  readonly importDurationMs: number;
  readonly estimatedLcpMs: number;
  readonly lcpBudgetMs: number;
  readonly withinLcpBudget: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
}

export interface OnboardingProgressRecord {
  readonly entity: typeof ONBOARDING_ENTITY_NAME;
  readonly progressId: string;
  readonly tenantId: string;
  readonly actorId: string;
  readonly currentStep: OnboardingStep;
  readonly stepTimestamps: Readonly<Partial<Record<OnboardingStep, string>>>;
  readonly templateId: string;
  readonly sourceFormat: SourceFormat;
  readonly importedNodes: readonly WebstudioNode[];
  readonly mappedTokens: Readonly<Record<string, string>>;
  readonly sanitizedStrippedCount: number;
  readonly estimatedLcpMs: number;
  readonly lcpBudgetMs: number;
  readonly withinLcpBudget: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly idempotencyKey: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OnboardingCloudEvent {
  readonly specversion: "1.0";
  readonly id: string;
  readonly type: typeof ONBOARDING_EVENT_TYPE;
  readonly source: typeof ONBOARDING_ROUTE_PATH;
  readonly subject: string;
  readonly time: string;
  readonly datacontenttype: "application/json";
  readonly data: {
    readonly entity: typeof ONBOARDING_ENTITY_NAME;
    readonly protocol: CoreUniqueProtocol;
    readonly progressId: string;
    readonly tenantId: string;
    readonly actorId: string;
    readonly previousStep: OnboardingStep;
    readonly currentStep: OnboardingStep;
    readonly sourceFormat: SourceFormat;
    readonly templateId: string;
    readonly estimatedLcpMs: number;
    readonly withinLcpBudget: boolean;
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
  };
}

export interface RebacContext {
  readonly callerTenantId: string;
  readonly callerActorId: string;
  readonly allowedTenants?: readonly string[];
}

export interface RebacAuthorizer {
  readonly canAccessTenant: (
    context: RebacContext,
    targetTenantId: string
  ) => boolean;
}

export interface ExternalTemplateRegistry {
  readonly getTemplate: (
    templateId: string
  ) => Promise<InteractiveTemplate | null>;
  readonly listTemplates: () => Promise<readonly InteractiveTemplate[]>;
}

export interface CloudEventSink {
  readonly emit: (event: OnboardingCloudEvent) => void;
  readonly getEvents: () => readonly OnboardingCloudEvent[];
  readonly clear: () => void;
}

export interface IdempotencyEntry {
  readonly fingerprint: string;
  readonly response: OnboardingActionSuccess;
}

export interface OnboardingProgressStore {
  readonly getById: (progressId: string) => OnboardingProgressRecord | null;
  readonly listByTenant: (
    tenantId: string
  ) => readonly OnboardingProgressRecord[];
  readonly upsert: (record: OnboardingProgressRecord) => void;
  readonly getIdempotency: (
    tenantId: string,
    idempotencyKey: string
  ) => IdempotencyEntry | null;
  readonly setIdempotency: (
    tenantId: string,
    idempotencyKey: string,
    entry: IdempotencyEntry
  ) => void;
  readonly reset: () => void;
}

export interface OnboardingActionSuccess {
  readonly ok: true;
  readonly protocol: CoreUniqueProtocol;
  readonly entity: typeof ONBOARDING_ENTITY_NAME;
  readonly idempotentReplay: boolean;
  readonly degraded: boolean;
  readonly fallbackReason: string | null;
  readonly record: OnboardingProgressRecord;
  readonly event: OnboardingCloudEvent;
}

export interface OnboardingErrorResponse {
  readonly ok: false;
  readonly protocol: CoreUniqueProtocol;
  readonly code:
    | "CORE_UNIQUE_SCHEMA_INVALID"
    | "TENANT_ACCESS_DENIED"
    | "INVALID_STATE_TRANSITION"
    | "IDEMPOTENCY_CONFLICT"
    | "TEMPLATE_NOT_FOUND"
    | "PAYLOAD_PARSE_ERROR"
    | "NOT_FOUND"
    | "METHOD_NOT_ALLOWED";
  readonly message: string;
  readonly details?: readonly ValidationIssue[];
}

export type OnboardingActionResult =
  | { readonly status: number; readonly body: OnboardingActionSuccess }
  | { readonly status: number; readonly body: OnboardingErrorResponse };

export interface OnboardingAdapterDependencies {
  readonly store?: OnboardingProgressStore;
  readonly eventSink?: CloudEventSink;
  readonly rebac?: RebacAuthorizer;
  readonly externalRegistry?: ExternalTemplateRegistry;
  readonly now?: () => Date;
}

export const OFFLINE_INTERACTIVE_TEMPLATES: readonly InteractiveTemplate[] = [
  {
    templateId: "tpl-saas-launch-v1",
    name: "SaaS Zero-Friction Launchpad",
    category: "saas",
    description:
      "Interactive hero, pricing toggle, and instant lead-capture form pre-tuned for sub-1.2s LCP.",
    estimatedLcpMs: 420,
    interactiveBlocks: [
      "hero-cta-split",
      "pricing-billing-toggle",
      "faq-accordion",
    ],
    defaultTokens: {
      "color.primary": "#2563eb",
      "color.surface": "#ffffff",
      "color.text": "#0f172a",
      "font.display": "Inter, system-ui, sans-serif",
      "radius.card": "12px",
    },
    sections: [
      {
        id: "tpl-saas-hero",
        type: "section",
        tag: "section",
        attributes: { "data-template-block": "hero-cta-split" },
        children: [
          {
            id: "tpl-saas-hero-h1",
            type: "heading",
            tag: "h1",
            text: "Launch faster with RJ Webstudio",
            attributes: {},
            children: [],
          },
          {
            id: "tpl-saas-hero-cta",
            type: "interactive-slot",
            tag: "button",
            text: "Start Building",
            attributes: { "data-action": "open-builder" },
            children: [],
          },
        ],
      },
    ],
    offlineCapable: true,
  },
  {
    templateId: "tpl-docs-hub-v1",
    name: "Interactive Developer Docs Hub",
    category: "docs",
    description:
      "Searchable documentation layout with live API tabs and progressive disclosure callouts.",
    estimatedLcpMs: 360,
    interactiveBlocks: ["docs-toc-nav", "api-tabs", "copy-code-block"],
    defaultTokens: {
      "color.primary": "#0ea5e9",
      "color.surface": "#f8fafc",
      "color.text": "#0f172a",
      "font.mono": "JetBrains Mono, monospace",
      "radius.card": "8px",
    },
    sections: [
      {
        id: "tpl-docs-header",
        type: "section",
        tag: "section",
        attributes: { "data-template-block": "docs-toc-nav" },
        children: [
          {
            id: "tpl-docs-h1",
            type: "heading",
            tag: "h1",
            text: "Documentation",
            attributes: {},
            children: [],
          },
        ],
      },
    ],
    offlineCapable: true,
  },
  {
    templateId: "tpl-portfolio-studio-v1",
    name: "Creative Studio Portfolio",
    category: "portfolio",
    description:
      "Editorial case-study showcase with filterable project grid and responsive media slots.",
    estimatedLcpMs: 480,
    interactiveBlocks: ["project-filter-grid", "case-study-drawer"],
    defaultTokens: {
      "color.primary": "#7c3aed",
      "color.surface": "#0b1020",
      "color.text": "#f8fafc",
      "font.display": "Plus Jakarta Sans, sans-serif",
      "radius.card": "16px",
    },
    sections: [
      {
        id: "tpl-portfolio-hero",
        type: "section",
        tag: "section",
        attributes: { "data-template-block": "project-filter-grid" },
        children: [
          {
            id: "tpl-portfolio-h1",
            type: "heading",
            tag: "h1",
            text: "Selected Work",
            attributes: {},
            children: [],
          },
        ],
      },
    ],
    offlineCapable: true,
  },
  {
    templateId: "tpl-commerce-storefront-v1",
    name: "Headless Commerce Storefront",
    category: "commerce",
    description:
      "High-converting product showcase with variant swatches and slide-over cart trigger.",
    estimatedLcpMs: 540,
    interactiveBlocks: ["variant-swatch-picker", "quick-add-cart"],
    defaultTokens: {
      "color.primary": "#059669",
      "color.surface": "#ffffff",
      "color.text": "#111827",
      "font.display": "DM Sans, sans-serif",
      "radius.card": "10px",
    },
    sections: [
      {
        id: "tpl-commerce-hero",
        type: "section",
        tag: "section",
        attributes: { "data-template-block": "variant-swatch-picker" },
        children: [
          {
            id: "tpl-commerce-h1",
            type: "heading",
            tag: "h1",
            text: "Featured Collection",
            attributes: {},
            children: [],
          },
        ],
      },
    ],
    offlineCapable: true,
  },
];

const MAX_PAYLOAD_BYTES = 512_000;
const SAFE_ID_PATTERN = /^[a-zA-Z0-9._:-]{2,128}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => {
  return typeof value === "object" && value !== null && !Array.isArray(value);
};

const isSourceFormat = (value: unknown): value is SourceFormat => {
  return (
    typeof value === "string" &&
    (SOURCE_FORMATS as readonly string[]).includes(value)
  );
};

const isOnboardingStep = (value: unknown): value is OnboardingStep => {
  return (
    typeof value === "string" &&
    (ONBOARDING_STEPS as readonly string[]).includes(value)
  );
};

const deterministicId = (prefix: string, seed: string): string => {
  const digest = createHash("sha256").update(seed).digest("hex").slice(0, 12);
  return `${prefix}-${digest}`;
};

export const isValidStepTransition = (
  currentStep: OnboardingStep,
  targetStep: OnboardingStep
): boolean => {
  const allowed = ALLOWED_STEP_TRANSITIONS[currentStep];
  return allowed.includes(targetStep);
};

export const validateCoreUniqueImportRequest = (
  input: unknown
): ValidationResult<OnboardingImportRequest> => {
  if (!isRecord(input)) {
    return {
      ok: false,
      errors: [
        {
          field: "body",
          message: "Request body must be a JSON object.",
        },
      ],
    };
  }

  const errors: ValidationIssue[] = [];

  const protocolRaw =
    input.protocol === undefined ? CORE_UNIQUE_PROTOCOL : input.protocol;
  if (protocolRaw !== CORE_UNIQUE_PROTOCOL) {
    errors.push({
      field: "protocol",
      message: `Protocol must be "${CORE_UNIQUE_PROTOCOL}".`,
    });
  }

  const tenantId = input.tenantId;
  if (typeof tenantId !== "string" || !SAFE_ID_PATTERN.test(tenantId.trim())) {
    errors.push({
      field: "tenantId",
      message:
        "tenantId must be a non-empty identifier (2-128 alphanumeric/._:- chars).",
    });
  }

  const actorId = input.actorId;
  if (typeof actorId !== "string" || !SAFE_ID_PATTERN.test(actorId.trim())) {
    errors.push({
      field: "actorId",
      message:
        "actorId must be a non-empty identifier (2-128 alphanumeric/._:- chars).",
    });
  }

  const sourceFormat = input.sourceFormat;
  if (!isSourceFormat(sourceFormat)) {
    errors.push({
      field: "sourceFormat",
      message: `sourceFormat must be one of: ${SOURCE_FORMATS.join(", ")}.`,
    });
  }

  const sourcePayload = input.sourcePayload;
  if (typeof sourcePayload !== "string" || sourcePayload.trim().length === 0) {
    errors.push({
      field: "sourcePayload",
      message: "sourcePayload must be a non-empty string.",
    });
  } else if (Buffer.byteLength(sourcePayload, "utf8") > MAX_PAYLOAD_BYTES) {
    errors.push({
      field: "sourcePayload",
      message: `sourcePayload exceeds maximum size of ${MAX_PAYLOAD_BYTES} bytes.`,
    });
  }

  const templateId = input.templateId;
  if (
    typeof templateId !== "string" ||
    !SAFE_ID_PATTERN.test(templateId.trim())
  ) {
    errors.push({
      field: "templateId",
      message:
        "templateId must be a non-empty identifier (2-128 alphanumeric/._:- chars).",
    });
  }

  const targetStep = input.targetStep;
  if (!isOnboardingStep(targetStep)) {
    errors.push({
      field: "targetStep",
      message: `targetStep must be one of: ${ONBOARDING_STEPS.join(", ")}.`,
    });
  }

  const idempotencyKey = input.idempotencyKey;
  if (
    typeof idempotencyKey !== "string" ||
    idempotencyKey.trim().length < 4 ||
    idempotencyKey.trim().length > 128
  ) {
    errors.push({
      field: "idempotencyKey",
      message: "idempotencyKey must be a string between 4 and 128 characters.",
    });
  }

  const progressId = input.progressId;
  if (
    progressId !== undefined &&
    (typeof progressId !== "string" || !SAFE_ID_PATTERN.test(progressId.trim()))
  ) {
    errors.push({
      field: "progressId",
      message:
        "progressId must be a valid identifier (2-128 alphanumeric/._:- chars) when provided.",
    });
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    value: {
      protocol: CORE_UNIQUE_PROTOCOL,
      tenantId: (tenantId as string).trim(),
      actorId: (actorId as string).trim(),
      sourceFormat: sourceFormat as SourceFormat,
      sourcePayload: sourcePayload as string,
      templateId: (templateId as string).trim(),
      targetStep: targetStep as OnboardingStep,
      idempotencyKey: (idempotencyKey as string).trim(),
      ...(typeof progressId === "string"
        ? { progressId: progressId.trim() }
        : {}),
    },
  };
};

const DANGEROUS_BLOCK_PATTERN =
  /<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi;
const DANGEROUS_SELF_CLOSING_PATTERN =
  /<(script|iframe|object|embed)\b[^>]*\/?>/gi;
const INLINE_EVENT_HANDLER_PATTERN =
  /\s+on[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi;
const DANGEROUS_URI_PATTERN =
  /\b(href|src|action)\s*=\s*(?:"\s*(?:javascript|vbscript|data:text\/html):[^"]*"|'\s*(?:javascript|vbscript|data:text\/html):[^']*'|(?:javascript|vbscript|data:text\/html):[^\s>]+)/gi;

export const sanitizeHtmlPayload = (
  rawHtml: string
): { readonly sanitized: string; readonly strippedCount: number } => {
  let strippedCount = 0;

  let working = rawHtml.replace(DANGEROUS_BLOCK_PATTERN, () => {
    strippedCount += 1;
    return "";
  });

  working = working.replace(DANGEROUS_SELF_CLOSING_PATTERN, () => {
    strippedCount += 1;
    return "";
  });

  working = working.replace(INLINE_EVENT_HANDLER_PATTERN, () => {
    strippedCount += 1;
    return "";
  });

  working = working.replace(DANGEROUS_URI_PATTERN, () => {
    strippedCount += 1;
    return ' data-sanitized-uri="removed"';
  });

  return {
    sanitized: working,
    strippedCount,
  };
};

export const sanitizeText = (
  rawText: string
): { readonly text: string; readonly strippedCount: number } => {
  const { sanitized, strippedCount } = sanitizeHtmlPayload(rawText);
  const plain = sanitized.replace(/<[^>]+>/g, "").trim();
  return { text: plain, strippedCount };
};

const extractSafeAttributes = (
  rawAttrString: string
): Record<string, string> => {
  const attrs: Record<string, string> = {};
  const attrRegex = /([a-zA-Z][a-zA-Z0-9:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match = attrRegex.exec(rawAttrString);

  while (match !== null) {
    const attrName = (match[1] ?? "").toLowerCase();
    const attrVal = (match[2] ?? match[3] ?? "").trim();
    const isEventHandler = attrName.startsWith("on");
    const isDangerousUri =
      (attrName === "href" || attrName === "src") &&
      /^(?:javascript|vbscript|data:text\/html):/i.test(attrVal);

    if (!isEventHandler && !isDangerousUri && attrName.length > 0) {
      attrs[attrName] = attrVal;
    }
    match = attrRegex.exec(rawAttrString);
  }

  return attrs;
};

const parseHtmlToNodes = (
  payload: string
): {
  readonly nodes: readonly WebstudioNode[];
  readonly strippedCount: number;
} => {
  const { sanitized, strippedCount } = sanitizeHtmlPayload(payload);
  const nodes: WebstudioNode[] = [];
  const elementRegex =
    /<(h[1-6]|p|a|button|section|li)\b([^>]*)>([\s\S]*?)<\/\1>/gi;

  let match = elementRegex.exec(sanitized);
  let index = 0;

  while (match !== null) {
    const tag = (match[1] ?? "p").toLowerCase();
    const rawAttrs = match[2] ?? "";
    const innerText = (match[3] ?? "").replace(/<[^>]+>/g, "").trim();
    const attributes = extractSafeAttributes(rawAttrs);

    let nodeType: WebstudioNode["type"] = "paragraph";
    if (tag.startsWith("h")) {
      nodeType = "heading";
    } else if (tag === "a") {
      nodeType = "link";
    } else if (tag === "button") {
      nodeType = "button";
    } else if (tag === "section") {
      nodeType = "section";
    } else if (tag === "li") {
      nodeType = "list";
    }

    nodes.push({
      id: deterministicId("html", `${index}:${tag}:${innerText}`),
      type: nodeType,
      tag,
      text: innerText,
      attributes,
      children: [],
    });

    index += 1;
    match = elementRegex.exec(sanitized);
  }

  if (nodes.length === 0) {
    const fallbackText = sanitized.replace(/<[^>]+>/g, "").trim();
    if (fallbackText.length > 0) {
      nodes.push({
        id: deterministicId("html", `0:p:${fallbackText}`),
        type: "paragraph",
        tag: "p",
        text: fallbackText,
        attributes: {},
        children: [],
      });
    }
  }

  return { nodes, strippedCount };
};

const flattenTokens = (
  source: Record<string, unknown>,
  prefix: string,
  out: Record<string, string>
): number => {
  let strippedCount = 0;
  for (const [key, value] of Object.entries(source)) {
    const fullKey = prefix.length > 0 ? `${prefix}.${key}` : key;
    if (isRecord(value)) {
      if ("value" in value && typeof value.value === "string") {
        const cleaned = sanitizeText(value.value);
        strippedCount += cleaned.strippedCount;
        out[fullKey] = cleaned.text;
      } else if ("value" in value && typeof value.value === "number") {
        out[fullKey] = String(value.value);
      } else {
        strippedCount += flattenTokens(value, fullKey, out);
      }
    } else if (typeof value === "string") {
      const cleaned = sanitizeText(value);
      strippedCount += cleaned.strippedCount;
      out[fullKey] = cleaned.text;
    } else if (typeof value === "number" || typeof value === "boolean") {
      out[fullKey] = String(value);
    }
  }
  return strippedCount;
};

const parseFigmaTokens = (
  payload: string
): {
  readonly nodes: readonly WebstudioNode[];
  readonly tokens: Record<string, string>;
  readonly strippedCount: number;
} => {
  const parsed: unknown = JSON.parse(payload);
  if (!isRecord(parsed)) {
    throw new Error("figma-tokens payload must be a JSON object.");
  }

  const tokens: Record<string, string> = {};
  const strippedCount = flattenTokens(parsed, "", tokens);

  const tokenNode: WebstudioNode = {
    id: deterministicId("tokens", JSON.stringify(tokens)),
    type: "token-group",
    tag: "div",
    text: `Imported ${Object.keys(tokens).length} design tokens`,
    attributes: { "data-token-count": String(Object.keys(tokens).length) },
    children: [],
  };

  return {
    nodes: [tokenNode],
    tokens,
    strippedCount,
  };
};

const parseWebflowJson = (
  payload: string
): {
  readonly nodes: readonly WebstudioNode[];
  readonly tokens: Record<string, string>;
  readonly strippedCount: number;
} => {
  const parsed: unknown = JSON.parse(payload);
  if (!isRecord(parsed)) {
    throw new Error("webflow-json payload must be a JSON object.");
  }

  let strippedCount = 0;
  const nodes: WebstudioNode[] = [];
  const tokens: Record<string, string> = {};

  const rawNodes = Array.isArray(parsed.nodes)
    ? parsed.nodes
    : Array.isArray(parsed.sections)
      ? parsed.sections
      : [];

  for (let index = 0; index < rawNodes.length; index += 1) {
    const item: unknown = rawNodes[index];
    if (!isRecord(item)) {
      continue;
    }

    const rawTag =
      typeof item.tag === "string" && item.tag.trim().length > 0
        ? item.tag.trim().toLowerCase()
        : "section";
    const safeTag = rawTag === "script" || rawTag === "iframe" ? "div" : rawTag;
    if (safeTag !== rawTag) {
      strippedCount += 1;
    }

    const rawText = typeof item.text === "string" ? item.text : "";
    const cleanedText = sanitizeText(rawText);
    strippedCount += cleanedText.strippedCount;

    const safeAttrs: Record<string, string> = {};
    if (isRecord(item.attributes)) {
      for (const [k, v] of Object.entries(item.attributes)) {
        const lowerKey = k.toLowerCase();
        if (lowerKey.startsWith("on")) {
          strippedCount += 1;
          continue;
        }
        if (typeof v === "string") {
          const cleanedAttr = sanitizeText(v);
          strippedCount += cleanedAttr.strippedCount;
          if (!/^(?:javascript|vbscript):/i.test(cleanedAttr.text)) {
            safeAttrs[lowerKey] = cleanedAttr.text;
          } else {
            strippedCount += 1;
          }
        }
      }
    }

    const nodeType: WebstudioNode["type"] = safeTag.startsWith("h")
      ? "heading"
      : safeTag === "button"
        ? "button"
        : safeTag === "a"
          ? "link"
          : safeTag === "p"
            ? "paragraph"
            : "section";

    nodes.push({
      id: deterministicId("wf", `${index}:${safeTag}:${cleanedText.text}`),
      type: nodeType,
      tag: safeTag,
      text: cleanedText.text,
      attributes: safeAttrs,
      children: [],
    });
  }

  if (isRecord(parsed.styles)) {
    strippedCount += flattenTokens(parsed.styles, "webflow", tokens);
  }

  return { nodes, tokens, strippedCount };
};

const parseMarkdownDocs = (
  payload: string
): {
  readonly nodes: readonly WebstudioNode[];
  readonly strippedCount: number;
} => {
  const { sanitized, strippedCount } = sanitizeHtmlPayload(payload);
  const lines = sanitized.split(/\r?\n/);
  const nodes: WebstudioNode[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").trim();
    if (line.length === 0) {
      continue;
    }

    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch !== null) {
      const level = (headingMatch[1] ?? "#").length;
      const text = (headingMatch[2] ?? "").replace(/<[^>]+>/g, "").trim();
      nodes.push({
        id: deterministicId("md", `${index}:h${level}:${text}`),
        type: "heading",
        tag: `h${level}`,
        text,
        attributes: {},
        children: [],
      });
      continue;
    }

    const listMatch = /^[-*]\s+(.+)$/.exec(line);
    if (listMatch !== null) {
      const text = (listMatch[1] ?? "").replace(/<[^>]+>/g, "").trim();
      nodes.push({
        id: deterministicId("md", `${index}:li:${text}`),
        type: "list",
        tag: "li",
        text,
        attributes: {},
        children: [],
      });
      continue;
    }

    const text = line.replace(/<[^>]+>/g, "").trim();
    if (text.length > 0) {
      nodes.push({
        id: deterministicId("md", `${index}:p:${text}`),
        type: "paragraph",
        tag: "p",
        text,
        attributes: {},
        children: [],
      });
    }
  }

  return { nodes, strippedCount };
};

const findOfflineTemplate = (
  templateId: string
): InteractiveTemplate | null => {
  const exact = OFFLINE_INTERACTIVE_TEMPLATES.find(
    (tpl) => tpl.templateId === templateId
  );
  return exact ?? null;
};

export const importExternalProject = async (params: {
  readonly sourceFormat: SourceFormat;
  readonly sourcePayload: string;
  readonly templateId: string;
  readonly externalRegistry?: ExternalTemplateRegistry;
  readonly forceDegraded?: boolean;
}): Promise<ImportResult> => {
  const startedAt = performance.now();

  let template: InteractiveTemplate | null = null;
  let degraded = false;
  let fallbackReason: string | null = null;

  if (params.forceDegraded === true) {
    degraded = true;
    fallbackReason = "external_template_registry_degraded_drill";
    template =
      findOfflineTemplate(params.templateId) ??
      OFFLINE_INTERACTIVE_TEMPLATES[0] ??
      null;
  } else if (params.externalRegistry !== undefined) {
    try {
      template = await params.externalRegistry.getTemplate(params.templateId);
    } catch (error: unknown) {
      degraded = true;
      const reasonDetail =
        error instanceof Error ? error.message : "unknown_registry_error";
      fallbackReason = `external_template_registry_unavailable: ${reasonDetail}`;
      template =
        findOfflineTemplate(params.templateId) ??
        OFFLINE_INTERACTIVE_TEMPLATES[0] ??
        null;
    }
  } else {
    template = findOfflineTemplate(params.templateId);
  }

  if (template === null) {
    throw new Error(`TEMPLATE_NOT_FOUND:${params.templateId}`);
  }

  let importedNodes: readonly WebstudioNode[] = [];
  let importedTokens: Record<string, string> = {};
  let sanitizedStrippedCount = 0;

  switch (params.sourceFormat) {
    case "html": {
      const result = parseHtmlToNodes(params.sourcePayload);
      importedNodes = result.nodes;
      sanitizedStrippedCount = result.strippedCount;
      break;
    }
    case "figma-tokens": {
      const result = parseFigmaTokens(params.sourcePayload);
      importedNodes = result.nodes;
      importedTokens = result.tokens;
      sanitizedStrippedCount = result.strippedCount;
      break;
    }
    case "webflow-json": {
      const result = parseWebflowJson(params.sourcePayload);
      importedNodes = result.nodes;
      importedTokens = result.tokens;
      sanitizedStrippedCount = result.strippedCount;
      break;
    }
    case "markdown-docs": {
      const result = parseMarkdownDocs(params.sourcePayload);
      importedNodes = result.nodes;
      sanitizedStrippedCount = result.strippedCount;
      break;
    }
  }

  const mergedNodes: readonly WebstudioNode[] = [
    ...template.sections,
    ...importedNodes,
  ];

  const mappedTokens: Record<string, string> = {
    ...template.defaultTokens,
    ...importedTokens,
  };

  const importDurationMs = Math.max(
    0.1,
    Math.round((performance.now() - startedAt) * 100) / 100
  );
  const estimatedLcpMs = Math.round(
    template.estimatedLcpMs + Math.min(importDurationMs, 250)
  );

  return {
    sourceFormat: params.sourceFormat,
    templateId: template.templateId,
    templateName: template.name,
    nodes: mergedNodes,
    mappedTokens,
    sanitizedStrippedCount,
    importDurationMs,
    estimatedLcpMs,
    lcpBudgetMs: LCP_BUDGET_MS,
    withinLcpBudget: estimatedLcpMs < LCP_BUDGET_MS,
    degraded,
    fallbackReason,
  };
};

export const createOnboardingProgressStore = (): OnboardingProgressStore => {
  const records = new Map<string, OnboardingProgressRecord>();
  const idempotencyMap = new Map<string, IdempotencyEntry>();

  const buildIdempotencyKey = (
    tenantId: string,
    idempotencyKey: string
  ): string => {
    return `${tenantId}::${idempotencyKey}`;
  };

  return {
    getById: (progressId: string) => {
      return records.get(progressId) ?? null;
    },
    listByTenant: (tenantId: string) => {
      const matching: OnboardingProgressRecord[] = [];
      for (const record of records.values()) {
        if (record.tenantId === tenantId) {
          matching.push(record);
        }
      }
      return matching;
    },
    upsert: (record: OnboardingProgressRecord) => {
      records.set(record.progressId, record);
    },
    getIdempotency: (tenantId: string, idempotencyKey: string) => {
      return (
        idempotencyMap.get(buildIdempotencyKey(tenantId, idempotencyKey)) ??
        null
      );
    },
    setIdempotency: (
      tenantId: string,
      idempotencyKey: string,
      entry: IdempotencyEntry
    ) => {
      idempotencyMap.set(buildIdempotencyKey(tenantId, idempotencyKey), entry);
    },
    reset: () => {
      records.clear();
      idempotencyMap.clear();
    },
  };
};

export const createInMemoryEventSink = (): CloudEventSink => {
  const events: OnboardingCloudEvent[] = [];

  return {
    emit: (event: OnboardingCloudEvent) => {
      events.push(event);
    },
    getEvents: () => {
      return [...events];
    },
    clear: () => {
      events.length = 0;
    },
  };
};

export const createDefaultRebacAuthorizer = (): RebacAuthorizer => {
  return {
    canAccessTenant: (context: RebacContext, targetTenantId: string) => {
      if (
        context.callerTenantId.trim().length === 0 ||
        context.callerActorId.trim().length === 0
      ) {
        return false;
      }
      if (context.callerTenantId === targetTenantId) {
        return true;
      }
      if (
        context.allowedTenants !== undefined &&
        context.allowedTenants.includes(targetTenantId)
      ) {
        return true;
      }
      return false;
    },
  };
};

const computeRequestFingerprint = (req: OnboardingImportRequest): string => {
  const canonical = JSON.stringify({
    protocol: req.protocol,
    tenantId: req.tenantId,
    actorId: req.actorId,
    sourceFormat: req.sourceFormat,
    sourcePayload: req.sourcePayload,
    templateId: req.templateId,
    targetStep: req.targetStep,
    progressId: req.progressId ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
};

const buildJsonResponse = (status: number, body: unknown): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-core-protocol": CORE_UNIQUE_PROTOCOL,
    },
  });
};

export const createOnboardingImporterAdapter = (
  deps: OnboardingAdapterDependencies = {}
) => {
  const store = deps.store ?? createOnboardingProgressStore();
  const eventSink = deps.eventSink ?? createInMemoryEventSink();
  const rebac = deps.rebac ?? createDefaultRebacAuthorizer();
  const now = deps.now ?? (() => new Date());

  const processOnboardingAction = async (
    rawInput: unknown,
    rebacContext: RebacContext,
    options: { readonly forceDegraded?: boolean } = {}
  ): Promise<OnboardingActionResult> => {
    const validation = validateCoreUniqueImportRequest(rawInput);
    if (!validation.ok) {
      return {
        status: 400,
        body: {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "CORE_UNIQUE_SCHEMA_INVALID",
          message: "Core-Unique (internal.core.v1) schema validation failed.",
          details: validation.errors,
        },
      };
    }

    const request = validation.value;

    // [SES-1] ReBAC tenant isolation
    if (!rebac.canAccessTenant(rebacContext, request.tenantId)) {
      return {
        status: 403,
        body: {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "TENANT_ACCESS_DENIED",
          message: `Actor "${rebacContext.callerActorId}" is not authorized for tenant "${request.tenantId}".`,
        },
      };
    }

    // Idempotency replay & 409 conflict detection
    const fingerprint = computeRequestFingerprint(request);
    const existingIdempotency = store.getIdempotency(
      request.tenantId,
      request.idempotencyKey
    );
    if (existingIdempotency !== null) {
      if (existingIdempotency.fingerprint !== fingerprint) {
        return {
          status: 409,
          body: {
            ok: false,
            protocol: CORE_UNIQUE_PROTOCOL,
            code: "IDEMPOTENCY_CONFLICT",
            message: `Idempotency key "${request.idempotencyKey}" was already used with a different payload.`,
          },
        };
      }

      return {
        status: 200,
        body: {
          ...existingIdempotency.response,
          idempotentReplay: true,
        },
      };
    }

    // Check existing progress record & cross-tenant IDOR protection
    const progressId =
      request.progressId ??
      deterministicId("prog", `${request.tenantId}:${request.actorId}`);
    const existingRecord = store.getById(progressId);

    if (
      existingRecord !== null &&
      existingRecord.tenantId !== request.tenantId
    ) {
      return {
        status: 403,
        body: {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "TENANT_ACCESS_DENIED",
          message: `Progress record "${progressId}" belongs to another tenant.`,
        },
      };
    }

    const previousStep: OnboardingStep =
      existingRecord?.currentStep ?? "not_started";
    const isInitialNotStarted =
      existingRecord === null && request.targetStep === "not_started";

    if (
      !isInitialNotStarted &&
      !isValidStepTransition(previousStep, request.targetStep)
    ) {
      return {
        status: 422,
        body: {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "INVALID_STATE_TRANSITION",
          message: `Invalid progressive disclosure transition from "${previousStep}" to "${request.targetStep}".`,
        },
      };
    }

    let importResult: ImportResult;
    try {
      importResult = await importExternalProject({
        sourceFormat: request.sourceFormat,
        sourcePayload: request.sourcePayload,
        templateId: request.templateId,
        externalRegistry: deps.externalRegistry,
        forceDegraded: options.forceDegraded,
      });
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : "Failed to import payload.";
      if (errorMessage.startsWith("TEMPLATE_NOT_FOUND:")) {
        return {
          status: 404,
          body: {
            ok: false,
            protocol: CORE_UNIQUE_PROTOCOL,
            code: "TEMPLATE_NOT_FOUND",
            message: `Interactive template "${request.templateId}" was not found.`,
          },
        };
      }
      return {
        status: 400,
        body: {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "PAYLOAD_PARSE_ERROR",
          message: errorMessage,
        },
      };
    }

    const timestamp = now().toISOString();
    const stepTimestamps: Partial<Record<OnboardingStep, string>> = {
      ...(existingRecord?.stepTimestamps ?? {}),
      [request.targetStep]: timestamp,
    };

    const record: OnboardingProgressRecord = {
      entity: ONBOARDING_ENTITY_NAME,
      progressId,
      tenantId: request.tenantId,
      actorId: request.actorId,
      currentStep: request.targetStep,
      stepTimestamps,
      templateId: importResult.templateId,
      sourceFormat: request.sourceFormat,
      importedNodes: importResult.nodes,
      mappedTokens: importResult.mappedTokens,
      sanitizedStrippedCount: importResult.sanitizedStrippedCount,
      estimatedLcpMs: importResult.estimatedLcpMs,
      lcpBudgetMs: importResult.lcpBudgetMs,
      withinLcpBudget: importResult.withinLcpBudget,
      degraded: importResult.degraded,
      fallbackReason: importResult.fallbackReason,
      idempotencyKey: request.idempotencyKey,
      createdAt: existingRecord?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };

    store.upsert(record);

    // [SES-3] CloudEvents emission
    const event: OnboardingCloudEvent = {
      specversion: "1.0",
      id: randomUUID(),
      type: ONBOARDING_EVENT_TYPE,
      source: ONBOARDING_ROUTE_PATH,
      subject: progressId,
      time: timestamp,
      datacontenttype: "application/json",
      data: {
        entity: ONBOARDING_ENTITY_NAME,
        protocol: CORE_UNIQUE_PROTOCOL,
        progressId,
        tenantId: request.tenantId,
        actorId: request.actorId,
        previousStep,
        currentStep: request.targetStep,
        sourceFormat: request.sourceFormat,
        templateId: importResult.templateId,
        estimatedLcpMs: importResult.estimatedLcpMs,
        withinLcpBudget: importResult.withinLcpBudget,
        degraded: importResult.degraded,
        fallbackReason: importResult.fallbackReason,
      },
    };

    eventSink.emit(event);

    const responseBody: OnboardingActionSuccess = {
      ok: true,
      protocol: CORE_UNIQUE_PROTOCOL,
      entity: ONBOARDING_ENTITY_NAME,
      idempotentReplay: false,
      degraded: importResult.degraded,
      fallbackReason: importResult.fallbackReason,
      record,
      event,
    };

    store.setIdempotency(request.tenantId, request.idempotencyKey, {
      fingerprint,
      response: responseBody,
    });

    return {
      status: 200,
      body: responseBody,
    };
  };

  const listTemplates = async (
    forceDegraded = false
  ): Promise<{
    readonly templates: readonly InteractiveTemplate[];
    readonly degraded: boolean;
    readonly fallbackReason: string | null;
  }> => {
    if (forceDegraded) {
      return {
        templates: OFFLINE_INTERACTIVE_TEMPLATES,
        degraded: true,
        fallbackReason: "external_template_registry_degraded_drill",
      };
    }

    if (deps.externalRegistry !== undefined) {
      try {
        const templates = await deps.externalRegistry.listTemplates();
        return {
          templates,
          degraded: false,
          fallbackReason: null,
        };
      } catch (error: unknown) {
        const reasonDetail =
          error instanceof Error ? error.message : "unknown_registry_error";
        return {
          templates: OFFLINE_INTERACTIVE_TEMPLATES,
          degraded: true,
          fallbackReason: `external_template_registry_unavailable: ${reasonDetail}`,
        };
      }
    }

    return {
      templates: OFFLINE_INTERACTIVE_TEMPLATES,
      degraded: false,
      fallbackReason: null,
    };
  };

  const handleGet = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const callerTenantId =
      request.headers.get("x-tenant-id") ??
      url.searchParams.get("tenantId") ??
      "";
    const callerActorId =
      request.headers.get("x-actor-id") ??
      url.searchParams.get("actorId") ??
      "";
    const requestedTenantId =
      url.searchParams.get("tenantId") ?? callerTenantId;
    const progressId = url.searchParams.get("progressId");
    const forceDegraded = request.headers.get("x-simulate-degraded") === "true";

    const rebacContext: RebacContext = {
      callerTenantId,
      callerActorId,
    };

    if (!rebac.canAccessTenant(rebacContext, requestedTenantId)) {
      return buildJsonResponse(403, {
        ok: false,
        protocol: CORE_UNIQUE_PROTOCOL,
        code: "TENANT_ACCESS_DENIED",
        message: "Caller is not authorized to access the requested tenant.",
      } satisfies OnboardingErrorResponse);
    }

    if (progressId !== null && progressId.trim().length > 0) {
      const record = store.getById(progressId.trim());
      if (record === null) {
        return buildJsonResponse(404, {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "NOT_FOUND",
          message: `Onboarding progress record "${progressId}" was not found.`,
        } satisfies OnboardingErrorResponse);
      }

      if (record.tenantId !== callerTenantId) {
        return buildJsonResponse(403, {
          ok: false,
          protocol: CORE_UNIQUE_PROTOCOL,
          code: "TENANT_ACCESS_DENIED",
          message: `Progress record "${progressId}" belongs to another tenant.`,
        } satisfies OnboardingErrorResponse);
      }

      return buildJsonResponse(200, {
        ok: true,
        protocol: CORE_UNIQUE_PROTOCOL,
        entity: ONBOARDING_ENTITY_NAME,
        record,
      });
    }

    const catalog = await listTemplates(forceDegraded);
    const records = store.listByTenant(requestedTenantId);

    return buildJsonResponse(200, {
      ok: true,
      protocol: CORE_UNIQUE_PROTOCOL,
      entity: ONBOARDING_ENTITY_NAME,
      route: ONBOARDING_ROUTE_PATH,
      lcpBudgetMs: LCP_BUDGET_MS,
      degraded: catalog.degraded,
      fallbackReason: catalog.fallbackReason,
      templates: catalog.templates,
      records,
    });
  };

  const handleAction = async (request: Request): Promise<Response> => {
    if (request.method.toUpperCase() !== "POST") {
      return buildJsonResponse(405, {
        ok: false,
        protocol: CORE_UNIQUE_PROTOCOL,
        code: "METHOD_NOT_ALLOWED",
        message: "Only POST is supported for onboarding importer actions.",
      } satisfies OnboardingErrorResponse);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      return buildJsonResponse(400, {
        ok: false,
        protocol: CORE_UNIQUE_PROTOCOL,
        code: "CORE_UNIQUE_SCHEMA_INVALID",
        message: "Request body must be valid JSON.",
      } satisfies OnboardingErrorResponse);
    }

    const headerTenantId = request.headers.get("x-tenant-id");
    const headerActorId = request.headers.get("x-actor-id");
    const forceDegraded = request.headers.get("x-simulate-degraded") === "true";

    const bodyTenantId =
      isRecord(rawBody) && typeof rawBody.tenantId === "string"
        ? rawBody.tenantId
        : "";
    const bodyActorId =
      isRecord(rawBody) && typeof rawBody.actorId === "string"
        ? rawBody.actorId
        : "";

    const rebacContext: RebacContext = {
      callerTenantId: headerTenantId ?? bodyTenantId,
      callerActorId: headerActorId ?? bodyActorId,
    };

    const result = await processOnboardingAction(rawBody, rebacContext, {
      forceDegraded,
    });

    return buildJsonResponse(result.status, result.body);
  };

  return {
    store,
    eventSink,
    processOnboardingAction,
    listTemplates,
    handleGet,
    handleAction,
  };
};

export const defaultOnboardingAdapter = createOnboardingImporterAdapter();

export const handleOnboardingImporterGet = (
  request: Request
): Promise<Response> => {
  return defaultOnboardingAdapter.handleGet(request);
};

export const handleOnboardingImporterAction = (
  request: Request
): Promise<Response> => {
  return defaultOnboardingAdapter.handleAction(request);
};

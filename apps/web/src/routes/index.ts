import { randomUUID } from "node:crypto";
import {
  WEBSHELL_CANONICAL_OWNER,
  WEBSHELL_CONTRACT_CODE,
  WEBSHELL_CONTRACT_ID,
  buildDegradedModeBanner,
  createCloudEventBus,
  createTypedWebshellClient,
  type CloudEventBus,
  type CloudEventEnvelope,
  type DegradedModeBanner,
  type SiblingServiceName,
  type TypedWebshellClient,
} from "../api/typed_client";
import {
  authorizeTenantAccess,
  createApiMcpKeyManager,
  expandRolePermissions,
  guardTenantSwitch,
  type ApiMcpKeyManager,
  type SsoProvider,
  type TenantMembership,
  type VerifiedSession,
  type WorkspaceAction,
  type WorkspaceRole,
} from "../shell/oidc_guard";

export const WORKSPACE_SESSIONS_ENTITY =
  "rj_webstudio_web_workspace_sessions_f38" as const;
export const DTCG_TOKEN_OWNERSHIP_CODE = "OWN-13" as const;

export type StandaloneRouteId =
  | "dashboard"
  | "builder"
  | "tokens"
  | "cms"
  | "publish";

export type StandaloneRouteDefinition = {
  readonly id: StandaloneRouteId;
  readonly pattern: string;
  readonly title: string;
  readonly description: string;
  readonly requiredPermission: WorkspaceAction;
  readonly shortcut: string;
};

export const STANDALONE_ROUTES: readonly StandaloneRouteDefinition[] = [
  {
    id: "dashboard",
    pattern: "/dashboard",
    title: "Dashboard",
    description: "Sites, custom domains, and workspace overview",
    requiredPermission: "workspace:read",
    shortcut: "G D",
  },
  {
    id: "builder",
    pattern: "/builder/:id",
    title: "Visual Builder",
    description: "WYSIWYG canvas, CSS inspector, and R11 multiplayer",
    requiredPermission: "site:write",
    shortcut: "G B",
  },
  {
    id: "tokens",
    pattern: "/tokens",
    title: "Design Tokens",
    description: "W3C DTCG design system tokens (OWN-13)",
    requiredPermission: "tokens:read",
    shortcut: "G T",
  },
  {
    id: "cms",
    pattern: "/cms",
    title: "CMS",
    description: "Structured collections, entries, and content schemas",
    requiredPermission: "cms:read",
    shortcut: "G C",
  },
  {
    id: "publish",
    pattern: "/publish",
    title: "Publish",
    description: "Edge deployments, custom domain SSL, and release history",
    requiredPermission: "site:publish",
    shortcut: "G P",
  },
];

export type RouteMatchResult =
  | {
      readonly matched: true;
      readonly route: StandaloneRouteDefinition;
      readonly params: Readonly<Record<string, string>>;
    }
  | {
      readonly matched: false;
      readonly pathname: string;
    };

export const matchStandaloneRoute = (pathname: string): RouteMatchResult => {
  const normalized = pathname.replace(/\/+$/, "") || "/";

  for (const route of STANDALONE_ROUTES) {
    if (route.pattern === normalized) {
      return {
        matched: true,
        route,
        params: {},
      };
    }

    if (route.pattern === "/builder/:id") {
      const prefix = "/builder/";
      if (normalized.startsWith(prefix)) {
        const id = normalized.slice(prefix.length);
        if (id.length > 0 && !id.includes("/")) {
          return {
            matched: true,
            route,
            params: { id },
          };
        }
      }
    }
  }

  return {
    matched: false,
    pathname: normalized,
  };
};

export type DtcgTokenType =
  | "color"
  | "dimension"
  | "fontFamily"
  | "fontWeight"
  | "duration"
  | "cubicBezier"
  | "number";

export type DtcgToken = {
  readonly $value: string | number;
  readonly $type: DtcgTokenType;
  readonly $description?: string;
};

export type DtcgTokenSet = {
  readonly $schema: "https://design-tokens.github.io/community-group/format/";
  readonly owner: typeof WEBSHELL_CANONICAL_OWNER;
  readonly ownershipCode: typeof DTCG_TOKEN_OWNERSHIP_CODE;
  readonly version: string;
  readonly tokens: Readonly<Record<string, DtcgToken>>;
};

export const getDefaultDtcgTokenSet = (): DtcgTokenSet => {
  return {
    $schema: "https://design-tokens.github.io/community-group/format/",
    owner: WEBSHELL_CANONICAL_OWNER,
    ownershipCode: DTCG_TOKEN_OWNERSHIP_CODE,
    version: "1.0.0",
    tokens: {
      "color.surface.canvas": {
        $value: "#0f1115",
        $type: "color",
        $description: "Primary canvas surface background",
      },
      "color.text.primary": {
        $value: "#f8fafc",
        $type: "color",
        $description: "High-contrast primary foreground text (WCAG AA+)",
      },
      "color.brand.accent": {
        $value: "#2563eb",
        $type: "color",
        $description: "Primary interactive brand accent",
      },
      "space.grid.unit": {
        $value: "4px",
        $type: "dimension",
        $description: "Base layout spacing increment",
      },
      "font.family.ui": {
        $value: "Inter, system-ui, sans-serif",
        $type: "fontFamily",
        $description: "Default UI sans-serif font stack",
      },
      "motion.transition.fast": {
        $value: "120ms",
        $type: "duration",
        $description: "Fast micro-interaction timing",
      },
    },
  };
};

export type DashboardRoutePayload = {
  readonly routeId: "dashboard";
  readonly tenantId: string;
  readonly sites: readonly {
    readonly id: string;
    readonly name: string;
    readonly customDomain: string;
    readonly sslStatus: "active" | "provisioning";
    readonly lastPublishedAt: string;
  }[];
};

export type BuilderRoutePayload = {
  readonly routeId: "builder";
  readonly tenantId: string;
  readonly siteId: string;
  readonly canvas: {
    readonly mode: "wysiwyg";
    readonly breakpoint: "desktop" | "tablet" | "mobile";
    readonly cssInspectorEnabled: true;
  };
  readonly multiplayer: {
    readonly provider: "r11_multiplayer";
    readonly connected: boolean;
    readonly fallbackMode: "local_single_user" | "live_crdt";
    readonly activeCollaborators: number;
  };
};

export type TokensRoutePayload = {
  readonly routeId: "tokens";
  readonly tenantId: string;
  readonly tokenSet: DtcgTokenSet;
};

export type CmsRoutePayload = {
  readonly routeId: "cms";
  readonly tenantId: string;
  readonly collections: readonly {
    readonly id: string;
    readonly slug: string;
    readonly itemCount: number;
    readonly localized: boolean;
  }[];
};

export type PublishRoutePayload = {
  readonly routeId: "publish";
  readonly tenantId: string;
  readonly targets: readonly {
    readonly id: string;
    readonly environment: "preview" | "production";
    readonly domain: string;
    readonly status: "ready" | "deploying";
    readonly edgeRegions: number;
  }[];
};

export type StandaloneRoutePayload =
  | DashboardRoutePayload
  | BuilderRoutePayload
  | TokensRoutePayload
  | CmsRoutePayload
  | PublishRoutePayload;

export type RouteResolutionResult =
  | {
      readonly ok: true;
      readonly status: 200;
      readonly payload: StandaloneRoutePayload;
    }
  | {
      readonly ok: false;
      readonly status: 403 | 404;
      readonly code:
        | "TENANT_ACCESS_DENIED"
        | "INSUFFICIENT_PERMISSION"
        | "ROUTE_NOT_FOUND";
      readonly reason: string;
    };

export const resolveStandaloneRouteHandler = (input: {
  readonly pathname: string;
  readonly session: VerifiedSession;
  readonly targetTenantId: string;
  readonly offlineServices?: readonly SiblingServiceName[];
}): RouteResolutionResult => {
  const matched = matchStandaloneRoute(input.pathname);
  if (!matched.matched) {
    return {
      ok: false,
      status: 404,
      code: "ROUTE_NOT_FOUND",
      reason: `Route '${input.pathname}' is not registered in standalone webshell`,
    };
  }

  const authz = authorizeTenantAccess(
    input.session,
    input.targetTenantId,
    matched.route.requiredPermission
  );
  if (!authz.allowed) {
    return {
      ok: false,
      status: 403,
      code: authz.code,
      reason: authz.reason,
    };
  }

  const offline = new Set<SiblingServiceName>(input.offlineServices ?? []);

  switch (matched.route.id) {
    case "dashboard": {
      return {
        ok: true,
        status: 200,
        payload: {
          routeId: "dashboard",
          tenantId: input.targetTenantId,
          sites: [
            {
              id: "site_marketing_01",
              name: "Marketing Flagship",
              customDomain: "www.example-standalone.dev",
              sslStatus: "active",
              lastPublishedAt: "2026-12-17T12:00:00.000Z",
            },
          ],
        },
      };
    }
    case "builder": {
      const multiplayerOffline = offline.has("r11_multiplayer");
      return {
        ok: true,
        status: 200,
        payload: {
          routeId: "builder",
          tenantId: input.targetTenantId,
          siteId: matched.params.id ?? "default",
          canvas: {
            mode: "wysiwyg",
            breakpoint: "desktop",
            cssInspectorEnabled: true,
          },
          multiplayer: {
            provider: "r11_multiplayer",
            connected: !multiplayerOffline,
            fallbackMode: multiplayerOffline
              ? "local_single_user"
              : "live_crdt",
            activeCollaborators: multiplayerOffline ? 1 : 3,
          },
        },
      };
    }
    case "tokens": {
      return {
        ok: true,
        status: 200,
        payload: {
          routeId: "tokens",
          tenantId: input.targetTenantId,
          tokenSet: getDefaultDtcgTokenSet(),
        },
      };
    }
    case "cms": {
      return {
        ok: true,
        status: 200,
        payload: {
          routeId: "cms",
          tenantId: input.targetTenantId,
          collections: [
            {
              id: "col_articles",
              slug: "articles",
              itemCount: 24,
              localized: true,
            },
            {
              id: "col_changelog",
              slug: "changelog",
              itemCount: 12,
              localized: false,
            },
          ],
        },
      };
    }
    case "publish": {
      return {
        ok: true,
        status: 200,
        payload: {
          routeId: "publish",
          tenantId: input.targetTenantId,
          targets: [
            {
              id: "dep_prod_01",
              environment: "production",
              domain: "www.example-standalone.dev",
              status: "ready",
              edgeRegions: 38,
            },
          ],
        },
      };
    }
  }
};

export type CommandPaletteCategory = "route" | "token" | "action" | "site";

export type CommandPaletteItem = {
  readonly id: string;
  readonly label: string;
  readonly category: CommandPaletteCategory;
  readonly keywords: readonly string[];
  readonly href?: string;
  readonly shortcut?: string;
  readonly requiredPermission: WorkspaceAction;
};

export type CommandPaletteSearchResult = {
  readonly triggerShortcut: "Cmd+K / Ctrl+K";
  readonly query: string;
  readonly items: readonly CommandPaletteItem[];
};

const BASE_COMMAND_PALETTE_ITEMS: readonly CommandPaletteItem[] = [
  ...STANDALONE_ROUTES.map(
    (route): CommandPaletteItem => ({
      id: `route:${route.id}`,
      label: `Go to ${route.title}`,
      category: "route",
      keywords: [route.id, route.pattern, route.title, route.description],
      href:
        route.pattern === "/builder/:id"
          ? "/builder/site_marketing_01"
          : route.pattern,
      shortcut: route.shortcut,
      requiredPermission: route.requiredPermission,
    })
  ),
  {
    id: "action:publish-now",
    label: "Publish Site to Production",
    category: "action",
    keywords: ["publish", "deploy", "release", "edge", "domain"],
    href: "/publish",
    shortcut: "Cmd+Shift+P",
    requiredPermission: "site:publish",
  },
  {
    id: "action:create-api-key",
    label: "Create API or MCP Key",
    category: "action",
    keywords: ["api", "mcp", "key", "token", "security"],
    requiredPermission: "keys:manage",
  },
  {
    id: "action:billing-console",
    label: "Open L1 Billing Console",
    category: "action",
    keywords: ["billing", "invoice", "plan", "seats", "subscription"],
    requiredPermission: "billing:read",
  },
  {
    id: "token:color.brand.accent",
    label: "Token: color.brand.accent (#2563eb)",
    category: "token",
    keywords: ["token", "dtcg", "color", "brand", "accent", "own-13"],
    href: "/tokens",
    requiredPermission: "tokens:read",
  },
];

export const searchCommandPalette = (
  query: string,
  session: VerifiedSession,
  extraItems: readonly CommandPaletteItem[] = []
): CommandPaletteSearchResult => {
  const normalizedQuery = query.trim().toLowerCase();
  const permitted = [...BASE_COMMAND_PALETTE_ITEMS, ...extraItems].filter(
    (item) => session.permissions.includes(item.requiredPermission)
  );

  if (normalizedQuery.length === 0) {
    return {
      triggerShortcut: "Cmd+K / Ctrl+K",
      query,
      items: permitted,
    };
  }

  const scored = permitted
    .map((item) => {
      const labelLower = item.label.toLowerCase();
      let score = 0;
      if (labelLower === normalizedQuery) {
        score += 100;
      } else if (labelLower.startsWith(normalizedQuery)) {
        score += 75;
      } else if (labelLower.includes(normalizedQuery)) {
        score += 50;
      }

      for (const kw of item.keywords) {
        const kwLower = kw.toLowerCase();
        if (kwLower === normalizedQuery) {
          score += 40;
        } else if (kwLower.includes(normalizedQuery)) {
          score += 20;
        }
      }

      return { item, score };
    })
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.item);

  return {
    triggerShortcut: "Cmd+K / Ctrl+K",
    query,
    items: scored,
  };
};

export type OnboardingStepId =
  | "create_workspace"
  | "import_dtcg_tokens"
  | "edit_builder_canvas"
  | "connect_custom_domain"
  | "publish_first_site";

export type OnboardingStep = {
  readonly id: OnboardingStepId;
  readonly title: string;
  readonly estimatedSeconds: number;
  readonly route: string;
  readonly completed: boolean;
};

export type OnboardingChecklistSummary = {
  readonly targetSeconds: 120;
  readonly totalEstimatedSeconds: number;
  readonly remainingSeconds: number;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly completionPercent: number;
  readonly withinTwoMinutes: boolean;
  readonly steps: readonly OnboardingStep[];
};

const DEFAULT_ONBOARDING_STEPS: readonly Omit<OnboardingStep, "completed">[] = [
  {
    id: "create_workspace",
    title: "Create standalone workspace",
    estimatedSeconds: 15,
    route: "/dashboard",
  },
  {
    id: "import_dtcg_tokens",
    title: "Initialize W3C DTCG design tokens",
    estimatedSeconds: 20,
    route: "/tokens",
  },
  {
    id: "edit_builder_canvas",
    title: "Customize landing page in WYSIWYG builder",
    estimatedSeconds: 30,
    route: "/builder/site_marketing_01",
  },
  {
    id: "connect_custom_domain",
    title: "Verify custom domain & SSL",
    estimatedSeconds: 20,
    route: "/dashboard",
  },
  {
    id: "publish_first_site",
    title: "Publish site to global edge",
    estimatedSeconds: 20,
    route: "/publish",
  },
];

export const evaluateOnboardingChecklist = (
  completedStepIds: readonly OnboardingStepId[]
): OnboardingChecklistSummary => {
  const completedSet = new Set<OnboardingStepId>(completedStepIds);
  const steps: OnboardingStep[] = DEFAULT_ONBOARDING_STEPS.map((step) => ({
    ...step,
    completed: completedSet.has(step.id),
  }));

  const totalEstimatedSeconds = steps.reduce(
    (sum, step) => sum + step.estimatedSeconds,
    0
  );
  const remainingSeconds = steps
    .filter((step) => !step.completed)
    .reduce((sum, step) => sum + step.estimatedSeconds, 0);
  const completedCount = steps.filter((step) => step.completed).length;
  const totalCount = steps.length;
  const completionPercent = Math.round((completedCount / totalCount) * 100);

  return {
    targetSeconds: 120,
    totalEstimatedSeconds,
    remainingSeconds,
    completedCount,
    totalCount,
    completionPercent,
    withinTwoMinutes: totalEstimatedSeconds < 120,
    steps,
  };
};

export type L1BillingPlanTier = "free" | "pro" | "team" | "enterprise";

export type L1BillingSummary = {
  readonly tenantId: string;
  readonly planTier: L1BillingPlanTier;
  readonly independentBilling: true;
  readonly p5AtelierDependency: false;
  readonly seatsUsed: number;
  readonly seatsIncluded: number;
  readonly publishedSitesUsed: number;
  readonly publishedSitesLimit: number;
  readonly monthlyPriceUsd: number;
  readonly status: "active" | "trialing" | "past_due";
  readonly renewalDate: string;
};

const BILLING_PLAN_CATALOG: Readonly<
  Record<
    L1BillingPlanTier,
    {
      readonly seatsIncluded: number;
      readonly publishedSitesLimit: number;
      readonly monthlyPriceUsd: number;
    }
  >
> = {
  free: { seatsIncluded: 1, publishedSitesLimit: 1, monthlyPriceUsd: 0 },
  pro: { seatsIncluded: 5, publishedSitesLimit: 10, monthlyPriceUsd: 29 },
  team: { seatsIncluded: 20, publishedSitesLimit: 50, monthlyPriceUsd: 99 },
  enterprise: {
    seatsIncluded: 250,
    publishedSitesLimit: 500,
    monthlyPriceUsd: 499,
  },
};

export const getL1BillingSummary = (
  tenantId: string,
  planTier: L1BillingPlanTier = "pro",
  usage?: { readonly seatsUsed?: number; readonly publishedSitesUsed?: number }
): L1BillingSummary => {
  const catalog = BILLING_PLAN_CATALOG[planTier];
  return {
    tenantId,
    planTier,
    independentBilling: true,
    p5AtelierDependency: false,
    seatsUsed: usage?.seatsUsed ?? 2,
    seatsIncluded: catalog.seatsIncluded,
    publishedSitesUsed: usage?.publishedSitesUsed ?? 1,
    publishedSitesLimit: catalog.publishedSitesLimit,
    monthlyPriceUsd: catalog.monthlyPriceUsd,
    status: "active",
    renewalDate: "2027-01-18T00:00:00.000Z",
  };
};

export type AccessibilityNodeInput = {
  readonly id: string;
  readonly role:
    | "button"
    | "link"
    | "img"
    | "textbox"
    | "heading"
    | "main"
    | "nav";
  readonly accessibleName?: string;
  readonly contrastRatio?: number;
  readonly isLargeText?: boolean;
  readonly keyboardFocusable?: boolean;
  readonly targetWidthPx?: number;
  readonly targetHeightPx?: number;
};

export type AccessibilityViolation = {
  readonly nodeId: string;
  readonly criterion: string;
  readonly severity: "critical" | "serious" | "moderate" | "minor";
  readonly message: string;
};

export type Wcag22Report = {
  readonly standard: "WCAG 2.2 AA";
  readonly passed: boolean;
  readonly criticalCount: number;
  readonly totalViolations: number;
  readonly violations: readonly AccessibilityViolation[];
};

export const validateWcag22AA = (
  nodes: readonly AccessibilityNodeInput[]
): Wcag22Report => {
  const violations: AccessibilityViolation[] = [];

  for (const node of nodes) {
    const requiresName =
      node.role === "button" ||
      node.role === "link" ||
      node.role === "img" ||
      node.role === "textbox";
    if (
      requiresName &&
      (!node.accessibleName || node.accessibleName.trim().length === 0)
    ) {
      violations.push({
        nodeId: node.id,
        criterion: "WCAG 2.2 SC 4.1.2 / 1.1.1",
        severity: "critical",
        message: `Node '${node.id}' (${node.role}) is missing an accessible name or alt text`,
      });
    }

    const interactive =
      node.role === "button" || node.role === "link" || node.role === "textbox";
    if (interactive && node.keyboardFocusable === false) {
      violations.push({
        nodeId: node.id,
        criterion: "WCAG 2.2 SC 2.1.1",
        severity: "critical",
        message: `Interactive node '${node.id}' is not keyboard focusable`,
      });
    }

    if (node.contrastRatio !== undefined) {
      const minRatio = node.isLargeText ? 3.0 : 4.5;
      if (node.contrastRatio < minRatio) {
        violations.push({
          nodeId: node.id,
          criterion: "WCAG 2.2 SC 1.4.3",
          severity: "critical",
          message: `Contrast ratio ${node.contrastRatio}:1 is below AA threshold ${minRatio}:1`,
        });
      }
    }

    if (
      interactive &&
      node.targetWidthPx !== undefined &&
      node.targetHeightPx !== undefined &&
      (node.targetWidthPx < 24 || node.targetHeightPx < 24)
    ) {
      violations.push({
        nodeId: node.id,
        criterion: "WCAG 2.2 SC 2.5.8",
        severity: "serious",
        message: `Target size ${node.targetWidthPx}x${node.targetHeightPx}px is below 24x24px minimum`,
      });
    }
  }

  const criticalCount = violations.filter(
    (v) => v.severity === "critical"
  ).length;
  return {
    standard: "WCAG 2.2 AA",
    passed: criticalCount === 0,
    criticalCount,
    totalViolations: violations.length,
    violations,
  };
};

export type CoreWebVitalsInput = {
  readonly lcpMs: number;
  readonly cls: number;
  readonly inpMs: number;
};

export type CoreWebVitalsReport = {
  readonly passed: boolean;
  readonly budgets: {
    readonly lcpMs: 1200;
    readonly cls: 0.05;
    readonly inpMs: 100;
  };
  readonly checks: {
    readonly lcp: { readonly value: number; readonly passed: boolean };
    readonly cls: { readonly value: number; readonly passed: boolean };
    readonly inp: { readonly value: number; readonly passed: boolean };
  };
};

export const evaluateCoreWebVitals = (
  metrics: CoreWebVitalsInput
): CoreWebVitalsReport => {
  const lcpPassed = metrics.lcpMs < 1200;
  const clsPassed = metrics.cls < 0.05;
  const inpPassed = metrics.inpMs < 100;

  return {
    passed: lcpPassed && clsPassed && inpPassed,
    budgets: {
      lcpMs: 1200,
      cls: 0.05,
      inpMs: 100,
    },
    checks: {
      lcp: { value: metrics.lcpMs, passed: lcpPassed },
      cls: { value: metrics.cls, passed: clsPassed },
      inp: { value: metrics.inpMs, passed: inpPassed },
    },
  };
};

export type LiveJobStatus = "queued" | "running" | "succeeded" | "failed";

export type LiveJobEvent = {
  readonly jobId: string;
  readonly tenantId: string;
  readonly kind: "publish" | "token_sync" | "cms_index" | "a11y_audit";
  readonly status: LiveJobStatus;
  readonly progressPercent: number;
  readonly message: string;
  readonly timestamp: string;
};

export type LiveEventStream = {
  readonly publishJob: (job: Omit<LiveJobEvent, "timestamp">) => {
    readonly job: LiveJobEvent;
    readonly sseChunk: string;
  };
  readonly getJobs: (tenantId: string) => readonly LiveJobEvent[];
  readonly formatCloudEventAsSse: (event: CloudEventEnvelope) => string;
};

export const createLiveEventStream = (
  eventBus: CloudEventBus
): LiveEventStream => {
  const jobs: LiveJobEvent[] = [];

  const publishJob: LiveEventStream["publishJob"] = (input) => {
    const job: LiveJobEvent = {
      ...input,
      timestamp: new Date().toISOString(),
    };
    jobs.push(job);

    const cloudEvent = eventBus.emit({
      tenantId: job.tenantId,
      subject: `job.${job.kind}.${job.status}`,
      data: {
        jobId: job.jobId,
        kind: job.kind,
        status: job.status,
        progressPercent: job.progressPercent,
        message: job.message,
      },
    });

    const sseChunk = `id: ${cloudEvent.id}\nevent: ${cloudEvent.type}\ndata: ${JSON.stringify(job)}\n\n`;
    return { job, sseChunk };
  };

  const getJobs: LiveEventStream["getJobs"] = (tenantId) => {
    return jobs.filter((job) => job.tenantId === tenantId);
  };

  const formatCloudEventAsSse: LiveEventStream["formatCloudEventAsSse"] = (
    event
  ) => {
    return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
  };

  return {
    publishJob,
    getJobs,
    formatCloudEventAsSse,
  };
};

export type WorkspaceSessionPrefs = {
  readonly theme: "dark" | "light" | "system";
  readonly sidebarCollapsed: boolean;
  readonly lastRoute: string;
  readonly completedOnboardingSteps: readonly OnboardingStepId[];
  readonly activePlanTier: L1BillingPlanTier;
};

export type WorkspaceSessionRowF38 = {
  readonly id: string;
  readonly tenant_id: string;
  readonly user_id: string;
  readonly prefs_jsonb: WorkspaceSessionPrefs;
  readonly updated_at: string;
};

export type WorkspaceSessionStore = {
  readonly getByTenantAndUser: (
    tenantId: string,
    userId: string
  ) => WorkspaceSessionRowF38 | null;
  readonly upsert: (input: {
    readonly tenantId: string;
    readonly userId: string;
    readonly prefsPatch?: Partial<WorkspaceSessionPrefs>;
  }) => WorkspaceSessionRowF38;
  readonly listByTenant: (
    tenantId: string
  ) => readonly WorkspaceSessionRowF38[];
  readonly clear: () => void;
};

const DEFAULT_PREFS: WorkspaceSessionPrefs = {
  theme: "dark",
  sidebarCollapsed: false,
  lastRoute: "/dashboard",
  completedOnboardingSteps: ["create_workspace"],
  activePlanTier: "pro",
};

export const createWorkspaceSessionStore = (): WorkspaceSessionStore => {
  const records = new Map<string, WorkspaceSessionRowF38>();

  const makeKey = (tenantId: string, userId: string): string => {
    return `${tenantId}:${userId}`;
  };

  const getByTenantAndUser: WorkspaceSessionStore["getByTenantAndUser"] = (
    tenantId,
    userId
  ) => {
    return records.get(makeKey(tenantId, userId)) ?? null;
  };

  const upsert: WorkspaceSessionStore["upsert"] = (input) => {
    const key = makeKey(input.tenantId, input.userId);
    const existing = records.get(key);
    const mergedPrefs: WorkspaceSessionPrefs = {
      ...(existing ? existing.prefs_jsonb : DEFAULT_PREFS),
      ...(input.prefsPatch ?? {}),
    };
    const row: WorkspaceSessionRowF38 = {
      id: existing ? existing.id : `ws_sess_${randomUUID()}`,
      tenant_id: input.tenantId,
      user_id: input.userId,
      prefs_jsonb: mergedPrefs,
      updated_at: new Date().toISOString(),
    };
    records.set(key, row);
    return row;
  };

  const listByTenant: WorkspaceSessionStore["listByTenant"] = (tenantId) => {
    const result: WorkspaceSessionRowF38[] = [];
    for (const row of records.values()) {
      if (row.tenant_id === tenantId) {
        result.push(row);
      }
    }
    return result;
  };

  const clear = (): void => {
    records.clear();
  };

  return {
    getByTenantAndUser,
    upsert,
    listByTenant,
    clear,
  };
};

type BootstrapRuntime = {
  readonly sessionStore: WorkspaceSessionStore;
  readonly eventBus: CloudEventBus;
  readonly client: TypedWebshellClient;
  readonly keyManager: ApiMcpKeyManager;
  readonly liveStream: LiveEventStream;
};

const createBootstrapRuntime = (): BootstrapRuntime => {
  const eventBus = createCloudEventBus();
  return {
    sessionStore: createWorkspaceSessionStore(),
    eventBus,
    client: createTypedWebshellClient({ eventBus }),
    keyManager: createApiMcpKeyManager(),
    liveStream: createLiveEventStream(eventBus),
  };
};

let activeRuntime: BootstrapRuntime = createBootstrapRuntime();

export const resetStandaloneBootstrapRuntime = (): void => {
  activeRuntime = createBootstrapRuntime();
};

export const getStandaloneBootstrapRuntime = (): BootstrapRuntime => {
  return activeRuntime;
};

const parseRolesHeader = (raw: string | null): readonly WorkspaceRole[] => {
  if (!raw || raw.trim().length === 0) {
    return ["owner"];
  }
  const allowed: readonly WorkspaceRole[] = [
    "owner",
    "admin",
    "editor",
    "viewer",
    "billing_admin",
    "mcp_agent",
  ];
  const parsed = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part): part is WorkspaceRole =>
      allowed.includes(part as WorkspaceRole)
    );
  return parsed.length > 0 ? parsed : ["viewer"];
};

const parseProviderHeader = (raw: string | null): SsoProvider => {
  if (raw === "saml" || raw === "passkey" || raw === "oidc") {
    return raw;
  }
  return "oidc";
};

const parseOfflineServicesHeader = (
  raw: string | null
): readonly SiblingServiceName[] => {
  if (!raw || raw.trim().length === 0) {
    return [];
  }
  const known: readonly SiblingServiceName[] = [
    "r11_multiplayer",
    "r08_cms_sync",
    "r14_edge_analytics",
    "r19_billing_webhook",
  ];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry): entry is SiblingServiceName =>
      known.includes(entry as SiblingServiceName)
    );
};

const buildSessionFromRequest = (
  request: Request
): {
  readonly session: VerifiedSession;
  readonly targetTenantId: string;
} | null => {
  const sessionTenantId = request.headers.get("x-session-tenant-id")?.trim();
  const requestedTenantId =
    request.headers.get("x-tenant-id")?.trim() ??
    new URL(request.url).searchParams.get("tenantId")?.trim() ??
    sessionTenantId;
  const userId = request.headers.get("x-user-id")?.trim();

  if (!requestedTenantId || !userId) {
    return null;
  }

  const effectiveSessionTenant = sessionTenantId ?? requestedTenantId;
  const roles = parseRolesHeader(request.headers.get("x-roles"));
  const provider = parseProviderHeader(request.headers.get("x-sso-provider"));
  const mfaVerified = request.headers.get("x-mfa-verified") !== "false";

  const now = Date.now();
  const session: VerifiedSession = {
    sessionId:
      request.headers.get("x-session-id")?.trim() || `sess_${randomUUID()}`,
    userId,
    email:
      request.headers.get("x-user-email")?.trim() ||
      `${userId}@standalone.webstudio.dev`,
    tenantId: effectiveSessionTenant,
    provider,
    issuer: "https://auth.webstudio.standalone",
    roles,
    permissions: expandRolePermissions(roles),
    mfaVerified,
    issuedAt: now,
    expiresAt: now + 3_600_000,
  };

  return {
    session,
    targetTenantId: requestedTenantId,
  };
};

const jsonResponse = (body: unknown, status: number): Response => {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "x-webshell-contract": WEBSHELL_CONTRACT_ID,
      "x-canonical-owner": WEBSHELL_CANONICAL_OWNER,
    },
  });
};

export const handleStandaloneWebBootstrapLoader = async (
  request: Request
): Promise<Response> => {
  const extracted = buildSessionFromRequest(request);
  if (!extracted) {
    return jsonResponse(
      {
        ok: false,
        code: "UNAUTHORIZED",
        reason: "Missing required x-tenant-id and x-user-id headers",
      },
      401
    );
  }

  const { session, targetTenantId } = extracted;
  const authz = authorizeTenantAccess(
    session,
    targetTenantId,
    "workspace:read"
  );
  if (!authz.allowed) {
    return jsonResponse(
      {
        ok: false,
        code: authz.code,
        reason: authz.reason,
      },
      403
    );
  }

  const row = activeRuntime.sessionStore.upsert({
    tenantId: targetTenantId,
    userId: session.userId,
  });

  const offlineServices = parseOfflineServicesHeader(
    request.headers.get("x-offline-services")
  );
  const degradedBanner: DegradedModeBanner =
    buildDegradedModeBanner(offlineServices);
  const onboarding = evaluateOnboardingChecklist(
    row.prefs_jsonb.completedOnboardingSteps
  );
  const billing = getL1BillingSummary(
    targetTenantId,
    row.prefs_jsonb.activePlanTier
  );

  const event = activeRuntime.eventBus.emit({
    tenantId: targetTenantId,
    subject: "session.bootstrap.loaded",
    data: {
      sessionRecordId: row.id,
      userId: session.userId,
      provider: session.provider,
      degradedActive: degradedBanner.active,
    },
  });

  return jsonResponse(
    {
      ok: true,
      contract: WEBSHELL_CONTRACT_ID,
      contractCode: WEBSHELL_CONTRACT_CODE,
      canonicalOwner: WEBSHELL_CANONICAL_OWNER,
      entity: WORKSPACE_SESSIONS_ENTITY,
      p5AtelierDependency: false,
      sessionRecord: row,
      auth: {
        userId: session.userId,
        tenantId: session.tenantId,
        provider: session.provider,
        roles: session.roles,
        permissions: session.permissions,
      },
      routes: STANDALONE_ROUTES,
      dtcgTokens: getDefaultDtcgTokenSet(),
      onboarding,
      billing,
      degradedBanner,
      emittedEvent: event,
    },
    200
  );
};

type BootstrapActionBody = {
  readonly intent?: "update_prefs" | "switch_tenant";
  readonly prefs?: Partial<WorkspaceSessionPrefs>;
  readonly targetTenantId?: string;
  readonly memberships?: readonly TenantMembership[];
};

export const handleStandaloneWebBootstrapAction = async (
  request: Request
): Promise<Response> => {
  const extracted = buildSessionFromRequest(request);
  if (!extracted) {
    return jsonResponse(
      {
        ok: false,
        code: "UNAUTHORIZED",
        reason: "Missing required x-tenant-id and x-user-id headers",
      },
      401
    );
  }

  const { session, targetTenantId } = extracted;
  const authz = authorizeTenantAccess(
    session,
    targetTenantId,
    "workspace:write"
  );
  if (!authz.allowed) {
    return jsonResponse(
      {
        ok: false,
        code: authz.code,
        reason: authz.reason,
      },
      403
    );
  }

  let body: BootstrapActionBody;
  try {
    body = (await request.json()) as BootstrapActionBody;
  } catch {
    return jsonResponse(
      {
        ok: false,
        code: "INVALID_JSON",
        reason: "Request body must be valid JSON",
      },
      400
    );
  }

  if (body.intent === "switch_tenant") {
    const nextTenant = body.targetTenantId ?? "";
    const switchResult = guardTenantSwitch(
      session,
      nextTenant,
      body.memberships ?? []
    );
    if (!switchResult.allowed) {
      return jsonResponse(
        {
          ok: false,
          code: switchResult.code,
          reason: switchResult.reason,
        },
        403
      );
    }

    const event = activeRuntime.eventBus.emit({
      tenantId: nextTenant,
      subject: "session.tenant.switched",
      data: {
        userId: session.userId,
        previousTenantId: switchResult.previousTenantId,
        nextTenantId: switchResult.nextTenantId,
        activeRole: switchResult.activeRole,
      },
    });

    return jsonResponse(
      {
        ok: true,
        contract: WEBSHELL_CONTRACT_ID,
        entity: WORKSPACE_SESSIONS_ENTITY,
        switchResult,
        emittedEvent: event,
      },
      200
    );
  }

  const idempotencyKey =
    request.headers.get("idempotency-key")?.trim() || `auto_${randomUUID()}`;

  const execution = await activeRuntime.client.executeIdempotent(
    {
      tenantId: targetTenantId,
      idempotencyKey,
      method: "POST",
      path: "/api/v2/session/bootstrap",
      payload: body.prefs ?? {},
    },
    async () => {
      const updatedRow = activeRuntime.sessionStore.upsert({
        tenantId: targetTenantId,
        userId: session.userId,
        prefsPatch: body.prefs,
      });

      const event = activeRuntime.eventBus.emit({
        tenantId: targetTenantId,
        subject: "session.bootstrap.updated",
        data: {
          sessionRecordId: updatedRow.id,
          userId: session.userId,
          updatedAt: updatedRow.updated_at,
        },
      });

      return {
        status: 200,
        data: {
          ok: true,
          contract: WEBSHELL_CONTRACT_ID,
          entity: WORKSPACE_SESSIONS_ENTITY,
          sessionRecord: updatedRow,
          onboarding: evaluateOnboardingChecklist(
            updatedRow.prefs_jsonb.completedOnboardingSteps
          ),
          emittedEvent: event,
        },
      };
    }
  );

  if (!execution.ok) {
    return jsonResponse(
      {
        ok: false,
        code: execution.code,
        reason: execution.reason,
      },
      execution.status
    );
  }

  return jsonResponse(
    {
      ...execution.data,
      idempotencyReplay: execution.idempotencyReplay,
    },
    execution.status
  );
};

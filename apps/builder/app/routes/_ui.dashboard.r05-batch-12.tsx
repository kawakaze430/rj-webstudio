import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH12_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F56",
    title: "R18 Conversion-Optimized Scheduling & Routing Blocks",
    summary:
      "Zero-iframe Shadow-DOM booking blocks inheriting 100% of R05 CSS design tokens with UTM pass-through and deterministic CRM routing.",
    endpoint: "/api/v2/scheduling-blocks",
    roadmapAlias:
      "/api/v2/rj_webstudio/r18-conversion-optimized-scheduling-routing-blocks",
    samplePayload: {
      blockSlug: "enterprise-demo",
      calendarProvider: "calcom-r18",
      eventTypeSlug: "30min-demo",
      routingRule: "territory-weighted",
      assignees: [
        { repId: "rep-us-1", weight: 3, territory: "us-west" },
        { repId: "rep-eu-1", weight: 2, territory: "eu-central" },
      ],
      designTokens: {
        "--color-primary": "#2563eb",
        "--radius-md": "10px",
      },
      utmParams: {
        utm_source: "linkedin",
        utm_campaign: "q4-enterprise",
      },
      leadTerritory: "us-west",
      expectedSlotLoadMs: 115,
    },
  },
  {
    id: "R05-F57",
    title: "R22 Native Forms, Surveys & R26 Lead Capture Blocks",
    summary:
      "Multi-step conditional forms & surveys with DAG cycle protection, live R26 CRM field mapping, and honeypot spam guard.",
    endpoint: "/api/v2/native-forms",
    roadmapAlias:
      "/api/v2/rj_webstudio/r22-native-forms-surveys-r26-lead-capture-blocks",
    samplePayload: {
      formSlug: "onboarding-lead-capture",
      steps: [
        {
          id: "step-contact",
          title: "Contact Info",
          nextStepId: "step-qualify",
        },
        { id: "step-qualify", title: "Qualification", nextStepId: null },
      ],
      r26CrmMapping: {
        workEmail: "lead.email",
        companySize: "account.employee_band",
      },
      designTokens: {
        "--form-accent": "#0f62fe",
        "--form-bg": "#ffffff",
      },
      honeypotField: "_hp_trap",
      expectedSubmitMs: 92,
    },
  },
  {
    id: "R05-F58",
    title: "Visual Schema.org & JSON-LD Knowledge Graph Editor",
    summary:
      "AST compiler for Product/FAQ/Article/Event JSON-LD graphs with automatic @id entity linking and Schema.org validation.",
    endpoint: "/api/v2/json-ld-graphs",
    roadmapAlias:
      "/api/v2/rj_webstudio/visual-schema-org-json-ld-knowledge-graph-editor",
    samplePayload: {
      pageSlug: "pricing",
      baseUrl: "https://atelier.studio",
      entities: [
        {
          id: "org-main",
          type: "Organization",
          fields: { name: "Atelier Studio" },
        },
        {
          id: "prod-pro",
          type: "Product",
          fields: { name: "RJ Webstudio Pro", sku: "R05-PRO" },
          refs: ["org-main"],
        },
      ],
    },
  },
  {
    id: "R05-F59",
    title: "GEO (llms.txt) & Agent-Readable Markdown Twin",
    summary:
      "Compiles /llms.txt, /llms-full.txt, per-route .md twins, and robots.txt AI-crawler directives with PII/secret redaction.",
    endpoint: "/api/v2/geo-markdown-twins",
    roadmapAlias:
      "/api/v2/rj_webstudio/geo-llms-txt-agent-readable-markdown-twin",
    samplePayload: {
      siteName: "Atelier Webstudio Docs",
      siteUrl: "https://docs.atelier.studio",
      siteSummary:
        "Visual web builder with edge SSR and native GEO compilation.",
      aiCrawlerPolicy: "selective",
      routes: [
        {
          path: "/pricing",
          title: "Pricing",
          summary: "Transparent plans for teams and enterprises.",
          htmlContent: "<h1>Pricing</h1><p>Start free or upgrade to Pro.</p>",
          allowAiCrawler: true,
        },
        {
          path: "/internal-preview",
          title: "Internal Draft",
          summary: "Private staging page.",
          htmlContent: "<p>Internal notes</p>",
          allowAiCrawler: false,
        },
      ],
    },
  },
  {
    id: "R05-F60",
    title: "WCAG 2.2 AAA Visual Auditor & Auto-Remediator",
    summary:
      "Real WCAG 2.2 relative luminance & APCA-W3 contrast auditor with focus-trap detection and 1-click CSS token auto-remediation.",
    endpoint: "/api/v2/wcag-auditor",
    roadmapAlias:
      "/api/v2/rj_webstudio/wcag-2-2-aaa-visual-auditor-auto-remediator",
    samplePayload: {
      pageSlug: "landing-hero",
      targetLevel: "AAA",
      autoRemediate: true,
      elements: [
        {
          id: "hero-cta",
          role: "button",
          fgHex: "#94a3b8",
          bgHex: "#ffffff",
          tokenName: "--cta-text",
          hasAriaLabel: true,
          targetWidthPx: 140,
          targetHeightPx: 48,
          tabIndex: 0,
        },
      ],
    },
  },
];

const R05Batch12Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={12}
    title="Batch 12 — Conversion, Forms, JSON-LD, GEO & WCAG 2.2 AAA (R05-F56–R05-F60)"
    subtitle="Full authenticated CRUD, optimistic locking (PUT 409), live SSE streaming, and CloudEvents/artifact inspection."
    features={BATCH12_FEATURES}
  />
);

export default R05Batch12Dashboard;

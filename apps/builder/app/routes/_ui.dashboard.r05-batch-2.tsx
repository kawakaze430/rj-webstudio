import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_2_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F06",
    title: "Core Web Vitals Optimizer",
    summary:
      "Track LCP, CLS, INP, and TTFB metrics to evaluate Core Web Vitals optimization records.",
    endpoint: "/api/v2/cwv-optimizer",
    roadmapAlias: "/api/v2/rj_webstudio/core-web-vitals-optimizer",
    samplePayload: {
      routePath: "/",
      lcpMs: 1850,
      clsScore: 0.04,
      inpMs: 110,
      ttfbMs: 320,
      weight: 1.5,
      estimatedDatasetRows: 250000,
    },
  },
  {
    id: "R05-F07",
    title: "Multi-Brand Theme Switcher",
    summary:
      "Manage brand-specific theme modes, CSS variable overrides, and multi-channel targets.",
    endpoint: "/api/v2/multi-brand-themes",
    roadmapAlias: "/api/v2/rj_webstudio/multi-brand-theme-switcher",
    samplePayload: {
      brandSlug: "atelier-enterprise",
      themeMode: "dark",
      tokenOverrides: {
        "--color-bg": "#0f172a",
        "--color-fg": "#f8fafc",
      },
      targetChannels: ["web", "docs"],
    },
  },
  {
    id: "R05-F08",
    title: "Embeddable Micro-Frontend Exporter",
    summary:
      "Export sandboxed micro-frontend bundles with origin allowlists, ABI versioning, and resource quotas.",
    endpoint: "/api/v2/mfe-exporter",
    roadmapAlias: "/api/v2/rj_webstudio/embeddable-micro-frontend-exporter",
    samplePayload: {
      bundleSlug: "pricing-widget",
      targetFormat: "web-component",
      abiVersion: "1.1",
      allowedOrigins: ["https://app.atelier.example"],
      cpuQuotaMs: 250,
      memoryLimitMb: 64,
      capabilities: ["render", "events"],
      entryCode: "export const mount = (el) => { el.textContent = 'Ready'; };",
    },
  },
  {
    id: "R05-F09",
    title: "R22 Authzed ReBAC & Tenant Isolation",
    summary:
      "Evaluate relationship-based access control tuples and enforce strict tenant isolation checks.",
    endpoint: "/api/v2/rebac-isolation",
    roadmapAlias: "/api/v2/rj_webstudio/r22-authzed-rebac-tenant-isolation",
    samplePayload: {
      resourceType: "project",
      resourceId: "proj-alpha",
      relation: "editor",
      subjectType: "user",
      subjectId: "user-001",
      permissionCheck: "edit",
    },
  },
  {
    id: "R05-F10",
    title: "R38 Unified AI Router & DLP Guardrails",
    summary:
      "Route AI prompts across model candidates under cost, latency, and DLP redaction guardrails.",
    endpoint: "/api/v2/ai-router",
    roadmapAlias: "/api/v2/rj_webstudio/r38-unified-ai-router-dlp-guardrails",
    samplePayload: {
      modelCandidates: [
        {
          modelId: "gemini-2.5-flash",
          provider: "google",
          costPer1kUsd: 0.0005,
          p95LatencyMs: 220,
          qualityScore: 0.91,
        },
        {
          modelId: "gemini-2.5-pro",
          provider: "google",
          costPer1kUsd: 0.005,
          p95LatencyMs: 650,
          qualityScore: 0.97,
        },
      ],
      promptText: "Summarize layout accessibility improvements.",
      maxCostUsd: 0.01,
      maxLatencyMs: 1000,
      dlpMode: "redact",
    },
  },
];

const R05Batch2Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={2}
    title="R05 Production Control Plane — Batch 2 (F06–F10)"
    subtitle="Core Web Vitals optimization, multi-brand themes, micro-frontend exporting, ReBAC tenant isolation, and unified AI routing with DLP guardrails."
    features={BATCH_2_FEATURES}
  />
);

export default R05Batch2Dashboard;

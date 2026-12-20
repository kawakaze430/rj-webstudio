import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH7_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F31",
    title: "Air-Gapped Sovereign Docker/Helm Bundle",
    summary:
      "Package signed container digests and Helm charts for air-gapped sovereign cluster deployments with GitOps traceability.",
    endpoint: "/api/v2/sovereign-bundle",
    roadmapAlias:
      "/api/v2/rj_webstudio/air-gapped-sovereign-docker-helm-bundle",
    samplePayload: {
      releaseTag: "v2026.12.19-sovereign",
      helmChartVersion: "1.4.0",
      clusterNamespace: "atelier-sovereign",
      gitOpsCommitSha: "afed205",
      airGapped: true,
      images: [
        {
          name: "registry.local/atelier/builder",
          digest:
            "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
        },
      ],
      estimatedBootMs: 42000,
    },
  },
  {
    id: "R05-F32",
    title: "Sandboxed Plugin & Marketplace Hook Runtime",
    summary:
      "Register capability-scoped marketplace plugins and enforce execution timeouts for publish validation hooks.",
    endpoint: "/api/v2/plugin-runtime",
    roadmapAlias:
      "/api/v2/rj_webstudio/sandboxed-plugin-marketplace-hook-runtime",
    samplePayload: {
      pluginId: "atelier.seo-inspector",
      version: "1.2.0",
      hookName: "onPublishValidate",
      capabilities: ["canvas:read", "tokens:read"],
      timeoutMs: 12,
    },
  },
  {
    id: "R05-F33",
    title: "Full i18n, RTL & Regional Compliance Pack",
    summary:
      "Manage localized message catalogs with RTL support and attach regional compliance regimes such as GDPR and DPDP.",
    endpoint: "/api/v2/i18n-pack",
    roadmapAlias: "/api/v2/rj_webstudio/full-i18n-rtl-regional-compliance-pack",
    samplePayload: {
      locale: "ar-SA",
      complianceRegimes: ["GDPR", "DPDP"],
      messages: {
        "hero.title": "مرحبا {name}",
        "cta.publish": "نشر الموقع",
      },
    },
  },
  {
    id: "R05-F34",
    title: "Offline-First Responsive PWA & Push Alerts",
    summary:
      "Synchronize offline mutation queues from PWA devices while tracking manifest, service worker, and cache readiness.",
    endpoint: "/api/v2/pwa-offline",
    roadmapAlias:
      "/api/v2/rj_webstudio/offline-first-responsive-pwa-push-alerts",
    samplePayload: {
      deviceId: "pwa-device-01",
      previousCursor: 0,
      mutations: [{ opId: "op-1", entityType: "page", op: "upsert", seq: 1 }],
      manifestReady: true,
      serviceWorkerReady: true,
      httpsEnabled: true,
      offlineCacheReady: true,
    },
  },
  {
    id: "R05-F35",
    title: "Self-Optimizing Autonomous Domain Agent v2",
    summary:
      "Plan and execute bounded multi-step optimization DAGs with explicit step limits and token budgets.",
    endpoint: "/api/v2/autonomous-agent",
    roadmapAlias:
      "/api/v2/rj_webstudio/self-optimizing-autonomous-domain-agent-v2",
    samplePayload: {
      goal: "Optimize landing page accessibility and LCP",
      maxSteps: 6,
      tokenBudget: 8000,
      steps: [
        { id: "s1", phase: "plan", estimatedTokens: 600 },
        { id: "s2", phase: "act", estimatedTokens: 900 },
      ],
      edges: [{ from: "s1", to: "s2" }],
    },
  },
];

const R05Batch7Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={7}
    title="R05 Batch 7 Production Workspace"
    subtitle="Sovereign packaging, sandboxed plugin runtime, i18n/RTL compliance packs, offline-first PWA sync, and autonomous agent v2 (R05-F31..R05-F35)."
    features={BATCH7_FEATURES}
  />
);

export default R05Batch7Dashboard;

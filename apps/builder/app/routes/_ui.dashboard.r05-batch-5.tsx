import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_5_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F21",
    title: "Edge Caching & Singleflight",
    summary:
      "Configure edge cache keys, SWR windows, and singleflight coalescing (>= 40% P95 latency reduction).",
    endpoint: "/api/v2/edge-caching",
    roadmapAlias: "/api/v2/rj_webstudio/edge-caching-singleflight",
    samplePayload: {
      cacheKey: "page:/pricing:v1",
      originRoute: "/pricing",
      ttlSeconds: 300,
      staleWhileRevalidateSec: 60,
      baselineP95Ms: 220,
      edgeP95Ms: 65,
      concurrentRequests: 64,
    },
  },
  {
    id: "R05-F22",
    title: "R11 CRDT Multiplayer",
    summary:
      "Reconcile concurrent CRDT state vectors for real-time multiplayer editing (< 40ms P95, 25 editors).",
    endpoint: "/api/v2/crdt-multiplayer",
    roadmapAlias: "/api/v2/rj_webstudio/r11-crdt-multiplayer",
    samplePayload: {
      documentId: "doc-home-01",
      roomId: "room-atelier-01",
      stateVector: { "client-1": 12, "client-2": 9 },
      incomingVector: { "client-1": 14, "client-3": 5 },
      activeEditors: 25,
    },
  },
  {
    id: "R05-F23",
    title: "R37 Embedded Analytics",
    summary:
      "Provision embedded analytics dashboards with widget sets, cache TTL, and cron schedules (< 250ms P95).",
    endpoint: "/api/v2/embedded-analytics",
    roadmapAlias: "/api/v2/rj_webstudio/r37-embedded-analytics",
    samplePayload: {
      dashboardId: "exec-overview-q4",
      widgetIds: ["w-cwv", "w-conversions", "w-traffic"],
      ttlSeconds: 300,
      scheduleCron: "0 9 * * 1",
    },
  },
  {
    id: "R05-F24",
    title: "R01 Deterministic PDF Export",
    summary:
      "Render deterministic PDF/A documents from HTML templates with page-format guarantees (< 900ms P95).",
    endpoint: "/api/v2/pdf-export",
    roadmapAlias: "/api/v2/rj_webstudio/r01-deterministic-pdf-export",
    samplePayload: {
      templateName: "q4-executive-brief",
      htmlSource:
        "<main><h1>Executive Brief</h1><p>Deterministic PDF/A.</p></main>",
      pdfProfile: "PDF/A-2b",
      pageFormat: "A4",
    },
  },
  {
    id: "R05-F25",
    title: "R16 Feature Flags SDK",
    summary:
      "Evaluate weighted rollout feature flags and kill-switch overrides locally (< 2ms evaluation).",
    endpoint: "/api/v2/feature-flags",
    roadmapAlias: "/api/v2/rj_webstudio/r16-feature-flags-sdk",
    samplePayload: {
      flagKey: "canvas.subgrid.v2",
      subjectKey: "user-42",
      rolloutPercentage: 50,
      variants: [
        { key: "control", weight: 50 },
        { key: "treatment", weight: 50 },
      ],
      killSwitchEnabled: false,
    },
  },
];

const R05Batch5Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={5}
    title="R05 Production Control Plane — Batch 5 (F21–F25)"
    subtitle="Edge caching and singleflight, CRDT multiplayer collaboration, embedded analytics, deterministic PDF/A export, and feature flags SDK."
    features={BATCH_5_FEATURES}
  />
);

export default R05Batch5Dashboard;

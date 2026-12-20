import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH14_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F66",
    title: "R01 Branded PDF & Print-Stylesheet Compiler",
    summary:
      "Author @media print layouts with @page bleed/margins, exact pagination matching, and signed R01 POST /v1/pdf/render delegation (<3s SLA).",
    endpoint: "/api/v2/print-pdf",
    roadmapAlias:
      "/api/v2/rj_webstudio/r01-branded-pdf-print-stylesheet-compiler",
    samplePayload: {
      documentTitle: "2027 Enterprise Case Study Brochure",
      pageSize: "A4",
      orientation: "portrait",
      marginMm: 15,
      bleedMm: 3,
      brandPalette: { primaryHex: "#111827", accentHex: "#4f46e5" },
      sections: [
        {
          sectionId: "cover",
          heading: "Executive Overview",
          breakBefore: "auto",
          estimatedPages: 1,
        },
        {
          sectionId: "metrics",
          heading: "ROI Benchmarks",
          breakBefore: "always",
          estimatedPages: 2,
        },
      ],
      expectedRenderMs: 1450,
    },
  },
  {
    id: "R05-F67",
    title: "R07 Privacy-First Heatmaps & Funnel Telemetry Overlay",
    summary:
      "In-canvas R07 click-density, scroll-depth, and rage-click overlay with <1KB beacon guard, 100% selector-to-node matching, and zero-PII enforcement.",
    endpoint: "/api/v2/heatmap-overlay",
    roadmapAlias:
      "/api/v2/rj_webstudio/r07-privacy-first-heatmaps-funnel-telemetry-overlay",
    samplePayload: {
      overlayName: "pricing-conversion-q2",
      pageRoute: "/pricing",
      deviceFilter: "desktop",
      experimentId: "exp-hero-cta-v4",
      beaconBytes: 680,
      canvasNodes: [
        { nodeId: "node-hero-cta", selector: "[data-r05='hero-cta']" },
        { nodeId: "node-pro-plan", selector: "[data-r05='pro-plan']" },
      ],
      hotspots: [
        {
          selector: "[data-r05='hero-cta']",
          clicks: 420,
          rageClicks: 4,
          scrollDepthPct: 22,
        },
        {
          selector: "[data-r05='pro-plan']",
          clicks: 195,
          rageClicks: 2,
          scrollDepthPct: 68,
        },
      ],
      piiFields: [],
    },
  },
  {
    id: "R05-F68",
    title: "Sovereign Air-Gapped & Zero-Runtime Static Exporter",
    summary:
      "Compile zero-dependency HTML/CSS/SVG bundles with 0 external requests, real SHA-384 SRI hashes, and CycloneDX 1.5 SBOM for S3/Nginx/gov intranets.",
    endpoint: "/api/v2/sovereign-export",
    roadmapAlias:
      "/api/v2/rj_webstudio/sovereign-air-gapped-zero-runtime-static-exporter",
    samplePayload: {
      bundleName: "gov-portal-v1",
      targetEnvironment: "gov-intranet",
      strictAirGap: true,
      localFontSubsets: ["inter-latin-subset.woff2"],
      files: [
        {
          path: "index.html",
          mimeType: "text/html",
          content:
            "<!doctype html><html><head><link rel='stylesheet' href='./styles.css'></head><body><h1>Sovereign Portal</h1></body></html>",
        },
        {
          path: "styles.css",
          mimeType: "text/css",
          content: "body { font-family: 'Inter', sans-serif; margin: 0; }",
        },
      ],
    },
  },
  {
    id: "R05-F69",
    title: "Visual WebGL / CSS 3D & Rive Interactive Canvas",
    summary:
      "Embed Rive WASM / Three.js / Spline / CSS 3D scenes bound to scroll & hover DOM tokens with IntersectionObserver lazy-hydration, R17 fallback, and 60fps SLA.",
    endpoint: "/api/v2/webgl-rive-canvas",
    roadmapAlias:
      "/api/v2/rj_webstudio/visual-webgl-css-3d-rive-interactive-canvas",
    samplePayload: {
      sceneName: "hero-orb-showcase",
      runtimeEngine: "rive-wasm",
      placement: "below-fold",
      lazyHydrate: true,
      r17StaticFallbackUrl:
        "https://cdn.atelier.studio/r17/hero-orb-poster.webp",
      stateMachineBindings: [
        {
          domToken: "--scroll-progress",
          trigger: "scroll",
          targetInput: "orbRotation",
        },
        {
          domToken: "--card-hover",
          trigger: "hover",
          targetInput: "glowIntensity",
        },
      ],
      estimatedFrameTimeMs: 11.2,
      estimatedLcpDeltaMs: 0,
    },
  },
  {
    id: "R05-F70",
    title: "Visual Design-System Documentation & Storybook Sync",
    summary:
      "Auto-publish interactive styleguides and Storybook CSF3 stories from R05 tokens/components with DAG cycle detection and 100% component parity.",
    endpoint: "/api/v2/design-system-sync",
    roadmapAlias:
      "/api/v2/rj_webstudio/visual-design-system-documentation-storybook-sync",
    samplePayload: {
      systemName: "atelier-core-ds",
      storybookVersion: "csf3-8.x",
      tokens: {
        "--color-primary": "#4f46e5",
        "--radius-md": "8px",
      },
      components: [
        {
          name: "Button",
          props: [
            {
              name: "variant",
              type: "'primary' | 'ghost'",
              defaultValue: "primary",
            },
          ],
          dependsOn: [],
          storybookStoryId: "core-button--primary",
        },
        {
          name: "PricingCard",
          props: [{ name: "tier", type: "string", defaultValue: "Pro" }],
          dependsOn: ["Button"],
          storybookStoryId: "marketing-pricing-card--default",
        },
      ],
    },
  },
];

const R05Batch14Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={14}
    title="Batch 14 — Print PDF, Heatmaps, Sovereign Export, WebGL/Rive & Design System (R05-F66–R05-F70)"
    subtitle="Full authenticated CRUD, optimistic locking (PUT 409), live SSE streaming, and CloudEvents/artifact inspection."
    features={BATCH14_FEATURES}
  />
);

export default R05Batch14Dashboard;

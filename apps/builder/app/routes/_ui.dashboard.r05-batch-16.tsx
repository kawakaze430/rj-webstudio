import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH16_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F76",
    title: "Legacy WordPress / Webflow / Framer Importer v2",
    summary:
      "Ingest WP/Webflow/Framer sites into semantic R05 DOM, extracted DTCG tokens, and redirect maps (>90% SSIM parity, <2min/10 pages).",
    endpoint: "/api/v2/legacy-importer-v2",
    roadmapAlias:
      "/api/v2/rj_webstudio/legacy-wordpress-webflow-framer-importer-v2",
    samplePayload: {
      importName: "acme-webflow-migration",
      sourcePlatform: "webflow",
      sourceUrl: "https://acme-legacy.webflow.io",
      pageCount: 10,
      extractedTokens: {
        "--brand-primary": "#0f172a",
        "--brand-accent": "#6366f1",
      },
      strippedInlineStyleCount: 142,
      visualSsimParityPct: 94.6,
      estimatedDurationSeconds: 48,
    },
  },
  {
    id: "R05-F77",
    title: "Edge-Side Personalization Rules for R26 CRM Segments",
    summary:
      "Swap hero copy, logos, and CTAs at the edge using opaque R26 segment cookies (<15ms SLA, zero PII in cookies, tracked in R16).",
    endpoint: "/api/v2/edge-personalization",
    roadmapAlias:
      "/api/v2/rj_webstudio/edge-side-personalization-rules-for-r26-crm-segments",
    samplePayload: {
      ruleName: "enterprise-abm-hero",
      crmSegmentKey: "enterprise_tier_1",
      r16ExperimentId: "exp-abm-q2-01",
      swapSlots: [
        {
          slotSelector: "[data-slot='hero-headline']",
          headline: "Built for Global Security Teams",
          ctaText: "Book Enterprise Demo",
          logoSet: "fortune500",
        },
      ],
      expectedEdgeSwapMs: 6.2,
      piiInCookie: false,
    },
  },
  {
    id: "R05-F78",
    title: "Generative Brand-System Evolution & Layout Critique",
    summary:
      "Propose non-destructive branched token/layout evolutions informed by R07 engagement and R16 experiment winners.",
    endpoint: "/api/v2/brand-evolution",
    roadmapAlias:
      "/api/v2/rj_webstudio/generative-brand-system-evolution-layout-critique",
    samplePayload: {
      proposalName: "q2-contrast-refresh",
      targetBranch: "draft/brand-refresh-q2",
      nonDestructive: true,
      r07EngagementDeltaPct: 14.5,
      r16WinningVariant: "variant-b-high-contrast",
      tokenMutations: [
        {
          tokenName: "--cta-bg",
          beforeValue: "#6366f1",
          afterValue: "#4338ca",
        },
      ],
      critiqueScore: 93,
    },
  },
  {
    id: "R05-F79",
    title: "Open-Weight AI Model Research & GPU/Fine-Tuning Strategy",
    summary:
      "Track commercial-safe open-weight VLMs/coding MoEs (Apache-2.0/MIT) with QLoRA GPU sizing and strict R17 (OWN-12) image-gen delegation.",
    endpoint: "/api/v2/open-weight-ai-strategy",
    roadmapAlias:
      "/api/v2/rj_webstudio/open-weight-ai-model-research-gpu-fine-tuning-strategy",
    samplePayload: {
      profileName: "ui-vlm-prod-qwen3",
      modality: "ui-vlm",
      modelId: "Qwen3-VL-8B",
      license: "Apache-2.0",
      gpuVramGb: 24,
      fineTuneMethod: "qlora",
      estimatedCostPer1MTokensUsd: 0.14,
      imageGenDelegatedToR17: true,
    },
  },
  {
    id: "R05-F80",
    title: "Autonomous Natural-Language AI Execution",
    summary:
      "Multimodal NL-to-JSON-Patch execution routed through R38 with Lighthouse LCP <2.5s, WCAG 2.2 AA, and XSS/CSP gates.",
    endpoint: "/api/v2/autonomous-nl-exec",
    roadmapAlias:
      "/api/v2/rj_webstudio/autonomous-natural-language-ai-execution",
    samplePayload: {
      commandName: "hero-token-update",
      inputModality: "text",
      mcpAction: "webstudio.applyDesignTokens",
      routedViaR38: true,
      expectedLcpSeconds: 1.5,
      wcagAaPassed: true,
      xssCspClean: true,
      jsonPatches: [
        {
          op: "replace",
          path: "/tokens/--color-accent",
          value: "#4f46e5",
        },
      ],
    },
  },
];

const R05Batch16Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={16}
    title="Batch 16 — Importer v2, Edge Personalization, Brand Evolution, Open-Weight AI & NL Exec (R05-F76–R05-F80)"
    subtitle="Final batch (80/80 features): full authenticated CRUD, optimistic locking (PUT 409), live SSE streaming, and CloudEvents inspection."
    features={BATCH16_FEATURES}
  />
);

export default R05Batch16Dashboard;

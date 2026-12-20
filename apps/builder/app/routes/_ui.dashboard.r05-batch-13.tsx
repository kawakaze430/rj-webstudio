import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH13_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F61",
    title: "Visual CSS Subgrid & Intrinsic Masonry Inspector",
    summary:
      "Interactive track/line AST compiler for nested grid-template: subgrid and masonry lanes with cross-card alignment & Chromium/Gecko parity.",
    endpoint: "/api/v2/subgrid-masonry",
    roadmapAlias:
      "/api/v2/rj_webstudio/visual-css-subgrid-intrinsic-masonry-inspector",
    samplePayload: {
      gridName: "saas-pricing-grid",
      mode: "subgrid",
      parentColumns: "repeat(3, minmax(0, 1fr))",
      parentRows: "auto 1fr auto",
      gapPx: 24,
      nestedCards: [
        {
          cardId: "starter",
          rowSpan: 3,
          alignHeaders: true,
          alignFooters: true,
        },
        { cardId: "pro", rowSpan: 3, alignHeaders: true, alignFooters: true },
      ],
      browserTargets: ["chromium", "gecko"],
    },
  },
  {
    id: "R05-F62",
    title: "Federated Headless CMS Graph Composer",
    summary:
      "Join Sanity, Strapi, Postgres, Shopify, and R26 CRM records into a batched edge DataLoader graph with 0 N+1 queries and cycle checks.",
    endpoint: "/api/v2/federated-cms",
    roadmapAlias: "/api/v2/rj_webstudio/federated-headless-cms-graph-composer",
    samplePayload: {
      graphName: "enterprise-portal-mesh",
      sources: [
        {
          id: "sanity-pages",
          kind: "sanity",
          endpoint: "https://api.sanity.io/v2024/data/query/prod",
          keys: ["slug", "productSku"],
        },
        {
          id: "shopify-catalog",
          kind: "shopify",
          endpoint: "https://store.myshopify.com/api/2024-07/graphql.json",
          keys: ["productSku", "price"],
        },
      ],
      joins: [
        {
          fromSourceId: "sanity-pages",
          fromKey: "productSku",
          toSourceId: "shopify-catalog",
          toKey: "productSku",
        },
      ],
      fallbackPolicy: "stale-while-revalidate",
      expectedResolveMs: 62,
    },
  },
  {
    id: "R05-F63",
    title: "Programmatic SEO (pSEO) Scale Matrix Publisher",
    summary:
      "Generate 10k–100k dynamic pages from CSV/CMS/R24 matrices with canonical duplicate guards, chunked R2 sitemaps, and <50ms edge TTFB.",
    endpoint: "/api/v2/pseo-matrix",
    roadmapAlias:
      "/api/v2/rj_webstudio/programmatic-seo-pseo-scale-matrix-publisher",
    samplePayload: {
      matrixName: "crm-vs-matrix",
      baseUrl: "https://atelier.studio",
      routeTemplate: "/compare/{toolA}-vs-{toolB}",
      dimensions: {
        toolA: ["webstudio", "framer", "webflow"],
        toolB: ["wordpress", "wix", "squarespace"],
      },
      chunkSize: 10000,
      expectedEdgeTtfbMs: 28,
      sourceKind: "r24",
    },
  },
  {
    id: "R05-F64",
    title: "Headless Commerce Visual Storefront Kit",
    summary:
      "Shopify Storefront, Medusa, and Stripe checkout bindings with real-time stock guard, signed edge cart cookie, and <300ms handoff.",
    endpoint: "/api/v2/headless-commerce",
    roadmapAlias:
      "/api/v2/rj_webstudio/headless-commerce-visual-storefront-kit",
    samplePayload: {
      storefrontSlug: "dtc-flagship",
      provider: "shopify-storefront",
      currency: "USD",
      items: [
        {
          sku: "ATELIER-TEE-01",
          title: "Atelier Heavyweight Tee",
          unitPriceCents: 4800,
          quantity: 2,
          availableStock: 25,
        },
      ],
      expectedCheckoutHandoffMs: 165,
    },
  },
  {
    id: "R05-F65",
    title: "R12 Campaign Microsite & Bio-Link Auto-Spawner",
    summary:
      "1-click tokenized campaign microsites from R12 Postiz launches with 100% UTM capture, signed webhook receipt, and <10s deploy SLA.",
    endpoint: "/api/v2/campaign-microsite",
    roadmapAlias:
      "/api/v2/rj_webstudio/r12-campaign-microsite-bio-link-auto-spawner",
    samplePayload: {
      campaignSlug: "spring-launch-2027",
      postizLaunchId: "postiz-9042",
      templateId: "tpl-bio-launch-v2",
      designTokens: { "--brand-accent": "#7c3aed" },
      utmParams: {
        utm_source: "instagram",
        utm_medium: "bio-link",
        utm_campaign: "spring-launch-2027",
      },
      socialLinks: [
        { label: "Watch Keynote", url: "https://atelier.studio/keynote" },
        { label: "Try Free", url: "https://atelier.studio/signup" },
      ],
      expectedDeploySeconds: 3.8,
    },
  },
];

const R05Batch13Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={13}
    title="Batch 13 — Subgrid, Federated CMS, pSEO, Commerce & Campaign Microsites (R05-F61–R05-F65)"
    subtitle="Full authenticated CRUD, optimistic locking (PUT 409), live SSE streaming, and CloudEvents/artifact inspection."
    features={BATCH13_FEATURES}
  />
);

export default R05Batch13Dashboard;

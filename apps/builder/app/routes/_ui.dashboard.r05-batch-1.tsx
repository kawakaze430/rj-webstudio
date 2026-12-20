import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_1_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F01",
    title: "W3C Design Token System",
    summary:
      "Manage versioned W3C DTCG design tokens, aliases, and layered namespaces with tenant isolation.",
    endpoint: "/api/v2/w3c-tokens",
    roadmapAlias: "/api/v2/rj_webstudio/w3c-design-token-system",
    samplePayload: {
      namespace: "brand",
      layerName: "tokens",
      tokens: {
        "color.primary": { $value: "#0f62fe", $type: "color" },
        "color.accent": { $value: "{color.primary}", $type: "color" },
      },
    },
  },
  {
    id: "R05-F02",
    title: "Visual CSS Grid/Flexbox Canvas",
    summary:
      "Persist responsive CSS Grid and Flexbox layout configurations and positioned canvas nodes.",
    endpoint: "/api/v2/visual-canvas",
    roadmapAlias: "/api/v2/rj_webstudio/visual-css-grid-flexbox-canvas",
    samplePayload: {
      name: "Hero Grid Layout",
      layoutMode: "grid",
      columns: 12,
      rows: 6,
      gapPx: 16,
      nodes: [
        {
          id: "hero-header",
          tag: "header",
          colStart: 1,
          colSpan: 12,
          rowStart: 1,
          rowSpan: 2,
        },
      ],
    },
  },
  {
    id: "R05-F03",
    title: "Edge SSR/Static Publishing",
    summary:
      "Publish incremental edge SSR and static page deltas tracked by Lamport and vector clocks.",
    endpoint: "/api/v2/edge-ssr",
    roadmapAlias: "/api/v2/rj_webstudio/edge-ssr-static-publishing",
    samplePayload: {
      siteSlug: "atelier-main",
      region: "iad",
      lamportClock: 1,
      vectorClock: { "edge-primary": 1 },
      deltas: [
        {
          path: "/",
          op: "upsert",
          nodeId: "edge-primary",
          html: "<main>Hello Edge SSR</main>",
          ttlSeconds: 300,
        },
      ],
    },
  },
  {
    id: "R05-F04",
    title: "Headless CMS & GraphQL Binding",
    summary:
      "Configure headless CMS GraphQL queries and typed field bindings mapped to component props.",
    endpoint: "/api/v2/headless-cms",
    roadmapAlias: "/api/v2/rj_webstudio/headless-cms-graphql-binding",
    samplePayload: {
      sourceName: "Atelier CMS",
      endpointUrl: "https://cms.atelier.example/graphql",
      graphqlQuery: "query GetPages { pages { id title } }",
      fieldBindings: [
        {
          fieldKey: "heroTitle",
          graphqlPath: "pages.0.title",
          targetProp: "heading",
          valueType: "string",
          required: true,
        },
      ],
      sourceDocument: JSON.stringify({
        pages: [{ id: "p1", title: "Atelier Studio" }],
      }),
    },
  },
  {
    id: "R05-F05",
    title: "Component Marketplace & Variants",
    summary:
      "Publish versioned marketplace components with variant graphs, dependencies, and policy rules.",
    endpoint: "/api/v2/component-marketplace",
    roadmapAlias: "/api/v2/rj_webstudio/component-marketplace-variants",
    samplePayload: {
      componentSlug: "pricing-card",
      semver: "1.0.0",
      variants: [
        {
          id: "base",
          label: "Base Card",
          status: "published",
        },
        {
          id: "enterprise",
          label: "Enterprise Card",
          status: "published",
        },
      ],
      dependencyEdges: [{ from: "base", to: "enterprise", kind: "inherits" }],
      policyRules: [
        {
          id: "rule-allow-published",
          effect: "allow",
          condition: "status == published",
        },
      ],
    },
  },
];

const R05Batch1Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={1}
    title="R05 Production Control Plane — Batch 1 (F01–F05)"
    subtitle="Design tokens, visual CSS Grid/Flexbox canvas, edge SSR publishing, headless CMS GraphQL binding, and component marketplace variants."
    features={BATCH_1_FEATURES}
  />
);

export default R05Batch1Dashboard;

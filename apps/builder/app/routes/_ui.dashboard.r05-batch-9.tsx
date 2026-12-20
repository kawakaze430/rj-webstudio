import { r05Endpoints } from "~/r05-endpoints";
import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const BATCH9_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F41",
    title: "Visual CSS Container Queries & Style Queries",
    summary:
      "Author named container size queries and CSS custom property style rules with responsive layout declarations.",
    ...r05Endpoints[40],
    samplePayload: {
      containerName: "cardSlot",
      containerType: "inline-size",
      minWidthPx: 480,
      styleQuery: { customProperty: "--density", value: "compact" },
      declarations: { display: "grid", "grid-template-columns": "1fr 1fr" },
    },
  },
  {
    id: "R05-F42",
    title: "CSS Anchor Positioning & Popover API Author",
    summary:
      "Define anchor-positioned popovers with native modes, position-area alignment, and automatic flip fallbacks.",
    ...r05Endpoints[41],
    samplePayload: {
      anchorName: "--cta-menu",
      popoverMode: "auto",
      positionArea: "bottom span-right",
      flipFallbacks: ["flip-block", "flip-inline"],
    },
  },
  {
    id: "R05-F43",
    title: "Scroll-Driven CSS Animations & View Transitions",
    summary:
      "Configure view() scroll-linked keyframes and named View Transitions without JavaScript scroll listeners.",
    ...r05Endpoints[42],
    samplePayload: {
      animationName: "heroReveal",
      timeline: "view()",
      viewTransitionName: "heroCard",
      keyframes: [
        {
          offset: 0,
          properties: { opacity: "0", transform: "translateY(16px)" },
        },
        {
          offset: 100,
          properties: { opacity: "1", transform: "translateY(0)" },
        },
      ],
    },
  },
  {
    id: "R05-F44",
    title: "W3C DTCG Token Compiler & Multi-Brand Themes",
    summary:
      "Compile W3C Design Tokens Community Group definitions and alias references across brands and color modes.",
    ...r05Endpoints[43],
    samplePayload: {
      brandId: "atelier-pro",
      mode: "dark",
      tokens: [
        { name: "color.brand.primary", $type: "color", $value: "#4f46e5" },
        {
          name: "color.cta.bg",
          $type: "color",
          $value: "{color.brand.primary}",
        },
      ],
    },
  },
  {
    id: "R05-F45",
    title: "Bidirectional Figma Variables & Tailwind v4 Sync",
    summary:
      "Three-way reconcile Figma variables and Tailwind v4 theme tokens using configurable conflict resolution strategies.",
    ...r05Endpoints[44],
    samplePayload: {
      figmaFileKey: "figma-atelier-design-sys",
      baseTokens: { "color-primary": "#4f46e5" },
      figmaVariables: { "color-primary": "#6366f1" },
      tailwindThemeTokens: { "color-primary": "#4f46e5" },
      conflictStrategy: "fail-on-conflict",
    },
  },
];

const R05Batch9Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={9}
    title="R05 Batch 9 Production Workspace"
    subtitle="Container and style queries, anchor popovers, scroll-driven animations, DTCG tokens, and Figma/Tailwind v4 sync (R05-F41..R05-F45)."
    features={BATCH9_FEATURES}
  />
);

export default R05Batch9Dashboard;

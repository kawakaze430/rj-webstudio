import { r05Endpoints } from "~/r05-endpoints";
import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const BATCH11_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F51",
    title: "R11 Multiplayer CRDT Canvas & Branching",
    summary:
      "Merge Lamport-timestamped CRDT canvas operations onto isolated branches while respecting locked component IDs.",
    ...r05Endpoints[50],
    samplePayload: {
      branchName: "feat/hero-refresh",
      baseVector: { "client-1": 1 },
      incomingOps: [
        {
          componentId: "hero-title",
          prop: "text",
          value: "Build faster",
          lamportTs: 2,
          clientId: "client-1",
        },
      ],
      lockedComponentIds: [],
      editorCount: 12,
    },
  },
  {
    id: "R05-F52",
    title: "R22 ReBAC Component & Publish Governance",
    summary:
      "Verify relationship-based edit permissions and required multi-team approvals before unlocking component publishes.",
    ...r05Endpoints[51],
    samplePayload: {
      resourceTuple: "slot:hero-copy#edit@role:marketing",
      slotLocked: false,
      actorRole: "marketing",
      approvals: ["brand", "legal"],
      requireApprovals: ["brand", "legal"],
    },
  },
  {
    id: "R05-F53",
    title: "Bidirectional R36 Interactive Code-Island Slots",
    summary:
      "Bind typed ESM framework islands into visual slots with prop schemas, initial values, and hydration budgets.",
    ...r05Endpoints[52],
    samplePayload: {
      slotId: "pricing-calc-slot",
      framework: "react",
      esmManifestUrl: "https://cdn.atelier.studio/islands/pricing.mjs",
      propSchema: { seats: "number", annual: "boolean" },
      propValues: { seats: 25, annual: true },
      expectedHydrateMs: 22,
    },
  },
  {
    id: "R05-F54",
    title: "Zero-Flicker R16 Edge Experiment & Bandit Slots",
    summary:
      "Assign visitors deterministically to weighted edge experiment variants and bandit arms without client flicker.",
    ...r05Endpoints[53],
    samplePayload: {
      experimentKey: "hero-cta-v2",
      visitorKey: "visitor-42",
      variants: [
        { key: "control", weight: 50 },
        { key: "variant_b", weight: 50 },
      ],
    },
  },
  {
    id: "R05-F55",
    title: "R17 Art-Directed Responsive Media Slots",
    summary:
      "Manage responsive media slots with focal-point coordinates, asset size budgets, and brand palette extraction.",
    ...r05Endpoints[54],
    samplePayload: {
      slotKey: "hero-banner",
      assetSizeKb: 64,
      focalX: 0.5,
      focalY: 0.35,
      brandPaletteHex: ["#4f46e5", "#0f172a"],
    },
  },
];

const R05Batch11Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={11}
    title="R05 Batch 11 Production Workspace"
    subtitle="CRDT canvas branching, ReBAC governance, interactive code islands, edge experiments, and art-directed media slots (R05-F51..R05-F55)."
    features={BATCH11_FEATURES}
  />
);

export default R05Batch11Dashboard;

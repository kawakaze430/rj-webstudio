import { r05Endpoints } from "~/r05-endpoints";
import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const BATCH8_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F36",
    title: "Active-Active Multi-Region Geo-Replication",
    summary:
      "Configure home and replica regions, active-active replication mode, strict data residency, and target TTFB.",
    ...r05Endpoints[35],
    samplePayload: {
      homeRegion: "ap-south-1",
      replicaRegions: ["us-east-1", "eu-central-1"],
      replicationMode: "active-active",
      dataResidencyStrict: true,
      expectedTtfbMs: 45,
    },
  },
  {
    id: "R05-F37",
    title: "Cross-Org Federated Sharing & Data Marketplace",
    summary:
      "Issue time-bounded, scope-restricted federation grants for sharing design tokens and components across partner orgs.",
    ...r05Endpoints[36],
    samplePayload: {
      partnerOrgId: "partner-atelier-eu",
      requestedScopes: ["tokens:read", "components:read"],
      supportedScopes: ["tokens:read", "cms:read", "components:read"],
      expiresInHours: 24,
    },
  },
  {
    id: "R05-F38",
    title: "Standalone Web Application",
    summary:
      "Bootstrap standalone web studio sessions with theme preferences, onboarding state, active route, and feature flags.",
    ...r05Endpoints[37],
    samplePayload: {
      workspaceName: "Atelier Studio",
      theme: "dark",
      commandPaletteEnabled: true,
      onboardingStep: 5,
      activeRoute: "/dashboard",
      featureFlags: { crdtMultiplayer: true },
    },
  },
  {
    id: "R05-F39",
    title: "Standalone Desktop Application",
    summary:
      "Reconcile pending local desktop operations with keychain-backed sync and optional air-gapped operation.",
    ...r05Endpoints[38],
    samplePayload: {
      deviceId: "tauri-mac-01",
      platform: "macos",
      lastSeq: 0,
      pendingOps: [{ opId: "op-1", kind: "git-commit", seq: 1 }],
      airGappedMode: false,
      keychainBacked: true,
    },
  },
  {
    id: "R05-F40",
    title: "Final Platform Integration (P5 Atelier Creative Studio)",
    summary:
      "Coordinate cross-repo P5 platform integration targets with Zed token validation and standalone fallback controls.",
    ...r05Endpoints[39],
    samplePayload: {
      platformId: "P5",
      targetRepos: ["R17", "R23", "R09", "R30", "R05"],
      zedToken: "zed-token-p5-demo-001",
      standaloneFallback: true,
    },
  },
];

const R05Batch8Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={8}
    title="R05 Batch 8 Production Workspace"
    subtitle="Multi-region geo-replication, federated sharing, standalone web and desktop apps, and P5 platform integration (R05-F36..R05-F40)."
    features={BATCH8_FEATURES}
  />
);

export default R05Batch8Dashboard;

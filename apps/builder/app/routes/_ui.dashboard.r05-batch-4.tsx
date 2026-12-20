import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_4_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F16",
    title: "Frozen v1.0 OpenAPI/gRPC & Typed Client SDKs",
    summary:
      "Issue scoped grants for frozen v1.0 OpenAPI/gRPC contracts and typed client SDK generation.",
    endpoint: "/api/v2/sdk-v1",
    roadmapAlias:
      "/api/v2/rj_webstudio/frozen-v1-0-openapi-grpc-typed-client-sdks",
    samplePayload: {
      grantName: "ci-release-sdk",
      sdkLanguage: "typescript",
      protocol: "dual",
      scopes: ["read", "publish"],
      frozenVersion: "1.0.0",
      expiresInDays: 90,
    },
  },
  {
    id: "R05-F17",
    title: "Postgres/Object-Store Partitioning & Backup",
    summary:
      "Configure table partitioning, retention windows, and object-store PITR backup prefixes.",
    endpoint: "/api/v2/storage-partitioning",
    roadmapAlias:
      "/api/v2/rj_webstudio/postgres-object-store-partitioning-backup",
    samplePayload: {
      tableName: "atelier_events",
      bucketCount: 16,
      partitionMonth: "2026-12",
      retentionDays: 90,
      estimatedRowCount: 50000000,
      objectStorePrefix: "backups/pitr",
    },
  },
  {
    id: "R05-F18",
    title: "R08 Zero-Knowledge E2EE Sensitive Vault Mode",
    summary:
      "Store zero-knowledge end-to-end encrypted vault envelopes gated by explicit permissions.",
    endpoint: "/api/v2/e2ee-vault",
    roadmapAlias:
      "/api/v2/rj_webstudio/r08-zero-knowledge-e2ee-sensitive-vault-mode",
    samplePayload: {
      vaultScope: "billing-keys",
      keyId: "kms-tenant-key-v1",
      plaintextPayload: "sensitive-api-credential-envelope",
      subjectId: "user-admin-01",
      requiredPermission: "write_vault",
      grantedPermissions: ["read_vault", "write_vault"],
    },
  },
  {
    id: "R05-F19",
    title: "Zero-Friction Importer & Interactive Templates",
    summary:
      "Manage staged imports from external formats into interactive Atelier site templates.",
    endpoint: "/api/v2/zero-friction-importer",
    roadmapAlias:
      "/api/v2/rj_webstudio/zero-friction-importer-interactive-templates",
    samplePayload: {
      sourceFormat: "webflow",
      templateSlug: "saas-landing-v2",
      currentStage: "INIT",
      targetStage: "SOURCE_VALIDATED",
      markupSnippet: "<section><h1>Welcome to Atelier</h1></section>",
      estimatedLcpMs: 820,
    },
  },
  {
    id: "R05-F20",
    title: "Stripe/Usage Metering & Self-Serve Billing",
    summary:
      "Record usage-based billing metrics across plan tiers and billing window boundaries.",
    endpoint: "/api/v2/billing-metering",
    roadmapAlias:
      "/api/v2/rj_webstudio/stripe-usage-metering-self-serve-billing",
    samplePayload: {
      planTier: "pro",
      metricName: "edge_requests",
      windowStartIso: "2026-12-01T00:00:00Z",
      windowEndIso: "2026-12-31T23:59:59Z",
      usageUnits: 42000,
      unitPriceCents: 1,
    },
  },
];

const R05Batch4Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={4}
    title="R05 Production Control Plane — Batch 4 (F16–F20)"
    subtitle="Frozen v1.0 SDK grants, storage partitioning and backups, zero-knowledge E2EE vault, zero-friction importing, and usage-based billing metering."
    features={BATCH_4_FEATURES}
  />
);

export default R05Batch4Dashboard;

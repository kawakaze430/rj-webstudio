import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_3_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F11",
    title: "R07 Telemetry, Error & Usage Metering",
    summary:
      "Ingest service telemetry windows covering request counts, errors, and p95 latency metering.",
    endpoint: "/api/v2/telemetry-otel",
    roadmapAlias:
      "/api/v2/rj_webstudio/r07-telemetry-error-usage-metering-hook",
    samplePayload: {
      serviceName: "webstudio-builder",
      windowMinutes: 5,
      totalRequests: 1200,
      errorCount: 3,
      p95LatencyMs: 185,
    },
  },
  {
    id: "R05-F12",
    title: "Typed MCP Server & Tool-Schema",
    summary:
      "Register and invoke typed MCP tool contracts with schema hashing, approval states, and scopes.",
    endpoint: "/api/v2/mcp-gateway",
    roadmapAlias: "/api/v2/rj_webstudio/typed-mcp-server-tool-schema-contract",
    samplePayload: {
      toolName: "design.tokens.export",
      toolVersion: "1.0.0",
      inputSchemaHash: "sha256:0000",
      arguments: { format: "dtcg" },
      approvalState: "approved",
      capabilityScope: "tokens:read",
    },
  },
  {
    id: "R05-F13",
    title: "R03 CloudEvents & Durable Workflow",
    summary:
      "Dispatch CloudEvents into durable workflow pipelines with configurable retry limits.",
    endpoint: "/api/v2/cloudevents-bridge",
    roadmapAlias:
      "/api/v2/rj_webstudio/r03-cloudevents-durable-workflow-bridge",
    samplePayload: {
      workflowId: "wf-publish-site",
      targetEventType: "com.atelier.r05.site.published.v1",
      eventPayload: { siteSlug: "atelier-main" },
      maxRetries: 3,
    },
  },
  {
    id: "R05-F14",
    title: "R24 Hybrid Lexical-Vector Search",
    summary:
      "Fuse BM25 lexical and cosine vector search hits using reciprocal rank fusion (RRF).",
    endpoint: "/api/v2/hybrid-search",
    roadmapAlias:
      "/api/v2/rj_webstudio/r24-hybrid-lexical-vector-search-adapter",
    samplePayload: {
      indexName: "components",
      queryText: "pricing card grid",
      lexicalHits: [{ docId: "cmp-1", bm25Score: 4.2 }],
      vectorHits: [{ docId: "cmp-1", cosineScore: 0.91 }],
      rrfK: 60,
      topK: 5,
    },
  },
  {
    id: "R05-F15",
    title: "Automated Contract & Regression CI",
    summary:
      "Record contract, latency, schema-drift, and IDOR regression gate results for CI pipelines.",
    endpoint: "/api/v2/ci-quality-gate",
    roadmapAlias:
      "/api/v2/rj_webstudio/automated-contract-load-regression-ci-suite",
    samplePayload: {
      suiteName: "batch3-contract",
      commitSha: "0fc7863",
      passedTests: 42,
      failedTests: 0,
      skippedTests: 0,
      p95LatencyMs: 38,
      schemaDriftDetected: false,
      idorTestsPassed: true,
    },
  },
];

const R05Batch3Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={3}
    title="R05 Production Control Plane — Batch 3 (F11–F15)"
    subtitle="Telemetry metering, typed MCP gateway contracts, CloudEvents workflow bridging, hybrid lexical-vector search, and automated CI quality gates."
    features={BATCH_3_FEATURES}
  />
);

export default R05Batch3Dashboard;

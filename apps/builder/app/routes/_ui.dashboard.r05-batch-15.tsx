import { r05Endpoints } from "~/r05-endpoints";
import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const BATCH15_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F71",
    title: "Semantic URL Redirect Manager & 404 Auto-Healer",
    summary:
      "Edge 301/302/307/308 redirect trie with cycle/loop detector, R07 404-log auto-heal suggestions, and <2ms lookup SLA.",
    ...r05Endpoints[70],
    samplePayload: {
      rulesetName: "wp-migration-2027",
      rules: [
        {
          sourcePath: "/old-pricing",
          targetPath: "/pricing",
          statusCode: 301,
          isRegex: false,
        },
        {
          sourcePath: "/blog/legacy-guide",
          targetPath: "/docs/getting-started",
          statusCode: 301,
          isRegex: false,
        },
      ],
      missing404Paths: ["/pricing-old", "/docs-getting-started"],
      expectedLookupMs: 0.85,
    },
  },
  {
    id: "R05-F72",
    title: "Automated Visual Regression & Cross-Browser Diff Gate",
    summary:
      "Multi-engine Chromium/WebKit/Gecko visual diff CI gate with CMS region masks, CLS delta guard, and <45s 20-page diff SLA.",
    ...r05Endpoints[71],
    samplePayload: {
      suiteName: "release-v4-qa",
      prNumber: 142,
      browsers: ["chromium", "webkit", "gecko"],
      maskedSelectors: ["[data-dynamic='timestamp']"],
      maxAllowedDiffPct: 0.5,
      pages: [
        { route: "/", viewportWidth: 1440, pixelDiffPct: 0.12, clsDelta: 0.01 },
        {
          route: "/pricing",
          viewportWidth: 390,
          pixelDiffPct: 0.08,
          clsDelta: 0.02,
        },
      ],
      estimatedDurationSeconds: 22,
    },
  },
  {
    id: "R05-F73",
    title: "Production Visual-Web MCP Server for P3 Agents",
    summary:
      "Schema-validated MCP tools for P3 Kestrel agents with strict R22 draft-only guardrails (0 direct production writes).",
    ...r05Endpoints[72],
    samplePayload: {
      agentId: "p3-kestrel-growth-01",
      toolName: "update_cms_slot",
      targetBranch: "draft/q2-hero-copy",
      directProdWrite: false,
      rebacZedToken: "zed_tok_9821a7",
      toolArguments: { slot: "hero.headline", value: "Ship Faster" },
    },
  },
  {
    id: "R05-F74",
    title: "Multi-Tenant White-Label Agency & Client Portal",
    summary:
      "Custom agency domains (<60s SSL), zero R05 branding leak scanner, Stripe Connect billing pass-through, and scoped client seats.",
    ...r05Endpoints[73],
    samplePayload: {
      agencyName: "Northstar Digital",
      customDomain: "studio.northstar.agency",
      editorChromeTitle: "Northstar Site Studio",
      footerPoweredBy: "Northstar Digital",
      strictWhiteLabel: true,
      stripeConnectAccountId: "acct_1Northstar99",
      monthlyRetainerCents: 350000,
      clientSeats: [
        { clientEmail: "maya@clientcorp.com", role: "client_editor" },
      ],
      expectedSslSeconds: 18,
    },
  },
  {
    id: "R05-F75",
    title: "R08 Encrypted Preview Links & NDA Staging Rooms",
    summary:
      "Passwordless R08 AES-256-GCM encrypted staging rooms with expiring viewer watermarks, <20ms edge gate, and 0 unauthenticated leaks.",
    ...r05Endpoints[74],
    samplePayload: {
      roomName: "project-aurora-nda",
      stagingUrl: "https://staging.aurora-stealth.internal/preview",
      authMode: "r08-e2ee-passkey",
      allowedEmails: ["cfo@acquirer.com", "counsel@acquirer.com"],
      ttlMinutes: 120,
      watermarkText: "CONFIDENTIAL — NDA PREVIEW",
      allowPublicAssets: false,
      expectedGateMs: 7.4,
    },
  },
];

const R05Batch15Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={15}
    title="Batch 15 — Redirects, Visual Diff Gate, MCP Server, White-Label & NDA Previews (R05-F71–R05-F75)"
    subtitle="Full authenticated CRUD, optimistic locking (PUT 409), live SSE streaming, and CloudEvents/artifact inspection."
    features={BATCH15_FEATURES}
  />
);

export default R05Batch15Dashboard;

import { r05Endpoints } from "~/r05-endpoints";
import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

export { loadR05Dashboard as loader } from "~/services/r05-dashboard.server";

const BATCH10_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F46",
    title: "Edge ESI Fragment Caching & Stale-While-Revalidate",
    summary:
      "Define Edge Side Include fragment TTLs, stale-while-revalidate windows, surrogate keys, and TTFB targets.",
    ...r05Endpoints[45],
    samplePayload: {
      fragmentKey: "pricing-island-v1",
      ttlSec: 300,
      staleWhileRevalidateSec: 60,
      surrogateKeys: ["pricing", "tenant:global"],
      expectedTtfbMs: 18,
    },
  },
  {
    id: "R05-F47",
    title: "Geo-Aware Edge Routing & Regional Compliance Banners",
    summary:
      "Route visitors by country code, currency, and locale to matching page variants and regional compliance notices.",
    ...r05Endpoints[46],
    samplePayload: {
      countryCode: "DE",
      currency: "EUR",
      locale: "de-DE",
      variantSlug: "eu-enterprise",
    },
  },
  {
    id: "R05-F48",
    title: "Core Web Vitals & Carbon Budget Publish Gate",
    summary:
      "Evaluate deployment LCP, INP, CLS, bundle size, and carbon emissions against enforced publish gate thresholds.",
    ...r05Endpoints[47],
    samplePayload: {
      deploymentId: "deploy-prod-2026-12",
      lcpMs: 1450,
      inpMs: 85,
      cls: 0.02,
      bundleKb: 72,
      gCo2PerView: 0.18,
      enforceGate: true,
    },
  },
  {
    id: "R05-F49",
    title: "Visual Multi-Locale & Pseudo-Localization Matrix",
    summary:
      "Configure URL-prefixed locale routing, fallback chains, and pseudo-localization expansion percentages for layout QA.",
    ...r05Endpoints[48],
    samplePayload: {
      pageSlug: "/pricing",
      locales: [
        { locale: "en-US", urlPrefix: "/en" },
        { locale: "hi-IN", urlPrefix: "/hi", fallbackLocale: "en-US" },
      ],
      sampleCopy: "Launch your studio",
      pseudoExpansionPct: 30,
    },
  },
  {
    id: "R05-F50",
    title: "Automatic CSS Logical Properties & RTL Mirroring",
    summary:
      "Transform physical CSS spacing and alignment rules into logical properties with optional directional icon mirroring.",
    ...r05Endpoints[49],
    samplePayload: {
      selector: ".hero-card",
      direction: "rtl",
      declarations: {
        "margin-left": "16px",
        "padding-right": "24px",
        "text-align": "left",
      },
      mirrorIcons: true,
    },
  },
];

const R05Batch10Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={10}
    title="R05 Batch 10 Production Workspace"
    subtitle="Edge ESI caching, geo-aware routing, CWV/carbon publish gates, locale matrix, and logical RTL CSS mirroring (R05-F46..R05-F50)."
    features={BATCH10_FEATURES}
  />
);

export default R05Batch10Dashboard;

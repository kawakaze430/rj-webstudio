import { useState } from "react";
import { useLoaderData } from "@remix-run/react";
import { workspaceUrl } from "~/services/r05-access";
import { loadR05Dashboard } from "~/services/r05-dashboard.server";

export const loader = loadR05Dashboard;

interface BatchHubEntry {
  readonly batch: number;
  readonly range: string;
  readonly title: string;
  readonly href: string;
  readonly features: readonly string[];
}

const R05_BATCHES: readonly BatchHubEntry[] = [
  {
    batch: 1,
    range: "R05-F01–R05-F05",
    title: "Design Tokens, Visual Canvas, Edge SSR, Headless CMS & Marketplace",
    href: "/dashboard/r05-batch-1",
    features: [
      "R05-F01 W3C Design Token System",
      "R05-F02 Visual CSS Grid/Flexbox Canvas",
      "R05-F03 Edge SSR/Static Publishing",
      "R05-F04 Headless CMS & GraphQL Binding",
      "R05-F05 Component Marketplace & Variants",
    ],
  },
  {
    batch: 2,
    range: "R05-F06–R05-F10",
    title:
      "Core Web Vitals, Multi-Brand Themes, Micro-Frontend, ReBAC & AI DLP",
    href: "/dashboard/r05-batch-2",
    features: [
      "R05-F06 Core Web Vitals Optimizer",
      "R05-F07 Multi-Brand Theme Switcher",
      "R05-F08 Embeddable Micro-Frontend Exporter",
      "R05-F09 R22 Authzed ReBAC & Tenant Isolation",
      "R05-F10 R38 Unified AI Router & DLP Guardrails",
    ],
  },
  {
    batch: 3,
    range: "R05-F11–R05-F15",
    title: "OTel Telemetry, MCP Server, CloudEvents Bridge, Hybrid Search & CI",
    href: "/dashboard/r05-batch-3",
    features: [
      "R05-F11 R07 Telemetry, Error & Usage Metering",
      "R05-F12 Typed MCP Server & Tool-Schema Contract",
      "R05-F13 R03 CloudEvents & Durable Workflow Bridge",
      "R05-F14 R24 Hybrid Lexical-Vector Search Adapter",
      "R05-F15 Automated Contract, Load & Regression CI",
    ],
  },
  {
    batch: 4,
    range: "R05-F16–R05-F20",
    title:
      "OpenAPI/gRPC SDKs, Partitioning/Backup, E2EE Vault, Importer & Billing",
    href: "/dashboard/r05-batch-4",
    features: [
      "R05-F16 Frozen v1.0 OpenAPI/gRPC & Typed SDKs",
      "R05-F17 Postgres/Object-Store Partitioning & Backup",
      "R05-F18 R08 Zero-Knowledge E2EE Sensitive Vault",
      "R05-F19 Zero-Friction Importer & Templates",
      "R05-F20 Stripe/Usage Metering & Self-Serve Billing",
    ],
  },
  {
    batch: 5,
    range: "R05-F21–R05-F25",
    title:
      "Edge Caching, CRDT Co-Editing, Embedded Analytics, PDF & Feature Flags",
    href: "/dashboard/r05-batch-5",
    features: [
      "R05-F21 Edge Caching, Streaming & Latency",
      "R05-F22 R11 CRDT Multiplayer Co-Editing",
      "R05-F23 R37 Embedded Analytics & Dashboards",
      "R05-F24 R01 Deterministic PDF & Report Export",
      "R05-F25 R16 Feature Flags & Controlled Rollout",
    ],
  },
  {
    batch: 6,
    range: "R05-F26–R05-F30",
    title:
      "Branded Email Edge, SSO/SCIM Audit, LightRAG, Voice TTS & Neural OCR",
    href: "/dashboard/r05-batch-6",
    features: [
      "R05-F26 R25 Branded Email Edge & Inbound Pipe",
      "R05-F27 SSO (SAML/OIDC), SCIM & Audit Log",
      "R05-F28 R42 LightRAG Multi-Hop Enrichment",
      "R05-F29 R02 Multilingual TTS & Voice Commands",
      "R05-F30 R34 Neural OCR & Attachment Ingestion",
    ],
  },
  {
    batch: 7,
    range: "R05-F31–R05-F35",
    title:
      "Air-Gapped Sovereign Bundle, Plugin Runtime, i18n/RTL, PWA & Agent v2",
    href: "/dashboard/r05-batch-7",
    features: [
      "R05-F31 Air-Gapped Sovereign Docker/Helm Bundle",
      "R05-F32 Sandboxed Plugin & Marketplace Runtime",
      "R05-F33 Full i18n, RTL & Regional Compliance",
      "R05-F34 Offline-First Responsive PWA & Push",
      "R05-F35 Self-Optimizing Autonomous Domain Agent v2",
    ],
  },
  {
    batch: 8,
    range: "R05-F36–R05-F40",
    title:
      "Active-Active Geo-Replication, Federated Marketplace, Web/Desktop & Integration",
    href: "/dashboard/r05-batch-8",
    features: [
      "R05-F36 Active-Active Multi-Region Geo-Replication",
      "R05-F37 Cross-Org Federated Sharing & Marketplace",
      "R05-F38 Standalone Web Application",
      "R05-F39 Standalone Desktop Application",
      "R05-F40 Final Platform Integration",
    ],
  },
  {
    batch: 9,
    range: "R05-F41–R05-F45",
    title:
      "Container Queries, Anchor Popovers, Scroll Animations, DTCG & Figma Sync",
    href: "/dashboard/r05-batch-9",
    features: [
      "R05-F41 Visual CSS Container & Style Queries",
      "R05-F42 CSS Anchor Positioning & Popover Author",
      "R05-F43 Scroll-Driven Animations & View Transitions",
      "R05-F44 W3C DTCG Token Compiler & Multi-Brand",
      "R05-F45 Bidirectional Figma Variables & Tailwind v4",
    ],
  },
  {
    batch: 10,
    range: "R05-F46–R05-F50",
    title:
      "Edge ESI SWR, Geo Compliance, Carbon Gate, Pseudo-L10n & CSS Logical RTL",
    href: "/dashboard/r05-batch-10",
    features: [
      "R05-F46 Edge ESI Fragment Caching & SWR",
      "R05-F47 Geo-Aware Edge Routing & Compliance",
      "R05-F48 Core Web Vitals & Carbon Budget Gate",
      "R05-F49 Visual Multi-Locale & Pseudo-Localization",
      "R05-F50 Automatic CSS Logical Properties & RTL",
    ],
  },
  {
    batch: 11,
    range: "R05-F51–R05-F55",
    title:
      "CRDT Branching, ReBAC Governance, Code-Island Slots, Edge Bandits & Media",
    href: "/dashboard/r05-batch-11",
    features: [
      "R05-F51 R11 Multiplayer CRDT Canvas & Branching",
      "R05-F52 R22 ReBAC Component & Publish Governance",
      "R05-F53 Bidirectional R36 Interactive Code-Islands",
      "R05-F54 Zero-Flicker R16 Edge Experiment Bandits",
      "R05-F55 R17 Art-Directed Responsive Media Slots",
    ],
  },
  {
    batch: 12,
    range: "R05-F56–R05-F60",
    title: "Scheduling Blocks, Native Forms, JSON-LD, GEO llms.txt & WCAG AAA",
    href: "/dashboard/r05-batch-12",
    features: [
      "R05-F56 R18 Conversion-Optimized Scheduling Blocks",
      "R05-F57 R22 Native Forms & R26 Lead Capture Blocks",
      "R05-F58 Visual Schema.org & JSON-LD Graph Editor",
      "R05-F59 GEO (llms.txt) & Agent Markdown Twin",
      "R05-F60 WCAG 2.2 AAA Visual Auditor & Remediator",
    ],
  },
  {
    batch: 13,
    range: "R05-F61–R05-F65",
    title: "CSS Subgrid, Federated CMS, pSEO Matrix, Commerce & R12 Microsites",
    href: "/dashboard/r05-batch-13",
    features: [
      "R05-F61 Visual CSS Subgrid & Intrinsic Masonry Inspector",
      "R05-F62 Federated Headless CMS Graph Composer",
      "R05-F63 Programmatic SEO (pSEO) Scale Matrix Publisher",
      "R05-F64 Headless Commerce Visual Storefront Kit",
      "R05-F65 R12 Campaign Microsite & Bio-Link Auto-Spawner",
    ],
  },
  {
    batch: 14,
    range: "R05-F66–R05-F70",
    title:
      "Print PDF, Heatmaps, Sovereign Export, WebGL/Rive & Design System Sync",
    href: "/dashboard/r05-batch-14",
    features: [
      "R05-F66 R01 Branded PDF & Print-Stylesheet Compiler",
      "R05-F67 R07 Privacy-First Heatmaps & Funnel Telemetry Overlay",
      "R05-F68 Sovereign Air-Gapped & Zero-Runtime Static Exporter",
      "R05-F69 Visual WebGL / CSS 3D & Rive Interactive Canvas",
      "R05-F70 Visual Design-System Documentation & Storybook Sync",
    ],
  },
  {
    batch: 15,
    range: "R05-F71–R05-F75",
    title:
      "Redirects, Visual Diff Gate, MCP Server, White-Label Agency & NDA Previews",
    href: "/dashboard/r05-batch-15",
    features: [
      "R05-F71 Semantic URL Redirect Manager & 404 Auto-Healer",
      "R05-F72 Automated Visual Regression & Cross-Browser Diff Gate",
      "R05-F73 Production Visual-Web MCP Server for P3 Agents",
      "R05-F74 Multi-Tenant White-Label Agency & Client Portal",
      "R05-F75 R08 Encrypted Preview Links & NDA Staging Rooms",
    ],
  },
  {
    batch: 16,
    range: "R05-F76–R05-F80",
    title:
      "Importer v2, Edge Personalization, Brand Evolution, Open-Weight AI & NL Exec",
    href: "/dashboard/r05-batch-16",
    features: [
      "R05-F76 Legacy WordPress / Webflow / Framer Importer v2",
      "R05-F77 Edge-Side Personalization Rules for R26 CRM Segments",
      "R05-F78 Generative Brand-System Evolution & Layout Critique",
      "R05-F79 Open-Weight AI Model Research & GPU/Fine-Tuning Strategy",
      "R05-F80 Autonomous Natural-Language AI Execution",
    ],
  },
];

const R05ControlHub = () => {
  const { workspaceId, available } = useLoaderData<typeof loader>();
  const [query, setQuery] = useState<string>("");
  const needle = query.trim().toLowerCase();
  const filtered =
    needle.length === 0
      ? R05_BATCHES
      : R05_BATCHES.filter(
          (item) =>
            item.title.toLowerCase().includes(needle) ||
            item.range.toLowerCase().includes(needle) ||
            item.features.some((f) => f.toLowerCase().includes(needle))
        );

  return (
    <main
      style={{
        maxWidth: 1180,
        margin: "0 auto",
        padding: "24px 20px 64px",
        fontFamily: "system-ui, -apple-system, sans-serif",
        color: "#0f172a",
      }}
    >
      <header style={{ marginBottom: 20 }}>
        <a href={workspaceUrl("/dashboard", workspaceId)}>Back to projects</a>
        <h1 style={{ margin: 0, fontSize: 26 }}>
          R05 workspace
        </h1>
        <p style={{ margin: "6px 0 14px", color: "#475569", fontSize: 14 }}>
          {available.length} of 80 features installed. Explore all 16 batches.
          Uninstalled features stay read-only until their routes are deployed.
        </p>
        <input
          type="search"
          aria-label="Filter features"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Filter by feature ID (e.g. R05-F44) or keyword..."
          style={{
            width: "100%",
            maxWidth: 440,
            padding: "8px 12px",
            borderRadius: 8,
            border: "1px solid #cbd5e1",
            fontSize: 14,
          }}
        />
      </header>

      {filtered.length === 0 && (
        <p role="status">No matching features. Try a different name or ID.</p>
      )}
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 330px), 1fr))",
          gap: 16,
        }}
      >
        {filtered.map((entry) => (
          <article
            key={entry.batch}
            style={{
              border: "1px solid #e2e8f0",
              borderRadius: 10,
              padding: 16,
              background: "#ffffff",
              display: "flex",
              flexDirection: "column",
              justifyContent: "space-between",
            }}
          >
            <div>
              <div
                style={{
                  fontSize: 12,
                  fontWeight: 700,
                  color: "#2563eb",
                  marginBottom: 4,
                }}
              >
                Batch {entry.batch} · {entry.range}
              </div>
              <h2 style={{ margin: "0 0 10px", fontSize: 16 }}>
                {entry.title}
              </h2>
              <ul
                style={{
                  margin: "0 0 14px",
                  paddingLeft: 18,
                  fontSize: 13,
                  color: "#334155",
                }}
              >
                {entry.features.map((feat) => (
                  <li key={feat} style={{ marginBottom: 4 }}>
                    {feat}
                  </li>
                ))}
              </ul>
            </div>
            <a
              href={workspaceUrl(entry.href, workspaceId)}
              style={{
                display: "inline-block",
                textAlign: "center",
                padding: "8px 12px",
                borderRadius: 6,
                background: "#0f172a",
                color: "#ffffff",
                textDecoration: "none",
                fontSize: 13,
                fontWeight: 600,
              }}
            >
              Open Batch {entry.batch} Workspace
            </a>
          </article>
        ))}
      </div>
    </main>
  );
};

export default R05ControlHub;

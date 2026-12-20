import {
  R05BatchWorkspace,
  type R05WorkspaceFeatureConfig,
} from "~/components/r05-batch-workspace";

const BATCH_6_FEATURES: readonly R05WorkspaceFeatureConfig[] = [
  {
    id: "R05-F26",
    title: "R25 Branded Email Edge",
    summary:
      "Enqueue branded outbound and inbound edge emails from custom domains (< 120ms enqueue).",
    endpoint: "/api/v2/branded-email",
    roadmapAlias: "/api/v2/rj_webstudio/r25-branded-email-edge",
    samplePayload: {
      fromDomain: "mail.atelier.example",
      recipientEmail: "ops@atelier.example",
      subject: "Q4 Design System Release",
      bodyMarkdown: "# Release Notes\nAll checks passed.",
      direction: "outbound",
    },
  },
  {
    id: "R05-F27",
    title: "SSO (SAML/OIDC) & SCIM",
    summary:
      "Provision enterprise SSO identity providers and SCIM group-to-ReBAC role sync (< 50ms sync).",
    endpoint: "/api/v2/sso-scim",
    roadmapAlias: "/api/v2/rj_webstudio/sso-saml-oidc-scim",
    samplePayload: {
      providerProtocol: "scim-2.0",
      issuerUrl: "https://idp.atelier.example/oidc",
      scimDomain: "atelier.example",
      groups: [
        {
          groupId: "grp-designers",
          role: "editor",
          members: ["u-1", "u-2"],
        },
      ],
    },
  },
  {
    id: "R05-F28",
    title: "R42 LightRAG Multi-Hop",
    summary:
      "Query entity-relationship knowledge graphs using multi-hop LightRAG traversal (< 200ms P95).",
    endpoint: "/api/v2/lightrag-graph",
    roadmapAlias: "/api/v2/rj_webstudio/r42-lightrag-multi-hop",
    samplePayload: {
      query: "design tokens theme",
      maxHops: 2,
      topK: 5,
      entities: [
        { id: "e1", label: "Design Tokens", summary: "W3C DTCG tokens" },
        {
          id: "e2",
          label: "Multi-Brand Theme",
          summary: "Brand CSS variables",
        },
      ],
      edges: [{ from: "e1", to: "e2", relation: "COMPILES_TO", weight: 0.9 }],
    },
  },
  {
    id: "R05-F29",
    title: "R02 Multilingual TTS & Voice",
    summary:
      "Stream multilingual text-to-speech synthesis and voice-command sessions (< 220ms TTFA).",
    endpoint: "/api/v2/multilingual-voice",
    roadmapAlias: "/api/v2/rj_webstudio/r02-multilingual-tts-voice",
    samplePayload: {
      locale: "en-US",
      voiceId: "atelier-narrator-v1",
      codec: "opus",
      sampleRateHz: 24000,
      vadThreshold: 0.5,
      textPrompt: "Welcome to Atelier Creative Studio.",
      voiceCommandMode: true,
    },
  },
  {
    id: "R05-F30",
    title: "R34 Neural OCR & Ingest",
    summary:
      "Process PDF and image attachments through CPU fast-path neural OCR ingestion (< 180ms/page).",
    endpoint: "/api/v2/neural-ocr",
    roadmapAlias: "/api/v2/rj_webstudio/r34-neural-ocr-ingest",
    samplePayload: {
      attachmentName: "invoice-q4.pdf",
      mimeType: "application/pdf",
      pageCount: 2,
      confidenceScore: 0.95,
      sampleText: "Invoice Total 4200 USD",
    },
  },
];

const R05Batch6Dashboard = () => (
  <R05BatchWorkspace
    batchNumber={6}
    title="R05 Production Control Plane — Batch 6 (F26–F30)"
    subtitle="Branded email edge delivery, SSO/SCIM provisioning, LightRAG multi-hop knowledge graphs, multilingual TTS voice, and neural OCR ingestion."
    features={BATCH_6_FEATURES}
  />
);

export default R05Batch6Dashboard;

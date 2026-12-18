import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  PDF_EXPORT_CONTRACT,
  PDF_EXPORT_ENTITY,
  PDF_EXPORT_EVENT_TYPE,
  PDF_EXPORT_ROUTE,
  PDF_EXPORT_SLA_P95_MS,
  createPdfExportAdapter,
  defaultPdfExportAdapter,
  handlePdfExportAction,
  handlePdfExportLoader,
  serializeTemplateToDeterministicHtml,
  validatePdfExportRequest,
} from "../index";
import type {
  ExportErrorBody,
  ExportSuccessBody,
  JobListBody,
  JobLookupBody,
  PdfExportCloudEvent,
  PdfExportRequestPayload,
  RebacActorContext,
} from "../index";

const buildValidPayload = (
  overrides: Partial<PdfExportRequestPayload> = {}
): PdfExportRequestPayload => {
  return {
    tenantId: "tenant-alpha",
    actorId: "actor-01",
    templateId: "quarterly-branded-report-v1",
    brandTheme: {
      brandName: "Atelier Studio",
      primaryColor: "#1D4ED8",
      secondaryColor: "#111827",
      fontFamily: "Inter, Helvetica, Arial, sans-serif",
      logoUrl: "https://cdn.atelier.example/logo.svg",
      footerText: "Confidential — Atelier Studio",
      metadata: {
        quarter: "Q4-2026",
        verified: true,
        revision: 3,
      },
    },
    sections: [
      {
        id: "sec-summary",
        heading: "Executive Summary",
        body: "Revenue increased by 24% quarter-over-quarter.",
        order: 1,
        callout: "All SLA targets met.",
        metrics: {
          arrGrowthPct: 24,
          uptimePct: 99.98,
        },
      },
      {
        id: "sec-appendix",
        heading: "Methodology",
        body: "Deterministic PDF/A-2b pipeline.",
        order: 2,
        pageBreakBefore: true,
      },
    ],
    pageSize: "A4",
    pdfACompliant: true,
    idempotencyKey: "idem-key-0001",
    ...overrides,
  };
};

const alphaActor: RebacActorContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-01",
};

const betaActor: RebacActorContext = {
  tenantId: "tenant-beta",
  actorId: "actor-99",
};

describe("R05-F24 R01 Deterministic PDF & Branded Report Export", () => {
  beforeEach(() => {
    defaultPdfExportAdapter.reset();
  });

  describe("OWN-01 (contracts.pdf.render.http.v1) schema validation", () => {
    it("accepts a valid PDF/A export payload", () => {
      const result = validatePdfExportRequest(buildValidPayload());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.data.pageSize).toBe("A4");
        expect(result.data.pdfACompliant).toBe(true);
      }
    });

    it("rejects invalid pageSize, non-hex color, unsafe logoUrl, and empty sections", () => {
      const invalid = validatePdfExportRequest({
        tenantId: "",
        actorId: "actor-01",
        templateId: "tpl-1",
        brandTheme: {
          brandName: "Atelier",
          primaryColor: "red; background:url(javascript:alert(1))",
          logoUrl: "javascript:alert(1)",
        },
        sections: [],
        pageSize: "Tabloid",
        pdfACompliant: "yes",
        idempotencyKey: "",
      });

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        expect(invalid.code).toBe("SCHEMA_VALIDATION_FAILED");
        expect(invalid.contract).toBe(PDF_EXPORT_CONTRACT);
        expect(invalid.issues.length).toBeGreaterThanOrEqual(6);
      }
    });
  });

  describe("Deterministic HTML/AST serialization & XSS escaping", () => {
    it("produces byte-identical HTML, canonical AST, and SHA-256 digests regardless of key order", () => {
      const first = buildValidPayload({
        brandTheme: {
          brandName: "Atelier Studio",
          primaryColor: "#1D4ED8",
          secondaryColor: "#111827",
          metadata: { zeta: "last", alpha: "first", count: 42 },
        },
        sections: [
          {
            id: "s-2",
            heading: "Second",
            body: "Body 2",
            order: 2,
            metrics: { b: 2, a: 1 },
          },
          {
            id: "s-1",
            heading: "First",
            body: "Body 1",
            order: 1,
            metrics: { y: true, x: "ok" },
          },
        ],
      });

      const second = buildValidPayload({
        brandTheme: {
          secondaryColor: "#111827",
          primaryColor: "#1D4ED8",
          brandName: "Atelier Studio",
          metadata: { count: 42, alpha: "first", zeta: "last" },
        },
        sections: [
          {
            order: 1,
            body: "Body 1",
            heading: "First",
            id: "s-1",
            metrics: { x: "ok", y: true },
          },
          {
            order: 2,
            body: "Body 2",
            heading: "Second",
            id: "s-2",
            metrics: { a: 1, b: 2 },
          },
        ],
      });

      const outA = serializeTemplateToDeterministicHtml(first);
      const outB = serializeTemplateToDeterministicHtml(second);

      expect(outA.html).toBe(outB.html);
      expect(outA.canonicalAstJson).toBe(outB.canonicalAstJson);
      expect(outA.contentDigest).toBe(outB.contentDigest);
      expect(outA.jobFingerprint).toBe(outB.jobFingerprint);
      expect(outA.contentDigest).toMatch(/^[0-9a-f]{64}$/);
      expect(outA.jobFingerprint).toMatch(/^[0-9a-f]{64}$/);
    });

    it("escapes all HTML special characters to guarantee zero XSS injection", () => {
      const xssPayload = buildValidPayload({
        brandTheme: {
          brandName: '<script>alert("xss")</script>',
          primaryColor: "#000000",
          footerText: `"'<img src=x onerror=alert(1)>\``,
        },
        sections: [
          {
            id: "sec-xss",
            heading: "<svg/onload=alert(1)>",
            body: "<b>unsafe</b> & 'quoted'",
            callout: '<iframe src="evil"></iframe>',
          },
        ],
      });

      const serialized = serializeTemplateToDeterministicHtml(xssPayload);
      expect(serialized.html).not.toContain("<script>");
      expect(serialized.html).not.toContain("<svg/onload=");
      expect(serialized.html).not.toContain("<iframe");
      expect(serialized.html).toContain(
        "&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"
      );
      expect(serialized.html).toContain("&lt;svg/onload=alert(1)&gt;");
      expect(serialized.html).toContain("&#96;");
    });
  });

  describe("Export job tracking, [SES-1] ReBAC IDOR 403, idempotency, [SES-2] fallback, and [SES-3] events", () => {
    it("creates a rendered job in rj_webstudio_document_export_jobs_f24 and emits a CloudEvent", async () => {
      const capturedEvents: PdfExportCloudEvent[] = [];
      const adapter = createPdfExportAdapter({
        onEvent: (event) => {
          capturedEvents.push(event);
        },
      });

      const result = await adapter.createExportJob(
        buildValidPayload(),
        alphaActor
      );

      expect(result.status).toBe(201);
      expect(result.body.ok).toBe(true);
      if (result.body.ok) {
        expect(result.body.entity).toBe(PDF_EXPORT_ENTITY);
        expect(result.body.job.status).toBe("rendered");
        expect(result.body.job.degraded).toBe(false);
        expect(result.body.job.artifact?.pdfAProfile).toBe("PDF/A-2b");
        expect(result.body.event?.type).toBe(PDF_EXPORT_EVENT_TYPE);
        expect(result.body.event?.source).toBe(PDF_EXPORT_ROUTE);
      }

      expect(capturedEvents).toHaveLength(1);
      expect(adapter.getEmittedEvents()).toHaveLength(1);
    });

    it("enforces [SES-1] ReBAC tenant isolation and denies cross-tenant IDOR with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createPdfExportAdapter();

      const deniedCreate = await adapter.createExportJob(
        buildValidPayload({ tenantId: "tenant-alpha" }),
        betaActor
      );
      expect(deniedCreate.status).toBe(403);
      expect(deniedCreate.body.ok).toBe(false);
      if (!deniedCreate.body.ok) {
        expect(deniedCreate.body.code).toBe("TENANT_ACCESS_DENIED");
      }

      const created = await adapter.createExportJob(
        buildValidPayload({ tenantId: "tenant-alpha" }),
        alphaActor
      );
      expect(created.status).toBe(201);
      const jobId = created.body.ok ? created.body.job.jobId : "";

      const idorLookup = adapter.getExportJob(jobId, betaActor);
      expect(idorLookup.status).toBe(403);
      expect(idorLookup.body.ok).toBe(false);
      if (!idorLookup.body.ok) {
        expect(idorLookup.body.code).toBe("TENANT_ACCESS_DENIED");
      }

      const idorList = adapter.listExportJobs("tenant-alpha", betaActor);
      expect(idorList.status).toBe(403);
      expect(idorList.body.ok).toBe(false);
      if (!idorList.body.ok) {
        expect(idorList.body.code).toBe("TENANT_ACCESS_DENIED");
      }
    });

    it("replays identical idempotent requests (200) and rejects payload drift with 409 IDEMPOTENCY_CONFLICT", async () => {
      let renderCount = 0;
      const adapter = createPdfExportAdapter({
        renderer: (input) => {
          renderCount += 1;
          return {
            available: true,
            engine: "libreoffice",
            pdfBytesBase64: Buffer.from(`%PDF-${input.contentDigest}`).toString(
              "base64"
            ),
            pdfSha256: input.contentDigest,
            pageCount: 2,
            pdfAProfile: "PDF/A-2b",
            renderedAt: "2026-12-18T00:00:00.000Z",
          };
        },
      });

      const first = await adapter.createExportJob(
        buildValidPayload({ idempotencyKey: "idem-replay-01" }),
        alphaActor
      );
      expect(first.status).toBe(201);
      expect(renderCount).toBe(1);

      const replay = await adapter.createExportJob(
        buildValidPayload({ idempotencyKey: "idem-replay-01" }),
        alphaActor
      );
      expect(replay.status).toBe(200);
      expect(renderCount).toBe(1);
      if (replay.body.ok && first.body.ok) {
        expect(replay.body.idempotentReplay).toBe(true);
        expect(replay.body.job.jobId).toBe(first.body.job.jobId);
      }

      const conflict = await adapter.createExportJob(
        buildValidPayload({
          idempotencyKey: "idem-replay-01",
          pageSize: "Letter",
        }),
        alphaActor
      );
      expect(conflict.status).toBe(409);
      expect(conflict.body.ok).toBe(false);
      if (!conflict.body.ok) {
        expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });

    it("activates [SES-2] degraded fallback mode when upstream R01 PDF renderer is unavailable", async () => {
      const adapter = createPdfExportAdapter({
        renderer: () => {
          throw new Error("Upstream R01 Chromium renderer unavailable (503)");
        },
      });

      const degraded = await adapter.createExportJob(
        buildValidPayload({ idempotencyKey: "idem-degraded-01" }),
        alphaActor
      );

      expect(degraded.status).toBe(202);
      expect(degraded.body.ok).toBe(true);
      if (degraded.body.ok) {
        expect(degraded.body.degraded).toBe(true);
        expect(degraded.body.fallbackReason).toContain("unavailable");
        expect(degraded.body.job.status).toBe("queued");
        expect(degraded.body.job.degraded).toBe(true);
        expect(degraded.body.printableHtml).toContain("<!DOCTYPE html>");
        expect(degraded.body.ast.tag).toBe("html");
        expect(degraded.body.event?.data.degraded).toBe(true);
      }
    });
  });

  describe("SLA benchmark (< 900ms P95)", () => {
    it("completes PDF/A serialization and render dispatch well under 900ms P95", async () => {
      const adapter = createPdfExportAdapter();
      const iterations = 40;
      const latenciesMs: number[] = [];

      for (let i = 0; i < iterations; i += 1) {
        const start = performance.now();
        const res = await adapter.createExportJob(
          buildValidPayload({ idempotencyKey: `bench-key-${i}` }),
          alphaActor
        );
        const duration = performance.now() - start;
        expect(res.status).toBe(201);
        latenciesMs.push(duration);
      }

      const sorted = [...latenciesMs].sort((a, b) => a - b);
      const p95Index = Math.min(
        sorted.length - 1,
        Math.ceil(sorted.length * 0.95) - 1
      );
      const p95Ms = sorted[p95Index] ?? 0;

      expect(p95Ms).toBeLessThan(PDF_EXPORT_SLA_P95_MS);
    });
  });

  describe("Remix loader/action HTTP route contract", () => {
    it("handles POST action creation, GET loader lookup/list, and 401/403 enforcement", async () => {
      const unauthReq = new Request(
        `https://studio.atelier.local${PDF_EXPORT_ROUTE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(buildValidPayload()),
        }
      );
      const unauthRes = await handlePdfExportAction(unauthReq);
      expect(unauthRes.status).toBe(401);

      const postReq = new Request(
        `https://studio.atelier.local${PDF_EXPORT_ROUTE}`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": "tenant-alpha",
            "x-actor-id": "actor-01",
          },
          body: JSON.stringify(
            buildValidPayload({ idempotencyKey: "route-idem-01" })
          ),
        }
      );

      const postRes = await handlePdfExportAction(postReq);
      expect(postRes.status).toBe(201);
      const postBody = (await postRes.json()) as ExportSuccessBody;
      expect(postBody.ok).toBe(true);
      const createdJobId = postBody.job.jobId;

      const getJobReq = new Request(
        `https://studio.atelier.local${PDF_EXPORT_ROUTE}?jobId=${createdJobId}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-alpha",
            "x-actor-id": "actor-01",
          },
        }
      );
      const getJobRes = await handlePdfExportLoader(getJobReq);
      expect(getJobRes.status).toBe(200);
      const getJobBody = (await getJobRes.json()) as JobLookupBody;
      expect(getJobBody.job.jobId).toBe(createdJobId);

      const idorReq = new Request(
        `https://studio.atelier.local${PDF_EXPORT_ROUTE}?jobId=${createdJobId}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-beta",
            "x-actor-id": "actor-99",
          },
        }
      );
      const idorRes = await handlePdfExportLoader(idorReq);
      expect(idorRes.status).toBe(403);
      const idorBody = (await idorRes.json()) as ExportErrorBody;
      expect(idorBody.code).toBe("TENANT_ACCESS_DENIED");

      const listReq = new Request(
        `https://studio.atelier.local${PDF_EXPORT_ROUTE}`,
        {
          method: "GET",
          headers: {
            "x-tenant-id": "tenant-alpha",
            "x-actor-id": "actor-01",
          },
        }
      );
      const listRes = await handlePdfExportLoader(listReq);
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as JobListBody;
      expect(listBody.jobs).toHaveLength(1);
    });
  });
});

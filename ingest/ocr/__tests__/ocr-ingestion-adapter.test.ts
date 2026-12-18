import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  OCR_CLOUDEVENT_TYPE,
  OCR_CONTRACT_ID,
  OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE,
  OCR_ENTITY_NAME,
  OCR_OWNERSHIP_CODE,
  OCR_ROUTE_PATH,
  SUPPORTED_MIME_TYPES,
  createOcrIngestionAdapter,
  formatMarkdownTable,
  resetDefaultOcrIngestionAdapter,
  routeOcrEngine,
  validateOcrExtractionRequest,
} from "../index";
import type {
  AdapterErrorBody,
  CallerAuthContext,
  GetJobSuccessBody,
  ListJobsSuccessBody,
  OcrExtractionCloudEvent,
  OcrPageInput,
  SubmitJobSuccessBody,
} from "../index";
import * as remixRoute from "../../../apps/builder/app/routes/api.v2.rj_webstudio.r34-neural-ocr-r43-attachment-ingestion";

const TENANT_ALPHA: CallerAuthContext = {
  tenantId: "tenant-alpha",
  actorId: "actor-alpha-1",
};

const TENANT_BETA: CallerAuthContext = {
  tenantId: "tenant-beta",
  actorId: "actor-beta-1",
};

const makePrintedPage = (pageNumber = 1): OcrPageInput => {
  return {
    pageNumber,
    width: 1240,
    height: 1754,
    clarityScore: 0.94,
    layoutComplexity: 0.18,
    handwritingRatio: 0.02,
    rawText: "Invoice Number INV-2026-0042\nTotal Due USD 1490.00",
    language: "en",
  };
};

const makeTablePage = (pageNumber = 2): OcrPageInput => {
  return {
    pageNumber,
    width: 1240,
    height: 1754,
    clarityScore: 0.88,
    layoutComplexity: 0.78,
    handwritingRatio: 0.04,
    rawText: "Quarterly Revenue Summary",
    tableRows: [
      ["Quarter", "Region | Channel", "Amount"],
      ["Q1", "APAC | Direct", "42000"],
      ["Q2", "EMEA | Partner"],
    ],
    language: "en",
  };
};

const makeMediumLayoutPage = (pageNumber = 3): OcrPageInput => {
  return {
    pageNumber,
    width: 1240,
    height: 1754,
    clarityScore: 0.76,
    layoutComplexity: 0.45,
    handwritingRatio: 0.1,
    rawText: "Multi-column product specification sheet",
    language: "en",
  };
};

const makeHandwrittenPage = (pageNumber = 4): OcrPageInput => {
  return {
    pageNumber,
    width: 1240,
    height: 1754,
    clarityScore: 0.48,
    layoutComplexity: 0.3,
    handwritingRatio: 0.62,
    rawText: "Signed approval note by field inspector",
    language: "en",
  };
};

const makeValidPayload = (overrides: Record<string, unknown> = {}) => {
  return {
    tenantId: TENANT_ALPHA.tenantId,
    actorId: TENANT_ALPHA.actorId,
    attachmentId: "att-pdf-001",
    mimeType: "application/pdf",
    pages: [makePrintedPage(1)],
    confidenceThreshold: 0.8,
    preferredEngine: "auto",
    idempotencyKey: "idem-key-0001",
    ...overrides,
  };
};

describe("R05-F30: R34 Neural OCR & R43 Attachment Ingestion (OWN-02)", () => {
  beforeEach(() => {
    resetDefaultOcrIngestionAdapter();
  });

  describe("OWN-02 (contracts.pdf.ops.http.v1) schema validation", () => {
    it("accepts all supported MIME types and normalizes defaults", () => {
      for (const mimeType of SUPPORTED_MIME_TYPES) {
        const result = validateOcrExtractionRequest(
          makeValidPayload({
            mimeType,
            preferredEngine: undefined,
          })
        );
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.value.mimeType).toBe(mimeType);
          expect(result.value.preferredEngine).toBe("auto");
        }
      }
    });

    it("rejects non-object bodies, unsupported MIME types, invalid thresholds, and duplicate page numbers", () => {
      const nonObject = validateOcrExtractionRequest("invalid");
      expect(nonObject.ok).toBe(false);

      const invalid = validateOcrExtractionRequest(
        makeValidPayload({
          tenantId: "",
          mimeType: "text/plain",
          confidenceThreshold: 1.5,
          preferredEngine: "unknown-engine",
          idempotencyKey: "short",
          pages: [makePrintedPage(1), makePrintedPage(1)],
        })
      );

      expect(invalid.ok).toBe(false);
      if (!invalid.ok) {
        const fields = invalid.issues.map((issue) => issue.field);
        expect(fields).toContain("tenantId");
        expect(fields).toContain("mimeType");
        expect(fields).toContain("confidenceThreshold");
        expect(fields).toContain("preferredEngine");
        expect(fields).toContain("idempotencyKey");
        expect(fields).toContain("pages[1].pageNumber");
      }
    });
  });

  describe("Confidence-routed multi-engine OCR pipeline", () => {
    it("routes printed, tabular/layout-heavy, medium-layout, and handwritten pages to tesseract, surya, paddle, and minicpm-v", () => {
      const printed = routeOcrEngine(makePrintedPage(1), 0.8, "auto");
      expect(printed.selectedEngine).toBe("tesseract");
      expect(printed.degraded).toBe(false);

      const tabular = routeOcrEngine(makeTablePage(2), 0.8, "auto");
      expect(tabular.selectedEngine).toBe("surya");
      expect(tabular.degraded).toBe(false);

      const medium = routeOcrEngine(makeMediumLayoutPage(3), 0.8, "auto");
      expect(medium.selectedEngine).toBe("paddle");
      expect(medium.degraded).toBe(false);

      const handwritten = routeOcrEngine(makeHandwrittenPage(4), 0.8, "auto");
      expect(handwritten.selectedEngine).toBe("minicpm-v");
      expect(handwritten.degraded).toBe(false);
    });

    it("honors explicit preferredEngine selection", () => {
      const explicit = routeOcrEngine(makePrintedPage(1), 0.8, "surya");
      expect(explicit.requestedEngine).toBe("surya");
      expect(explicit.selectedEngine).toBe("surya");
      expect(explicit.routingReason).toBe("explicit_preferred_engine:surya");
    });

    it("emits normalized word bounding boxes and Markdown table representations", () => {
      const adapter = createOcrIngestionAdapter();
      const result = adapter.submitJob(
        makeValidPayload({
          pages: [
            makePrintedPage(1),
            makeTablePage(2),
            makeMediumLayoutPage(3),
            makeHandwrittenPage(4),
          ],
        }),
        TENANT_ALPHA
      );

      expect(result.status).toBe(201);
      const body = result.body as SubmitJobSuccessBody;
      expect(body.job.entity).toBe(OCR_ENTITY_NAME);
      expect(body.job.contract).toBe(OCR_CONTRACT_ID);
      expect(body.job.ownership).toBe(OCR_OWNERSHIP_CODE);
      expect(body.job.engineSummary).toEqual({
        tesseract: 1,
        surya: 1,
        paddle: 1,
        "minicpm-v": 1,
      });

      for (const page of body.job.pages) {
        expect(page.words.length).toBeGreaterThan(0);
        for (const word of page.words) {
          expect(word.x).toBeGreaterThanOrEqual(0);
          expect(word.y).toBeGreaterThanOrEqual(0);
          expect(word.width).toBeGreaterThan(0);
          expect(word.height).toBeGreaterThan(0);
          expect(word.x + word.width).toBeLessThanOrEqual(1.0001);
          expect(word.y + word.height).toBeLessThanOrEqual(1.0001);
          expect(word.confidence).toBeGreaterThanOrEqual(0);
          expect(word.confidence).toBeLessThanOrEqual(1);
          expect(word.text.length).toBeGreaterThan(0);
        }
      }

      const tablePage = body.job.pages[1];
      expect(tablePage).toBeDefined();
      expect(tablePage?.markdownTables.length).toBe(1);
      expect(tablePage?.markdownTables[0]).toContain(
        "| Quarter | Region \\| Channel | Amount |"
      );
      expect(tablePage?.markdownTables[0]).toContain("| --- | --- | --- |");
      expect(tablePage?.markdownTables[0]).toContain(
        "| Q2 | EMEA \\| Partner |  |"
      );

      const directTable = formatMarkdownTable([
        ["ColA", "ColB"],
        ["1", "2"],
      ]);
      expect(directTable).toBe("| ColA | ColB |\n| --- | --- |\n| 1 | 2 |");
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant submission, job retrieval, and job listing with TENANT_ACCESS_DENIED", () => {
      const adapter = createOcrIngestionAdapter();

      const crossSubmit = adapter.submitJob(makeValidPayload(), TENANT_BETA);
      expect(crossSubmit.status).toBe(403);
      expect((crossSubmit.body as AdapterErrorBody).error.code).toBe(
        "TENANT_ACCESS_DENIED"
      );

      const created = adapter.submitJob(makeValidPayload(), TENANT_ALPHA);
      expect(created.status).toBe(201);
      const createdJobId = (created.body as SubmitJobSuccessBody).job.jobId;

      const idorRead = adapter.getJob(createdJobId, TENANT_BETA);
      expect(idorRead.status).toBe(403);
      expect((idorRead.body as AdapterErrorBody).error.code).toBe(
        "TENANT_ACCESS_DENIED"
      );

      const idorList = adapter.listJobs(TENANT_ALPHA.tenantId, TENANT_BETA);
      expect(idorList.status).toBe(403);
      expect((idorList.body as AdapterErrorBody).error.code).toBe(
        "TENANT_ACCESS_DENIED"
      );

      const delegatedActor: CallerAuthContext = {
        tenantId: "tenant-ops",
        actorId: "actor-ops-auditor",
        allowedTenants: [TENANT_ALPHA.tenantId],
      };
      const authorizedRead = adapter.getJob(createdJobId, delegatedActor);
      expect(authorizedRead.status).toBe(200);
      expect((authorizedRead.body as GetJobSuccessBody).job.jobId).toBe(
        createdJobId
      );
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical payloads without duplicate events and returns 409 on payload mismatch", () => {
      const adapter = createOcrIngestionAdapter();
      const payload = makeValidPayload({ idempotencyKey: "idem-replay-1001" });

      const first = adapter.submitJob(payload, TENANT_ALPHA);
      expect(first.status).toBe(201);
      const firstBody = first.body as SubmitJobSuccessBody;
      expect(firstBody.idempotentReplay).toBe(false);
      expect(adapter.getEmittedEvents().length).toBe(1);

      const replay = adapter.submitJob(payload, TENANT_ALPHA);
      expect(replay.status).toBe(200);
      expect(replay.headers?.["x-idempotent-replay"]).toBe("true");
      const replayBody = replay.body as SubmitJobSuccessBody;
      expect(replayBody.idempotentReplay).toBe(true);
      expect(replayBody.job.jobId).toBe(firstBody.job.jobId);
      expect(replayBody.event).toBeNull();
      expect(adapter.getEmittedEvents().length).toBe(1);

      const conflict = adapter.submitJob(
        makeValidPayload({
          idempotencyKey: "idem-replay-1001",
          attachmentId: "att-pdf-different-999",
        }),
        TENANT_ALPHA
      );
      expect(conflict.status).toBe(409);
      expect((conflict.body as AdapterErrorBody).error.code).toBe(
        "IDEMPOTENCY_CONFLICT"
      );
    });
  });

  describe("[SES-2] Degraded CPU-only fallback drill", () => {
    it("falls back to CPU tesseract when GPU/VLM engines surya and minicpm-v are unavailable", () => {
      const adapter = createOcrIngestionAdapter({
        engineAvailability: {
          tesseract: true,
          surya: false,
          paddle: false,
          "minicpm-v": false,
        },
      });

      const result = adapter.submitJob(
        makeValidPayload({
          idempotencyKey: "idem-degraded-2001",
          pages: [makeTablePage(1), makeHandwrittenPage(2)],
        }),
        TENANT_ALPHA
      );

      expect(result.status).toBe(201);
      const body = result.body as SubmitJobSuccessBody;
      expect(body.job.status).toBe("degraded_completed");
      expect(body.job.degraded).toBe(true);
      expect(body.job.fallbackReason).toContain("surya unavailable");
      expect(body.job.fallbackReason).toContain("minicpm-v unavailable");
      expect(body.job.engineSummary).toEqual({
        tesseract: 2,
        surya: 0,
        paddle: 0,
        "minicpm-v": 0,
      });

      adapter.setEngineAvailability({ tesseract: false });
      const exhausted = adapter.submitJob(
        makeValidPayload({ idempotencyKey: "idem-exhausted-2002" }),
        TENANT_ALPHA
      );
      expect(exhausted.status).toBe(503);
      expect((exhausted.body as AdapterErrorBody).error.code).toBe(
        "SERVICE_UNAVAILABLE"
      );
    });
  });

  describe("[SES-3] CloudEvents emission", () => {
    it("emits com.atelier.r05.r34_neural_ocr_r43_attachment_ingestion.v1 CloudEvents", () => {
      const observed: OcrExtractionCloudEvent[] = [];
      const adapter = createOcrIngestionAdapter({
        onEvent: (event) => {
          observed.push(event);
        },
      });

      const result = adapter.submitJob(
        makeValidPayload({ idempotencyKey: "idem-event-3001" }),
        TENANT_ALPHA
      );
      expect(result.status).toBe(201);
      const body = result.body as SubmitJobSuccessBody;

      expect(observed.length).toBe(1);
      const event = observed[0];
      expect(event?.specversion).toBe("1.0");
      expect(event?.type).toBe(OCR_CLOUDEVENT_TYPE);
      expect(event?.source).toBe(OCR_ROUTE_PATH);
      expect(event?.subject).toBe(`${OCR_ENTITY_NAME}/${body.job.jobId}`);
      expect(event?.data.tenantId).toBe(TENANT_ALPHA.tenantId);
      expect(event?.data.attachmentId).toBe("att-pdf-001");
      expect(event?.data.slaMet).toBe(true);
    });
  });

  describe("SLA benchmark (< 180ms/page CPU fast-path)", () => {
    it("processes a 25-page CPU fast-path batch well under 180ms/page", () => {
      const adapter = createOcrIngestionAdapter();
      const pages: OcrPageInput[] = [];
      for (let i = 1; i <= 25; i += 1) {
        pages.push({
          pageNumber: i,
          width: 1240,
          height: 1754,
          clarityScore: 0.95,
          layoutComplexity: 0.15,
          handwritingRatio: 0.01,
          rawText: `Page ${i} financial statement line item alpha beta gamma delta epsilon\nTotal amount verified 9950.00`,
          language: "en",
        });
      }

      const startedAt = performance.now();
      const result = adapter.submitJob(
        makeValidPayload({
          idempotencyKey: "idem-sla-bench-4001",
          pages,
        }),
        TENANT_ALPHA
      );
      const elapsedMs = performance.now() - startedAt;

      expect(result.status).toBe(201);
      const body = result.body as SubmitJobSuccessBody;
      expect(body.job.engineSummary.tesseract).toBe(25);
      expect(body.job.slaMet).toBe(true);
      expect(body.job.avgMsPerPage).toBeLessThan(
        OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE
      );
      expect(elapsedMs / 25).toBeLessThan(OCR_CPU_FAST_PATH_SLA_MS_PER_PAGE);
    });
  });

  describe("Remix loader/action route contract", () => {
    it("exports only loader and action and handles full HTTP lifecycle with ReBAC enforcement", async () => {
      const exportedKeys = Object.keys(remixRoute).sort();
      expect(exportedKeys).toEqual(["action", "loader"]);

      const unauthRes = await remixRoute.loader({
        request: new Request(`https://studio.local${OCR_ROUTE_PATH}`, {
          method: "GET",
        }),
      });
      expect(unauthRes.status).toBe(401);

      const postRequest = new Request(`https://studio.local${OCR_ROUTE_PATH}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": TENANT_ALPHA.tenantId,
          "x-actor-id": TENANT_ALPHA.actorId,
        },
        body: JSON.stringify(
          makeValidPayload({ idempotencyKey: "idem-remix-5001" })
        ),
      });
      const postRes = await remixRoute.action({ request: postRequest });
      expect(postRes.status).toBe(201);
      expect(postRes.headers.get("x-contract-id")).toBe(OCR_CONTRACT_ID);
      const createdBody = (await postRes.json()) as SubmitJobSuccessBody;

      const getByIdRes = await remixRoute.loader({
        request: new Request(
          `https://studio.local${OCR_ROUTE_PATH}?jobId=${createdBody.job.jobId}`,
          {
            method: "GET",
            headers: {
              "x-tenant-id": TENANT_ALPHA.tenantId,
              "x-actor-id": TENANT_ALPHA.actorId,
            },
          }
        ),
      });
      expect(getByIdRes.status).toBe(200);
      const fetched = (await getByIdRes.json()) as GetJobSuccessBody;
      expect(fetched.job.jobId).toBe(createdBody.job.jobId);

      const idorRes = await remixRoute.loader({
        request: new Request(
          `https://studio.local${OCR_ROUTE_PATH}?jobId=${createdBody.job.jobId}`,
          {
            method: "GET",
            headers: {
              "x-tenant-id": TENANT_BETA.tenantId,
              "x-actor-id": TENANT_BETA.actorId,
            },
          }
        ),
      });
      expect(idorRes.status).toBe(403);
      const idorBody = (await idorRes.json()) as AdapterErrorBody;
      expect(idorBody.error.code).toBe("TENANT_ACCESS_DENIED");

      const listRes = await remixRoute.loader({
        request: new Request(`https://studio.local${OCR_ROUTE_PATH}`, {
          method: "GET",
          headers: {
            "x-tenant-id": TENANT_ALPHA.tenantId,
            "x-actor-id": TENANT_ALPHA.actorId,
          },
        }),
      });
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as ListJobsSuccessBody;
      expect(listed.entity).toBe(OCR_ENTITY_NAME);
      expect(listed.jobs.length).toBe(1);

      const badJsonRes = await remixRoute.action({
        request: new Request(`https://studio.local${OCR_ROUTE_PATH}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-id": TENANT_ALPHA.tenantId,
            "x-actor-id": TENANT_ALPHA.actorId,
          },
          body: "{not-valid-json",
        }),
      });
      expect(badJsonRes.status).toBe(400);

      const wrongMethodRes = await remixRoute.action({
        request: new Request(`https://studio.local${OCR_ROUTE_PATH}`, {
          method: "PUT",
          headers: {
            "x-tenant-id": TENANT_ALPHA.tenantId,
            "x-actor-id": TENANT_ALPHA.actorId,
          },
        }),
      });
      expect(wrongMethodRes.status).toBe(405);
    });
  });
});

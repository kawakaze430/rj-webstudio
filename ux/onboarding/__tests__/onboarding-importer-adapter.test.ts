import { beforeEach, describe, expect, it } from "vitest";
import {
  CORE_UNIQUE_PROTOCOL,
  LCP_BUDGET_MS,
  OFFLINE_INTERACTIVE_TEMPLATES,
  ONBOARDING_ENTITY_NAME,
  ONBOARDING_EVENT_TYPE,
  ONBOARDING_ROUTE_PATH,
  createInMemoryEventSink,
  createOnboardingImporterAdapter,
  createOnboardingProgressStore,
  defaultOnboardingAdapter,
  importExternalProject,
  isValidStepTransition,
  sanitizeHtmlPayload,
  validateCoreUniqueImportRequest,
} from "../index";
import type {
  ExternalTemplateRegistry,
  InteractiveTemplate,
  OnboardingActionSuccess,
  OnboardingErrorResponse,
} from "../index";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.zero-friction-importer-interactive-templates";

const BASE_URL = `https://studio.rj.test${ONBOARDING_ROUTE_PATH}`;

const makeValidPayload = (
  overrides: Partial<Record<string, unknown>> = {}
): Record<string, unknown> => {
  return {
    protocol: CORE_UNIQUE_PROTOCOL,
    tenantId: "tenant-alpha",
    actorId: "actor-001",
    sourceFormat: "html",
    sourcePayload:
      '<section><h1>Hello Studio</h1><p>Fast onboarding</p><button onclick="alert(1)">Go</button></section>',
    templateId: "tpl-saas-launch-v1",
    targetStep: "template_selected",
    idempotencyKey: "idem-key-0001",
    ...overrides,
  };
};

describe("R05-F19 Zero-Friction Importer & Interactive Templates", () => {
  beforeEach(() => {
    defaultOnboardingAdapter.store.reset();
    defaultOnboardingAdapter.eventSink.clear();
  });

  describe("Core-Unique (internal.core.v1) schema validation", () => {
    it("accepts a valid internal.core.v1 import payload", () => {
      const result = validateCoreUniqueImportRequest(makeValidPayload());
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.protocol).toBe(CORE_UNIQUE_PROTOCOL);
        expect(result.value.tenantId).toBe("tenant-alpha");
        expect(result.value.sourceFormat).toBe("html");
      }
    });

    it("rejects wrong protocol, unsupported sourceFormat, invalid step, and short idempotencyKey", () => {
      const result = validateCoreUniqueImportRequest({
        protocol: "internal.core.v99",
        tenantId: "",
        actorId: "a",
        sourceFormat: "xml-legacy",
        sourcePayload: "   ",
        templateId: "",
        targetStep: "unknown_step",
        idempotencyKey: "12",
      });

      expect(result.ok).toBe(false);
      if (!result.ok) {
        const fields = result.errors.map((issue) => issue.field);
        expect(fields).toContain("protocol");
        expect(fields).toContain("tenantId");
        expect(fields).toContain("actorId");
        expect(fields).toContain("sourceFormat");
        expect(fields).toContain("sourcePayload");
        expect(fields).toContain("templateId");
        expect(fields).toContain("targetStep");
        expect(fields).toContain("idempotencyKey");
      }
    });
  });

  describe("HTML, Figma Tokens, Webflow JSON, and Markdown import + XSS sanitization", () => {
    it("strips script tags, inline on* handlers, and javascript: URIs from HTML", async () => {
      const xssHtml =
        '<h1>Welcome</h1><script>window.pwned = true;</script><a href="javascript:alert(1)" onclick="steal()">Click</a><p onmouseover="evil()">Safe copy</p>';
      const sanitized = sanitizeHtmlPayload(xssHtml);
      expect(sanitized.strippedCount).toBeGreaterThanOrEqual(4);
      expect(sanitized.sanitized).not.toContain("<script");
      expect(sanitized.sanitized).not.toContain("onclick");
      expect(sanitized.sanitized).not.toContain("onmouseover");
      expect(sanitized.sanitized).not.toContain("javascript:");

      const imported = await importExternalProject({
        sourceFormat: "html",
        sourcePayload: xssHtml,
        templateId: "tpl-saas-launch-v1",
      });

      expect(imported.sanitizedStrippedCount).toBeGreaterThanOrEqual(4);
      expect(imported.nodes.some((n) => n.text === "Welcome")).toBe(true);
      expect(imported.nodes.some((n) => n.text === "Safe copy")).toBe(true);
      expect(imported.withinLcpBudget).toBe(true);
      expect(imported.estimatedLcpMs).toBeLessThan(LCP_BUDGET_MS);
    });

    it("parses figma-tokens JSON into merged token maps deterministically", async () => {
      const figmaJson = JSON.stringify({
        brand: {
          primary: { value: "#ff5500", type: "color" },
          spacingBase: { value: 8, type: "dimension" },
        },
        note: '<script>alert("xss")</script>Clean token',
      });

      const first = await importExternalProject({
        sourceFormat: "figma-tokens",
        sourcePayload: figmaJson,
        templateId: "tpl-docs-hub-v1",
      });
      const second = await importExternalProject({
        sourceFormat: "figma-tokens",
        sourcePayload: figmaJson,
        templateId: "tpl-docs-hub-v1",
      });

      expect(first.mappedTokens["brand.primary"]).toBe("#ff5500");
      expect(first.mappedTokens["brand.spacingBase"]).toBe("8");
      expect(first.mappedTokens.note).toBe("Clean token");
      expect(first.sanitizedStrippedCount).toBeGreaterThanOrEqual(1);
      expect(first.nodes).toEqual(second.nodes);
    });

    it("parses webflow-json nodes and strips dangerous tags and event attributes", async () => {
      const webflowPayload = JSON.stringify({
        nodes: [
          {
            tag: "h2",
            text: "Hero Title",
            attributes: { class: "hero-h2", onclick: "bad()" },
          },
          {
            tag: "script",
            text: "alert(1)",
            attributes: { href: "javascript:void(0)" },
          },
        ],
        styles: {
          accent: "#14b8a6",
        },
      });

      const imported = await importExternalProject({
        sourceFormat: "webflow-json",
        sourcePayload: webflowPayload,
        templateId: "tpl-portfolio-studio-v1",
      });

      expect(imported.sanitizedStrippedCount).toBeGreaterThanOrEqual(3);
      expect(imported.mappedTokens["webflow.accent"]).toBe("#14b8a6");
      const heroNode = imported.nodes.find((n) => n.text === "Hero Title");
      expect(heroNode).toBeDefined();
      expect(heroNode?.attributes.onclick).toBeUndefined();
      expect(heroNode?.attributes.class).toBe("hero-h2");
    });

    it("parses markdown-docs headings, lists, and paragraphs while stripping embedded XSS", async () => {
      const mdPayload = [
        "# Getting Started",
        "- Fast setup",
        "<script>evil()</script>",
        "Build visually without friction.",
      ].join("\n");

      const imported = await importExternalProject({
        sourceFormat: "markdown-docs",
        sourcePayload: mdPayload,
        templateId: "tpl-docs-hub-v1",
      });

      expect(imported.sanitizedStrippedCount).toBeGreaterThanOrEqual(1);
      expect(
        imported.nodes.some(
          (n) => n.type === "heading" && n.text === "Getting Started"
        )
      ).toBe(true);
      expect(
        imported.nodes.some((n) => n.type === "list" && n.text === "Fast setup")
      ).toBe(true);
      expect(
        imported.nodes.some(
          (n) =>
            n.type === "paragraph" &&
            n.text === "Build visually without friction."
        )
      ).toBe(true);
    });
  });

  describe("Progressive disclosure state machine & interactive template catalog", () => {
    it("enforces sequential transitions and records per-step timestamps", async () => {
      expect(isValidStepTransition("not_started", "template_selected")).toBe(
        true
      );
      expect(isValidStepTransition("not_started", "published")).toBe(false);
      expect(isValidStepTransition("published", "template_selected")).toBe(
        false
      );

      let tick = 0;
      const adapter = createOnboardingImporterAdapter({
        now: () => {
          tick += 1;
          return new Date(`2026-12-18T00:00:0${tick}.000Z`);
        },
      });
      const ctx = {
        callerTenantId: "tenant-alpha",
        callerActorId: "actor-001",
      };

      const steps = [
        "template_selected",
        "source_imported",
        "tokens_mapped",
        "published",
      ] as const;

      let progressId = "prog-flow-1";
      for (let i = 0; i < steps.length; i += 1) {
        const step = steps[i];
        const res = await adapter.processOnboardingAction(
          makeValidPayload({
            progressId,
            targetStep: step,
            idempotencyKey: `idem-step-${i}`,
          }),
          ctx
        );
        expect(res.status).toBe(200);
        if (res.body.ok) {
          progressId = res.body.record.progressId;
          expect(res.body.record.currentStep).toBe(step);
          expect(res.body.record.stepTimestamps[step]).toBeDefined();
          expect(res.body.record.estimatedLcpMs).toBeLessThan(LCP_BUDGET_MS);
          expect(res.body.record.withinLcpBudget).toBe(true);
        }
      }

      const finalRecord = adapter.store.getById(progressId);
      expect(finalRecord?.entity).toBe(ONBOARDING_ENTITY_NAME);
      expect(Object.keys(finalRecord?.stepTimestamps ?? {})).toEqual([
        "template_selected",
        "source_imported",
        "tokens_mapped",
        "published",
      ]);
    });

    it("rejects skipped or backward progressive disclosure transitions with 422", async () => {
      const adapter = createOnboardingImporterAdapter();
      const ctx = {
        callerTenantId: "tenant-alpha",
        callerActorId: "actor-001",
      };

      const skipped = await adapter.processOnboardingAction(
        makeValidPayload({
          progressId: "prog-skip-1",
          targetStep: "published",
          idempotencyKey: "idem-skip-1",
        }),
        ctx
      );

      expect(skipped.status).toBe(422);
      expect(skipped.body.ok).toBe(false);
      if (!skipped.body.ok) {
        expect(skipped.body.code).toBe("INVALID_STATE_TRANSITION");
      }
    });

    it("exposes interactive starter templates all meeting < 1200ms LCP SLA", async () => {
      const adapter = createOnboardingImporterAdapter();
      const catalog = await adapter.listTemplates();
      expect(catalog.templates.length).toBe(
        OFFLINE_INTERACTIVE_TEMPLATES.length
      );
      expect(catalog.degraded).toBe(false);
      for (const tpl of catalog.templates) {
        expect(tpl.estimatedLcpMs).toBeLessThan(LCP_BUDGET_MS);
        expect(tpl.interactiveBlocks.length).toBeGreaterThan(0);
      }
    });
  });

  describe("[SES-1] ReBAC tenant isolation & IDOR 403 denial", () => {
    it("denies cross-tenant action execution with 403 TENANT_ACCESS_DENIED", async () => {
      const adapter = createOnboardingImporterAdapter();
      const res = await adapter.processOnboardingAction(
        makeValidPayload({ tenantId: "tenant-victim" }),
        { callerTenantId: "tenant-attacker", callerActorId: "actor-evil" }
      );

      expect(res.status).toBe(403);
      expect(res.body.ok).toBe(false);
      if (!res.body.ok) {
        expect(res.body.code).toBe("TENANT_ACCESS_DENIED");
      }
    });

    it("blocks cross-tenant IDOR mutation of an existing progressId with 403", async () => {
      const adapter = createOnboardingImporterAdapter();

      const created = await adapter.processOnboardingAction(
        makeValidPayload({
          tenantId: "tenant-a",
          progressId: "shared-prog-id",
          idempotencyKey: "idem-tenant-a-1",
        }),
        { callerTenantId: "tenant-a", callerActorId: "actor-a" }
      );
      expect(created.status).toBe(200);

      const idorAttempt = await adapter.processOnboardingAction(
        makeValidPayload({
          tenantId: "tenant-b",
          actorId: "actor-b",
          progressId: "shared-prog-id",
          targetStep: "source_imported",
          idempotencyKey: "idem-tenant-b-1",
        }),
        { callerTenantId: "tenant-b", callerActorId: "actor-b" }
      );

      expect(idorAttempt.status).toBe(403);
      expect(idorAttempt.body.ok).toBe(false);
      if (!idorAttempt.body.ok) {
        expect(idorAttempt.body.code).toBe("TENANT_ACCESS_DENIED");
      }
    });
  });

  describe("Idempotency replay & 409 conflict detection", () => {
    it("replays identical idempotencyKey with idempotentReplay=true without emitting duplicate events", async () => {
      const eventSink = createInMemoryEventSink();
      const adapter = createOnboardingImporterAdapter({ eventSink });
      const ctx = {
        callerTenantId: "tenant-alpha",
        callerActorId: "actor-001",
      };
      const payload = makeValidPayload({ idempotencyKey: "idem-replay-100" });

      const first = await adapter.processOnboardingAction(payload, ctx);
      const second = await adapter.processOnboardingAction(payload, ctx);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      if (first.body.ok && second.body.ok) {
        expect(first.body.idempotentReplay).toBe(false);
        expect(second.body.idempotentReplay).toBe(true);
        expect(second.body.record.progressId).toBe(
          first.body.record.progressId
        );
      }
      expect(eventSink.getEvents()).toHaveLength(1);
    });

    it("returns 409 IDEMPOTENCY_CONFLICT when same idempotencyKey is reused with different payload", async () => {
      const adapter = createOnboardingImporterAdapter();
      const ctx = {
        callerTenantId: "tenant-alpha",
        callerActorId: "actor-001",
      };

      const first = await adapter.processOnboardingAction(
        makeValidPayload({
          idempotencyKey: "idem-conflict-1",
          templateId: "tpl-saas-launch-v1",
        }),
        ctx
      );
      expect(first.status).toBe(200);

      const conflict = await adapter.processOnboardingAction(
        makeValidPayload({
          idempotencyKey: "idem-conflict-1",
          templateId: "tpl-docs-hub-v1",
        }),
        ctx
      );

      expect(conflict.status).toBe(409);
      expect(conflict.body.ok).toBe(false);
      if (!conflict.body.ok) {
        expect(conflict.body.code).toBe("IDEMPOTENCY_CONFLICT");
      }
    });
  });

  describe("[SES-2] Degraded fallback drill & [SES-3] CloudEvents emission", () => {
    it("falls back to offline templates and local sanitizer when external registry fails", async () => {
      const failingRegistry: ExternalTemplateRegistry = {
        getTemplate: async (): Promise<InteractiveTemplate | null> => {
          throw new Error("registry_timeout_504");
        },
        listTemplates: async (): Promise<readonly InteractiveTemplate[]> => {
          throw new Error("registry_timeout_504");
        },
      };

      const eventSink = createInMemoryEventSink();
      const store = createOnboardingProgressStore();
      const adapter = createOnboardingImporterAdapter({
        store,
        eventSink,
        externalRegistry: failingRegistry,
      });

      const res = await adapter.processOnboardingAction(
        makeValidPayload({ idempotencyKey: "idem-degraded-1" }),
        { callerTenantId: "tenant-alpha", callerActorId: "actor-001" }
      );

      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(true);
      if (res.body.ok) {
        expect(res.body.degraded).toBe(true);
        expect(res.body.fallbackReason).toContain(
          "external_template_registry_unavailable"
        );
        expect(res.body.record.withinLcpBudget).toBe(true);
        expect(res.body.event.type).toBe(ONBOARDING_EVENT_TYPE);
        expect(res.body.event.specversion).toBe("1.0");
        expect(res.body.event.data.entity).toBe(ONBOARDING_ENTITY_NAME);
        expect(res.body.event.data.degraded).toBe(true);
      }

      const emitted = eventSink.getEvents();
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.type).toBe(ONBOARDING_EVENT_TYPE);

      const catalog = await adapter.listTemplates();
      expect(catalog.degraded).toBe(true);
      expect(catalog.templates.length).toBe(
        OFFLINE_INTERACTIVE_TEMPLATES.length
      );
    });
  });

  describe("Remix route loader & action contract", () => {
    it("handles POST action, GET loader list, GET by progressId, and IDOR 403 over HTTP Request/Response", async () => {
      const postRequest = new Request(BASE_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route",
        },
        body: JSON.stringify(
          makeValidPayload({
            tenantId: "tenant-route",
            actorId: "actor-route",
            progressId: "prog-route-1",
            idempotencyKey: "idem-route-1",
          })
        ),
      });

      const postResponse = await routeAction({ request: postRequest });
      expect(postResponse.status).toBe(200);
      const postJson = (await postResponse.json()) as OnboardingActionSuccess;
      expect(postJson.ok).toBe(true);
      expect(postJson.entity).toBe(ONBOARDING_ENTITY_NAME);
      expect(postJson.record.estimatedLcpMs).toBeLessThan(LCP_BUDGET_MS);

      const getListReq = new Request(`${BASE_URL}?tenantId=tenant-route`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-route",
          "x-actor-id": "actor-route",
        },
      });
      const getListRes = await routeLoader({ request: getListReq });
      expect(getListRes.status).toBe(200);
      const listJson = (await getListRes.json()) as {
        readonly ok: boolean;
        readonly records: readonly { readonly progressId: string }[];
        readonly templates: readonly InteractiveTemplate[];
      };
      expect(listJson.ok).toBe(true);
      expect(listJson.records).toHaveLength(1);
      expect(listJson.records[0]?.progressId).toBe("prog-route-1");
      expect(listJson.templates.length).toBeGreaterThan(0);

      // Cross-tenant IDOR GET check
      const idorGetReq = new Request(`${BASE_URL}?progressId=prog-route-1`, {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-other",
          "x-actor-id": "actor-other",
        },
      });
      const idorGetRes = await routeLoader({ request: idorGetReq });
      expect(idorGetRes.status).toBe(403);
      const idorJson = (await idorGetRes.json()) as OnboardingErrorResponse;
      expect(idorJson.code).toBe("TENANT_ACCESS_DENIED");
    });
  });
});

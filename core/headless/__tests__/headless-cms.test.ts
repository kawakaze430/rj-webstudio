import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  F04_ERROR_CODES,
  F04_FEATURE_FLAG,
  F04_REQUIRED_SCOPES,
  F04_STATE_STATUSES,
  handleHeadlessCmsHttpRequest,
  HeadlessCmsGraphQlBindingAdapter,
  HeadlessCmsGraphQlBindingService,
  R05_F04_METADATA,
  validateSsrfSafeUrl,
  verifySourceSpanGround,
  verifyStateChecksumChain,
} from "../index";
import type {
  HeadlessCmsBindingPayload,
  HeadlessCmsBindingRequest,
  HeadlessCmsErrorEnvelope,
  PersistedF04StateRecord,
  R38StructuredOutputProvider,
  StructuredTelemetryEvent,
  WebhookDispatcher,
} from "../index";

const SAMPLE_SDL = [
  "type LandingPage {",
  "  headline: String!",
  "  heroImage: Asset!",
  "  bodyCopy: JSON",
  "  publishedAt: DateTime",
  "  relatedAuthor: Reference",
  "}",
].join("\n");

const buildSampleRequest = (
  overrides: Partial<HeadlessCmsBindingRequest> = {}
): HeadlessCmsBindingRequest => {
  return {
    tenantId: "tenant_alpha",
    idempotencyKey: "idem-landing-page-0001",
    cmsProvider: "contentful",
    cmsEndpointUrl: "https://graphql.contentful.com/content/v1/spaces/demo",
    operationName: "GetLandingPage",
    rootTypeName: "LandingPage",
    sourceDocument: SAMPLE_SDL,
    dtcgTokenRefs: [
      "tokens.typography.heading.xl",
      "tokens.media.hero.aspect",
      "tokens.typography.body.md",
    ],
    fields: [
      {
        name: "headline",
        type: "string",
        required: true,
        astTag: "ast.heading.primary",
      },
      {
        name: "heroImage",
        type: "asset",
        required: true,
        astTag: "ast.media.hero",
      },
      {
        name: "bodyCopy",
        type: "richtext",
        required: false,
      },
      {
        name: "publishedAt",
        type: "date",
        required: false,
      },
      {
        name: "relatedAuthor",
        type: "reference",
        required: false,
      },
    ],
    ...overrides,
  };
};

const createMockR38Provider = (
  options: {
    readonly failCount?: number;
    readonly alwaysFail?: boolean;
    readonly delayMs?: number;
    readonly onCall?: () => void;
  } = {}
): R38StructuredOutputProvider => {
  let remainingFailures = options.failCount ?? 0;
  return {
    extractBindings: async ({ rootTypeName, fields }) => {
      if (options.onCall !== undefined) {
        options.onCall();
      }
      if (options.delayMs !== undefined && options.delayMs > 0) {
        await new Promise((resolve) => {
          setTimeout(resolve, options.delayMs);
        });
      }
      if (options.alwaysFail === true) {
        throw new Error("R38 upstream pool unavailable");
      }
      if (remainingFailures > 0) {
        remainingFailures -= 1;
        throw new Error("Transient R38 timeout");
      }
      const rootPrefix =
        rootTypeName.charAt(0).toLowerCase() + rootTypeName.slice(1);
      return fields.map((field) => ({
        cmsFieldName: field.name,
        graphqlFieldPath: `${rootPrefix}.${field.name}`,
        astTag: field.astTag ?? `ast.r38.${field.type}`,
        rawConfidence: 0.93,
      }));
    },
  };
};

const createAuthHeaders = (
  tenantId: string,
  scopes: readonly string[] = [
    F04_REQUIRED_SCOPES.READ,
    F04_REQUIRED_SCOPES.WRITE,
  ],
  extra: Readonly<Record<string, string>> = {}
): Headers => {
  return new Headers({
    "content-type": "application/json",
    "x-tenant-id": tenantId,
    "x-actor-id": `actor_${tenantId}`,
    "x-scopes": scopes.join(","),
    "x-correlation-id": "corr-test-001",
    "x-trace-id": "trace-test-001",
    ...extra,
  });
};

describe("R05-F04 Headless CMS & GraphQL Binding", () => {
  it("FR01: enforces tenant isolation, Idempotency-Key deduplication, and single-flight concurrency lock", async () => {
    let providerCalls = 0;
    const service = new HeadlessCmsGraphQlBindingService({
      r38Provider: createMockR38Provider({
        delayMs: 15,
        onCall: () => {
          providerCalls += 1;
        },
      }),
    });

    const reqAlpha = buildSampleRequest({
      tenantId: "tenant_alpha",
      idempotencyKey: "shared-idem-key-001",
    });
    const reqBeta = buildSampleRequest({
      tenantId: "tenant_beta",
      idempotencyKey: "shared-idem-key-001",
    });

    const [raceFirst, raceSecond] = await Promise.all([
      service.executeBinding(reqAlpha),
      service.executeBinding(reqAlpha),
    ]);

    expect(providerCalls).toBe(1);
    expect(raceFirst.bindingId).toBe(raceSecond.bindingId);
    expect(raceFirst.deduplicated || raceSecond.deduplicated).toBe(true);

    const replay = await service.executeBinding(reqAlpha);
    expect(providerCalls).toBe(1);
    expect(replay.deduplicated).toBe(true);
    expect(replay.bindingId).toBe(raceFirst.bindingId);

    const betaResult = await service.executeBinding(reqBeta);
    expect(providerCalls).toBe(2);
    expect(betaResult.bindingId).not.toBe(raceFirst.bindingId);
    expect(betaResult.tenantId).toBe("tenant_beta");

    expect(
      service.getStateRecord("tenant_beta", raceFirst.bindingId)
    ).toBeNull();
    expect(
      service.getStateRecord("tenant_alpha", betaResult.bindingId)
    ).toBeNull();
    expect(service.listTenantRecords("tenant_alpha")).toHaveLength(1);
    expect(service.listTenantRecords("tenant_beta")).toHaveLength(1);
  });

  it("FR02: serves REST JSON, SSE streaming with canonical event type, and dispatches webhooks", async () => {
    const dispatchedWebhooks: string[] = [];
    const webhookDispatcher: WebhookDispatcher = {
      dispatch: async ({ url, eventType }) => {
        dispatchedWebhooks.push(`${eventType}@${url}`);
        return { delivered: true, statusCode: 202 };
      },
    };
    const telemetry: StructuredTelemetryEvent[] = [];
    const service = new HeadlessCmsGraphQlBindingService({
      r38Provider: createMockR38Provider(),
      webhookDispatcher,
    });
    const adapter = new HeadlessCmsGraphQlBindingAdapter({
      service,
      telemetrySink: (entry) => {
        telemetry.push(entry);
      },
    });

    const restReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}`,
      {
        method: "POST",
        headers: createAuthHeaders("tenant_alpha"),
        body: JSON.stringify(
          buildSampleRequest({
            idempotencyKey: "idem-rest-001",
            webhookCallbackUrl: "https://hooks.example.com/r05-f04",
          })
        ),
      }
    );

    const restRes = await handleHeadlessCmsHttpRequest(restReq, adapter);
    expect(restRes.status).toBe(201);
    expect(restRes.headers.get("x-correlation-id")).toBe("corr-test-001");
    expect(restRes.headers.get("x-audit-checksum")).toBeTruthy();

    const restPayload = (await restRes.json()) as HeadlessCmsBindingPayload;
    expect(restPayload.eventType).toBe(
      "com.atelier.r05.headless_cms_graphql_binding.v1"
    );
    expect(restPayload.webhookDispatched).toBe(true);
    expect(dispatchedWebhooks).toEqual([
      "com.atelier.r05.headless_cms_graphql_binding.v1@https://hooks.example.com/r05-f04",
    ]);
    expect(
      telemetry.some(
        (entry) =>
          entry.event === "com.atelier.r05.headless_cms_graphql_binding.v1"
      )
    ).toBe(true);

    const sseReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}`,
      {
        method: "POST",
        headers: createAuthHeaders(
          "tenant_alpha",
          [F04_REQUIRED_SCOPES.READ, F04_REQUIRED_SCOPES.WRITE],
          {
            accept: "text/event-stream",
          }
        ),
        body: JSON.stringify(
          buildSampleRequest({
            idempotencyKey: "idem-sse-001",
          })
        ),
      }
    );

    const sseRes = await handleHeadlessCmsHttpRequest(sseReq, adapter);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain(
      "event: com.atelier.r05.headless_cms_graphql_binding.v1"
    );
    expect(sseText).toContain("event: done");
  });

  it("FR03: maintains verifiable SHA-256 checksum chain and < 35ms deterministic offline fallback", async () => {
    const service = new HeadlessCmsGraphQlBindingService({
      r38Provider: createMockR38Provider({ alwaysFail: true }),
    });
    const adapter = new HeadlessCmsGraphQlBindingAdapter({
      service,
      retry: { maxRetries: 1, baseDelayMs: 1, maxDelayMs: 5 },
      sleep: async () => undefined,
      fallbackMode: "degrade",
      telemetrySink: () => undefined,
    });

    const startedAt = performance.now();
    const degraded = service.executeOfflineFallback(
      buildSampleRequest({ idempotencyKey: "idem-offline-sync-001" })
    );
    const offlineElapsedMs = performance.now() - startedAt;

    expect(offlineElapsedMs).toBeLessThan(35);
    expect(degraded.latencyMs).toBeLessThan(35);
    expect(degraded.status).toBe(F04_STATE_STATUSES.DEGRADED_FALLBACK);
    expect(degraded.executionMode).toBe("deterministic-heuristic");

    const chain = service.getAuditChain("tenant_alpha", degraded.bindingId);
    expect(chain.length).toBeGreaterThanOrEqual(2);
    expect(verifyStateChecksumChain(chain)).toEqual({
      valid: true,
      brokenAtIndex: null,
    });

    const tampered: PersistedF04StateRecord[] = chain.map((rec, idx) =>
      idx === chain.length - 1
        ? { ...rec, payload_json: '{"tampered":true}' }
        : rec
    );
    const tamperCheck = verifyStateChecksumChain(tampered);
    expect(tamperCheck.valid).toBe(false);
    expect(tamperCheck.brokenAtIndex).toBe(chain.length - 1);

    const adapterResult = await adapter.bindSchema(
      buildSampleRequest({ idempotencyKey: "idem-degraded-adapter-001" }),
      {
        tenantId: "tenant_alpha",
        actorId: "actor_1",
        scopes: [F04_REQUIRED_SCOPES.WRITE],
      },
      { correlationId: "c1", traceId: "t1" }
    );
    expect(adapterResult.ok).toBe(true);
    if (adapterResult.ok) {
      expect(adapterResult.data.status).toBe(
        F04_STATE_STATUSES.DEGRADED_FALLBACK
      );
      expect(adapterResult.data.latencyMs).toBeLessThan(35);
    }
  });

  it("verifies source-span grounding, confidence calibration, and > 95% schema compliance", async () => {
    const service = new HeadlessCmsGraphQlBindingService({
      r38Provider: createMockR38Provider(),
    });
    const req = buildSampleRequest({ idempotencyKey: "idem-grounding-001" });
    const result = await service.executeBinding(req);

    expect(result.compliance.complianceScore).toBeGreaterThan(95);
    expect(result.compliance.meetsSla).toBe(true);
    expect(result.compliance.violations).toHaveLength(0);
    expect(result.graphqlQuery).toContain("query GetLandingPage($id: ID!)");

    for (const mapping of result.mappings) {
      expect(mapping.calibratedConfidence).toBeGreaterThan(0);
      expect(mapping.calibratedConfidence).toBeLessThanOrEqual(1);
      expect(
        verifySourceSpanGround(req.sourceDocument, mapping.grounding)
      ).toBe(true);
      expect(
        req.sourceDocument.slice(
          mapping.grounding.startOffset,
          mapping.grounding.endOffset
        )
      ).toBe(mapping.grounding.exactSlice);
      expect(mapping.grounding.sha256).toMatch(/^[a-f0-9]{64}$/);
    }
  });

  it("SES-1: blocks cross-tenant IDOR (403/404), missing scopes, and SSRF URLs", async () => {
    const ssrfBlockedUrls = [
      "http://localhost:8080/graphql",
      "http://127.0.0.1/graphql",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5/internal/graphql",
      "http://192.168.1.42/graphql",
      "file:///etc/passwd",
      "ftp://internal.corp/schema.graphql",
    ];

    for (const badUrl of ssrfBlockedUrls) {
      const check = validateSsrfSafeUrl(badUrl);
      expect(check.safe).toBe(false);
      if (!check.safe) {
        expect(check.code).toBe(F04_ERROR_CODES.SSRF_BLOCKED);
      }
    }

    const adapter = new HeadlessCmsGraphQlBindingAdapter({
      service: new HeadlessCmsGraphQlBindingService({
        r38Provider: createMockR38Provider(),
      }),
      telemetrySink: () => undefined,
    });

    const ssrfReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}`,
      {
        method: "POST",
        headers: createAuthHeaders("tenant_alpha"),
        body: JSON.stringify(
          buildSampleRequest({
            cmsEndpointUrl: "http://169.254.169.254/latest/meta-data/",
          })
        ),
      }
    );
    const ssrfRes = await handleHeadlessCmsHttpRequest(ssrfReq, adapter);
    expect(ssrfRes.status).toBe(400);
    const ssrfErr = (await ssrfRes.json()) as HeadlessCmsErrorEnvelope;
    expect(ssrfErr.error.code).toBe(F04_ERROR_CODES.SSRF_BLOCKED);

    const createReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}`,
      {
        method: "POST",
        headers: createAuthHeaders("tenant_alpha"),
        body: JSON.stringify(
          buildSampleRequest({ idempotencyKey: "idem-idor-001" })
        ),
      }
    );
    const createRes = await handleHeadlessCmsHttpRequest(createReq, adapter);
    const created = (await createRes.json()) as HeadlessCmsBindingPayload;

    const idorGetReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}?id=${created.bindingId}`,
      {
        method: "GET",
        headers: createAuthHeaders("tenant_beta"),
      }
    );
    const idorGetRes = await handleHeadlessCmsHttpRequest(idorGetReq, adapter);
    expect(idorGetRes.status).toBe(403);
    const idorErr = (await idorGetRes.json()) as HeadlessCmsErrorEnvelope;
    expect(idorErr.error.code).toBe(F04_ERROR_CODES.FORBIDDEN_TENANT_ACCESS);

    const notFoundReq = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}?id=f04_nonexistent`,
      {
        method: "GET",
        headers: createAuthHeaders("tenant_alpha"),
      }
    );
    const notFoundRes = await handleHeadlessCmsHttpRequest(
      notFoundReq,
      adapter
    );
    expect(notFoundRes.status).toBe(404);
    const notFoundErr = (await notFoundRes.json()) as HeadlessCmsErrorEnvelope;
    expect(notFoundErr.error.code).toBe(F04_ERROR_CODES.NOT_FOUND);

    const crossTenantPost = new Request(
      `https://studio.example.com${R05_F04_METADATA.endpoint}`,
      {
        method: "POST",
        headers: createAuthHeaders("tenant_beta"),
        body: JSON.stringify(
          buildSampleRequest({
            tenantId: "tenant_alpha",
            idempotencyKey: "idem-idor-post-001",
          })
        ),
      }
    );
    const crossTenantRes = await handleHeadlessCmsHttpRequest(
      crossTenantPost,
      adapter
    );
    expect(crossTenantRes.status).toBe(403);
  });

  it("SES-2 & SES-3: executes 3 jittered retries, 5-fail/30s circuit breaker with OWN13_PROVIDER_UNAVAILABLE, and feature-flag hook", async () => {
    let transientCalls = 0;
    const retryAdapter = new HeadlessCmsGraphQlBindingAdapter({
      service: new HeadlessCmsGraphQlBindingService({
        r38Provider: createMockR38Provider({
          failCount: 2,
          onCall: () => {
            transientCalls += 1;
          },
        }),
      }),
      retry: { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 },
      sleep: async () => undefined,
      random: () => 0.5,
      fallbackMode: "strict",
      telemetrySink: () => undefined,
    });

    const recovered = await retryAdapter.bindSchema(
      buildSampleRequest({ idempotencyKey: "idem-retry-recover-001" }),
      {
        tenantId: "tenant_alpha",
        actorId: "actor_1",
        scopes: [F04_REQUIRED_SCOPES.WRITE],
      },
      { correlationId: "c-retry", traceId: "t-retry" }
    );
    expect(recovered.ok).toBe(true);
    expect(transientCalls).toBe(3);

    let currentTimeMs = 1_700_000_000_000;
    const breakerAdapter = new HeadlessCmsGraphQlBindingAdapter({
      service: new HeadlessCmsGraphQlBindingService({
        r38Provider: createMockR38Provider({ alwaysFail: true }),
      }),
      retry: { maxRetries: 3, baseDelayMs: 1, maxDelayMs: 5 },
      circuitBreaker: { failureThreshold: 5, resetTimeoutMs: 30_000 },
      fallbackMode: "strict",
      nowMs: () => currentTimeMs,
      sleep: async () => undefined,
      telemetrySink: () => undefined,
    });

    const firstFail = await breakerAdapter.bindSchema(
      buildSampleRequest({ idempotencyKey: "idem-cb-1" }),
      {
        tenantId: "tenant_alpha",
        actorId: "actor_1",
        scopes: [F04_REQUIRED_SCOPES.WRITE],
      },
      { correlationId: "c-cb-1", traceId: "t-cb-1" }
    );
    expect(firstFail.ok).toBe(false);
    if (!firstFail.ok) {
      expect(firstFail.statusCode).toBe(503);
      expect(firstFail.envelope.error.code).toBe(
        F04_ERROR_CODES.PROVIDER_UNAVAILABLE
      );
    }

    const secondFail = await breakerAdapter.bindSchema(
      buildSampleRequest({ idempotencyKey: "idem-cb-2" }),
      {
        tenantId: "tenant_alpha",
        actorId: "actor_1",
        scopes: [F04_REQUIRED_SCOPES.WRITE],
      },
      { correlationId: "c-cb-2", traceId: "t-cb-2" }
    );
    expect(secondFail.ok).toBe(false);
    expect(breakerAdapter.getCircuitBreakerSnapshot().state).toBe("OPEN");

    currentTimeMs += 30_001;
    expect(breakerAdapter.getCircuitBreakerSnapshot().state).toBe("HALF_OPEN");

    const disabledFlagAdapter = new HeadlessCmsGraphQlBindingAdapter({
      isFeatureEnabled: (flag) => flag !== F04_FEATURE_FLAG,
      telemetrySink: () => undefined,
    });
    const flagRes = await disabledFlagAdapter.bindSchema(
      buildSampleRequest({ idempotencyKey: "idem-flag-off-001" }),
      {
        tenantId: "tenant_alpha",
        actorId: "actor_1",
        scopes: [F04_REQUIRED_SCOPES.WRITE],
      },
      { correlationId: "c-flag", traceId: "t-flag" }
    );
    expect(flagRes.ok).toBe(false);
    if (!flagRes.ok) {
      expect(flagRes.statusCode).toBe(503);
      expect(flagRes.envelope.error.code).toBe(
        F04_ERROR_CODES.FEATURE_DISABLED
      );
    }
  });

  it("SLA: meets P95 structured inference < 950ms and deterministic fallback < 35ms", async () => {
    const service = new HeadlessCmsGraphQlBindingService({
      r38Provider: createMockR38Provider({ delayMs: 2 }),
    });
    const latencies: number[] = [];

    for (let index = 0; index < 20; index += 1) {
      const start = performance.now();
      const res = await service.executeBinding(
        buildSampleRequest({ idempotencyKey: `idem-sla-${index}` })
      );
      latencies.push(performance.now() - start);
      expect(res.compliance.complianceScore).toBeGreaterThan(95);
    }

    const sorted = [...latencies].sort((left, right) => left - right);
    const p95Index = Math.min(
      sorted.length - 1,
      Math.ceil(sorted.length * 0.95) - 1
    );
    const p95Ms = sorted[p95Index] ?? 0;
    expect(p95Ms).toBeLessThan(950);
  });
});

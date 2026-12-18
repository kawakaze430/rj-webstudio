import { performance } from "node:perf_hooks";
import { describe, expect, it } from "vitest";
import {
  CIRCUIT_BREAKER_STATE,
  ComponentMarketplaceVariantsAdapter,
  ComponentMarketplaceVariantsService,
  F05_ERROR_CODES,
  F05_STATUS,
  MAX_PAYLOAD_BYTES,
  POLICY_RULE_EFFECT,
  R05_F05_ENDPOINT,
  R05_F05_EVENT_TYPE,
  REQUIRED_SCOPES,
  generateEd25519KeyPair,
  handleComponentMarketplaceHttpRequest,
  signVariantBundleEd25519,
  topologicalSortPolicyDag,
  validateMarketplaceVariantRequest,
  verifyAuditChainEntries,
  verifyEd25519Attestation,
} from "../index";
import type {
  ComponentVariantSpec,
  MarketplaceVariantRequest,
  MarketplaceVariantResponse,
  PolicyDagRule,
  TelemetryEvent,
  TenantAuthContext,
} from "../index";

const createSampleVariants = (): readonly ComponentVariantSpec[] => {
  return [
    {
      variantId: "btn-primary-md",
      componentId: "atelier.button",
      version: "2.4.1",
      axes: { size: "md", tone: "primary", state: "default" },
      tokens: [
        {
          tokenRef: "dtcg.color.brand.primary",
          contract: "contracts.design.tokens.dtcg.v1",
          value: "#0F62FE",
        },
        {
          tokenRef: "dtcg.spacing.control.md",
          contract: "contracts.design.tokens.dtcg.v1",
          value: "12px",
        },
      ],
      astTags: [
        {
          tagName: "button",
          contract: "contracts.ast.tagger.v1",
          attributes: { role: "button", "data-variant": "primary" },
        },
      ],
      capabilities: ["aria-compliant", "dtcg-bound", "sandbox-safe"],
    },
    {
      variantId: "btn-primary-lg",
      componentId: "atelier.button",
      version: "2.4.1",
      axes: { size: "lg", tone: "primary", state: "default" },
      tokens: [
        {
          tokenRef: "dtcg.color.brand.primary",
          contract: "contracts.design.tokens.dtcg.v1",
          value: "#0F62FE",
        },
      ],
      astTags: [
        {
          tagName: "button",
          contract: "contracts.ast.tagger.v1",
          attributes: { role: "button", "data-variant": "primary-lg" },
        },
      ],
      capabilities: ["aria-compliant", "dtcg-bound", "sandbox-safe"],
    },
  ];
};

const createSamplePolicyDag = (): readonly PolicyDagRule[] => {
  return [
    {
      ruleId: "rule-base-semver",
      dependsOn: [],
      effect: POLICY_RULE_EFFECT.ALLOW,
      minSemver: "2.0.0",
      requiredCapabilities: ["aria-compliant", "sandbox-safe"],
    },
    {
      ruleId: "rule-token-namespace",
      dependsOn: ["rule-base-semver"],
      effect: POLICY_RULE_EFFECT.ALLOW,
      allowedTokenPrefixes: ["dtcg."],
    },
    {
      ruleId: "rule-block-unsafe-eval",
      dependsOn: ["rule-token-namespace"],
      effect: POLICY_RULE_EFFECT.DENY,
      requiredCapabilities: ["unsafe-eval"],
    },
  ];
};

const createSignedRequest = (overrides?: {
  readonly tenantId?: string;
  readonly idempotencyKey?: string;
  readonly marketplacePackageId?: string;
  readonly variants?: readonly ComponentVariantSpec[];
  readonly policyDag?: readonly PolicyDagRule[];
  readonly requireSignature?: boolean;
}): MarketplaceVariantRequest => {
  const keyPair = generateEd25519KeyPair();
  const variants = overrides?.variants ?? createSampleVariants();
  const marketplacePackageId =
    overrides?.marketplacePackageId ?? "pkg.atelier.button-kit";
  const attestation = signVariantBundleEd25519({
    keyId: "key-own13-2026",
    privateKeyPem: keyPair.privateKeyPem,
    publicKeyPem: keyPair.publicKeyPem,
    marketplacePackageId,
    variants,
  });

  return {
    tenantId: overrides?.tenantId ?? "tenant-alpha",
    idempotencyKey: overrides?.idempotencyKey ?? "idem-001",
    marketplacePackageId,
    variants,
    policyDag: overrides?.policyDag ?? createSamplePolicyDag(),
    attestation,
    requireSignature: overrides?.requireSignature ?? true,
  };
};

const createAuthContext = (
  tenantId: string,
  scopes: readonly string[] = [REQUIRED_SCOPES.READ, REQUIRED_SCOPES.WRITE]
): TenantAuthContext => {
  return {
    actorId: "actor-admin-01",
    tenantId,
    scopes,
    correlationId: "corr-test-001",
    traceId: "trace-test-001",
  };
};

const computePercentile = (values: readonly number[], p: number): number => {
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)
  );
  return sorted[idx] ?? 0;
};

describe("R05-F05 Component Marketplace & Variants (OWN-13)", () => {
  it("FR01: enforces tenant isolation, Idempotency-Key deduplication, and single-flight concurrency lock", async () => {
    const service = new ComponentMarketplaceVariantsService();

    const alphaReq = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "shared-idem-key",
    });
    const betaReq = createSignedRequest({
      tenantId: "tenant-beta",
      idempotencyKey: "shared-idem-key",
    });

    const first = await service.evaluateAndPersist(alphaReq);
    const replay = await service.evaluateAndPersist(alphaReq);
    const betaResult = await service.evaluateAndPersist(betaReq);

    expect(first.status).toBe(F05_STATUS.VERIFIED);
    expect(first.replayed).toBe(false);
    expect(replay.replayed).toBe(true);
    expect(replay.recordId).toBe(first.recordId);
    expect(replay.auditChecksum).toBe(first.auditChecksum);

    expect(betaResult.replayed).toBe(false);
    expect(betaResult.recordId).not.toBe(first.recordId);
    expect(betaResult.tenantId).toBe("tenant-beta");

    let hookExecutions = 0;
    const raceReq = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "concurrent-race-key",
    });

    const racePromises = Array.from({ length: 6 }, () =>
      service.evaluateAndPersist(raceReq, {
        beforeEvaluateHook: async () => {
          hookExecutions += 1;
          await new Promise((resolve) => {
            setTimeout(resolve, 15);
          });
        },
      })
    );

    const raceResults = await Promise.all(racePromises);
    expect(hookExecutions).toBe(1);

    const uniqueIds = new Set(raceResults.map((res) => res.recordId));
    expect(uniqueIds.size).toBe(1);

    const nonReplayed = raceResults.filter((res) => !res.replayed);
    const replayed = raceResults.filter((res) => res.replayed);
    expect(nonReplayed.length).toBe(1);
    expect(replayed.length).toBe(5);
  });

  it("FR02: supports Web Standard REST and SSE streaming with telemetry and correlation headers", async () => {
    const telemetryEvents: TelemetryEvent[] = [];
    const adapter = new ComponentMarketplaceVariantsAdapter({
      onTelemetry: (event) => {
        telemetryEvents.push(event);
      },
      onLog: () => {},
    });

    const payload = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "rest-sse-001",
    });

    const postReq = new Request(`https://studio.local${R05_F05_ENDPOINT}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-alpha",
        "x-actor-id": "actor-1",
        "x-auth-scopes": `${REQUIRED_SCOPES.READ},${REQUIRED_SCOPES.WRITE}`,
        "x-correlation-id": "corr-rest-01",
        "x-trace-id": "trace-rest-01",
      },
      body: JSON.stringify(payload),
    });

    const postRes = await handleComponentMarketplaceHttpRequest(
      postReq,
      adapter
    );
    expect(postRes.status).toBe(201);
    expect(postRes.headers.get("x-correlation-id")).toBe("corr-rest-01");
    expect(postRes.headers.get("x-trace-id")).toBe("trace-rest-01");
    expect(postRes.headers.get("x-idempotency-replayed")).toBe("false");

    const postJson = (await postRes.json()) as MarketplaceVariantResponse;
    expect(postJson.status).toBe(F05_STATUS.VERIFIED);
    expect(Object.keys(postJson.variantMatrix).length).toBe(2);

    const ssePayload = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "rest-sse-002",
    });
    const sseReq = new Request(
      `https://studio.local${R05_F05_ENDPOINT}?stream=1`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-1",
          "x-auth-scopes": `${REQUIRED_SCOPES.READ},${REQUIRED_SCOPES.WRITE}`,
          "x-correlation-id": "corr-sse-02",
          "x-trace-id": "trace-sse-02",
        },
        body: JSON.stringify(ssePayload),
      }
    );

    const sseRes = await handleComponentMarketplaceHttpRequest(sseReq, adapter);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const sseText = await sseRes.text();
    expect(sseText).toContain("event: progress");
    expect(sseText).toContain("event: complete");
    expect(sseText).toContain(R05_F05_EVENT_TYPE);
    expect(sseText).toContain("corr-sse-02");

    expect(telemetryEvents.length).toBeGreaterThanOrEqual(2);
    expect(telemetryEvents[0]?.eventType).toBe(R05_F05_EVENT_TYPE);
  });

  it("FR03: maintains 100% SHA-256 tamper-evident audit chain and < 500ms deterministic offline fallback", async () => {
    const service = new ComponentMarketplaceVariantsService();

    const r1 = await service.evaluateAndPersist(
      createSignedRequest({ idempotencyKey: "audit-1" })
    );
    const r2 = await service.evaluateAndPersist(
      createSignedRequest({ idempotencyKey: "audit-2" })
    );
    expect(r1.auditChecksum).not.toBe(r2.auditChecksum);

    const intact = service.verifyAuditChainIntegrity();
    expect(intact.valid).toBe(true);
    expect(intact.checkedEntries).toBe(2);
    expect(intact.brokenAtSequence).toBeNull();

    const chainCopy = service.getAuditChain().map((entry) => ({ ...entry }));
    if (chainCopy[0] !== undefined) {
      chainCopy[0] = {
        ...chainCopy[0],
        payloadHash: "0".repeat(64),
      };
    }
    const tampered = verifyAuditChainEntries(chainCopy);
    expect(tampered.valid).toBe(false);
    expect(tampered.brokenAtSequence).toBe(1);

    const fallbackStart = performance.now();
    const fallbackRes = service.executeDeterministicOfflineFallback(
      createSignedRequest({ idempotencyKey: "offline-fallback-1" }),
      "Provider outage simulated"
    );
    const fallbackElapsedMs = performance.now() - fallbackStart;

    expect(fallbackRes.status).toBe(F05_STATUS.FALLBACK);
    expect(fallbackRes.fallbackUsed).toBe(true);
    expect(fallbackElapsedMs).toBeLessThan(500);
    expect(service.verifyAuditChainIntegrity().valid).toBe(true);
  });

  it("verifies real Ed25519 signatures and fails closed on tampered payload or signature", async () => {
    const adapter = new ComponentMarketplaceVariantsAdapter({
      onLog: () => {},
    });
    const auth = createAuthContext("tenant-alpha");

    const validReq = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "crypto-valid",
    });
    expect(validReq.attestation).toBeDefined();
    if (validReq.attestation !== undefined) {
      expect(
        verifyEd25519Attestation(
          validReq.attestation,
          validReq.attestation.contentDigestSha256
        )
      ).toBe(true);
    }

    const okResult = await adapter.evaluateVariants(auth, validReq);
    expect(okResult.ok).toBe(true);
    if (okResult.ok) {
      expect(okResult.data.evaluatedVariants[0]?.signatureVerified).toBe(true);
    }

    const tamperedVariants = validReq.variants.map((variant, idx) =>
      idx === 0 ? { ...variant, version: "9.9.9" } : variant
    );
    const tamperedReq: MarketplaceVariantRequest = {
      ...validReq,
      idempotencyKey: "crypto-tampered-payload",
      variants: tamperedVariants,
    };

    const tamperedResult = await adapter.evaluateVariants(auth, tamperedReq);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) {
      expect(tamperedResult.statusCode).toBe(422);
      expect(tamperedResult.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_SIGNATURE_VERIFICATION_FAILED
      );
    }

    const badSigReq: MarketplaceVariantRequest = {
      ...validReq,
      idempotencyKey: "crypto-tampered-sig",
      attestation:
        validReq.attestation !== undefined
          ? {
              ...validReq.attestation,
              signatureBase64: Buffer.from("invalid-signature-bytes").toString(
                "base64"
              ),
            }
          : undefined,
    };
    const badSigResult = await adapter.evaluateVariants(auth, badSigReq);
    expect(badSigResult.ok).toBe(false);
    if (!badSigResult.ok) {
      expect(badSigResult.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_SIGNATURE_VERIFICATION_FAILED
      );
    }
  });

  it("enforces fail-closed policy DAG evaluation, cycle detection, and strict schema guards", async () => {
    const cyclicRules: readonly PolicyDagRule[] = [
      { ruleId: "a", dependsOn: ["b"], effect: POLICY_RULE_EFFECT.ALLOW },
      { ruleId: "b", dependsOn: ["a"], effect: POLICY_RULE_EFFECT.ALLOW },
    ];
    const sortRes = topologicalSortPolicyDag(cyclicRules);
    expect(sortRes.ok).toBe(false);
    if (!sortRes.ok) {
      expect(sortRes.code).toBe(F05_ERROR_CODES.OWN13_POLICY_CYCLE_DETECTED);
    }

    const adapter = new ComponentMarketplaceVariantsAdapter({
      onLog: () => {},
    });
    const auth = createAuthContext("tenant-alpha");

    const emptyPolicyReq = createSignedRequest({
      tenantId: "tenant-alpha",
      idempotencyKey: "empty-policy-fail-closed",
      policyDag: [],
    });
    const emptyPolicyRes = await adapter.evaluateVariants(auth, emptyPolicyReq);
    expect(emptyPolicyRes.ok).toBe(true);
    if (emptyPolicyRes.ok) {
      expect(emptyPolicyRes.data.status).toBe(F05_STATUS.REJECTED);
      expect(emptyPolicyRes.data.evaluatedVariants[0]?.allowed).toBe(false);
    }

    const pollutedPayload = JSON.parse(
      '{"tenantId":"tenant-alpha","__proto__":{"isAdmin":true}}'
    ) as unknown;
    const pollutionRes = validateMarketplaceVariantRequest(pollutedPayload);
    expect(pollutionRes.ok).toBe(false);
    if (!pollutionRes.ok) {
      expect(pollutionRes.code).toBe(
        F05_ERROR_CODES.OWN13_PROTOTYPE_POLLUTION_BLOCKED
      );
    }

    const oversizedPayload = {
      ...createSignedRequest(),
      marketplacePackageId: "x".repeat(MAX_PAYLOAD_BYTES + 1024),
    };
    const sizeRes = validateMarketplaceVariantRequest(oversizedPayload);
    expect(sizeRes.ok).toBe(false);
    if (!sizeRes.ok) {
      expect(sizeRes.code).toBe(F05_ERROR_CODES.OWN13_PAYLOAD_TOO_LARGE);
    }

    const badSemverReq = {
      ...createSignedRequest(),
      variants: [
        {
          ...createSampleVariants()[0],
          version: "not-a-semver",
        },
      ],
    };
    const semverRes = validateMarketplaceVariantRequest(badSemverReq);
    expect(semverRes.ok).toBe(false);
    if (!semverRes.ok) {
      expect(semverRes.code).toBe(F05_ERROR_CODES.OWN13_INVALID_PAYLOAD);
    }
  });

  it("SES-1: blocks cross-tenant IDOR with 403 OWN13_FORBIDDEN_TENANT_ACCESS and returns 404 for unknown records", async () => {
    const adapter = new ComponentMarketplaceVariantsAdapter({
      onLog: () => {},
    });
    const alphaAuth = createAuthContext("tenant-alpha");
    const betaAuth = createAuthContext("tenant-beta");

    const createRes = await adapter.evaluateVariants(
      alphaAuth,
      createSignedRequest({
        tenantId: "tenant-alpha",
        idempotencyKey: "idor-target",
      })
    );
    expect(createRes.ok).toBe(true);
    const recordId = createRes.ok ? createRes.data.recordId : "";

    const crossTenantRead = adapter.getRecord(betaAuth, recordId);
    expect(crossTenantRead.ok).toBe(false);
    if (!crossTenantRead.ok) {
      expect(crossTenantRead.statusCode).toBe(403);
      expect(crossTenantRead.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS
      );
    }

    const crossTenantWrite = await adapter.evaluateVariants(
      betaAuth,
      createSignedRequest({
        tenantId: "tenant-alpha",
        idempotencyKey: "idor-write",
      })
    );
    expect(crossTenantWrite.ok).toBe(false);
    if (!crossTenantWrite.ok) {
      expect(crossTenantWrite.statusCode).toBe(403);
      expect(crossTenantWrite.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_FORBIDDEN_TENANT_ACCESS
      );
    }

    const notFoundRead = adapter.getRecord(alphaAuth, "f05_does_not_exist");
    expect(notFoundRead.ok).toBe(false);
    if (!notFoundRead.ok) {
      expect(notFoundRead.statusCode).toBe(404);
      expect(notFoundRead.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_RESOURCE_NOT_FOUND
      );
    }
  });

  it("SES-2 & SES-3: executes 3 jittered retries, 5-fail/30s circuit breaker with OWN13_PROVIDER_UNAVAILABLE, recovery, and feature-flag hook", async () => {
    let flakyAttempts = 0;
    const retryAdapter = new ComponentMarketplaceVariantsAdapter({
      retryMaxAttempts: 3,
      retryBaseDelayMs: 2,
      enableOfflineFallback: false,
      onLog: () => {},
      upstreamProvider: async () => {
        flakyAttempts += 1;
        if (flakyAttempts <= 3) {
          throw new Error(`Transient provider failure #${flakyAttempts}`);
        }
      },
    });

    const auth = createAuthContext("tenant-alpha");
    const retryRes = await retryAdapter.evaluateVariants(
      auth,
      createSignedRequest({ idempotencyKey: "retry-success" })
    );
    expect(retryRes.ok).toBe(true);
    expect(flakyAttempts).toBe(4);

    let nowMs = 1_700_000_000_000;
    let hardFailCalls = 0;
    let providerDown = true;
    const breakerAdapter = new ComponentMarketplaceVariantsAdapter({
      retryMaxAttempts: 1,
      retryBaseDelayMs: 1,
      circuitBreakerFailureThreshold: 5,
      circuitBreakerResetTimeoutMs: 30000,
      enableOfflineFallback: false,
      clock: () => nowMs,
      onLog: () => {},
      upstreamProvider: async () => {
        hardFailCalls += 1;
        if (providerDown) {
          throw new Error("Upstream catalog hard outage");
        }
      },
    });

    for (let idx = 1; idx <= 5; idx += 1) {
      const failRes = await breakerAdapter.evaluateVariants(
        auth,
        createSignedRequest({ idempotencyKey: `cb-fail-${idx}` })
      );
      expect(failRes.ok).toBe(false);
      if (!failRes.ok) {
        expect(failRes.statusCode).toBe(503);
        expect(failRes.envelope.error.code).toBe(
          F05_ERROR_CODES.OWN13_PROVIDER_UNAVAILABLE
        );
      }
    }

    expect(breakerAdapter.getCircuitBreakerSnapshot().state).toBe(
      CIRCUIT_BREAKER_STATE.OPEN
    );
    const callsWhenOpened = hardFailCalls;

    const shortCircuited = await breakerAdapter.evaluateVariants(
      auth,
      createSignedRequest({ idempotencyKey: "cb-open-short-circuit" })
    );
    expect(shortCircuited.ok).toBe(false);
    expect(hardFailCalls).toBe(callsWhenOpened);

    nowMs += 30001;
    providerDown = false;
    const recoveredRes = await breakerAdapter.evaluateVariants(
      auth,
      createSignedRequest({ idempotencyKey: "cb-half-open-recovery" })
    );
    expect(recoveredRes.ok).toBe(true);
    expect(breakerAdapter.getCircuitBreakerSnapshot().state).toBe(
      CIRCUIT_BREAKER_STATE.CLOSED
    );

    const disabledAdapter = new ComponentMarketplaceVariantsAdapter({
      featureFlagEvaluator: () => false,
      onLog: () => {},
    });
    const disabledRes = await disabledAdapter.evaluateVariants(
      auth,
      createSignedRequest({ idempotencyKey: "flag-off" })
    );
    expect(disabledRes.ok).toBe(false);
    if (!disabledRes.ok) {
      expect(disabledRes.envelope.error.code).toBe(
        F05_ERROR_CODES.OWN13_FEATURE_DISABLED
      );
    }
  });

  it("SLA: meets P99 verification latency < 12ms cached and < 45ms cold", async () => {
    const service = new ComponentMarketplaceVariantsService();
    const coldLatencies: number[] = [];
    const cachedLatencies: number[] = [];

    const baseReq = createSignedRequest({
      tenantId: "tenant-sla",
      idempotencyKey: "sla-cold-0",
    });

    for (let idx = 0; idx < 30; idx += 1) {
      service.clearVerificationCache();
      const start = performance.now();
      const res = await service.evaluateAndPersist({
        ...baseReq,
        idempotencyKey: `sla-cold-${idx}`,
      });
      coldLatencies.push(performance.now() - start);
      expect(res.status).toBe(F05_STATUS.VERIFIED);
    }

    await service.evaluateAndPersist({
      ...baseReq,
      idempotencyKey: "sla-cache-warm",
    });

    for (let idx = 0; idx < 50; idx += 1) {
      const start = performance.now();
      const res = await service.evaluateAndPersist({
        ...baseReq,
        idempotencyKey: `sla-cached-${idx}`,
      });
      cachedLatencies.push(performance.now() - start);
      expect(res.cacheHitRate).toBe(1);
    }

    const p99ColdMs = computePercentile(coldLatencies, 99);
    const p99CachedMs = computePercentile(cachedLatencies, 99);

    expect(p99ColdMs).toBeLessThan(45);
    expect(p99CachedMs).toBeLessThan(12);
  });
});

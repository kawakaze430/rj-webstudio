import { beforeEach, describe, expect, it } from "vitest";
import {
  COLD_BOOT_SLA_BUDGET_SECONDS,
  ENTITY_NAME,
  EVENT_TYPE,
  FEATURE_ID,
  ROUTE_PATH,
  SCHEMA_VERSION,
  action as routeAction,
  createSovereignBundleAdapter,
  defaultSovereignBundleAdapter,
  loader as routeLoader,
  reconcileGitOpsState,
  validateAirGappedBundle,
  validateCoreUniqueBundleRequest,
} from "../index";
import type {
  AuthContext,
  GitOpsResourceState,
  SovereignBundleRequest,
  SovereignCloudEvent,
} from "../index";

const DIGEST_A =
  "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const DIGEST_B =
  "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const DIGEST_C =
  "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

const TENANT_ALPHA_AUTH: AuthContext = {
  tenantId: "tenant-alpha",
  actorId: "operator@alpha.internal",
  permissions: ["deployment:sovereign:read", "deployment:sovereign:write"],
};

const TENANT_BETA_AUTH: AuthContext = {
  tenantId: "tenant-beta",
  actorId: "operator@beta.internal",
  permissions: ["deployment:sovereign:read", "deployment:sovereign:write"],
};

const buildValidPayload = (
  overrides: Partial<SovereignBundleRequest> = {}
): SovereignBundleRequest => {
  return {
    schemaVersion: SCHEMA_VERSION,
    tenantId: "tenant-alpha",
    actorId: "operator@alpha.internal",
    releaseVersion: "2.4.1",
    airGappedRegistry: "registry.sovereign.internal:5000",
    airGapped: true,
    allowExternalEgress: false,
    images: [
      {
        name: "builder-web",
        reference: `registry.sovereign.internal:5000/rj-webstudio/builder-web@${DIGEST_A}`,
        sizeMb: 180,
        estimatedBootSeconds: 12,
      },
      {
        name: "runtime-worker",
        reference: `registry.sovereign.internal:5000/rj-webstudio/runtime-worker@${DIGEST_B}`,
        sizeMb: 140,
        estimatedBootSeconds: 10,
      },
    ],
    helmValues: {
      namespace: "sovereign-alpha",
      replicaCount: 2,
      telemetry: {
        endpoint: "https://metrics.sovereign.internal/v1/otlp",
      },
      ingress: {
        host: "studio.alpha.cluster.local",
      },
    },
    idempotencyKey: "rel-alpha-2026-12-18-001",
    ...overrides,
  };
};

describe("R05-F31 Air-Gapped Sovereign Docker/Helm Bundle Adapter", () => {
  beforeEach(() => {
    defaultSovereignBundleAdapter.resetForTest();
  });

  it("validates Core-Unique (internal.core.v1) schema strictly", () => {
    const valid = validateCoreUniqueBundleRequest(buildValidPayload());
    expect(valid.ok).toBe(true);

    const invalid = validateCoreUniqueBundleRequest({
      schemaVersion: "internal.core.v0",
      tenantId: "",
      actorId: "",
      releaseVersion: "not-semver",
      airGappedRegistry: "https://registry.sovereign.internal",
      allowExternalEgress: "no",
      images: [],
      helmValues: "invalid",
      idempotencyKey: "a",
    });

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      const fields = invalid.errors.map((err) => err.field);
      expect(fields).toContain("schemaVersion");
      expect(fields).toContain("tenantId");
      expect(fields).toContain("actorId");
      expect(fields).toContain("releaseVersion");
      expect(fields).toContain("airGappedRegistry");
      expect(fields).toContain("allowExternalEgress");
      expect(fields).toContain("images");
      expect(fields).toContain("helmValues");
      expect(fields).toContain("idempotencyKey");
    }
  });

  it("enforces air-gap @sha256 digest pinning and rejects :latest, public registries, and external egress URLs", () => {
    const cleanValidation = validateAirGappedBundle(buildValidPayload());
    expect(cleanValidation.valid).toBe(true);
    expect(cleanValidation.pinnedImages).toHaveLength(2);
    expect(cleanValidation.sbomDigestSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(cleanValidation.renderedHelmValuesYaml).toContain(
      'imageRegistry: "registry.sovereign.internal:5000"'
    );

    const floatingTagPayload = buildValidPayload({
      images: [
        {
          name: "builder-web",
          reference:
            "registry.sovereign.internal:5000/rj-webstudio/builder-web:latest",
        },
      ],
    });
    const floatingResult = validateAirGappedBundle(floatingTagPayload);
    expect(floatingResult.valid).toBe(false);
    expect(floatingResult.violations.map((v) => v.code)).toContain(
      "AIRGAP_FLOATING_TAG_FORBIDDEN"
    );

    const egressPayload = buildValidPayload({
      allowExternalEgress: true,
      airGappedRegistry: "ghcr.io",
      helmValues: {
        webhookUrl: "https://hooks.public-internet.example.com/notify",
      },
    });
    const egressResult = validateAirGappedBundle(egressPayload);
    expect(egressResult.valid).toBe(false);
    const codes = egressResult.violations.map((v) => v.code);
    expect(codes).toContain("AIRGAP_EXTERNAL_EGRESS_FORBIDDEN");
    expect(codes).toContain("AIRGAP_PUBLIC_REGISTRY_FORBIDDEN");
    expect(codes).toContain("AIRGAP_PUBLIC_EGRESS_URL_DETECTED");
  });

  it("computes declarative GitOps drift diff (create, update, prune, inSync) and < 90s cold-boot readiness plan", () => {
    const validation = validateAirGappedBundle(buildValidPayload());
    const desired: readonly GitOpsResourceState[] = [
      {
        kind: "Deployment",
        namespace: "sovereign-alpha",
        name: "builder-web",
        imageRef: `registry.sovereign.internal:5000/rj-webstudio/builder-web@${DIGEST_A}`,
        replicas: 2,
        specHash: "hash-web-v2",
      },
      {
        kind: "Deployment",
        namespace: "sovereign-alpha",
        name: "runtime-worker",
        imageRef: `registry.sovereign.internal:5000/rj-webstudio/runtime-worker@${DIGEST_B}`,
        replicas: 2,
        specHash: "hash-worker-v1",
      },
      {
        kind: "ConfigMap",
        namespace: "sovereign-alpha",
        name: "sovereign-config",
        specHash: "hash-cm-v1",
      },
    ];
    const live: readonly GitOpsResourceState[] = [
      {
        kind: "Deployment",
        namespace: "sovereign-alpha",
        name: "builder-web",
        imageRef: `registry.sovereign.internal:5000/rj-webstudio/builder-web@${DIGEST_C}`,
        replicas: 2,
        specHash: "hash-web-v1",
      },
      {
        kind: "Deployment",
        namespace: "sovereign-alpha",
        name: "runtime-worker",
        imageRef: `registry.sovereign.internal:5000/rj-webstudio/runtime-worker@${DIGEST_B}`,
        replicas: 2,
        specHash: "hash-worker-v1",
      },
      {
        kind: "Deployment",
        namespace: "sovereign-alpha",
        name: "legacy-agent",
        specHash: "hash-legacy",
      },
    ];

    const recon = reconcileGitOpsState(desired, live, validation.pinnedImages);
    expect(recon.inSyncCount).toBe(1);
    expect(recon.driftDetected).toBe(true);
    expect(recon.diffs).toHaveLength(3);
    expect(recon.diffs.map((d) => `${d.action}:${d.resourceKey}`)).toEqual([
      "create:ConfigMap/sovereign-alpha/sovereign-config",
      "update:Deployment/sovereign-alpha/builder-web",
      "prune:Deployment/sovereign-alpha/legacy-agent",
    ]);
    expect(recon.coldBootPlan.slaBudgetSeconds).toBe(
      COLD_BOOT_SLA_BUDGET_SECONDS
    );
    expect(recon.coldBootPlan.totalEstimatedSeconds).toBeLessThan(
      COLD_BOOT_SLA_BUDGET_SECONDS
    );
    expect(recon.coldBootPlan.withinSlaBudget).toBe(true);
  });

  it("rejects bundles exceeding the < 90s cold-boot SLA budget and verifies fast manifest generation", () => {
    const adapter = createSovereignBundleAdapter();

    const fastResult = adapter.assembleBundle(
      TENANT_ALPHA_AUTH,
      buildValidPayload()
    );
    expect(fastResult.ok).toBe(true);
    if (fastResult.ok) {
      expect(fastResult.status).toBe(201);
      expect(fastResult.record.manifestGenerationMs).toBeLessThan(500);
      expect(
        fastResult.record.gitOpsReconciliation.coldBootPlan
          .totalEstimatedSeconds
      ).toBeLessThan(90);
    }

    const slowResult = adapter.assembleBundle(
      TENANT_ALPHA_AUTH,
      buildValidPayload({
        idempotencyKey: "rel-alpha-slow-boot",
        images: [
          {
            name: "monolith-heavy",
            reference: `registry.sovereign.internal:5000/rj-webstudio/monolith@${DIGEST_A}`,
            sizeMb: 4000,
            estimatedBootSeconds: 65,
          },
        ],
      })
    );
    expect(slowResult.ok).toBe(false);
    if (!slowResult.ok) {
      expect(slowResult.status).toBe(422);
      expect(slowResult.errorCode).toBe("COLD_BOOT_SLA_BUDGET_EXCEEDED");
    }
  });

  it("enforces [SES-1] ReBAC tenant isolation and IDOR 403 TENANT_ACCESS_DENIED", () => {
    const adapter = createSovereignBundleAdapter();

    const crossTenantWrite = adapter.assembleBundle(
      TENANT_BETA_AUTH,
      buildValidPayload({ tenantId: "tenant-alpha" })
    );
    expect(crossTenantWrite.ok).toBe(false);
    if (!crossTenantWrite.ok) {
      expect(crossTenantWrite.status).toBe(403);
      expect(crossTenantWrite.errorCode).toBe("TENANT_ACCESS_DENIED");
    }

    const created = adapter.assembleBundle(
      TENANT_ALPHA_AUTH,
      buildValidPayload()
    );
    expect(created.ok).toBe(true);
    if (!created.ok) {
      return;
    }

    const idorReadById = adapter.getRelease(
      TENANT_BETA_AUTH,
      "tenant-beta",
      created.record.releaseId
    );
    expect(idorReadById.ok).toBe(false);
    if (!idorReadById.ok) {
      expect(idorReadById.status).toBe(403);
      expect(idorReadById.errorCode).toBe("TENANT_ACCESS_DENIED");
    }

    const idorReadByTenant = adapter.getRelease(
      TENANT_BETA_AUTH,
      "tenant-alpha"
    );
    expect(idorReadByTenant.ok).toBe(false);
    if (!idorReadByTenant.ok) {
      expect(idorReadByTenant.status).toBe(403);
      expect(idorReadByTenant.errorCode).toBe("TENANT_ACCESS_DENIED");
    }
  });

  it("handles idempotency replay (200) without duplicate events and detects 409 conflict", () => {
    const emitted: SovereignCloudEvent[] = [];
    const adapter = createSovereignBundleAdapter({
      onEvent: (event) => {
        emitted.push(event);
      },
    });

    const payload = buildValidPayload({ idempotencyKey: "idem-key-001" });
    const first = adapter.assembleBundle(TENANT_ALPHA_AUTH, payload);
    expect(first.ok).toBe(true);
    if (!first.ok) {
      return;
    }
    expect(first.status).toBe(201);
    expect(first.idempotentReplay).toBe(false);
    expect(emitted).toHaveLength(1);

    const replay = adapter.assembleBundle(TENANT_ALPHA_AUTH, payload);
    expect(replay.ok).toBe(true);
    if (replay.ok) {
      expect(replay.status).toBe(200);
      expect(replay.idempotentReplay).toBe(true);
      expect(replay.record.releaseId).toBe(first.record.releaseId);
      expect(replay.event).toBeNull();
    }
    expect(emitted).toHaveLength(1);

    const conflict = adapter.assembleBundle(
      TENANT_ALPHA_AUTH,
      buildValidPayload({
        idempotencyKey: "idem-key-001",
        releaseVersion: "2.5.0",
      })
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.status).toBe(409);
      expect(conflict.errorCode).toBe("IDEMPOTENCY_CONFLICT");
    }
  });

  it("executes [SES-2] degraded offline tarball manifest + SHA-256 verification script fallback when controller/mirror is unreachable", () => {
    const adapter = createSovereignBundleAdapter({
      healthProbe: () => ({
        gitOpsControllerReachable: false,
        ociMirrorReachable: false,
      }),
    });

    const result = adapter.assembleBundle(
      TENANT_ALPHA_AUTH,
      buildValidPayload({ idempotencyKey: "degraded-drill-001" })
    );
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.status).toBe(202);
    expect(result.record.degraded).toBe(true);
    expect(result.record.fallbackReason).toBe(
      "GITOPS_CONTROLLER_UNREACHABLE+OCI_MIRROR_UNREACHABLE"
    );
    expect(result.record.offlineBundle).not.toBeNull();
    if (result.record.offlineBundle !== null) {
      expect(result.record.offlineBundle.archiveName).toContain(
        "tenant-alpha-2.4.1"
      );
      expect(result.record.offlineBundle.archiveSha256).toMatch(
        /^[a-f0-9]{64}$/
      );
      expect(result.record.offlineBundle.verificationScript).toContain(
        "sha256sum -c -"
      );
      expect(result.record.offlineBundle.verificationScript).toContain(
        "helm upgrade --install"
      );
      expect(
        result.record.offlineBundle.artifacts.length
      ).toBeGreaterThanOrEqual(5);
    }
  });

  it("emits [SES-3] CloudEvents envelope (com.atelier.r05.air_gapped_sovereign_docker_helm_bundle.v1)", () => {
    const adapter = createSovereignBundleAdapter();
    const res = adapter.assembleBundle(TENANT_ALPHA_AUTH, buildValidPayload());
    expect(res.ok).toBe(true);
    const events = adapter.getEmittedEvents();
    expect(events).toHaveLength(1);
    const event = events[0];
    expect(event).toBeDefined();
    if (event !== undefined) {
      expect(event.specversion).toBe("1.0");
      expect(event.type).toBe(EVENT_TYPE);
      expect(event.source).toBe(ROUTE_PATH);
      expect(event.tenantid).toBe("tenant-alpha");
      expect(event.data.entity).toBe(ENTITY_NAME);
      expect(event.data.featureId).toBe(FEATURE_ID);
      expect(event.data.schemaVersion).toBe(SCHEMA_VERSION);
      expect(event.data.imageCount).toBe(2);
    }
  });

  it("satisfies Remix loader and action HTTP contract including auth, IDOR, and retrieval", async () => {
    const unauthReq = new Request(`https://sovereign.local${ROUTE_PATH}`, {
      method: "GET",
    });
    const unauthRes = await routeLoader({ request: unauthReq });
    expect(unauthRes.status).toBe(401);

    const postReq = new Request(`https://sovereign.local${ROUTE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-alpha",
        "x-actor-id": "operator@alpha.internal",
      },
      body: JSON.stringify(
        buildValidPayload({ idempotencyKey: "route-contract-001" })
      ),
    });
    const postRes = await routeAction({ request: postReq });
    expect(postRes.status).toBe(201);
    const postBody = (await postRes.json()) as {
      ok: boolean;
      record: { releaseId: string; entity: string };
    };
    expect(postBody.ok).toBe(true);
    expect(postBody.record.entity).toBe(ENTITY_NAME);

    const getReq = new Request(
      `https://sovereign.local${ROUTE_PATH}?releaseId=${postBody.record.releaseId}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "operator@alpha.internal",
        },
      }
    );
    const getRes = await routeLoader({ request: getReq });
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      ok: boolean;
      release: { releaseId: string };
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.release.releaseId).toBe(postBody.record.releaseId);

    const idorGetReq = new Request(
      `https://sovereign.local${ROUTE_PATH}?releaseId=${postBody.record.releaseId}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-beta",
          "x-actor-id": "operator@beta.internal",
        },
      }
    );
    const idorGetRes = await routeLoader({ request: idorGetReq });
    expect(idorGetRes.status).toBe(403);

    const badMethodReq = new Request(`https://sovereign.local${ROUTE_PATH}`, {
      method: "DELETE",
      headers: {
        "x-tenant-id": "tenant-alpha",
        "x-actor-id": "operator@alpha.internal",
      },
    });
    const badMethodRes = await routeAction({ request: badMethodReq });
    expect(badMethodRes.status).toBe(405);
  });
});

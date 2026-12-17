import { performance } from "node:perf_hooks";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action as routeAction,
  loader as routeLoader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.cross-org-federated-sharing-data-marketplace";
import {
  CORE_UNIQUE_SCHEMA_VERSION,
  CrossOrgFederationMarketplaceAdapter,
  defaultFederationMarketplaceAdapter,
  FEDERATION_ENTITY,
  FEDERATION_EVENT_TYPE,
  FEDERATION_ROUTE,
  FEDERATION_SLA_MS,
  negotiateFederationCapabilities,
  validateCoreUniqueFederationPayload,
  verifyFederationGrantSignature,
} from "../index";
import type {
  CoreUniqueFederationRequest,
  FederationCloudEvent,
} from "../index";

const FUTURE_EXPIRES_ISO = "2030-01-01T00:00:00.000Z";
const PAST_EXPIRES_ISO = "2020-01-01T00:00:00.000Z";

const buildCreateLinkPayload = (
  overrides: Partial<CoreUniqueFederationRequest> = {}
): CoreUniqueFederationRequest => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    operation: "create_link",
    tenantId: "org-alpha",
    actorId: "user-admin-1",
    partnerOrgId: "org-beta",
    offeredCapabilities: [
      "dataset.read",
      "analytics.query",
      "marketplace.subscribe",
    ],
    requestedCapabilities: [
      "analytics.query",
      "marketplace.subscribe",
      "billing.write",
    ],
    expiresAtIso: FUTURE_EXPIRES_ISO,
    idempotencyKey: "idem-create-001",
    ...overrides,
  };
};

describe("R05-F37 Cross-Org Federated Sharing & Data Marketplace", () => {
  let adapter: CrossOrgFederationMarketplaceAdapter;
  let capturedEvents: FederationCloudEvent[];

  beforeEach(() => {
    capturedEvents = [];
    adapter = new CrossOrgFederationMarketplaceAdapter({
      signingSecret: "test-federation-secret-f37",
      eventSink: (event) => {
        capturedEvents.push(event);
      },
    });
    defaultFederationMarketplaceAdapter.reset();
  });

  it("enforces strict Core-Unique (internal.core.v1) schema validation", () => {
    const valid = validateCoreUniqueFederationPayload(buildCreateLinkPayload());
    expect(valid.ok).toBe(true);

    const wrongVersion = validateCoreUniqueFederationPayload({
      ...buildCreateLinkPayload(),
      schemaVersion: "internal.core.v2",
    });
    expect(wrongVersion.ok).toBe(false);
    if (!wrongVersion.ok) {
      expect(wrongVersion.errors.some((e) => e.includes("schemaVersion"))).toBe(
        true
      );
    }

    const sameOrg = validateCoreUniqueFederationPayload(
      buildCreateLinkPayload({
        tenantId: "org-alpha",
        partnerOrgId: "org-alpha",
      })
    );
    expect(sameOrg.ok).toBe(false);

    const expired = validateCoreUniqueFederationPayload(
      buildCreateLinkPayload({
        expiresAtIso: PAST_EXPIRES_ISO,
      })
    );
    expect(expired.ok).toBe(false);

    const missingListing = validateCoreUniqueFederationPayload(
      buildCreateLinkPayload({
        operation: "subscribe_listing",
        linkId: "fedlink_123",
        listingId: "",
      })
    );
    expect(missingListing.ok).toBe(false);

    const missingRevokeLinkId = validateCoreUniqueFederationPayload(
      buildCreateLinkPayload({
        operation: "revoke_link",
        linkId: undefined,
      })
    );
    expect(missingRevokeLinkId.ok).toBe(false);
  });

  it("computes exact capability intersection and verifies HMAC-SHA256 grant signature", () => {
    const negotiation = negotiateFederationCapabilities({
      tenantId: "org-alpha",
      partnerOrgId: "org-beta",
      offeredCapabilities: [
        "schema.sync",
        "dataset.read",
        "analytics.query",
        "dataset.read",
      ],
      requestedCapabilities: [
        "analytics.query",
        "dataset.read",
        "billing.admin",
      ],
      expiresAtIso: FUTURE_EXPIRES_ISO,
      signingSecret: "test-federation-secret-f37",
    });

    expect(negotiation.negotiatedCapabilities).toEqual([
      "analytics.query",
      "dataset.read",
    ]);
    expect(negotiation.signatureAlgorithm).toBe("HMAC-SHA256");
    expect(negotiation.grantSignature).toMatch(/^[a-f0-9]{64}$/);
    expect(negotiation.withinSla).toBe(true);

    const validSig = verifyFederationGrantSignature(
      "org-alpha",
      "org-beta",
      negotiation.negotiatedCapabilities,
      FUTURE_EXPIRES_ISO,
      negotiation.grantSignature,
      "test-federation-secret-f37"
    );
    expect(validSig).toBe(true);

    const tamperedSig = verifyFederationGrantSignature(
      "org-alpha",
      "org-beta",
      ["analytics.query", "dataset.read", "billing.admin"],
      FUTURE_EXPIRES_ISO,
      negotiation.grantSignature,
      "test-federation-secret-f37"
    );
    expect(tamperedSig).toBe(false);

    const emptyIntersection = adapter.execute(
      buildCreateLinkPayload({
        offeredCapabilities: ["dataset.read"],
        requestedCapabilities: ["billing.admin"],
        idempotencyKey: "idem-empty-001",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(emptyIntersection.statusCode).toBe(422);
    expect(emptyIntersection.code).toBe("CAPABILITY_INTERSECTION_EMPTY");
  });

  it("meets the < 50ms capability negotiation SLA benchmark", () => {
    const offered = Array.from(
      { length: 120 },
      (_, i) => `cap.domain_${i}.read`
    );
    const requested = Array.from(
      { length: 120 },
      (_, i) => `cap.domain_${i + 40}.read`
    );

    const iterations = 50;
    let maxDurationMs = 0;
    const totalStart = performance.now();

    for (let i = 0; i < iterations; i += 1) {
      const result = negotiateFederationCapabilities({
        tenantId: "org-alpha",
        partnerOrgId: "org-beta",
        offeredCapabilities: offered,
        requestedCapabilities: requested,
        expiresAtIso: FUTURE_EXPIRES_ISO,
        signingSecret: "test-federation-secret-f37",
      });
      if (result.durationMs > maxDurationMs) {
        maxDurationMs = result.durationMs;
      }
      expect(result.withinSla).toBe(true);
    }

    const avgDurationMs = (performance.now() - totalStart) / iterations;
    expect(maxDurationMs).toBeLessThan(FEDERATION_SLA_MS);
    expect(avgDurationMs).toBeLessThan(FEDERATION_SLA_MS);
  });

  it("enforces instant bilateral revocation and blocks subsequent subscriptions and handshakes", () => {
    const created = adapter.execute(buildCreateLinkPayload(), {
      authenticatedTenantId: "org-alpha",
    });
    expect(created.statusCode).toBe(201);
    expect(created.link?.status).toBe("active");
    const linkId = created.link?.linkId as string;

    const subscribed = adapter.execute(
      buildCreateLinkPayload({
        operation: "subscribe_listing",
        linkId,
        listingId: "mkt-listing-telemetry-v1",
        idempotencyKey: "idem-sub-001",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(subscribed.statusCode).toBe(200);
    expect(subscribed.link?.subscribedListingIds).toEqual([
      "mkt-listing-telemetry-v1",
    ]);

    const revoked = adapter.execute(
      buildCreateLinkPayload({
        operation: "revoke_link",
        linkId,
        revocationReason: "partner_key_rotation",
        idempotencyKey: "idem-revoke-001",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(revoked.statusCode).toBe(200);
    expect(revoked.link?.status).toBe("revoked");
    expect(revoked.link?.revocationReason).toBe("partner_key_rotation");
    expect(revoked.link?.revokedAtIso).not.toBeNull();

    const postRevokeSub = adapter.execute(
      buildCreateLinkPayload({
        operation: "subscribe_listing",
        linkId,
        listingId: "mkt-listing-blocked",
        idempotencyKey: "idem-sub-002",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(postRevokeSub.statusCode).toBe(409);
    expect(postRevokeSub.code).toBe("LINK_REVOKED");

    const postRevokeHandshake = adapter.execute(
      buildCreateLinkPayload({
        operation: "negotiate_handshake",
        linkId,
        idempotencyKey: "idem-handshake-002",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(postRevokeHandshake.statusCode).toBe(409);
    expect(postRevokeHandshake.code).toBe("LINK_REVOKED");
  });

  it("[SES-1] enforces ReBAC tenant isolation and IDOR 403 denial (TENANT_ACCESS_DENIED)", () => {
    const created = adapter.execute(buildCreateLinkPayload(), {
      authenticatedTenantId: "org-alpha",
    });
    expect(created.statusCode).toBe(201);
    const linkId = created.link?.linkId as string;

    const crossTenantCreate = adapter.execute(
      buildCreateLinkPayload({
        tenantId: "org-alpha",
        idempotencyKey: "idem-idor-create",
      }),
      { authenticatedTenantId: "org-evil" }
    );
    expect(crossTenantCreate.statusCode).toBe(403);
    expect(crossTenantCreate.code).toBe("TENANT_ACCESS_DENIED");

    const crossTenantRead = adapter.queryLinks("org-evil", { linkId });
    expect(crossTenantRead.statusCode).toBe(403);
    expect(crossTenantRead.code).toBe("TENANT_ACCESS_DENIED");

    const crossTenantList = adapter.queryLinks("org-evil", {
      requestedTenantId: "org-alpha",
    });
    expect(crossTenantList.statusCode).toBe(403);
    expect(crossTenantList.code).toBe("TENANT_ACCESS_DENIED");

    const crossTenantRevoke = adapter.execute(
      buildCreateLinkPayload({
        operation: "revoke_link",
        tenantId: "org-evil",
        linkId,
        idempotencyKey: "idem-idor-revoke",
      }),
      { authenticatedTenantId: "org-evil" }
    );
    expect(crossTenantRevoke.statusCode).toBe(403);
    expect(crossTenantRevoke.code).toBe("TENANT_ACCESS_DENIED");
  });

  it("supports idempotency replay and detects 409 payload conflicts", () => {
    const payload = buildCreateLinkPayload({
      idempotencyKey: "idem-replay-key",
    });

    const first = adapter.execute(payload, {
      authenticatedTenantId: "org-alpha",
    });
    expect(first.statusCode).toBe(201);
    expect(first.idempotentReplay).toBe(false);

    const replay = adapter.execute(payload, {
      authenticatedTenantId: "org-alpha",
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.idempotentReplay).toBe(true);
    expect(replay.link?.linkId).toBe(first.link?.linkId);
    expect(replay.link?.grantSignature).toBe(first.link?.grantSignature);

    const conflict = adapter.execute(
      buildCreateLinkPayload({
        idempotencyKey: "idem-replay-key",
        partnerOrgId: "org-gamma",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(conflict.statusCode).toBe(409);
    expect(conflict.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("[SES-2] fails closed on new grants during discovery outage while honoring cached active read-only links", () => {
    let discoveryUp = true;
    const resilientAdapter = new CrossOrgFederationMarketplaceAdapter({
      signingSecret: "test-federation-secret-f37",
      discoveryHealthCheck: () => discoveryUp,
    });

    const activeLink = resilientAdapter.execute(
      buildCreateLinkPayload({ idempotencyKey: "idem-active-1" }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(activeLink.statusCode).toBe(201);

    const toBeRevoked = resilientAdapter.execute(
      buildCreateLinkPayload({
        partnerOrgId: "org-delta",
        idempotencyKey: "idem-active-2",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(toBeRevoked.statusCode).toBe(201);

    resilientAdapter.execute(
      buildCreateLinkPayload({
        operation: "revoke_link",
        partnerOrgId: "org-delta",
        linkId: toBeRevoked.link?.linkId,
        idempotencyKey: "idem-revoke-2",
      }),
      { authenticatedTenantId: "org-alpha" }
    );

    discoveryUp = false;

    const blockedGrant = resilientAdapter.execute(
      buildCreateLinkPayload({
        partnerOrgId: "org-omega",
        idempotencyKey: "idem-degraded-create",
      }),
      { authenticatedTenantId: "org-alpha" }
    );
    expect(blockedGrant.statusCode).toBe(503);
    expect(blockedGrant.code).toBe("FEDERATION_DISCOVERY_UNAVAILABLE");
    expect(blockedGrant.degraded).toBe(true);
    expect(blockedGrant.fallbackReason).toBe("PARTNER_DISCOVERY_UNAVAILABLE");

    const cachedRead = resilientAdapter.queryLinks("org-alpha");
    expect(cachedRead.statusCode).toBe(200);
    expect(cachedRead.degraded).toBe(true);
    expect(cachedRead.readOnly).toBe(true);
    expect(cachedRead.fallbackReason).toBe("PARTNER_DISCOVERY_UNAVAILABLE");
    expect(cachedRead.links).toHaveLength(1);
    expect(cachedRead.links?.[0]?.linkId).toBe(activeLink.link?.linkId);
  });

  it("[SES-3] emits CloudEvents (com.atelier.r05.cross_org_federated_sharing_data_marketplace.v1)", () => {
    const created = adapter.execute(buildCreateLinkPayload(), {
      authenticatedTenantId: "org-alpha",
    });
    expect(created.statusCode).toBe(201);
    expect(created.event?.type).toBe(FEDERATION_EVENT_TYPE);
    expect(created.event?.source).toBe(FEDERATION_ROUTE);
    expect(created.event?.data.entity).toBe(FEDERATION_ENTITY);
    expect(created.event?.data.operation).toBe("create_link");
    expect(capturedEvents).toHaveLength(1);
    expect(adapter.getEmittedEvents()).toHaveLength(1);
  });

  it("validates the Remix loader and action route contract", async () => {
    const createRequest = new Request(
      `https://builder.local${FEDERATION_ROUTE}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": "org-alpha",
        },
        body: JSON.stringify(
          buildCreateLinkPayload({ idempotencyKey: "idem-route-001" })
        ),
      }
    );

    const createResponse = await routeAction({ request: createRequest });
    expect(createResponse.status).toBe(201);
    const createBody = (await createResponse.json()) as {
      ok: boolean;
      entity: string;
      link: { linkId: string; status: string };
    };
    expect(createBody.ok).toBe(true);
    expect(createBody.entity).toBe(FEDERATION_ENTITY);
    expect(createBody.link.status).toBe("active");

    const loadRequest = new Request(
      `https://builder.local${FEDERATION_ROUTE}?linkId=${encodeURIComponent(createBody.link.linkId)}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "org-alpha",
          "x-federation-discovery-status": "unavailable",
        },
      }
    );
    const loadResponse = await routeLoader({ request: loadRequest });
    expect(loadResponse.status).toBe(200);
    const loadBody = (await loadResponse.json()) as {
      ok: boolean;
      degraded: boolean;
      readOnly: boolean;
      fallbackReason: string;
      link: { linkId: string };
    };
    expect(loadBody.ok).toBe(true);
    expect(loadBody.degraded).toBe(true);
    expect(loadBody.readOnly).toBe(true);
    expect(loadBody.fallbackReason).toBe("PARTNER_DISCOVERY_UNAVAILABLE");
    expect(loadBody.link.linkId).toBe(createBody.link.linkId);

    const idorLoadRequest = new Request(
      `https://builder.local${FEDERATION_ROUTE}?linkId=${encodeURIComponent(createBody.link.linkId)}`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "org-intruder",
        },
      }
    );
    const idorResponse = await routeLoader({ request: idorLoadRequest });
    expect(idorResponse.status).toBe(403);

    const badJsonRequest = new Request(
      `https://builder.local${FEDERATION_ROUTE}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-tenant-id": "org-alpha",
        },
        body: "{not-json",
      }
    );
    const badJsonResponse = await routeAction({ request: badJsonRequest });
    expect(badJsonResponse.status).toBe(400);

    const putRequest = new Request(`https://builder.local${FEDERATION_ROUTE}`, {
      method: "PUT",
      headers: {
        "x-tenant-id": "org-alpha",
      },
    });
    const putResponse = await routeAction({ request: putRequest });
    expect(putResponse.status).toBe(405);
  });
});

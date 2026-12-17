import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import {
  action,
  loader,
} from "../../../apps/builder/app/routes/api.v2.rj_webstudio.full-i18n-rtl-regional-compliance-pack";
import {
  CLOUD_EVENT_TYPE,
  CORE_UNIQUE_SCHEMA_VERSION,
  DEFAULT_FALLBACK_LOCALE,
  ENTITY_NAME,
  MAX_GZIPPED_BUNDLE_BYTES,
  ROUTE_PATH,
  compileIcuBundle,
  createI18nComplianceAdapter,
  defaultI18nComplianceAdapter,
  resolveCompliancePolicy,
  resolveTextDirection,
  validateCoreUniquePayload,
} from "../index";
import type { CloudEventEnvelope, PublishI18nBundlePayload } from "../index";

const makeValidPayload = (
  overrides: Partial<PublishI18nBundlePayload> = {}
): PublishI18nBundlePayload => {
  return {
    schemaVersion: CORE_UNIQUE_SCHEMA_VERSION,
    tenantId: "tenant-alpha",
    actorId: "actor-101",
    locale: "ar-SA",
    regionCode: "SA",
    messages: {
      "hero.greeting": "مرحبا {name}",
      "cart.items": "{count, plural, one {# منتج} other {# منتجات}}",
      "profile.pronoun":
        "{gender, select, male {هو {name}} female {هي {name}} other {هم}}",
    },
    compliancePack: "GDPR",
    idempotencyKey: "idem-key-0001",
    ...overrides,
  };
};

const buildIncompressibleOversizedMessages = (): Record<string, string> => {
  const messages: Record<string, string> = {};
  for (let i = 0; i < 420; i += 1) {
    const chunkA = createHash("sha256").update(`a-${i}`).digest("hex");
    const chunkB = createHash("sha256").update(`b-${i}`).digest("hex");
    messages[`large.key.${i}`] = `${chunkA}${chunkB}`;
  }
  return messages;
};

describe("R05-F33 Full i18n, RTL & Regional Compliance Pack", () => {
  beforeEach(() => {
    defaultI18nComplianceAdapter.resetStore();
  });

  it("validates Core-Unique (internal.core.v1) schema strictly", () => {
    const valid = validateCoreUniquePayload(makeValidPayload());
    expect(valid.ok).toBe(true);

    const invalid = validateCoreUniquePayload({
      schemaVersion: "v0.legacy",
      tenantId: "!",
      actorId: "",
      locale: "not_a_valid_locale_123456789",
      regionCode: "eu",
      messages: {},
      compliancePack: "UNKNOWN_LAW",
      idempotencyKey: "x",
    });

    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.length).toBeGreaterThanOrEqual(7);
      expect(invalid.errors.some((e) => e.includes("schemaVersion"))).toBe(
        true
      );
      expect(invalid.errors.some((e) => e.includes("compliancePack"))).toBe(
        true
      );
    }
  });

  it("resolves RTL vs LTR direction accurately for ar/he/fa/ur vs en/bn/hi", () => {
    expect(resolveTextDirection("ar")).toBe("rtl");
    expect(resolveTextDirection("ar-SA")).toBe("rtl");
    expect(resolveTextDirection("he")).toBe("rtl");
    expect(resolveTextDirection("he-IL")).toBe("rtl");
    expect(resolveTextDirection("fa-IR")).toBe("rtl");
    expect(resolveTextDirection("ur-PK")).toBe("rtl");

    expect(resolveTextDirection("en")).toBe("ltr");
    expect(resolveTextDirection("en-US")).toBe("ltr");
    expect(resolveTextDirection("bn-IN")).toBe("ltr");
    expect(resolveTextDirection("hi-IN")).toBe("ltr");
    expect(resolveTextDirection("de-DE")).toBe("ltr");
  });

  it("compiles ICU placeholders and plural/select blocks and verifies < 15KB gzipped SLA", () => {
    const compiled = compileIcuBundle({
      locale: "he-IL",
      regionCode: "IL",
      messages: {
        "welcome.user": "שלום {name}",
        "files.summary":
          "{count, plural, one {# קובץ} other {# קבצים}} עבור {workspace}",
        "role.badge": "{role, select, admin {מנהל} editor {עורך} other {אורח}}",
      },
      compliancePack: "GDPR",
    });

    expect(compiled.ok).toBe(true);
    if (compiled.ok) {
      expect(compiled.direction).toBe("rtl");
      expect(compiled.extractedPlaceholders).toEqual([
        "count",
        "name",
        "role",
        "workspace",
      ]);
      expect(compiled.compiledMessages["files.summary"]?.blocks[0]?.kind).toBe(
        "plural"
      );
      expect(compiled.compiledMessages["role.badge"]?.blocks[0]?.kind).toBe(
        "select"
      );
      expect(compiled.withinSla).toBe(true);
      expect(compiled.gzippedBytes).toBeGreaterThan(0);
      expect(compiled.gzippedBytes).toBeLessThan(MAX_GZIPPED_BUNDLE_BYTES);
    }
  });

  it("rejects malformed ICU syntax and enforces < 15KB gzipped bundle SLA via real gzipSync", () => {
    const badBraces = compileIcuBundle({
      locale: "en-US",
      regionCode: "US",
      messages: { broken: "Hello {name" },
      compliancePack: "CCPA",
    });
    expect(badBraces.ok).toBe(false);
    if (!badBraces.ok) {
      expect(badBraces.errorCode).toBe("INVALID_ICU_SYNTAX");
    }

    const missingOther = compileIcuBundle({
      locale: "en-US",
      regionCode: "US",
      messages: { brokenPlural: "{count, plural, one {# item}}" },
      compliancePack: "CCPA",
    });
    expect(missingOther.ok).toBe(false);
    if (!missingOther.ok) {
      expect(missingOther.errorCode).toBe("INVALID_ICU_SYNTAX");
    }

    const hugeMessages = buildIncompressibleOversizedMessages();
    const rawCheckBytes = gzipSync(
      Buffer.from(JSON.stringify(hugeMessages), "utf8"),
      { level: 9 }
    ).byteLength;
    expect(rawCheckBytes).toBeGreaterThanOrEqual(MAX_GZIPPED_BUNDLE_BYTES);

    const oversized = compileIcuBundle({
      locale: "bn-IN",
      regionCode: "IN",
      messages: hugeMessages,
      compliancePack: "DPDP",
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.errorCode).toBe("BUNDLE_SLA_EXCEEDED");
    }
  });

  it("injects regional compliance policies for GDPR, DPDP, CCPA, and custom overrides", () => {
    const gdpr = resolveCompliancePolicy("GDPR", "DE", "de-DE");
    expect(gdpr.framework).toBe("GDPR");
    expect(gdpr.requireExplicitOptIn).toBe(true);
    expect(gdpr.cookieBannerText).toContain("GDPR");

    const dpdp = resolveCompliancePolicy("DPDP", "IN", "bn-IN");
    expect(dpdp.framework).toBe("DPDP");
    expect(dpdp.requireExplicitOptIn).toBe(true);
    expect(dpdp.cookieBannerText).toContain("DPDP");

    const ccpa = resolveCompliancePolicy(
      {
        framework: "CCPA",
        consentVersion: "2026.4",
        customCookieBanner: "Custom California privacy notice.",
        privacyPolicyUrl: "https://example.com/california-privacy",
      },
      "US",
      "en-US"
    );
    expect(ccpa.framework).toBe("CCPA");
    expect(ccpa.consentVersion).toBe("2026.4");
    expect(ccpa.cookieBannerText).toBe("Custom California privacy notice.");
    expect(ccpa.privacyPolicyUrl).toBe(
      "https://example.com/california-privacy"
    );
  });

  it("enforces [SES-1] ReBAC tenant isolation and IDOR 403 TENANT_ACCESS_DENIED", () => {
    const adapter = createI18nComplianceAdapter();
    const publishRes = adapter.publishBundle(
      makeValidPayload({ tenantId: "tenant-alpha" }),
      { tenantId: "tenant-alpha", actorId: "actor-101" }
    );
    expect(publishRes.ok).toBe(true);

    const idorPublish = adapter.publishBundle(
      makeValidPayload({ tenantId: "tenant-alpha", idempotencyKey: "idem-2" }),
      { tenantId: "tenant-evil", actorId: "attacker-9" }
    );
    expect(idorPublish.ok).toBe(false);
    if (!idorPublish.ok) {
      expect(idorPublish.status).toBe(403);
      expect(idorPublish.errorCode).toBe("TENANT_ACCESS_DENIED");
    }

    const idorRead = adapter.getBundles(
      { tenantId: "tenant-alpha" },
      { tenantId: "tenant-evil", actorId: "attacker-9" }
    );
    expect(idorRead.ok).toBe(false);
    if (!idorRead.ok) {
      expect(idorRead.status).toBe(403);
      expect(idorRead.errorCode).toBe("TENANT_ACCESS_DENIED");
    }

    if (publishRes.ok) {
      const idorById = adapter.getBundles(
        { tenantId: "tenant-evil", bundleId: publishRes.data.bundleId },
        { tenantId: "tenant-evil", actorId: "attacker-9" }
      );
      expect(idorById.ok).toBe(false);
      if (!idorById.ok) {
        expect(idorById.status).toBe(403);
        expect(idorById.errorCode).toBe("TENANT_ACCESS_DENIED");
      }
    }
  });

  it("supports idempotency replay (200) and detects payload mutation conflicts (409)", () => {
    const adapter = createI18nComplianceAdapter();
    const payload = makeValidPayload({ idempotencyKey: "idem-replay-1" });
    const auth = { tenantId: "tenant-alpha", actorId: "actor-101" };

    const first = adapter.publishBundle(payload, auth);
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.status).toBe(201);
      expect(first.replayed).toBe(false);
    }

    const replay = adapter.publishBundle(payload, auth);
    expect(replay.ok).toBe(true);
    if (first.ok && replay.ok) {
      expect(replay.status).toBe(200);
      expect(replay.replayed).toBe(true);
      expect(replay.data.bundleId).toBe(first.data.bundleId);
    }
    expect(adapter.getEmittedEvents().length).toBe(1);

    const conflict = adapter.publishBundle(
      makeValidPayload({
        idempotencyKey: "idem-replay-1",
        messages: { "hero.greeting": "Changed message {name}" },
      }),
      auth
    );
    expect(conflict.ok).toBe(false);
    if (!conflict.ok) {
      expect(conflict.status).toBe(409);
      expect(conflict.errorCode).toBe("IDEMPOTENCY_CONFLICT");
    }
  });

  it("activates [SES-2] degraded en-US fallback drill when upstream localization is unavailable", () => {
    const adapter = createI18nComplianceAdapter({ upstreamHealthy: false });
    const auth = { tenantId: "tenant-alpha", actorId: "actor-101" };

    const publishFallback = adapter.publishBundle(
      makeValidPayload({ locale: "ar-SA" }),
      auth
    );
    expect(publishFallback.ok).toBe(true);
    if (publishFallback.ok) {
      expect(publishFallback.status).toBe(200);
      expect(publishFallback.degraded).toBe(true);
      expect(publishFallback.fallbackReason).toBe(
        "UPSTREAM_LOCALIZATION_UNAVAILABLE"
      );
      expect(publishFallback.fallbackLocale).toBe(DEFAULT_FALLBACK_LOCALE);
      expect(publishFallback.data.locale).toBe(DEFAULT_FALLBACK_LOCALE);
      expect(publishFallback.data.direction).toBe("ltr");
      expect(publishFallback.data.gzippedBytes).toBeLessThan(
        MAX_GZIPPED_BUNDLE_BYTES
      );
    }

    const readFallback = adapter.getBundles({ tenantId: "tenant-alpha" }, auth);
    expect(readFallback.ok).toBe(true);
    if (readFallback.ok) {
      expect(readFallback.degraded).toBe(true);
      expect(readFallback.fallbackLocale).toBe(DEFAULT_FALLBACK_LOCALE);
      expect(readFallback.data.bundles[0]?.locale).toBe(
        DEFAULT_FALLBACK_LOCALE
      );
    }
  });

  it("emits [SES-3] CloudEvents com.atelier.r05.full_i18n_rtl_regional_compliance_pack.v1", () => {
    const sink: CloudEventEnvelope[] = [];
    const adapter = createI18nComplianceAdapter({
      onEvent: (evt) => {
        sink.push(evt);
      },
    });

    const result = adapter.publishBundle(
      makeValidPayload({
        locale: "bn-IN",
        regionCode: "IN",
        compliancePack: "DPDP",
      }),
      { tenantId: "tenant-alpha", actorId: "actor-101" }
    );

    expect(result.ok).toBe(true);
    expect(sink.length).toBe(1);
    expect(adapter.getEmittedEvents().length).toBe(1);

    const evt = sink[0];
    expect(evt?.specversion).toBe("1.0");
    expect(evt?.type).toBe(CLOUD_EVENT_TYPE);
    expect(evt?.source).toBe(ROUTE_PATH);
    expect(evt?.data.entity).toBe(ENTITY_NAME);
    expect(evt?.data.locale).toBe("bn-IN");
    expect(evt?.data.direction).toBe("ltr");
    expect(evt?.data.complianceFramework).toBe("DPDP");
    expect(evt?.data.gzippedBytes).toBeLessThan(MAX_GZIPPED_BUNDLE_BYTES);
  });

  it("fulfills the Remix loader/action route contract end-to-end", async () => {
    const postRequest = new Request(`https://builder.local${ROUTE_PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-id": "tenant-alpha",
        "x-actor-id": "actor-101",
      },
      body: JSON.stringify(
        makeValidPayload({
          locale: "ar-SA",
          regionCode: "SA",
          compliancePack: "GDPR",
          idempotencyKey: "route-idem-01",
        })
      ),
    });

    const postResponse = await action({ request: postRequest });
    expect(postResponse.status).toBe(201);
    const postJson = (await postResponse.json()) as {
      ok: boolean;
      entity: string;
      data: { locale: string; direction: string; gzippedBytes: number };
      event: { type: string };
    };
    expect(postJson.ok).toBe(true);
    expect(postJson.entity).toBe(ENTITY_NAME);
    expect(postJson.data.locale).toBe("ar-SA");
    expect(postJson.data.direction).toBe("rtl");
    expect(postJson.data.gzippedBytes).toBeLessThan(MAX_GZIPPED_BUNDLE_BYTES);
    expect(postJson.event.type).toBe(CLOUD_EVENT_TYPE);

    const getRequest = new Request(
      `https://builder.local${ROUTE_PATH}?tenantId=tenant-alpha&locale=ar-SA`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-101",
        },
      }
    );

    const getResponse = await loader({ request: getRequest });
    expect(getResponse.status).toBe(200);
    const getJson = (await getResponse.json()) as {
      ok: boolean;
      data: { total: number; bundles: Array<{ locale: string }> };
    };
    expect(getJson.ok).toBe(true);
    expect(getJson.data.total).toBe(1);
    expect(getJson.data.bundles[0]?.locale).toBe("ar-SA");

    const idorGetRequest = new Request(
      `https://builder.local${ROUTE_PATH}?tenantId=tenant-alpha`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-other",
          "x-actor-id": "actor-999",
        },
      }
    );
    const idorGetResponse = await loader({ request: idorGetRequest });
    expect(idorGetResponse.status).toBe(403);

    const degradedRequest = new Request(
      `https://builder.local${ROUTE_PATH}?tenantId=tenant-alpha`,
      {
        method: "GET",
        headers: {
          "x-tenant-id": "tenant-alpha",
          "x-actor-id": "actor-101",
          "x-simulate-upstream-outage": "true",
        },
      }
    );
    const degradedResponse = await loader({ request: degradedRequest });
    expect(degradedResponse.status).toBe(200);
    const degradedJson = (await degradedResponse.json()) as {
      degraded: boolean;
      fallbackLocale: string;
    };
    expect(degradedJson.degraded).toBe(true);
    expect(degradedJson.fallbackLocale).toBe(DEFAULT_FALLBACK_LOCALE);

    const putRequest = new Request(`https://builder.local${ROUTE_PATH}`, {
      method: "PUT",
      headers: {
        "x-tenant-id": "tenant-alpha",
        "x-actor-id": "actor-101",
      },
    });
    const putResponse = await action({ request: putRequest });
    expect(putResponse.status).toBe(405);
  });
});

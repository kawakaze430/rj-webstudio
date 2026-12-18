import { describe, expect, it } from "vitest";
import {
  AST_TAGGER_V1_CONTRACT_DESCRIPTOR,
  CONTRACT_TEST_FIXTURES,
  DTCG_V1_CONTRACT_DESCRIPTOR,
  OWN13_GOVERNANCE_MANIFEST,
  checkSemVerCompatibility,
  parseSemVer,
  validateOwn13Dependencies,
} from "../contracts-own13";
import {
  W3C_PUBLIC_HTTP_BASE_PATH,
  createW3cDesignTokenOpenApiSpec,
} from "../openapi-spec";
import {
  AST_TAGGER_CONTRACT_ID,
  DTCG_CONTRACT_ID,
  FEATURE_ID,
  OWNER_ID,
  W3C_EVENT_TYPE,
  validateCompileTokensRequest,
} from "../w3c_design_token_system_schema";

describe("OWN-13 SemVer contract compatibility and governance", () => {
  it("parses valid SemVer strings and rejects malformed versions", () => {
    expect(parseSemVer("1.0.0")).toEqual({ major: 1, minor: 0, patch: 0 });
    expect(parseSemVer("2.14.9")).toEqual({ major: 2, minor: 14, patch: 9 });
    expect(parseSemVer("v1.0.0")).toBeNull();
    expect(parseSemVer("1.0")).toBeNull();
    expect(parseSemVer("01.0.0")).toBeNull();
    expect(parseSemVer("1.0.0-alpha")).toBeNull();
  });

  it("evaluates SemVer compatibility correctly for compatible, breaking, and invalid pairs", () => {
    expect(checkSemVerCompatibility("1.0.0", "1.2.0").compatible).toBe(true);
    expect(checkSemVerCompatibility("1.2.0", "1.2.5").compatible).toBe(true);

    const breakingMajor = checkSemVerCompatibility("2.0.0", "1.0.0");
    expect(breakingMajor.compatible).toBe(false);
    expect(breakingMajor.reason).toContain("Breaking major version mismatch");

    const incompatibleMinor = checkSemVerCompatibility("1.3.0", "1.2.0");
    expect(incompatibleMinor.compatible).toBe(false);
    expect(incompatibleMinor.reason).toContain("Incompatible minor version");

    const invalidConsumer = checkSemVerCompatibility("invalid", "1.0.0");
    expect(invalidConsumer.compatible).toBe(false);
    expect(invalidConsumer.reason).toContain("Invalid consumer SemVer");

    const invalidProvider = checkSemVerCompatibility("1.0.0", "not-semver");
    expect(invalidProvider.compatible).toBe(false);
    expect(invalidProvider.reason).toContain("Invalid provider SemVer");
  });

  it("verifies all CONTRACT_TEST_FIXTURES SemVer pairs", () => {
    for (const pair of CONTRACT_TEST_FIXTURES.valid.semverCompatiblePairs) {
      const result = checkSemVerCompatibility(pair.consumer, pair.provider);
      expect(result.compatible).toBe(true);
    }

    for (const pair of CONTRACT_TEST_FIXTURES.invalid.semverBreakingPairs) {
      const result = checkSemVerCompatibility(pair.consumer, pair.provider);
      expect(result.compatible).toBe(false);
    }
  });

  it("validates OWN13_GOVERNANCE_MANIFEST, DTCG_V1_CONTRACT_DESCRIPTOR, and AST_TAGGER_V1_CONTRACT_DESCRIPTOR", () => {
    expect(OWN13_GOVERNANCE_MANIFEST.owner).toBe(OWNER_ID);
    expect(OWN13_GOVERNANCE_MANIFEST.featureId).toBe(FEATURE_ID);
    expect(OWN13_GOVERNANCE_MANIFEST.ownershipClass).toBe("CANONICAL-OWNER");
    expect(OWN13_GOVERNANCE_MANIFEST.domain).toBe("R05");
    expect(OWN13_GOVERNANCE_MANIFEST.allowedExternalDependencies).toEqual([]);
    expect(OWN13_GOVERNANCE_MANIFEST.contracts).toEqual([
      DTCG_CONTRACT_ID,
      AST_TAGGER_CONTRACT_ID,
    ]);

    expect(DTCG_V1_CONTRACT_DESCRIPTOR.contractId).toBe(DTCG_CONTRACT_ID);
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.owner).toBe(OWNER_ID);
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.featureId).toBe(FEATURE_ID);
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.version).toBe("1.0.0");
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.requiredFields).toEqual([
      "$value",
      "$type",
    ]);
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.jsonSchema["x-owner"]).toBe(OWNER_ID);
    expect(DTCG_V1_CONTRACT_DESCRIPTOR.jsonSchema["x-event-type"]).toBe(
      W3C_EVENT_TYPE
    );

    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.contractId).toBe(
      AST_TAGGER_CONTRACT_ID
    );
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.owner).toBe(OWNER_ID);
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.featureId).toBe(FEATURE_ID);
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.version).toBe("1.0.0");
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.requiredFields).toContain(
      "selector"
    );
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.requiredFields).toContain("tag");
    expect(AST_TAGGER_V1_CONTRACT_DESCRIPTOR.jsonSchema["x-owner"]).toBe(
      OWNER_ID
    );
  });

  it("enforces SES-5 OWN-13 zero external dependency guard", () => {
    const cleanResult = validateOwn13Dependencies([
      "node:crypto",
      "node:http",
      "node:fs/promises",
      "./w3c_design_token_system_schema",
      "../core/local",
    ]);
    expect(cleanResult.clean).toBe(true);
    expect(cleanResult.violations).toEqual([]);

    const dirtyResult = validateOwn13Dependencies([
      "node:crypto",
      "lodash",
      "@webstudio-is/css-engine",
      "fs",
    ]);
    expect(dirtyResult.clean).toBe(false);
    expect(dirtyResult.violations).toEqual([
      "lodash",
      "@webstudio-is/css-engine",
      "fs",
    ]);
  });

  it("validates createW3cDesignTokenOpenApiSpec() structure and x-agents-md-transport-exception", () => {
    const spec = createW3cDesignTokenOpenApiSpec();
    expect(spec.openapi).toBe("3.1.0");

    const info = spec.info as Record<string, unknown>;
    expect(info["x-owner"]).toBe(OWNER_ID);
    expect(info["x-feature-id"]).toBe(FEATURE_ID);
    expect(info["x-event-type"]).toBe(W3C_EVENT_TYPE);

    const exception = spec["x-agents-md-transport-exception"] as Record<
      string,
      unknown
    >;
    expect(exception.status).toBe("AUTHORIZED");
    expect(exception.path).toBe(W3C_PUBLIC_HTTP_BASE_PATH);
    expect(exception.owner).toBe(OWNER_ID);
    expect(exception.featureId).toBe(FEATURE_ID);
    expect(exception.transports).toEqual([
      "REST/JSON",
      "SSE (text/event-stream)",
    ]);

    const paths = spec.paths as Record<string, Record<string, unknown>>;
    expect(paths[W3C_PUBLIC_HTTP_BASE_PATH]).toBeDefined();
    expect(paths[W3C_PUBLIC_HTTP_BASE_PATH].post).toBeDefined();
    expect(paths[W3C_PUBLIC_HTTP_BASE_PATH].get).toBeDefined();
    expect(paths[`${W3C_PUBLIC_HTTP_BASE_PATH}/health`]).toBeDefined();
  });

  it("validates CONTRACT_TEST_FIXTURES token trees against request schema", () => {
    const validMinimal = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      tenantId: "tenant-contract",
      idempotencyKey: "idem-contract-minimal-01",
      tokens: CONTRACT_TEST_FIXTURES.valid.minimalColorTree,
    });
    expect(validMinimal.ok).toBe(true);

    const validComprehensive = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      tenantId: "tenant-contract",
      idempotencyKey: "idem-contract-comp-01",
      tokens: CONTRACT_TEST_FIXTURES.valid.comprehensiveDtcgTree,
    });
    expect(validComprehensive.ok).toBe(true);

    expect(CONTRACT_TEST_FIXTURES.valid.astTaggerRules.length).toBeGreaterThan(
      0
    );

    const pollutedParsed = JSON.parse(
      CONTRACT_TEST_FIXTURES.invalid.prototypePollutionJson
    ) as Record<string, unknown>;
    const pollutedValidation = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      tenantId: "tenant-contract",
      idempotencyKey: "idem-contract-pollute-01",
      tokens: pollutedParsed,
    });
    expect(pollutedValidation.ok).toBe(false);

    const pollutedTreeValidation = validateCompileTokensRequest({
      schemaVersion: "1.0.0",
      tenantId: "tenant-contract",
      idempotencyKey: "idem-contract-pollute-02",
      tokens: CONTRACT_TEST_FIXTURES.invalid.prototypePollutionTree,
    });
    expect(pollutedTreeValidation.ok).toBe(false);
  });
});

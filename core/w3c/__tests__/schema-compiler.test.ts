import { describe, expect, it } from "vitest";
import {
  canonicalStringify,
  createChecksumStateMachine,
  sha256Hex,
  verifyTransitionChain,
} from "../checksum-state-machine";
import {
  DagValidationError,
  buildAndValidateDag,
  compileAstTags,
  extractTokenEntries,
  resolveTokenGraph,
} from "../compiler-dag";
import {
  AST_TAGGER_CONTRACT_ID,
  COMPLEXITY_BOUNDS,
  DTCG_CONTRACT_ID,
  validateCompileTokensRequest,
  validateDtcgValueByType,
} from "../w3c_design_token_system_schema";
import type { AstTagRule } from "../w3c_design_token_system_schema";

const makeValidRequest = (
  tokens: Record<string, unknown>,
  extra?: {
    astRules?: readonly AstTagRule[];
    options?: {
      cssPrefix?: string;
      strictMode?: boolean;
      offlineFallback?: boolean;
      maxDepth?: number;
      maxNodes?: number;
    };
  }
): Record<string, unknown> => {
  return {
    schemaVersion: "1.0.0",
    contractId: DTCG_CONTRACT_ID,
    astContractId: AST_TAGGER_CONTRACT_ID,
    tenantId: "tenant-alpha",
    idempotencyKey: "idem-schema-test-0001",
    tokens,
    ...(extra?.astRules !== undefined ? { astRules: extra.astRules } : {}),
    ...(extra?.options !== undefined ? { options: extra.options } : {}),
  };
};

describe("W3C DTCG v1 schema validation (contracts.design.tokens.dtcg.v1)", () => {
  it("validates all supported W3C DTCG v1 token types", () => {
    expect(validateDtcgValueByType("color", "#1d4ed8")).toBeNull();
    expect(validateDtcgValueByType("color", "rgb(29, 78, 216)")).toBeNull();
    expect(validateDtcgValueByType("color", "transparent")).toBeNull();
    expect(
      validateDtcgValueByType("color", {
        colorSpace: "srgb",
        components: [0.1, 0.3, 0.85],
        alpha: 0.9,
      })
    ).toBeNull();

    expect(validateDtcgValueByType("dimension", "16px")).toBeNull();
    expect(validateDtcgValueByType("dimension", "1.25rem")).toBeNull();
    expect(
      validateDtcgValueByType("dimension", { value: 12, unit: "px" })
    ).toBeNull();

    expect(validateDtcgValueByType("fontFamily", "Inter")).toBeNull();
    expect(
      validateDtcgValueByType("fontFamily", [
        "Inter",
        "system-ui",
        "sans-serif",
      ])
    ).toBeNull();

    expect(validateDtcgValueByType("fontWeight", 700)).toBeNull();
    expect(validateDtcgValueByType("fontWeight", "semi-bold")).toBeNull();

    expect(validateDtcgValueByType("duration", "150ms")).toBeNull();
    expect(
      validateDtcgValueByType("duration", { value: 0.25, unit: "s" })
    ).toBeNull();

    expect(validateDtcgValueByType("cubicBezier", [0.2, 0, 0, 1])).toBeNull();
    expect(validateDtcgValueByType("number", 1.5)).toBeNull();
    expect(validateDtcgValueByType("strokeStyle", "dashed")).toBeNull();
    expect(
      validateDtcgValueByType("border", {
        color: "#0f172a",
        width: "1px",
        style: "solid",
      })
    ).toBeNull();
    expect(
      validateDtcgValueByType("transition", {
        duration: "200ms",
        delay: "50ms",
        timingFunction: [0.4, 0, 0.2, 1],
      })
    ).toBeNull();
    expect(
      validateDtcgValueByType("shadow", {
        color: "#000000",
        offsetX: "0px",
        offsetY: "4px",
        blur: "12px",
        spread: "0px",
        inset: false,
      })
    ).toBeNull();
    expect(
      validateDtcgValueByType("gradient", [
        { color: "#2563eb", position: 0 },
        { color: "#1d4ed8", position: 1 },
      ])
    ).toBeNull();
    expect(
      validateDtcgValueByType("typography", {
        fontFamily: ["Inter", "sans-serif"],
        fontSize: "16px",
        fontWeight: 600,
        letterSpacing: "0.02em",
        lineHeight: 1.5,
      })
    ).toBeNull();
    expect(validateDtcgValueByType("string", "hello-tokens")).toBeNull();

    // Alias syntax bypasses static literal validation until resolution
    expect(validateDtcgValueByType("color", "{primitive.blue}")).toBeNull();
  });

  it("rejects invalid token values across types", () => {
    expect(validateDtcgValueByType("color", 12345)).not.toBeNull();
    expect(validateDtcgValueByType("color", "not-a-color")).not.toBeNull();
    expect(validateDtcgValueByType("dimension", "16lightyears")).not.toBeNull();
    expect(validateDtcgValueByType("fontFamily", [])).not.toBeNull();
    expect(validateDtcgValueByType("fontWeight", 1500)).not.toBeNull();
    expect(validateDtcgValueByType("duration", "-50ms")).not.toBeNull();
    expect(
      validateDtcgValueByType("cubicBezier", [1.5, 0, 0.5, 1])
    ).not.toBeNull();
    expect(validateDtcgValueByType("number", Number.NaN)).not.toBeNull();
  });

  it("rejects invalid compile request payloads and enforces payload size bounds", () => {
    expect(validateCompileTokensRequest(null).ok).toBe(false);
    expect(validateCompileTokensRequest([]).ok).toBe(false);

    const invalidVersion = validateCompileTokensRequest({
      ...makeValidRequest({}),
      schemaVersion: "2.0.0",
    });
    expect(invalidVersion.ok).toBe(false);

    const invalidTenant = validateCompileTokensRequest({
      ...makeValidRequest({}),
      tenantId: "../escape",
    });
    expect(invalidTenant.ok).toBe(false);

    const shortIdem = validateCompileTokensRequest({
      ...makeValidRequest({}),
      idempotencyKey: "short",
    });
    expect(shortIdem.ok).toBe(false);

    const hugeString = "a".repeat(COMPLEXITY_BOUNDS.MAX_PAYLOAD_BYTES + 1024);
    const oversized = validateCompileTokensRequest(
      makeValidRequest({
        huge: { $type: "string", $value: hugeString },
      })
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.issues.some((i) => i.code === "PAYLOAD_TOO_LARGE")).toBe(
        true
      );
    }
  });

  it("rejects prototype pollution keys (__proto__, constructor, prototype)", () => {
    const withProto = JSON.parse(
      '{"__proto__":{"$type":"color","$value":"#111111"}}'
    ) as Record<string, unknown>;
    const protoRes = validateCompileTokensRequest(makeValidRequest(withProto));
    expect(protoRes.ok).toBe(false);
    if (!protoRes.ok) {
      expect(
        protoRes.issues.some((i) => i.code === "PROTOTYPE_POLLUTION_KEY")
      ).toBe(true);
    }

    const withConstructor = validateCompileTokensRequest(
      makeValidRequest({
        nested: {
          constructor: { $type: "color", $value: "#222222" },
        },
      })
    );
    expect(withConstructor.ok).toBe(false);

    const withPrototype = validateCompileTokensRequest(
      makeValidRequest({
        nested: {
          prototype: { $type: "color", $value: "#333333" },
        },
      })
    );
    expect(withPrototype.ok).toBe(false);
  });
});

describe("Bounded-complexity DAG compiler", () => {
  it("resolves multi-hop aliases and produces deterministic topological ordering independent of input key insertion order", () => {
    const tokensOrderA: Record<string, unknown> = {
      component: {
        button: {
          bg: { $type: "color", $value: "{semantic.action.primary}" },
        },
      },
      semantic: {
        action: {
          primary: { $type: "color", $value: "{primitive.blue600}" },
        },
      },
      primitive: {
        blue600: { $type: "color", $value: "#2563eb" },
        spaceMd: { $type: "dimension", $value: "16px" },
      },
    };

    const tokensOrderB: Record<string, unknown> = {
      primitive: {
        spaceMd: { $type: "dimension", $value: "16px" },
        blue600: { $type: "color", $value: "#2563eb" },
      },
      semantic: {
        action: {
          primary: { $type: "color", $value: "{primitive.blue600}" },
        },
      },
      component: {
        button: {
          bg: { $type: "color", $value: "{semantic.action.primary}" },
        },
      },
    };

    const entriesA = extractTokenEntries(tokensOrderA);
    const dagA = buildAndValidateDag(entriesA);
    const graphA = resolveTokenGraph(entriesA, dagA, "ws");

    const entriesB = extractTokenEntries(tokensOrderB);
    const dagB = buildAndValidateDag(entriesB);
    const graphB = resolveTokenGraph(entriesB, dagB, "ws");

    expect(dagA.topologicalOrder).toEqual(dagB.topologicalOrder);
    expect(graphA.cssText).toBe(graphB.cssText);
    expect(graphA.tokenMap.get("component.button.bg")?.resolvedValue).toBe(
      "#2563eb"
    );
    expect(graphA.tokenMap.get("component.button.bg")?.aliasChain).toEqual([
      "primitive.blue600",
      "semantic.action.primary",
    ]);
    expect(dagA.maxDepth).toBe(2);
  });

  it("detects 2-node (a -> b -> a) and 3-node cycles deterministically", () => {
    const twoNodeEntries = extractTokenEntries({
      a: { $type: "color", $value: "{b}" },
      b: { $type: "color", $value: "{a}" },
    });
    expect(() => buildAndValidateDag(twoNodeEntries)).toThrow(
      DagValidationError
    );
    try {
      buildAndValidateDag(twoNodeEntries);
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe("CYCLE_DETECTED");
    }

    const threeNodeEntries = extractTokenEntries({
      x: { $type: "color", $value: "{y}" },
      y: { $type: "color", $value: "{z}" },
      z: { $type: "color", $value: "{x}" },
    });
    try {
      buildAndValidateDag(threeNodeEntries);
      expect.unreachable("Expected 3-node cycle to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe("CYCLE_DETECTED");
    }
  });

  it("throws MISSING_ALIAS_TARGET when an alias target does not exist", () => {
    const entries = extractTokenEntries({
      color: {
        broken: { $type: "color", $value: "{color.nonexistent}" },
      },
    });
    try {
      buildAndValidateDag(entries);
      expect.unreachable("Expected missing alias to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe("MISSING_ALIAS_TARGET");
    }
  });

  it("enforces maxDepth, maxNodes, and maxAliasHops complexity bounds", () => {
    const deepTokens = {
      l1: {
        l2: {
          l3: {
            l4: {
              leaf: { $type: "color", $value: "#111111" },
            },
          },
        },
      },
    };
    expect(() => extractTokenEntries(deepTokens, 2, 100)).toThrow(
      DagValidationError
    );

    const manyTokens: Record<string, unknown> = {};
    for (let i = 0; i < 6; i += 1) {
      manyTokens[`tok${String(i)}`] = { $type: "number", $value: i };
    }
    try {
      extractTokenEntries(manyTokens, 16, 4);
      expect.unreachable("Expected maxNodes bound to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe("MAX_NODES_EXCEEDED");
    }

    const hopChain: Record<string, unknown> = {
      t0: { $type: "color", $value: "#000000" },
      t1: { $type: "color", $value: "{t0}" },
      t2: { $type: "color", $value: "{t1}" },
      t3: { $type: "color", $value: "{t2}" },
      t4: { $type: "color", $value: "{t3}" },
    };
    const hopEntries = extractTokenEntries(hopChain);
    try {
      buildAndValidateDag(hopEntries, 2);
      expect.unreachable("Expected maxAliasHops bound to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe("MAX_ALIAS_HOPS_EXCEEDED");
    }
  });
});

describe("AST Tagger (contracts.ast.tagger.v1)", () => {
  it("sorts rules deterministically by priority, selector, and tag and computes SHA-256 deterministicHash", () => {
    const entries = extractTokenEntries({
      color: {
        primary: { $type: "color", $value: "#2563eb" },
        text: { $type: "color", $value: "#0f172a" },
      },
    });
    const dag = buildAndValidateDag(entries);
    const graph = resolveTokenGraph(entries, dag, "dt");

    const rules: AstTagRule[] = [
      {
        selector: "Card",
        tag: "card.b",
        priority: 1,
        tokenBindings: { color: "color.text" },
      },
      {
        selector: "Button",
        tag: "btn.primary",
        priority: 10,
        tokenBindings: { bg: "color.primary", fg: "color.text" },
      },
      {
        selector: "Card",
        tag: "card.a",
        priority: 1,
        tokenBindings: { color: "color.text" },
      },
    ];

    const taggedA = compileAstTags(rules, graph.tokenMap);
    const taggedB = compileAstTags([...rules].reverse(), graph.tokenMap);

    expect(taggedA.map((n) => n.tag)).toEqual([
      "btn.primary",
      "card.a",
      "card.b",
    ]);
    expect(taggedA).toEqual(taggedB);
    expect(taggedA[0].deterministicHash).toMatch(/^[a-f0-9]{64}$/);
    expect(taggedA[0].resolvedBindings.bg.value).toBe("#2563eb");
    expect(taggedA[0].resolvedBindings.bg.cssVar).toBe("--dt-color-primary");
  });

  it("throws MISSING_AST_TOKEN_BINDING when an AST rule references an unknown token", () => {
    const entries = extractTokenEntries({
      color: { primary: { $type: "color", $value: "#2563eb" } },
    });
    const dag = buildAndValidateDag(entries);
    const graph = resolveTokenGraph(entries, dag, "dt");

    try {
      compileAstTags(
        [
          {
            selector: "Button",
            tag: "btn.broken",
            tokenBindings: { bg: "color.missing" },
          },
        ],
        graph.tokenMap
      );
      expect.unreachable("Expected missing AST binding to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      expect((err as DagValidationError).code).toBe(
        "MISSING_AST_TOKEN_BINDING"
      );
    }
  });
});

describe("FR03 SHA-256 checksummed state machine", () => {
  it("verifies a full valid transition chain via verifyTransitionChain", () => {
    const initialContext = {
      executionId: "w3c_exec_001",
      tenantId: "tenant-alpha",
      idempotencyKey: "idem-sm-0001",
    };
    const sm = createChecksumStateMachine(initialContext);
    sm.transition("VALIDATING", { step: 1 }, "2026-12-15T00:00:01.000Z");
    sm.transition("COMPILING", { step: 2 }, "2026-12-15T00:00:02.000Z");
    sm.transition("CHECKPOINTED", { step: 3 }, "2026-12-15T00:00:03.000Z");
    sm.transition("COMPLETED", { step: 4 }, "2026-12-15T00:00:04.000Z");

    expect(sm.getStatus()).toBe("COMPLETED");
    expect(sm.getAuditChecksum()).toMatch(/^[a-f0-9]{64}$/);
    expect(verifyTransitionChain(initialContext, sm.getTransitions())).toBe(
      true
    );
    expect(sha256Hex(canonicalStringify({ b: 2, a: 1 }))).toBe(
      sha256Hex(canonicalStringify({ a: 1, b: 2 }))
    );
  });

  it("rejects illegal state transitions and detects tampered checksums", () => {
    const initialContext = {
      executionId: "w3c_exec_002",
      tenantId: "tenant-alpha",
      idempotencyKey: "idem-sm-0002",
    };
    const sm = createChecksumStateMachine(initialContext);
    expect(() => sm.transition("COMPLETED", { skip: true })).toThrow(
      /Illegal state machine transition/
    );

    sm.transition("VALIDATING", { step: 1 });
    sm.transition("COMPILING", { step: 2 });
    const transitions = sm.getTransitions();
    expect(verifyTransitionChain(initialContext, transitions)).toBe(true);

    const tampered = transitions.map((record, index) => {
      if (index === 1) {
        return { ...record, nextChecksum: "0".repeat(64) };
      }
      return record;
    });
    expect(verifyTransitionChain(initialContext, tampered)).toBe(false);
  });
});

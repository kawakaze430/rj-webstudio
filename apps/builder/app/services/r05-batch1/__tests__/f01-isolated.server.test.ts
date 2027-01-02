import { expect, it } from "vitest";
import * as domain from "../f01-w3c-tokens.server";

const sample = {
  namespace: "ui",
  tokens: {
    brand: { $type: "color", $value: "#fff" },
    action: { $type: "color", $value: "{brand}" },
  },
};

it("validates F01 input and rejects unknown versions", () => {
  const schema = domain.F01TokenPayloadSchema;
  expect(schema.safeParse(sample).success).toBe(true);
  const future = schema.safeParse({ ...sample, schemaVersion: 2 });
  expect(future.success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it("orders references and renders CSS variables", () => {
  const input = domain.F01TokenPayloadSchema.parse(sample);
  const result = domain.compileW3cTokensToCssLayer(input);
  if (!result.ok) {
    throw new Error("Expected valid aliases");
  }
  expect(result.compiled.resolutionOrder).toEqual(["brand", "action"]);
  expect(result.compiled.css).toContain("--ui-action: var(--ui-brand);");
});

it("rejects missing references and cycles", () => {
  for (const ref of ["{missing}", "{action}"]) {
    const input = domain.F01TokenPayloadSchema.parse(sample);
    input.tokens.brand.$value = ref;
    expect(domain.compileW3cTokensToCssLayer(input).ok).toBe(false);
  }
});

it("rejects empty or ambiguous CSS names and cross-type aliases", () => {
  const schema = domain.F01TokenPayloadSchema;
  const color = sample.tokens.brand;
  for (const tokens of [{}, { "brand.red": color, "brand-red": color }]) {
    expect(schema.safeParse({ ...sample, tokens }).success).toBe(false);
  }
  const input = schema.parse(sample);
  input.tokens.action.$type = "duration";
  expect(domain.compileW3cTokensToCssLayer(input).ok).toBe(false);
});

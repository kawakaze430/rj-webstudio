import { expect, it } from "vitest";
import * as domain from "../f05-component-marketplace.server";

const sample = {
  componentSlug: "button",
  semver: "1.0.0",
  variants: [{ id: "base" }, { id: "primary" }],
  dependencyEdges: [{ from: "base", to: "primary" }],
};

it("validates F05 input and rejects unknown versions", () => {
  const schema = domain.F05ComponentMarketplacePayloadSchema;
  expect(schema.safeParse(sample).success).toBe(true);
  const future = schema.safeParse({ ...sample, schemaVersion: 2 });
  expect(future.success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it("validates the variant graph", () => {
  const schema = domain.F05ComponentMarketplacePayloadSchema;
  const input = schema.parse(sample);
  expect(domain.validateVariants(input)).toMatchObject({
    acyclic: true,
    order: ["base", "primary"],
  });
  for (const to of ["base", "missing"]) {
    const dependencyEdges = [
      { from: "primary", to },
      ...sample.dependencyEdges,
    ];
    const result = schema.parse({ ...sample, dependencyEdges });
    expect(domain.validateVariants(result).acyclic).toBe(false);
  }
  const variants = [{ id: "base" }, { id: "base" }];
  const duplicate = schema.parse({ ...sample, variants });
  expect(domain.validateVariants(duplicate).acyclic).toBe(false);
});

import { expect, it } from "vitest";
import * as domain from "../f04-headless-cms.server";
import { TenantCircuitBreaker } from "../resilience-and-crypto.server";

const sample = {
  sourceName: "Blog",
  endpointUrl: "https://cms.example/graphql",
  graphqlQuery: "query { article { title } }",
  sourceDocument: '{"article":{"title":"Page"}}',
  fieldBindings: [
    {
      fieldKey: "title",
      graphqlPath: "article.title",
      targetProp: "heading",
      required: true,
    },
  ],
};

it("validates F04 input and rejects unknown versions", () => {
  const schema = domain.f04HeadlessCmsSchema;
  expect(schema.safeParse(sample).success).toBe(true);
  const future = schema.safeParse({ ...sample, schemaVersion: 2 });
  expect(future.success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it("binds a nested JSON field", async () => {
  const input = domain.f04HeadlessCmsSchema.parse(sample);
  const result = await domain.runExtractionPipeline(
    input,
    "tenant",
    new TenantCircuitBreaker()
  );
  expect(result.extractedFields[0]).toMatchObject({
    targetProp: "heading",
    extractedValue: "Page",
    strategy: "json_path_exact",
    found: true,
  });
});

it("rejects ambiguous field bindings", () => {
  const fieldBindings = [...sample.fieldBindings, ...sample.fieldBindings];
  const schema = domain.f04HeadlessCmsSchema;
  expect(schema.safeParse({ ...sample, fieldBindings }).success).toBe(false);
});

it("checks inferred fields against the actual bound path", async () => {
  const input = domain.f04HeadlessCmsSchema.parse({
    ...sample,
    sourceDocument: '{"article":{"title":"Page","author":"Other"}}',
  });
  const extract = (title: string) =>
    domain.runExtractionPipeline(
      input,
      "tenant",
      new TenantCircuitBreaker(),
      async () => ({
        valuesByFieldKey: { title },
        confidenceByFieldKey: { title: 0.8 },
      })
    );
  const verified = await extract("Page");
  expect(verified.extractedFields[0].strategy).toBe("upstream_pool");
  expect(verified.extractedFields[0].sourceSpan.excerpt).toBe("Page");
  for (const candidate of ["Other", "invented"]) {
    const fallback = await extract(candidate);
    expect(fallback.degraded).toBe(true);
    expect(fallback.extractedFields[0].extractedValue).toBe("Page");
  }
});

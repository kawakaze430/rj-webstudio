import { expect, it } from "vitest";
import * as domain from "../f02-visual-canvas.server";

const sample = {
  name: "Example",
  layoutMode: "grid",
  nodes: [{ id: "card" }],
};

it("validates F02 input and rejects unknown versions", () => {
  const schema = domain.visualCanvasPayloadSchema;
  expect(schema.safeParse(sample).success).toBe(true);
  const future = schema.safeParse({ ...sample, schemaVersion: 2 });
  expect(future.success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it("compiles grid and flexbox from the same nodes", () => {
  const schema = domain.visualCanvasPayloadSchema;
  const grid = domain.compileVisualCanvasAst(schema.parse(sample));
  expect(grid.containerDeclarations.display).toBe("grid");
  expect(grid.cssText).toContain(".r05-visual-canvas__node--card");
  const flex = schema.parse({ ...sample, layoutMode: "flexbox" });
  const ast = domain.compileVisualCanvasAst(flex);
  expect(ast.containerDeclarations.display).toBe("flex");
});

it("rejects duplicate node names and unsafe CSS selectors", () => {
  const schema = domain.visualCanvasPayloadSchema;
  for (const nodes of [[{ id: "x" }, { id: "x" }], [{ id: "a,body" }]]) {
    expect(schema.safeParse({ ...sample, nodes }).success).toBe(false);
  }
});

it("requires the client version on each update", () => {
  const schema = domain.visualCanvasPatchSchema;
  expect(schema.safeParse(sample).success).toBe(false);
  const zero = schema.safeParse({ ...sample, expectedVersion: 0 });
  expect(zero.success).toBe(false);
  const input = schema.parse({ ...sample, expectedVersion: 2 });
  expect(input.expectedVersion).toBe(2);
});

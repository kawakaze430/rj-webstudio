import { expect, it } from "vitest";
import * as domain from "../f03-edge-ssr.server";

const sample = {
  siteSlug: "demo",
  region: "east",
  lamportClock: 1,
  vectorClock: { east: 1 },
  deltas: [{ path: "/demo", op: "upsert", html: "Hello", lamport: 1 }],
};

it("validates F03 input and rejects unknown versions", () => {
  const schema = domain.edgeSsrPublishSchema;
  expect(schema.safeParse(sample).success).toBe(true);
  const future = schema.safeParse({ ...sample, schemaVersion: 2 });
  expect(future.success).toBe(false);
  expect(schema.safeParse({}).success).toBe(false);
});

it("keeps a deletion when stale edge deltas arrive", () => {
  const schema = domain.edgeSsrPublishSchema;
  const input = schema.parse(sample);
  const created = domain.reconcileEdgeSsrSnapshot(null, input);
  expect(created.routes["/demo"].html).toBe("Hello");
  const removal = schema.parse({
    ...sample,
    deltas: [{ path: "/demo", op: "delete", lamport: 2 }],
  });
  const deleted = domain.reconcileEdgeSsrSnapshot(created, removal);
  const replay = domain.reconcileEdgeSsrSnapshot(deleted, input);
  expect(replay.routes["/demo"]).toBeUndefined();
  expect(replay.tombstones["/demo"].lamport).toBe(2);
});

it("requires a local publishing path", () => {
  const schema = domain.edgeSsrDeltaSchema;
  for (const path of ["//remote", "../file", "/../file"]) {
    expect(schema.safeParse({ path }).success).toBe(false);
  }
});

it("revalidates content without overwriting or resurrecting a page", () => {
  const schema = domain.edgeSsrPublishSchema;
  const merge = domain.reconcileEdgeSsrSnapshot;
  const initial = merge(null, schema.parse(sample));
  const refresh = schema.parse({
    ...sample,
    deltas: [{ path: "/demo", op: "revalidate", ttlSeconds: 30, lamport: 4 }],
  });
  const next = merge(initial, refresh);
  expect(next.routes["/demo"]).toMatchObject({
    html: "Hello",
    contentHash: initial.routes["/demo"].contentHash,
    ttlSeconds: 30,
  });
  const removal = schema.parse({
    ...sample,
    deltas: [{ path: "/demo", op: "delete", lamport: 3 }],
  });
  const deleted = merge(initial, removal);
  const refreshed = merge(deleted, refresh);
  expect(refreshed.routes["/demo"]).toBeUndefined();
  expect(refreshed.tombstones["/demo"].lamport).toBe(3);
});

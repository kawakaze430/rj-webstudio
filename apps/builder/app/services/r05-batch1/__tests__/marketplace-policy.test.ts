import { generateKeyPairSync, sign } from "node:crypto";
import { expect, it } from "vitest";
import {
  evaluateMarketplaceRules,
  verifyPublisher,
} from "../marketplace-policy.server";

it("enforces targeted allow lists and deny precedence", () => {
  const variants = [{ id: "card", status: "published" }];
  const rule = {
    id: "release",
    effect: "allow" as const,
    condition: "status == published",
  };
  const check = evaluateMarketplaceRules;
  expect(check(variants, [rule]).allowed).toBe(true);
  expect(check([{ id: "card" }], [rule]).allowed).toBe(false);
  const deny = { ...rule, id: "stop", effect: "deny" as const };
  expect(check(variants, [rule, deny]).allowed).toBe(false);
  expect(check(variants, [deny, rule]).allowed).toBe(false);
  const unknown = { ...rule, targetVariantId: "missing" };
  expect(check(variants, [unknown]).allowed).toBe(false);
  expect(check(variants, [{ ...rule, condition: "*" }]).allowed).toBe(false);
});

it("requires the pinned issuer and the exact artifact digest", () => {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const digest = "ab".repeat(32);
  const signature = sign(null, Buffer.from(digest, "hex"), privateKey);
  const encoded = signature.toString("base64");
  expect(verifyPublisher(digest, encoded, pem)).toBe(true);
  expect(verifyPublisher(digest, null, pem)).toBe(false);
  expect(verifyPublisher(digest, encoded, undefined)).toBe(false);
  expect(verifyPublisher("cd".repeat(32), encoded, pem)).toBe(false);
});

import { createPublicKey, verify } from "node:crypto";

type Rule = {
  id: string;
  effect: "allow" | "deny" | "warn";
  condition: string;
  targetVariantId?: string;
};

type Variant = { id: string; status?: string };

export const evaluateMarketplaceRules = (
  variants: readonly Variant[],
  rules: readonly Rule[]
) => {
  const ids = new Set(variants.map((variant) => variant.id));
  const seen = new Set<string>();
  const warnings: string[] = [];
  const allowed = new Set<string>();
  const restricted = new Set<string>();
  for (const rule of rules) {
    const target = rule.targetVariantId;
    if (seen.has(rule.id) || (target && !ids.has(target))) {
      return { allowed: false, warnings };
    }
    seen.add(rule.id);
    const match = /^status\s*(==|!=)\s*(draft|published|deprecated)$/.exec(
      rule.condition
    );
    if (!match) {
      return { allowed: false, warnings };
    }
    for (const variant of variants) {
      if (target && variant.id !== target) {
        continue;
      }
      if (rule.effect === "allow") {
        restricted.add(variant.id);
      }
      const equal = (variant.status ?? "draft") === match[2];
      if (equal !== (match[1] === "==")) {
        continue;
      }
      if (rule.effect === "deny") {
        return { allowed: false, warnings };
      }
      if (rule.effect === "warn") {
        warnings.push(rule.id);
        break;
      }
      allowed.add(variant.id);
    }
  }
  return {
    allowed: [...restricted].every((id) => allowed.has(id)),
    warnings,
  };
};

// The publisher signs the raw SHA-256 digest of the canonical artifact.
// The trust anchor comes from the deployment, never the submitted component.
export const verifyPublisher = (
  digest: string,
  signature: string | null,
  publicKey: string | undefined
) => {
  if (!publicKey && signature === null) {
    return true;
  }
  if (!publicKey || !signature || !/^[a-f0-9]{64}$/.test(digest)) {
    return false;
  }
  try {
    const key = createPublicKey(publicKey);
    const bytes = Buffer.from(signature, "base64");
    return (
      key.asymmetricKeyType === "ed25519" &&
      bytes.length === 64 &&
      bytes.toString("base64") === signature &&
      verify(null, Buffer.from(digest, "hex"), key, bytes)
    );
  } catch {
    return false;
  }
};

import { describe, expect, it } from "vitest";
import {
  validateDiff,
  validatePrBody,
  validateTestReport,
} from "./verify-pr-evidence.mjs";

const VALID_PR_BODY = `
## Acceptance Evidence
| Feature | Layer 1 (Prisma/SQL) | Layer 2 (Domain/Crypto) | Layer 3 (Auth/Routes) | Layer 4 (UI/Tests) |
| --- | --- | --- | --- | --- |
| R05-F01 | Passed | Passed | Passed | Passed |

## Negative-Case / Before-Fix Proof
Verified 401 on spoofed x-actor-roles header, 403 on cross-tenant access, and 409 on stale optimistic version write.

## Verification Commands & Results
- \`vitest run --reporter=json\`: 100% passed (0 failed, 0 skipped)

## Checklist
- [x] Prisma schema & SQL migration added
- [x] Real WebCrypto / node:crypto used
- [x] Server-side fail-closed auth guard wired
- [x] Part of #1 (R05-F01) referenced without Closes/Fixes
`;

describe("verify-pr-evidence fail-closed gate", () => {
  it("accepts a complete PR body referencing Part of #1", () => {
    expect(validatePrBody(VALID_PR_BODY)).toEqual([]);
  });

  it("rejects Closes #1 and Fixes #2 on master tracker issues", () => {
    const withClose = `${VALID_PR_BODY}\nCloses #1`;
    const errors = validatePrBody(withClose);
    expect(errors.some((e) => e.includes("auto-close"))).toBe(true);

    const withFix = `${VALID_PR_BODY}\nFixes #2`;
    expect(validatePrBody(withFix).some((e) => e.includes("auto-close"))).toBe(
      true
    );
  });

  it("rejects unchecked checklist items and missing negative proof", () => {
    const unchecked = VALID_PR_BODY.replace(
      "- [x] Prisma schema",
      "- [ ] Prisma schema"
    );
    expect(validatePrBody(unchecked).some((e) => e.includes("unchecked"))).toBe(
      true
    );

    const missingProof = VALID_PR_BODY.replace(
      "Verified 401 on spoofed x-actor-roles header, 403 on cross-tenant access, and 409 on stale optimistic version write.",
      "N/A"
    );
    expect(
      validatePrBody(missingProof).some((e) => e.includes("Negative-Case"))
    ).toBe(true);
  });

  it("rejects skipped tests, continue-on-error, spoofed role headers, and FNV-1a hashes in diffs", () => {
    const badDiff = [
      "+++ b/apps/builder/app/routes/api.v2.demo.ts",
      '+const roles = request.headers.get("x-actor-roles");',
      "+const fnv1a = 2166136261;",
      "+++ b/.github/workflows/ci.yml",
      "+    continue-on-error: true",
      "+++ b/core/demo/__tests__/demo.test.ts",
      '+it.skip("broken test", () => {});',
    ].join("\n");
    const errors = validateDiff(badDiff);
    expect(errors.length).toBeGreaterThanOrEqual(4);
    expect(errors.some((e) => e.includes("spoofable-identity-header"))).toBe(
      true
    );
    expect(errors.some((e) => e.includes("non-cryptographic-hash"))).toBe(true);
    expect(errors.some((e) => e.includes("continue-on-error-true"))).toBe(true);
    expect(errors.some((e) => e.includes("skipped-or-focused-test"))).toBe(
      true
    );
  });

  it("accepts clean Vitest JSON report and rejects empty, failing, or skipped reports", () => {
    expect(
      validateTestReport({
        success: true,
        numTotalTests: 12,
        numPassedTests: 12,
        numFailedTests: 0,
        numPendingTests: 0,
        numTodoTests: 0,
      })
    ).toEqual([]);

    expect(
      validateTestReport({
        success: true,
        numTotalTests: 0,
        numPassedTests: 0,
        numFailedTests: 0,
        numPendingTests: 0,
      }).length
    ).toBeGreaterThan(0);

    expect(
      validateTestReport({
        success: false,
        numTotalTests: 5,
        numPassedTests: 4,
        numFailedTests: 1,
        numPendingTests: 0,
      }).length
    ).toBeGreaterThan(0);

    expect(
      validateTestReport({
        success: true,
        numTotalTests: 5,
        numPassedTests: 4,
        numFailedTests: 0,
        numPendingTests: 1,
      }).length
    ).toBeGreaterThan(0);
  });
});

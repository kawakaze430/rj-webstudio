#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const REQUIRED_SECTIONS = [
  "## Acceptance Evidence",
  "## Negative-Case / Before-Fix Proof",
  "## Verification Commands & Results",
  "## Checklist",
];

const MASTER_TRACKER_AUTOCLOSE_RE =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(?:1|2)\b/i;

const FORBIDDEN_DIFF_PATTERNS = [
  {
    name: "skipped-or-focused-test",
    regex: /\b(?:it|test|describe)\.(?:skip|only)\s*\(/,
    message: "Added line contains skipped or focused test (.skip / .only).",
  },
  {
    name: "continue-on-error-true",
    regex: /continue-on-error\s*:\s*true\b/i,
    message: "Workflow diff enables continue-on-error: true.",
  },
  {
    name: "unresolved-todo-fixme",
    regex: /\b(?:TODO|FIXME)\b/,
    message: "Added source line contains unresolved TODO/FIXME.",
  },
  {
    name: "spoofable-identity-header",
    regex:
      /headers\.get\(\s*["'`](?:x-actor-roles|x-actor-permissions)["'`]\s*\)/i,
    message: "API handler reads spoofable raw role/permission header directly.",
  },
  {
    name: "non-cryptographic-hash",
    regex:
      /\b(?:fnv1a|2166136261|0x811c9dc5|createHash\(\s*["'`]md5["'`]\s*\))/i,
    message:
      "Non-cryptographic placeholder hash (FNV-1a or MD5) detected in added code.",
  },
];

const parseArgs = (argv) => {
  const args = { prBody: null, diff: null, testReport: null };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--pr-body" && argv[i + 1]) {
      args.prBody = argv[i + 1];
      i += 1;
    } else if (token === "--diff" && argv[i + 1]) {
      args.diff = argv[i + 1];
      i += 1;
    } else if (token === "--test-report" && argv[i + 1]) {
      args.testReport = argv[i + 1];
      i += 1;
    }
  }
  return args;
};

export const validatePrBody = (content) => {
  const errors = [];
  if (!content || content.trim().length === 0) {
    return ["PR body is empty."];
  }
  for (const section of REQUIRED_SECTIONS) {
    if (!content.includes(section)) {
      errors.push(`Missing required PR template section: ${section}`);
    }
  }
  if (MASTER_TRACKER_AUTOCLOSE_RE.test(content)) {
    errors.push(
      "PR body contains forbidden auto-close keyword (Closes/Fixes/Resolves) targeting master tracker #1 or #2. Use 'Part of #1' or 'Part of #2' instead."
    );
  }
  const uncheckedMatches = content.match(/^\s*-\s*\[\s\]\s+.+$/gm) ?? [];
  if (uncheckedMatches.length > 0) {
    errors.push(
      `PR checklist has ${uncheckedMatches.length} unchecked item(s). Complete all checklist items or keep PR in Draft.`
    );
  }
  const checkedMatches = content.match(/^\s*-\s*\[[xX]\]\s+.+$/gm) ?? [];
  if (checkedMatches.length < 4) {
    errors.push(
      `PR checklist must contain at least 4 checked items (found ${checkedMatches.length}).`
    );
  }
  const negSectionIdx = content.indexOf("## Negative-Case / Before-Fix Proof");
  if (negSectionIdx >= 0) {
    const rest = content.slice(
      negSectionIdx + "## Negative-Case / Before-Fix Proof".length
    );
    const nextHeading = rest.search(/\n##\s+/);
    const body = (nextHeading >= 0 ? rest.slice(0, nextHeading) : rest).trim();
    if (body.length < 20) {
      errors.push(
        "Negative-Case / Before-Fix Proof section must document concrete negative test or failure reproduction evidence."
      );
    }
  }
  return errors;
};

export const validateDiff = (diffContent) => {
  const errors = [];
  if (typeof diffContent !== "string") {
    return ["Diff content is missing."];
  }
  let currentFile = "";
  const lines = diffContent.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.startsWith("+++ b/")) {
      currentFile = line.slice(6).trim();
      continue;
    }
    if (!line.startsWith("+") || line.startsWith("+++")) {
      continue;
    }
    const added = line.slice(1);
    if (currentFile.endsWith(".md")) {
      continue;
    }
    const isValidatorSelf =
      currentFile.endsWith("verify-pr-evidence.mjs") ||
      currentFile.endsWith("verify-pr-evidence.test.ts") ||
      currentFile.endsWith("incidents.md") ||
      currentFile.endsWith("verification.md") ||
      currentFile.endsWith("AGENTS.md");
    if (isValidatorSelf) {
      continue;
    }
    for (const rule of FORBIDDEN_DIFF_PATTERNS) {
      if (rule.name === "spoofable-identity-header") {
        const isTestFile = /\.test\.tsx?$/.test(currentFile);
        if (isTestFile) {
          continue;
        }
      }
      if (rule.regex.test(added)) {
        errors.push(
          `${currentFile || "diff"}:${i + 1} [${rule.name}] ${rule.message}`
        );
      }
    }
  }
  return errors;
};

export const validateTestReport = (reportRaw) => {
  const errors = [];
  let parsed;
  try {
    parsed = typeof reportRaw === "string" ? JSON.parse(reportRaw) : reportRaw;
  } catch (err) {
    return [
      `Invalid JSON test report: ${err instanceof Error ? err.message : String(err)}`,
    ];
  }
  if (!parsed || typeof parsed !== "object") {
    return ["Test report must be a JSON object."];
  }

  const numTotalTests = Number(parsed.numTotalTests ?? 0);
  const numPassedTests = Number(parsed.numPassedTests ?? 0);
  const numFailedTests = Number(parsed.numFailedTests ?? 0);
  const numPendingTests = Number(parsed.numPendingTests ?? 0);
  const numTodoTests = Number(parsed.numTodoTests ?? 0);
  const success = parsed.success;

  if (!Number.isFinite(numTotalTests) || numTotalTests <= 0) {
    errors.push(
      `Test report must record > 0 total tests (found ${numTotalTests}).`
    );
  }
  if (numFailedTests > 0 || success === false) {
    errors.push(
      `Test report contains failing tests (numFailedTests=${numFailedTests}, success=${String(success)}).`
    );
  }
  if (numPendingTests > 0 || numTodoTests > 0) {
    errors.push(
      `Test report contains skipped/pending/todo tests (pending=${numPendingTests}, todo=${numTodoTests}).`
    );
  }
  if (numTotalTests > 0 && numPassedTests !== numTotalTests) {
    errors.push(
      `Not all tests passed (passed=${numPassedTests}, total=${numTotalTests}).`
    );
  }
  return errors;
};

export const runCli = (argv) => {
  const args = parseArgs(argv);
  if (!args.prBody && !args.diff && !args.testReport) {
    return {
      ok: false,
      errors: [
        "At least one of --pr-body <file>, --diff <file>, or --test-report <file> is required.",
      ],
    };
  }
  const errors = [];
  if (args.prBody) {
    const content = readFileSync(resolve(args.prBody), "utf8");
    errors.push(...validatePrBody(content));
  }
  if (args.diff) {
    const content = readFileSync(resolve(args.diff), "utf8");
    errors.push(...validateDiff(content));
  }
  if (args.testReport) {
    const content = readFileSync(resolve(args.testReport), "utf8");
    errors.push(...validateTestReport(content));
  }
  return { ok: errors.length === 0, errors };
};

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] &&
  resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const result = runCli(process.argv.slice(2));
  if (!result.ok) {
    for (const err of result.errors) {
      process.stderr.write(`FAIL: ${err}\n`);
    }
    process.exit(1);
  }
  process.stdout.write(
    "PASSED: PR evidence, diff, and test report verification succeeded.\n"
  );
}

#!/usr/bin/env bash
# Idempotently applies ci/main-rules.json to the `main` branch of
# kawakaze430/rj-webstudio using the host machine's authenticated `gh` session.
# Never reads or stores raw GitHub tokens in the repository.

set -euo pipefail

REPO="${REPO:-kawakaze430/rj-webstudio}"
BRANCH="${BRANCH:-main}"
RULESET_NAME="${RULESET_NAME:-Protect main}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RULES_FILE="${RULES_FILE:-${SCRIPT_DIR}/main-rules.json}"

if ! command -v gh >/dev/null 2>&1; then
  echo "Error: GitHub CLI (gh) is required. Install it and authenticate with 'gh auth login'." >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "Error: GitHub CLI is not authenticated on this host. Run 'gh auth login' first." >&2
  exit 1
fi

if [[ ! -f "${RULES_FILE}" ]]; then
  echo "Error: Ruleset payload not found at ${RULES_FILE}" >&2
  exit 1
fi

echo "Checking existing branch rulesets on ${REPO} for '${RULESET_NAME}' (target: ${BRANCH})..."

EXISTING_ID="$(
  gh api \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "/repos/${REPO}/rulesets" \
    --jq ".[] | select(.name == \"${RULESET_NAME}\" and .target == \"branch\") | .id" \
    | head -n 1
)"

if [[ -n "${EXISTING_ID}" ]]; then
  echo "Updating existing ruleset #${EXISTING_ID} ('${RULESET_NAME}') on ${REPO}..."
  APPLIED_ID="$(
    gh api \
      --method PUT \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "/repos/${REPO}/rulesets/${EXISTING_ID}" \
      --input "${RULES_FILE}" \
      --jq '.id'
  )"
else
  echo "Creating new ruleset '${RULESET_NAME}' on ${REPO}..."
  APPLIED_ID="$(
    gh api \
      --method POST \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      "/repos/${REPO}/rulesets" \
      --input "${RULES_FILE}" \
      --jq '.id'
  )"
fi

echo "Ruleset #${APPLIED_ID} ('${RULESET_NAME}') is active for branch '${BRANCH}' on ${REPO}."
echo "Verifying applied ruleset configuration:"

gh api \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "/repos/${REPO}/rulesets/${APPLIED_ID}" \
  --jq '{id, name, target, enforcement, include: .conditions.ref_name.include, rules: [.rules[].type]}'

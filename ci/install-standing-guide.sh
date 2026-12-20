#!/usr/bin/env bash
# Idempotently creates or updates and pins the standing engineering guide issue
# on kawakaze430/rj-webstudio using the host machine's authenticated `gh` session.
# Never reads or stores raw GitHub tokens in the repository.

set -euo pipefail

REPO="${REPO:-kawakaze430/rj-webstudio}"
ISSUE_TITLE="${ISSUE_TITLE:-Standing Engineering & Governance Guide}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BODY_FILE="${BODY_FILE:-${SCRIPT_DIR}/standing-guide-issue.md}"

if ! command -v gh >/dev/null 2>&1; then
  echo "Error: GitHub CLI (gh) is required. Install it and authenticate with 'gh auth login'." >&2
  exit 1
fi

if ! gh auth status >/dev/null 2>&1; then
  echo "Error: GitHub CLI is not authenticated on this host. Run 'gh auth login' first." >&2
  exit 1
fi

if [[ ! -f "${BODY_FILE}" ]]; then
  echo "Error: Standing guide body not found at ${BODY_FILE}" >&2
  exit 1
fi

echo "Looking for existing open issue '${ISSUE_TITLE}' on ${REPO}..."

EXISTING_NUMBER="$(
  gh issue list \
    --repo "${REPO}" \
    --state open \
    --search "\"${ISSUE_TITLE}\" in:title" \
    --limit 20 \
    --json number,title \
    --jq ".[] | select(.title == \"${ISSUE_TITLE}\") | .number" \
    | head -n 1
)"

if [[ -n "${EXISTING_NUMBER}" ]]; then
  echo "Updating existing issue #${EXISTING_NUMBER} on ${REPO}..."
  gh issue edit "${EXISTING_NUMBER}" \
    --repo "${REPO}" \
    --title "${ISSUE_TITLE}" \
    --body-file "${BODY_FILE}" >/dev/null
  ISSUE_NUMBER="${EXISTING_NUMBER}"
else
  echo "Creating standing engineering guide issue on ${REPO}..."
  ISSUE_URL="$(
    gh issue create \
      --repo "${REPO}" \
      --title "${ISSUE_TITLE}" \
      --body-file "${BODY_FILE}"
  )"
  ISSUE_NUMBER="${ISSUE_URL##*/}"
fi

echo "Pinning issue #${ISSUE_NUMBER} on ${REPO}..."
gh issue pin "${ISSUE_NUMBER}" --repo "${REPO}"

echo "Standing engineering guide is live and pinned: https://github.com/${REPO}/issues/${ISSUE_NUMBER}"

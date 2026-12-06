#!/usr/bin/env bash
# Trigger the GitHub Actions catch-up workflow from an external scheduler.
# Requires a fine-grained PAT with "Actions: write" on the repository.
set -euo pipefail

: "${GITHUB_TOKEN:?Set GITHUB_TOKEN to a fine-grained PAT with Actions: write}"
REPO="${GITHUB_REPO:-Crazy-Chicken/tg_secretary_bot}"
WORKFLOW="${GITHUB_WORKFLOW:-catchup.yml}"
REF="${GITHUB_REF:-main}"

curl -fsS -X POST \
  "https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches" \
  -H "Authorization: Bearer ${GITHUB_TOKEN}" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  -H "Content-Type: application/json" \
  --data "{\"ref\":\"${REF}\"}"

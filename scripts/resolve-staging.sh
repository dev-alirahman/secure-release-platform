#!/usr/bin/env bash
set -euo pipefail

if [[ ! "$STAGING_RUN_ID" =~ ^[1-9][0-9]*$ ]]; then
  printf 'Provide a successful CI run ID.\n' >&2
  exit 1
fi

mkdir -p evidence
gh api "repos/$GITHUB_REPOSITORY/actions/runs/$STAGING_RUN_ID" \
  --jq '{id, path, event, conclusion, head_branch, head_sha, head_repository: .head_repository.full_name}' \
  > evidence/staging-run.json
gh run download "$STAGING_RUN_ID" --repo "$GITHUB_REPOSITORY" --name staged-release --dir evidence/handoff
REQUESTED_DIGEST=$(node scripts/evidence.mjs staging-handoff)
export REQUESTED_DIGEST
PREFLIGHT_ONLY=true bash scripts/prepare-promotion.sh
printf 'digest=%s\n' "$REQUESTED_DIGEST" >> "$GITHUB_OUTPUT"
printf '### Verified candidate\n\n`%s` from [staging run %s](%s/%s/actions/runs/%s).\n' \
  "$REQUESTED_DIGEST" "$STAGING_RUN_ID" "$GITHUB_SERVER_URL" "$GITHUB_REPOSITORY" "$STAGING_RUN_ID" >> "$GITHUB_STEP_SUMMARY"

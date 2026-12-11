#!/usr/bin/env bash
set -euo pipefail

mkdir -p evidence
if [[ ! "$REQUESTED_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  printf 'The staging handoff must identify an immutable sha256 digest.\n' >&2
  exit 1
fi

image_repo="ghcr.io/$(printf '%s' "$GITHUB_REPOSITORY" | tr '[:upper:]' '[:lower:]')"
export PROMOTE_IMAGE="$image_repo@$REQUESTED_DIGEST"
export PROMOTION_RUN_URL="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

config=$(mktemp -d)
export DOCKER_CONFIG="$config"
printf 'DOCKER_CONFIG=%s\n' "$config" >> "$GITHUB_ENV"
printf '%s' "$GH_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin

if [[ "${PREFLIGHT_ONLY:-false}" != true ]]; then
  node scripts/evidence.mjs environment-approval
fi

identity="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/.github/workflows/ci.yml@refs/heads/main"
trust=(--certificate-identity "$identity" --certificate-oidc-issuer https://token.actions.githubusercontent.com)
cosign verify "${trust[@]}" "$PROMOTE_IMAGE" > evidence/verified-signature.json
for evidence_type in sbom scan staging; do
  cosign verify-attestation "${trust[@]}" --type "$(node scripts/evidence.mjs type "$evidence_type")" \
    "$PROMOTE_IMAGE" > "evidence/verified-$evidence_type.json"
done
node scripts/evidence.mjs verify-release > evidence/verified-release.json
revision=$(jq -er '.revision' evidence/verified-release.json)
gh attestation verify "oci://$PROMOTE_IMAGE" \
  --repo "$GITHUB_REPOSITORY" \
  --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/ci.yml" \
  --source-ref refs/heads/main --source-digest "$revision" --deny-self-hosted-runners \
  --format json > evidence/verified-provenance.json

if [[ "${PREFLIGHT_ONLY:-false}" == true ]]; then
  diff <(jq -S . evidence/handoff/deployed-release.json) <(jq -S . evidence/verified-release.json)
  exit 0
fi

node scripts/evidence.mjs promotion > evidence/promotion-predicate.json

node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const release = JSON.parse(readFileSync("evidence/verified-release.json"));
  console.log("RELEASE_IMAGE=" + release.image);
  console.log("RELEASE_REVISION=" + release.revision);
  console.log("RELEASE_RUN_URL=" + release.run_url);
' >> "$GITHUB_ENV"

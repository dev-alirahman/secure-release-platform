#!/usr/bin/env bash
set -euo pipefail

publish() {
  local tag="$1" log digest attempt
  log=$(mktemp) || return 1
  for attempt in 1 2 3; do
    if docker push "$tag" | tee "$log" >&2; then break; fi
    printf 'Registry push attempt %s failed for %s.\n' "$attempt" "$tag" >&2
    if [[ "$attempt" == 3 ]]; then
      rm -f "$log"
      return 1
    fi
    sleep "$((attempt * 5))"
  done
  digest=$(sed -nE 's/.*digest: (sha256:[a-f0-9]{64}).*/\1/p' "$log" | tail -n 1)
  rm -f "$log"
  if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    printf 'Registry did not return a manifest digest for %s.\n' "$tag" >&2
    return 1
  fi
  printf '%s@%s' "$IMAGE_REPO" "$digest"
}

if [[ "$1" == candidate ]]; then
  config=$(mktemp -d)
  printf 'DOCKER_CONFIG=%s\n' "$config" >> "$GITHUB_ENV"
  export DOCKER_CONFIG="$config"
  printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
  unset GHCR_TOKEN
  candidate=$(publish "$IMAGE_TAG")
  printf 'digest_ref=%s\n' "$candidate" >> "$GITHUB_OUTPUT"
  printf 'digest=%s\n' "${candidate##*@}" >> "$GITHUB_OUTPUT"
  exit 0
fi

[[ "$1" == evidence ]]
approved="$RELEASE_IMAGE"
identity="$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF"

node scripts/evidence.mjs scan > evidence/scan-predicate.json
cosign sign --yes "$approved"
cosign attest --yes --type cyclonedx --predicate evidence/sbom.cdx.json "$approved"
cosign attest --yes --type "$(node scripts/evidence.mjs type scan)" --predicate evidence/scan-predicate.json "$approved"
cosign verify --certificate-identity "$identity" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "$approved" > evidence/signature-verification.json

# An additional image label creates a different manifest digest for the rejection test.
unsigned_tag="$IMAGE_REPO:unsigned-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
printf 'FROM %s\nLABEL dev.release-evidence.fixture=unsigned\n' "$IMAGE_TAG" |
  docker build --tag "$unsigned_tag" --file - .
unsigned=$(publish "$unsigned_tag")
[[ "$approved" != "$unsigned" ]]

signed_only_tag="$IMAGE_REPO:signed-only-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
printf 'FROM %s\nLABEL dev.release-evidence.fixture=signed-only\n' "$IMAGE_TAG" |
  docker build --tag "$signed_only_tag" --file - .
signed_only=$(publish "$signed_only_tag")
[[ "$approved" != "$signed_only" && "$unsigned" != "$signed_only" ]]
cosign sign --yes "$signed_only"
cosign verify --certificate-identity "$identity" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "$signed_only" > evidence/signed-only-verification.json

printf 'unsigned=%s\nsigned_only=%s\n' "$unsigned" "$signed_only" >> "$GITHUB_OUTPUT"

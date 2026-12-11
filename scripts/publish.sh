#!/usr/bin/env bash
set -euo pipefail

publish() {
  local tag="$1" log digest
  log=$(mktemp) || return 1
  if ! docker push "$tag" | tee "$log" >&2; then
    rm -f "$log"
    return 1
  fi
  digest=$(sed -nE 's/.*digest: (sha256:[a-f0-9]{64}).*/\1/p' "$log" | tail -n 1)
  rm -f "$log"
  if [[ ! "$digest" =~ ^sha256:[a-f0-9]{64}$ ]]; then
    printf 'Registry did not return a manifest digest for %s.\n' "$tag" >&2
    return 1
  fi
  printf '%s@%s' "$IMAGE_REPO" "$digest"
}

config=$(mktemp -d)
printf 'DOCKER_CONFIG=%s\n' "$config" >> "$GITHUB_ENV"
export DOCKER_CONFIG="$config"
printf '%s' "$GHCR_TOKEN" | docker login ghcr.io --username "$GITHUB_ACTOR" --password-stdin
unset GHCR_TOKEN

approved=$(publish "$IMAGE_TAG")
identity="$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF"

cosign sign --yes "$approved"
cosign verify --certificate-identity "$identity" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  "$approved" > evidence/signature-verification.json

# An additional image label creates a different manifest digest for the rejection test.
unsigned_tag="$IMAGE_REPO:unsigned-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
printf 'FROM %s\nLABEL dev.release-evidence.fixture=unsigned\n' "$IMAGE_TAG" |
  docker build --tag "$unsigned_tag" --file - .
unsigned=$(publish "$unsigned_tag")
[[ "$approved" != "$unsigned" ]]

printf 'approved=%s\nunsigned=%s\n' "$approved" "$unsigned" >> "$GITHUB_OUTPUT"

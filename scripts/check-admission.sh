#!/usr/bin/env bash
set -euo pipefail

context=kind-release-evidence
kubectl() { command kubectl --context "$context" "$@"; }

mode="${1:-staging}"
case "$mode" in
  staging) deployment_namespace=release-evidence ;;
  promotion) deployment_namespace=release-evidence-production ;;
  *) printf 'Choose staging or promotion.\n' >&2; exit 1 ;;
esac

diagnostics() {
  kubectl -n "$deployment_namespace" get events --sort-by=.lastTimestamp > evidence/kubernetes-events.txt 2>&1 || true
  kubectl get imagevalidatingpolicies -o yaml > evidence/policy-status.yaml 2>&1 || true
  kubectl get validatingwebhookconfigurations -o yaml > evidence/admission-registration.yaml 2>&1 || true
}
trap diagnostics EXIT

helm repo add kyverno https://kyverno.github.io/kyverno/
helm upgrade --install kyverno kyverno/kyverno --version 3.9.2 \
  --kube-context "$context" --namespace kyverno --create-namespace --wait --timeout 8m

registry_secret() {
  kubectl -n "$1" create secret generic release-registry \
    --type=kubernetes.io/dockerconfigjson \
    --from-file=".dockerconfigjson=$DOCKER_CONFIG/config.json"
}

registry_secret kyverno
create_policy() {
  local namespace="$1" signer="$2" promotion_signer="${3:-}"
  local manifest="evidence/$namespace-policy.json" log="evidence/$namespace-policy-apply.log" attempt
  kubectl create namespace "$namespace"
  registry_secret "$namespace"
  node scripts/kubernetes.mjs policy "$namespace" "$signer" "$promotion_signer" > "$manifest"
  for ((attempt = 1; attempt <= 12; attempt++)); do
    if kubectl apply -f "$manifest" > "$log" 2>&1; then
      cat "$log"
      return 0
    fi
    cat "$log" >&2
    # Helm's readiness can precede endpoint propagation for Kyverno's policy webhook.
    if ! grep -Fq 'failed calling webhook "validate-policy.kyverno.svc"' "$log" ||
       ! grep -Eq 'connection refused|no endpoints available|context deadline exceeded' "$log"; then
      return 1
    fi
    sleep 3
  done
  return 1
}
approved_signer="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/.github/workflows/ci.yml@refs/heads/main"
if [[ "$mode" == staging ]]; then
  create_policy release-evidence "$approved_signer"
  create_policy release-evidence-other-signer \
    "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/.github/workflows/alternative.yml@refs/heads/main"
else
  create_policy "$deployment_namespace" "$approved_signer" "$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF"
fi
kubectl wait --for='jsonpath={.status.conditionStatus.ready}'=true \
  imagevalidatingpolicies --all --timeout=90s

expect_rejection() {
  local namespace="$1" image="$2" name="$3" reason="$4" policy="release-signer-$1"
  node scripts/kubernetes.mjs pod "$namespace" "$image" "$name" > "evidence/$name-pod.json"
  for ((attempt = 1; attempt <= 8; attempt++)); do
    if kubectl create --dry-run=server -f "evidence/$name-pod.json" > "evidence/$name.txt" 2>&1; then
      sleep 3
      continue
    fi
    if grep -Fq 'denied the request:' "evidence/$name.txt" &&
       grep -Fq "Policy $policy failed:" "evidence/$name.txt" &&
       grep -Fq "$reason" "evidence/$name.txt"; then
      printf '%s rejected by %s\n' "$name" "$policy"
      cat "evidence/$name.txt"
      return 0
    fi
    cat "evidence/$name.txt" >&2
    return 1
  done
  printf 'Expected %s to reject %s after webhook registration.\n' "$policy" "$name" >&2
  return 1
}

if [[ "$mode" == staging ]]; then
  expect_rejection release-evidence "$UNSIGNED_IMAGE" unsigned-image 'requires the approved workflow signature'
  expect_rejection release-evidence-other-signer "$RELEASE_IMAGE" unapproved-signer 'requires the approved workflow signature'
  expect_rejection release-evidence "$SIGNED_ONLY_IMAGE" missing-release-evidence 'requires a signed CycloneDX SBOM'
else
  promotion_type=$(node scripts/evidence.mjs type promotion)
  if cosign verify-attestation --certificate-identity "$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF" \
      --certificate-oidc-issuer https://token.actions.githubusercontent.com --type "$promotion_type" \
      "$RELEASE_IMAGE" > evidence/existing-promotion.json 2> evidence/promotion-lookup.log; then
    node scripts/evidence.mjs existing-promotion
    printf 'Reusing a verified promotion for %s.\n' "$RELEASE_IMAGE"
  else
    expect_rejection "$deployment_namespace" "$RELEASE_IMAGE" missing-promotion 'requires an approved promotion attestation'
    cosign attest --yes --type "$promotion_type" --predicate evidence/promotion-predicate.json "$RELEASE_IMAGE"
  fi
fi

node scripts/kubernetes.mjs pod "$deployment_namespace" "$RELEASE_IMAGE" > evidence/approved-pod.json
kubectl create -f evidence/approved-pod.json
kubectl -n "$deployment_namespace" wait --for=condition=Ready pod/release-evidence --timeout=120s
kubectl get --raw "/api/v1/namespaces/$deployment_namespace/pods/release-evidence:8080/proxy/v1/release" \
  > evidence/deployed-release.json
node --input-type=module -e '
  import { deepStrictEqual } from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { readRelease } from "./src/app.mjs";
  deepStrictEqual(JSON.parse(readFileSync("evidence/deployed-release.json")), readRelease(process.env));
'
printf 'Approved image is running and reports the tested release digest.\n'

if [[ "$mode" == staging ]]; then
  node scripts/evidence.mjs staging > evidence/staging-predicate.json
  cosign attest --yes --type "$(node scripts/evidence.mjs type staging)" \
    --predicate evidence/staging-predicate.json "$RELEASE_IMAGE"
  printf 'Staging verified %s. Use this digest for promotion.\n' "$RELEASE_IMAGE"
fi

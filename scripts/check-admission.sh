#!/usr/bin/env bash
set -euo pipefail

context=kind-release-evidence
kubectl() { command kubectl --context "$context" "$@"; }

diagnostics() {
  kubectl -n release-evidence get events --sort-by=.lastTimestamp > evidence/kubernetes-events.txt 2>&1 || true
  kubectl get namespacedimagevalidatingpolicies --all-namespaces -o yaml > evidence/policy-status.yaml 2>&1 || true
  kubectl get validatingwebhookconfigurations -o yaml > evidence/admission-registration.yaml 2>&1 || true
}
trap diagnostics EXIT

helm repo add kyverno https://kyverno.github.io/kyverno/
helm upgrade --install kyverno kyverno/kyverno --version 3.8.2 \
  --kube-context "$context" --namespace kyverno --create-namespace --wait --timeout 8m

registry_secret() {
  kubectl -n "$1" create secret generic release-registry \
    --type=kubernetes.io/dockerconfigjson \
    --from-file=".dockerconfigjson=$DOCKER_CONFIG/config.json"
}

registry_secret kyverno
for namespace in release-evidence release-evidence-other-signer; do
  kubectl create namespace "$namespace"
  registry_secret "$namespace"
done

approved_signer="$GITHUB_SERVER_URL/$GITHUB_WORKFLOW_REF"
node scripts/kubernetes.mjs policy release-evidence "$approved_signer" |
  kubectl apply -f -
node scripts/kubernetes.mjs policy release-evidence-other-signer \
  "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/.github/workflows/alternative.yml@refs/heads/main" |
  kubectl apply -f -
kubectl wait --for='jsonpath={.status.conditionStatus.ready}'=true \
  namespacedimagevalidatingpolicies --all --all-namespaces --timeout=90s

expect_rejection() {
  local namespace="$1" image="$2" name="$3" policy="release-signer-$1"
  node scripts/kubernetes.mjs pod "$namespace" "$image" "$name" > "evidence/$name-pod.json"
  for ((attempt = 1; attempt <= 8; attempt++)); do
    if kubectl create --dry-run=server -f "evidence/$name-pod.json" > "evidence/$name.txt" 2>&1; then
      sleep 3
      continue
    fi
    if grep -Fq "$policy" "evidence/$name.txt"; then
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

expect_rejection release-evidence "$UNSIGNED_IMAGE" unsigned-image
expect_rejection release-evidence-other-signer "$RELEASE_IMAGE" unapproved-signer

node scripts/kubernetes.mjs pod release-evidence "$RELEASE_IMAGE" > evidence/approved-pod.json
kubectl create -f evidence/approved-pod.json
kubectl -n release-evidence wait --for=condition=Ready pod/release-evidence --timeout=120s
kubectl get --raw /api/v1/namespaces/release-evidence/pods/release-evidence:8080/proxy/v1/release \
  > evidence/deployed-release.json
node --input-type=module -e '
  import { deepStrictEqual } from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { readRelease } from "./src/app.mjs";
  deepStrictEqual(JSON.parse(readFileSync("evidence/deployed-release.json")), readRelease(process.env));
'
printf 'Approved image is running and reports the tested release digest.\n'

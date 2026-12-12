#!/usr/bin/env bash
set -euo pipefail

kubectl() { command kubectl --context kind-release-evidence "$@"; }

fixture=$(mktemp -d)
git_pid=
collect() {
  kubectl -n argocd get application release-evidence -o yaml > evidence/argocd-application.yaml 2>&1 || true
  kubectl -n release-evidence-production get deployment,pods,service -o wide > evidence/gitops-workloads.txt 2>&1 || true
  if [[ -n "$git_pid" ]]; then kill "$git_pid" 2>/dev/null || true; fi
  rm -rf "$fixture"
}
trap collect EXIT

node scripts/render-gitops.mjs workload evidence/deployed-release.json evidence/gitops/release
git init --quiet --initial-branch=main "$fixture/config"
cp -R evidence/gitops/release "$fixture/config/"
git -C "$fixture/config" add release
git -C "$fixture/config" -c user.name='Release integration' -c user.email='release@example.invalid' \
  commit --quiet -m 'Deploy the approved release digest'
git clone --quiet --bare "$fixture/config" "$fixture/release.git"
touch "$fixture/release.git/git-daemon-export-ok"
gateway=$(docker inspect release-evidence-control-plane |
  jq -er '.[0].NetworkSettings.Networks.kind.Gateway | select(type == "string" and test("^[0-9.]+$"))')
git_url="http://$gateway:18765/release.git"
python3 scripts/git-fixture.py "$gateway" "$fixture" > evidence/git-fixture.log 2>&1 &
git_pid=$!
for ((attempt = 0; attempt < 15; attempt++)); do
  if git ls-remote "$git_url" refs/heads/main > /dev/null; then break; fi
  sleep 1
done
git ls-remote --exit-code "$git_url" refs/heads/main > evidence/gitops-config-commit.txt

kubectl create namespace argocd
# Argo CD v3.6.6, pinned to its release commit.
kubectl apply --namespace argocd --server-side --force-conflicts \
  -f https://raw.githubusercontent.com/argoproj/argo-cd/3d73af9026d331c8f939192cf76d7114dd39d8b7/manifests/install.yaml
kubectl -n argocd rollout status deployment/argocd-repo-server --timeout=240s
kubectl -n argocd rollout status statefulset/argocd-application-controller --timeout=240s
node scripts/render-gitops.mjs bootstrap "$git_url" main | kubectl apply -f -
kubectl -n argocd wait --for=jsonpath='{.status.sync.status}'=Synced application/release-evidence --timeout=240s
kubectl -n release-evidence-production rollout status deployment/release-evidence --timeout=180s

proxy=/api/v1/namespaces/release-evidence-production/services/http:release-evidence:http/proxy
kubectl get --raw "$proxy/v1/release" > evidence/gitops-release.json
diff <(jq -S . evidence/deployed-release.json) <(jq -S . evidence/gitops-release.json)
kubectl get --raw "$proxy/metrics" > evidence/gitops-metrics.prom
grep -E '^release_evidence_http_requests_total [1-9][0-9]*$' evidence/gitops-metrics.prom
printf 'Argo CD synced the approved digest. The running API exposed Prometheus metrics.\n'

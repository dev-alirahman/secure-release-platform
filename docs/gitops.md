# Deploy an approved release to a persistent Kubernetes cluster

Argo CD reads desired state from a deployment repository. Kyverno independently checks the image digest and signed approval when Kubernetes creates Pods. Prometheus can scrape the internal API and alert on failed scrapes or Argo CD drift. The included smoke test uses this same GitOps manifest renderer with an ephemeral Git server and kind.

## Prerequisites

- A Kubernetes cluster you administer, a working kubeconfig, `kubectl`, Helm, Git, and Node.js 24. Select your context explicitly.
- Argo CD in `argocd`, Kyverno with support for `policies.kyverno.io/v1` image policies, and an optional Prometheus Operator installation for the included monitoring rules. The integration test pins Argo CD v3.6.6 and Kyverno Helm chart 3.9.2.
- A separate Git repository for desired state with a protected main branch. Configure Argo CD repository access if it's private. Use HTTPS with the repository credentials stored in Argo CD.
- Read-only access to the exact GHCR package. For a private package, use an account permitted to pull it with a GitHub classic token scoped to `read:packages`. Keep the registry credentials in your cluster's secret-management process and rotate them. The cluster requires egress to GitHub, GHCR, and the Sigstore endpoints used by its verifier.

## Bootstrap

In a Bash shell, review the context and install the namespace, registry access, and policy before pointing Argo CD at the workload. The commands assume the initial install and Kyverno in the `kyverno` namespace.

```bash
export RELEASE_CONTEXT='your-cluster-context'
kubectl config get-contexts "$RELEASE_CONTEXT"
kubectl --context "$RELEASE_CONTEXT" get namespace argocd kyverno
kubectl --context "$RELEASE_CONTEXT" create namespace release-evidence-production

# Run this in a terminal. The package read token is read without echo.
registry_config=$(mktemp -d)
read -rp 'GitHub username: ' registry_user
read -rsp 'GHCR package read token: ' registry_token
printf '\n'
printf '%s:%s' "$registry_user" "$registry_token" | node -e '
  const { readFileSync } = require("node:fs");
  const auth = readFileSync(0).toString("base64");
  if (!auth) process.exit(1);
  process.stdout.write(JSON.stringify({auths: {"ghcr.io": {auth}}}));
' > "$registry_config/config.json"
unset registry_token
for namespace in kyverno release-evidence-production; do
  kubectl --context "$RELEASE_CONTEXT" -n "$namespace" create secret generic release-registry \
    --type=kubernetes.io/dockerconfigjson \
    --from-file=".dockerconfigjson=$registry_config/config.json"
done
rm -f "$registry_config/config.json"
rmdir "$registry_config"

kubectl --context "$RELEASE_CONTEXT" apply -f docs/policies/production.json
kubectl --context "$RELEASE_CONTEXT" wait --for='jsonpath={.status.conditionStatus.ready}'=true \
  imagevalidatingpolicy/release-signer-release-evidence-production --timeout=120s
```

If your image was built in a fork, generate its production policy with `GITHUB_REPOSITORY=your-user/your-fork node scripts/render-policies.mjs --write` before applying. The image repository and workflow identities must match the fork.

## Publish and sync an approved release

1. Download and extract `promotion-evidence` from a successful promotion run. Review `environment-reviews.json`, `verified-provenance.json`, and `deployed-release.json`. Ensure that the manifest contains the digest you reviewed and that you trust the source workflow. CI includes the rendered workload in `gitops/release/`.
2. From this source repository, render the approved release into the checked-out deployment repository. Open and merge a Git change for the `release/` directory through your deployment review process.

   ```bash
   node scripts/render-gitops.mjs workload /path/to/promotion-evidence/deployed-release.json /path/to/deployment-repo/release
   ```

3. Generate and apply the Argo CD AppProject and Application. The project allows one repository, one destination namespace, and two namespaced resource kinds.

   ```bash
   node scripts/render-gitops.mjs bootstrap https://github.com/YOUR-OWNER/YOUR-DEPLOYMENT-REPO.git main \
     | kubectl --context "$RELEASE_CONTEXT" apply -f -
   kubectl --context "$RELEASE_CONTEXT" -n argocd wait --for=jsonpath='{.status.sync.status}'=Synced \
     application/release-evidence --timeout=240s
   kubectl --context "$RELEASE_CONTEXT" -n release-evidence-production rollout status \
     deployment/release-evidence --timeout=180s
   kubectl --context "$RELEASE_CONTEXT" -n release-evidence-production port-forward svc/release-evidence 8080:8080
   ```

4. From another terminal, check `curl -fsS http://127.0.0.1:8080/v1/release` against the reviewed digest, then run `curl -fsS http://127.0.0.1:8080/metrics`.

## Enable monitoring and rehearse a rollback

Apply `kubectl --context "$RELEASE_CONTEXT" apply -f gitops/monitoring.yaml` if the cluster has Prometheus Operator. Configure your Prometheus instance to select the release namespace and the labels on its ServiceMonitors and rules. The included Argo CD ServiceMonitor discovers the Application Controller metrics service across the `argocd` namespace. Prometheus needs discovery access in both namespaces. Confirm the targets are Up, then query `up{namespace="release-evidence-production",service="release-evidence"}` and `argocd_app_info{name="release-evidence"}`. In a test namespace or cluster, interrupt the scrape and confirm the warning fires after five minutes.

To roll back, revert the GitOps change to a retained, approved digest that remains trusted. Argo CD reconciles the Git commit and Kyverno verifies the restored digest. Record the Argo revision and recheck `/v1/release` for the restored build.

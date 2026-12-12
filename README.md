# Secure Release Platform

**Problem.** A Kubernetes deployment can pull an image with no proof of where it came from, what was scanned, or who approved it.  
**What it does.** This pipeline checks, signs, and stages one container image. It promotes the same image only after a reviewer approves it and Kubernetes verifies the release evidence.  
**Who it's for.** DevOps and platform engineers designing a release gate, and reviewers who want to reproduce one with a small API.

[![CI](https://github.com/dev-alirahman/secure-release-platform/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dev-alirahman/secure-release-platform/actions/workflows/ci.yml)

## Architecture

```mermaid
flowchart TD
    A["GitHub Actions builds once"] --> B["GHCR stores the immutable digest"]
    B --> C["Trivy scans the digest"]
    C --> D["Generate SBOM and attest build provenance"]
    D --> E["Sign image, SBOM and scan result"]
    E --> F["Kyverno checks staging admission"]
    F --> G["Publish signed staging evidence"]
    G --> H["Verify evidence and request production review"]
    H -- Approved --> I["Sign promotion for the same digest"]
    H -- Rejected --> J["Stop promotion"]
    I --> K["Argo CD syncs the digest through Kyverno"]
    K --> L["API reports release identity and Prometheus metrics"]
```

The release job starts only after the API tests, Gitleaks history scan, and CodeQL analysis succeed. Actions are pinned by commit SHA, the Node base image is pinned by digest, and Dependabot checks both weekly. The release evidence API reports the deployed digest, source commit, and build run. The project covers one service, one release pipeline, and the policies needed to verify it end to end.

## See it run

The current CI run passed all 12 tests, Gitleaks, and CodeQL. It generated signed build provenance and staged digest `sha256:2461022365e7610ca8fc5cb487914891191e64545c27f96224b5f450db7fafe1`. [Verified CI and staging](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48901415267)

The promotion workflow verified the same digest and GitHub Environment review, then Argo CD synced it to a disposable Kubernetes cluster. The running API reported the original release and exposed Prometheus metrics. [Verified promotion and Argo CD sync](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48903326588)

The first admission test for this digest recorded Kyverno's explicit denial before the promotion was signed, then admitted the same digest. [Admission test log](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48902561779/job/150397577336)

![Replay of verified staging and promotion admission checks](docs/demo.gif)

The replay uses recorded output from the [verified staging run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48894103126) and [verified promotion run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48894783634). These runs demonstrate the original Cosign and Kyverno checks. The current workflow adds CodeQL, Gitleaks, GitHub build provenance, environment review, and the Argo CD integration test.

| Check | Observed result |
| --- | --- |
| Unsigned image or a signer outside the trust policy | Kyverno denied admission. |
| Correctly signed image missing its signed CycloneDX SBOM | Kyverno denied admission and reported the missing evidence. |
| Staged digest with all required evidence | Kyverno admitted it and the API reported the expected release metadata. |
| Same digest before and after promotion approval | Kyverno denied admission before approval and admitted the same digest after the signed promotion. |

The [baseline run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48888850713) demonstrates the original signer checks. An [earlier failed run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48885240406) shows the Trivy gate blocking a vulnerable candidate.

## Reproduce it yourself

1. [Fork this repository](https://github.com/dev-alirahman/secure-release-platform/fork) publicly with the `main` branch. Visit **Actions** in your fork and enable workflows. For local checks, install Node.js 24 and Git, then run `node --test` and `node scripts/render-policies.mjs --check` from the repository root. Docker is optional for a local `docker build -t release-evidence:local .`.
2. Open **Settings → Actions → General** and allow the actions used here. The jobs request explicit permissions. They use the automatically issued `GITHUB_TOKEN` for GitHub and GHCR, and GitHub OIDC for keyless signing. No repository secrets are required. If a package named after your fork already exists, open its **Package settings → Manage Actions access** and grant your fork write access.
3. Open **Settings → Environments**, create `production`, enable **Required reviewers**, choose a reviewer, and limit deployment branches to `main`. Disable administrator bypass if available. A solo fork can choose its owner and allow self-review for the lab. For separation of duties, choose a second maintainer and enable **Prevent self-review**. The workflow also checks GitHub's review history before signing.
4. From **Actions → CI → Run workflow**, run `main`. Watch **Build evidence and verify staging**. Download `release-evidence` for the scan, SBOM, admission failures, and deployed API response. The `staged-release` artifact records the digest automatically.
5. Open the new **Promote a staged release** run. Review its preflight summary, then use **Review deployments**, select `production`, and approve or reject. If an automatic run is unavailable, dispatch **Promote a staged release** on `main` with the successful CI run ID from its URL. The preflight finds the existing digest. Allow up to 24 hours from the scan for approval, then start a fresh CI run.
6. After approval, download `promotion-evidence` and compare `deployed-release.json` with `gitops-release.json`. They should give the same digest, revision, and CI run. Check `environment-reviews.json`, `verified-provenance.json`, `argocd-application.yaml`, and `gitops-metrics.prom` for the approval, provenance, sync, and metrics evidence.

The historical Actions artifacts have a limited retention window. Run the current workflows to generate your own copies.

## Review the implementation

| Area | What to open |
| --- | --- |
| Admission | Rendered policies for [staging](docs/policies/staging.json) and [production](docs/policies/production.json), with [policy notes](docs/policies/README.md) |
| Persistent Kubernetes cluster | [Argo CD deployment, monitoring, and rollback guide](docs/gitops.md) |
| Failure handling | [Signing outages, vulnerability exceptions, and identity rotation](docs/operations.md) |
| CI and updates | [CI workflow](.github/workflows/ci.yml), [promotion workflow](.github/workflows/promote.yml), and [Dependabot](.github/dependabot.yml) |

| API route | Purpose |
| --- | --- |
| `GET /healthz` | Kubernetes readiness check. |
| `GET /v1/release` | Full source commit, immutable GHCR reference, and build run URL. |
| `GET /metrics` | Prometheus HTTP request counter without per-user or per-path labels. |

The API reports the release metadata provided by the deployment. The promotion test verifies that the running response matches the independently verified release evidence.

The included CI cluster is disposable. The Argo CD guide covers a separate, persistent cluster you administer. This repository uses the MIT license.

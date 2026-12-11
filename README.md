# Secure Release Platform

The Release Evidence API helps an operator identify what is running. It reports the deployed image digest, source commit, and GitHub Actions run. The project pairs that original service with an automated release pipeline and admission tests.

## Verified release

[GitHub Actions run #6](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48888850713) built, scanned, published, and signed the API image. The workflow produced a CycloneDX SBOM and verified the exact GitHub Actions signing identity.

| Admission test | Observed result |
| --- | --- |
| Image without a signature | Rejected by Kyverno. |
| Valid signature with a different workflow configured as trusted | Rejected by Kyverno. |
| Image signed by the trusted workflow | Admitted. The running API returned the expected commit, image digest, and run URL. |

[Run #1](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48885240406) shows the vulnerability gate blocking the first candidate. The runtime image was hardened by applying Alpine updates and removing unused package managers before retrying with the same gate.

## Run the service tests

Use Node.js 24. The service has no external JavaScript dependencies.

```sh
node --test
```

## API

| Route | Response |
| --- | --- |
| `GET /healthz` | Readiness response for probes. |
| `GET /v1/release` | Full Git revision, immutable GHCR image reference, and build run URL supplied with the deployment. |

The service starts only when the release metadata is valid. The pipeline supplies the metadata to the deployment. The endpoint reports that deployment configuration. Signature and signer verification run independently in the admission policy.

## Release flow

1. Pull requests run the API tests and build the container using a read-only workflow token.
2. A run on `main` builds an image and gates publication on fixable HIGH and CRITICAL Trivy findings. The release job generates a CycloneDX SBOM.
3. The workflow pushes the scanned image to GHCR and signs the returned digest with Cosign using GitHub Actions OIDC. It verifies the signature against the exact workflow on `main`.
4. The job creates a disposable kind cluster and installs Kyverno. The policy restricts the test namespaces to digest-pinned images from this project's GHCR repository.
5. The admission checks reject an unsigned image and reject the valid signature in a namespace that trusts a different workflow. The approved image starts in the release namespace and reports the digest that the workflow verified.

## Evidence to review

Download the `release-evidence` artifact on the workflow run. It contains the Trivy report, CycloneDX SBOM, Cosign verification record, admission denials, and the running service's response when each applicable step succeeds.

## Design trade-offs

| Decision | Rationale |
| --- | --- |
| Keep the API read-only | Triaging a deployment requires identity and provenance data. The API has no registry or cluster credentials. |
| Deploy by digest and match a precise OIDC identity | A mutable tag can change, and a valid signature from another workflow should not grant admission. |
| Use a fresh cluster per run | It gives the admission tests a reproducible trust boundary and isolates package credentials from long-lived clusters. |
| Generate an unsigned fixture with a distinct digest | This ensures the rejected image cannot accidentally share the signed image's signature. |

The project contains an original API, workflows, Kubernetes resource generator, and tests. It uses Node.js, Docker, GitHub Actions, Trivy, Cosign, kind, and Kyverno as dependencies.

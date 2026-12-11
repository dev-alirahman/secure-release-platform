# Secure Release Platform

The Release Evidence API helps an operator identify what is running. It reports the deployed image digest, source commit, and GitHub Actions run. The project pairs that original service with an automated release pipeline and admission tests.

## Verified V2 release

The [staging run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48894103126) and [promotion run](https://github.com/dev-alirahman/secure-release-platform/actions/runs/48894783634) tested the same image digest, `sha256:e2cc516d3cffd6bd40ddd8eac1c06e4942f4ac469e0e6131fb90becc07562b4d`.

| Check | Observed result |
| --- | --- |
| Staging image signed by the CI workflow but missing the signed SBOM | Kyverno denied admission and reported the missing CycloneDX SBOM. |
| Staging image with the expected signature, SBOM, and scan attestations | Kyverno admitted the image. The API returned the exact release metadata before CI signed the staging record. |
| Staged digest before the promotion decision | Kyverno explicitly denied admission and reported the missing promotion attestation. |
| Same digest after the signed promotion decision | Kyverno admitted the image into the production-like lab namespace. The running API returned the expected digest, commit, and build run URL. |

## Verified baseline release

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
2. A run on `main` builds once and pushes a private candidate to GHCR. Trivy scans the image at the registry digest and blocks signing on fixable HIGH and CRITICAL findings.
3. Cosign signs the exact scanned digest and attaches a signed CycloneDX SBOM and scan result. The scan attestation records the original release, scan time, policy, verdict, and report checksum.
4. CI installs Kyverno in a disposable kind cluster. Staging requires the CI signature, a signed SBOM, and a scan that passed the expected policy within the last 24 hours. CI attaches a signed staging record after the running API returns the expected release metadata.
5. The owner dispatches **Promote a staged release** and enters the `sha256:...` digest from the successful staging log. The workflow verifies the signature and all staging evidence, then records the owner decision in a separate attestation. Production admission requires that attestation from the promotion workflow. The promoted workload uses the original digest.

Promotion uses an owner-triggered decision in this solo lab. A repeat run validates and reuses a matching existing promotion. Each run uses an isolated cluster.

## Evidence to review

Download `release-evidence` from the CI run for the report, SBOM, signed predicate inputs, admission denials, and staging API response. Download `promotion-evidence` from the promotion run for the verified inputs, owner decision, and production API response.

## Design trade-offs

| Decision | Rationale |
| --- | --- |
| Keep the API read-only | Triaging a deployment requires identity and provenance data. The API has no registry or cluster credentials. |
| Deploy by digest and match a precise OIDC identity | A mutable tag can change, and a valid signature from another workflow should not grant admission. |
| Use a fresh cluster per run | It gives the admission tests a reproducible trust boundary and isolates package credentials from long-lived clusters. |
| Generate an unsigned fixture with a distinct digest | This ensures the rejected image cannot accidentally share the signed image's signature. |

The project contains an original API, workflows, Kubernetes resource generator, and tests. It uses Node.js, Docker, GitHub Actions, Trivy, Cosign, kind, and Kyverno as dependencies.

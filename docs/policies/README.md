# Rendered Kyverno admission policies

[Staging](staging.json) accepts an immutable GHCR reference signed by the exact CI workflow on `main`. It verifies the signed CycloneDX SBOM and a passing scan made less than 24 hours ago.

[Production](production.json) also requires an attestation from the exact promotion workflow on `main`. That attestation records a GitHub Environment reviewer and when the workflow verified the scan. The 24-hour limit applies at promotion time. Rollout replacements use the signed approval and can start later during routine recovery. Continuous assessment and revocation remain operational responsibilities.

Both policies match release Pods in their respective namespaces and fail closed. The namespaces are dedicated to this workload. The policies also block init and ephemeral containers for this lab, which keeps the release image trust rules consistent for the Pod.

These JSON files are Kubernetes manifests rendered from the same generator CI uses. To regenerate for a different repository in Bash, run `GITHUB_REPOSITORY=your-user/your-fork node scripts/render-policies.mjs --write`. Keep fork-specific output outside the source branch if you want the canonical drift check to pass.

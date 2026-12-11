import assert from 'node:assert/strict';
import { test } from 'node:test';
import { releasePod, signaturePolicy, trustNamespaces } from '../scripts/kubernetes.mjs';

const repository = 'ghcr.io/example/release';
const release = {
  image: repository + '@sha256:' + 'b'.repeat(64),
  revision: 'a'.repeat(40),
  run_url: 'https://github.com/example/release/actions/runs/42',
};

test('Kubernetes policy requires a digest and binds the image repository to one exact signer and namespace', () => {
  const identity = 'https://github.com/example/release/.github/workflows/ci.yml@refs/heads/main';
  const { spec, kind } = signaturePolicy(trustNamespaces.release, repository, identity);
  assert.equal(kind, 'ImageValidatingPolicy');
  assert.equal(spec.matchConstraints.namespaceSelector.matchLabels['kubernetes.io/metadata.name'], trustNamespaces.release);
  assert.deepEqual(spec.validationActions, ['Deny']);
  assert.equal(spec.validationConfigurations.verifyDigest, true);
  assert.equal(spec.failurePolicy, 'Fail');
  assert.deepEqual(spec.matchImageReferences, [{ expression: 'true' }]);
  assert.ok(spec.validations[0].expression.includes('size(images.containers) > 0'));
  assert.ok(spec.validations[0].expression.includes(repository + '@sha256:'));
  assert.equal(spec.evaluation.admission.enabled, true);
  assert.deepEqual(spec.attestors[0].cosign.keyless.identities, [{
    issuer: 'https://token.actions.githubusercontent.com',
    subject: identity,
  }]);
});

test('Kubernetes release pod uses an immutable image and restricts runtime privileges', () => {
  const { spec } = releasePod(trustNamespaces.release, release);
  assert.equal(spec.containers[0].image, release.image);
  assert.equal(spec.containers[0].securityContext.readOnlyRootFilesystem, true);
  assert.equal(spec.containers[0].securityContext.allowPrivilegeEscalation, false);
  assert.equal(spec.securityContext.runAsNonRoot, true);
  assert.equal(spec.automountServiceAccountToken, false);
});

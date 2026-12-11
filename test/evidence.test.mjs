import assert from 'node:assert/strict';
import { test } from 'node:test';
import { predicateTypes, readVerifiedPredicate, scanEvidence, scanMaxAgeMs, verifyPromotionInputs } from '../scripts/evidence.mjs';

const digest = 'b'.repeat(64);
const release = {
  image: 'ghcr.io/example/release@sha256:' + digest,
  revision: 'a'.repeat(40),
  run_url: 'https://github.com/example/release/actions/runs/42',
};
const scanTime = new Date('2026-01-01T00:00:00Z');
const report = { ArtifactName: release.image, Results: [{ Target: 'alpine' }] };
const scan = scanEvidence(JSON.stringify(report), release, scanTime);
const staging = { release, result: 'passed' };

test('scan evidence binds passing scan results to the requested digest', () => {
  assert.deepEqual(scan.release, release);
  assert.match(scan.report_sha256, /^[0-9a-f]{64}$/);
  assert.throws(() => scanEvidence(JSON.stringify({ ...report, ArtifactName: 'wrong' }), release), /exact candidate digest/);
  const failing = { ...report, Results: [{ Vulnerabilities: [{ Severity: 'HIGH', FixedVersion: '1.0.1' }] }] };
  assert.throws(() => scanEvidence(JSON.stringify(failing), release), /Fixable High or Critical/);
});

test('verified attestation parsing requires the requested predicate and exact subject digest', () => {
  function envelope(subjectDigest) {
    return { payload: Buffer.from(JSON.stringify({
      predicateType: predicateTypes.scan,
      subject: [{ digest: { sha256: subjectDigest } }],
      predicate: scan,
    })).toString('base64') };
  }
  assert.deepEqual(readVerifiedPredicate(JSON.stringify(envelope(digest)), predicateTypes.scan, release.image), scan);
  assert.throws(() => readVerifiedPredicate(JSON.stringify(envelope('c'.repeat(64))), predicateTypes.scan, release.image), /Expected one/);
  assert.throws(() => readVerifiedPredicate(JSON.stringify([envelope(digest), envelope(digest)]), predicateTypes.scan, release.image), /Expected one/);
});

test('promotion requires a fresh scan and staging for the same release', () => {
  assert.deepEqual(verifyPromotionInputs(scan, staging, release.image, scanTime.getTime() + 1), release);
  assert.throws(() => verifyPromotionInputs(scan, staging, release.image, scanTime.getTime() + scanMaxAgeMs), /fresh passing scan/);
  assert.throws(() => verifyPromotionInputs(scan, staging, release.image, scanTime.getTime() - 1), /fresh passing scan/);
  assert.throws(() => verifyPromotionInputs(scan, { ...staging, release: { ...release, revision: 'd'.repeat(40) } },
    release.image, scanTime.getTime() + 1), /same image and source release/);
});

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readRelease } from '../src/app.mjs';

const evidenceBase = 'https://github.com/dev-alirahman/secure-release-platform/attestations';
export const predicateTypes = {
  sbom: 'https://cyclonedx.org/bom',
  scan: evidenceBase + '/scan/v1',
  staging: evidenceBase + '/staging/v1',
  promotion: evidenceBase + '/promotion/v1',
};

export const scanPolicy = 'trivy-fixable-high-critical-v1';
export const scanMaxAgeMs = 24 * 60 * 60 * 1000;
export const promotionGate = 'github-environment-review-v1';

export function scanEvidence(reportBytes, release, scannedAt = new Date()) {
  const report = JSON.parse(reportBytes);
  if (report.ArtifactName !== release.image || !report.Results?.length) {
    throw new Error('Trivy did not report results for the exact candidate digest.');
  }
  for (const result of report.Results) {
    if (result.Vulnerabilities?.some((item) => item.FixedVersion && ['HIGH', 'CRITICAL'].includes(item.Severity))) {
      throw new Error('Fixable High or Critical vulnerabilities remain in the report.');
    }
  }
  return {
    release,
    policy: scanPolicy,
    verdict: 'pass',
    scanned_at: scannedAt.toISOString(),
    report_sha256: createHash('sha256').update(reportBytes).digest('hex'),
  };
}

export function readVerifiedPredicate(output, expectedType, image) {
  let envelopes;
  try {
    const value = JSON.parse(output);
    envelopes = Array.isArray(value) ? value : [value];
  } catch {
    envelopes = output.trim().split('\n').map((line) => JSON.parse(line));
  }
  const digest = image.split('@sha256:')[1];
  const matches = envelopes.map((envelope) => {
    const encoded = (envelope.dsseEnvelope ?? envelope).payload;
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
  }).filter((statement) => statement.predicateType === expectedType &&
    statement.subject?.some((subject) => subject.digest?.sha256 === digest));
  if (matches.length !== 1) {
    throw new Error('Expected one verified attestation for the requested predicate and image digest.');
  }
  return matches[0].predicate;
}

export function verifyPromotionInputs(scan, staging, image, now = Date.now()) {
  const release = readRelease({
    RELEASE_REVISION: scan.release?.revision,
    RELEASE_IMAGE: scan.release?.image,
    RELEASE_RUN_URL: scan.release?.run_url,
  });
  const age = now - Date.parse(scan.scanned_at);
  if (release.image !== image || scan.verdict !== 'pass' || scan.policy !== scanPolicy ||
      !Number.isFinite(age) || age < 0 || age >= scanMaxAgeMs) {
    throw new Error('The requested image requires a fresh passing scan for this digest.');
  }
  if (staging.result !== 'passed' || staging.release?.image !== release.image ||
      staging.release?.revision !== release.revision || staging.release?.run_url !== release.run_url) {
    throw new Error('Staging must have verified the same image and source release.');
  }
  return release;
}

export function readStagingHandoff(run, handoff, repository, runId) {
  const release = readRelease({
    RELEASE_REVISION: handoff.revision,
    RELEASE_IMAGE: handoff.image,
    RELEASE_RUN_URL: handoff.run_url,
  });
  if (String(run.id) !== runId || run.conclusion !== 'success' || run.head_branch !== 'main' ||
      run.head_repository !== repository || !['push', 'workflow_dispatch'].includes(run.event) ||
      run.path?.replace(/@refs\/heads\/main$/, '') !== '.github/workflows/ci.yml' ||
      run.head_sha !== release.revision || release.run_url !== `https://github.com/${repository}/actions/runs/${runId}` ||
      !release.image.startsWith(`ghcr.io/${repository.toLowerCase()}@sha256:`)) {
    throw new Error('The handoff must identify the same successful main-branch CI run, repository, commit, and image.');
  }
  return release.image.split('@')[1];
}

export function productionReviewer(reviews) {
  const approval = reviews.find(({ state, reviewer, environments }) =>
    state.toLowerCase() === 'approved' && /^[a-z0-9-]+$/i.test(reviewer) && environments.includes('production'));
  if (!approval) throw new Error('A recorded GitHub production environment review is required.');
  return approval.reviewer;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

if (import.meta.main) {
  const [operation, name] = process.argv.slice(2);
  if (operation === 'type') {
    if (!Object.hasOwn(predicateTypes, name)) throw new Error('Unknown attestation type.');
    console.log(predicateTypes[name]);
  } else if (operation === 'scan') {
    console.log(JSON.stringify(scanEvidence(readFileSync('evidence/trivy-report.json'), readRelease(process.env)), null, 2));
  } else if (operation === 'staging') {
    const release = readRelease(process.env);
    const deployed = JSON.parse(readFileSync('evidence/deployed-release.json'));
    if (deployed.image !== release.image || deployed.revision !== release.revision || deployed.run_url !== release.run_url) {
      throw new Error('The running staging API reported a different release.');
    }
    console.log(JSON.stringify({ release, result: 'passed' }, null, 2));
  } else if (operation === 'staging-handoff') {
    console.log(readStagingHandoff(readJson('evidence/staging-run.json'),
      readJson('evidence/handoff/deployed-release.json'), process.env.GITHUB_REPOSITORY, process.env.STAGING_RUN_ID));
  } else if (operation === 'environment-approval') {
    console.log('Production environment review recorded by ' + productionReviewer(readJson('evidence/environment-reviews.json')));
  } else if (operation === 'verify-release') {
    const image = process.env.PROMOTE_IMAGE;
    const sbom = readVerifiedPredicate(readFileSync('evidence/verified-sbom.json', 'utf8'), predicateTypes.sbom, image);
    if (sbom.bomFormat !== 'CycloneDX') throw new Error('The verified SBOM must use CycloneDX.');
    const scan = readVerifiedPredicate(readFileSync('evidence/verified-scan.json', 'utf8'), predicateTypes.scan, image);
    const staging = readVerifiedPredicate(readFileSync('evidence/verified-staging.json', 'utf8'), predicateTypes.staging, image);
    const release = verifyPromotionInputs(scan, staging, image);
    console.log(JSON.stringify(release, null, 2));
  } else if (operation === 'promotion') {
    const release = readJson('evidence/verified-release.json');
    const reviewer = productionReviewer(readJson('evidence/environment-reviews.json'));
    console.log(JSON.stringify({
      release,
      decision: 'approved',
      gate: promotionGate,
      reviewer,
      evidence_verified_at: new Date().toISOString(),
      requested_by: process.env.GITHUB_ACTOR,
      promotion_run: process.env.PROMOTION_RUN_URL,
    }, null, 2));
  } else if (operation === 'existing-promotion') {
    const record = JSON.parse(readFileSync('evidence/promotion-predicate.json'));
    const prior = readVerifiedPredicate(readFileSync('evidence/existing-promotion.json', 'utf8'),
      predicateTypes.promotion, record.release.image);
    if (prior.decision !== 'approved' || prior.gate !== record.gate || !prior.reviewer || prior.release?.image !== record.release.image ||
        prior.release?.revision !== record.release.revision || prior.release?.run_url !== record.release.run_url) {
      throw new Error('Existing promotion does not match the verified release.');
    }
  } else {
    throw new Error('Choose a release evidence operation.');
  }
}

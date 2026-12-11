import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { signaturePolicy, trustNamespaces } from './kubernetes.mjs';

const repository = process.env.GITHUB_REPOSITORY ?? 'dev-alirahman/secure-release-platform';
if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Expected an owner/repository name.');
const workflow = `https://github.com/${repository}/.github/workflows`;
const image = `ghcr.io/${repository.toLowerCase()}`;
const directory = 'docs/policies';
if (process.argv[2] === '--write') mkdirSync(directory, { recursive: true });
for (const [name, namespace] of Object.entries({ staging: trustNamespaces.release, production: trustNamespaces.production })) {
  const path = join(directory, name + '.json');
  const manifest = signaturePolicy(namespace, image, workflow + '/ci.yml@refs/heads/main',
    name === 'production' ? workflow + '/promote.yml@refs/heads/main' : undefined);
  const rendered = JSON.stringify(manifest, null, 2) + '\n';
  if (process.argv[2] === '--check') {
    // Checked-in examples keep the canonical repo's identities when CI runs on a fork.
    const canonical = rendered.replaceAll(repository, 'dev-alirahman/secure-release-platform')
      .replaceAll(repository.toLowerCase(), 'dev-alirahman/secure-release-platform');
    if (readFileSync(path, 'utf8').replaceAll('\r\n', '\n') !== canonical) {
      throw new Error(`${path} has drifted. Run node scripts/render-policies.mjs --write in the canonical repo.`);
    }
  } else if (process.argv[2] === '--write') {
    writeFileSync(path, rendered);
  } else {
    console.log(rendered);
  }
}

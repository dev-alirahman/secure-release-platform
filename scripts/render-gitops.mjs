import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readRelease } from '../src/app.mjs';
import { releasePod, trustNamespaces } from './kubernetes.mjs';

const namespace = trustNamespaces.production;
const app = 'release-evidence';
const selector = { 'app.kubernetes.io/name': app };
const [operation, first, second] = process.argv.slice(2);

function manifest(kind, apiVersion, name, resourceNamespace, spec) {
  return { kind, apiVersion, metadata: { name, namespace: resourceNamespace, labels: selector }, spec };
}

function write(directory, name, resource) {
  writeFileSync(join(directory, name + '.json'), JSON.stringify(resource, null, 2) + '\n');
}

if (operation === 'workload') {
  const { image, revision, run_url } = JSON.parse(readFileSync(first, 'utf8'));
  const release = readRelease({ RELEASE_IMAGE: image, RELEASE_REVISION: revision, RELEASE_RUN_URL: run_url });
  const { spec } = releasePod(namespace, release);
  mkdirSync(second, { recursive: true });
  write(second, 'deployment', manifest('Deployment', 'apps/v1', app, namespace, {
    replicas: 1,
    selector: { matchLabels: selector },
    template: { metadata: { labels: selector }, spec },
  }));
  write(second, 'service', manifest('Service', 'v1', app, namespace, {
    selector,
    ports: [{ name: 'http', port: 8080, targetPort: 'http' }],
  }));
} else if (operation === 'bootstrap') {
  const url = new URL(first);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Provide an HTTPS GitOps repository URL without credentials.');
  }
  const resources = [
    manifest('AppProject', 'argoproj.io/v1alpha1', app, 'argocd', {
      sourceRepos: [url.href],
      destinations: [{ namespace, server: 'https://kubernetes.default.svc' }],
      clusterResourceWhitelist: [],
      namespaceResourceWhitelist: [{ group: 'apps', kind: 'Deployment' }, { group: '', kind: 'Service' }],
    }),
    manifest('Application', 'argoproj.io/v1alpha1', app, 'argocd', {
      project: app,
      source: { repoURL: url.href, targetRevision: second ?? 'main', path: 'release' },
      destination: { namespace, server: 'https://kubernetes.default.svc' },
      syncPolicy: { automated: { prune: false, selfHeal: true } },
    }),
  ];
  console.log(JSON.stringify({ apiVersion: 'v1', kind: 'List', items: resources }, null, 2));
} else {
  throw new Error('Use workload RELEASE_JSON OUTPUT_DIRECTORY or bootstrap REPOSITORY_URL [REF].');
}

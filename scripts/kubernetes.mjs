import { readRelease } from '../src/app.mjs';

export const trustNamespaces = {
  release: 'release-evidence',
  differentSigner: 'release-evidence-other-signer',
};

export function signaturePolicy(namespace, imageRepository, identity) {
  return {
    apiVersion: 'policies.kyverno.io/v1',
    kind: 'ImageValidatingPolicy',
    metadata: { name: 'release-signer-' + namespace },
    spec: {
      failurePolicy: 'Fail',
      validationActions: ['Deny'],
      evaluation: { admission: { enabled: true }, background: { enabled: false } },
      matchConstraints: {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': namespace } },
        resourceRules: [{
          apiGroups: [''],
          apiVersions: ['v1'],
          operations: ['CREATE', 'UPDATE'],
          resources: ['pods'],
        }],
      },
      matchImageReferences: [{ expression: 'true' }],
      credentials: { secrets: ['release-registry'] },
      validationConfigurations: {
        mutateDigest: false,
        required: true,
        verifyDigest: true,
      },
      attestors: [{
        name: 'releaseWorkflow',
        cosign: {
          keyless: {
            identities: [{ issuer: 'https://token.actions.githubusercontent.com', subject: identity }],
          },
        },
      }],
      validations: [{
        expression: 'object.spec.containers.all(container, container.image.startsWith(' +
          JSON.stringify(imageRepository + '@sha256:') + ')) && ' +
          'size(images.containers) > 0 && images.containers.all(image, ' +
          'verifyImageSignatures(image, [attestors.releaseWorkflow]) > 0)',
        message: 'Release Evidence image requires the approved workflow signature',
      }],
    },
  };
}

export function releasePod(namespace, release, name = 'release-evidence') {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, namespace },
    spec: {
      automountServiceAccountToken: false,
      imagePullSecrets: [{ name: 'release-registry' }],
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        seccompProfile: { type: 'RuntimeDefault' },
      },
      containers: [{
        name: 'api',
        image: release.image,
        ports: [{ name: 'http', containerPort: 8080 }],
        env: [
          { name: 'RELEASE_REVISION', value: release.revision },
          { name: 'RELEASE_IMAGE', value: release.image },
          { name: 'RELEASE_RUN_URL', value: release.run_url },
        ],
        readinessProbe: { httpGet: { path: '/healthz', port: 'http' } },
        resources: {
          requests: { cpu: '25m', memory: '32Mi' },
          limits: { cpu: '250m', memory: '128Mi' },
        },
        securityContext: {
          allowPrivilegeEscalation: false,
          capabilities: { drop: ['ALL'] },
          readOnlyRootFilesystem: true,
        },
      }],
    },
  };
}

if (import.meta.main) {
  const [kind, namespace, value, name] = process.argv.slice(2);
  if (!Object.values(trustNamespaces).includes(namespace)) {
    throw new Error('Choose a release acceptance namespace.');
  }
  const release = readRelease(process.env);
  const imageRepository = release.image.split('@')[0];
  if (kind === 'policy') {
    console.log(JSON.stringify(signaturePolicy(namespace, imageRepository, value)));
  } else if (kind === 'pod') {
    console.log(JSON.stringify(releasePod(namespace, readRelease({ ...process.env, RELEASE_IMAGE: value }), name)));
  } else {
    throw new Error('Choose policy or pod.');
  }
}

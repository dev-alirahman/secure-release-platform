import { readRelease } from '../src/app.mjs';
import { predicateTypes, promotionGate, scanPolicy } from './evidence.mjs';

export const trustNamespaces = {
  release: 'release-evidence',
  differentSigner: 'release-evidence-other-signer',
  production: 'release-evidence-production',
};

function workflowAttestor(name, subject) {
  return {
    name,
    cosign: { keyless: { identities: [{ issuer: 'https://token.actions.githubusercontent.com', subject }] } },
  };
}

export function signaturePolicy(namespace, imageRepository, identity, promotionIdentity) {
  const production = namespace === trustNamespaces.production;
  const attestors = [workflowAttestor('releaseWorkflow', identity)];
  const attestations = [
    { name: 'sbom', intoto: { type: predicateTypes.sbom } },
    { name: 'scan', intoto: { type: predicateTypes.scan } },
  ];
  const validations = [{
    expression: '(!has(object.spec.initContainers) || size(object.spec.initContainers) == 0) && ' +
      '(!has(object.spec.ephemeralContainers) || size(object.spec.ephemeralContainers) == 0) && ' +
      'object.spec.containers.all(container, container.image.startsWith(' +
      JSON.stringify(imageRepository + '@sha256:') + ')) && ' +
      'size(images.containers) > 0 && images.containers.all(image, ' +
      'verifyImageSignatures(image, [attestors.releaseWorkflow]) > 0)',
    message: 'Release Evidence image requires the approved workflow signature',
  }, {
    expression: 'images.containers.all(image, verifyAttestationSignatures(image, attestations.sbom, ' +
      '[attestors.releaseWorkflow]) > 0 && extractPayload(image, attestations.sbom).predicate.bomFormat == "CycloneDX")',
    message: 'Release Evidence image requires a signed CycloneDX SBOM',
  }, {
    expression: 'images.containers.all(image, verifyAttestationSignatures(image, attestations.scan, ' +
      '[attestors.releaseWorkflow]) > 0 && ' +
      'extractPayload(image, attestations.scan).predicate.verdict == "pass" && ' +
      'extractPayload(image, attestations.scan).predicate.policy == ' + JSON.stringify(scanPolicy) + ' && ' +
      'timestamp(extractPayload(image, attestations.scan).predicate.scanned_at) <= time.now()' +
      (production ? ')' :
        ' && time.now() - timestamp(extractPayload(image, attestations.scan).predicate.scanned_at) < duration("24h"))'),
    message: production ? 'Release Evidence image requires a passing scan attestation' :
      'Release Evidence image requires a fresh passing scan attestation',
  }];
  if (production) {
    if (!promotionIdentity) throw new Error('Production requires a dedicated promotion signer.');
    attestors.push(workflowAttestor('promotionWorkflow', promotionIdentity));
    attestations.push({ name: 'promotion', intoto: { type: predicateTypes.promotion } });
    validations.push({
      expression: 'images.containers.all(image, verifyAttestationSignatures(image, attestations.promotion, ' +
        '[attestors.promotionWorkflow]) > 0 && extractPayload(image, attestations.promotion).predicate.decision == "approved" && ' +
        'extractPayload(image, attestations.promotion).predicate.gate == ' + JSON.stringify(promotionGate) + ' && ' +
        'size(extractPayload(image, attestations.promotion).predicate.reviewer) > 0 && ' +
        'timestamp(extractPayload(image, attestations.promotion).predicate.evidence_verified_at) <= time.now() && ' +
        'timestamp(extractPayload(image, attestations.promotion).predicate.evidence_verified_at) >= ' +
          'timestamp(extractPayload(image, attestations.scan).predicate.scanned_at) && ' +
        'timestamp(extractPayload(image, attestations.promotion).predicate.evidence_verified_at) - ' +
          'timestamp(extractPayload(image, attestations.scan).predicate.scanned_at) < duration("24h"))',
      message: 'Release Evidence image requires an approved promotion attestation',
    });
  }

  return {
    apiVersion: 'policies.kyverno.io/v1',
    kind: 'ImageValidatingPolicy',
    metadata: { name: 'release-signer-' + namespace },
    spec: {
      failurePolicy: 'Fail',
      webhookConfiguration: { timeoutSeconds: 30 },
      validationActions: ['Deny'],
      evaluation: { admission: { enabled: true }, background: { enabled: false } },
      matchConstraints: {
        namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': namespace } },
        resourceRules: [{
          apiGroups: [''],
          apiVersions: ['v1'],
          operations: ['CREATE', 'UPDATE'],
          resources: ['pods', 'pods/ephemeralcontainers'],
        }],
      },
      matchImageReferences: [{ expression: 'true' }],
      credentials: { secrets: ['release-registry'] },
      validationConfigurations: {
        mutateDigest: false,
        required: true,
        verifyDigest: true,
      },
      attestors,
      attestations,
      validations,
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
    console.log(JSON.stringify(signaturePolicy(namespace, imageRepository, value, name)));
  } else if (kind === 'pod') {
    console.log(JSON.stringify(releasePod(namespace, readRelease({ ...process.env, RELEASE_IMAGE: value }), name)));
  } else {
    throw new Error('Choose policy or pod.');
  }
}

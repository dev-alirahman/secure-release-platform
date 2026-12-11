import { createServer } from 'node:http';

export function readRelease(env) {
  const revision = env.RELEASE_REVISION;
  const image = env.RELEASE_IMAGE;
  const runUrl = env.RELEASE_RUN_URL;

  if (!/^[a-f0-9]{40}$/.test(revision)) {
    throw new Error('RELEASE_REVISION must be a full Git commit SHA.');
  }
  if (!/^ghcr\.io\/[a-z0-9._-]+\/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$/.test(image)) {
    throw new Error('RELEASE_IMAGE must be a GHCR image pinned by digest.');
  }
  if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/actions\/runs\/[1-9][0-9]*$/.test(runUrl)) {
    throw new Error('RELEASE_RUN_URL must be a GitHub Actions run URL.');
  }
  return Object.freeze({ revision, image, run_url: runUrl });
}

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

export function createReleaseHandler(release) {
  let requestCount = 0;
  return (request, response) => {
    const path = request.url.split('?', 1)[0];
    if (request.method === 'GET' && path === '/metrics') {
      response.writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8', 'Cache-Control': 'no-store' });
      return response.end('# HELP release_evidence_http_requests_total HTTP requests excluding scrapes.\n' +
        '# TYPE release_evidence_http_requests_total counter\n' +
        `release_evidence_http_requests_total ${requestCount}\n`);
    }
    requestCount += 1;
    if (path !== '/healthz' && path !== '/v1/release' && path !== '/metrics') {
      return json(response, 404, { error: 'not found' });
    }
    if (request.method !== 'GET') {
      return json(response, 405, { error: 'method not allowed' }, { Allow: 'GET' });
    }
    if (path === '/healthz') {
      return json(response, 200, { status: 'ok' });
    }
    return json(response, 200, release);
  };
}

export function createReleaseServer(release) {
  return createServer(createReleaseHandler(release));
}

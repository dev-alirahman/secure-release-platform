import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createReleaseHandler, createReleaseServer, readRelease } from '../src/app.mjs';

const env = {
  RELEASE_REVISION: 'a'.repeat(40),
  RELEASE_IMAGE: 'ghcr.io/example/release@sha256:' + 'b'.repeat(64),
  RELEASE_RUN_URL: 'https://github.com/example/release/actions/runs/42',
};

test('release metadata accepts an image digest and its Actions run', () => {
  assert.deepEqual(readRelease(env), {
    revision: env.RELEASE_REVISION,
    image: env.RELEASE_IMAGE,
    run_url: env.RELEASE_RUN_URL,
  });
});

test('release metadata rejects short commits, mutable tags and alternate run hosts', () => {
  assert.throws(() => readRelease({ ...env, RELEASE_REVISION: '123' }), /full Git commit SHA/);
  assert.throws(() => readRelease({ ...env, RELEASE_IMAGE: 'ghcr.io/example/release:latest' }), /pinned by digest/);
  assert.throws(() => readRelease({ ...env, RELEASE_RUN_URL: 'https://example.test/run/42' }), /Actions run URL/);
});

test('release HTTP handler returns metadata and rejects unsupported requests', () => {
  const release = readRelease(env);
  const handle = createReleaseHandler(release);
  function request(method, url) {
    const result = {};
    handle({ method, url }, {
      writeHead(status, headers) { Object.assign(result, { status, headers }); },
      end(body) { result.body = body; },
    });
    return result;
  }

  assert.deepEqual(JSON.parse(request('GET', '/v1/release').body), release);
  assert.equal(request('GET', '/healthz').status, 200);
  assert.equal(request('GET', '/other').status, 404);
  assert.equal(request('POST', '/v1/release').status, 405);
  const metrics = request('GET', '/metrics');
  assert.match(metrics.headers['Content-Type'], /^text\/plain; version=0.0.4/);
  assert.match(metrics.body, /^release_evidence_http_requests_total 4$/m);
  assert.match(request('GET', '/metrics').body, /^release_evidence_http_requests_total 4$/m);
});

test('the HTTP API serves health and deployment metadata, and rejects unknown operations', async (t) => {
  const server = createReleaseServer(readRelease(env));
  const ready = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await ready;
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const release = await fetch(base + '/v1/release');
  assert.equal(release.status, 200);
  assert.equal(release.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await release.json(), readRelease(env));
  assert.equal((await fetch(base + '/other')).status, 404);
  const write = await fetch(base + '/v1/release', { method: 'POST' });
  assert.equal(write.status, 405);
  assert.equal(write.headers.get('allow'), 'GET');
});

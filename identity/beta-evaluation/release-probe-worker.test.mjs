import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, createLocalJWKSet, SignJWT, jwtVerify } from 'jose';
import { createReleaseProbe } from './release-probe-worker.mjs';
import { verifyAuthReleaseHealth } from './release-health.mjs';

const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'rg-auth-release-health';
const claims = {
  repository_id: '1457204041', repository: 'pekay23/raymond-gray-auth', ref: 'refs/heads/main',
  event_name: 'push', environment: 'auth-production',
  workflow_ref: 'pekay23/raymond-gray-auth/.github/workflows/auth-cloudflare-production.yml@refs/heads/main',
  sha: 'a'.repeat(40),
};
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...await exportJWK(publicKey), kid: 'synthetic' };
const keys = createLocalJWKSet({ keys: [jwk] });
const sign = (changes = {}, aud = audience) => new SignJWT({ ...claims, ...changes })
  .setProtectedHeader({ alg: 'RS256', kid: 'synthetic' }).setIssuer(issuer).setAudience(aud).setExpirationTime('2m').sign(privateKey);
const probe = createReleaseProbe({ verify: token => jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'] }) });
const request = token => new Request('https://probe.example/verify', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
const healthy = async req => {
  assert.equal(req.method, 'GET');
  assert.equal(req.headers.has('authorization'), false);
  assert.equal(req.headers.has('cookie'), false);
  const path = new URL(req.url).pathname;
  if (path.endsWith('/readiness')) return new Response(null);
  if (path.endsWith('/get-session')) return Response.json(null);
  return Response.json({ issuer: 'https://auth.raymond-gray.org/api/auth', authorization_endpoint: 'https://auth.raymond-gray.org/authorize', token_endpoint: 'https://auth.raymond-gray.org/token' });
};

test('only the production release workflow can inspect fixed anonymous checks', async () => {
  const env = { AUTH: { fetch: healthy } };
  assert.equal((await probe.fetch(request(await sign()), env)).status, 200);
  for (const token of [await sign({ repository_id: 'other' }), await sign({ ref: 'refs/heads/other' }),
    await sign({ environment: 'auth-staging' })]) {
    assert.equal((await probe.fetch(request(token), env)).status, 403);
  }
  for (const token of [await sign({}, 'wrong-audience'), 'invalid-token-value-1234567890']) {
    assert.equal((await probe.fetch(request(token), env)).status, 401);
  }
  assert.equal((await probe.fetch(new Request('https://probe.example/verify?path=other', { method: 'POST' }), env)).status, 404);
});

test('unhealthy upstream fails closed without returning upstream content', async () => {
  const quickProbe = createReleaseProbe({ verify: token => jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'] }), health: options => verifyAuthReleaseHealth({ ...options, attempts: 1 }) });
  const response = await quickProbe.fetch(request(await sign()), { AUTH: { fetch: async () => new Response('private', { status: 503 }) } });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { healthy: false });
});

test('only the dedicated main-branch monitoring workflow may use scheduled health checks', async () => {
  const monitor = {
    event_name: 'schedule',
    environment: 'auth-monitoring',
    workflow_ref: 'pekay23/raymond-gray-auth/.github/workflows/auth-health-monitor.yml@refs/heads/main',
  };
  const env = { AUTH: { fetch: healthy } };
  for (const event_name of ['schedule', 'workflow_dispatch']) {
    const result = await probe.fetch(request(await sign({ ...monitor, event_name })), env);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), { healthy: true });
  }
  for (const changes of [
    { ...monitor, event_name: 'push' },
    { ...monitor, environment: 'auth-production' },
    { ...monitor, ref: 'refs/heads/other' },
    { ...monitor, repository_id: 'other' },
    { ...monitor, workflow_ref: claims.workflow_ref },
    { ...monitor, event_name: 'pull_request' },
  ]) {
    assert.equal((await probe.fetch(request(await sign(changes)), env)).status, 403);
  }
});

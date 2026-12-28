import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAuthReleaseHealth } from './verify-auth-release-health.mjs';

const origin = 'https://auth.raymond-gray.org';
function healthy(url) {
  if (url.endsWith('/readiness')) return new Response(null);
  if (url.endsWith('/get-session')) return Response.json(null);
  return Response.json({ issuer: `${origin  }/api/auth`, authorization_endpoint: `${origin  }/authorize`, token_endpoint: `${origin  }/token` });
}
test('checks schema, anonymous session and discovery and retries transient failures', async () => {
  let calls = 0, delays = 0;
  await verifyAuthReleaseHealth({ attempts: 2, delay: async () => { delays++; }, fetcher: async url => ++calls === 1 ? new Response(null, { status: 503 }) : healthy(url) });
  assert.equal(calls, 4);
  assert.equal(delays, 1);
});
test('edge challenges fail closed without exposing response bodies', async () => {
  await assert.rejects(verifyAuthReleaseHealth({ attempts: 1, fetcher: async () => new Response('private', { status: 403, headers: { 'cf-mitigated': 'challenge' } }) }), /HTTP 403 \(edge challenge\)/);
});
test('rejects malformed sessions and untrusted discovery', async () => {
  await assert.rejects(verifyAuthReleaseHealth({ attempts: 1, fetcher: async url => url.endsWith('/get-session') ? Response.json({ user: 'unexpected' }) : healthy(url) }), /unexpected response/);
  await assert.rejects(verifyAuthReleaseHealth({ attempts: 1, fetcher: async url => url.endsWith('openid-configuration') ? Response.json({ issuer: 'https://other.example' }) : healthy(url) }), /unexpected response/);
});

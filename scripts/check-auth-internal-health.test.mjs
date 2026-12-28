import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyInternalHealth } from './check-auth-internal-health.mjs';

const env = {
  ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/token',
  ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'synthetic-request-token',
};
const base = {
  repository_id: '1457204041', repository: 'pekay23/raymond-gray-auth',
  ref: 'refs/heads/main', sha: 'a'.repeat(40), aud: 'rg-auth-release-health',
};
const release = {
  ...base, event_name: 'push', environment: 'auth-production',
  workflow_ref: 'pekay23/raymond-gray-auth/.github/workflows/auth-cloudflare-production.yml@refs/heads/main',
};
const monitor = {
  ...base, event_name: 'schedule', environment: 'auth-monitoring',
  workflow_ref: 'pekay23/raymond-gray-auth/.github/workflows/auth-health-monitor.yml@refs/heads/main',
};

function fixture(claims, healthy = true) {
  const calls = [];
  const token = `header.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  const fetcher = async (url, options) => {
    calls.push(String(url));
    if (calls.length === 1) {
      assert.equal(new URL(url).searchParams.get('audience'), base.aud);
      return Response.json({ value: token });
    }
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.authorization, `Bearer ${token}`);
    return Response.json({ healthy }, { status: healthy ? 200 : 503 });
  };
  return { calls, fetcher };
}

test('release and monitoring use only their expected OIDC claims', async () => {
  for (const [claims, isMonitor] of [[release, false], [monitor, true], [{ ...monitor, event_name: 'workflow_dispatch' }, true]]) {
    const f = fixture(claims);
    await verifyInternalHealth({ env, fetcher: f.fetcher, monitor: isMonitor });
    assert.equal(f.calls.length, 2);
  }
  for (const [claims, isMonitor] of [[monitor, false], [release, true], [{ ...monitor, ref: 'refs/heads/other' }, true],
    [{ ...monitor, event_name: 'pull_request' }, true], [{ ...release, sha: '' }, false]]) {
    const f = fixture(claims);
    await assert.rejects(verifyInternalHealth({ env, fetcher: f.fetcher, monitor: isMonitor }), /claims do not match/);
    assert.equal(f.calls.length, 1);
  }
});

test('unhealthy probes and missing OIDC configuration fail closed', async () => {
  const f = fixture(monitor, false);
  await assert.rejects(verifyInternalHealth({ env, fetcher: f.fetcher, monitor: true }), /HTTP 503/);
  await assert.rejects(verifyInternalHealth({ env: {}, fetcher: f.fetcher }), /OIDC is unavailable/);
  assert.equal(f.calls.length, 2);
});

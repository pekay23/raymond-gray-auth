import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createEvaluationHandler } from './handler.mjs';

const origin = 'http://127.0.0.1:4300';
function fixture({ fresh = true, authenticated = true, twoFactorEnabled = true, passkeys = true, recentLogin = true } = {}) {
  let forwarded = 0;
  const auth = {
    api: { getSession: async () => authenticated ? { user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled }, session: { createdAt: new Date(Date.now() - (recentLogin ? 0 : 16 * 60_000)).toISOString(), twoFactorVerified: fresh, twoFactorVerifiedAt: fresh ? new Date().toISOString() : null } } : null, setPassword: async () => { forwarded++; }, adminCreateOAuthClient: async () => { forwarded++; return Response.json({ ok: true }); } },
    handler: async () => { forwarded++; return new Response('forwarded'); },
  };
  return { handler: createEvaluationHandler({ auth, pool: {}, origin, digestKey: 'synthetic', availableProviders: ['google'], availablePasskeys: passkeys, ownerEmail: 'owner@example.test' }), calls: () => forwarded };
}

test('explicit linking requires fresh MFA and a same-origin POST', async () => {
  const protectedHandler = fixture({ fresh: false });
  const denied = await protectedHandler.handler(new Request(`${origin}/api/auth/link-social`, { method: 'POST', headers: { origin } }));
  assert.equal(denied.status, 403);
  assert.equal(protectedHandler.calls(), 0);

  const freshHandler = fixture();
  const wrongOrigin = await freshHandler.handler(new Request(`${origin}/api/auth/link-social`, { method: 'POST', headers: { origin: 'https://attacker.example' } }));
  assert.equal(wrongOrigin.status, 403);
  assert.equal(freshHandler.calls(), 0);
  const accepted = await freshHandler.handler(new Request(`${origin}/api/auth/link-social`, { method: 'POST', headers: { origin } }));
  assert.equal(accepted.status, 200);
  assert.equal(freshHandler.calls(), 1);
});

test('social login callbacks are not blocked by a stale pre-existing session', async () => {
  const anonymous = fixture({ authenticated: false });
  assert.equal((await anonymous.handler(new Request(`${origin}/api/auth/callback/google`))).status, 200);
  assert.equal(anonymous.calls(), 1);
  const stale = fixture({ fresh: false });
  assert.equal((await stale.handler(new Request(`${origin}/api/auth/callback/google`))).status, 200);
  assert.equal(stale.calls(), 1);
  const fresh = fixture();
  assert.equal((await fresh.handler(new Request(`${origin}/api/auth/callback/google`))).status, 200);
  assert.equal(fresh.calls(), 1);
});

test('provider capability response exposes no client credentials', async () => {
  const f = fixture();
  const response = await f.handler(new Request(`${origin}/evaluation/capabilities`));
  const body = await response.json(); assert.deepEqual(body.providers, ['google']); assert.equal(body.passkeys, true); assert.ok(body.csrfToken);
  assert.match(response.headers.get('cache-control'), /no-store/);
});

test('factor removal, recovery-code rotation, and passkey changes require fresh same-origin MFA', async () => {
  const paths = [
    ['/api/auth/two-factor/disable', 'POST'],
    ['/api/auth/two-factor/generate-backup-codes', 'POST'],
    ['/api/auth/passkey/generate-register-options', 'GET'],
    ['/api/auth/passkey/list-user-passkeys', 'GET'],
    ['/api/auth/passkey/verify-registration', 'POST'],
    ['/api/auth/passkey/delete-passkey', 'POST'],
    ['/api/auth/passkey/update-passkey', 'POST'],
  ];
  for (const [path, method] of paths) {
    const stale = fixture({ fresh: false });
    const headers = method === 'GET' ? { origin } : { origin };
    assert.equal((await stale.handler(new Request(`${origin}${path}`, { method, headers }))).status, 403, `${path} rejects stale MFA`);
    assert.equal(stale.calls(), 0, `${path} is not forwarded when stale`);

    const fresh = fixture();
    assert.equal((await fresh.handler(new Request(`${origin}${path}`, { method, headers }))).status, 200, `${path} accepts fresh MFA`);
    assert.equal(fresh.calls(), 1);
  }
  const crossOriginGet = fixture();
  assert.equal((await crossOriginGet.handler(new Request(`${origin}/api/auth/passkey/generate-register-options`, { method: 'GET', headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' } }))).status, 403);
  assert.equal(crossOriginGet.calls(), 0);
  const crossOriginList = fixture();
  assert.equal((await crossOriginList.handler(new Request(`${origin}/api/auth/passkey/list-user-passkeys`, { method: 'GET', headers: { origin: 'https://attacker.example', 'sec-fetch-site': 'cross-site' } }))).status, 403);
  assert.equal(crossOriginList.calls(), 0);
  const crossOrigin = fixture();
  assert.equal((await crossOrigin.handler(new Request(`${origin}/api/auth/two-factor/disable`, { method: 'POST', headers: { origin: 'https://attacker.example' } }))).status, 403);
  assert.equal(crossOrigin.calls(), 0);
});

test('unenrolled accounts can manage passkeys after a recent login', async () => {
  for (const path of ['/api/auth/passkey/generate-register-options', '/api/auth/passkey/list-user-passkeys', '/api/auth/passkey/verify-registration', '/api/auth/passkey/delete-passkey', '/api/auth/passkey/update-passkey']) {
    const method = path.endsWith('options') || path.endsWith('passkeys') ? 'GET' : 'POST';
    const headers = { origin };
    const recent = fixture({ twoFactorEnabled: false, fresh: false });
    assert.equal((await recent.handler(new Request(`${origin}${path}`, { method, headers }))).status, 200);
    const stale = fixture({ twoFactorEnabled: false, fresh: false, recentLogin: false });
    assert.equal((await stale.handler(new Request(`${origin}${path}`, { method, headers }))).status, 403);
    const missing = fixture({ authenticated: false });
    assert.equal((await missing.handler(new Request(`${origin}${path}`, { method, headers }))).status, 403);
  }
});

test('initial MFA enrollment remains available but re-enrollment requires fresh MFA', async () => {
  const initial = fixture({ authenticated: true, twoFactorEnabled: false, fresh: false });
  assert.equal((await initial.handler(new Request(`${origin}/api/auth/two-factor/enable`, { method: 'POST', headers: { origin } }))).status, 200);
  assert.equal(initial.calls(), 1);

  const staleLogin = fixture({ twoFactorEnabled: false, recentLogin: false });
  assert.equal((await staleLogin.handler(new Request(`${origin}/api/auth/two-factor/enable`, { method: 'POST', headers: { origin } }))).status, 403);
  assert.equal(staleLogin.calls(), 0);

  const unauthenticated = fixture({ authenticated: false, twoFactorEnabled: false });
  assert.equal((await unauthenticated.handler(new Request(`${origin}/api/auth/two-factor/enable`, { method: 'POST', headers: { origin } }))).status, 401);
  assert.equal(unauthenticated.calls(), 0);

  const reEnrollStale = fixture({ twoFactorEnabled: true, fresh: false });
  assert.equal((await reEnrollStale.handler(new Request(`${origin}/api/auth/two-factor/enable`, { method: 'POST', headers: { origin } }))).status, 403);
  assert.equal(reEnrollStale.calls(), 0);
});

test('OAuth client creation requires fresh same-origin MFA', async () => {
  const path = '/api/auth/admin/oauth2/create-client';
  const body = JSON.stringify({ redirect_uris: ['https://vmms.example.test/callback'], post_logout_redirect_uris: ['https://vmms.example.test/logout'], application_type: 'web', token_endpoint_auth_method: 'client_secret_basic', require_pkce: true, skip_consent: false, enable_end_session: true, grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email' });
  const stale = fixture({ fresh: false });
  assert.equal((await stale.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body }))).status, 403);
  assert.equal(stale.calls(), 0);
  const crossOrigin = fixture();
  assert.equal((await crossOrigin.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin: 'https://attacker.example', 'content-type': 'application/json' }, body }))).status, 403);
  assert.equal(crossOrigin.calls(), 0);
  const fresh = fixture();
  assert.equal((await fresh.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body }))).status, 200);
  assert.equal(fresh.calls(), 1);
});

test('setting an email password requires a verified account, fresh MFA, same-origin JSON, and a bounded password', async () => {
  const path = '/api/auth/managed/account/set-password';
  const payload = JSON.stringify({ newPassword: 'synthetic-password-1234' });
  const unauthenticated = fixture({ authenticated: false });
  assert.equal((await unauthenticated.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: payload }))).status, 401);
  assert.equal(unauthenticated.calls(), 0);

  const stale = fixture({ fresh: false });
  assert.equal((await stale.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: payload }))).status, 403);
  assert.equal(stale.calls(), 0);

  const crossOrigin = fixture();
  assert.equal((await crossOrigin.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin: 'https://attacker.example', 'content-type': 'application/json' }, body: payload }))).status, 403);
  assert.equal(crossOrigin.calls(), 0);

  const invalid = fixture();
  assert.equal((await invalid.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ newPassword: 'too-short' }) }))).status, 400);
  assert.equal(invalid.calls(), 0);

  const accepted = fixture();
  const response = await accepted.handler(new Request(`${origin}${path}`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: payload }));
  assert.equal(response.status, 200);
  assert.equal(accepted.calls(), 1);
});

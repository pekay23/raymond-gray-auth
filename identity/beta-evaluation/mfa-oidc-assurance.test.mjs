import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { base32 } from '@better-auth/utils/base32';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createEvaluationAuth } from './auth.mjs';

test('confidential OIDC client receives signed MFA assurance only after TOTP', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55449 });
  let service, started = false;
  const origin = 'http://127.0.0.1:4300';
  const post = (path, body, cookie = '') => service.auth.handler(new Request(`${origin}/api/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin, cookie }, body: JSON.stringify(body),
  }));
  const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  try {
    await server.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55449/identity_evaluation' }, { requireMfa: true, clientPrivileges: async () => true });
    const context = await service.auth.$context;
    await context.runMigrations();
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'synthetic@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-password-123') });
    const login = () => post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    const first = await login(); assert.equal(first.status, 200);
    const enable = await post('two-factor/enable', { password: 'synthetic-password-123' }, cookies(first));
    assert.equal(enable.status, 200);
    const { totpURI } = await enable.json();
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const code = async () => (await service.auth.api.generateTOTP({ body: { secret } })).code;
    const enrolled = await post('two-factor/verify-totp', { code: await code() }, cookies(first));
    assert.equal(enrolled.status, 200);
    const pending = await login(); assert.equal((await pending.json()).twoFactorRedirect, true);
    const verified = await post('two-factor/verify-totp', { code: await code() }, cookies(pending));
    assert.equal(verified.status, 200);
    const cookie = cookies(verified);
    const session = await service.auth.api.getSession({ headers: new Headers({ cookie }) });
    assert.equal(session.session.twoFactorVerified, true);
    assert.ok(session.session.twoFactorVerifiedAt);
    const client = await service.auth.api.adminCreateOAuthClient({ headers: new Headers({ cookie, origin }), body: {
      client_name: 'Synthetic VMMS', redirect_uris: ['https://vmms.example.test/api/v1/auth/oidc/callback'],
      token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid', skip_consent: true, require_pkce: true,
    }});
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', scope: 'openid', state: 'synthetic-state', nonce: 'synthetic-nonce', acr_values: 'urn:raymond-gray:auth:mfa', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
    const authorize = await service.auth.handler(new Request(`${origin}/api/auth/oauth2/authorize?${params}`, { headers: { cookie } }));
    assert.equal(authorize.status, 302);
    const codeValue = new URL(authorize.headers.get('location')).searchParams.get('code');
    assert.ok(codeValue, 'fresh MFA must permit authorization');
    const response = await service.auth.handler(new Request(`${origin}/api/auth/oauth2/token`, { method: 'POST', headers: {
      'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString('base64')}`,
    }, body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', code: codeValue, code_verifier: verifier }) }));
    assert.equal(response.status, 200);
    const { id_token } = await response.json();
    const metadata = await (await service.auth.handler(new Request(`${origin}/api/auth/.well-known/openid-configuration`))).json();
    assert.ok(metadata.acr_values_supported.includes('urn:raymond-gray:auth:mfa'));
    const jwks = await (await service.auth.handler(new Request(metadata.jwks_uri))).json();
    const { payload } = await jwtVerify(id_token, createLocalJWKSet(jwks), { issuer: metadata.issuer, audience: client.client_id });
    assert.equal(payload.nonce, 'synthetic-nonce');
    assert.equal(payload.acr, 'urn:raymond-gray:auth:mfa');
    assert.ok(payload.amr?.includes('mfa'));
  } finally {
    if (service) await service.close();
    if (started) await server.stop();
    await db.close();
  }
});

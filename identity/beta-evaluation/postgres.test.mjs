import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createHash, randomBytes } from 'node:crypto';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createEvaluationAuth } from './auth.mjs';

test('PGlite-backed auth performs synthetic PKCE login and rejects public registration', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const postgres = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55438 });
  let started = false;
  let service;
  try {
    await postgres.start();
    started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55438/identity_evaluation' }, { clientPrivileges: async () => true });
    await (await service.auth.$context).runMigrations();
    const signup = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/sign-up/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4300' },
      body: JSON.stringify({ name: 'Synthetic', email: 'synthetic@example.test', password: 'synthetic-password-123' }),
    }));
    const signupBody = await signup.json();
    assert.equal(signup.status, 400);
    assert.equal(signupBody.code, 'EMAIL_PASSWORD_SIGN_UP_DISABLED');
    const context = await service.auth.$context;
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'synthetic@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-password-123') });
    const login = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/sign-in/email', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4300' },
      body: JSON.stringify({ email: 'synthetic@example.test', password: 'synthetic-password-123' }),
    }));
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    assert.ok(cookie);
    const session = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie } }));
    assert.equal((await session.json()).user.id, user.id);
    const confidential = await service.auth.api.adminCreateOAuthClient({
      headers: new Headers({ cookie, origin: 'http://127.0.0.1:4300' }),
      body: { client_name: 'Synthetic VMMS', redirect_uris: ['https://vmms.example.test/api/v1/auth/oidc/callback'], token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid', skip_consent: true, require_pkce: true },
    });
    assert.ok(confidential.client_id);
    assert.ok(confidential.client_secret);
    const confidentialVerifier = randomBytes(32).toString('base64url');
    const confidentialParams = new URLSearchParams({ response_type: 'code', client_id: confidential.client_id, redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', scope: 'openid', state: 'vmms-state', nonce: 'vmms-nonce', code_challenge: createHash('sha256').update(confidentialVerifier).digest('base64url'), code_challenge_method: 'S256' });
    const confidentialAuthorize = await service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/oauth2/authorize?${confidentialParams}`, { headers: { cookie } }));
    assert.equal(confidentialAuthorize.status, 302);
    const confidentialCode = new URL(confidentialAuthorize.headers.get('location')).searchParams.get('code');
    assert.ok(confidentialCode);
    const basic = Buffer.from(`${confidential.client_id}:${confidential.client_secret}`).toString('base64');
    const confidentialToken = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', code: confidentialCode, code_verifier: confidentialVerifier }),
    }));
    assert.equal(confidentialToken.status, 200, JSON.stringify(await confidentialToken.clone().json()));
    const confidentialTokens = await confidentialToken.json();
    assert.ok(confidentialTokens.id_token);
    // Seed a synthetic public client only for protocol evaluation; production web clients are confidential.
    await context.adapter.create({ model: 'oauthClient', data: {
      clientId: 'synthetic-client', redirectUris: ['http://127.0.0.1:4400/callback'],
      tokenEndpointAuthMethod: 'none', applicationType: 'native', grantTypes: ['authorization_code'],
      responseTypes: ['code'], scopes: ['openid'], skipConsent: true, requirePKCE: true,
    } });
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const params = new URLSearchParams({ response_type: 'code', client_id: 'synthetic-client', redirect_uri: 'http://127.0.0.1:4400/callback', scope: 'openid', state: 'synthetic-state', nonce: 'synthetic-nonce', code_challenge: challenge, code_challenge_method: 'S256' });
    const authorize = await service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/oauth2/authorize?${params}`, { headers: { cookie } }));
    assert.equal(authorize.status, 302);
    const callback = new URL(authorize.headers.get('location'));
    assert.equal(callback.origin, 'http://127.0.0.1:4400');
    assert.equal(callback.searchParams.get('state'), 'synthetic-state');
    assert.ok(callback.searchParams.get('code'));
    const token = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'synthetic-client', redirect_uri: 'http://127.0.0.1:4400/callback', code: callback.searchParams.get('code'), code_verifier: verifier }),
    }));
    assert.equal(token.status, 200, JSON.stringify(await token.clone().json()));
    const tokens = await token.json();
    assert.ok(tokens.id_token);
    const replay = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'synthetic-client', redirect_uri: 'http://127.0.0.1:4400/callback', code: callback.searchParams.get('code'), code_verifier: verifier }),
    }));
    assert.equal(replay.status, 400);
    const discovery = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/.well-known/openid-configuration'));
    assert.equal(discovery.status, 200);
    const metadata = await discovery.json();
    assert.equal(metadata.registration_endpoint, undefined);
    assert.ok(metadata.code_challenge_methods_supported.includes('S256'));
    assert.equal(new URL(metadata.issuer).origin, 'http://127.0.0.1:4300');
    const jwksResponse = await service.auth.handler(new Request(metadata.jwks_uri));
    assert.equal(jwksResponse.status, 200);
    const keys = createLocalJWKSet(await jwksResponse.json());
    const { payload } = await jwtVerify(tokens.id_token, keys, { issuer: metadata.issuer, audience: 'synthetic-client' });
    assert.equal(payload.sub, user.id);
    assert.equal(payload.nonce, 'synthetic-nonce');
    const confidentialClaims = await jwtVerify(confidentialTokens.id_token, keys, { issuer: metadata.issuer, audience: confidential.client_id });
    assert.equal(confidentialClaims.payload.sub, user.id);
    assert.equal(confidentialClaims.payload.nonce, 'vmms-nonce');
    const anotherAuthorize = await service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/oauth2/authorize?${confidentialParams}`, { headers: { cookie } }));
    const anotherCode = new URL(anotherAuthorize.headers.get('location')).searchParams.get('code');
    assert.ok(anotherCode);
    const badSecret = Buffer.from(`${confidential.client_id}:incorrect-synthetic-secret`).toString('base64');
    const rejectedClient = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${badSecret}` },
      body: new URLSearchParams({ grant_type: 'authorization_code', redirect_uri: 'https://vmms.example.test/api/v1/auth/oidc/callback', code: anotherCode, code_verifier: confidentialVerifier }),
    }));
    assert.ok(rejectedClient.status >= 400 && rejectedClient.status < 500);
    const hostile = new URLSearchParams(params);
    hostile.set('redirect_uri', 'http://127.0.0.1:4400/other');
    const denied = await service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/oauth2/authorize?${hostile}`, { headers: { cookie } }));
    assert.notEqual(denied.headers.get('location'), 'http://127.0.0.1:4400/other');
    if (denied.headers.get('location')) assert.notEqual(new URL(denied.headers.get('location'), 'http://127.0.0.1:4300').pathname, '/other');
    const secondAuthorize = await service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/oauth2/authorize?${params}`, { headers: { cookie } }));
    const secondCode = new URL(secondAuthorize.headers.get('location')).searchParams.get('code');
    assert.ok(secondCode);
    const wrongVerifier = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'synthetic-client', redirect_uri: 'http://127.0.0.1:4400/callback', code: secondCode, code_verifier: randomBytes(32).toString('base64url') }),
    }));
    assert.equal(wrongVerifier.status, 400);
    // Expired provider sessions cannot authenticate, even with the original cookie.
    await service.pool.query('update "session" set "expiresAt"=now()-interval \'1 minute\' where "userId"=$1', [user.id]);
    const expired = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie } }));
    assert.equal(await expired.json(), null);
  } finally {
    if (service) await service.close();
    if (started) await postgres.stop();
    await db.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { betterAuth } from 'better-auth';
import { jwt, twoFactor } from 'better-auth/plugins';
import { oauthProvider } from '@better-auth/oauth-provider';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { createLocalJWKSet, decodeProtectedHeader } from 'jose';
import { employeeServiceVerifier, employeeVerifiedSession } from '../../provisioning/src/employee-trust.mjs';
import pg from 'pg';

test('maintained provider issues a bounded employee service token and validates a linked session', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55470 });
  const pool = new pg.Pool({ connectionString: 'postgresql://synthetic:synthetic@127.0.0.1:55470/identity_evaluation', max: 1 });
  try {
    await socket.start();
    const origin = 'http://localhost:55470';
    const issuer = `${origin  }/api/auth`, audience = 'https://provisioning.example.test';
    const auth = betterAuth({
      baseURL: origin, database: pool, secret: 'synthetic-employee-provider-test-only-not-a-real-secret',
      telemetry: { enabled: false }, emailAndPassword: { enabled: true },
      session: { additionalFields: {
        twoFactorVerified: { type: 'boolean', defaultValue: false, input: false },
        twoFactorVerifiedAt: { type: 'date', required: false, input: false },
      } },
      databaseHooks: { session: { create: { before: async (session, ctx) => {
        const verified = ctx?.path?.startsWith('/two-factor/verify-') ?? false;
        return { data: { ...session, twoFactorVerified: verified, twoFactorVerifiedAt: verified ? new Date() : null } };
      } } } },
      plugins: [jwt({ disableSettingJwtHeader: true }), twoFactor({ allowPasswordless: true }), oauthProvider({
        loginPage: '/sign-in', consentPage: '/consent',
        scopes: ['openid', 'profile', 'email', 'employee.invitations'],
        resources: [{ identifier: audience, allowedScopes: ['employee.invitations'], accessTokenTtl: 300 }],
        m2mAccessTokenExpiresIn: 300, allowDynamicClientRegistration: false,
      })],
    });
    const context = await auth.$context;
    await context.runMigrations();
    const secret = randomBytes(32).toString('base64url');
    await context.adapter.create({ model: 'oauthClient', data: {
      clientId: 'synthetic-vmms-worker', clientSecret: createHash('sha256').update(secret).digest('base64url'),
      tokenEndpointAuthMethod: 'client_secret_post', applicationType: 'web',
      grantTypes: ['client_credentials'], clientCredentialsScopes: ['employee.invitations'],
      redirectUris: [], name: 'Synthetic worker',
    } });
    await context.adapter.create({ model: 'oauthResource', data: { identifier: audience, name: 'Synthetic provisioning', accessTokenTtl: 300, allowedScopes: ['employee.invitations'] } });
    await context.adapter.create({ model: 'oauthClientResource', data: { clientId: 'synthetic-vmms-worker', resourceId: audience, createdAt: new Date() } });
    const tokenRequest = (scope, resource = audience, clientSecret = secret) => auth.handler(new Request(`${issuer  }/oauth2/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: 'synthetic-vmms-worker',
        client_secret: clientSecret, scope, resource }),
    }));
    const response = await tokenRequest('employee.invitations');
    if (response.status !== 200) { const error = await response.json(); throw Error(`token request rejected: ${  error.error  } ${  error.error_description}`); }
    const { access_token: token } = await response.json();
    const keysResponse = await auth.handler(new Request(`${issuer  }/jwks`));
    assert.equal(keysResponse.status, 200);
    const verify = employeeServiceVerifier({ issuer, audience, clientId: 'synthetic-vmms-worker',
      jwks: createLocalJWKSet(await keysResponse.json()) });
    assert.equal(decodeProtectedHeader(token).alg, 'EdDSA');
    assert.deepEqual(await verify(`Bearer ${  token}`), { subject: 'synthetic-vmms-worker' });
    await assert.rejects(employeeServiceVerifier({ issuer, audience: 'wrong', clientId: 'synthetic-vmms-worker',
      jwks: createLocalJWKSet(await (await auth.handler(new Request(`${issuer  }/jwks`))).json()) })(`Bearer ${  token}`));
    assert.notEqual((await tokenRequest('admin')).status, 200);
    assert.notEqual((await tokenRequest('employee.invitations', audience, 'wrong')).status, 200);
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'employee@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id,
      password: await context.password.hash('synthetic-password-123') });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'google', accountId: 'synthetic-google-subject' });
    const login = await auth.handler(new Request(`${issuer  }/sign-in/email`, { method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'employee@example.test', password: 'synthetic-password-123' }) }));
    assert.equal(login.status, 200);
    const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const post = (path, body, cookie) => auth.handler(new Request(`${issuer  }/${  path}`, {
      method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    const hasGoogleAccount = async id => (await pool.query('select 1 from account where "userId"=$1 and "providerId"=$2', [id, 'google'])).rowCount === 1;
    const resolveSubject = async session => session.user.id;
    const adapter = employeeVerifiedSession({ auth, issuer, resolveSubject, hasGoogleAccount });
    assert.equal(await adapter({ headers: { cookie: cookies(login) } }), null);
    const enrollment = await post('two-factor/enable', { password: 'synthetic-password-123' }, cookies(login));
    assert.equal(enrollment.status, 200);
    const { totpURI } = await enrollment.json();
    const totpSecret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const verified = await post('two-factor/verify-totp', { code: await createOTP(totpSecret).totp() }, cookies(login));
    assert.equal(verified.status, 200);
    const cookie = cookies(verified);
    const session = await employeeVerifiedSession({ auth, issuer, resolveSubject, hasGoogleAccount })({ headers: { cookie } });
    assert.deepEqual(session, { issuer, subject: user.id, email: 'employee@example.test', emailVerified: true });
    assert.equal(await employeeVerifiedSession({ auth, issuer, resolveSubject, hasGoogleAccount })({ headers: {} }), null);
  } finally {
    await pool.end();
    await socket.stop().catch(() => {});
    await db.close();
  }
});

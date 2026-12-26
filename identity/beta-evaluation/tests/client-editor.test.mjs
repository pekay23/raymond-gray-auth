import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from '../auth.mjs';

test('provider supports editing and rotating a newly owned synthetic client', { timeout: 30000 }, async () => {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55459 });
  let service;
  try {
    await server.start();
    const origin = 'http://127.0.0.1:4300';
    service = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN: origin, IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55459/identity_evaluation' });
    const ctx = await service.auth.$context;
    await ctx.runMigrations();
    const user = await ctx.internalAdapter.createUser({ name: 'Synthetic', email: 'editor@example.test', emailVerified: true });
    await ctx.internalAdapter.createAccount({ userId: user.id, accountId: user.id, providerId: 'credential', password: await ctx.password.hash('synthetic-password-123') });
    const login = await service.auth.handler(new Request(`${origin  }/api/auth/sign-in/email`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email, password: 'synthetic-password-123' }) }));
    const headers = new Headers({ origin, cookie: login.headers.getSetCookie().map(c => c.split(';')[0]).join('; ') });
    const client = await service.auth.api.adminCreateOAuthClient({ headers, body: { client_name: 'Synthetic app', redirect_uris: [`${origin  }/callback`], application_type: 'native', token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email', require_pkce: true, enable_end_session: true, skip_consent: false } });
    assert.ok(client.client_id);
    const updated = await service.auth.api.adminUpdateOAuthClient({ headers, body: { client_id: client.client_id, update: { client_name: 'Updated synthetic app', redirect_uris: [`${origin  }/callback2`] } } });
    assert.equal(updated.client_name, 'Updated synthetic app');
    const rotated = await service.auth.api.rotateClientSecret({ headers, body: { client_id: client.client_id } });
    assert.ok(rotated.client_secret);
    assert.notEqual(rotated.client_secret, client.client_secret);
  } finally {
    if (service) await service.close();
    await server.stop();
    await db.close();
  }
});

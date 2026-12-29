import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';

test('password reset uses a single-use link and revokes existing sessions', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55440 });
  let service, started = false, resetUrl, finishDelivery;
  const tasks = [];
  const delivery = new Promise(resolve => { finishDelivery = resolve; });
  const origin = 'http://127.0.0.1:4300';
  try {
    await socket.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55440/identity_evaluation' }, {
      includeOAuth: false, backgroundTask: task => tasks.push(task),
      sendResetPassword: async ({ url }) => { resetUrl = url; await delivery; },
    });
    const context = await service.auth.$context;
    await context.runMigrations();
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'reset@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-old-password') });
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin });
    const post = (path, body, cookie = '') => handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    }));
    const login = await post('sign-in/email', { email: 'reset@example.test', password: 'synthetic-old-password' });
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const enable = await post('two-factor/enable', { password: 'synthetic-old-password' }, cookie);
    assert.equal(enable.status, 200);
    const { totpURI } = await enable.json();
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code }, cookie)).status, 200);
    const request = email => post('request-password-reset', { email, redirectTo: `${origin}/reset-password` });
    assert.equal((await request('missing@example.test')).status, 200);
    assert.equal(resetUrl, undefined);
    assert.equal((await request('reset@example.test')).status, 200);
    assert.ok(resetUrl);
    assert.equal(tasks.length, 1);
    // The response has arrived while the synthetic mail sink is still held.
    finishDelivery();
    await Promise.all(tasks);
    const callback = await handler(new Request(resetUrl));
    assert.equal(callback.status, 302);
    const target = new URL(callback.headers.get('location'));
    assert.equal(target.origin + target.pathname, `${origin}/reset-password`);
    const token = target.searchParams.get('token');
    assert.ok(token);
    assert.equal((await post('reset-password', { token, newPassword: 'synthetic-new-password' })).status, 200);
    assert.ok((await post('reset-password', { token, newPassword: 'synthetic-other-password' })).status >= 400);
    const oldSession = await handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie } }));
    assert.equal(await oldSession.json(), null);
    assert.ok((await post('sign-in/email', { email: 'reset@example.test', password: 'synthetic-old-password' })).status >= 400);
    const afterReset = await post('sign-in/email', { email: 'reset@example.test', password: 'synthetic-new-password' });
    assert.equal(afterReset.status, 200);
    assert.equal((await afterReset.json()).twoFactorRedirect, true);
    const challengeCookie = afterReset.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const freshCode = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code: freshCode }, challengeCookie)).status, 200);
    assert.equal((await post('request-password-reset', { email: 'reset@example.test', redirectTo: 'https://attacker.example/reset' })).status, 400);
  } finally {
    finishDelivery();
    await Promise.allSettled(tasks);
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

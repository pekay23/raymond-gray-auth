import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { base32 } from '@better-auth/utils/base32';
import { createEvaluationAuth } from './auth.mjs';

test('password sign-in requires an enrolled TOTP challenge', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55439 });
  let started = false;
  let service;
  const post = (path, body, cookie = '') => service.auth.handler(new Request(`http://127.0.0.1:4300/api/auth/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:4300', cookie }, body: JSON.stringify(body),
  }));
  const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  try {
    await server.start();
    started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55439/identity_evaluation' }, { includeOAuth: false });
    const context = await service.auth.$context;
    await context.runMigrations();
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'synthetic@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-password-123') });
    const firstLogin = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    assert.equal(firstLogin.status, 200);
    const firstCookie = cookies(firstLogin);
    const enable = await post('two-factor/enable', { password: 'synthetic-password-123' }, firstCookie);
    assert.equal(enable.status, 200);
    const { totpURI, backupCodes } = await enable.json();
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    const enrollment = await post('two-factor/verify-totp', { code }, firstCookie);
    assert.equal(enrollment.status, 200);
    const login = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    assert.equal((await login.json()).twoFactorRedirect, true);
    const pending = cookies(login);
    const pendingSession = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie: pending } }));
    assert.equal(await pendingSession.json(), null);
    const currentCode = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    const wrongCode = currentCode === '000000' ? '000001' : '000000';
    const wrong = await post('two-factor/verify-totp', { code: wrongCode }, pending);
    assert.ok(wrong.status >= 400);
    const afterWrong = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie: pending } }));
    assert.equal(await afterWrong.json(), null);
    const correctCode = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    const complete = await post('two-factor/verify-totp', { code: correctCode }, pending);
    assert.equal(complete.status, 200);
    const verified = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie: cookies(complete) } }));
    assert.equal((await verified.json()).user.id, user.id);
    const recoveryLogin = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    assert.equal((await recoveryLogin.json()).twoFactorRedirect, true);
    const recovery = await post('two-factor/verify-backup-code', { code: backupCodes[0] }, cookies(recoveryLogin));
    assert.equal(recovery.status, 200);
    const recoverySession = await service.auth.handler(new Request('http://127.0.0.1:4300/api/auth/get-session', { headers: { cookie: cookies(recovery) } }));
    assert.equal((await recoverySession.json()).user.id, user.id);
    const replayLogin = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    const replay = await post('two-factor/verify-backup-code', { code: backupCodes[0] }, cookies(replayLogin));
    assert.ok(replay.status >= 400);
    const regenerated = await post('two-factor/generate-backup-codes', { password: 'synthetic-password-123' }, cookies(complete));
    assert.equal(regenerated.status, 200);
    const replacement = await regenerated.json();
    assert.ok(replacement.backupCodes.length > 0);
    const oldLogin = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    assert.ok((await post('two-factor/verify-backup-code', { code: backupCodes[1] }, cookies(oldLogin))).status >= 400);
    const newLogin = await post('sign-in/email', { email: 'synthetic@example.test', password: 'synthetic-password-123' });
    assert.equal((await post('two-factor/verify-backup-code', { code: replacement.backupCodes[0] }, cookies(newLogin))).status, 200);

  } finally {
    if (service) await service.close();
    if (started) await server.stop();
    await db.close();
  }
});

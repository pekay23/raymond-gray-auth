import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';

test('restored synthetic identity accepts password and requires authenticator verification', { timeout: 120000 }, async () => {
  const source = await PGlite.create();
  let restored, socket, service;
  const origin = 'http://127.0.0.1:4300';
  const open = async db => {
    const server = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55462 });
    await server.start();
    socket = server;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55462/identity_evaluation' }, { includeOAuth: false, requireMfa: true });
    return await service.auth.$context;
  };
  const close = async () => {
    if (service) { await service.close(); service = undefined; }
    if (socket) { await socket.stop(); socket = undefined; }
  };
  const post = (path, body, cookie = '') => {
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin });
    return handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    }));
  };
  const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  try {
    const context = await open(source);
    await context.runMigrations();
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'restore@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-restore-password') });
    const initial = await post('sign-in/email', { email: user.email, password: 'synthetic-restore-password' });
    assert.equal(initial.status, 200);
    const enabled = await post('two-factor/enable', { password: 'synthetic-restore-password' }, cookies(initial));
    assert.equal(enabled.status, 200);
    const { totpURI } = await enabled.json();
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code }, cookies(initial))).status, 200);
    await close();
    const backup = await source.dumpDataDir('gzip', true);
    restored = await PGlite.create({ loadDataDir: backup });
    await open(restored);
    const login = await post('sign-in/email', { email: user.email, password: 'synthetic-restore-password' });
    assert.equal(login.status, 200);
    assert.equal((await login.json()).twoFactorRedirect, true);
    const verified = await post('two-factor/verify-totp', { code: (await service.auth.api.generateTOTP({ body: { secret } })).code }, cookies(login));
    assert.equal(verified.status, 200);
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin });
    const session = await handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: cookies(verified) } }));
    assert.equal((await session.json()).user.id, user.id);
    assert.ok((await post('sign-in/email', { email: user.email, password: 'incorrect-synthetic-password' })).status >= 400);
  } finally {
    await close();
    if (restored) await restored.close();
    await source.close();
  }
});

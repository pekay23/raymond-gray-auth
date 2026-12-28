import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';

test('replacing recovery codes invalidates old codes and new codes are single use', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55464 });
  let service, started = false;
  const origin = 'http://127.0.0.1:4300';
  try {
    await socket.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55464/identity_evaluation' }, {
      includeOAuth: false, requireMfa: true,
    });
    const context = await service.auth.$context;
    await context.runMigrations();
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'codes@example.test', emailVerified: true });
    const password = 'synthetic-recovery-password';
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash(password) });
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin });
    const post = (path, body, cookie = '') => handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    }));
    const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const login = () => post('sign-in/email', { email: user.email, password });
    const initial = await login();
    assert.equal(initial.status, 200);
    const enabled = await post('two-factor/enable', { password }, cookies(initial));
    assert.equal(enabled.status, 200);
    const { totpURI, backupCodes: original } = await enabled.json();
    assert.ok(original?.length);
    const secret = new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code }, cookies(initial))).status, 200);
    const challenge = await login();
    assert.equal((await challenge.json()).twoFactorRedirect, true);
    const verified = await post('two-factor/verify-totp', { code }, cookies(challenge));
    assert.equal(verified.status, 200);
    const replacement = await post('two-factor/generate-backup-codes', { password }, cookies(verified));
    assert.equal(replacement.status, 200);
    const { backupCodes: fresh } = await replacement.json();
    assert.ok(fresh?.length);
    const verify = async backupCode => {
      const pending = await login();
      assert.equal((await pending.json()).twoFactorRedirect, true);
      return post('two-factor/verify-backup-code', { code: backupCode }, cookies(pending));
    };
    assert.ok((await verify(original[0])).status >= 400);
    assert.equal((await verify(fresh[0])).status, 200);
    assert.ok((await verify(fresh[0])).status >= 400);
    assert.equal((await verify(fresh[1])).status, 200);
  } finally {
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';

test('session revocation requires fresh owner MFA and a writable audit store', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55463 });
  let service, started = false;
  const origin = 'http://127.0.0.1:4300';
  try {
    await socket.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55463/identity_evaluation' }, {
      includeOAuth: false, requireMfa: true, sessionRevocationOwnerEmail: 'owner@example.test',
    });
    const context = await service.auth.$context;
    await context.runMigrations();
    await db.exec(`create table "managedIdentityAudit" (
      id text primary key, "actorId" text not null references "user"(id),
      action text not null, "targetType" text not null, "targetId" text not null,
      purpose text not null, outcome text not null)`);
    const create = async email => {
      const user = await context.internalAdapter.createUser({ name: 'Synthetic', email, emailVerified: true });
      await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-test-password') });
      return user;
    };
    const owner = await create('owner@example.test');
    const target = await create('target@example.test');
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin });
    const post = (path, body, cookie = '') => handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    }));
    const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const login = email => post('sign-in/email', { email, password: 'synthetic-test-password' });
    const revoke = cookie => post('managed/admin/revoke-user-sessions', { userId: target.id }, cookie);
    const ownerLogin = await login(owner.email);
    assert.equal(ownerLogin.status, 200);
    assert.ok((await revoke(cookies(ownerLogin))).status >= 400);
    const enabled = await post('two-factor/enable', { password: 'synthetic-test-password' }, cookies(ownerLogin));
    assert.equal(enabled.status, 200);
    const secret = new TextDecoder().decode(base32.decode(new URL((await enabled.json()).totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code }, cookies(ownerLogin))).status, 200);
    const challenge = await login(owner.email);
    const verified = await post('two-factor/verify-totp', { code }, cookies(challenge));
    assert.equal(verified.status, 200);
    const targetLogin = await login(target.email);
    assert.equal(targetLogin.status, 200);
    const targetSession = () => handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: cookies(targetLogin) } })).then(r => r.json());
    assert.ok(await targetSession());
    const query = service.pool.query.bind(service.pool);
    service.pool.query = (sql, ...args) => typeof sql === 'string' && sql.includes('insert into "managedIdentityAudit"')
      ? Promise.reject(new Error('Synthetic audit outage')) : query(sql, ...args);
    try {
      assert.ok((await revoke(cookies(verified))).status >= 400);
      assert.ok(await targetSession());
    } finally { service.pool.query = query; }
    assert.equal((await revoke(cookies(verified))).status, 200);
    assert.equal(await targetSession(), null);
    const audit = await db.query('select action,"actorId","targetId",purpose,outcome from "managedIdentityAudit" order by action');
    assert.deepEqual(audit.rows, [
      { action: 'user.sessions_revocation_requested', actorId: owner.id, targetId: target.id, purpose: 'administration', outcome: 'success' },
      { action: 'user.sessions_revoked', actorId: owner.id, targetId: target.id, purpose: 'administration', outcome: 'success' },
    ]);
  } finally {
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

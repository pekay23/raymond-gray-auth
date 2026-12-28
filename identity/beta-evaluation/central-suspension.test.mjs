import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { schemaReady } from './schema-readiness.mjs';

test('central suspension revokes sessions and tokens and blocks new issuance until reinstatement', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55465 });
  let service, started = false;
  const origin = 'http://127.0.0.1:4300';
  try {
    await db.exec('create role raymond_auth_managed_runtime');
    for (const file of ['000_better_auth_schema.sql', '001_auth_step_up_attempts.sql', '002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql', '004_client_operations.sql', '005_oauth_provider_fields.sql', '006_central_identity_suspension.sql', '007_durable_auth_rate_limit.sql']) {
      await db.exec(await readFile(new URL(`./migrations/${file}`, import.meta.url), 'utf8'));
    }
    assert.equal(await schemaReady(db), true);
    await socket.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55465/identity_evaluation' }, { includeOAuth: false, requireMfa: true });
    const context = await service.auth.$context;
    const create = async email => {
      const user = await context.internalAdapter.createUser({ name: 'Synthetic', email, emailVerified: true });
      await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-test-password') });
      return user;
    };
    const owner = await create('owner@example.test');
    const target = await create('target@example.test');
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin, ownerEmail: owner.email });
    const post = (path, body, cookie = '') => handler(new Request(`${origin}/api/auth/${path}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json', cookie }, body: JSON.stringify(body),
    }));
    const cookies = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const login = user => post('sign-in/email', { email: user.email, password: 'synthetic-test-password' });
    const status = (cookie, userId, suspended, reason) => post('managed/admin/user-status', { userId, suspended, reason }, cookie);
    const ownerLogin = await login(owner);
    assert.equal(ownerLogin.status, 200);
    assert.equal((await status(cookies(ownerLogin), target.id, true, 'departure')).status, 403);
    const enrollment = await post('two-factor/enable', { password: 'synthetic-test-password' }, cookies(ownerLogin));
    assert.equal(enrollment.status, 200);
    const secret = new TextDecoder().decode(base32.decode(new URL((await enrollment.json()).totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code }, cookies(ownerLogin))).status, 200);
    const challenge = await login(owner);
    const verified = await post('two-factor/verify-totp', { code }, cookies(challenge));
    assert.equal(verified.status, 200);
    const ownerCookie = cookies(verified);
    const targetLogin = await login(target);
    assert.equal(targetLogin.status, 200);
    const targetCookie = cookies(targetLogin);
    assert.equal((await status(targetCookie, target.id, true, 'departure')).status, 403);
    assert.equal((await status(ownerCookie, owner.id, true, 'departure')).status, 403);
    await db.query('insert into "oauthClient" (id,"clientId","redirectUris") values ($1,$2,$3)', ['client', 'synthetic-client', '[]']);
    for (const table of ['oauthRefreshToken', 'oauthAccessToken']) {
      await db.query(`insert into "${table}" (id,token,"clientId","userId","expiresAt","createdAt",scopes) values ($1,$2,$3,$4,now()+interval '1 hour',now(),'[]')`, ['token', 'synthetic-token', 'synthetic-client', target.id]);
    }
    assert.equal((await status(ownerCookie, target.id, true, 'departure')).status, 200);
    assert.ok((await login(target)).status >= 400);
    const oldSession = await handler(new Request(`${origin}/api/auth/get-session`, { headers: { cookie: targetCookie } }));
    assert.equal(await oldSession.json(), null);
    for (const table of ['oauthRefreshToken', 'oauthAccessToken']) {
      assert.ok((await db.query(`select revoked from "${table}"`)).rows[0].revoked);
      await assert.rejects(db.query(`insert into "${table}" (id,token,"clientId","userId","expiresAt","createdAt",scopes) values ($1,$2,$3,$4,now()+interval '1 hour',now(),'[]')`, ['new', 'new-token', 'synthetic-client', target.id]));
    }
    assert.equal((await status(ownerCookie, target.id, false, 'reinstatement')).status, 200);
    assert.equal((await login(target)).status, 200);
    const audit = await db.query('select action from "managedIdentityAudit" where "targetId"=$1 order by "createdAt",action', [target.id]);
    assert.deepEqual(audit.rows.map(row => row.action).sort(), ['user.reinstated', 'user.suspended']);
    assert.ok((await db.query('select revoked from "oauthRefreshToken"')).rows[0].revoked);
    assert.equal((await post('admin/ban-user', { userId: target.id }, ownerCookie)).status, 403);
    const reviewer = await create('reviewer@example.test');
    await db.query('insert into "managedIdentityAdmin" ("userId","createdBy") values ($1,$2)', [reviewer.id, owner.id]);
    const enroll = async user => {
      const signedIn = await login(user);
      assert.equal(signedIn.status, 200);
      const enabled = await post('two-factor/enable', { password: 'synthetic-test-password' }, cookies(signedIn));
      assert.equal(enabled.status, 200);
      const secret = new TextDecoder().decode(base32.decode(new URL((await enabled.json()).totpURI).searchParams.get('secret')));
      const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
      assert.equal((await post('two-factor/verify-totp', { code }, cookies(signedIn))).status, 200);
      const challenge = await login(user);
      const verified = await post('two-factor/verify-totp', { code }, cookies(challenge));
      assert.equal(verified.status, 200);
      return cookies(verified);
    };
    const reviewerCookie = await enroll(reviewer);
    await enroll(target);
    await db.query(`insert into "passkey" (id,"publicKey","userId","credentialID",counter,"deviceType","backedUp")
      values ('synthetic-passkey','synthetic-public-key',$1,'synthetic-credential',0,'singleDevice',false)`, [target.id]);
    const request = (cookie, verified) => post('managed/admin/recovery/request', {
      userId: target.id, caseReference: 'CASE-1234', identityVerified: verified,
    }, cookie);
    const approve = (cookie, id, verified) => post('managed/admin/recovery/approve', { id, identityVerified: verified }, cookie);
    assert.equal((await request(ownerCookie, false)).status, 400);
    assert.equal((await request(reviewerCookie, true)).status, 403);
    const recovery = await request(ownerCookie, true);
    assert.equal(recovery.status, 200);
    const { id } = await recovery.json();
    assert.equal((await request(ownerCookie, true)).status, 409);
    assert.equal((await approve(ownerCookie, id, true)).status, 403);
    assert.equal((await approve(reviewerCookie, id, false)).status, 400);
    await db.exec(`create function fail_recovery_audit() returns trigger language plpgsql as $$
      begin if new.action='user.factor_recovery_approved' then raise exception 'synthetic audit outage'; end if; return new; end; $$;
      create trigger fail_recovery_audit before insert on "managedIdentityAudit" for each row execute function fail_recovery_audit();`);
    assert.equal((await approve(reviewerCookie, id, true)).status, 500);
    assert.equal((await db.query('select banned from "user" where id=$1', [target.id])).rows[0].banned, false);
    assert.equal((await db.query('select count(*)::int as count from "passkey" where "userId"=$1', [target.id])).rows[0].count, 1);
    await db.exec('drop trigger fail_recovery_audit on "managedIdentityAudit"; drop function fail_recovery_audit()');
    assert.equal((await approve(reviewerCookie, id, true)).status, 200);
    assert.equal((await approve(reviewerCookie, id, true)).status, 409);
    assert.equal((await db.query('select count(*)::int as count from "passkey" where "userId"=$1', [target.id])).rows[0].count, 0);
    assert.equal((await db.query('select count(*)::int as count from "twoFactor" where "userId"=$1', [target.id])).rows[0].count, 0);
    assert.ok((await login(target)).status >= 400);
    assert.equal((await db.query('select status,"reviewedBy" from "managedFactorRecovery" where id=$1', [id])).rows[0].reviewedBy, reviewer.id);
    assert.equal((await status(ownerCookie, target.id, false, 'reinstatement')).status, 200);
    const restoredLogin = await login(target);
    assert.equal(restoredLogin.status, 200);
    const reenrollment = await post('two-factor/enable', { password: 'synthetic-test-password' }, cookies(restoredLogin));
    assert.equal(reenrollment.status, 200);
    const newSecret = new TextDecoder().decode(base32.decode(new URL((await reenrollment.json()).totpURI).searchParams.get('secret')));
    const newCode = (await service.auth.api.generateTOTP({ body: { secret: newSecret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code: newCode }, cookies(restoredLogin))).status, 200);
    assert.notEqual(newSecret, secret);
  } finally {
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

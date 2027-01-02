// Protected staging CI only. A temporary synthetic admin is authorized separately by the database owner.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { proveEmployeeOidc } from './employee-stage-oidc-proof.mjs';

const require = createRequire(new URL('../identity/beta-evaluation/package.json', import.meta.url));
const { hashPassword } = await import(pathToFileURL(require.resolve('better-auth/crypto')).href);
const { base32 } = require('@better-auth/utils/base32');
const { createOTP } = require('@better-auth/utils/otp');
const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const adminId = 'rg-employee-pilot-admin-20261231';
const adminEmail = 'employee-pilot-admin-20261231@example.test';
const targetId = 'rg-employee-pilot-head-7dfd58ac';
const targetEmail = 'head-7dfd58ac-f3d4-492a-8c9b-131790dd698a@example.test';
const realm = 'rg-vmms-employee-pilot';

async function poolFor(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/codex/employee-invite-staging' ||
      !env.NEON_API_KEY || !env.AUTH_STAGING_ACCESS_TOKEN || !env.RUNNER_TEMP) throw Error();
  const url = new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search = new URLSearchParams({ branch_id: 'br-late-boat-bdmon37g', endpoint_id: 'ep-raspy-grass-bdzmtr7w',
    database_name: 'identity_preview_runtime', role_name: 'identity_eval_runtime', pooled: 'false' }).toString();
  const response = await fetch(url, { headers: { authorization: `Bearer ${env.NEON_API_KEY}`, accept: 'application/json' } });
  if (!response.ok) throw Error();
  const uri = new URL((await response.json()).uri);
  if (uri.protocol !== 'postgresql:' || uri.hostname !== 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
      decodeURIComponent(uri.username) !== 'identity_eval_runtime' || uri.pathname !== '/identity_preview_runtime' ||
      uri.port || uri.searchParams.has('options')) throw Error();
  uri.search = ''; uri.searchParams.set('sslmode', 'verify-full');
  const pool = new pg.Pool({ connectionString: uri.href, max: 1, connectionTimeoutMillis: 10000,
    options: '-c search_path=cloudflare_migration_fixture' });
  const { rows: [scope] } = await pool.query('select current_user as role,current_database() as db,current_schema() as schema');
  if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' ||
      scope.schema !== 'cloudflare_migration_fixture') { await pool.end(); throw Error(); }
  return pool;
}
const stateFile = env => join(env.RUNNER_TEMP, 'rg-synthetic-employee-admin.json');
async function seed(env) {
  const pool = await poolFor(env);
  const password = randomBytes(32).toString('base64url');
  const hash = await hashPassword(password);
  const db = await pool.connect();
  try {
    await db.query('begin');
    const { rows: [collision] } = await db.query('select count(*)::int as n from "user" where id=$1 or lower(email)=$2', [adminId, adminEmail]);
    if (collision.n) {
      const reusable = await db.query('select 1 from "user" where id=$1 and email=$2 and banned=true', [adminId, adminEmail]);
      const privileges = await db.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [adminId]);
      const sessions = await db.query('select 1 from "session" where "userId"=$1', [adminId]);
      if (reusable.rowCount !== 1 || privileges.rowCount || sessions.rowCount) throw Error();
      await db.query('update "user" set banned=false,"banReason"=null,"banExpires"=null,"twoFactorEnabled"=false where id=$1', [adminId]);
      const updated = await db.query('update account set password=$3,"updatedAt"=now() where "userId"=$1 and "providerId"=$2', [adminId, 'credential', hash]);
      if (updated.rowCount !== 1) throw Error();
    } else {
      await db.query('insert into "user"(id,name,email,"emailVerified",banned,"twoFactorEnabled") values($1,$2,$3,true,false,false)',
        [adminId, 'Synthetic staging pilot administrator', adminEmail]);
      await db.query('insert into account(id,"accountId","providerId","userId",password,"updatedAt") values($1,$2,$3,$2,$4,now())',
        [randomUUID(), adminId, 'credential', hash]);
    }
    await writeFile(stateFile(env), JSON.stringify({ password }), { mode: 0o600, flag: 'wx' });
    await db.query('commit');
  } catch { await db.query('rollback').catch(() => {}); throw Error(); }
  finally { db.release(); await pool.end(); }
}
function cookieJar() {
  const jar = new Map();
  return {
    add(response) {
      for (const value of response.headers.getSetCookie()) {
        const pair = value.split(';')[0], index = pair.indexOf('=');
        if (index < 1) continue;
        const name = pair.slice(0, index);
        if (/max-age=0(?:;|$)/i.test(value) || pair.slice(index + 1) === '') jar.delete(name);
        else jar.set(name, pair.slice(index + 1));
      }
    },
    header() { return [...jar].map(([name, value]) => `${name}=${value}`).join('; '); },
  };
}
async function post(env, path, body, jar) {
  const response = await fetch(`${origin  }/api/auth/${  path}`, { method: 'POST', redirect: 'manual',
    headers: { origin, 'content-type': 'application/json', 'x-rg-staging-token': env.AUTH_STAGING_ACCESS_TOKEN,
      ...(jar?.header() ? { cookie: jar.header() } : {}) }, body: JSON.stringify(body) });
  if (!response.ok) throw Error('protected request rejected');
  jar?.add(response);
  return response.json();
}
async function loginMfa(env, email, password) {
  const jar = cookieJar();
  await post(env, 'sign-in/email', { email, password }, jar);
  const { totpURI } = await post(env, 'two-factor/enable', { password }, jar);
  const secret = base32.decode(new URL(totpURI).searchParams.get('secret'));
  const otp = createOTP(secret);
  await post(env, 'two-factor/verify-totp', { code: await otp.totp() }, jar);
  const fresh = cookieJar();
  const login = await post(env, 'sign-in/email', { email, password }, fresh);
  if (login.twoFactorRedirect !== true) throw Error();
  await post(env, 'two-factor/verify-totp', { code: await otp.totp() }, fresh);
  return fresh;
}
async function prove(env) {
  const pool = await poolFor(env);
  let admin, proofError, granted = false, grantAttempted = false;
  try {
    const deadline = Date.now() + 180000;
    while (true) {
      const found = await pool.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [adminId]);
      if (found.rowCount === 1) break;
      if (Date.now() > deadline) throw Error('administrator authorization timed out');
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    const { password } = JSON.parse(await readFile(stateFile(env), 'utf8'));
    admin = await loginMfa(env, adminEmail, password);
    const targetPassword = randomBytes(32).toString('base64url');
    const targetHash = await hashPassword(targetPassword);
    const db = await pool.connect();
    try {
      await db.query('begin');
      const target = await db.query('select id from "user" where id=$1 and email=$2 and banned=true and "banReason"=$3 for update', [targetId, targetEmail, 'Synthetic employee pilot retired']);
      const active = await db.query('select 1 from "managedRealmMembership" where "userId"=$1 and status=\'active\'', [targetId]);
      if (target.rowCount !== 1 || active.rowCount) throw Error();
      const credential = await db.query('update account set password=$3,"updatedAt"=now() where "userId"=$1 and "providerId"=$2',
        [targetId, 'credential', targetHash]);
      if (credential.rowCount !== 1) throw Error();
      await db.query('delete from "session" where "userId"=$1', [targetId]);
      await db.query('delete from "twoFactor" where "userId"=$1', [targetId]);
      await db.query('update "user" set banned=false,"banReason"=null,"banExpires"=null,"twoFactorEnabled"=false where id=$1', [targetId]);
      await db.query('commit');
    } catch { await db.query('rollback').catch(() => {}); throw Error(); } finally { db.release(); }
    const target = await loginMfa(env, targetEmail, targetPassword);
    const membership = action => post(env, 'managed/admin/memberships', { realmId: realm, userId: targetId, action }, admin);
    grantAttempted = true;
    const grant = await membership('grant');
    if (!grant.ok || !grant.changed) throw Error('grant rejected');
    granted = true;
    const proof = await proveEmployeeOidc({ cookie: target.header(), gateToken: env.AUTH_STAGING_ACCESS_TOKEN, expectedSubject: targetId });
    if (proof.callback !== true || proof.logout !== true) throw Error('oidc-logout-confirmation');
    console.log('Signed synthetic OIDC callback and logout verified.');
    const revoke = await membership('revoke');
    if (!revoke.ok || !revoke.changed) throw Error('membership-revoke-failed');
    granted = false; grantAttempted = false;
    if (revoke.warning) throw Error('membership-session-revocation-warning');
    const active = await pool.query('select 1 from "managedRealmMembership" where "userId"=$1 and "realmId"=$2 and status=\'active\'', [targetId, realm]);
    if (active.rowCount) throw Error();
    console.log('Synthetic fresh-MFA grant, signed OIDC callback/logout and revoke verified.');
  } catch (error) {
    proofError = error;
    throw error;
  } finally {
    if (admin && (granted || grantAttempted)) {
      const result = await post(env, 'managed/admin/memberships', { realmId: realm, userId: targetId, action: 'revoke' }, admin).catch(() => null);
      if (!result?.ok || result.warning) {
        console.error('Membership session revocation requires review; synthetic cleanup follows.');
        if (!proofError) { await pool.end(); throw Error('membership-session-revocation-warning'); }
      }
    }
    await pool.end();
  }
}
async function cleanup(env) {
  const pool = await poolFor(env);
  const db = await pool.connect();
  try {
    await db.query('begin');
    for (const [id, email] of [[adminId, adminEmail], [targetId, targetEmail]]) {
      const user = await db.query('select id from "user" where id=$1 and email=$2 for update', [id, email]);
      if (!user.rowCount) { if (id === adminId) continue; throw Error(); }
      await db.query('update "user" set banned=true,"banReason"=$2,"banExpires"=null,"twoFactorEnabled"=false,"updatedAt"=now() where id=$1',
        [id, 'Synthetic employee pilot retired']);
      await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [id]);
      await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [id]);
      await db.query('delete from "session" where "userId"=$1', [id]);
      await db.query('delete from "twoFactor" where "userId"=$1', [id]);
      await db.query('update account set password=null,"updatedAt"=now() where "userId"=$1 and "providerId"=$2', [id, 'credential']);
    }
    await db.query('commit');
  } catch { await db.query('rollback').catch(() => {}); throw Error(); }
  finally { db.release(); await pool.end(); await rm(stateFile(env), { force: true }); }
}

// The database owner separately grants this exact temporary administrator.
// This runner never writes managedIdentityAdmin or uses a database-owner role.
async function scopedProve(env) {
  const pool = await poolFor(env);
  let admin, attempted = false;
  try {
    const deadline = Date.now() + 180000;
    while (!(await pool.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [adminId])).rowCount) {
      if (Date.now() > deadline) throw Error('administrator authorization timed out');
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    const { password } = JSON.parse(await readFile(stateFile(env), 'utf8'));
    admin = await loginMfa(env, adminEmail, password);
    const targetPassword = randomBytes(32).toString('base64url');
    const targetHash = await hashPassword(targetPassword);
    const db = await pool.connect();
    try {
      await db.query('begin');
      const target = await db.query('select id from "user" where id=$1 and email=$2 and banned=true and "banReason"=$3 for update',
        [targetId, targetEmail, 'Synthetic employee pilot retired']);
      const active = await db.query('select 1 from "managedRealmMembership" where "userId"=$1 and status=\'active\'', [targetId]);
      if (target.rowCount !== 1 || active.rowCount) throw Error();
      const credential = await db.query('update account set password=$3,"updatedAt"=now() where "userId"=$1 and "providerId"=$2',
        [targetId, 'credential', targetHash]);
      if (credential.rowCount !== 1) throw Error();
      await db.query('delete from "session" where "userId"=$1', [targetId]);
      await db.query('delete from "twoFactor" where "userId"=$1', [targetId]);
      await db.query('update "user" set banned=false,"banReason"=null,"banExpires"=null,"twoFactorEnabled"=false where id=$1', [targetId]);
      await db.query('commit');
    } catch { await db.query('rollback').catch(()=>{}); throw Error(); }
    finally { db.release(); }
    const target = await loginMfa(env, targetEmail, targetPassword);
    const session = async () => {
      const response = await fetch(`${origin}/api/auth/get-session`, { headers: {
        'x-rg-staging-token': env.AUTH_STAGING_ACCESS_TOKEN, cookie: target.header(),
      } });
      if (!response.ok) throw Error();
      const value = await response.json();
      if (value?.user?.id !== targetId || typeof value.session?.id !== 'string') throw Error();
      return value.session.id;
    };
    const originalSession = await session();
    const membership = action => post(env, 'managed/admin/memberships', { realmId:realm, userId:targetId, action }, admin);
    attempted = true;
    const grant = await membership('grant');
    if (!grant.ok || !grant.changed) throw Error();
    const revoke = await membership('revoke');
    if (!revoke.ok || !revoke.changed || revoke.warning) throw Error();
    attempted = false;
    if (await session() !== originalSession) throw Error();
    const until = Date.now()+150000;
    let delivered = false;
    while (Date.now() < until) {
      const {rows:[event]} = await pool.query(`select status from "managedRealmLogoutOutbox"
        where "realmId"=$1 and "userId"=$2 and "clientId"=$3 order by version desc limit 1`,
      [realm,targetId,'rg-vmms-employee-pilot-oidc-v1']);
      if (event?.status === 'delivered') { delivered = true; break; }
      await new Promise(resolve=>setTimeout(resolve,3000));
    }
    if (!delivered) throw Error();
    console.log('Synthetic fresh-MFA grant/revoke, signed delivery and central session preservation verified.');
  } finally {
    if (admin && attempted) await post(env,'managed/admin/memberships',{realmId:realm,userId:targetId,action:'revoke'},admin).catch(()=>{});
    await pool.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const operation = { seed, prove, scopedProve, cleanup }[process.argv[2]];
    if (!operation) throw Error();
    await operation(process.env);
    console.log('Synthetic staging operation completed.');
  } catch (error) {
    const safe = /^(oidc-(discovery|authorization-build|authorization-response|authorization-body|authorization-http-[1-5][0-9][0-9]|consent|callback-location|callback-exchange|logout|logout-confirmation)|membership-revoke-failed|membership-session-revocation-warning)$/;
    console.error(safe.test(error.message) ? error.message : 'Synthetic staging operation failed; review protected cleanup state.');
    process.exitCode = 1;
  }
}

// Temporary, separately reviewed STAGING entry only. Production keeps cloudflare-worker.mjs.
import baseWorker from './cloudflare-worker.mjs';
import { createCloudflareAuth } from './auth.mjs';

const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const schema = 'cloudflare_migration_fixture';
const marker = 'Synthetic staging acceptance fixture';
const paths = new Set(['/__stage-fixture/create', '/__stage-fixture/retire']);
const enc = new TextEncoder();
const digest = async bytes => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const reply = (status, body = null) => new Response(body === null ? null : JSON.stringify(body), {
  status, headers: { 'cache-control': 'no-store', 'content-type': 'application/json', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex, nofollow' },
});

async function equals(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const [aa, bb] = await Promise.all([digest(enc.encode(a)), digest(enc.encode(b))]);
  let mismatch = 0;
  for (let i = 0; i < aa.length; i++) mismatch |= aa[i] ^ bb[i];
  return mismatch === 0;
}

async function finiteBody(request) {
  if (!request.body || Number(request.headers.get('content-length') || 0) > 1024) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 1024) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}

async function approvedFixture(request, env, url) {
  if (env.RG_AUTH_MODE !== 'preview' || env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN !== origin || env.AUTH_CLOUDFLARE_FIXTURE_SCHEMA !== schema || url.origin !== origin) return null;
  if (request.method !== 'POST' || url.search || request.headers.get('origin') !== origin || request.headers.get('content-type')?.split(';')[0].trim() !== 'application/json') return null;
  const token = request.headers.get('x-rg-staging-token');
  const temp = env.STAGING_TEST_ACCESS_TOKEN;
  const owner = env.STAGING_ACCESS_TOKEN;
  const expires = env.STAGING_TEST_ACCESS_EXPIRES_AT;
  const expiry = Date.parse(expires);
  const now = Date.now();
  if (typeof temp !== 'string' || temp.length < 48 || temp.length > 256 || !owner || !token || token.length > 256 || typeof expires !== 'string' || !Number.isFinite(expiry) || new Date(expiry).toISOString() !== expires || expiry <= now || expiry > now + 60 * 60 * 1000) return null;
  // Owner access never authorizes provisioning. A misconfigured equal token fails closed.
  if (await equals(token, owner) || !await equals(token, temp)) return null;
  const id = env.STAGING_FIXTURE_ID;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)) return null;
  const create = url.pathname === '/__stage-fixture/create';
  const expected = create ? env.STAGING_FIXTURE_CREATE_SHA256 : env.STAGING_FIXTURE_RETIRE_SHA256;
  if (typeof expected !== 'string' || !/^[0-9a-f]{64}$/.test(expected)) return null;
  const bytes = await finiteBody(request);
  if (!bytes || !await equals(hex(await digest(bytes)), expected)) return null;
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { return null; }
  if (!body || Array.isArray(body) || body.fixtureId !== id || Object.keys(body).sort().join(',') !== (create ? 'fixtureId,password' : 'fixtureId')) return null;
  if (create && (typeof body.password !== 'string' || !/^[A-Za-z0-9_-]{64}$/.test(body.password))) return null;
  return { id, create, password: create ? body.password : undefined };
}

function identifiers(id) {
  return { userId: `stage-review-user-${id}`, email: `stage-review-${id}@example.test`, accountId: `stage-review-account-${id}`, clientId: `stage-review-client-${id}`, realmId: `stage-review-realm-${id}` };
}

async function transact(pool, fn) {
  const client = await pool.connect();
  try { await client.query('begin'); const result = await fn(client); await client.query('commit'); return result; }
  catch (error) { await client.query('rollback').catch(() => {}); throw error; }
  finally { client.release(); }
}

async function existingUser(db, ids) {
  const result = await db.query('select id,email,name,"emailVerified" from cloudflare_migration_fixture."user" where id=$1 or email=$2 for update', [ids.userId, ids.email]);
  if (!result.rowCount) return null;
  if (result.rowCount !== 1 || result.rows[0].id !== ids.userId || result.rows[0].email !== ids.email || result.rows[0].name !== marker) throw new Error('Fixture collision');
  return result.rows[0];
}

async function fixtureCreate(service, spec) {
  const ids = identifiers(spec.id);
  const context = await service.auth.$context;
  const passwordHash = await context.password.hash(spec.password);
  return transact(service.pool, async db => {
    const current = await existingUser(db, ids);
    if (current) {
      if (current.emailVerified !== true) throw new Error('Retired fixture');
      const result = await db.query('select exists(select 1 from cloudflare_migration_fixture."account" where id=$1 and "userId"=$2 and "providerId"=\'credential\' and "accountId"=$2) and exists(select 1 from cloudflare_migration_fixture."oauthClient" where "clientId"=$3 and "userId"=$2) and exists(select 1 from cloudflare_migration_fixture."managedRealm" where id=$4 and "createdBy"=$2) and exists(select 1 from cloudflare_migration_fixture."managedRealmMembership" where "realmId"=$4 and "userId"=$2) and exists(select 1 from cloudflare_migration_fixture."managedRealmClient" where "realmId"=$4 and "clientId"=$3) and exists(select 1 from cloudflare_migration_fixture."managedIdentityAdmin" where "userId"=$2 and "createdBy"=$2) as complete', [ids.accountId, ids.userId, ids.clientId, ids.realmId]);
      if (result.rows[0]?.complete !== true) throw new Error('Incomplete fixture');
      return 'already-created';
    }
    await db.query('insert into cloudflare_migration_fixture."user" (id,name,email,"emailVerified","twoFactorEnabled") values ($1,$2,$3,true,false)', [ids.userId, marker, ids.email]);
    await db.query('insert into cloudflare_migration_fixture."account" (id,"accountId","providerId","userId",password,"updatedAt") values ($1,$2,\'credential\',$2,$3,now())', [ids.accountId, ids.userId, passwordHash]);
    await db.query('insert into cloudflare_migration_fixture."oauthClient" (id,"clientId",name,"userId","redirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes",scopes,"skipConsent","requirePKCE",disabled,"createdAt","updatedAt") values ($1,$1,$2,$3,$4::jsonb,\'none\',\'native\',$5::jsonb,$6::jsonb,$7::jsonb,false,true,false,now(),now())', [ids.clientId, marker, ids.userId, JSON.stringify([`${origin}/evaluation/callback`]), JSON.stringify(['authorization_code']), JSON.stringify(['code']), JSON.stringify(['openid', 'profile'])]);
    await db.query('insert into cloudflare_migration_fixture."managedIdentityAdmin" ("userId","createdBy") values ($1,$1)', [ids.userId]);
    await db.query('insert into cloudflare_migration_fixture."managedRealm" (id,slug,name,"createdBy") values ($1,$1,$2,$3)', [ids.realmId, marker, ids.userId]);
    await db.query('insert into cloudflare_migration_fixture."managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', [ids.realmId, ids.clientId, ids.userId]);
    await db.query('insert into cloudflare_migration_fixture."managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$2)', [ids.realmId, ids.userId]);
    return 'created';
  });
}

async function fixtureRetire(service, spec) {
  const ids = identifiers(spec.id);
  return transact(service.pool, async db => {
    const current = await existingUser(db, ids);
    if (!current) throw new Error('Unknown fixture');
    const scope = await db.query('select exists(select 1 from cloudflare_migration_fixture."managedRealmMembership" where ("userId"=$1 and "realmId"<>$2) or ("realmId"=$2 and "userId"<>$1)) or exists(select 1 from cloudflare_migration_fixture."managedRealmClient" where ("realmId"=$2 and "clientId"<>$3) or ("clientId"=$3 and "realmId"<>$2)) or exists(select 1 from cloudflare_migration_fixture."account" where "userId"=$1 and (id<>$4 or "providerId"<>\'credential\')) or exists(select 1 from cloudflare_migration_fixture."oauthClient" where ("clientId"=$3 and "userId" is distinct from $1) or ("userId"=$1 and "clientId"<>$3)) as unexpected', [ids.userId, ids.realmId, ids.clientId, ids.accountId]);
    if (scope.rows[0]?.unexpected !== false) throw new Error('Cross-scope fixture');
    const grants = await db.query('select exists(select 1 from cloudflare_migration_fixture."oauthAccessToken" where ("userId"=$1 and "clientId"<>$2) or ("clientId"=$2 and "userId" is distinct from $1)) or exists(select 1 from cloudflare_migration_fixture."oauthRefreshToken" where ("userId"=$1 and "clientId"<>$2) or ("clientId"=$2 and "userId" is distinct from $1)) or exists(select 1 from cloudflare_migration_fixture."oauthConsent" where ("userId"=$1 and "clientId"<>$2) or ("clientId"=$2 and "userId" is distinct from $1)) as unexpected', [ids.userId, ids.clientId]);
    if (grants.rows[0]?.unexpected !== false) throw new Error('Cross-scope OAuth grant');
    await db.query('delete from cloudflare_migration_fixture."oauthAccessToken" where "userId"=$1 and "clientId"=$2', [ids.userId, ids.clientId]);
    await db.query('delete from cloudflare_migration_fixture."oauthRefreshToken" where "userId"=$1 and "clientId"=$2', [ids.userId, ids.clientId]);
    await db.query('delete from cloudflare_migration_fixture."oauthConsent" where "userId"=$1 and "clientId"=$2', [ids.userId, ids.clientId]);
    await db.query('delete from cloudflare_migration_fixture."session" where "userId"=$1', [ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."twoFactor" where "userId"=$1', [ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."passkey" where "userId"=$1', [ids.userId]);
    await db.query('delete from cloudflare_migration_fixture.evaluation_step_up_attempts where user_id=$1', [ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."verification" where value=$1 or identifier=$2', [ids.userId, ids.email]);
    await db.query('delete from cloudflare_migration_fixture."account" where id=$1 and "userId"=$2 and "providerId"=\'credential\'', [ids.accountId, ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."managedRealmMembership" where "realmId"=$1 and "userId"=$2 and "createdBy"=$2', [ids.realmId, ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."managedRealmClient" where "realmId"=$1 and "clientId"=$2 and "createdBy"=$3', [ids.realmId, ids.clientId, ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."managedIdentityAdmin" where "userId"=$1 and "createdBy"=$1', [ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."oauthClient" where id=$1 and "clientId"=$1 and "userId"=$2', [ids.clientId, ids.userId]);
    await db.query('delete from cloudflare_migration_fixture."managedRealm" where id=$1 and slug=$1 and "createdBy"=$2', [ids.realmId, ids.userId]);
    // Keep the reserved, disabled synthetic tombstone so audit foreign keys and purposes survive.
    await db.query('update cloudflare_migration_fixture."user" set "emailVerified"=false,"twoFactorEnabled"=false where id=$1 and email=$2 and name=$3', [ids.userId, ids.email, marker]);
    const remaining = await db.query('select exists(select 1 from cloudflare_migration_fixture."account" where "userId"=$1) or exists(select 1 from cloudflare_migration_fixture."session" where "userId"=$1) or exists(select 1 from cloudflare_migration_fixture."twoFactor" where "userId"=$1) or exists(select 1 from cloudflare_migration_fixture."passkey" where "userId"=$1) or exists(select 1 from cloudflare_migration_fixture.evaluation_step_up_attempts where user_id=$1) or exists(select 1 from cloudflare_migration_fixture."managedIdentityAdmin" where "userId"=$1) or exists(select 1 from cloudflare_migration_fixture."managedRealmMembership" where "realmId"=$2 or "userId"=$1) or exists(select 1 from cloudflare_migration_fixture."managedRealmClient" where "realmId"=$2 or "clientId"=$3) or exists(select 1 from cloudflare_migration_fixture."managedRealm" where id=$2) or exists(select 1 from cloudflare_migration_fixture."oauthClient" where "clientId"=$3) as active', [ids.userId, ids.realmId, ids.clientId]);
    if (remaining.rows[0]?.active !== false) throw new Error('Incomplete retirement');
    return 'retired';
  });
}

export function createPreviewFixtureWorker({ base = baseWorker, createService = createCloudflareAuth } = {}) {
  return { async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!paths.has(url.pathname)) return base.fetch(request, env, ctx);
    let service;
    try {
      const spec = await approvedFixture(request, env, url);
      if (!spec) return reply(404);
      service = createService(env, origin);
      if (typeof service.verifyDatabaseScope !== 'function' || service.availableProviders?.length !== 0) return reply(503);
      await service.verifyDatabaseScope();
      const state = spec.create ? await fixtureCreate(service, spec) : await fixtureRetire(service, spec);
      return reply(200, { ok: true, state });
    } catch { return reply(503); }
    finally { if (service) await service.close().catch(() => {}); }
  } };
}

export default createPreviewFixtureWorker();

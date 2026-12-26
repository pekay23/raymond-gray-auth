import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { createPreviewFixtureWorker } from './cloudflare-preview-fixture-worker.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';

const preview = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const local = 'http://127.0.0.1:4300';
const sha = body => createHash('sha256').update(body).digest('hex');
function syntheticApproval() {
  const fixtureId = randomUUID();
  const password = randomBytes(48).toString('base64url');
  const token = randomBytes(32).toString('base64url') + randomBytes(8).toString('base64url');
  const owner = randomBytes(32).toString('base64url');
  const create = JSON.stringify({ fixtureId, password });
  const retire = JSON.stringify({ fixtureId });
  const env = {
    RG_AUTH_MODE: 'preview', AUTH_CLOUDFLARE_PREVIEW_ORIGIN: preview, AUTH_CLOUDFLARE_FIXTURE_SCHEMA: 'cloudflare_migration_fixture',
    STAGING_ACCESS_TOKEN: owner, STAGING_TEST_ACCESS_TOKEN: token,
    STAGING_TEST_ACCESS_EXPIRES_AT: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
    STAGING_FIXTURE_ID: fixtureId, STAGING_FIXTURE_CREATE_SHA256: sha(create), STAGING_FIXTURE_RETIRE_SHA256: sha(retire),
  };
  const request = (action, body, { suppliedToken = token, requestOrigin = preview, urlOrigin = preview, method = 'POST' } = {}) => new Request(`${urlOrigin}/__stage-fixture/${action}`, {
    method, headers: { origin: requestOrigin, 'content-type': 'application/json', 'x-rg-staging-token': suppliedToken }, ...(method === 'POST' ? { body } : {}),
  });
  return { fixtureId, password, token, owner, create, retire, env, request };
}

test('finite preview hook rejects unauthorized, owner-only, altered, expired and production requests before database access', async () => {
  const f = syntheticApproval();
  let opens = 0;
  const worker = createPreviewFixtureWorker({ createService: () => { opens++; throw new Error('must not open database'); } });
  const attempts = [
    [f.request('create', f.create, { suppliedToken: '' }), f.env],
    [f.request('create', f.create, { suppliedToken: f.owner }), f.env],
    [f.request('create', f.create, { suppliedToken: 'wrong' }), f.env],
    [f.request('create', f.create), { ...f.env, STAGING_TEST_ACCESS_EXPIRES_AT: new Date(Date.now() - 1000).toISOString() }],
    [f.request('create', f.create), { ...f.env, STAGING_TEST_ACCESS_EXPIRES_AT: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString() }],
    [f.request('create', `${f.create} `), f.env],
    [f.request('create', f.retire), f.env],
    [f.request('retire', f.create), f.env],
    [f.request('create', f.create, { requestOrigin: 'https://unrelated.invalid' }), f.env],
    [f.request('create', f.create, { urlOrigin: 'https://auth.raymond-gray.org' }), { ...f.env, RG_AUTH_MODE: 'production' }],
    [f.request('create', f.create), { ...f.env, AUTH_CLOUDFLARE_FIXTURE_SCHEMA: 'public' }],
    [f.request('create', f.create), { ...f.env, STAGING_FIXTURE_ID: randomUUID() }],
    [f.request('create', f.create), { ...f.env, STAGING_ACCESS_TOKEN: f.token }],
    [f.request('create', f.create, { method: 'GET' }), f.env],
  ];
  const altered = JSON.stringify({ fixtureId: f.fixtureId, password: f.password, email: 'outside.invalid' });
  attempts.push([f.request('create', altered), { ...f.env, STAGING_FIXTURE_CREATE_SHA256: sha(altered) }]);
  for (const [request, env] of attempts) assert.equal((await worker.fetch(request, env)).status, 404);
  assert.equal(opens, 0);
});

test('actual synthetic preview fixture is finite, idempotent, locally authenticates and retires without removing existing fixtures or audit', { timeout: 120000 }, async () => {
  const f = syntheticApproval();
  const db = await PGlite.create();
  const wire = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55459 });
  const url = 'postgresql://synthetic:synthetic@127.0.0.1:55459/identity_evaluation?options=-c%20search_path%3Dcloudflare_migration_fixture';
  let service;
  try {
    await db.exec('create schema cloudflare_migration_fixture; set search_path=cloudflare_migration_fixture;');
    await db.exec(await readFile(new URL('./migrations/000_better_auth_schema.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8'));
    await db.exec(syntheticStepUpSchema);
    await wire.start();
    const makeService = () => {
      const current = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN: local, IDENTITY_EVALUATION_DATABASE_URL: url }, { requireMfa: true });
      return { ...current, availableProviders: [], verifyDatabaseScope: async () => {
        const result = await current.pool.query('select current_schema() as schema');
        assert.equal(result.rows[0]?.schema, 'cloudflare_migration_fixture');
      } };
    };
    service = makeService();
    await service.verifyDatabaseScope();
    for (let i=0;i<4;i++) await service.pool.query('insert into "user" (id,name,email,"emailVerified","twoFactorEnabled") values ($1,$2,$3,true,false)', [`existing-${i}`, 'Existing synthetic fixture', `existing-${i}@example.test`]);
    await service.close(); service = null;
    const worker = createPreviewFixtureWorker({ createService: makeService });
    const userId = `stage-review-user-${f.fixtureId}`;
    const email = `stage-review-${f.fixtureId}@example.test`;
    const realmId = `stage-review-realm-${f.fixtureId}`;
    const clientId = `stage-review-client-${f.fixtureId}`;
    const created = await worker.fetch(f.request('create', f.create), f.env);
    assert.equal(created.status, 200);
    assert.equal((await created.json()).state, 'created');
    assert.equal((await (await worker.fetch(f.request('create', f.create), f.env)).json()).state, 'already-created');
    service = makeService();
    const login = await service.auth.handler(new Request(`${local}/api/auth/sign-in/email`, { method: 'POST', headers: { 'content-type': 'application/json', origin: local }, body: JSON.stringify({ email, password: f.password }) }));
    assert.equal(login.status, 200);
    const cookie = login.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const session = await (await service.auth.handler(new Request(`${local}/api/auth/get-session`, { headers: { cookie } }))).json();
    assert.notEqual(session?.session?.twoFactorVerified, true);
    const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin: local });
    assert.equal((await handler(new Request(`${local}/api/auth/managed/admin/overview`, { headers: { cookie } }))).status, 403);
    await service.pool.query('insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",purpose,outcome) values ($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), userId, 'synthetic.fixture.acceptance', 'user', userId, 'synthetic review', 'success']);
    // Cross-scope membership must block retirement without deleting the other fixture.
    await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', [realmId, 'existing-0', userId]);
    await service.close(); service = null;
    assert.equal((await worker.fetch(f.request('retire', f.retire), f.env)).status, 503);
    service = makeService();
    await service.pool.query('delete from "managedRealmMembership" where "realmId"=$1 and "userId"=$2', [realmId, 'existing-0']);
    await service.close(); service = null;
    assert.equal((await (await worker.fetch(f.request('retire', f.retire), f.env)).json()).state, 'retired');
    assert.equal((await (await worker.fetch(f.request('retire', f.retire), f.env)).json()).state, 'retired');
    assert.equal((await worker.fetch(f.request('create', f.create), f.env)).status, 503);
    service = makeService();
    const counts = await service.pool.query('select (select count(*)::int from "user" where "emailVerified"=true) as active_users,(select count(*)::int from "user" where id=$1 and "emailVerified"=false) as retired_tombstone,(select count(*)::int from "account" where "userId"=$1) as credentials,(select count(*)::int from "session" where "userId"=$1) as sessions,(select count(*)::int from "managedIdentityAdmin" where "userId"=$1) as admins,(select count(*)::int from "managedRealm" where id=$2) as realms,(select count(*)::int from "oauthClient" where "clientId"=$3) as clients,(select count(*)::int from "managedIdentityAudit" where "actorId"=$1) as retained_audit', [userId, realmId, clientId]);
    assert.deepEqual(counts.rows[0], { active_users: 4, retired_tombstone: 1, credentials: 0, sessions: 0, admins: 0, realms: 0, clients: 0, retained_audit: 1 });
  } finally {
    if (service) await service.close();
    await wire.stop();
    await db.close();
  }
});

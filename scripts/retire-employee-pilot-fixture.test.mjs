import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { retireEmployeeFixture } from './retire-employee-pilot-fixture.mjs';

const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/codex/employee-invite-staging',
  NEON_API_KEY: 'synthetic', CLOUDFLARE_API_TOKEN: 'synthetic' };
async function fixture() {
  const db = new PGlite();
  await db.exec(`
    create schema cloudflare_migration_fixture; set search_path to cloudflare_migration_fixture;
    create table "user"(id text primary key,email text,banned boolean default false,"banReason" text,
      "banExpires" timestamptz,"twoFactorEnabled" boolean,"updatedAt" timestamptz);
    insert into "user"(id,email,banned) values
      ('rg-employee-pilot-bootstrap','actor@example.test',true),
      ('rg-employee-pilot-head-7dfd58ac','head-7dfd58ac-f3d4-492a-8c9b-131790dd698a@example.test',false);
    create table "managedRealmMembership"("userId" text,status text);
    create table "oauthRefreshToken"("userId" text,revoked timestamptz);
    create table "oauthAccessToken"("userId" text,revoked timestamptz);
    create table "session"("userId" text);
    create table "twoFactor"("userId" text);
    create table "oauthClient"("clientId" text,disabled boolean,"updatedAt" timestamptz);
    insert into "oauthClient"("clientId",disabled) values ('rg-vmms-employee-pilot-v1',false),('rg-vmms-employee-pilot-oidc-v1',false);
    create table "managedIdentityAudit"(id text,"actorId" text,action text,"targetType" text,"targetId" text,purpose text,outcome text);
  `);
  const removed = [];
  let enabled = false;
  const fetcher = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('console.neon.tech')) return Response.json({ uri: 'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime' });
    if (path.endsWith('/subdomain')) return Response.json({ success: true, result: { enabled: false } });
    if (path.endsWith('/settings')) return Response.json({ success: true, result: { bindings: [
      { name: 'AUTH_EMPLOYEE_STAGE', type: 'service', service: 'raymond-gray-auth-staging' },
      { name: 'VMMS_EMPLOYEE_STAGE_ENABLED', type: 'plain_text', text: enabled ? 'true' : 'disabled' },
      ...['VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD','VMMS_EMPLOYEE_STAGE_CLIENT_SECRET','AUTH_STAGING_ACCESS_TOKEN']
        .map(name => ({ name, type: 'secret_text' })),
    ] } });
    if (path.includes('/secrets/') && options.method === 'DELETE') {
      removed.push(path.split('/').at(-1));
      return Response.json({ success: true, result: {} });
    }
    throw Error('unexpected target');
  };
  const makePool = () => ({ async connect() { return {
    async query(sql, params) {
      if (sql.startsWith('select current_user')) return { rows: [{ role: 'identity_eval_runtime', db: 'identity_preview_runtime', schema: 'cloudflare_migration_fixture' }] };
      const result = await db.query(sql, params);
      return { ...result, rowCount: result.affectedRows };
    }, release() {},
  }; }, async end() {} });
  return { db, fetcher, makePool, removed, enable() { enabled = true; } };
}
test('retirement bans only the synthetic user, disables pilot clients and removes protected bindings', async () => {
  const f = await fixture();
  try {
    await retireEmployeeFixture(env, f);
    assert.equal((await f.db.query('select banned from "user" where id=$1', ['rg-employee-pilot-head-7dfd58ac'])).rows[0].banned, true);
    assert.equal((await f.db.query('select count(*)::int as n from "oauthClient" where disabled=true')).rows[0].n, 2);
    assert.equal((await f.db.query('select count(*)::int as n from "managedIdentityAudit"')).rows[0].n, 1);
    assert.equal(f.removed.length, 3);
  } finally { await f.db.close(); }
});
test('retirement refuses an active gate or membership', async () => {
  const f = await fixture();
  try {
    f.enable();
    await assert.rejects(retireEmployeeFixture(env, f));
    const g = await fixture();
    try {
      await g.db.exec('insert into "managedRealmMembership" values (\'rg-employee-pilot-head-7dfd58ac\',\'active\')');
      await assert.rejects(retireEmployeeFixture(env, g));
      assert.equal(g.removed.length, 0);
    } finally { await g.db.close(); }
  } finally { await f.db.close(); }
});

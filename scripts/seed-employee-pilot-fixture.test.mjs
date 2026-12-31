import { test } from 'node:test';
import assert from 'node:assert/strict';
import { seedEmployeeFixture } from './seed-employee-pilot-fixture.mjs';
import { PGlite } from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(new URL('../identity/beta-evaluation/package.json', import.meta.url));
const { verifyPassword } = await import(pathToFileURL(require.resolve('better-auth/crypto')).href);
const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/codex/employee-invite-staging',
  NEON_API_KEY: 'synthetic', CLOUDFLARE_API_TOKEN: 'synthetic' };
function fixture(db, { fail = false, enabled = false } = {}) {
  let password;
  const fetcher = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('console.neon.tech')) return Response.json({ uri: 'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime' });
    if (path.endsWith('/subdomain')) return Response.json({ success: true, result: { enabled: false } });
    if (path.endsWith('/settings')) return Response.json({ success: true, result: { bindings: [
      { name: 'AUTH_EMPLOYEE_STAGE', type: 'service', service: 'raymond-gray-auth-staging' },
      { name: 'VMMS_EMPLOYEE_STAGE_ENABLED', type: 'plain_text', text: enabled ? 'true' : 'disabled' },
    ] } });
    if (path.endsWith('/secrets') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      assert.equal(body.name, 'VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD');
      password = body.text;
      return fail ? new Response(null, { status: 403 }) : Response.json({ success: true, result: {} });
    }
    throw Error('unexpected target');
  };
  const makePool = () => ({ async connect() { return {
    async query(sql, params) {
      if (sql.startsWith('select current_user')) return { rows: [{ role: 'identity_eval_runtime', db: 'identity_preview_runtime', schema: 'cloudflare_migration_fixture' }] };
      return db.query(sql, params);
    }, release() {},
  }; }, async end() {} });
  return { fetcher, makePool, getPassword: () => password };
}
async function database() {
  const db = new PGlite();
  await db.exec('create schema cloudflare_migration_fixture; set search_path to cloudflare_migration_fixture');
  await db.exec(await readFile(new URL('../identity/beta-evaluation/migrations/000_better_auth_schema.sql', import.meta.url), 'utf8'));
  await db.exec('alter table "user" add column banned boolean not null default false, add column "banReason" text');
  return db;
}
test('synthetic fixture stores a verified password hash and no session or membership', async () => {
  const db = await database();
  try {
    const f = fixture(db);
    await seedEmployeeFixture(env, f);
    const { rows: [account] } = await db.query('select password from account where "providerId"=\'credential\'');
    assert.equal(await verifyPassword({ hash: account.password, password: f.getPassword() }), true);
    assert.equal(account.password === f.getPassword(), false);
    assert.equal((await db.query('select count(*)::int as n from session')).rows[0].n, 0);
    await assert.rejects(seedEmployeeFixture(env, f));
  } finally { await db.close(); }
});
test('fixture fails closed and bans a partially seeded identity', async () => {
  const db = await database();
  try {
    await assert.rejects(seedEmployeeFixture({ ...env, GITHUB_REF: 'refs/heads/main' }, fixture(db)));
    await assert.rejects(seedEmployeeFixture(env, fixture(db, { enabled: true })));
    await assert.rejects(seedEmployeeFixture(env, fixture(db, { fail: true })));
    assert.equal((await db.query('select banned from "user"')).rows[0].banned, true);
  } finally { await db.close(); }
});

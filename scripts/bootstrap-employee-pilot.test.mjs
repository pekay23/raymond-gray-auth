import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bootstrapEmployeePilot } from './bootstrap-employee-pilot.mjs';

const env = { GITHUB_ACTIONS: 'true', GITHUB_REF: 'refs/heads/auth-staging-candidate',
  NEON_API_KEY: 'synthetic-neon', CLOUDFLARE_API_TOKEN: 'synthetic-cf', AUTH_STAGING_ACCESS_TOKEN: 'synthetic-gate' };
function fixture({ failSecret = false, badHost = false } = {}) {
  const events = [];
  let hash, secret;
  const fetcher = async (url, options = {}) => {
    const path = String(url);
    if (path.includes('console.neon.tech')) return Response.json({ uri:
      `postgresql://identity_eval_runtime:synthetic@${badHost ? 'wrong' : 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech'}/identity_preview_runtime?sslmode=require` });
    if (path.endsWith('/subdomain')) return Response.json({ success: true, result: { enabled: false, previews_enabled: false } });
    if (path.endsWith('/settings')) return Response.json({ success: true, result: {
      bindings: [{ name: 'AUTH_EMPLOYEE_STAGE', type: 'service', service: 'raymond-gray-auth-staging' },
        { name: 'VMMS_EMPLOYEE_STAGE_CLIENT_ID', type: 'plain_text', text: 'rg-vmms-employee-pilot-v1' },
        { name: 'VMMS_EMPLOYEE_STAGE_ENABLED', type: 'plain_text', text: 'disabled' }],
    } });
    if (path.endsWith('/secrets') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      events.push(body.name);
      if (body.name === 'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET') secret = body.text;
      if (failSecret) return new Response(null, { status: 403 });
      return Response.json({ success: true, result: {} });
    }
    throw Error('unexpected target');
  };
  const makePool = () => ({ async connect() { return {
    async query(sql, params) {
      if (sql.startsWith('select current_user')) return { rows: [{ role: 'identity_eval_runtime', db: 'identity_preview_runtime', schema: 'cloudflare_migration_fixture' }] };
      if (sql.startsWith('select count')) return { rows: [{ n: 0 }] };
      if (sql.startsWith('select "subjectType"')) return { rows: [{ subjectType: 'public', disabled: false, tokenEndpointAuthMethod: 'none',
        redirectUris: ['https://localhost:18443/api/v1/auth/oidc/callback'] }] };
      if (sql.startsWith('select 1')) return { rows: [{}] };
      if (sql.startsWith('select "allowedScopes"')) return { rows: [] };
      if (sql.includes('insert into "oauthClient"')) { hash = params[2]; events.push('registered-disabled'); }
      if (sql.startsWith('update "oauthClient"')) { events.push('enabled'); return { rowCount: 1 }; }
      if (sql === 'COMMIT') events.push('commit');
      return { rows: [] };
    }, release() {},
  }; }, async end() {} });
  return { fetcher, makePool, events, checkHash: () => hash === createHash('sha256').update(secret).digest('base64url') };
}

test('bootstrap transfers only to the fixed private Worker before enabling the client', async () => {
  const f = fixture();
  await bootstrapEmployeePilot(env, f);
  assert.deepEqual(f.events, ['registered-disabled', 'commit', 'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET', 'AUTH_STAGING_ACCESS_TOKEN', 'enabled']);
  assert.equal(f.checkHash(), true);
});

test('bootstrap fails closed on wrong scope or custody failure', async () => {
  const wrong = fixture({ badHost: true });
  await assert.rejects(bootstrapEmployeePilot(env, wrong));
  assert.deepEqual(wrong.events, []);
  const failed = fixture({ failSecret: true });
  await assert.rejects(bootstrapEmployeePilot(env, failed));
  assert.equal(failed.events.includes('enabled'), false);
  await assert.rejects(bootstrapEmployeePilot({ ...env, GITHUB_REF: 'refs/heads/main' }, fixture()));
});

test('bootstrap SQL matches the Auth staging schema and stores only a hash', async () => {
  const { PGlite } = await import('../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js');
  const { readFile } = await import('node:fs/promises');
  const db = new PGlite();
  const f = fixture();
  let transferred;
  const fetcher = async (url, options) => {
    if (String(url).endsWith('/secrets') && options.method === 'PUT') {
      const body = JSON.parse(options.body);
      if (body.name === 'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET') transferred = body.text;
    }
    return f.fetcher(url, options);
  };
  try {
    await db.exec('create schema cloudflare_migration_fixture; set search_path to cloudflare_migration_fixture');
    for (const file of ['000_better_auth_schema.sql', '002_identity_control_plane.sql']) {
      await db.exec(await readFile(new URL(`../identity/beta-evaluation/migrations/${file}`, import.meta.url), 'utf8'));
    }
    await db.exec('alter table "user" add column banned boolean not null default false');
    await db.query('insert into "user"(id,name,email,"emailVerified",banned) values($1,$2,$3,false,true)',
      ['synthetic-actor', 'Synthetic', 'actor@example.test']);
    await db.query(`insert into "oauthClient"(id,"clientId","subjectType","tokenEndpointAuthMethod","redirectUris")
      values($1,$1,'public','none',$2)`, ['rg-vmms-employee-pilot-oidc-v1', '["https://localhost:18443/api/v1/auth/oidc/callback"]']);
    await db.query('insert into "managedRealm"(id,slug,name,"createdBy") values($1,$1,$1,$2)', ['rg-vmms-employee-pilot', 'synthetic-actor']);
    await db.query('insert into "managedRealmClient"("realmId","clientId","createdBy") values($1,$2,$3)',
      ['rg-vmms-employee-pilot', 'rg-vmms-employee-pilot-oidc-v1', 'synthetic-actor']);
    const makePool = () => ({ async connect() { return {
      async query(sql, params) {
        if (sql.startsWith('select current_user')) return { rows: [{ role: 'identity_eval_runtime', db: 'identity_preview_runtime', schema: 'cloudflare_migration_fixture' }] };
        const result = await db.query(sql, params);
        return { ...result, rowCount: result.affectedRows ?? result.rows.length };
      }, release() {},
    }; }, async end() {} });
    await bootstrapEmployeePilot(env, { fetcher, makePool });
    const { rows: [client] } = await db.query('select "clientSecret",disabled,"clientCredentialsScopes" from "oauthClient" where "clientId"=$1',
      ['rg-vmms-employee-pilot-v1']);
    assert.equal(client.clientSecret, createHash('sha256').update(transferred).digest('base64url'));
    assert.equal(client.disabled, false);
    assert.deepEqual(client.clientCredentialsScopes, ['employee.invitations']);
    assert.equal((await db.query('select count(*)::int as n from "managedRealmMembership"')).rows[0].n, 0);
  } finally { await db.close(); }
});

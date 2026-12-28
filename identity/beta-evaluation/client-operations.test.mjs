import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createControlPlane } from './control-plane.mjs';

test('rotation survives audit failure and requires explicit reconciliation', async () => {
  const db = new PGlite();
  let failAudit = true;
  let rotations = 0;
  const query = async (sql, params) => {
    if (failAudit && sql.includes('insert into "managedIdentityAudit"')) throw new Error('synthetic audit failure');
    const result = await db.query(sql, params);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  try {
    await db.exec(`create table "managedIdentitySchemaMigration" (version integer primary key);
      create table "managedRealmClient" ("clientId" text);
      create table "oauthClient" ("clientId" text primary key, "postLogoutRedirectUris" text[]);
      create table "managedIdentityAudit" (id text, "actorId" text, action text, "targetType" text, "targetId" text, purpose text, outcome text);
      insert into "managedRealmClient" values ('demo');
      insert into "oauthClient" values ('demo', '{}');`);
    const migration = await readFile(new URL('./migrations/004_client_operations.sql', import.meta.url), 'utf8');
    await db.exec(migration); await db.exec(migration);
    const auth = { api: {
      getSession: async () => ({ user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() } }),
      rotateClientSecret: async () => { rotations++; return { client_secret: 'synthetic-only' }; },
    } };
    const origin = 'https://auth.example.test';
    const handler = createControlPlane({ pool, auth, origin, ownerEmail: 'owner@example.test' });
    const request = (path, body) => handler(new Request(`${origin}/api/auth/managed/admin${path}`, {
      method: body ? 'POST' : 'GET', headers: { origin, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }));
    const first = await (await request('/clients/rotate', { clientId: 'demo' })).json();
    assert.equal(first.clientSecret, 'synthetic-only');
    assert.equal(first.auditPending, true);
    assert.equal((await request('/clients/rotate', { clientId: 'demo' })).status, 409);
    assert.equal(rotations, 1);
    const pending = await (await request('/client-operations')).json();
    assert.equal(pending.operations.length, 1);
    assert.equal(JSON.stringify(pending).includes('synthetic-only'), false);
    assert.equal((await request('/client-operations/resolve', { id: first.operationId, reason: 'Verified separately', confirmed: true })).status, 500);
    failAudit = false;
    assert.equal((await request('/client-operations/resolve', { id: first.operationId, reason: 'Verified separately', confirmed: true })).status, 200);
    assert.equal((await (await request('/client-operations')).json()).operations.length, 0);
    assert.equal(rotations, 1);
  } finally { await db.close(); }
});

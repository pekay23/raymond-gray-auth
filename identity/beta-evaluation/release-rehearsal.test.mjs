import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createCloudflareWorker } from './cloudflare-worker.mjs';

test('production Worker readiness follows additive migration and closes its service', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  let closed = 0;
  const worker = createCloudflareWorker({
    createService: () => ({ pool: db, close: async () => { closed++; } }),
  });
  const origin = 'https://auth.raymond-gray.org';
  const env = { RG_AUTH_MODE: 'production', AUTH_PUBLIC_URL: origin };
  const ready = () => worker.fetch(new Request(`${origin}/api/auth/managed/readiness`), env);
  try {
    await db.exec(`create table "managedIdentitySchemaMigration" (version integer primary key);
      create table "managedIdentityAudit" (purpose text not null);
      insert into "managedIdentitySchemaMigration" values (2),(3);`);
    assert.equal((await ready()).status, 503);
    const migration = await readFile(new URL('./migrations/004_client_operations.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    const result = await ready();
    assert.equal(result.status, 200);
    assert.equal(await result.text(), '');
    assert.equal(closed, 2);
    assert.equal((await worker.fetch(new Request('https://other.example.test/api/auth/managed/readiness'), env)).status, 403);
    assert.equal(closed, 2);
  } finally { await db.close(); }
});

test('release migrations grant only the runtime access needed for readiness', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const migration = name => readFile(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
  try {
    await db.exec(await migration('000_better_auth_schema.sql'));
    await db.exec('create role raymond_auth_managed_runtime');
    await db.exec(await migration('002_identity_control_plane.sql'));
    await db.exec(await migration('003_audit_lookup_purpose.sql'));
    await db.exec(await migration('004_client_operations.sql'));
    await db.exec('set role raymond_auth_managed_runtime');
    const { schemaReady } = await import('./schema-readiness.mjs');
    assert.equal(await schemaReady(db), true);
    const { rows: [grants] } = await db.query(`select
      has_table_privilege(current_user, '"managedIdentityAudit"', 'UPDATE') as rewrite_audit,
      has_table_privilege(current_user, '"managedIdentitySchemaMigration"', 'UPDATE') as rewrite_version,
      has_table_privilege(current_user, '"managedClientOperation"', 'DELETE') as delete_operation`);
    assert.deepEqual(grants, { rewrite_audit: false, rewrite_version: false, delete_operation: false });
  } finally { await db.close(); }
});

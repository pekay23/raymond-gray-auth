import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schemaReady } from './schema-readiness.mjs';

test('schema readiness fails closed on missing grants, migrations and database errors', async () => {
  for (const result of [
    { versions: true, operations: true, audit: true, provider: true },
    { versions: false, operations: true, audit: true, provider: true },
    { versions: true, operations: false, audit: true, provider: true },
    { versions: true, operations: true, audit: false, provider: true },
    { versions: true, operations: true, audit: true, provider: false },
  ]) {
    const ready = await schemaReady({ query: async () => ({ rows: [result] }) });
    assert.equal(ready, Object.values(result).every(Boolean));
  }
  assert.equal(await schemaReady({ query: async () => { throw new Error('synthetic'); } }), false);
});

test('readiness checks actual PostgreSQL schema and migration state', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { readFile } = await import('node:fs/promises');
  const db = new PGlite();
  try {
    assert.equal(await schemaReady(db), false);
    await db.exec(`create table "managedIdentitySchemaMigration" (version integer primary key);
      create table "managedIdentityAudit" (purpose text not null);
      create table "oauthClient" (id text);
      create table "oauthResource" (id text);
      insert into "managedIdentitySchemaMigration" values (2),(3);`);
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/004_client_operations.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/005_oauth_provider_fields.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), true);
  } finally { await db.close(); }
});

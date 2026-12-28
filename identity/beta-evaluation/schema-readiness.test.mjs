import { test } from 'node:test';
import assert from 'node:assert/strict';
import { schemaReady } from './schema-readiness.mjs';

test('schema readiness fails closed on missing grants, migrations and database errors', async () => {
  for (const result of [
    { versions: true, operations: true, audit: true, provider: true, suspension: true, rate_limit: true },
    { versions: false, operations: true, audit: true, provider: true, suspension: true, rate_limit: true },
    { versions: true, operations: false, audit: true, provider: true, suspension: true, rate_limit: true },
    { versions: true, operations: true, audit: false, provider: true, suspension: true, rate_limit: true },
    { versions: true, operations: true, audit: true, provider: false, suspension: true, rate_limit: true },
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
      create table "user" (id text primary key);
      create table "session" ("userId" text);
      create table "passkey" (id text);
      create table "twoFactor" (id text);
      create table "oauthRefreshToken" ("userId" text);
      create table "oauthAccessToken" ("userId" text);
      insert into "managedIdentitySchemaMigration" values (2),(3);`);
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/004_client_operations.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/005_oauth_provider_fields.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/006_central_identity_suspension.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), false);
    await db.exec(await readFile(new URL('./migrations/007_durable_auth_rate_limit.sql', import.meta.url), 'utf8'));
    assert.equal(await schemaReady(db), true);
    await db.exec('alter table "session" disable trigger managed_identity_session_guard');
    assert.equal(await schemaReady(db), false);
  } finally { await db.close(); }
});


test('suspension migration refuses unrelated database schemas', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { readFile } = await import('node:fs/promises');
  const db = await PGlite.create();
  try {
    await db.exec('create schema unrelated; set search_path=unrelated');
    await assert.rejects(db.exec(await readFile(new URL('./migrations/006_central_identity_suspension.sql', import.meta.url), 'utf8')), /Unexpected identity migration scope/);
    await db.exec('rollback');
  } finally { await db.close(); }
});

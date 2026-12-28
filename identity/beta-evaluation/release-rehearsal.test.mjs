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
      create table "oauthClient" (id text);
      create table "oauthResource" (id text);
      create table "user" (id text primary key);
      create table "session" ("userId" text);
      create table "passkey" (id text);
      create table "twoFactor" (id text);
      create table "oauthRefreshToken" ("userId" text);
      create table "oauthAccessToken" ("userId" text);
      insert into "managedIdentitySchemaMigration" values (2),(3);`);
    assert.equal((await ready()).status, 503);
    const migration = await readFile(new URL('./migrations/004_client_operations.sql', import.meta.url), 'utf8');
    await db.exec(migration);
    assert.equal((await ready()).status, 503);
    await db.exec(await readFile(new URL('./migrations/005_oauth_provider_fields.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('./migrations/006_central_identity_suspension.sql', import.meta.url), 'utf8'));
    await db.exec(await readFile(new URL('./migrations/007_durable_auth_rate_limit.sql', import.meta.url), 'utf8'));
    const result = await ready();
    assert.equal(result.status, 200);
    assert.equal(await result.text(), '');
    assert.equal(closed, 3);
    assert.equal((await worker.fetch(new Request('https://other.example.test/api/auth/managed/readiness'), env)).status, 403);
    assert.equal(closed, 3);
  } finally { await db.close(); }
});

test('release migrations grant only the runtime access needed for readiness', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const migration = name => readFile(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
  try {
    await db.exec(await migration('000_better_auth_schema.sql'));
    await db.exec('create role raymond_auth_managed_runtime');
    // Match the existing identity runtime's access to provider tables.
    await db.exec('grant select, insert, update, delete on "oauthClient", "oauthResource", "user", "session", "passkey", "twoFactor", "oauthRefreshToken", "oauthAccessToken" to raymond_auth_managed_runtime');
    // Rehearse upgrading a pre-5 installation as well as fresh bootstrap.
    await db.exec('alter table "oauthClient" drop column "idTokenSignedResponseAlg"; alter table "oauthResource" drop column "accessTokenFormat"');
    await db.exec(await migration('002_identity_control_plane.sql'));
    await db.exec(await migration('003_audit_lookup_purpose.sql'));
    await db.exec(await migration('004_client_operations.sql'));
    await db.exec(await migration('005_oauth_provider_fields.sql'));
    await db.exec(await migration('006_central_identity_suspension.sql'));
    await db.exec(await migration('007_durable_auth_rate_limit.sql'));
    await db.exec('set role raymond_auth_managed_runtime');
    const { schemaReady } = await import('./schema-readiness.mjs');
    assert.equal(await schemaReady(db), true);
    const { rows: [grants] } = await db.query(`select
      has_table_privilege(current_user, '"managedIdentityAudit"', 'UPDATE') as rewrite_audit,
      has_table_privilege(current_user, '"managedIdentitySchemaMigration"', 'UPDATE') as rewrite_version,
      has_table_privilege(current_user, '"managedClientOperation"', 'DELETE') as delete_operation,
      has_table_privilege(current_user, '"managedFactorRecovery"', 'DELETE') as delete_recovery,
      has_table_privilege(current_user, '"managedIdentityAdmin"', 'UPDATE') as grant_admin`);
    assert.deepEqual(grants, { rewrite_audit: false, rewrite_version: false, delete_operation: false, delete_recovery: false, grant_admin: false });
  } finally { await db.close(); }
});

test('provider migration preserves existing registrations and is repeatable', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const migration = name => readFile(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
  try {
    await db.exec(await migration('000_better_auth_schema.sql'));
    await db.exec(await migration('002_identity_control_plane.sql'));
    await db.exec(await migration('003_audit_lookup_purpose.sql'));
    await db.exec(await migration('004_client_operations.sql'));
    await db.exec('alter table "oauthClient" drop column "idTokenSignedResponseAlg"; alter table "oauthResource" drop column "accessTokenFormat"');
    await db.exec(`insert into "oauthClient" (id, "clientId", "redirectUris") values ('synthetic-client', 'synthetic-client', '["https://example.test/callback"]');
      insert into "oauthResource" (id, identifier, name) values ('synthetic-resource', 'synthetic-resource', 'Synthetic');`);
    const upgrade = await migration('005_oauth_provider_fields.sql');
    await db.exec(upgrade);
    await db.exec(upgrade);
    const { rows: [client] } = await db.query('select "clientId", "redirectUris", "idTokenSignedResponseAlg" from "oauthClient"');
    assert.deepEqual(client, { clientId: 'synthetic-client', redirectUris: ['https://example.test/callback'], idTokenSignedResponseAlg: null });
    const { rows: [resource] } = await db.query('select identifier, "accessTokenFormat" from "oauthResource"');
    assert.deepEqual(resource, { identifier: 'synthetic-resource', accessTokenFormat: null });
    const { rows } = await db.query('select version from "managedIdentitySchemaMigration" where version=5');
    assert.equal(rows.length, 1);
  } finally { await db.close(); }
});

test('synthetic backup restores the pre-upgrade identity schema and registration', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  let restored;
  const migration = name => readFile(new URL(`./migrations/${name}`, import.meta.url), 'utf8');
  try {
    await db.exec(await migration('000_better_auth_schema.sql'));
    await db.exec(await migration('002_identity_control_plane.sql'));
    await db.exec(await migration('003_audit_lookup_purpose.sql'));
    await db.exec(await migration('004_client_operations.sql'));
    await db.exec('alter table "oauthClient" drop column "idTokenSignedResponseAlg"; alter table "oauthResource" drop column "accessTokenFormat"');
    await db.exec(`insert into "oauthClient" (id, "clientId", "redirectUris")
      values ('synthetic-restore', 'synthetic-restore', '["https://example.test/callback"]')`);
    const backup = await db.dumpDataDir();
    await db.exec(await migration('005_oauth_provider_fields.sql'));
    restored = await PGlite.create({ loadDataDir: backup });
    const { rows: [client] } = await restored.query('select "clientId", "redirectUris" from "oauthClient"');
    assert.deepEqual(client, { clientId: 'synthetic-restore', redirectUris: ['https://example.test/callback'] });
    const { rows: [versions] } = await restored.query('select count(*)::int as count from "managedIdentitySchemaMigration" where version=5');
    assert.equal(versions.count, 0);
    await restored.exec(await migration('005_oauth_provider_fields.sql'));
    await restored.exec(await migration('006_central_identity_suspension.sql'));
    await restored.exec(await migration('007_durable_auth_rate_limit.sql'));
    const { schemaReady } = await import('./schema-readiness.mjs');
    assert.equal(await schemaReady(restored), true);
  } finally {
    if (restored) await restored.close();
    await db.close();
  }
});

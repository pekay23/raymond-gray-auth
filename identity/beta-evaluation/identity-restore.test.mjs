import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { schemaReady } from './schema-readiness.mjs';

test('synthetic identity backup restores schema and preserves records independently', { timeout: 120000 }, async () => {
  const source = await PGlite.create();
  let restored;
  try {
    await source.exec('create role raymond_auth_managed_runtime');
    for (const migration of [
      '000_better_auth_schema.sql', '001_auth_step_up_attempts.sql',
      '002_identity_control_plane.sql', '003_audit_lookup_purpose.sql',
      '004_client_operations.sql', '005_oauth_provider_fields.sql', '006_central_identity_suspension.sql', '007_durable_auth_rate_limit.sql',
    ]) {
      await source.exec(await readFile(new URL(`./migrations/${migration}`, import.meta.url), 'utf8'));
    }
    await source.query('insert into "user" (id,name,email,"emailVerified") values ($1,$2,$3,$4)',
      ['synthetic-user', 'Synthetic', 'restore@example.test', true]);
    assert.equal(await schemaReady(source), true);
    const backup = await source.dumpDataDir('gzip', true);
    restored = await PGlite.create({ loadDataDir: backup });
    assert.equal(await schemaReady(restored), true);
    const readUser = db => db.query('select id,email,"emailVerified" from "user" where id=$1', ['synthetic-user']);
    assert.deepEqual((await readUser(restored)).rows, (await readUser(source)).rows);
    await restored.query('update "user" set name=$1 where id=$2', ['Restored', 'synthetic-user']);
    assert.equal((await source.query('select name from "user" where id=$1', ['synthetic-user'])).rows[0].name, 'Synthetic');
  } finally {
    if (restored) await restored.close();
    await source.close();
  }
});

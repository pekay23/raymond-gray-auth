import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createManagedAdminClientPrivileges } from './auth.mjs';

test('OAuth client management is limited to verified managed admins', async () => {
  const calls = [];
  const allowed = createManagedAdminClientPrivileges({ query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 1 }; } });
  assert.equal(await allowed({ action: 'create', user: { id: 'synthetic-admin', emailVerified: true } }), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ['synthetic-admin']);
  assert.match(calls[0].sql, /managedIdentityAdmin/);
  assert.equal(await allowed({ action: 'create', user: { id: 'unverified', emailVerified: false } }), false);
  assert.equal(await allowed({ action: 'update', user: { id: 'synthetic-admin', emailVerified: true } }), true);
  assert.equal(await allowed({ action: 'rotate', user: { id: 'synthetic-admin', emailVerified: true } }), true);
  assert.equal(await allowed({ action: 'delete', user: { id: 'synthetic-admin', emailVerified: true } }), false);
  assert.equal(calls.length, 3);
  const denied = createManagedAdminClientPrivileges({ query: async () => ({ rowCount: 0 }) });
  assert.equal(await denied({ action: 'create', user: { id: 'other-user', emailVerified: true } }), false);
  const unavailable = createManagedAdminClientPrivileges({ query: async () => { throw new Error('schema unavailable'); } });
  assert.equal(await unavailable({ action: 'create', user: { id: 'synthetic-admin', emailVerified: true } }), false);
});

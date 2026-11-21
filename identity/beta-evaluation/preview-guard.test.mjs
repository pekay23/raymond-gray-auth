import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createPreviewAdminClientPrivileges, createProtectedPreviewAuth } from './auth.mjs';
import handler from './api/index.mjs';

test('hosted evaluation refuses production, wrong projects and other databases', async () => {
  const env = {
    VERCEL_ENV: 'preview', VERCEL_URL: 'raymond-gray-auth-example.vercel.app', VERCEL_PROJECT_ID: 'prj_synthetic', AUTH_PREVIEW_PROJECT_ID: 'prj_synthetic',
    AUTH_PREVIEW_SECRET: 'synthetic-preview-secret-only-01234567890123456789012345', AUTH_PREVIEW_DIGEST_KEY: 'synthetic-preview-digest-only-01234567890123456789012345',
    AUTH_PREVIEW_DATABASE_URL: 'postgresql://synthetic:synthetic@ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech/identity_preview_runtime?sslmode=require',
  };
  for (const change of [
    { VERCEL_ENV: 'production' }, { VERCEL_URL: 'attacker.example.test' }, { VERCEL_PROJECT_ID: 'prj_other' },
    { AUTH_PREVIEW_DATABASE_URL: 'postgresql://synthetic:synthetic@localhost/identity_evaluation?sslmode=require' },
    { AUTH_PREVIEW_DATABASE_URL: 'postgresql://synthetic:synthetic@ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth?sslmode=require' },
    { AUTH_PREVIEW_SECRET: 'short' },
  ]) assert.throws(() => createProtectedPreviewAuth({ ...env, ...change }));
  const preview = createProtectedPreviewAuth(env);
  assert.equal(preview.origin, 'https://raymond-gray-auth-example.vercel.app');
  await preview.close();
  const response = await handler.fetch(new Request('http://127.0.0.1/sign-in'));
  assert.equal(response.status, 503);
});

test('Preview OAuth client creation is limited to verified managed admins', async () => {
  const calls = [];
  const allowed = createPreviewAdminClientPrivileges({ query: async (sql, params) => { calls.push({ sql, params }); return { rowCount: 1 }; } });
  assert.equal(await allowed({ action: 'create', user: { id: 'synthetic-admin', emailVerified: true } }), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].params, ['synthetic-admin']);
  assert.match(calls[0].sql, /managedIdentityAdmin/);
  assert.equal(await allowed({ action: 'create', user: { id: 'unverified', emailVerified: false } }), false);
  assert.equal(await allowed({ action: 'update', user: { id: 'synthetic-admin', emailVerified: true } }), false);
  assert.equal(calls.length, 1);
  const denied = createPreviewAdminClientPrivileges({ query: async () => ({ rowCount: 0 }) });
  assert.equal(await denied({ action: 'create', user: { id: 'other-user', emailVerified: true } }), false);
  const unavailable = createPreviewAdminClientPrivileges({ query: async () => { throw new Error('schema unavailable'); } });
  assert.equal(await unavailable({ action: 'create', user: { id: 'synthetic-admin', emailVerified: true } }), false);
});

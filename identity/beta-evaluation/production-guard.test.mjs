import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createCloudflareAuth } from './auth.mjs';

const origin = 'https://auth.raymond-gray.org';
const productionEnv = {
  RG_AUTH_MODE: 'production', AUTH_PUBLIC_URL: origin,
  AUTH_SECRET: 'synthetic-production-secret-only-012345678901234567890123456789',
  AUTH_DIGEST_KEY: 'synthetic-production-digest-only-012345678901234567890123456789',
  AUTH_DATABASE_URL: 'postgresql://raymond_auth_managed_runtime:synthetic@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth_managed?sslmode=require',
  AUTH_GOOGLE_CLIENT_ID: 'synthetic-google-client', AUTH_GOOGLE_CLIENT_SECRET: 'synthetic-google-secret',
  AUTH_OAUTH_CLIENT_ADMIN_EMAIL: 'owner@example.test', AUTH_OWNER_BOOTSTRAP_EMAIL: 'owner@example.test',
  RESEND_API_KEY: 'synthetic-resend-token', EMAIL_FROM: 'owner@example.test',
};
const createProductionAuth = env => createCloudflareAuth(env, origin);

test('production requires the canonical origin, restricted database and configured providers', async () => {
  for (const change of [
    { RG_AUTH_MODE: 'preview' }, { AUTH_PUBLIC_URL: 'https://attacker.example.test' },
    { AUTH_DATABASE_URL: 'postgresql://synthetic:synthetic@localhost/raymond_gray_auth_managed?sslmode=require' },
    { AUTH_DATABASE_URL: productionEnv.AUTH_DATABASE_URL.replace('raymond_gray_auth_managed?', 'raymond_gray_auth?') },
    { AUTH_SECRET: 'short' }, { AUTH_GOOGLE_CLIENT_SECRET: undefined },
    { AUTH_OWNER_BOOTSTRAP_EMAIL: undefined }, { RESEND_API_KEY: undefined },
  ]) assert.throws(() => createProductionAuth({ ...productionEnv, ...change }));
  const service = createProductionAuth(productionEnv);
  try {
    assert.equal(service.origin, origin);
    assert.deepEqual(service.availableProviders, ['google']);
    assert.equal(service.availablePasskeys, true);
    assert.equal(service.auth.options.plugins.find(plugin => plugin.id === 'passkey').options.authenticatorSelection.userVerification, 'required');
    assert.equal(service.auth.options.plugins.find(plugin => plugin.id === 'two-factor').options.allowPasswordless, true);
  } finally { await service.close(); }
});

test('OAuth client operations require the verified configured admin', async () => {
  const service = createProductionAuth(productionEnv);
  try {
    const provider = service.auth.options.plugins.find(plugin => plugin.id === 'oauth-provider');
    const user = { email: 'owner@example.test', emailVerified: true };
    assert.equal(await provider.options.clientPrivileges({ action: 'create', user }), true);
    assert.equal(await provider.options.clientPrivileges({ action: 'update', user }), true);
    assert.equal(await provider.options.clientPrivileges({ action: 'rotate', user }), true);
    assert.equal(await provider.options.clientPrivileges({ action: 'create', user: { ...user, emailVerified: false } }), false);
    assert.equal(await provider.options.clientPrivileges({ action: 'create', user: { ...user, email: 'other@example.test' } }), false);
    assert.equal(await provider.options.clientPrivileges({ action: 'delete', user }), false);
  } finally { await service.close(); }
});

test('owner bootstrap admits only the verified configured Google owner', async () => {
  const service = createProductionAuth(productionEnv);
  try {
    assert.equal(service.auth.options.socialProviders.google.disableSignUp, false);
    assert.equal(service.auth.options.emailAndPassword.disableSignUp, true);
    assert.equal(service.auth.options.account.accountLinking.disableImplicitLinking, true);
    const beforeCreate = service.auth.options.databaseHooks.user.create.before;
    const verified = { email: 'OWNER@example.test', emailVerified: true };
    assert.deepEqual(await beforeCreate(verified), { data: verified });
    assert.equal(await beforeCreate({ email: 'owner@example.test', emailVerified: false }), false);
    assert.equal(await beforeCreate({ email: 'other@example.test', emailVerified: true }), false);
  } finally { await service.close(); }
});

test('owner bootstrap must match the configured operator', () => {
  assert.throws(() => createProductionAuth({ ...productionEnv, AUTH_OWNER_BOOTSTRAP_EMAIL: 'other@example.test' }), /Owner bootstrap must match/);
});

import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createProductionAuth } from './auth.mjs';

const productionEnv = {
  VERCEL_ENV: 'production', VERCEL_PROJECT_ID: 'prj_synthetic', AUTH_PRODUCTION_PROJECT_ID: 'prj_synthetic',
  AUTH_PUBLIC_URL: 'https://auth.raymond-gray.org',
  AUTH_SECRET: 'synthetic-production-secret-only-012345678901234567890123456789',
  AUTH_DIGEST_KEY: 'synthetic-production-digest-only-012345678901234567890123456789',
  AUTH_DATABASE_URL: 'postgresql://synthetic:synthetic@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth_managed?sslmode=require',
};

test('production identity requires the existing Vercel project, canonical issuer, and isolated Neon database', async () => {
  for (const change of [
    { VERCEL_ENV: 'preview' }, { VERCEL_PROJECT_ID: 'prj_other' },
    { AUTH_PUBLIC_URL: 'https://attacker.example.test' },
    { AUTH_DATABASE_URL: 'postgresql://synthetic:synthetic@localhost/raymond_gray_auth_managed?sslmode=require' },
    { AUTH_DATABASE_URL: 'postgresql://synthetic:synthetic@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth?sslmode=require' },
    { AUTH_SECRET: 'short' },
  ]) assert.throws(() => createProductionAuth({ ...productionEnv, ...change }));
  const service = createProductionAuth(productionEnv);
  assert.equal(service.origin, 'https://auth.raymond-gray.org');
  assert.deepEqual(service.availableProviders, []);
  assert.equal(service.availablePasskeys, true);
  assert.ok(service.auth.options.plugins.some(plugin => plugin.id === 'passkey'));
  assert.equal(service.auth.options.plugins.find(plugin => plugin.id === 'passkey').options.authenticatorSelection.userVerification, 'required');
  assert.equal(service.auth.options.plugins.find(plugin => plugin.id === 'two-factor').options.allowPasswordless, true);
  await service.close();
});

test('production owner testing can use the protected project domain without registering project-domain passkeys', async () => {
  const service = createProductionAuth({ ...productionEnv, AUTH_PUBLIC_URL: 'https://raymond-gray-auth.vercel.app' });
  assert.equal(service.origin, 'https://raymond-gray-auth.vercel.app');
  assert.equal(service.availablePasskeys, false);
  assert.equal(service.auth.options.plugins.some(plugin => plugin.id === 'passkey'), false);
  await service.close();
});

test('production identity rejects partial Google OAuth configuration', async () => {
  assert.throws(() => createProductionAuth({ ...productionEnv, AUTH_GOOGLE_CLIENT_ID: 'synthetic-id' }));
});

test('OAuth client creation is restricted to the verified configured admin and create action', async () => {
  const service = createProductionAuth({ ...productionEnv, AUTH_OAUTH_CLIENT_ADMIN_EMAIL: 'owner-test@example.test' });
  try {
    const provider = service.auth.options.plugins.find(plugin => plugin.id === 'oauth-provider');
    const allowed = await provider.options.clientPrivileges({ action: 'create', user: { email: 'owner-test@example.test', emailVerified: true } });
    const unverified = await provider.options.clientPrivileges({ action: 'create', user: { email: 'owner-test@example.test', emailVerified: false } });
    const otherUser = await provider.options.clientPrivileges({ action: 'create', user: { email: 'other@example.test', emailVerified: true } });
    const update = await provider.options.clientPrivileges({ action: 'update', user: { email: 'owner-test@example.test', emailVerified: true } });
    assert.equal(allowed, true);
    assert.equal(unverified, false);
    assert.equal(otherUser, false);
    assert.equal(update, false);
  } finally { await service.close(); }
});

test('owner bootstrap creates only the configured verified Google owner while preserving closed password signup', { timeout: 30000 }, async () => {
  const owner = 'owner@example.test';
  const service = createProductionAuth({
    ...productionEnv,
    AUTH_GOOGLE_CLIENT_ID: 'synthetic-google-client',
    AUTH_GOOGLE_CLIENT_SECRET: 'synthetic-google-secret',
    AUTH_OAUTH_CLIENT_ADMIN_EMAIL: owner,
    AUTH_OWNER_BOOTSTRAP_EMAIL: owner,
  });
  try {
    assert.equal(service.auth.options.socialProviders.google.disableSignUp, false);
    assert.equal(service.auth.options.emailAndPassword.disableSignUp, true);
    assert.equal(service.auth.options.account.accountLinking.disableImplicitLinking, true);
    const beforeCreate = service.auth.options.databaseHooks.user.create.before;
    const verified = { email: 'OWNER@example.test', emailVerified: true };
    assert.deepEqual(await beforeCreate(verified), { data: verified });
    assert.equal(await beforeCreate({ email: owner, emailVerified: false }), false);
    assert.equal(await beforeCreate({ email: 'other@example.test', emailVerified: true }), false);
    const oauth = service.auth.options.plugins.find(plugin => plugin.id === 'oauth-provider');
    assert.equal(await oauth.options.clientPrivileges({ action: 'create', user: { email: owner, emailVerified: true } }), true);
    assert.equal(await oauth.options.clientPrivileges({ action: 'create', user: { email: 'other@example.test', emailVerified: true } }), false);
  } finally { await service.close(); }
});

test('owner bootstrap fails closed unless its email matches the auth operator', async () => {
  assert.throws(() => createProductionAuth({
    ...productionEnv,
    AUTH_OAUTH_CLIENT_ADMIN_EMAIL: 'owner@example.test',
    AUTH_OWNER_BOOTSTRAP_EMAIL: 'other@example.test',
  }), /Owner bootstrap must match/);
});

test('configured auth operator does not reopen Google signup when owner bootstrap is off', async () => {
  const service = createProductionAuth({
    ...productionEnv,
    AUTH_GOOGLE_CLIENT_ID: 'synthetic-google-client',
    AUTH_GOOGLE_CLIENT_SECRET: 'synthetic-google-secret',
    AUTH_OAUTH_CLIENT_ADMIN_EMAIL: 'owner@example.test',
  });
  try {
    assert.equal(service.auth.options.socialProviders.google.disableSignUp, true);
    assert.equal(service.auth.options.databaseHooks.user, undefined);
  } finally { await service.close(); }
});

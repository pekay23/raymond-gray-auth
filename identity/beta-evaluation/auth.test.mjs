import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createEvaluationAuth, createProtectedPreviewAuth } from './auth.mjs';
let handleOAuthUserInfo;
try {
  ({ handleOAuthUserInfo } = await import('./node_modules/better-auth/dist/oauth2/link-account.mjs'));
} catch {
  try {
    ({ handleOAuthUserInfo } = await import('../../node_modules/better-auth/dist/oauth2/link-account.mjs'));
  } catch {
    handleOAuthUserInfo = null;
  }
}

test('evaluation auth preserves the identity security configuration', { skip: !handleOAuthUserInfo }, async () => {
  const { auth, close } = createEvaluationAuth({});
  try {
    assert.equal(auth.options.account.accountLinking.disableImplicitLinking, true);
    assert.equal(auth.options.account.accountLinking.allowDifferentEmails, true);
    assert.equal(auth.options.emailAndPassword.disableSignUp, true);
    assert.deepEqual(auth.options.account.accountLinking.trustedProviders, []);
    const passkeyPlugin = auth.options.plugins.find(plugin => plugin.id === 'passkey');
    assert.equal(passkeyPlugin.options.authenticatorSelection.userVerification, 'required');
    const provider = auth.options.plugins.find(plugin => plugin.id === 'oauth-provider');
    assert.ok(provider);
  } finally {
    await close();
  }
});

test('configured preview social providers cannot create new identities', async () => {
  const { auth, close } = createProtectedPreviewAuth({
    VERCEL_ENV: 'preview', VERCEL_URL: 'raymond-gray-auth-synthetic.vercel.app', VERCEL_PROJECT_ID: 'prj_synthetic', AUTH_PREVIEW_PROJECT_ID: 'prj_synthetic',
    AUTH_PREVIEW_SECRET: 'synthetic-preview-secret-only-01234567890123456789012345', AUTH_PREVIEW_DIGEST_KEY: 'synthetic-preview-digest-only-01234567890123456789012345',
    AUTH_PREVIEW_DATABASE_URL: 'postgresql://synthetic:synthetic@ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech/identity_preview_runtime?sslmode=require',
    AUTH_GOOGLE_CLIENT_ID: 'synthetic.apps.googleusercontent.com', AUTH_GOOGLE_CLIENT_SECRET: 'synthetic-google-oauth-secret-value',
  });
  try {
    assert.equal(auth.options.socialProviders.google.disableSignUp, true);
    assert.deepEqual(auth.options.socialProviders.google, { clientId: 'synthetic.apps.googleusercontent.com', clientSecret: 'synthetic-google-oauth-secret-value', disableSignUp: true });
  } finally { await close(); }
});

test('same-email OAuth sign-in cannot implicitly link an existing account', async () => {
  let linkCalls = 0;
  const context = {
    context: {
      options: { account: { accountLinking: { enabled: true, disableImplicitLinking: true } } },
      trustedProviders: [],
      logger: { warn() {}, error() {} },
      internalAdapter: {
        async findAccountOwnerByKey() { return null; },
        async findUserByEmail() { return { user: { id: 'existing', emailVerified: true }, accounts: [] }; },
        async linkAccount() { linkCalls++; },
      },
    },
  };
  const result = await handleOAuthUserInfo(context, {
    account: { providerId: 'google', accountId: 'synthetic-google-subject' },
    userInfo: { email: 'synthetic@example.test', emailVerified: true },
  });
  assert.equal(result.error, 'account not linked');
  assert.equal(linkCalls, 0);
});

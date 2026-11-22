import { betterAuth } from 'better-auth';
import { jwt, twoFactor } from 'better-auth/plugins';
import { oauthProvider } from '@better-auth/oauth-provider';
import { passkey } from '@better-auth/passkey';
import pg from 'pg';
import { readEvaluationConfig } from './evaluation-config.mjs';
import { hasFreshMfa } from './mfa-assurance.mjs';
import { createInvitationSignupHooks, createSessionRevocationPlugin } from './control-plane.mjs';

// Evaluation only: the configuration guard rejects non-loopback services.
export function createEvaluationAuth(env = process.env, { clientPrivileges, includeOAuth = true, requireMfa = false } = {}) {
  const config = readEvaluationConfig(env);
  return { ...createWithPool(config, new pg.Pool({ connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 10000 }), { clientPrivileges, includeOAuth, requireMfa, secret: 'synthetic-local-evaluation-only-not-a-production-secret' }), origin: config.origin, availablePasskeys: true };
}

// A separate, empty Neon branch exists solely for synthetic evaluation.
export function createBranchEvaluationAuth(connectionString, { clientPrivileges, includeOAuth = true, requireMfa = false } = {}) {
  const url = new URL(connectionString);
  if (url.protocol !== 'postgresql:' || url.hostname !== 'ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech' || !['/identity_evaluation', '/identity_preview_runtime'].includes(url.pathname) || url.searchParams.get('sslmode') !== 'require') {
    throw new Error('Only the isolated identity evaluation branch is permitted.');
  }
  url.searchParams.set('sslmode', 'verify-full');
  const config = readEvaluationConfig({});
  return { ...createWithPool(config, new pg.Pool({ connectionString: url.href, max: 4, connectionTimeoutMillis: 10000 }), { clientPrivileges, includeOAuth, requireMfa, secret: 'synthetic-local-evaluation-only-not-a-production-secret' }), origin: config.origin, availablePasskeys: true };
}

export function createProtectedPreviewAuth(env = process.env, { clientPrivileges } = {}) {
  if (env.VERCEL_ENV !== 'preview' || !/^raymond-gray-auth-[a-z0-9-]+\.vercel\.app$/.test(env.VERCEL_URL || '') || !env.AUTH_PREVIEW_PROJECT_ID || env.VERCEL_PROJECT_ID !== env.AUTH_PREVIEW_PROJECT_ID) throw new Error('Protected synthetic preview configuration required.');
  if (!env.AUTH_PREVIEW_SECRET || env.AUTH_PREVIEW_SECRET.length < 48 || !env.AUTH_PREVIEW_DIGEST_KEY || env.AUTH_PREVIEW_DIGEST_KEY.length < 48) throw new Error('Synthetic preview secrets are required.');
  const database = new URL(env.AUTH_PREVIEW_DATABASE_URL || '');
  if (database.protocol !== 'postgresql:' || database.hostname !== 'ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech' || database.pathname !== '/identity_preview_runtime' || database.searchParams.get('sslmode') !== 'require') throw new Error('Only the synthetic identity runtime preview database is permitted.');
  database.searchParams.set('sslmode', 'verify-full');
  const googleClientId = env.AUTH_GOOGLE_CLIENT_ID;
  const googleClientSecret = env.AUTH_GOOGLE_CLIENT_SECRET;
  if (Boolean(googleClientId) !== Boolean(googleClientSecret)) throw new Error('Both Google OAuth credentials are required.');
  const socialProviders = googleClientId ? { google: { clientId: googleClientId, clientSecret: googleClientSecret, disableSignUp: true } } : {};
  const origin = `https://${env.VERCEL_URL}`;
  const pool = new pg.Pool({ connectionString: database.href, max: 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
  const previewAdminClientPrivileges = clientPrivileges ?? createPreviewAdminClientPrivileges(pool);
  return { ...createWithPool({ origin }, pool, { clientPrivileges: previewAdminClientPrivileges, includeOAuth: true, requireMfa: true, secret: env.AUTH_PREVIEW_SECRET, socialProviders }), origin, digestKey: env.AUTH_PREVIEW_DIGEST_KEY, availableProviders: Object.keys(socialProviders), availablePasskeys: true };
}

export function createPreviewAdminClientPrivileges(pool) {
  return async ({ action, user }) => {
    if (action !== 'create' || user?.emailVerified !== true || !user.id) return false;
    try {
      const result = await pool.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [user.id]);
      return result.rowCount > 0;
    } catch {
      return false;
    }
  };
}

// Production is pinned to the existing Vercel project and a dedicated, empty Neon database.
// The launch database name deliberately differs from the existing live auth database.
export function createProductionAuth(env = process.env, { clientPrivileges, requireTotp = true, enablePasskeys = true } = {}) {
  const origin = env.AUTH_PUBLIC_URL;
  const productionOrigins = new Set(['https://auth.raymond-gray.org', 'https://raymond-gray-auth.vercel.app']);
  if (env.VERCEL_ENV !== 'production' || env.VERCEL_PROJECT_ID !== env.AUTH_PRODUCTION_PROJECT_ID || !productionOrigins.has(origin)) throw new Error('Production identity configuration required.');
  if (!env.AUTH_SECRET || env.AUTH_SECRET.length < 48 || !env.AUTH_DIGEST_KEY || env.AUTH_DIGEST_KEY.length < 48) throw new Error('Production identity secrets are required.');
  const database = new URL(env.AUTH_DATABASE_URL || '');
  if (database.protocol !== 'postgresql:' || database.hostname !== 'ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech' || database.pathname !== '/raymond_gray_auth_managed' || database.searchParams.get('sslmode') !== 'require') throw new Error('Only the dedicated managed identity database is permitted.');
  database.searchParams.set('sslmode', 'verify-full');
  const googleClientId = env.AUTH_GOOGLE_CLIENT_ID;
  const googleClientSecret = env.AUTH_GOOGLE_CLIENT_SECRET;
  if (Boolean(googleClientId) !== Boolean(googleClientSecret)) throw new Error('Both Google OAuth credentials are required.');
  const clientAdminEmail = normalizeEmail(env.AUTH_OAUTH_CLIENT_ADMIN_EMAIL);
  const ownerBootstrapEmail = normalizeEmail(env.AUTH_OWNER_BOOTSTRAP_EMAIL);
  if (ownerBootstrapEmail && (!clientAdminEmail || ownerBootstrapEmail !== clientAdminEmail)) throw new Error('Owner bootstrap must match the configured auth operator email.');
  const ownerBootstrap = Boolean(ownerBootstrapEmail && ownerBootstrapEmail === clientAdminEmail);
  const pool = new pg.Pool({ connectionString: database.href, max: 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000 });
  const socialProviders = googleClientId ? { google: { clientId: googleClientId, clientSecret: googleClientSecret, disableSignUp: !ownerBootstrap } } : {};
  const invitationHooks = ownerBootstrap ? createInvitationSignupHooks({ pool, ownerBootstrapEmail }) : {};
  const availablePasskeys = enablePasskeys && origin === 'https://auth.raymond-gray.org';
  const allowClientCreation = clientPrivileges ?? (async ({ action, user }) => action === 'create' && Boolean(clientAdminEmail) && user?.emailVerified === true && user.email?.toLowerCase() === clientAdminEmail);
  return { ...createWithPool({ origin }, pool, { clientPrivileges: allowClientCreation, includeOAuth: true, includePasskey: availablePasskeys, requireMfa: true, secret: env.AUTH_SECRET, socialProviders, ownerBootstrapHooks: invitationHooks, additionalPlugins: [createSessionRevocationPlugin({ ownerEmail: clientAdminEmail })] }), origin, digestKey: env.AUTH_DIGEST_KEY, availableProviders: Object.keys(socialProviders), availablePasskeys };
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function createWithPool(config, pool, { clientPrivileges, includeOAuth, includePasskey = true, requireMfa, secret, socialProviders = {}, ownerBootstrapHooks = {}, additionalPlugins = [] }) {
  const mfaClass = 'urn:raymond-gray:auth:mfa';
  const auth = betterAuth({
    baseURL: config.origin,
    secret,
    database: pool,
    ...(Object.keys(socialProviders).length ? { socialProviders } : {}),
    emailAndPassword: { enabled: true, disableSignUp: true },
    account: { accountLinking: { enabled: true, disableImplicitLinking: true, allowDifferentEmails: true, trustedProviders: [] } },
    databaseHooks: {
      ...ownerBootstrapHooks,
      ...(requireMfa ? { session: { create: { before: async (session, ctx) => {
        const verified = ctx?.path?.startsWith('/two-factor/verify-') ?? false;
        return { data: { ...session, twoFactorVerified: verified, twoFactorVerifiedAt: verified ? new Date() : null } };
      } } } } : {}),
    },
    telemetry: { enabled: false },
    ...(requireMfa ? {
      session: { additionalFields: { twoFactorVerified: { type: 'boolean', defaultValue: false, input: false }, twoFactorVerifiedAt: { type: 'date', required: false, input: false } } },
      disabledPaths: ['/token'],
    } : {}),
    plugins: [
      jwt({ disableSettingJwtHeader: true }),
      twoFactor({ allowPasswordless: true }),
      ...(includePasskey ? [passkey({ rpID: new URL(config.origin).hostname, origin: config.origin, authenticatorSelection: { userVerification: 'required' } })] : []),
      ...additionalPlugins,
      ...(includeOAuth ? [oauthProvider({ loginPage: '/sign-in', consentPage: '/consent', allowDynamicClientRegistration: false, allowPublicClientPrelogin: true, scopes: ['openid', 'profile', 'email'], ...(clientPrivileges ? { clientPrivileges } : {}), ...(requireMfa ? {
        postLogin: { page: '/mfa', consentReferenceId: () => undefined, shouldRedirect: ({ session, user }) => !hasFreshMfa(session, user) },
        authenticationContext: { acrValuesSupported: ['0', mfaClass], resolve: ({ session, user }) => hasFreshMfa(session, user) ? { acr: mfaClass, amr: ['mfa'] } : { acr: '0' } },
      } : {}) })] : []),
    ],
  });
  return { auth, pool, close: () => pool.end() };
}

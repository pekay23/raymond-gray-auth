import { betterAuth } from 'better-auth';
import { admin, jwt, twoFactor } from 'better-auth/plugins';
import { oauthProvider } from '@better-auth/oauth-provider';
import { passkey } from '@better-auth/passkey';
import pg from 'pg';
import { readEvaluationConfig } from './evaluation-config.mjs';
import { hasFreshMfa } from './mfa-assurance.mjs';
import { createDurableRateLimitStorage } from './durable-rate-limit.mjs';
import { createInvitationSignupHooks, createSessionRevocationPlugin } from './control-plane.mjs';

// Evaluation only: the configuration guard rejects non-loopback services.
export function createEvaluationAuth(env = process.env, { clientPrivileges, includeOAuth = true, requireMfa = false, sendResetPassword, sessionRevocationOwnerEmail } = {}) {
  const config = readEvaluationConfig(env);
  const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 1, connectionTimeoutMillis: 10000 });
  const additionalPlugins = sessionRevocationOwnerEmail ? [createSessionRevocationPlugin({ ownerEmail: sessionRevocationOwnerEmail, pool })] : [];
  return { ...createWithPool(config, pool, { clientPrivileges, includeOAuth, requireMfa, sendResetPassword, additionalPlugins, secret: 'synthetic-local-evaluation-only-not-a-production-secret' }), origin: config.origin, availablePasskeys: true };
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
  return createPreviewAuthForOrigin(env, `https://${env.VERCEL_URL}`, { clientPrivileges });
}

const fixtureSchema = 'cloudflare_migration_fixture';
function createPreviewAuthForOrigin(env, origin, { clientPrivileges, cloudflareFixture = false } = {}) {
  if (!env.AUTH_PREVIEW_SECRET || env.AUTH_PREVIEW_SECRET.length < 48 || !env.AUTH_PREVIEW_DIGEST_KEY || env.AUTH_PREVIEW_DIGEST_KEY.length < 48) throw new Error('Synthetic preview secrets are required.');
  const database = new URL(env.AUTH_PREVIEW_DATABASE_URL || '');
  const expectedHost = cloudflareFixture ? 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' : 'ep-raspy-grass-bdzmtr7w-pooler.c-8.us-east-2.aws.neon.tech';
  if (database.protocol !== 'postgresql:' || database.hostname !== expectedHost || database.pathname !== '/identity_preview_runtime' || database.searchParams.get('sslmode') !== 'require') throw new Error('Only the synthetic identity runtime preview database is permitted.');
  if (cloudflareFixture && (env.AUTH_CLOUDFLARE_FIXTURE_SCHEMA !== fixtureSchema || database.username !== 'identity_eval_runtime' || database.port || database.searchParams.has('options'))) throw new Error('Isolated Cloudflare fixture schema and restricted role are required.');
  if (cloudflareFixture) database.search = '';
  database.searchParams.set('sslmode', 'verify-full');
  const googleClientId = env.AUTH_GOOGLE_CLIENT_ID;
  const googleClientSecret = env.AUTH_GOOGLE_CLIENT_SECRET;
  if (Boolean(googleClientId) !== Boolean(googleClientSecret)) throw new Error('Both Google OAuth credentials are required.');
  const socialProviders = googleClientId ? { google: { clientId: googleClientId, clientSecret: googleClientSecret, disableSignUp: true } } : {};
  const pool = new pg.Pool({ connectionString: database.href, max: cloudflareFixture ? 2 : 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 10000, ...(cloudflareFixture ? {options: `-c search_path=${fixtureSchema}`} : {}) });
  const previewAdminClientPrivileges = clientPrivileges ?? createPreviewAdminClientPrivileges(pool);
  const verifyDatabaseScope = cloudflareFixture ? async () => {
    const {rows:[scope]} = await pool.query('select current_user as role, current_database() as db, current_schema() as schema, array_to_json(current_schemas(false)) as schemas, to_regclass(\'"user"\') = to_regclass(\'cloudflare_migration_fixture."user"\') as user_isolated, to_regclass(\'"jwks"\') = to_regclass(\'cloudflare_migration_fixture."jwks"\') as jwks_isolated');
    if (!scope || scope.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' || scope.schema !== fixtureSchema || scope.schemas?.length !== 1 || scope.schemas[0] !== fixtureSchema || scope.user_isolated !== true || scope.jwks_isolated !== true) throw new Error('Cloudflare fixture schema scope invalid.');
  } : undefined;
  return { ...createWithPool({ origin }, pool, { clientPrivileges: previewAdminClientPrivileges, includeOAuth: true, requireMfa: true, secret: env.AUTH_PREVIEW_SECRET, socialProviders, durableRateLimitKey: cloudflareFixture ? env.AUTH_PREVIEW_DIGEST_KEY : undefined }), origin, digestKey: env.AUTH_PREVIEW_DIGEST_KEY, availableProviders: Object.keys(socialProviders), availablePasskeys: true, verifyDatabaseScope };
}

export function createPreviewAdminClientPrivileges(pool) {
  return async ({ action, user }) => {
    if (!['create', 'update', 'rotate'].includes(action) || user?.emailVerified !== true || !user.id) return false;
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
export function createProductionAuth(env = process.env, { clientPrivileges, enablePasskeys = true } = {}) {
  const origin = env.AUTH_PUBLIC_URL;
  const productionOrigins = new Set(['https://auth.raymond-gray.org', 'https://raymond-gray-auth.vercel.app']);
  if (env.VERCEL_ENV !== 'production' || env.VERCEL_PROJECT_ID !== env.AUTH_PRODUCTION_PROJECT_ID || !productionOrigins.has(origin)) throw new Error('Production identity configuration required.');
  return createProductionAuthForOrigin(env, origin, { clientPrivileges, enablePasskeys });
}

function createProductionAuthForOrigin(env, origin, { clientPrivileges, enablePasskeys = true } = {}) {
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
  const allowClientCreation = clientPrivileges ?? (async ({ action, user }) => ['create', 'update', 'rotate'].includes(action) && Boolean(clientAdminEmail) && user?.emailVerified === true && user.email?.toLowerCase() === clientAdminEmail);
  const sendResetPassword = env.RESEND_API_KEY && env.EMAIL_FROM ? async ({ user, url }) => {
    if (!user.emailVerified) return;
    try {
      const credential = await pool.query('select 1 from "account" where "userId"=$1 and "providerId"=$2', [user.id, 'credential']);
      if (!credential.rowCount) return;
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST', headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
        body: JSON.stringify({ from: env.EMAIL_FROM, to: [user.email], subject: 'Reset your Raymond Gray password',
          text: `A password reset was requested for your Raymond Gray account. Open this link within 30 minutes to choose a new password.\n\n${url}\n\nIf you did not request this, ignore this email.` }),
      });
      if (!response.ok) console.error('Password reset email delivery failed.');
    } catch { console.error('Password reset email delivery failed.'); }
  } : undefined;
  return { ...createWithPool({ origin }, pool, { clientPrivileges: allowClientCreation, includeOAuth: true, includePasskey: availablePasskeys, requireMfa: true, secret: env.AUTH_SECRET, sendResetPassword, socialProviders, durableRateLimitKey: env.RG_AUTH_MODE === 'production' ? env.AUTH_DIGEST_KEY : undefined, ownerBootstrapHooks: invitationHooks, additionalPlugins: [createSessionRevocationPlugin({ ownerEmail: clientAdminEmail, pool })] }), origin, passwordResetAvailable: Boolean(sendResetPassword), digestKey: env.AUTH_DIGEST_KEY, availableProviders: Object.keys(socialProviders), availablePasskeys };
}

// Cloudflare identity modes are bound at deployment, not inferred from Vercel or headers.
// Keep the same dedicated database checks, account linking and MFA contracts.
export function createCloudflareAuth(env, requestOrigin, options = {}) {
  if (env.RG_AUTH_MODE === 'preview') {
    const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
    if (requestOrigin !== origin || env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN !== origin) throw new Error('Protected Cloudflare synthetic preview origin required.');
    if (['AUTH_DATABASE_URL', 'AUTH_SECRET', 'AUTH_DIGEST_KEY', 'AUTH_GOOGLE_CLIENT_ID', 'AUTH_GOOGLE_CLIENT_SECRET', 'RESEND_API_KEY'].some(name => env[name])) throw new Error('Production identity settings are forbidden in preview.');
    return createPreviewAuthForOrigin(env, origin, { ...options, cloudflareFixture: true });
  }
  if (env.RG_AUTH_MODE === 'production') {
    const origin = 'https://auth.raymond-gray.org';
    if (requestOrigin !== origin || env.AUTH_PUBLIC_URL !== origin) throw new Error('Canonical Cloudflare production identity origin required.');
    if (['AUTH_PREVIEW_DATABASE_URL', 'AUTH_PREVIEW_SECRET', 'AUTH_PREVIEW_DIGEST_KEY', 'AUTH_CLOUDFLARE_FIXTURE_SCHEMA', 'AUTH_CLOUDFLARE_PREVIEW_ORIGIN', 'STAGING_ACCESS_TOKEN'].some(name => env[name])) throw new Error('Synthetic identity settings are forbidden in production.');
    const database=new URL(env.AUTH_DATABASE_URL || '');
    if (database.username!=='raymond_auth_managed_runtime' || database.port || database.searchParams.has('options')) throw new Error('Restricted managed Auth runtime role is required.');
    for (const name of ['AUTH_GOOGLE_CLIENT_ID','AUTH_GOOGLE_CLIENT_SECRET','AUTH_OAUTH_CLIENT_ADMIN_EMAIL','AUTH_OWNER_BOOTSTRAP_EMAIL','RESEND_API_KEY','EMAIL_FROM']) if (!env[name]) throw new Error('Existing production identity provider and invitation configuration must be preserved.');
    const service=createProductionAuthForOrigin(env, origin, options);
    const verifyDatabaseScope=async()=>{
      const {rows:[scope]}=await service.pool.query('select current_user as role,current_database() as db,current_schema() as schema,array_to_json(current_schemas(false)) as schemas');
      if (!scope || scope.role!=='raymond_auth_managed_runtime' || scope.db!=='raymond_gray_auth_managed' || scope.schema!=='public' || scope.schemas?.length!==1 || scope.schemas[0]!=='public') throw new Error('Production database scope invalid.');
    };
    return {...service,verifyDatabaseScope};
  }
  throw new Error('Explicit Cloudflare identity mode required.');
}

function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function createWithPool(config, pool, { clientPrivileges, includeOAuth, includePasskey = true, requireMfa, secret, sendResetPassword, socialProviders = {}, ownerBootstrapHooks = {}, additionalPlugins = [], durableRateLimitKey }) {
  const mfaClass = 'urn:raymond-gray:auth:mfa';
  const auth = betterAuth({
    baseURL: config.origin,
    onAPIError: { errorURL: `${config.origin}/auth-error` },
    secret,
    database: pool,
    ...(durableRateLimitKey ? {
      advanced: { ipAddress: { ipAddressHeaders: ['cf-connecting-ip'] } },
      rateLimit: {
        enabled: true,
        customStorage: createDurableRateLimitStorage(pool, durableRateLimitKey),
        customRules: {
          '/sign-in/email': { window: 900, max: 30 },
          '/request-password-reset': { window: 900, max: 5 },
        },
      },
    } : {}),
    ...(Object.keys(socialProviders).length ? { socialProviders } : {}),
    emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128, revokeSessionsOnPasswordReset: true,
      ...(sendResetPassword ? { sendResetPassword, resetPasswordTokenExpiresIn: 1800 } : {}) },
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
      // Use Better Auth suspension enforcement without exposing its admin endpoints.
      admin({ adminRoles: [], adminUserIds: [] }),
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

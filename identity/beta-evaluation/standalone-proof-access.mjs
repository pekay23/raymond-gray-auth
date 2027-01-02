// Optional, finite access to one synthetic staging ceremony. Never used in production.
const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export const proofSubject = 'rg-standalone-login-proof-user-v1';
export const proofEmail = 'standalone-login-proof@example.test';
const client = 'rg-standalone-login-proof-v1';
const callback = 'https://localhost:18443/api/v1/auth/oidc/callback';

export async function proofGateMatches(request, env, now = Date.now()) {
  if (env.RG_AUTH_MODE !== 'preview' || new URL(request.url).origin !== origin
    || env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN !== origin) return false;
  const start = Date.parse(env.STANDALONE_PROOF_FROM || '');
  const end = Date.parse(env.STANDALONE_PROOF_UNTIL || '');
  const supplied = request.headers.get('x-rg-standalone-proof-token');
  const expected = env.STANDALONE_PROOF_GATE;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end-start > 3600000
    || now < start || now >= end || !supplied || supplied.length > 256
    || typeof expected !== 'string' || expected.length < 48 || expected.length > 256) return false;
  const enc = new TextEncoder();
  const [a,b] = await Promise.all([supplied,expected].map(v => crypto.subtle.digest('SHA-256',enc.encode(v))));
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff=0;
  for(let i=0;i<x.length;i++) diff |= x[i]^y[i];
  return diff === 0;
}

function validAuthorization(value) {
  if (typeof value !== 'string' || value.length > 12000) return false;
  const q=new URLSearchParams(value);
  return q.getAll('client_id').length===1 && q.get('client_id')===client
    && q.getAll('redirect_uri').length===1 && q.get('redirect_uri')===callback
    && q.getAll('response_type').length===1 && q.get('response_type')==='code'
    && q.getAll('code_challenge_method').length===1 && q.get('code_challenge_method')==='S256'
    && q.getAll('code_challenge').length===1 && /^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') || '')
    && q.getAll('scope').length===1 && q.get('scope')==='openid';
}

// Runs inside Better Auth's maintained middleware, including its signed-cookie
// verification. A pending two-factor challenge must belong to the fixture.
export async function proofAuthAllowed(ctx) {
  const path=ctx.path, body=ctx.body || {};
  const context=ctx.context;
  const token=await ctx.getSignedCookie(context.authCookies.sessionToken.name,context.secret);
  const session=token ? await context.internalAdapter.findSession(token) : null;
  if (session && (session.user.id!==proofSubject || new Date(session.session.expiresAt).getTime()<=Date.now())) return false;
  if (path==='/sign-in/email') return body.email===proofEmail
    && (!body.oauth_query || validAuthorization(body.oauth_query));
  if (path==='/two-factor/verify-totp' && !session) {
    const cookie=context.createAuthCookie('two_factor');
    const signed=await ctx.getSignedCookie(cookie.name,context.secret);
    const verification=signed ? await context.internalAdapter.findVerificationValue(signed) : null;
    return verification?.value===proofSubject && new Date(verification.expiresAt).getTime()>Date.now();
  }
  if (path==='/oauth2/token') return body.client_id===client && body.redirect_uri===callback
    && body.grant_type==='authorization_code' && typeof body.code_verifier==='string';
  if (path==='/oauth2/authorize') {
    const url=new URL(ctx.request.url);
    // Better Auth can resume authorization inside the sign-in endpoint.
    return validAuthorization(url.pathname.endsWith('/oauth2/authorize') ? url.search : body.oauth_query);
  }
  if (path==='/oauth2/public-client-prelogin') return body.client_id===client && validAuthorization(body.oauth_query);
  if (path==='/oauth2/continue' || path==='/oauth2/consent') return validAuthorization(body.oauth_query);
  if (['/get-session','/sign-out','/list-accounts','/two-factor/enable',
    '/two-factor/verify-totp','/two-factor/verify-backup-code'].includes(path)) return Boolean(session) || path==='/get-session';
  if (['/.well-known/openid-configuration','/.well-known/oauth-authorization-server','/jwks'].includes(path)) return true;
  return false;
}
export const proofManagedPaths = new Set(['/api/auth/managed/capabilities','/api/auth/managed/step-up',
  '/api/auth/managed/admin/overview','/api/auth/managed/admin/eligibility']);

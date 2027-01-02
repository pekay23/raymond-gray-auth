import { validateClientRegistration } from './client-registration-policy.mjs';
import { verifySessionTotpStepUp } from './step-up.mjs';
import { hasFreshMfa } from './mfa-assurance.mjs';
import { createControlPlane, realmAccessAllowed } from './control-plane.mjs';
import { createDurableRateLimitStorage } from './durable-rate-limit.mjs';

// Same-origin validation at the managed mutation boundary complements the
// random, host-only double-submit cookie across independent Worker instances.
const RATE_LIMIT_WINDOW = 60 * 1000;
const RATE_LIMIT_MAX = 60;
const MAX_RATE_KEYS = 10000;
const rateLimitMap = new Map();
const csrfPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validateCsrfToken(request) {
  const cookie = request.headers.get('cookie')?.match(/(?:^|;\s*)csrf_token=([^;]+)/)?.[1];
  const header = request.headers.get('x-csrf-token');
  return Boolean(cookie && csrfPattern.test(cookie) && cookie === header);
}

function ensureCsrfToken(request, headers) {
  let token = request.headers.get('cookie')?.match(/(?:^|;\s*)csrf_token=([^;]+)/)?.[1];
  if (!token || !csrfPattern.test(token)) {
    token = crypto.randomUUID();
    headers.append('Set-Cookie', `csrf_token=${token}; HttpOnly; SameSite=Strict; Path=/; Secure; Max-Age=86400`);
  }
  return token;
}

function checkRateLimit(actorId) {
  const now = Date.now();
  const entry = rateLimitMap.get(actorId);
  if (entry && now - entry.windowStart < RATE_LIMIT_WINDOW) {
    if (entry.count >= RATE_LIMIT_MAX) return { allowed: false, remaining: 0, resetAt: entry.windowStart + RATE_LIMIT_WINDOW };
    entry.count++;
    return { allowed: true, remaining: RATE_LIMIT_MAX - entry.count };
  }
  if (rateLimitMap.size >= MAX_RATE_KEYS) {
    for (const [key, value] of rateLimitMap) {
      if (now - value.windowStart >= RATE_LIMIT_WINDOW) rateLimitMap.delete(key);
    }
    if (rateLimitMap.size >= MAX_RATE_KEYS) return { allowed: false, remaining: 0, resetAt: now + RATE_LIMIT_WINDOW };
  }
  rateLimitMap.set(actorId, { count: 1, windowStart: now });
  return { allowed: true, remaining: RATE_LIMIT_MAX - 1 };
}

function getActorId(request) {
  // Use csrf_token cookie value as identifier for rate limiting
  const cookie = request.headers.get('cookie') || '';
  const csrfMatch = cookie.match(/csrf_token=([^;]+)/);
  if (csrfMatch) return csrfMatch[1].slice(0, 64);
  // Fall back to session cookie
  const sessionMatch = cookie.match(/better-auth\.session_token=([^;]+)/);
  if (sessionMatch) return sessionMatch[1].slice(0, 64);
  return 'anonymous';
}

export function createManagedHandler({ auth, pool, origin, scopedRealmLogout, digestKey, durableRateLimit = false, ownerEmail, availableProviders = [], availablePasskeys = false, passwordResetAvailable = false, includeEvaluationRoutes = false, resendApiKey, emailFrom }) {
  const normalizedOrigin = new URL(origin).origin;
  const durableLimits = durableRateLimit ? createDurableRateLimitStorage(pool, digestKey) : null;
  const controlPlane = createControlPlane({ auth, pool, origin: normalizedOrigin, ownerEmail, scopedRealmLogout, resendApiKey, emailFrom, revokeUserSessions: async (userId, request) => {
    const headers = new Headers(request.headers);
    headers.set('origin', normalizedOrigin);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    const response = await auth.handler(new Request(`${normalizedOrigin}/api/auth/managed/admin/revoke-user-sessions`, { method: 'POST', headers, body: JSON.stringify({ userId }) }));
    if (!response.ok) throw new Error('Could not revoke the user sessions.');
  } });
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== normalizedOrigin) return new Response(null, { status: 403 });
    if (url.pathname === '/internal/v1/realm-memberships/check') {
      return scopedRealmLogout ? scopedRealmLogout.checkRequest(request) : new Response(null, { status: 404 });
    }
    
    // CSRF protection for state-changing requests
    const responseHeaders = new Headers({ 'cache-control': 'no-store' });
    const csrfToken = ensureCsrfToken(request, responseHeaders);
    
    // Better Auth limits its own endpoints. Managed routes need a separate
    // cross-instance limit keyed by the trusted Cloudflare ingress address.
    let rateLimit = { allowed: true };
    if (durableLimits && url.pathname.startsWith('/api/auth/managed/')) {
      const ip = request.headers.get('cf-connecting-ip');
      if (!ip || ip.length > 64) return new Response(null, { status: 503, headers: responseHeaders });
      const result = await durableLimits.consume(`managed-request|${ip}`, { window: 60, max: RATE_LIMIT_MAX });
      rateLimit = { allowed: result.allowed, resetAt: result.retryAfter ? Date.now() + result.retryAfter * 1000 : undefined };
    } else if (!durableLimits) {
      // Local evaluation has no trusted Cloudflare ingress address.
      rateLimit = checkRateLimit(getActorId(request));
    }
    if (rateLimit.remaining !== undefined) {
      responseHeaders.set('X-RateLimit-Limit', RATE_LIMIT_MAX.toString());
      responseHeaders.set('X-RateLimit-Remaining', rateLimit.remaining.toString());
    }
    if (rateLimit.resetAt) responseHeaders.set('X-RateLimit-Reset', Math.ceil(rateLimit.resetAt / 1000).toString());
    if (!rateLimit.allowed) {
      return new Response(JSON.stringify({ error: 'Rate limit exceeded. Please try again later.' }), { 
        status: 429, 
        headers: responseHeaders 
      });
    }
    
    // CSRF protection for state-changing requests
    if (request.method !== 'GET' && 
        !url.pathname.startsWith('/api/auth/managed/admin/revoke-user-sessions') &&
        !url.pathname.startsWith('/api/auth/') &&
        !url.pathname.startsWith('/evaluation/')) {
      if (request.headers.get('origin') !== normalizedOrigin || !validateCsrfToken(request)) {
        return new Response(null, { status: 403, headers: responseHeaders });
      }
    }
    
    const capabilitiesPaths = ['/api/auth/managed/capabilities', ...(includeEvaluationRoutes ? ['/evaluation/capabilities'] : [])];
    const stepUpPaths = ['/api/auth/managed/step-up', ...(includeEvaluationRoutes ? ['/evaluation/step-up'] : [])];
    if (capabilitiesPaths.includes(url.pathname) && request.method === 'GET') return Response.json({ providers: availableProviders, passkeys: availablePasskeys, passwordResetAvailable, csrfToken }, { headers: responseHeaders });
    // Existing sessions must not continue through provider or account routes
    // after central suspension. Sign-out remains available for cookie cleanup.
    if (/(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=/.test(request.headers.get('cookie') || '') && url.pathname !== '/api/auth/sign-out') {
      const current = await auth.api.getSession({ headers: request.headers });
      if (current?.user?.banned === true) return new Response(null, { status: 403, headers: responseHeaders });
    }
    // Better Auth's general-purpose admin plugin routes are never public.
    if (url.pathname.startsWith('/api/auth/admin/') && url.pathname !== '/api/auth/admin/oauth2/create-client') {
      return new Response(null, { status: 403, headers: responseHeaders });
    }
    const adminResponse = await controlPlane(request);
    if (adminResponse) {
      // Add CSRF token and rate limit headers to response headers
      for (const [key, value] of responseHeaders.entries()) {
        adminResponse.headers.set(key, value);
      }
      return adminResponse;
    }
    // Client mutations go through the audited administration routes.
    if (['/api/auth/oauth2/client/rotate-secret', '/api/auth/oauth2/update-client'].includes(url.pathname)) return new Response(null, { status: 403 });
    if (stepUpPaths.includes(url.pathname)) return verifySessionTotpStepUp({ auth, pool, request, origin, digestKey, storage: includeEvaluationRoutes ? 'evaluation' : 'auth' });
    if (url.pathname === '/api/auth/request-password-reset') {
      if (request.method !== 'POST' || request.headers.get('origin') !== normalizedOrigin) return new Response(null, { status: 403 });
      let body;
      try { body = await request.clone().json(); } catch { return new Response(null, { status: 400 }); }
      if (body?.redirectTo !== `${normalizedOrigin}/reset-password`) return new Response(null, { status: 400 });
    }
    if (url.pathname === '/api/auth/reset-password' && (request.method !== 'POST' || request.headers.get('origin') !== normalizedOrigin)) return new Response(null, { status: 403 });
    if (url.pathname === '/api/auth/managed/account/set-password') {
      if (request.method !== 'POST' || request.headers.get('origin') !== normalizedOrigin) return new Response(null, { status: 403 });
      if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return Response.json({ error: 'Send a JSON password request.' }, { status: 415, headers: { 'cache-control': 'no-store' } });
      const current = await auth.api.getSession({ headers: request.headers });
      if (!current) return Response.json({ error: 'Sign in before setting a password.' }, { status: 401, headers: { 'cache-control': 'no-store' } });
      if (current.user?.emailVerified !== true || !hasFreshMfa(current.session, current.user)) return Response.json({ error: 'Verify your identity with MFA before setting a password.' }, { status: 403, headers: { 'cache-control': 'no-store' } });
      let body;
      try { body = await request.clone().json(); } catch { return Response.json({ error: 'Enter a valid password.' }, { status: 400, headers: { 'cache-control': 'no-store' } }); }
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body.newPassword !== 'string' || body.newPassword.length < 12 || body.newPassword.length > 128) return Response.json({ error: 'Use a password between 12 and 128 characters.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
      try {
        await auth.api.setPassword({ headers: request.headers, body: { newPassword: body.newPassword } });
      } catch {
        return Response.json({ error: 'The password could not be set. Please try again.' }, { status: 400, headers: { 'cache-control': 'no-store' } });
      }
      return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
    }
    const accountSecurityPaths = new Map([
      ['/api/auth/link-social', 'POST'],
      ['/api/auth/unlink-account', 'POST'],
      ['/api/auth/two-factor/disable', 'POST'],
      ['/api/auth/two-factor/generate-backup-codes', 'POST'],
      ['/api/auth/passkey/generate-register-options', 'GET'],
      ['/api/auth/passkey/list-user-passkeys', 'GET'],
      ['/api/auth/passkey/verify-registration', 'POST'],
      ['/api/auth/passkey/delete-passkey', 'POST'],
      ['/api/auth/passkey/update-passkey', 'POST'],
    ]);
    const enabledFactorReconfiguration = url.pathname === '/api/auth/two-factor/enable';
    const oauthClientCreation = url.pathname === '/api/auth/admin/oauth2/create-client';
    if (oauthClientCreation) {
      if (request.method !== 'POST' || request.headers.get('origin') !== normalizedOrigin) return new Response(null, { status: 403 });
      let registration;
      try { registration = await request.clone().json(); } catch { return Response.json({ error: 'Invalid client registration.' }, { status: 400 }); }
      const invalidRegistration = validateClientRegistration(registration, { includeEvaluationRoutes, origin: normalizedOrigin });
      if (invalidRegistration) return invalidRegistration;
      const current = await auth.api.getSession({ headers: request.headers });
      // Require verified email, MFA enrollment, and fresh MFA verification — same as control-plane admin endpoints
      if (!current?.user?.emailVerified || !hasFreshMfa(current?.session, current?.user)) return new Response(null, { status: 403 });
      // Verify admin role (owner or managedIdentityAdmin). This mirrors control-plane's administrator() check.
      const owner = String(ownerEmail || '').trim().toLowerCase();
      const user = current.user;
      if (user.email.toLowerCase() !== owner) {
        const adminCheck = await pool.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [user.id]);
        if (!adminCheck.rowCount) return new Response(null, { status: 403 });
      }
      // Record intent before creating a client. The provider returns the secret
      // only once, so preserve its response if the completion audit fails.
      const operationId = crypto.randomUUID();
      const audit = (action, targetType, targetId) => pool.query(
        'insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",purpose,outcome) values ($1,$2,$3,$4,$5,$6,$7)',
        [crypto.randomUUID(), user.id, action, targetType, targetId, 'administration', 'success'],
      );
      try { await audit('client.creation_requested', 'client-registration', operationId); }
      catch { return Response.json({ error: 'Client registration could not be audited.' }, { status: 503, headers: responseHeaders }); }
      let response;
      try {
        response = await auth.api.adminCreateOAuthClient({ headers: request.headers, body: registration, asResponse: true });
      } catch {
        return Response.json({ error: 'Registration outcome is uncertain. Review the operation before retrying.', operationId }, { status: 502, headers: responseHeaders });
      }
      if (!response.ok) return response;
      const headers = new Headers(response.headers);
      headers.set('cache-control', 'no-store');
      headers.set('x-auth-operation', operationId);
      try {
        const client = await response.clone().json();
        if (typeof client.client_id !== 'string' || !client.client_id) throw new Error('Missing client ID');
        await audit('client.created', 'client', client.client_id);
      } catch {
        headers.set('x-auth-audit-pending', 'true');
      }
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
    if (accountSecurityPaths.has(url.pathname) || enabledFactorReconfiguration) {
      const expectedMethod = accountSecurityPaths.get(url.pathname) || 'POST';
      if (request.method !== expectedMethod) return new Response(null, { status: 403 });
      if (request.method === 'POST' && request.headers.get('origin') !== normalizedOrigin) return new Response(null, { status: 403 });
      if (request.method === 'GET' && request.headers.get('origin') !== normalizedOrigin && request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
      const current = await auth.api.getSession({ headers: request.headers });
      if (enabledFactorReconfiguration && !current) return new Response(null, { status: 401 });
      if (enabledFactorReconfiguration && current && current.user?.twoFactorEnabled !== true && !hasRecentLogin(current.session)) return new Response(null, { status: 403 });
      // First-time MFA enrollment remains available. Once enrolled, every route
      // that can remove or replace an account factor needs a recent MFA check.
      const passkeyRoute = url.pathname.startsWith('/api/auth/passkey/');
      if (passkeyRoute && current?.user?.twoFactorEnabled !== true) {
        if (!current || !hasRecentLogin(current.session)) return new Response(null, { status: 403 });
      } else if (accountSecurityPaths.has(url.pathname) || current?.user?.twoFactorEnabled) {
        if (!hasFreshMfa(current?.session, current?.user)) return new Response(null, { status: 403 });
      }
    }
    if (/^\/api\/auth\/two-factor\/verify-(totp|otp|backup-code)$/.test(url.pathname)) {
      const session = await auth.api.getSession({ headers: request.headers });
      // Existing enrolled sessions must use the durable-limited step-up boundary.
      if (session?.user?.twoFactorEnabled) return new Response(null, { status: 403 });
    }
    if (['/api/auth/oauth2/authorize', '/api/auth/oauth2/continue', '/api/auth/oauth2/consent'].includes(url.pathname)) {
      const current = await auth.api.getSession({ headers: request.headers });
      if (current?.user?.id) {
        let clientId = url.searchParams.get('client_id');
        if (!clientId && request.method !== 'GET') {
          try {
            const body = await request.clone().json();
            const query = typeof body.oauth_query === 'string' ? new URLSearchParams(body.oauth_query) : null;
            clientId = query?.get('client_id') || null;
          } catch { /* Keep malformed requests on Better Auth's existing error path. */ }
        }
        if (!clientId || !await realmAccessAllowed({ pool, clientId, userId: current.user.id })) return Response.json({ error: 'This account has not been granted access to this application.' }, { status: 403, headers: { 'cache-control': 'no-store' } });
      }
    }
    return auth.handler(request);
  };
}

function hasRecentLogin(session, now = Date.now()) {
  const createdAt = new Date(session?.createdAt ?? '').getTime();
  const age = now - createdAt;
  return Number.isFinite(createdAt) && age >= -30_000 && age <= 15 * 60_000;
}

// Local and protected-preview compatibility for the synthetic evaluation harness.
export const createEvaluationHandler = options => createManagedHandler({ ...options, includeEvaluationRoutes: true });

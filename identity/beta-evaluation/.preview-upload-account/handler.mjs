import { verifySessionTotpStepUp } from './step-up.mjs';
import { hasFreshMfa } from './mfa-assurance.mjs';
import { createControlPlane, realmAccessAllowed } from './control-plane.mjs';

export function createManagedHandler({ auth, pool, origin, digestKey, ownerEmail, availableProviders = [], availablePasskeys = false, includeEvaluationRoutes = false }) {
  const controlPlane = createControlPlane({ auth, pool, origin, ownerEmail, revokeUserSessions: async (userId, request) => {
    const headers = new Headers(request.headers);
    headers.set('origin', origin);
    headers.set('content-type', 'application/json');
    headers.delete('content-length');
    const response = await auth.handler(new Request(`${origin}/api/auth/managed/admin/revoke-user-sessions`, { method: 'POST', headers, body: JSON.stringify({ userId }) }));
    if (!response.ok) throw new Error('Could not revoke the user sessions.');
  } });
  return async request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, { status: 403 });
    const capabilitiesPaths = ['/api/auth/managed/capabilities', ...(includeEvaluationRoutes ? ['/evaluation/capabilities'] : [])];
    const stepUpPaths = ['/api/auth/managed/step-up', ...(includeEvaluationRoutes ? ['/evaluation/step-up'] : [])];
    if (capabilitiesPaths.includes(url.pathname) && request.method === 'GET') return Response.json({ providers: availableProviders, passkeys: availablePasskeys }, { headers: { 'cache-control': 'no-store' } });
    const adminResponse = await controlPlane(request);
    if (adminResponse) return adminResponse;
    if (stepUpPaths.includes(url.pathname)) return verifySessionTotpStepUp({ auth, pool, request, origin, digestKey, storage: includeEvaluationRoutes ? 'evaluation' : 'auth' });
    if (url.pathname === '/api/auth/managed/account/set-password') {
      if (request.method !== 'POST' || request.headers.get('origin') !== origin) return new Response(null, { status: 403 });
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
      if (request.method !== 'POST' || request.headers.get('origin') !== origin) return new Response(null, { status: 403 });
      let registration;
      try { registration = await request.clone().json(); } catch { return Response.json({ error: 'Invalid client registration.' }, { status: 400 }); }
      const allowLocalLoopback = includeEvaluationRoutes && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(origin).hostname);
      if (!validRedirects(registration.redirect_uris, allowLocalLoopback) || (registration.post_logout_redirect_uris !== undefined && !validRedirects(registration.post_logout_redirect_uris, allowLocalLoopback)) || (registration.backchannel_logout_uri !== undefined && !validHttpsEndpoint(registration.backchannel_logout_uri))) return Response.json({ error: 'Client redirects and back-channel logout URI must use exact HTTPS URLs, except for local evaluation loopback callbacks, with no wildcard, credentials, or fragment.' }, { status: 400 });
      const scopes = typeof registration.scope === 'string' ? registration.scope.trim().split(/\s+/).filter(Boolean) : [];
      const hasLoopbackRedirect = [...(registration.redirect_uris || []), ...(registration.post_logout_redirect_uris || [])]
        .some(validHttpLoopbackEndpoint);
      const localNativeEvaluationClient = allowLocalLoopback && hasLoopbackRedirect && registration.application_type === 'native';
      const protocolConfigValid = registration.require_pkce === true
        && ((registration.application_type === 'web' && !hasLoopbackRedirect) || localNativeEvaluationClient)
        && registration.token_endpoint_auth_method === 'client_secret_basic'
        && registration.skip_consent === false
        && registration.enable_end_session === true
        && registration.grant_types?.length === 1 && registration.grant_types[0] === 'authorization_code'
        && registration.response_types?.length === 1 && registration.response_types[0] === 'code'
        && scopes.length > 0 && scopes.includes('openid') && scopes.every(scope => ['openid', 'profile', 'email'].includes(scope))
        && (!registration.backchannel_logout_uri || registration.backchannel_logout_session_required === true);
      if (!protocolConfigValid) return Response.json({ error: 'Use a confidential web client with authorization code, PKCE, baseline scopes, consent, and logout enabled.' }, { status: 400 });
      const current = await auth.api.getSession({ headers: request.headers });
      if (!hasFreshMfa(current?.session, current?.user)) return new Response(null, { status: 403 });
      // Invoke the server-only OAuth Provider endpoint through Better Auth's
      // server API. Vercel rewrites this catch-all to /api/index; forwarding the
      // original deep path to auth.handler can produce a platform-level 404.
      return auth.api.adminCreateOAuthClient({
        headers: request.headers,
        body: registration,
        asResponse: true,
      });
    }
    if (accountSecurityPaths.has(url.pathname) || enabledFactorReconfiguration) {
      const expectedMethod = accountSecurityPaths.get(url.pathname) || 'POST';
      if (request.method !== expectedMethod) return new Response(null, { status: 403 });
      if (request.method === 'POST' && request.headers.get('origin') !== origin) return new Response(null, { status: 403 });
      if (request.method === 'GET' && request.headers.get('origin') !== origin && request.headers.get('sec-fetch-site') !== 'same-origin') return new Response(null, { status: 403 });
      const current = await auth.api.getSession({ headers: request.headers });
      if (enabledFactorReconfiguration && !current) return new Response(null, { status: 401 });
      if (enabledFactorReconfiguration && current && current.user?.twoFactorEnabled !== true && !hasRecentLogin(current.session)) return new Response(null, { status: 403 });
      // First-time MFA enrollment remains available. Once enrolled, every route
      // that can remove or replace an account factor needs a recent MFA check.
      if (accountSecurityPaths.has(url.pathname) || current?.user?.twoFactorEnabled) {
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

function validRedirects(values, allowLocalLoopback = false) {
  return Array.isArray(values) && values.length > 0 && values.every(value => validHttpsEndpoint(value) || (allowLocalLoopback && validHttpLoopbackEndpoint(value)));
}

function validHttpsEndpoint(value) {
  if (typeof value !== 'string' || value.includes('*')) return false;
  try {
    const uri = new URL(value);
    return uri.protocol === 'https:' && !uri.username && !uri.password && !uri.hash;
  } catch { return false; }
}

function validHttpLoopbackEndpoint(value) {
  if (typeof value !== 'string' || value.includes('*')) return false;
  try {
    const uri = new URL(value);
    return uri.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(uri.hostname) && !uri.username && !uri.password && !uri.hash;
  } catch { return false; }
}

function hasRecentLogin(session, now = Date.now()) {
  const createdAt = new Date(session?.createdAt ?? '').getTime();
  const age = now - createdAt;
  return Number.isFinite(createdAt) && age >= -30_000 && age <= 15 * 60_000;
}

// Local and protected-preview compatibility for the synthetic evaluation harness.
export const createEvaluationHandler = options => createManagedHandler({ ...options, includeEvaluationRoutes: true });

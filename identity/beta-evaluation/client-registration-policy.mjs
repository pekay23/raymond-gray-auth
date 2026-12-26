export function validateClientRegistration(registration, { includeEvaluationRoutes, origin }) {
  if (!registration || typeof registration !== 'object' || Array.isArray(registration)) return Response.json({ error: 'Invalid client registration.' }, { status: 400 });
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
  return null;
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

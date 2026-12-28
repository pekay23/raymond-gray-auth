const loopback = hostname => ['localhost', '127.0.0.1', '[::1]'].includes(hostname);

export function requestCallback(query, issuerOrigin) {
  const params = new URLSearchParams(query);
  if (params.getAll('client_id').length !== 1 || params.getAll('redirect_uri').length !== 1 || !params.get('client_id')) return null;
  try {
    const callback = new URL(params.get('redirect_uri'));
    const local = loopback(new URL(issuerOrigin).hostname);
    if ((callback.protocol !== 'https:' && !(local && callback.protocol === 'http:' && loopback(callback.hostname)))
      || callback.username || callback.password || callback.hash || callback.href.includes('*')) return null;
    return callback;
  } catch { return null; }
}

// The provider must have verified the signed request before this is called.
// Only its returned URL can be followed, and callback destinations must match
// the exact requested URI, including any pre-existing query parameters.
export function providerDestination(value, callback, issuerOrigin) {
  if (typeof value !== 'string' || !callback) return null;
  try {
    const target = new URL(value, issuerOrigin);
    if (target.username || target.password || target.hash) return null;
    if (target.origin === callback.origin && target.pathname === callback.pathname) {
      for (const key of new Set(callback.searchParams.keys())) {
        if (JSON.stringify(target.searchParams.getAll(key)) !== JSON.stringify(callback.searchParams.getAll(key))) return null;
      }
      const codes = target.searchParams.getAll('code');
      const errors = target.searchParams.getAll('error');
      if (codes.length + errors.length !== 1 || !String(codes[0] || errors[0] || '').trim()) return null;
      return { kind: 'callback', url: target };
    }
    if (target.origin === issuerOrigin && ['/mfa', '/consent', '/api/auth/oauth2/authorize'].includes(target.pathname)) {
      return { kind: 'provider', url: target };
    }
    return null;
  } catch { return null; }
}

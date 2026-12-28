import { createRemoteJWKSet, jwtVerify } from 'jose';
import { verifyAuthReleaseHealth } from './release-health.mjs';

const issuer = 'https://token.actions.githubusercontent.com';
const audience = 'rg-auth-release-health';
const keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`));

export function createReleaseProbe({ verify = token => jwtVerify(token, keys, { issuer, audience, algorithms: ['RS256'] }), health = verifyAuthReleaseHealth } = {}) {
  return { async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/verify' || url.search) return new Response(null, { status: 404 });
    const authorization = request.headers.get('authorization') || '';
    if (!/^Bearer [A-Za-z0-9_.-]{20,8192}$/.test(authorization)) return new Response(null, { status: 404 });
    try {
      const { payload } = await verify(authorization.slice(7));
      const shared = payload.repository_id === '1457204041' && payload.repository === 'pekay23/raymond-gray-auth'
        && payload.ref === 'refs/heads/main' && /^[a-f0-9]{40}$/.test(payload.sha || '');
      const release = payload.event_name === 'push' && payload.environment === 'auth-production'
        && payload.workflow_ref === 'pekay23/raymond-gray-auth/.github/workflows/auth-cloudflare-production.yml@refs/heads/main';
      const monitor = ['schedule', 'workflow_dispatch'].includes(payload.event_name) && payload.environment === 'auth-monitoring'
        && payload.workflow_ref === 'pekay23/raymond-gray-auth/.github/workflows/auth-health-monitor.yml@refs/heads/main';
      if (!shared || (!release && !monitor)) return new Response(null, { status: 403 });
    } catch { return new Response(null, { status: 401 }); }
    try {
      await health({
        fetcher: url => env.AUTH.fetch(new Request(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000), headers: { accept: 'application/json' } })),
      });
      return Response.json({ healthy: true }, { headers: { 'cache-control': 'no-store' } });
    } catch {
      return Response.json({ healthy: false }, { status: 503, headers: { 'cache-control': 'no-store' } });
    }
  } };
}

export default createReleaseProbe();

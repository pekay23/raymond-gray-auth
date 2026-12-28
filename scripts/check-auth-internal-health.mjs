import { pathToFileURL } from 'node:url';

const endpoint = 'https://raymond-gray-auth-release-probe.mazisiparkes.workers.dev/verify';
const audience = 'rg-auth-release-health';

export async function verifyInternalHealth({ monitor = false, env = process.env, fetcher = fetch } = {}) {
  const requestUrl = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Error('GitHub OIDC is unavailable.');
  const url = new URL(requestUrl);
  url.searchParams.set('audience', audience);
  const tokenResponse = await fetcher(url, { headers: { authorization: `Bearer ${requestToken}` }, signal: AbortSignal.timeout(20000) });
  if (!tokenResponse.ok) throw new Error('GitHub OIDC token request failed.');
  const token = (await tokenResponse.json()).value;
  if (typeof token !== 'string' || !token) throw new Error('GitHub OIDC token is missing.');
  // The probe verifies the signature. Check expected claims here to fail early.
  let claims;
  try { claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()); }
  catch { throw new Error('GitHub OIDC token format is invalid.'); }
  const expected = {
    repository_id: '1457204041', repository: 'pekay23/raymond-gray-auth', ref: 'refs/heads/main',
    environment: monitor ? 'auth-monitoring' : 'auth-production',
    workflow_ref: monitor
      ? 'pekay23/raymond-gray-auth/.github/workflows/auth-health-monitor.yml@refs/heads/main'
      : 'pekay23/raymond-gray-auth/.github/workflows/auth-cloudflare-production.yml@refs/heads/main',
    aud: audience,
  };
  if (Object.keys(expected).some(key => claims[key] !== expected[key])
    || !(monitor ? ['schedule', 'workflow_dispatch'] : ['push']).includes(claims.event_name)
    || !/^[a-f0-9]{40}$/.test(claims.sha || '')) {
    throw new Error('GitHub OIDC claims do not match the requested probe.');
  }
  const response = await fetcher(endpoint, { method: 'POST', headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(120000) });
  if (!response.ok || (await response.json()).healthy !== true) throw new Error(`Internal Auth health probe failed (HTTP ${response.status}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await verifyInternalHealth({ monitor: process.argv.includes('--monitor') });
    console.log('Internal Auth schema, session and OIDC discovery verified.');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

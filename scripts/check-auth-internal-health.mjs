const endpoint = 'https://raymond-gray-auth-release-probe.mazisiparkes.workers.dev/verify';
const audience = 'rg-auth-release-health';

async function verify() {
  const requestUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const requestToken = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!requestUrl || !requestToken) throw new Error('GitHub OIDC is unavailable.');
  const url = new URL(requestUrl);
  url.searchParams.set('audience', audience);
  const tokenResponse = await fetch(url, { headers: { authorization: `Bearer ${requestToken}` }, signal: AbortSignal.timeout(20000) });
  if (!tokenResponse.ok) throw new Error('GitHub OIDC token request failed.');
  const token = (await tokenResponse.json()).value;
  if (typeof token !== 'string' || !token) throw new Error('GitHub OIDC token is missing.');
  const response = await fetch(endpoint, { method: 'POST', headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(120000) });
  if (!response.ok || (await response.json()).healthy !== true) throw new Error(`Internal Auth health probe failed (HTTP ${response.status}).`);
}
try {
  await verify();
  console.log('Internal Auth schema, session and OIDC discovery verified.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

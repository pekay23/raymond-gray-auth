import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { readFile, writeFile } from 'node:fs/promises';

const authOrigin = 'http://localhost:4300';
const vmmsCallback = 'http://127.0.0.1:4100/api/v1/auth/oidc/callback';
const vmmsLogoutCallback = 'http://127.0.0.1:4100/api/v1/auth/oidc/logout/callback';
const envPath = process.env.VMMS_INTEGRATION_ENV_PATH;
const expectedEnvPath = 'C:\\Projects\\raymond-gray-vmms\\.env.integration';
if (envPath !== expectedEnvPath) throw new Error('Use the ignored VMMS Neon integration env file only.');

const browser = await chromium.launch({ headless: true });
let registration;
try {
  const page = await browser.newPage();
  await page.goto(`${authOrigin}/sign-in`, { waitUntil: 'domcontentloaded' });
  await page.locator('#email').fill('demo@example.test');
  await page.locator('#password').fill('synthetic-demo-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await Promise.race([
    page.getByRole('button', { name: 'Start setup' }).waitFor({ state: 'visible', timeout: 30000 }),
    page.getByRole('button', { name: 'Verify and continue' }).waitFor({ state: 'visible', timeout: 30000 }),
  ]);
  let totpSecret;
  if (await page.getByRole('button', { name: 'Start setup' }).isVisible().catch(() => false)) {
    await page.locator('#enroll-password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 15000 });
    totpSecret = new TextDecoder().decode(base32.decode((await page.locator('#setup-key').textContent()).trim()));
    await page.locator('#setup-code').fill(await createOTP(totpSecret).totp());
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
  } else {
    throw new Error('The disposable local auth server unexpectedly persisted state across a restart.');
  }
  await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 15000 });
  const session = await page.evaluate(async () => (await fetch('/api/auth/get-session', { credentials: 'same-origin' })).json());
  if (typeof session?.user?.id !== 'string') throw new Error('The local synthetic identity session is missing.');
  await page.goto(`${authOrigin}/admin`, { waitUntil: 'domcontentloaded' });
  await page.locator('#console').waitFor({ state: 'visible', timeout: 15000 });
  const realmId = await page.locator('#new-client-realm').evaluate(select => select.querySelector('option')?.value);
  const result = await page.evaluate(async ({ realmId, redirectUri, logoutUri }) => {
    const response = await fetch('/api/auth/admin/oauth2/create-client', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'VMMS Local Integration', redirect_uris: [redirectUri], post_logout_redirect_uris: [logoutUri],
        application_type: 'native', token_endpoint_auth_method: 'client_secret_basic',
        grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email',
        require_pkce: true, enable_end_session: true, skip_consent: false,
      }),
    });
    const client = await response.json().catch(() => ({}));
    if (!response.ok) return { status: response.status, message: client.message || client.error || 'provider rejected the loopback client' };
    const linked = await fetch('/api/auth/managed/admin/clients/link', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ realmId, clientId: client.client_id }),
    });
    if (!linked.ok) return { status: linked.status, message: 'client was created but could not be linked to the synthetic VMMS realm' };
    return { status: response.status, client };
  }, { realmId, redirectUri: vmmsCallback, logoutUri: vmmsLogoutCallback });
  if (result.status !== 201 || !result.client?.client_id || !result.client?.client_secret) throw new Error(`Local confidential OIDC client registration failed (${result.status}): ${result.message || 'missing client credential'}.`);
  registration = result.client;
  if (!registration?.client_id || !registration?.client_secret) throw new Error('Better Auth did not return a confidential client credential.');

  const current = await readFile(envPath, 'utf8');
  const updates = {
    OIDC_ISSUER: `${authOrigin}/api/auth`,
    OIDC_CLIENT_ID: registration.client_id,
    OIDC_CLIENT_SECRET: registration.client_secret,
    OIDC_CALLBACK_URL: vmmsCallback,
    OIDC_LOGOUT_CALLBACK_URL: vmmsLogoutCallback,
    OIDC_REQUIRE_MFA_ASSURANCE: 'true',
    AUTH_LOCAL_TEST_USER_SUBJECT: session.user.id,
    AUTH_LOCAL_TEST_MFA_SECRET: totpSecret,
  };
  const lines = current.split(/\r?\n/).filter(Boolean);
  for (const [key, value] of Object.entries(updates)) {
    const prefix = `${key}=`;
    const index = lines.findIndex(line => line.startsWith(prefix));
    if (index >= 0) lines[index] = `${prefix}${value}`;
    else lines.push(`${prefix}${value}`);
  }
  await writeFile(envPath, `${lines.join('\n')}\n`, { mode: 0o600 });
  console.log(`Local VMMS OIDC client is ready for ${registration.client_id}; issuer ${authOrigin}/api/auth; MFA assurance required.`);
} finally {
  await browser.close();
}

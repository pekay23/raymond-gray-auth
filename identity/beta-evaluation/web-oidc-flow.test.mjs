import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { createHash, randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { createLocalJWKSet, jwtVerify } from 'jose';

const origin = 'http://localhost:4300';

async function checkServer() {
  try {
    const response = await fetch(`${origin}/sign-in`, { method: 'GET', signal: AbortSignal.timeout(5000) });
    return response.ok;
  } catch {
    return false;
  }
}

test('synthetic browser completes sign-in, MFA and OIDC consent', { timeout: 120000 }, async () => {
  if (!(await checkServer())) {
    console.log('Skipping: local dev server not running on localhost:4300');
    return;
  }
  const verifier = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({ response_type: 'code', client_id: 'synthetic-browser-client', redirect_uri: `${origin}/evaluation/callback`, scope: 'openid profile', state: 'browser-state', nonce: 'browser-nonce', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', acr_values: 'urn:raymond-gray:auth:mfa', path: 'oauth2/authorize' });
  const browser = await chromium.launch({ headless: true });
  let preloginStatus;
  try {
    const page = await browser.newPage();
    page.on('response', response => {
      if (response.url().includes('/api/auth/oauth2/public-client-prelogin')) preloginStatus = response.status();
    });
    await page.route('**/evaluation/callback?*', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'Synthetic callback' }));
    await page.goto(`${origin}/api/auth/oauth2/authorize?${params}`);
    await page.locator('#email').fill('demo@example.test');
    await page.locator('#password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.getByRole('button', { name: 'Start setup' }).waitFor({ timeout: 20000 });
    await page.locator('#enroll-password').fill('synthetic-demo-password');
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 20000 });
    const secret = new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
    await page.locator('#setup-code').fill(await createOTP(secret).totp());
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 20000 });
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#consent-description')?.textContent !== 'Checking application details…', null, { timeout: 15000 });
    const consentDescription = await page.locator('#consent-description').innerText();
    assert.equal(preloginStatus, 200);
    assert.match(consentDescription, /Synthetic workshop application \(localhost:4300\)/);
    const accept = page.getByRole('button', { name: 'Continue', exact: true });
    await accept.waitFor({ state: 'visible' });
    await accept.click();
    await page.waitForURL('**/evaluation/callback?*', { timeout: 20000 });
    const callback = new URL(page.url());
    assert.equal(callback.searchParams.get('state'), 'browser-state');
    assert.ok(callback.searchParams.get('code'));
    const token = await fetch(`${origin}/api/auth/oauth2/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'synthetic-browser-client', redirect_uri: `${origin}/evaluation/callback`, code: callback.searchParams.get('code'), code_verifier: verifier }) });
    assert.equal(token.status, 200);
    const { id_token } = await token.json();
    const metadata = await (await fetch(`${origin}/api/auth/.well-known/openid-configuration`)).json();
    const keys = await (await fetch(metadata.jwks_uri)).json();
    const { payload } = await jwtVerify(id_token, createLocalJWKSet(keys), { issuer: metadata.issuer, audience: 'synthetic-browser-client' });
    assert.equal(payload.nonce, 'browser-nonce');
    assert.equal(payload.acr, 'urn:raymond-gray:auth:mfa');
  } finally { await browser.close(); }
});
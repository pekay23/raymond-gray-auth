import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { createOTP } from '@better-auth/utils/otp';

const vmmsRoot = 'C:/Projects/raymond-gray-vmms';
const envText = await readFile(`${vmmsRoot}/.env.integration`, 'utf8');
const env = Object.fromEntries(envText.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const split = line.indexOf('=');
  return split < 0 ? null : [line.slice(0, split), line.slice(split + 1).replace(/^['"]|['"]$/g, '')];
}).filter(Boolean));
assert.equal(env?.OIDC_ISSUER, 'http://localhost:4300/api/auth');
assert.equal(env?.OIDC_CALLBACK_URL, 'http://127.0.0.1:4100/api/v1/auth/oidc/callback');
assert.equal(env?.OIDC_REQUIRE_MFA_ASSURANCE, 'true');
assert.ok(env?.AUTH_LOCAL_TEST_MFA_SECRET);
const apiOrigin = 'http://127.0.0.1:4100';
const webOrigin = 'http://127.0.0.1:5173';
const browser = await chromium.launch({ headless: true });
let stage = 'VMMS OIDC start';
try {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${apiOrigin}/api/v1/auth/oidc/start`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  stage = 'synthetic central sign-in';
  await page.locator('#email').fill('demo@example.test');
  await page.locator('#password').fill('synthetic-demo-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  stage = 'MFA assurance';
  await page.locator('#code').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('#code').fill(await createOTP(env.AUTH_LOCAL_TEST_MFA_SECRET).totp());
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  stage = 'explicit VMMS realm authorization';
  const consent = page.getByRole('heading', { name: 'Allow sign in' });
  const denied = page.getByText(/not been granted access|not authorized|no access/i);
  const outcome = await Promise.race([
    consent.waitFor({ timeout: 30000 }).then(() => 'consent').catch(() => null),
    denied.waitFor({ timeout: 30000 }).then(() => 'denied').catch(() => null),
  ]);
  assert.equal(outcome, 'consent', `Central identity was not authorized for VMMS (stage: ${stage}).`);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  stage = 'VMMS callback';
  await page.waitForURL(url => url.origin === webOrigin, { timeout: 30000 });
  const response = await context.request.get(`${apiOrigin}/api/v1/session`);
  assert.equal(response.status(), 200);
  const session = await response.json();
  assert.equal(session.authenticated, true);
  assert.equal(session.user.displayName, 'Synthetic OIDC VMMS Advisor');
  assert.equal(session.sites.length, 1);
  assert.equal(session.sites[0].canWrite, false);
  assert.ok(session.sites[0].roleCodes.includes('service-advisor'));
  console.log('Local VMMS OIDC passed: Google-free synthetic sign-in, MFA assurance, explicit realm authorization, callback, staff identity mapping, read-only site membership and service-advisor role.');
} catch (error) {
  throw new Error(`Local VMMS OIDC verification failed during ${stage}: ${error.message}`);
} finally {
  await browser.close();
}

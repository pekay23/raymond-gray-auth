import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const authRoot = resolve(import.meta.dirname, '..');
const vmmsRoot = resolve(authRoot, '..', 'raymond-gray-vmms');
const authEnv = parseEnv(await readFile(resolve(authRoot, '.env'), 'utf8'));
const vmmsEnv = parseEnv(await readFile(resolve(vmmsRoot, '.env'), 'utf8'));
const realm = 'raymond-gray-dev';
const username = 'vmms.advisor.local';
const password = required(vmmsEnv, 'OIDC_DEV_TEST_PASSWORD');
const clientId = required(vmmsEnv, 'OIDC_CLIENT_ID');
const issuer = required(vmmsEnv, 'OIDC_ISSUER');
const webOrigin = new URL(required(vmmsEnv, 'WEB_ORIGIN'));
assertLoopbackHttp(new URL(issuer), 'OIDC_ISSUER');
assertLoopbackHttp(webOrigin, 'WEB_ORIGIN');
const startUrl = new URL('/api/v1/auth/oidc/start', webOrigin);
const admin = await getAdminToken(required(authEnv, 'KC_BOOTSTRAP_ADMIN_USERNAME'), required(authEnv, 'KC_BOOTSTRAP_ADMIN_PASSWORD'));
const user = await getUser();
const existingActions = user.requiredActions ?? [];
const originalPasswordlessCredentials = await getPasswordlessCredentialIds(user.id);
let browser;
let mutationStarted = false;

try {
  assert.equal(originalPasswordlessCredentials.length, 0, 'the disposable synthetic account already has a passkey; refusing to alter it');
  await assertServiceReady();
  mutationStarted = true;
  await updateUser(user.id, { ...user, requiredActions: [...new Set([...existingActions, 'webauthn-register-passwordless'])] });

  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto(webOrigin.href);
  await page.getByRole('button', { name: /continue to secure sign-in/i }).click();
  await enterPassword(page);
  await page.waitForURL(url => url.pathname.includes('/login-actions/required-action'), { timeout: 15_000 });
  const register = page.getByRole('button', { name: /register|save/i }).first();
  await register.waitFor({ state: 'visible', timeout: 10_000 });
  await register.click();
  await waitForWorkspace(page);
  await assertSession(page, true);

  const credentials = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  assert.equal(credentials.credentials.length, 1, 'expected exactly one synthetic resident passkey');
  assert.equal(credentials.credentials[0].isResidentCredential, true, 'passkey must be discoverable');
  await logout(page);

  await context.clearCookies();
  await page.goto(startUrl.href);
  await waitForWorkspace(page);
  await assertSession(page, true);
  await logout(page);

  console.log(JSON.stringify({ enrollment: 'passed', vmmsCallback: 'passed', passwordlessLogin: 'passed', userVerification: 'required', residentCredential: true }));
} finally {
  if (browser) await browser.close();
  if (mutationStarted) {
    const allCredentials = await getPasswordlessCredentialIds(user.id);
    await removePasswordlessCredentials(user.id, allCredentials);
    const current = await getUser();
    await updateUser(user.id, { ...current, requiredActions: existingActions });
    assert.equal((await getPasswordlessCredentialIds(user.id)).length, 0, 'local passkey cleanup failed');
    assert.deepEqual((await getUser()).requiredActions ?? [], existingActions, 'local required-action cleanup failed');
  }
}

function parseEnv(text) {
  return Object.fromEntries(text.split(/\r?\n/).filter(line => line && !line.startsWith('#') && line.includes('='))
    .map(line => { const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)]; }));
}

function required(values, key) {
  const value = values[key];
  if (!value) throw new Error(`Missing local synthetic setting: ${key}`);
  return value;
}

function assertLoopbackHttp(url, settingName) {
  assert.equal(url.protocol, 'http:', `${settingName} must use HTTP for this local-only test`);
  assert.ok(['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname), `${settingName} must target a loopback host`);
  assert.equal(url.username, '', `${settingName} must not embed credentials`);
  assert.equal(url.password, '', `${settingName} must not embed credentials`);
}

async function getAdminToken(adminUser, adminPassword) {
  const response = await fetch('http://localhost:8080/realms/master/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: adminUser, password: adminPassword }),
  });
  assert.equal(response.status, 200, 'local Keycloak admin authentication failed');
  return (await response.json()).access_token;
}

async function adminRequest(path, options = {}) {
  const response = await fetch(`http://localhost:8080/admin/realms/${realm}${path}`, {
    ...options,
    headers: { authorization: `Bearer ${admin}`, ...(options.body ? { 'content-type': 'application/json' } : {}), ...options.headers },
  });
  assert.ok(response.ok, `local Keycloak admin request failed (${response.status})`);
  return response.status === 204 ? undefined : response.json();
}

async function getUser() {
  const users = await adminRequest(`/users?username=${encodeURIComponent(username)}&exact=true`);
  assert.equal(users.length, 1, 'expected one synthetic local VMMS advisor account');
  return adminRequest(`/users/${users[0].id}`);
}

async function updateUser(id, body) {
  return adminRequest(`/users/${id}`, { method: 'PUT', body: JSON.stringify(body) });
}

async function getPasswordlessCredentialIds(id) {
  const credentials = await adminRequest(`/users/${id}/credentials`);
  return credentials.filter(item => item.type === 'webauthn-passwordless').map(item => item.id);
}

async function removePasswordlessCredentials(id, credentialIds) {
  for (const credentialId of credentialIds) await adminRequest(`/users/${id}/credentials/${credentialId}`, { method: 'DELETE' });
}

async function assertServiceReady() {
  const authResponse = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  assert.equal(authResponse.status, 200, 'local Keycloak discovery is not ready');
  const apiResponse = await fetch(new URL('/api/v1/health', webOrigin));
  assert.equal(apiResponse.status, 200, 'local VMMS API health check failed');
}

async function enterPassword(page) {
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.locator('#kc-login').click();
}

async function waitForWorkspace(page) {
  await page.waitForURL(url => url.origin === webOrigin.origin && url.pathname === '/', { timeout: 30_000 });
}

async function assertSession(page, expected) {
  const session = await page.evaluate(async () => {
    const response = await fetch('/api/v1/session', { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) throw new Error('VMMS session endpoint returned an error');
    return response.json();
  });
  assert.equal(session.authenticated, expected, 'VMMS session state did not match the expected result');
  if (expected) assert.ok(session.sites.length > 0, 'synthetic advisor should have an authorised site');
}

async function logout(page) {
  const result = await page.evaluate(async () => {
    await fetch('/api/v1/session', { cache: 'no-store', credentials: 'same-origin' });
    const raw = document.cookie.split('; ').find(cookie => cookie.startsWith('vmms_csrf='));
    const csrf = raw ? decodeURIComponent(raw.slice('vmms_csrf='.length)) : '';
    const response = await fetch('/api/v1/session', {
      method: 'DELETE',
      headers: { 'X-CSRFToken': csrf },
      credentials: 'same-origin',
    });
    return { status: response.status, session: await response.json() };
  });
  assert.equal(result.status, 200, 'VMMS local logout failed');
  assert.equal(result.session.authenticated, false, 'VMMS logout must revoke its local session');
}

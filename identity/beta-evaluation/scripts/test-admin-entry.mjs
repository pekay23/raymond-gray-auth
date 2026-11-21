import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

const evaluationDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const origin = 'http://localhost:4300';
execFileSync(process.execPath, [resolve(evaluationDir, 'scripts/build-passkey-client.mjs')], { stdio: 'ignore' });
const server = spawn(process.execPath, [resolve(evaluationDir, 'local-server.mjs')], { cwd: evaluationDir, stdio: 'ignore' });
let browser;
let lastCode = '';

async function waitForServer() {
  for (let attempt = 0; attempt < 180; attempt++) {
    if (server.exitCode !== null) throw new Error('The synthetic identity server stopped before it became ready.');
    try {
      const response = await fetch(`${origin}/api/auth/managed/capabilities`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolveWait => setTimeout(resolveWait, 250));
  }
  throw new Error('The synthetic identity server did not become ready.');
}

async function freshTotp(secret) {
  for (let attempt = 0; attempt < 80; attempt++) {
    const code = await createOTP(secret).totp();
    if (code !== lastCode) { lastCode = code; return code; }
    await new Promise(resolveWait => setTimeout(resolveWait, 500));
  }
  throw new Error('A fresh synthetic authenticator code was not available.');
}

try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  let signInDiagnostic = '';
  page.on('response', async response => {
    if (new URL(response.url()).pathname !== '/api/auth/sign-in/email') return;
    signInDiagnostic = `${response.status()} ${await response.text().catch(() => '')}`;
  });
  await page.goto(`${origin}/admin`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL(url => url.pathname === '/sign-in' && url.searchParams.get('returnTo') === '/admin');
  await page.locator('#email').fill('demo@example.test');
  await page.locator('#password').fill('synthetic-demo-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  try { await page.getByRole('button', { name: 'Start setup' }).waitFor({ state: 'visible', timeout: 30000 }); }
  catch { throw new Error(`MFA enrollment did not appear at ${page.url()}: ${(await page.locator('#message').textContent()) || 'no visible error message'}; auth response ${signInDiagnostic}`); }
  await page.locator('#enroll-password').fill('synthetic-demo-password');
  await page.getByRole('button', { name: 'Start setup' }).click();
  await page.locator('#setup-key').waitFor({ state: 'visible' });
  const secret = new TextDecoder().decode(base32.decode((await page.locator('#setup-key').textContent()).trim()));
  await page.locator('#setup-code').fill(await freshTotp(secret));
  await page.getByRole('button', { name: 'Finish setup' }).click();
  await page.locator('#backup-codes').waitFor({ state: 'visible' });
  await page.locator('#backup-codes-saved').check();
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.waitForURL(url => url.pathname === '/admin', { timeout: 30000 });
  await page.getByText('Signed in as demo@example.test.').waitFor();
  await page.locator('#console').waitFor({ state: 'visible' });

  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(url => url.pathname === '/sign-in');
  await page.locator('#email').fill('demo@example.test');
  await page.locator('#password').fill('synthetic-demo-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.locator('#code').waitFor({ state: 'visible' });
  await page.locator('#code').fill(await freshTotp(secret));
  await page.getByRole('button', { name: 'Verify and continue' }).click();
  await page.waitForURL(url => url.pathname === '/admin', { timeout: 30000 });
  await page.getByText('Signed in as demo@example.test.').waitFor();
  console.log('Admin entry passed: direct dashboard visit redirected through sign-in and MFA enrollment; later sign-in plus MFA returned to the authorized dashboard.');
} finally {
  await browser?.close();
  if (server.exitCode === null) server.kill('SIGTERM');
  await new Promise(resolveWait => {
    if (server.exitCode !== null) return resolveWait();
    const timeout = setTimeout(resolveWait, 5000);
    server.once('exit', () => { clearTimeout(timeout); resolveWait(); });
  });
}

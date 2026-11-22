import { chromium } from 'playwright';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

const origin = process.env.AUTH_PREVIEW_ORIGIN;
const shareUrl = process.env.AUTH_PREVIEW_SHARE_URL;
let input = '';
for await (const chunk of process.stdin) input += chunk;
const credentials = JSON.parse(input);
let testTotpSecret = credentials.totpSecret || process.env.AUTH_PREVIEW_DEMO_TOTP_SECRET;
if (!origin || !/^https:\/\/raymond-gray-auth-[a-z0-9-]+\.vercel\.app$/.test(origin) || !shareUrl || new URL(shareUrl).origin !== origin || !/^preview-[0-9a-f-]{36}@example\.test$/.test(credentials.email)) throw new Error('Synthetic protected-preview configuration required.');
const browser = await chromium.launch({ headless: true });
let phase = 'share access';
let page;
let clientResponseDiagnostic = '';
try {
  const context = await browser.newContext();
  page = await context.newPage();
  page.on('response', async response => {
    if (new URL(response.url()).pathname === '/api/auth/admin/oauth2/create-client') {
      const headers = await response.allHeaders();
      clientResponseDiagnostic = `${response.status()} ${headers['content-type'] || 'unknown-content-type'} ${headers['x-matched-path'] || ''}`.trim();
    }
  });
  await page.goto(shareUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  phase = 'sign-in page';
  await page.goto(`${origin}/sign-in`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  phase = 'synthetic account sign-in';
  await page.locator('#email').fill(credentials.email);
  await page.locator('#password').fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  phase = 'MFA challenge';
  await Promise.race([
    page.locator('#enroll').waitFor({ state: 'visible', timeout: 45000 }),
    page.locator('#verify').waitFor({ state: 'visible', timeout: 45000 }),
  ]);
  if (await page.getByRole('button', { name: 'Start setup' }).isVisible().catch(() => false)) {
    phase = 'authenticator enrollment';
    await page.locator('#enroll-password').fill(credentials.password);
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 20000 });
    testTotpSecret = new TextDecoder().decode(base32.decode((await page.locator('#setup-key').textContent()).trim()));
    const envPath = new URL('./.env.preview.synthetic', import.meta.url);
    const oldEnv = await readFile(envPath, 'utf8');
    const newEnv = `${oldEnv.split(/\r?\n/).filter(line => !line.startsWith('AUTH_PREVIEW_DEMO_TOTP_SECRET=')).join('\n').replace(/\n*$/, '\n')  }AUTH_PREVIEW_DEMO_TOTP_SECRET=${testTotpSecret}\n`;
    await writeFile(envPath, newEnv, { mode: 0o600 });
    await page.locator('#setup-code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 20000 });
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
  } else {
    phase = 'authenticator verification';
    if (!testTotpSecret) throw new Error('Synthetic MFA verification secret unavailable.');
    await page.locator('#code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Verify and continue' }).click();
  }
  phase = 'post-MFA account page';
  await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 20000 });
  phase = 'protected admin dashboard';
  await page.goto(`${origin}/admin`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('#console').waitFor({ state: 'visible', timeout: 20000 });
  phase = 'realm creation';
  const hasTestRealm = await page.locator('#new-client-realm option').evaluateAll(options => options.some(option => option.textContent === 'VMMS Preview Test'));
  if (!hasTestRealm) {
    await page.locator('#realm-name').fill('VMMS Preview Test');
    await page.locator('#realm-slug').fill(`vmms-preview-${randomUUID().slice(0, 8)}`);
    await page.locator('#realm-form button').click();
    await page.waitForFunction(() => document.querySelector('#status')?.textContent === 'Realm created.', null, { timeout: 20000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#console').waitFor({ state: 'visible', timeout: 20000 });
  }
  await page.waitForFunction(() => [...document.querySelectorAll('#new-client-realm option')].some(option => option.textContent === 'VMMS Preview Test'), null, { timeout: 20000 });
  phase = 'OIDC client registration';
  if (!(await page.locator('#clients').innerText()).includes('VMMS Preview OIDC Test')) {
    await page.locator('#new-client-name').fill('VMMS Preview OIDC Test');
    await page.locator('#new-client-realm').selectOption({ label: 'VMMS Preview Test' });
    await page.locator('#new-client-redirects').fill('https://vmms-preview.example.test/api/v1/auth/oidc/callback');
    await page.locator('#new-client-logout').fill('https://vmms-preview.example.test/api/v1/auth/oidc/logout/callback');
    await page.locator('#new-client-backchannel').fill('https://vmms-preview.example.test/api/v1/auth/oidc/backchannel-logout');
    await page.locator('#new-client-form button').click();
    await page.getByRole('heading', { name: 'Client registered and assigned' }).waitFor({ timeout: 20000 });
  }
  phase = 'realm-scoped invitation';
  await page.locator('#invite-name').fill('Synthetic VMMS Invitee');
  await page.locator('#invite-email').fill(`preview-vmms-${randomUUID()}@example.test`);
  await page.locator('#invite-realms input[type="checkbox"]').first().check();
  const invitationFormState = await page.locator('#invite-form').evaluate(form => ({
    valid: form.checkValidity(),
    checkedRealms: form.querySelectorAll('input[type="checkbox"]:checked').length,
    invalidFields: [...form.elements].filter(field => !field.checkValidity()).map(field => ({ id: field.id, type: field.type, message: field.validationMessage })),
  }));
  if (!invitationFormState.valid || invitationFormState.checkedRealms < 1) throw new Error(`Invitation form is incomplete: ${JSON.stringify(invitationFormState)}`);
  const priorStatus = await page.locator('#status').textContent();
  await page.locator('#invite-form button').click();
  await page.waitForFunction(previous => document.querySelector('#status')?.textContent !== previous, priorStatus, { timeout: 20000 });
  const invitationStatus = await page.locator('#status').textContent();
  if (invitationStatus !== 'Invitation created; no email was sent.') throw new Error(`Invitation was rejected: ${invitationStatus.slice(0, 140)}`);
  console.log('Synthetic protected-preview MFA, admin dashboard, realm, OIDC client and invitation flow passed.');
} catch (error) {
  const status = await page.locator('#status').textContent().catch(() => '');
  const safeStatus = (status || '').replace(/[A-Z0-9._%+-]+@example\.test/gi, '<synthetic-email>').slice(0, 200);
  const safeError = typeof error?.message === 'string' ? error.message.replace(/[A-Z0-9._%+-]+@example\.test/gi, '<synthetic-email>').slice(0, 160) : '';
  console.error(`Synthetic protected-preview browser check failed at ${phase} (${error?.name || 'error'}): ${safeStatus || 'no admin status message'}${clientResponseDiagnostic ? `; client route ${clientResponseDiagnostic}` : ''}${safeError ? `; detail ${safeError}` : ''}`);
  process.exitCode = 1;
} finally { await browser.close(); }

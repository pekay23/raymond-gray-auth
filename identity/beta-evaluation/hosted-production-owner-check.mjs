import { chromium } from 'playwright';

const origin = process.env.AUTH_PRODUCTION_ORIGIN;
const email = process.env.AUTH_OWNER_TEST_EMAIL;
const password = process.env.AUTH_OWNER_TEST_PASSWORD;
const backupCode = process.env.AUTH_OWNER_TEST_BACKUP_CODE;
if (origin !== 'https://raymond-gray-auth.vercel.app' || email !== 'owner-test@example.test' || !password || password.length < 32 || !backupCode) {
  throw new Error('Synthetic Production owner-test settings are incomplete.');
}

const browser = await chromium.launch({ headless: true });
let phase = 'sign-in page';
let page;
const authResponses = [];
try {
  page = await browser.newPage();
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.origin === origin && url.pathname.startsWith('/api/auth/')) authResponses.push(`${url.pathname}=${response.status()}`);
  });
  await page.goto(`${origin}/sign-in`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 });
  await page.locator('#email').fill(email);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();

  phase = 'recovery-code verification';
  await page.locator('#verify').waitFor({ state: 'visible', timeout: 30000 });
  await page.getByRole('button', { name: 'Use a recovery code', exact: true }).click();
  await page.locator('#backup-verify').waitFor({ state: 'visible', timeout: 15000 });
  await page.locator('#backup-code').fill(backupCode);
  await page.getByRole('button', { name: 'Verify recovery code', exact: true }).click();

  phase = 'account page';
  await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 30000 });
  await page.getByText('Password sign-in', { exact: true }).waitFor({ timeout: 15000 });
  await page.getByText('Google linking is unavailable until the OAuth client is configured.', { exact: true }).waitFor({ timeout: 15000 });
  if (await page.getByRole('button', { name: 'Link Google account' }).isVisible().catch(() => false)) throw new Error('Production exposed Google linking without a configured provider.');

  phase = 'sign-out';
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.locator('#email').waitFor({ state: 'visible', timeout: 30000 });
  console.log('Production synthetic owner password + recovery-code sign-in, account page, fail-closed Google-link state, and sign-out passed.');
} catch (error) {
  console.error(`Production synthetic owner check failed at ${phase} (${error?.name || 'error'}).`);
  if (page) {
    const current = new URL(page.url());
    const headings = (await page.getByRole('heading').allTextContents().catch(() => [])).map(value => value.trim()).filter(Boolean).slice(0, 4);
    const state = await page.evaluate(() => ({
      verifyVisible: Boolean(document.querySelector('#verify') && !document.querySelector('#verify').hidden),
      enrollVisible: Boolean(document.querySelector('#enroll') && !document.querySelector('#enroll').hidden),
      backupVisible: Boolean(document.querySelector('#backup-verify') && !document.querySelector('#backup-verify').hidden),
      message: document.querySelector('#message')?.textContent?.trim().slice(0, 140) || '',
    })).catch(() => ({ verifyVisible: false, enrollVisible: false, backupVisible: false, message: '' }));
    console.error(`Production owner diagnostic: path ${current.host}${current.pathname}; headings ${headings.join(' | ') || '(none)'}; step ${JSON.stringify(state)}; auth responses ${authResponses.slice(-6).join(', ') || '(none)'}.`);
  }
  process.exitCode = 1;
} finally {
  await browser.close();
}

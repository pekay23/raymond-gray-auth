import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

const origin = process.env.AUTH_PREVIEW_ORIGIN;
const shareUrl = process.env.AUTH_PREVIEW_SHARE_URL;
let input = '';
for await (const chunk of process.stdin) input += chunk;
const credentials = JSON.parse(input);
let testTotpSecret = process.env.AUTH_PREVIEW_TEST_TOTP_SECRET;
if (!origin || !/^https:\/\/raymond-gray-auth-[a-z0-9-]+\.vercel\.app$/.test(origin) || !shareUrl || new URL(shareUrl).origin !== origin || !/^preview-[0-9a-f-]{36}@example\.test$/.test(credentials.email)) throw new Error('Synthetic protected-preview configuration required.');

const browser = await chromium.launch({ headless: true });
let page;
let stage = 'browser setup';
try {
  const context = await browser.newContext();
  page = await context.newPage();
  stage = 'sign-in page';
  await page.goto(shareUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.goto(`${origin}/sign-in`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('#email').fill(credentials.email);
  await page.locator('#password').fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  stage = 'MFA';
  if (await page.getByRole('button', { name: 'Start setup' }).isVisible().catch(() => false)) {
    stage = 'MFA enrollment';
    await page.locator('#enroll-password').fill(credentials.password);
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 45000 });
    testTotpSecret = new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
    await page.locator('#setup-code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 45000 });
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue' }).click();
  } else {
    stage = 'MFA verification';
    if (!testTotpSecret) throw new Error('Synthetic MFA verification secret unavailable.');
    await page.locator('#code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Verify and continue' }).click();
  }
  stage = 'account page';
  await page.getByRole('heading', { name: 'Your account' }).waitFor({ timeout: 45000 });
  await page.getByRole('button', { name: 'Link Google account' }).waitFor({ timeout: 15000 });
  stage = 'Google link initiation';
  const linkStart = await page.evaluate(async () => {
    const response = await fetch('/api/auth/link-social', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ provider: 'google', callbackURL: `${location.origin}/account?linked=1`, errorCallbackURL: `${location.origin}/account?link_error=1` }),
    });
    const data = await response.json();
    const authorization = new URL(data.url);
    return { status: response.status, host: authorization.hostname, callback: authorization.searchParams.get('redirect_uri') };
  });
  if (linkStart.status !== 200 || linkStart.host !== 'accounts.google.com' || linkStart.callback !== `${origin}/api/auth/callback/google`) throw new Error('Google account-link request did not produce the expected callback.');
  console.log('Hosted synthetic MFA enrollment and explicit Google-link initiation passed.');
} catch {
  const location = page ? new URL(page.url()) : null;
  const headings = page ? (await page.getByRole('heading').allTextContents().catch(() => [])).map(value => value.trim()).filter(Boolean).slice(0, 4) : [];
  console.error(`Hosted synthetic Google-link check failed at ${stage}; path ${location ? `${location.host}${location.pathname}` : '(none)'}; headings ${headings.join(' | ') || '(none)'}.`);
  process.exitCode = 1;
} finally { await browser.close(); }

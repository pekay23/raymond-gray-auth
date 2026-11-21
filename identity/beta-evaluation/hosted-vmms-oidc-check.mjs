import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { readFile, writeFile } from 'node:fs/promises';

const origin = process.env.AUTH_PREVIEW_ORIGIN;
const shareToken = process.env.AUTH_PREVIEW_SHARE_TOKEN;
let input = '';
for await (const chunk of process.stdin) input += chunk;
const credentials = JSON.parse(input);
const configPath = 'C:/Projects/raymond-gray-vmms/apps/api/.env.shared-auth-preview.local';
const configText = await readFile(configPath, 'utf8');
const values = Object.fromEntries(configText.split(/\r?\n/).filter(line => line && !line.startsWith('#')).map(line => {
  const index = line.indexOf('=');
  return index < 0 ? null : [line.slice(0, index), JSON.parse(line.slice(index + 1))];
}).filter(Boolean));
const localPath = new URL('./.env.preview.synthetic', import.meta.url);
let localEnv = await readFile(localPath, 'utf8');
let testTotpSecret = localEnv.split(/\r?\n/).find(line => line.startsWith('AUTH_PREVIEW_TEST_TOTP_SECRET='))?.slice('AUTH_PREVIEW_TEST_TOTP_SECRET='.length).replace(/^['"]|['"]$/g, '');
if (!origin || !shareToken || !/^preview-[0-9a-f-]{36}@example\.test$/.test(credentials.email) || credentials.password.length < 24) throw new Error('Synthetic protected OIDC check settings are incomplete.');

const { OidcClient, newAuthorizationParameters } = await import('file:///C:/Projects/raymond-gray-vmms/apps/api/src/oidc-client.ts');
const config = {
  DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:5432/synthetic',
  SESSION_SECRET: 'synthetic-only-session-secret-for-oidc-client-check',
  WEB_ORIGIN: 'http://127.0.0.1:5173',
  OIDC_ISSUER: process.env.AUTH_PREVIEW_ISSUER || values.OIDC_ISSUER,
  OIDC_CLIENT_ID: values.OIDC_CLIENT_ID,
  OIDC_CLIENT_SECRET: values.OIDC_CLIENT_SECRET,
  OIDC_REQUIRE_MFA_ASSURANCE: true,
  OIDC_CALLBACK_URL: values.OIDC_CALLBACK_URL,
  OIDC_LOGOUT_CALLBACK_URL: values.OIDC_LOGOUT_CALLBACK_URL,
  TRUSTED_PROXY_CIDRS: [], PORT: 4100, HOST: '127.0.0.1', NODE_ENV: 'development', STAFF_MESSAGES_ENABLED: false,
};
const protectedFetch = async (url, options) => {
  await ensurePreviewAccess();
  const original = new URL(url);
  if (original.origin !== origin) throw new Error(`Protected identity endpoint origin mismatch: expected ${new URL(origin).host}, got ${original.host}.`);
  const headers = new Headers(options?.headers);
  headers.set('cookie', previewCookie);
  headers.set('origin', origin);
  const response = await fetch(original, { ...options, headers, redirect: 'follow' });
  let errorCode = '';
  let errorDescription = '';
  if (!response.ok) {
    const body = await response.clone().json().catch(() => null);
    errorCode = typeof body?.code === 'string' ? body.code : typeof body?.error === 'string' ? body.error : '';
    errorDescription = typeof body?.error_description === 'string' ? body.error_description.slice(0, 120) : '';
  }
  console.log(`OIDC protected fetch: ${new URL(url).pathname} HTTP ${response.status} ${response.headers.get('content-type') || 'no content type'}${errorCode ? ` (${errorCode}${errorDescription ? `: ${errorDescription}` : ''})` : ''}.`);
  return response;
};
let previewCookie = '';
let previewAccess;
function ensurePreviewAccess() {
  previewAccess ??= (async () => {
    let target = new URL('/sign-in', origin);
    target.searchParams.set('_vercel_share', shareToken);
    let response;
    for (let redirects = 0; redirects < 5; redirects++) {
      response = await fetch(target, { redirect: 'manual', headers: previewCookie ? { cookie: previewCookie } : {} });
      for (const cookie of response.headers.getSetCookie?.() || []) {
        const pair = cookie.split(';', 1)[0];
        if (pair.includes('=')) previewCookie = previewCookie ? `${previewCookie}; ${pair}` : pair;
      }
      const location = response.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(response.status) || !location) break;
      const next = new URL(location, target);
      if (next.origin !== origin) throw new Error('Vercel preview access redirected off-origin.');
      target = next;
    }
    if (!previewCookie) throw new Error('Vercel share link did not establish an access cookie.');
    console.log('Vercel preview share access cookie established.');
  })();
  return previewAccess;
}
const oidc = new OidcClient(config, protectedFetch);
const transaction = newAuthorizationParameters();
const browser = await chromium.launch({ headless: true });
let callbackUrl;
let page;
let providerResponse;
let stage = 'authorization URL';
try {
  const authorizationUrl = await oidc.createAuthorizationUrl(transaction);
  console.log(`OIDC diag: authorization target ${authorizationUrl.host}${authorizationUrl.pathname}.`);
  const context = await browser.newContext();
  page = await context.newPage();
  stage = 'Vercel preview access';
  const accessPage = await page.goto(`${origin}/sign-in?_vercel_share=${encodeURIComponent(shareToken)}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  if (!accessPage || accessPage.status() !== 200) throw new Error('Could not establish browser access to the protected preview.');
  await page.route(/^http:\/\/127\.0\.0\.1(?::\d+)?\/api\/v1\/auth\/oidc\/callback(?:\?|$)/, async route => {
    callbackUrl = new URL(route.request().url());
    await route.fulfill({ status: 200, contentType: 'text/plain', body: 'Synthetic OIDC callback captured.' });
  });
  stage = 'provider login';
  providerResponse = await page.goto(authorizationUrl.href, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.locator('#email').fill(credentials.email);
  await page.locator('#password').fill(credentials.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  stage = 'MFA challenge';
  await Promise.race([
    page.locator('#enroll').waitFor({ state: 'visible', timeout: 45000 }),
    page.locator('#verify').waitFor({ state: 'visible', timeout: 45000 }),
  ]);
  if (await page.getByRole('button', { name: 'Start setup' }).isVisible().catch(() => false)) {
    stage = 'MFA enrollment';
    await page.locator('#enroll-password').fill(credentials.password);
    await page.getByRole('button', { name: 'Start setup' }).click();
    await page.locator('#setup-key').waitFor({ state: 'visible', timeout: 30000 });
    testTotpSecret = new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
    localEnv = localEnv.split(/\r?\n/).filter(line => !line.startsWith('AUTH_PREVIEW_TEST_TOTP_SECRET=')).join('\n').replace(/\n*$/, '\n');
    localEnv += `AUTH_PREVIEW_TEST_TOTP_SECRET=${testTotpSecret}\n`;
    await writeFile(localPath, localEnv);
    await page.locator('#setup-code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Finish setup' }).click();
    await page.locator('#backup-codes').waitFor({ state: 'visible', timeout: 30000 });
    await page.locator('#backup-codes-saved').check();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
  } else {
    if (!testTotpSecret) throw new Error('Disposable MFA test secret is unavailable.');
    await page.locator('#code').fill(await createOTP(testTotpSecret).totp());
    await page.getByRole('button', { name: 'Verify and continue' }).click();
  }
  stage = 'consent page';
  const consentState = await Promise.race([
    page.getByRole('heading', { name: 'Allow sign in' }).waitFor({ timeout: 30000 }).then(() => 'consent').catch(() => null),
    page.getByText('Synthetic OIDC callback captured.').waitFor({ timeout: 30000 }).then(() => 'callback').catch(() => null),
  ]);
  if (consentState === 'consent') {
    await page.getByRole('heading', { name: 'Allow sign in' }).waitFor({ timeout: 30000 });
    await page.waitForFunction(() => document.querySelector('#consent-description')?.textContent !== 'Checking application details…', null, { timeout: 15000 });
    const consentDescription = await page.locator('#consent-description').innerText();
    const detailsVerified = !consentDescription.includes('We cannot verify this application');
    console.log(`OIDC preview: consent details ${detailsVerified ? 'verified' : 'denied'}.`);
    if (!detailsVerified) throw new Error('Consent details were not available.');
    stage = 'consent action';
    await page.getByRole('button', { name: 'Continue', exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    if (await page.getByRole('button', { name: 'Continue', exact: true }).isDisabled()) throw new Error('Consent action remained disabled.');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    stage = 'authorization callback';
    await page.getByText('Synthetic OIDC callback captured.').waitFor({ timeout: 30000 });
  } else if (consentState === 'callback' && callbackUrl) {
    console.log('OIDC preview: existing explicit consent reused for the synthetic account.');
  } else {
    throw new Error('Neither the consent page nor authorization callback appeared.');
  }
  stage = 'token exchange';
  if (!callbackUrl || callbackUrl.searchParams.get('state') !== transaction.state || !callbackUrl.searchParams.get('code')) throw new Error('Authorization callback binding failed.');
  const subject = await oidc.exchangeAuthorizationCode({ ...transaction, callbackUrl });
  if (subject.issuer !== config.OIDC_ISSUER || !subject.subject) throw new Error('Verified identity claims were incomplete.');
  console.log('Hosted Better Auth login, MFA, consent, PKCE and VMMS OIDC token exchange passed.');
} catch (error) {
  console.error(`Hosted VMMS OIDC preview check did not complete during ${stage}.`);
  if (page) {
    const currentUrl = new URL(page.url());
    const path = `${currentUrl.host}${currentUrl.pathname}`;
    const headings = (await page.getByRole('heading').allTextContents().catch(() => [])).map(value => value.trim()).filter(Boolean).slice(0, 5);
    console.error(`OIDC diag: browser path ${path}; callback captured ${Boolean(callbackUrl)}; query code ${currentUrl.searchParams.has('code')}; headings ${headings.join(' | ') || '(none)'}; provider HTTP ${providerResponse?.status() ?? 'none'}.`);
  }
  const safeCode = typeof error?.code === 'string' ? error.code : typeof error?.cause?.code === 'string' ? error.cause.code : '';
  const safeFrame = String(error?.stack || '').split('\n').slice(1, 3).map(line => line.trim().replace(/[?#].*$/, '')).join(' | ');
  const safeStatus = Number.isInteger(error?.status) ? `HTTP ${error.status}` : '';
  const safeMessage = String(error?.message || '').replace(/https?:\/\/[^\s)]+/g, value => {
    try { const url = new URL(value); return `${url.origin}${url.pathname}`; } catch { return '[url]'; }
  }).replace(/(?:client_secret|authorization|cookie|token)=?[^\s,;]*/gi, '[redacted]').slice(0, 240);
  const causes = [];
  for (let current = error?.cause, depth = 0; current && depth < 3; current = current.cause, depth++) {
    const message = String(current?.message || '').replace(/https?:\/\/[^\s)]+/g, value => {
      try { const url = new URL(value); return `${url.origin}${url.pathname}`; } catch { return '[url]'; }
    }).replace(/(?:client_secret|authorization|cookie|token)=?[^\s,;]*/gi, '[redacted]').slice(0, 160);
    causes.push(`${current?.name || 'Error'}${current?.code ? `:${current.code}` : ''}${message ? `:${message}` : ''}`);
  }
  if (safeCode || safeStatus || safeMessage || causes.length || safeFrame) console.error(`Hosted VMMS OIDC failure detail: ${safeCode} ${safeStatus} ${safeMessage}; causes ${causes.join(' <- ')} ${safeFrame}`.trim());
  process.exitCode = 1;
} finally {
  await browser.close();
}

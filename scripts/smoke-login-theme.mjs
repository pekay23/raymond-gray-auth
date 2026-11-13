import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const execFileAsync = promisify(execFile);
const baseUrl = 'http://localhost:8181';
const realm = 'raymond-gray-theme-preview';
const clientId = 'raymond-gray-auth-theme-preview';
const evidenceDirectory = new URL('../docs/verification/login-theme/', import.meta.url);
const results = {
  recordedAt: new Date().toISOString(),
  keycloak: '26.8.2',
  scope: 'Loopback-only, disposable Keycloak preview realm with no user accounts or credentials.',
  viewports: [
    { name: 'fold-cover', width: 280, height: 653 },
    { name: 'small-phone', width: 320, height: 568 },
    { name: 'fold-cover-tall', width: 344, height: 882 },
    { name: 'phone', width: 390, height: 844 },
    { name: 'compact-tablet', width: 540, height: 720 },
    { name: 'fold-inner', width: 712, height: 853 },
    { name: 'tablet', width: 768, height: 1024 },
    { name: 'large-tablet', width: 820, height: 1180 },
    { name: 'fold-landscape', width: 882, height: 344 },
    { name: 'desktop', width: 1024, height: 768 },
    { name: 'wide-desktop', width: 1440, height: 900 },
  ],
  checks: [],
  errors: [],
};

function check(name, details = {}) {
  results.checks.push({ name, result: 'VERIFIED', ...details });
  process.stdout.write(`VERIFIED: ${name}\n`);
}

async function runCompose(...args) {
  await execFileAsync('docker', ['compose', '--profile', 'theme-preview', ...args], {
    cwd: new URL('..', import.meta.url),
    windowsHide: true,
    maxBuffer: 1024 * 1024,
  });
}

function loginUrl() {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const url = new URL(`/realms/${realm}/protocol/openid-connect/auth`, baseUrl);
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', 'http://localhost:3000/callback');
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'openid');
  url.searchParams.set('state', randomBytes(32).toString('base64url'));
  url.searchParams.set('nonce', randomBytes(32).toString('base64url'));
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.href;
}

let browser;
let reportWritten = false;
let serviceStarted = false;

try {
  await mkdir(evidenceDirectory, { recursive: true });
  await runCompose('up', '-d', '--quiet-pull', 'keycloak-theme-preview');
  serviceStarted = true;

  let ready = false;
  for (let attempt = 0; attempt < 180; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/realms/${realm}/.well-known/openid-configuration`);
      if (response.ok) {
        const metadata = await response.json();
        assert.equal(metadata.issuer, `${baseUrl}/realms/${realm}`);
        ready = true;
        break;
      }
    } catch {
      // The disposable Keycloak preview may need its normal first-start warmup.
    }
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  assert(ready, 'The disposable Keycloak theme preview did not become ready.');
  check('Isolated Keycloak preview realm starts and publishes its OIDC issuer');

  browser = await chromium.launch({ headless: true, channel: process.env.VMMS_BROWSER_CHANNEL || 'msedge' });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  const failedResponses = [];
  const pageErrors = [];
  page.on('response', response => {
    if (response.status() >= 400 && new URL(response.url()).pathname.includes('/resources/')) {
      failedResponses.push({ status: response.status(), pathname: new URL(response.url()).pathname });
    }
  });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(loginUrl(), { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Sign in to your account' }).waitFor();
  await page.locator('#kc-form-login').waitFor();
  assert.match(await page.locator('#username').getAttribute('autocomplete') ?? '', /webauthn/,
    'The shared login page must preserve conditional passkey discovery.');
  const faviconHref = await page.locator('link[rel="icon"]').getAttribute('href');
  assert(faviconHref, 'The Keycloak page must include a favicon link.');
  const faviconUrl = new URL(faviconHref, baseUrl);
  assert.match(faviconUrl.pathname, /\/raymond-gray\/img\/favicon\.ico$/);
  const favicon = await page.request.get(faviconUrl.href);
  assert.equal(favicon.status(), 200);
  const headerAsset = await page.evaluate(() => getComputedStyle(document.querySelector('#kc-header-wrapper'), '::before').backgroundImage);
  assert.match(headerAsset, /white-384\.webp/);
  const cssResources = await page.locator('link[rel="stylesheet"]').evaluateAll(links => links.map(link => link.href));
  assert(cssResources.some(href => href.includes('raymond-gray.css')), 'The branded stylesheet is not linked.');
  const themeCss = await page.request.get(cssResources.find(href => href.includes('raymond-gray.css')));
  assert.equal(themeCss.status(), 200);
  check('The active theme preserves Keycloak login/password flows, conditional passkey discovery, logo and theme assets');

  for (const viewport of results.viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const geometry = await page.evaluate(() => {
      const bounds = element => {
        const rect = element.getBoundingClientRect();
        return { left: Math.round(rect.left), right: Math.round(rect.right), width: Math.round(rect.width), height: Math.round(rect.height) };
      };
      const main = document.querySelector('.pf-v5-c-login__main');
      const heading = document.querySelector('#kc-page-title');
      const form = document.querySelector('#kc-form-login');
      const controls = [...document.querySelectorAll('#kc-form-login input, #kc-form-login button, #kc-content-wrapper a')]
        .filter(element => element.getClientRects().length > 0)
        .map(element => ({
          tag: element.tagName,
          name: element.getAttribute('aria-label') || element.labels?.[0]?.textContent?.trim() || element.textContent?.trim() || element.getAttribute('name'),
          ...bounds(element),
        }));
      return {
        viewportWidth: innerWidth,
        pageWidth: document.documentElement.scrollWidth,
        main: main ? bounds(main) : null,
        heading: heading ? bounds(heading) : null,
        form: form ? bounds(form) : null,
        controls,
        logoImage: getComputedStyle(document.querySelector('#kc-header-wrapper'), '::before').backgroundImage,
        photoImage: getComputedStyle(document.body, '::before').backgroundImage,
      };
    });
    assert.equal(geometry.pageWidth, viewport.width, `${viewport.name}: page has horizontal overflow: ${JSON.stringify(geometry)}`);
    assert(geometry.main && geometry.main.left >= -1 && geometry.main.right <= viewport.width + 1,
      `${viewport.name}: sign-in panel is clipped: ${JSON.stringify(geometry.main)}`);
    assert(geometry.heading && geometry.heading.width > 0, `${viewport.name}: sign-in heading is missing.`);
    assert(geometry.form && geometry.form.width > 0, `${viewport.name}: sign-in form is missing.`);
    for (const control of geometry.controls) {
      assert(control.width > 0 && control.height > 0 && control.left >= -1 && control.right <= viewport.width + 1,
        `${viewport.name}: visible control is clipped: ${JSON.stringify(control)}`);
    }
    if (viewport.width < 640) assert.match(geometry.photoImage, /workshop-portrait-768\.webp|workshop-square-480\.webp/);
    else if (viewport.width < 1024) assert.match(geometry.photoImage, /workshop-square-768\.webp/);
    else assert.match(geometry.photoImage, /workshop-panorama-1024\.webp/);
    if ([280, 344, 712, 882, 1440].includes(viewport.width)) {
      await page.screenshot({ path: fileURLToPath(new URL(`${viewport.name}.png`, evidenceDirectory)), fullPage: true });
    }
  }
  check('Sign-in panel, form controls, logo and aspect-ratio image sources fit all 11 phone, foldable, tablet, desktop and landscape profiles');

  await page.setViewportSize({ width: 320, height: 568 });
  const unknownUsername = `preview-${randomBytes(12).toString('hex')}`;
  await page.locator('#username').fill(unknownUsername);
  await page.locator('#password').fill(randomBytes(32).toString('base64url'));
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('.pf-v5-c-alert, [id^="input-error-"]') !== null, null, { timeout: 10000 });
  assert.equal(await page.locator('#username').inputValue(), unknownUsername);
  const errorBrand = await page.evaluate(() => {
    const header = document.querySelector('#kc-header-wrapper');
    const logo = getComputedStyle(header, '::before');
    const rect = header?.getBoundingClientRect();
    return { image: logo.backgroundImage, width: logo.width, height: logo.height, headerVisible: Boolean(rect && rect.width > 0 && rect.height > 0) };
  });
  assert.match(errorBrand.image, /white-384\.webp/, `The brand logo disappeared on the sign-in error screen: ${JSON.stringify(errorBrand)}`);
  assert.equal(errorBrand.headerVisible, true, `The brand header is missing on the sign-in error screen: ${JSON.stringify(errorBrand)}`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: fileURLToPath(new URL('phone-error.png', evidenceDirectory)), fullPage: true });
  check('Server sign-in error remains visible, understandable and unclipped on a narrow screen');
  assert.deepEqual(failedResponses, [], `Theme assets or local identity routes failed: ${JSON.stringify(failedResponses)}`);
  assert.deepEqual(pageErrors, [], `Browser raised errors: ${JSON.stringify(pageErrors)}`);
  check('No theme resources fail and the sign-in page has no uncaught browser errors');

  await context.close();
  await writeFile(new URL('results.json', evidenceDirectory), `${JSON.stringify({ ...results, result: 'VERIFIED', browser: `Edge/Chromium ${browser.version()}`, finishedAt: new Date().toISOString() }, null, 2)}\n`);
  reportWritten = true;
} catch (error) {
  results.errors.push({ phase: 'theme-preview', message: error instanceof Error ? error.message : String(error) });
  throw error;
} finally {
  await browser?.close();
  if (serviceStarted) {
    await runCompose('stop', 'keycloak-theme-preview').catch(() => undefined);
    await runCompose('rm', '-f', 'keycloak-theme-preview').catch(() => undefined);
  }
  if (!reportWritten) {
    await mkdir(evidenceDirectory, { recursive: true });
    await writeFile(new URL('results.json', evidenceDirectory), `${JSON.stringify({ ...results, result: 'NOT VERIFIED', finishedAt: new Date().toISOString() }, null, 2)}\n`);
  }
}

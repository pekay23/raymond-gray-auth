import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { chromium } from 'playwright';

test('responsive identity shell and admin navigation', { timeout: 90000 }, async () => {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const file = path.startsWith('/assets/') ? `public${  path}` : path === '/admin' ? 'web/admin.html' : 'web/index.html';
    try {
      res.setHeader('content-type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : file.endsWith('.webp') ? 'image/webp' : 'text/html');
      res.end(await readFile(new URL(`../${  file}`, import.meta.url)));
    } catch { res.writeHead(404).end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${  server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ executablePath: process.env.RG_TEST_CHROME || (existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome') ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : undefined), headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/auth/**', async route => {
      const url = new URL(route.request().url());
      const path = url.pathname;
      const data = path.endsWith('/get-session') ? { user: { email: 'owner@example.test', twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date().toISOString() } }
        : path.endsWith('/eligibility') ? { eligible: true, canSuspend: true }
          : path.endsWith('/list-accounts') ? [{ providerId: 'google', id: 'synthetic' }]
            : path.endsWith('/capabilities') ? { providers: ['google'], passkeys: false, csrfToken: 'synthetic' }
              : path.endsWith('/clients') ? { clients: [{ clientId: 'synthetic-client', name: 'Synthetic app', applicationType: 'web', hasSecret: true, realmName: 'Synthetic', redirectUris: ['https://example.test/callback'], postLogoutRedirectUris: [] }] }
                : path.endsWith('/users/synthetic/subject') ? { subject: 'synthetic-subject', issuer: 'https://issuer.example.test' }
                  : path.endsWith('/users') ? { users: [{ id: 'synthetic', name: url.searchParams.has('cursor') ? 'Second user' : 'Synthetic user', email: 'user@example.test', emailVerified: true, memberships: [] }], nextCursor: url.searchParams.has('cursor') ? null : 's:20' }
                    : path.endsWith('/audit') ? { events: [{ createdAt: '2026-01-01T00:00:00Z', action: 'user.subject.read', actorEmail: 'owner@example.test', targetType: 'user', targetId: 'synthetic', purpose: 'Verification', outcome: 'success' }], nextOffset: url.searchParams.get('offset') === '0' ? 20 : null }
                      : path.endsWith('/clients/rotate') ? { clientSecret: 'synthetic-new-secret' }
                        : { realms: [], users: [], invitations: [], clients: [] };
      await route.fulfill({ json: data });
    });
    await page.goto(`${origin  }/sign-in`);
    await page.getByRole('button', { name: 'Continue with Google' }).waitFor();
    const signIn = await page.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
    const google = await page.getByRole('button', { name: 'Continue with Google' }).boundingBox();
    assert.ok(google.y - (signIn.y + signIn.height) >= 16, 'Sign-in methods need visible spacing');
    await page.getByRole('button', { name: 'Show', exact: true }).click();
    assert.equal(await page.locator('#password').getAttribute('type'), 'text');
    await page.goto(`${origin  }/account`);
    await page.getByRole('heading', { name: 'Overview' }).waitFor();
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('link', { name: 'Sign-in methods', exact: true }).click();
    await page.getByRole('heading', { name: 'Sign-in methods' }).waitFor();
    await page.goto(`${origin  }/admin`);
    await page.getByRole('heading', { name: 'Dashboard', exact: true }).waitFor();
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.locator('#rail').getByRole('link', { name: 'Accounts', exact: true }).click();
    await page.getByRole('heading', { name: 'Accounts', exact: true }).waitFor();
    await page.locator('#users').getByLabel('Sort by').selectOption('email');
    await page.locator('#users-pages').getByRole('button', { name: 'Next' }).click();
    await page.getByText('Second user').waitFor();
    await page.locator('#users-pages').getByRole('button', { name: 'Previous' }).click();
    await page.getByRole('button', { name: 'Copy OIDC subject for Synthetic user' }).waitFor();
    await page.getByRole('button', { name: 'Copy OIDC subject for Synthetic user' }).click();
    await page.getByLabel('Purpose of lookup').fill('Verify application identity');
    await page.getByRole('button', { name: 'Look up subject' }).click();
    await page.getByLabel('Subject and issuer').waitFor();
    assert.equal(await page.getByLabel('Subject and issuer').inputValue(), 'synthetic-subject\nhttps://issuer.example.test');
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('link', { name: 'Invite account' }).click();
    await page.getByRole('heading', { name: 'Invite new account' }).waitFor();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('link', { name: 'Audit log', exact: true }).click();
    await page.getByText('Verification', { exact: true }).waitFor();
    await page.locator('#audit-next').click();
    await page.getByText('Page 2', { exact: true }).waitFor();
    await page.locator('#audit-events').getByRole('button', { name: /Action/ }).click();
    await page.locator('#audit-events th[aria-sort="ascending"]').waitFor();
    await page.getByRole('columnheader', { name: /Action/ }).waitFor();
    assert.equal(await page.getByRole('columnheader', { name: /Action/ }).getAttribute('aria-sort'), 'ascending');
    await page.getByRole('link', { name: 'Applications', exact: true }).click();
    await page.getByRole('heading', { name: 'Applications', exact: true }).waitFor();
    await page.getByRole('link', { name: 'Synthetic app' }).click();
    await page.getByRole('heading', { name: 'Edit application' }).waitFor();
    assert.equal(await page.locator('#edit-name').inputValue(), 'Synthetic app');
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Rotate secret' }).click();
    await page.getByRole('button', { name: 'Show secret' }).click();
    assert.equal(await page.getByLabel('Temporary client secret').getAttribute('type'), 'text');
    await page.getByRole('button', { name: 'Hide secret' }).click();
    assert.equal(await page.getByLabel('Temporary client secret').getAttribute('type'), 'password');

    // A failed mutation must never be replayed after an ambiguous 403.
    let rotations = 0;
    await page.route('**/api/auth/managed/admin/clients/rotate', route => {
      rotations++;
      return route.fulfill({ status: 403, json: { error: 'Rotation unavailable' } });
    });
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Rotate secret' }).click();
    await page.getByText('Rotation unavailable', { exact: true }).waitFor();
    assert.equal(rotations, 1);

    let signOuts = 0;
    await page.route('**/api/auth/sign-out', route => {
      signOuts++;
      return route.fulfill({ status: signOuts === 1 ? 503 : 200, json: {} });
    });
    await page.locator('#profile summary').click();
    await page.locator('#signout').click();
    await page.getByText('Sign out failed', { exact: true }).waitFor();
    assert.equal(new URL(page.url()).pathname, '/admin');
    assert.equal(await page.locator('#signout').isEnabled(), true);
    await page.locator('#signout').click();
    await page.waitForURL(`${origin  }/sign-in`);
    assert.equal(signOuts, 2);

    await page.goto(`${origin  }/forgot-password`);
    assert.match(await page.title(), /password reset/i);
    await page.goto(`${origin  }/consent`);
    await page.getByText(/We cannot verify this application/).waitFor();
    assert.equal(await page.locator('#accept').isDisabled(), true);

    await page.setViewportSize({ width: 320, height: 640 });
    await page.route('**/api/auth/list-accounts', route => route.fulfill({ status: 503, json: {} }));
    await page.goto(`${origin  }/account#overview`);
    await page.getByText('Signed in as owner@example.test.').waitFor();
    await page.locator('[data-page=overview] a').first().click();
    await page.getByText('We could not load your linked accounts. Please try again.').waitFor();
    await page.locator('#rail a[href="#overview"]').evaluate(link => link.click());
    for (const selector of ['#menu', '#profile summary']) {
      assert.equal(await page.locator(selector).evaluate(el => el.offsetHeight <= 48), true);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
    assert.equal(await page.locator('[data-page=overview] a').first().evaluate(el => getComputedStyle(el).display), 'block');
    await page.locator('#profile summary').click();
    await page.locator('#sign-out').click();
    await page.waitForURL(`${origin  }/sign-in`);
    assert.equal(signOuts, 3);
    await page.route('**/api/auth/list-accounts', route => route.fulfill({ json: [{ providerId: 'credential' }] }));
    await page.route('**/api/auth/two-factor/generate-backup-codes', route => route.fulfill({ json: { backupCodes: ['synthetic-code'] } }));
    await page.goto(`${origin}/account#verification`);
    await page.getByLabel('Account password', { exact: true }).fill('synthetic-password');
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Generate new recovery codes' }).click();
    await page.getByText('synthetic-code', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'I have saved my codes' }).click();
    assert.equal(await page.getByText('synthetic-code', { exact: true }).count(), 0);
    assert.deepEqual(errors, []);
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
});

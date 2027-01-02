import { test, expect } from '@playwright/test';
import { createServer, type Server } from 'node:http';
import { readFile } from 'node:fs/promises';

let server: Server;
let origin: string;

test.beforeAll(async () => {
  server = createServer(async (request, response) => {
    const path = new URL(request.url || '/', 'http://127.0.0.1').pathname;
    let file: URL;
    if (['/sign-in', '/account', '/forgot-password'].includes(path)) {
      file = new URL('../web/index.html', import.meta.url);
    } else if (path === '/admin') {
      file = new URL('../web/admin.html', import.meta.url);
    } else if (/^\/assets\/[a-zA-Z0-9.-]+$/.test(path)) {
      const name = path.slice('/assets/'.length);
      const source = ['admin.js', 'sign-in.js', 'portal.js', 'auth-shell.css'].includes(name);
      file = new URL(source ? '../web/client/' + name : '../public/assets/' + name, import.meta.url);
    } else {
      response.writeHead(404).end();
      return;
    }
    try {
      const type = file.pathname.endsWith('.js') || file.pathname.endsWith('.mjs') ? 'text/javascript'
        : file.pathname.endsWith('.css') ? 'text/css'
          : file.pathname.endsWith('.png') ? 'image/png'
            : file.pathname.endsWith('.webp') ? 'image/webp' : 'text/html';
      response.setHeader('content-type', type);
      response.end(await readFile(file));
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Loopback server unavailable');
  origin = 'http://127.0.0.1:' + address.port;
});

test.afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
});

test.beforeEach(async ({ page }) => {
  await page.route('**/api/auth/**', async route => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    const data = path.endsWith('/get-session')
      ? { user: { email: 'owner@example.test', twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date().toISOString() } }
      : path.endsWith('/eligibility') ? { eligible: true, canSuspend: true }
        : path.endsWith('/list-accounts') ? [{ providerId: 'google', id: 'synthetic' }]
        : path.endsWith('/capabilities') ? { providers: ['google'], passkeys: false, csrfToken: 'synthetic' }
          : path.endsWith('/clients') ? { clients: [{ clientId: 'synthetic-client', name: 'Synthetic app', applicationType: 'web', hasSecret: true, realmName: 'Synthetic', redirectUris: ['https://example.test/callback'], postLogoutRedirectUris: [] }] }
            : path.endsWith('/users') ? { users: [{ id: 'synthetic', name: url.searchParams.has('cursor') ? 'Second user' : 'Synthetic user', email: 'user@example.test', emailVerified: true, memberships: [] }], nextCursor: url.searchParams.has('cursor') ? null : 's:20' }
              : path.endsWith('/audit') ? { events: [{ createdAt: '2026-01-01T00:00:00Z', action: 'user.subject.read', actorEmail: 'owner@example.test', targetType: 'user', targetId: 'synthetic', purpose: 'Verification', outcome: 'success' }], nextOffset: url.searchParams.get('offset') === '0' ? 20 : null }
                : path.endsWith('/recovery') ? { requests: [] }
                  : path.endsWith('/clients/rotate') ? { clientSecret: 'synthetic-new-secret' }
                  : { realms: [], users: [], invitations: [], clients: [] };
    await route.fulfill({ json: data });
  });
});

test('personal portal and administration navigation remain reachable', async ({ page }) => {
  await page.goto(origin + '/account');
  await expect(page.getByRole('heading', { name: 'Overview' })).toBeVisible();
  if (await page.getByRole('button', { name: 'Menu' }).isVisible()) {
    await page.getByRole('button', { name: 'Menu' }).click();
  }
  await page.getByRole('link', { name: 'Sign-in methods', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sign-in methods' })).toBeVisible();
  await page.goto(origin + '/admin');
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    await page.evaluate(() => window.innerWidth),
  );
});

test('accounts and audit pages paginate and sort', async ({ page }) => {
  await page.goto(origin + '/admin#accounts');
  await expect(page.getByRole('heading', { name: 'Accounts', exact: true })).toBeVisible();
  await expect(page.locator('#users').getByText('Synthetic user')).toBeVisible();
  const sort = page.locator('#users').getByLabel('Sort by');
  if (await sort.isVisible()) await sort.selectOption('email');
  else {
    await page.locator('#users').getByRole('button', { name: /Email/ }).click();
    await expect(page.locator('#users th[aria-sort="ascending"]')).toBeVisible();
  }
  await page.locator('#users-pages').getByRole('button', { name: 'Next' }).click();
  await expect(page.getByText('Second user')).toBeVisible();
  await page.locator('#users-pages').getByRole('button', { name: 'Previous' }).click();
  await expect(page.getByText('Synthetic user')).toBeVisible();
  await page.goto(origin + '/admin#audit');
  await expect(page.getByText('Verification', { exact: true })).toBeVisible();
  await page.locator('#audit-next').click();
  await expect(page.getByText('Page 2', { exact: true })).toBeVisible();
  const auditSort = page.locator('#audit-events').getByLabel('Sort by');
  if (await auditSort.isVisible()) {
    await auditSort.selectOption('action');
    await expect(auditSort).toHaveValue('action');
  } else {
    await page.locator('#audit-events').getByRole('button', { name: /Action/ }).click();
    await expect(page.locator('#audit-events th[aria-sort="ascending"]')).toBeVisible();
  }
});

test('application details mask a newly rotated secret', async ({ page }) => {
  await page.goto(origin + '/admin#applications');
  await page.getByRole('link', { name: 'Synthetic app' }).click();
  await expect(page.getByRole('heading', { name: 'Edit application' })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Rotate secret' }).click();
  await page.getByRole('button', { name: 'Show secret' }).click();
  await expect(page.getByLabel('Temporary client secret')).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide secret' }).click();
  await expect(page.getByLabel('Temporary client secret')).toHaveAttribute('type', 'password');
});

test('narrow portal navigation supports keyboard dismissal without overflow', async ({ page }) => {
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto(origin + '/admin');
    const menu = page.getByRole('button', { name: 'Menu' });
    await menu.click();
    await expect(menu).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await expect(menu).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('portal navigation fits tablet and desktop widths', async ({ page }) => {
  for (const width of [768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(origin + '/admin');
    await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
    if (width < 1024) {
      const menu = page.getByRole('button', { name: 'Menu' });
      await expect(menu).toBeVisible();
      await menu.click();
    }
    await expect(page.locator('#rail').getByRole('link', { name: 'Applications', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('client registration exposes an audit warning while keeping the new secret masked', async ({ page }, testInfo) => {
  await page.route('**/api/auth/managed/admin/realms*', route => route.fulfill({
    json: { realms: [{ id: 'synthetic-realm', name: 'Synthetic realm', slug: 'synthetic', status: 'active', memberCount: 0, clientCount: 0 }] },
  }));
  await page.route('**/api/auth/admin/oauth2/create-client', route => route.fulfill({
    status: 201,
    headers: { 'x-auth-audit-pending': 'true', 'x-auth-operation': 'synthetic-operation' },
    json: { client_id: 'synthetic-created', client_secret: 'synthetic-one-time-secret' },
  }));
  await page.goto(origin + '/admin#register');
  const form = page.locator('#new-client-form');
  await form.getByLabel('Application name').fill('Synthetic application');
  await form.getByLabel('Realm', { exact: true }).selectOption('synthetic-realm');
  await form.getByLabel('Exact redirect URIs').fill('https://app.example.test/callback');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#register-assign-btn').click();
  await expect(page.getByRole('heading', { name: 'Client registered and assigned' })).toBeVisible();
  await expect(page.locator('p[role=alert]')).toContainText('Audit review required');
  await expect(page.getByText('Audit review required', { exact: true })).toBeVisible();
  await expect(page.getByText('Client registered', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Temporary client secret')).toHaveAttribute('type', 'password');
  await page.screenshot({ path: testInfo.outputPath('audit-warning.png') });
});

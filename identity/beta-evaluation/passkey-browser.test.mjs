import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { sharedAssets } from './asset-manifest.mjs';
import { createManagedHandler } from './handler.mjs';
import { createEvaluationAuth } from './auth.mjs';

test('virtual authenticator registers, signs in, and removes a synthetic passkey', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55441 });
  let service, handler, browser, origin, socketStarted = false;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const path = new URL(incoming.url, origin).pathname;
      if (path === '/') { outgoing.setHeader('content-type', 'text/html'); outgoing.end('<!doctype html><title>Local passkey fixture</title>'); return; }
      if (['/sign-in', '/mfa', '/account'].includes(path) || sharedAssets.has(path)) {
        const [file, type] = sharedAssets.get(path) || ['web/index.html', 'text/html'];
        outgoing.setHeader('content-type', type);
        const source = path === '/assets/sign-in.js' ? 'web/client/sign-in.js' : file;
        outgoing.end(await readFile(new URL(source, import.meta.url))); return;
      }
      if (!path.startsWith('/api/auth/')) { outgoing.writeHead(404).end(); return; }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const response = await handler(new Request(new URL(incoming.url, origin), {
        method: incoming.method, headers: incoming.headers,
        ...(body.length ? { body } : {}),
      }));
      outgoing.statusCode = response.status;
      for (const [key, value] of response.headers) if (key !== 'set-cookie') outgoing.setHeader(key, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader('set-cookie', cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500).end(); }
  });
  try {
    await socket.start(); socketStarted = true;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://localhost:${server.address().port}`;
    service = createEvaluationAuth({
      IDENTITY_EVALUATION_ORIGIN: origin,
      IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55441/identity_evaluation',
    }, { includeOAuth: false, requireMfa: true });
    handler = createManagedHandler({ ...service, digestKey: 'synthetic' });
    const context = await service.auth.$context;
    await context.runMigrations();
    await db.exec('CREATE ROLE raymond_auth_managed_runtime');
    await db.exec(await readFile(new URL('./migrations/001_auth_step_up_attempts.sql', import.meta.url), 'utf8'));
    const user = await context.internalAdapter.createUser({ name: 'Synthetic', email: 'passkey@example.test', emailVerified: true });
    await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-passkey-password') });
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser = await chromium.launch({ executablePath: existsSync(macChrome) ? macChrome : undefined });
    const browserContext = await browser.newContext();
    const page = await browserContext.newPage();
    const cdp = await browserContext.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal',
      hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    await page.goto(origin);
    const login = await page.evaluate(async () => {
      const response = await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'passkey@example.test', password: 'synthetic-passkey-password' }) });
      return response.status;
    });
    assert.equal(login, 200);
    const enrollment = await page.evaluate(async () => {
      const response = await fetch('/api/auth/two-factor/enable', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'synthetic-passkey-password' }) });
      return { status: response.status, body: await response.json() };
    });
    assert.equal(enrollment.status, 200);
    const secret = new TextDecoder().decode(base32.decode(new URL(enrollment.body.totpURI).searchParams.get('secret')));
    const verification = await page.evaluate(async code => {
      const response = await fetch('/api/auth/two-factor/verify-totp', { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
      return response.status;
    }, await createOTP(secret).totp());
    assert.equal(verification, 200);
    const optionsResponse = page.waitForResponse(response => response.url().includes('/passkey/generate-register-options'));
    const registered = await page.evaluate(async () => {
      const client = (await import('/assets/passkey-client.mjs')).default;
      const result = await client.passkey.addPasskey({ name: 'Synthetic device' });
      return { ok: Boolean(result.data), error: result.error?.code };
    });
    assert.equal(registered.ok, true, registered.error);
    const credentials = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    assert.equal(credentials.credentials.length, 1);
    assert.equal(credentials.credentials[0].isResidentCredential, true);
    const options = await (await optionsResponse).json();
    assert.equal(options.authenticatorSelection.residentKey, 'required');
    assert.equal(options.authenticatorSelection.userVerification, 'required');
    const logout = () => page.evaluate(async () => {
      const response = await fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      return response.ok;
    });
    const sessionUser = () => page.evaluate(async () => (await (await fetch('/api/auth/get-session')).json())?.user?.id);
    assert.ok(await logout());
    assert.equal(await sessionUser(), undefined);
    await page.goto(`${origin}/sign-in`);
    const button = page.locator('#passkey-sign-in');
    // Simulate dismissing the browser prompt once, then retry with WebAuthn.
    await page.evaluate(() => {
      const credentials = navigator.credentials;
      const get = credentials.get.bind(credentials);
      credentials.get = async options => {
        if (!options.publicKey) return get(options);
        delete credentials.get;
        throw new DOMException('Cancelled', 'NotAllowedError');
      };
    });
    await button.click();
    await page.locator('#message').waitFor({ timeout: 5000 });
    assert.equal(await sessionUser(), undefined);
    assert.ok(await button.isEnabled());
    assert.ok(await page.locator('#login').isVisible());
    await button.click();
    await page.locator('#verify').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await sessionUser(), user.id);
    // Passkey sign-in alone does not grant fresh TOTP assurance.
    assert.equal(await page.evaluate(async () => (await fetch('/api/auth/passkey/list-user-passkeys')).status), 403);
    await page.locator('#code').fill(await createOTP(secret).totp());
    await page.locator('#verify button[type=submit]').click();
    await page.waitForURL(url => url.pathname === '/account');
    assert.equal(await sessionUser(), user.id);
    assert.ok(await logout());
    const passwordChallenge = await page.evaluate(async () => {
      const response = await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'passkey@example.test', password: 'synthetic-passkey-password' }) });
      return (await response.json()).twoFactorRedirect;
    });
    assert.equal(passwordChallenge, true);
    assert.equal(await sessionUser(), undefined);
    assert.ok(await page.evaluate(async code => (await fetch('/api/auth/two-factor/verify-totp', { method: 'POST',
      headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).ok, await createOTP(secret).totp()));
    const removed = await page.evaluate(async () => {
      const client = (await import('/assets/passkey-client.mjs')).default;
      const list = await client.passkey.listUserPasskeys();
      const result = await client.passkey.deletePasskey({ id: list.data[0].id });
      return !result.error;
    });
    assert.equal(removed, true);
    const remaining = await page.evaluate(async () => {
      const client = (await import('/assets/passkey-client.mjs')).default;
      return (await client.passkey.listUserPasskeys()).data.length;
    });
    assert.equal(remaining, 0);
    assert.ok(await logout());
    await page.goto(`${origin}/sign-in`);
    await button.click();
    await page.locator('#message').waitFor({ timeout: 5000 });
    assert.equal(await sessionUser(), undefined);
    assert.ok(await button.isEnabled());
    assert.ok(await page.locator('#login').isVisible());
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (service) await service.close();
    if (socketStarted) await socket.stop();
    await db.close();
  }
});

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
import { createEvaluationAuth } from './auth.mjs';

test('virtual authenticator registers, signs in, and removes a synthetic passkey', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55441 });
  let service, browser, origin, socketStarted = false;
  const server = createServer(async (incoming, outgoing) => {
    try {
      const path = new URL(incoming.url, origin).pathname;
      if (path === '/') { outgoing.setHeader('content-type', 'text/html'); outgoing.end('<!doctype html><title>Local passkey fixture</title>'); return; }
      if (path === '/assets/passkey-client.mjs') {
        outgoing.setHeader('content-type', 'text/javascript');
        outgoing.end(await readFile(new URL('./public/assets/passkey-client.mjs', import.meta.url))); return;
      }
      if (!path.startsWith('/api/auth/')) { outgoing.writeHead(404).end(); return; }
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const response = await service.auth.handler(new Request(new URL(incoming.url, origin), {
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
    }, { includeOAuth: false });
    const context = await service.auth.$context;
    await context.runMigrations();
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
    const registered = await page.evaluate(async () => {
      const client = (await import('/assets/passkey-client.mjs')).default;
      const result = await client.passkey.addPasskey({ name: 'Synthetic device' });
      return { ok: Boolean(result.data), error: result.error?.code };
    });
    assert.equal(registered.ok, true, registered.error);
    const credentials = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
    assert.equal(credentials.credentials.length, 1);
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
    await page.evaluate(() => fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    const signedIn = await page.evaluate(async () => {
      const client = (await import('/assets/passkey-client.mjs')).default;
      const result = await client.signIn.passkey({ autoFill: false });
      return Boolean(result.data);
    });
    assert.equal(signedIn, true);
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
    await page.evaluate(() => fetch('/api/auth/sign-out', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }));
    const fallback = await page.evaluate(async () => {
      const response = await fetch('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'passkey@example.test', password: 'synthetic-passkey-password' }) });
      return response.status;
    });
    assert.equal(fallback, 200);
    await cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId });
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (service) await service.close();
    if (socketStarted) await socket.stop();
    await db.close();
  }
});

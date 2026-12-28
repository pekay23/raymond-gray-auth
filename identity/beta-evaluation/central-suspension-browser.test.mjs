import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { sharedAssets } from './asset-manifest.mjs';

test('administrators suspend, reinstate and independently review synthetic recovery in the UI', { timeout: 120000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55466 });
  let service, handler, browser, origin, started = false;
  const server = createServer(async (incoming, outgoing) => {
    try {
      if (!origin || incoming.headers.host !== new URL(origin).host) return outgoing.writeHead(400).end();
      const url = new URL(incoming.url, origin);
      const page = { '/admin': 'web/admin.html', '/sign-in': 'web/index.html' }[url.pathname];
      if (incoming.method === 'GET' && page) {
        outgoing.setHeader('content-type', 'text/html; charset=utf-8');
        return outgoing.end(await readFile(new URL(page, import.meta.url)));
      }
      if (incoming.method === 'GET' && sharedAssets.has(url.pathname)) {
        const [path, type] = sharedAssets.get(url.pathname);
        const source = ['admin.js', 'sign-in.js', 'portal.js', 'auth-shell.css'].includes(path.split('/').at(-1))
          ? `web/client/${path.split('/').at(-1)}` : path;
        outgoing.setHeader('content-type', type);
        return outgoing.end(await readFile(new URL(source, import.meta.url)));
      }
      if (!url.pathname.startsWith('/api/auth/')) return outgoing.writeHead(404).end();
      const chunks = [];
      for await (const chunk of incoming) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const response = await handler(new Request(url, { method: incoming.method, headers: incoming.headers, ...(body.length ? { body } : {}) }));
      outgoing.statusCode = response.status;
      for (const [key, value] of response.headers) if (key !== 'set-cookie') outgoing.setHeader(key, value);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) outgoing.setHeader('set-cookie', cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    } catch { outgoing.writeHead(500).end(); }
  });
  try {
    await db.exec('create role raymond_auth_managed_runtime');
    for (const file of ['000_better_auth_schema.sql', '001_auth_step_up_attempts.sql', '002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql', '004_client_operations.sql', '005_oauth_provider_fields.sql', '006_central_identity_suspension.sql']) {
      await db.exec(await readFile(new URL(`./migrations/${file}`, import.meta.url), 'utf8'));
    }
    await socket.start(); started = true;
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    origin = `http://localhost:${server.address().port}`;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN: origin, IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55466/identity_evaluation' }, { requireMfa: true, includeOAuth: false });
    const context = await service.auth.$context;
    const create = async email => {
      const user = await context.internalAdapter.createUser({ name: email.split('@')[0], email, emailVerified: true });
      await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-test-password') });
      return user;
    };
    const owner = await create('owner@example.test');
    const target = await create('target@example.test');
    const reviewer = await create('reviewer@example.test');
    await db.query('insert into "managedIdentityAdmin" ("userId","createdBy") values ($1,$2)', [reviewer.id, owner.id]);
    handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin, ownerEmail: owner.email });
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser = await chromium.launch({ executablePath: existsSync(macChrome) ? macChrome : undefined });
    const page = await browser.newPage();
    await page.goto(`${origin}/sign-in`);
    const post = (path, body, tab = page) => tab.evaluate(async ({ path, body }) => {
      const r = await fetch(`/api/auth/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json().catch(() => null) };
    }, { path, body });
    const login = () => post('sign-in/email', { email: owner.email, password: 'synthetic-test-password' });
    assert.equal((await login()).status, 200);
    const enrollment = await post('two-factor/enable', { password: 'synthetic-test-password' });
    assert.equal(enrollment.status, 200);
    const secret = new TextDecoder().decode(base32.decode(new URL(enrollment.body.totpURI).searchParams.get('secret')));
    const code = (await service.auth.api.generateTOTP({ body: { secret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code })).status, 200);
    await post('sign-out', {});
    assert.equal((await login()).body.twoFactorRedirect, true);
    assert.equal((await post('two-factor/verify-totp', { code })).status, 200);
    await page.goto(`${origin}/admin#accounts`);
    const row = page.locator('#users tr').filter({ hasText: target.email });
    await row.getByRole('button', { name: 'Suspend identity' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await row.getByText('Suspended', { exact: true }).waitFor();
    assert.equal((await db.query('select banned from "user" where id=$1', [target.id])).rows[0].banned, true);
    await row.getByRole('button', { name: 'Reinstate identity' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await row.getByRole('button', { name: 'Suspend identity' }).waitFor();
    assert.equal((await db.query('select banned from "user" where id=$1', [target.id])).rows[0].banned, false);
    await row.getByRole('button', { name: 'Request factor recovery' }).click();
    const requestDialog = page.getByRole('dialog');
    await requestDialog.getByRole('textbox').fill('CASE-1234');
    await requestDialog.getByRole('checkbox').check();
    await requestDialog.getByRole('button', { name: 'Confirm' }).click();
    await page.getByText('Pending factor recovery').waitFor();
    const second = await browser.newPage();
    await second.goto(`${origin}/sign-in`);
    const reviewerLogin = () => post('sign-in/email', { email: reviewer.email, password: 'synthetic-test-password' }, second);
    assert.equal((await reviewerLogin()).status, 200);
    const reviewerEnrollment = await post('two-factor/enable', { password: 'synthetic-test-password' }, second);
    assert.equal(reviewerEnrollment.status, 200);
    const reviewerSecret = new TextDecoder().decode(base32.decode(new URL(reviewerEnrollment.body.totpURI).searchParams.get('secret')));
    const reviewerCode = (await service.auth.api.generateTOTP({ body: { secret: reviewerSecret } })).code;
    assert.equal((await post('two-factor/verify-totp', { code: reviewerCode }, second)).status, 200);
    await post('sign-out', {}, second);
    assert.equal((await reviewerLogin()).body.twoFactorRedirect, true);
    assert.equal((await post('two-factor/verify-totp', { code: reviewerCode }, second)).status, 200);
    await second.goto(`${origin}/admin#accounts`);
    await second.getByRole('button', { name: 'Review recovery' }).click();
    const approvalDialog = second.getByRole('dialog');
    await approvalDialog.getByRole('checkbox').check();
    await approvalDialog.getByRole('button', { name: 'Confirm' }).click();
    await second.getByText('Pending factor recovery').waitFor({ state: 'detached' });
    assert.equal((await db.query('select banned from "user" where id=$1', [target.id])).rows[0].banned, true);
  } finally {
    if (browser) await browser.close();
    await new Promise(resolve => server.close(resolve));
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

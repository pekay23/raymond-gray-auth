import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { chromium } from 'playwright';
import { PGlite } from '../../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { EmployeeStagingInvitations, createEmployeeStagingApp } from '../src/employee-staging.mjs';

async function availableLoopbackPort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

test('synthetic invitation confirmation works in a browser and rejects replay', { timeout: 60000 }, async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../employee-staging.sql', import.meta.url), 'utf8'));
  const pool = { async connect() { return {
    async query(sql, params) { const r = await db.query(sql, params); return { ...r, rowCount: r.rows.length }; },
    release() {},
  }; } };
  let origin, session, invitations, message, browser, app;
  try {
    // Retry only a bind race after releasing the OS-selected port.
    for (let attempt = 0; attempt < 5; attempt++) {
      const port = await availableLoopbackPort();
      origin = `http://127.0.0.1:${port}`;
      const issuer = `${origin}/api/auth`;
      session = { issuer, subject: 'synthetic-subject', email: 'head@example.test', emailVerified: true };
      invitations = new EmployeeStagingInvitations({ pool, issuer, deliver: async value => { message = value; } });
      app = await createEmployeeStagingApp({ invitations, origin, verifyService: async () => ({ subject: 'synthetic-worker' }),
        getVerifiedSession: async request => (request.headers.cookie || '').split(';').some(value => value.trim() === 'session=synthetic') ? session : null });
      try { await app.listen({ host: '127.0.0.1', port }); break; }
      catch (error) {
        await app.close(); app = undefined;
        if (error.code !== 'EADDRINUSE' || attempt === 4) throw error;
      }
    }
    const id = randomUUID();
    await invitations.create({ operationId: id, email: session.email, displayName: 'Synthetic Head' }, 'synthetic-worker');
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser = await chromium.launch({ executablePath: existsSync(chrome) ? chrome : undefined });
    const context = await browser.newContext();
    await context.addCookies([{ name: 'session', value: 'synthetic', url: origin, httpOnly: true, sameSite: 'Lax' }]);
    const page = await context.newPage();
    const url = `${origin  }/employee-invitations/${  id}`;
    await page.goto(`${url  }#token=${  message.token}`);
    assert.equal(page.url(), url);
    const started = await page.evaluate(async token => {
      const response = await fetch(`${location.pathname  }/start`, { method: 'POST',
        headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
      return response.status;
    }, message.token);
    assert.equal(started, 200);
    await page.reload();
    await page.getByRole('checkbox').check();
    await page.getByRole('button', { name: 'Accept invitation' }).click();
    await page.getByRole('status').getByText('Invitation accepted. Return to VMMS to continue.').waitFor();
    assert.equal((await invitations.status(id, 'synthetic-worker')).state, 'enrolled');
    assert.equal((await context.cookies()).some(cookie => cookie.name === '__Host-rg-employee-invite'), false);
    const replay = await context.request.post(`${url  }/claim`, { headers: { origin }, data: { token: message.token, consent: true } });
    assert.equal(replay.status(), 403);
    const noConsent = await context.request.post(`${url  }/claim`, { headers: { origin }, data: { token: message.token } });
    assert.equal(noConsent.status(), 403);
  } finally {
    await browser?.close();
    await app?.close();
    await db.close();
  }
});

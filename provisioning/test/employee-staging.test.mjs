import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '../../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { EmployeeStagingInvitations, createEmployeeStagingApp } from '../src/employee-staging.mjs';

test('isolated employee invitation lifecycle and service boundary', async () => {
  const database = new PGlite();
  await database.exec(await readFile(new URL('../employee-staging.sql', import.meta.url), 'utf8'));
  const pool = { async connect() { return {
    async query(sql, params) { const r = await database.query(sql, params); return { ...r, rowCount: r.rows.length }; },
    release() {},
  }; } };
  const messages = [];
  let now = new Date('2026-12-31T00:00:00Z');
  const invitations = new EmployeeStagingInvitations({
    pool, issuer: 'https://auth.example.test/api/auth', now: () => now,
    deliver: async message => { messages.push(message); },
  });
  const session = { issuer: 'https://auth.example.test/api/auth', subject: 'synthetic-subject',
    email: 'head@example.test', emailVerified: true };
  const app = await createEmployeeStagingApp({
    invitations, origin: 'https://auth.example.test',
    verifyService: async header => { if (header !== 'Bearer synthetic') throw Error(); return { subject: 'vmms-worker' }; },
    getVerifiedSession: async request => request.headers.cookie === 'synthetic-session' ? session : null,
  });
  const id = randomUUID();
  const body = { operationId: id, email: session.email, displayName: 'Synthetic Head' };
  const base = '/internal/v1/vmms/invitations';
  const headers = { authorization: 'Bearer synthetic', 'idempotency-key': id };
  const post = (url, payload, h = headers) => app.inject({ method: 'POST', url, payload, headers: h });
  try {
    assert.equal((await post(base, body, {})).statusCode, 401);
    assert.equal((await post(base, { ...body, role: 'head' })).statusCode, 400);
    const created = await post(base, body);
    assert.equal(created.statusCode, 202);
    assert.equal(created.json().state, 'invitation_sent');
    assert.equal(created.json().identity, undefined);
    assert.equal(messages.length, 1);
    assert.equal((await post(base, body)).statusCode, 202);
    assert.equal(messages.length, 1);
    assert.equal((await post(base, { ...body, displayName: 'Changed' })).statusCode, 409);
    const resend = `${base  }/${  id  }/resend`;
    const actionHeaders = { ...headers, 'idempotency-key': randomUUID() };
    assert.equal((await post(resend, {}, actionHeaders)).json().resendCount, 1);
    assert.equal((await post(resend, {}, actionHeaders)).statusCode, 200);
    assert.equal(messages.length, 2);
    assert.equal((await post(resend, {}, { ...headers, 'idempotency-key': randomUUID() })).statusCode, 409);
    const claim = `/employee-invitations/${  id  }/claim`;
    const browserHeaders = { origin: 'https://auth.example.test', cookie: 'synthetic-session' };
    assert.equal((await post(claim, { consent: true, token: messages[0].token }, browserHeaders)).statusCode, 403);
    assert.equal((await post(claim, { consent: true, token: messages[1].token }, { ...browserHeaders, cookie: '' })).statusCode, 403);
    assert.equal((await post(claim, { consent: true, token: messages[1].token }, browserHeaders)).statusCode, 200);
    assert.equal((await post(claim, { consent: true, token: messages[1].token }, browserHeaders)).statusCode, 403);
    const status = await app.inject({ url: `${base  }/${  id}`, headers });
    assert.deepEqual(status.json().identity, { issuer: session.issuer, subject: session.subject });
    const id2 = randomUUID();
    await post(base, { ...body, operationId: id2, email: 'cancel@example.test' }, { ...headers, 'idempotency-key': id2 });
    assert.equal((await post(`${base  }/${  id2  }/cancel`, {}, { ...headers, 'idempotency-key': randomUUID() })).json().state, 'cancelled');
    const id3 = randomUUID();
    await post(base, { ...body, operationId: id3, email: 'expire@example.test' }, { ...headers, 'idempotency-key': id3 });
    now = new Date(now.getTime() + 86400001);
    const expired = await app.inject({ url: `${base  }/${  id3}`, headers });
    assert.equal(expired.json().state, 'expired');
  } finally { await app.close(); await database.close(); }
});

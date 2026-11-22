import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.mjs';

const operationId = 'be62e65f-5149-4ce5-a196-7c4d99ce22df';

function fixture() {
  const calls = [];
  const operation = { operationId, state: 'queued', expiresAt: new Date('2026-11-16T00:00:00.000Z'), resendCount: 0 };
  const repository = {
    pool: { async query() { return { rowCount: 1 }; } },
    async create(request, digest, subject) { calls.push(['create', request, digest, subject]); return { operation, replay: false, conflict: false }; },
    async get() { return operation; },
    async audit(...args) { calls.push(['audit', ...args]); },
    async requestResend() { return { kind: 'not_allowed' }; },
  };
  const app = createApp({
    repository,
    tokenVerifier: { async verify(header) { if (header !== 'Bearer valid') throw new Error('no'); return { subject: 'synthetic-caller' }; } },
    worker: { async runOnce() { calls.push(['worker']); } },
    issuer: 'http://127.0.0.1:18188/realms/provisioning-stage',
  });
  return { app, calls, operation };
}

test('requires service authentication and a matching idempotency key', { timeout: 30000 }, async (t) => {
  const { app, calls } = fixture();
  t.after(() => app.close());
  const body = { operationId, email: 'person@workshop.test', displayName: 'Test Person' };
  const unauthorized = await app.inject({ method: 'POST', url: '/internal/v1/vmms/invitations', payload: body, headers: { 'idempotency-key': operationId } });
  assert.equal(unauthorized.statusCode, 401);
  const mismatch = await app.inject({ method: 'POST', url: '/internal/v1/vmms/invitations', payload: body, headers: { authorization: 'Bearer valid', 'idempotency-key': 'different' } });
  assert.equal(mismatch.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('returns the issuer and subject only for a completed enrollment', async (t) => {
  const { app, operation } = fixture();
  t.after(() => app.close());
  const pending = await app.inject({ method: 'GET', url: `/internal/v1/vmms/invitations/${operationId}`, headers: { authorization: 'Bearer valid' } });
  assert.equal('identity' in pending.json(), false);
  operation.state = 'enrolled';
  operation.keycloakUserId = 'synthetic-subject';
  const enrolled = await app.inject({ method: 'GET', url: `/internal/v1/vmms/invitations/${operationId}`, headers: { authorization: 'Bearer valid' } });
  assert.deepEqual(enrolled.json().identity, { issuer: 'http://127.0.0.1:18188/realms/provisioning-stage', subject: 'synthetic-subject' });
  assert.equal(JSON.stringify(enrolled.json()).includes('email'), false);
});

test('rejects extra business authority fields and returns an allowlisted status', async (t) => {
  const { app, calls } = fixture();
  t.after(() => app.close());
  const invalid = await app.inject({ method: 'POST', url: '/internal/v1/vmms/invitations', payload: { operationId, email: 'person@workshop.test', displayName: 'Test Person', siteId: 'site-1' }, headers: { authorization: 'Bearer valid', 'idempotency-key': operationId } });
  assert.equal(invalid.statusCode, 400);
  const response = await app.inject({ method: 'POST', url: '/internal/v1/vmms/invitations', payload: { operationId, email: 'person@workshop.test', displayName: 'Test Person' }, headers: { authorization: 'Bearer valid', 'idempotency-key': operationId } });
  assert.equal(response.statusCode, 202);
  assert.deepEqual(Object.keys(response.json()).sort(), ['expiresAt', 'operationId', 'resendCount', 'state']);
  assert.equal(calls.some(([name]) => name === 'worker'), false, 'HTTP request must enqueue without waiting on Keycloak/email');
});

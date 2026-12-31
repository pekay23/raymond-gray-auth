import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '../../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { EmployeeStagingInvitations } from '../src/employee-core.mjs';
import { createSyntheticDelivery } from '../src/employee-synthetic-delivery.mjs';
import { createEmployeePilot, createEmployeePilotPool, pilotOrigin, pilotAudience } from '../src/employee-worker-pilot.mjs';
import { createCloudflareWorker } from '../../identity/beta-evaluation/cloudflare-worker.mjs';

test('preview Worker enforces scope and durably delivers only synthetic invitations', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../employee-pilot.sql', import.meta.url), 'utf8'));
  const pool = { async connect() { return {
    async query(sql, params) { const result = await db.query(sql, params); return { ...result, rowCount: result.rows.length }; },
    release() {},
  }; } };
  const { privateKey, publicKey } = await generateKeyPair('EdDSA');
  const jwk = { ...await exportJWK(publicKey), kid: 'synthetic', alg: 'EdDSA' };
  const clientId = 'synthetic-vmms-worker', staffId = 'synthetic-staff-client';
  const issuer = `${pilotOrigin}/api/auth`;
  const token = async (overrides = {}) => new SignJWT({
    client_id: clientId, scope: 'employee.invitations', ...overrides,
  }).setProtectedHeader({ alg: 'EdDSA', kid: 'synthetic', typ: 'at+jwt' }).setIssuer(issuer)
    .setAudience(pilotAudience).setSubject(clientId).setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const service = {
    auth: {
      handler: async () => Response.json({ keys: [jwk] }),
      api: { getSession: async ({ headers }) => headers.get('cookie') === 'session=synthetic' ? {
        user: { id: 'synthetic-user', email: 'head@example.test', emailVerified: true, twoFactorEnabled: true },
        session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() },
      } : null },
    },
    pool: { async query(sql, params) {
      if (sql.includes('"grantTypes"')) return { rows: [{ grantTypes: ['client_credentials'],
        clientCredentialsScopes: ['employee.invitations'], tokenEndpointAuthMethod: 'client_secret_post', disabled: false }] };
      if (sql.includes('"subjectType"')) return { rows: [{ subjectType: 'public', disabled: false }] };
      if (sql.includes('from account')) return { rowCount: params[0] === 'synthetic-user' ? 1 : 0 };
      throw Error('unexpected query');
    } },
    close: async () => {},
  };
  const env = { RG_AUTH_MODE: 'preview', AUTH_CLOUDFLARE_PREVIEW_ORIGIN: pilotOrigin,
    STAGING_ACCESS_TOKEN: 'synthetic-stage-gate', AUTH_EMPLOYEE_PILOT_ENABLED: 'true',
    AUTH_EMPLOYEE_PILOT_CLIENT_ID: clientId, AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID: staffId,
    AUTH_PREVIEW_DIGEST_KEY: 'synthetic-digest-key-material-012345678901234567890123456789',
    ASSETS: { fetch: async () => new Response('synthetic asset') } };
  const worker = createCloudflareWorker({ createService: () => service,
    createPilotPool: () => ({ pool, verifyScope: async () => {}, close: async () => {} }), createPilot: createEmployeePilot });
  const base = '/internal/v1/vmms/invitations';
  const call = async (path, { method = 'GET', data, bearer, key, cookie, origin, gate = true } = {}) => {
    const headers = new Headers();
    if (gate) headers.set('x-rg-staging-token', env.STAGING_ACCESS_TOKEN);
    if (bearer) headers.set('authorization', `Bearer ${bearer}`);
    if (key) headers.set('idempotency-key', key);
    if (cookie) headers.set('cookie', cookie);
    if (origin) headers.set('origin', origin);
    if (data) headers.set('content-type', 'application/json');
    return worker.fetch(new Request(`${pilotOrigin}${path}`, { method, headers, ...(data ? { body: JSON.stringify(data) } : {}) }), env);
  };
  try {
    assert.throws(() => createEmployeePilotPool({ ...env, RG_AUTH_MODE: 'production' }, pilotOrigin));
    assert.throws(() => createEmployeePilotPool({ ...env, AUTH_EMPLOYEE_PILOT_ENABLED: '' }, pilotOrigin));
    const id = randomUUID(), input = { operationId: id, email: 'head@example.test', displayName: 'Synthetic Head' };
    const bearer = await token();
    assert.equal((await call(base, { method: 'POST', data: input, key: id, bearer, gate: false })).status, 404);
    assert.equal((await call(base, { method: 'POST', data: input, key: id, bearer: await token({ scope: 'admin' }) })).status, 401);
    const created = await call(base, { method: 'POST', data: input, key: id, bearer });
    assert.equal(created.status, 202);
    assert.equal((await created.json()).state, 'invitation_sent');
    assert.equal((await call(base, { method: 'POST', data: input, key: id, bearer })).status, 202);
    const inbox = await (await call(`${base}/${id}/synthetic-inbox`, { bearer })).json();
    assert.equal(inbox.email, input.email);
    const stored = (await db.query('select ciphertext,iv,state from employee_synthetic_delivery')).rows;
    assert.equal(stored.length, 1);
    assert.equal(stored[0].state, 'delivered');
    assert.equal(JSON.stringify(stored).includes(inbox.token), false);
    assert.equal((await call(`/employee-invitations/${id}/claim`, { method: 'POST', origin: 'https://other.test',
      data: { token: inbox.token, consent: true }, cookie: 'session=synthetic' })).status, 403);
    assert.equal((await call(`/employee-invitations/${id}/claim`, { method: 'POST', origin: pilotOrigin,
      data: { token: inbox.token, consent: true }, cookie: 'session=synthetic' })).status, 200);
    assert.equal((await call(`/employee-invitations/${id}/claim`, { method: 'POST', origin: pilotOrigin,
      data: { token: inbox.token, consent: true }, cookie: 'session=synthetic' })).status, 403);
    const status = await (await call(`${base}/${id}`, { bearer })).json();
    assert.deepEqual(status.identity, { issuer, subject: 'synthetic-user' });
    const id2 = randomUUID();
    await call(base, { method: 'POST', data: { ...input, operationId: id2, email: 'cancel@example.test' }, key: id2, bearer });
    assert.equal((await (await call(`${base}/${id2}/resend`, { method: 'POST', key: randomUUID(), bearer })).json()).resendCount, 1);
    assert.equal((await (await call(`${base}/${id2}/cancel`, { method: 'POST', key: randomUUID(), bearer })).json()).state, 'cancelled');
    assert.equal((await call(`${base}/${id2}/synthetic-inbox`, { bearer })).status, 404);
  } finally { await db.close(); }
});

test('queued delivery survives a dispatcher restart and is voided on cancellation', async () => {
  const db = new PGlite();
  await db.exec(await readFile(new URL('../employee-pilot.sql', import.meta.url), 'utf8'));
  const pool = { async connect() { return {
    async query(sql, params) { const result = await db.query(sql, params); return { ...result, rowCount: result.rows.length }; },
    release() {},
  }; } };
  const keyMaterial = 'synthetic-digest-key-material-012345678901234567890123456789';
  let delivery;
  const invitations = new EmployeeStagingInvitations({ pool, issuer: 'https://auth.example.test/api/auth',
    enqueueDelivery: (connection, message) => delivery.enqueue(connection, message) });
  try {
    delivery = await createSyntheticDelivery({ keyMaterial, pool, invitations });
    const id = randomUUID();
    assert.equal((await invitations.create({ operationId: id, email: 'head@example.test', displayName: 'Synthetic' }, 'worker')).state, 'queued');
    delivery = await createSyntheticDelivery({ keyMaterial, pool, invitations });
    await delivery.drain(id, 'worker');
    assert.ok((await delivery.inbox(id)).token);
    await invitations.action(id, 'resend', randomUUID(), 'worker');
    await invitations.action(id, 'cancel', randomUUID(), 'worker');
    await delivery.drain(id, 'worker');
    assert.equal(await delivery.inbox(id), null);
    assert.equal((await db.query('select count(*)::int as n from employee_synthetic_delivery where state=\'void\'')).rows[0].n, 1);
  } finally { await db.close(); }
});

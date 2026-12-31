import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { betterAuth } from 'better-auth';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import pg from 'pg';
import { EmployeeStagingInvitations, employeeGoogleSignupBefore, createEmployeeStagingApp } from '../../provisioning/src/employee-staging.mjs';

test('invited Google signup uses verified provider callback and rejects uninvited identities', { timeout: 60000 }, async () => {
  const db = await PGlite.create();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55471 });
  const pool = new pg.Pool({ connectionString: 'postgresql://synthetic:synthetic@127.0.0.1:55471/identity_evaluation', max: 1 });
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const jwk = { ...await exportJWK(publicKey), kid: 'synthetic-google', alg: 'RS256', use: 'sig' };
  let nonce, email = 'head@example.test', app;
  const provider = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/jwks') return response.end(JSON.stringify({ keys: [jwk] }));
    if (request.url !== '/token') return response.writeHead(404).end();
    const idToken = await new SignJWT({ email, email_verified: true, name: 'Synthetic Head', nonce })
      .setProtectedHeader({ alg: 'RS256', kid: 'synthetic-google' }).setIssuer('https://accounts.google.com')
      .setAudience('synthetic-google-client').setSubject(email).setIssuedAt().setExpirationTime('5m').sign(privateKey);
    response.end(JSON.stringify({ access_token: 'synthetic-access', token_type: 'Bearer', id_token: idToken, expires_in: 300 }));
  });
  try {
    await socket.start();
    await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${provider.address().port}`;
    await db.exec(await readFile(new URL('../../provisioning/employee-staging.sql', import.meta.url), 'utf8'));
    const origin = 'http://localhost:55471';
    let message;
    // PGlite's socket supports a single connection. Use its in-process API for
    // the isolated invitation store while Better Auth owns the socket.
    const invitationPool = { async connect() { return {
      async query(sql, params) { const result = await db.query(sql, params); return { ...result, rowCount: result.rows.length }; },
      release() {},
    }; } };
    const invitations = new EmployeeStagingInvitations({ pool: invitationPool, issuer: `${origin}/api/auth`, deliver: async value => { message = value; } });
    const id = randomUUID();
    await invitations.create({ operationId: id, email, displayName: 'Synthetic Head' }, 'synthetic-worker');
    app = await createEmployeeStagingApp({ invitations, origin, verifyService: async () => null, getVerifiedSession: async () => null });
    const start = await app.inject({ method: 'POST', url: `/employee-invitations/${id}/start`,
      headers: { origin }, payload: { token: message.token } });
    assert.equal(start.statusCode, 200);
    const proofCookie = start.headers['set-cookie'].split(';')[0];
    const auth = betterAuth({
      baseURL: origin, database: pool, secret: 'synthetic-google-signup-test-only-not-a-real-secret',
      telemetry: { enabled: false }, logger: { disabled: true }, emailAndPassword: { enabled: true, disableSignUp: true },
      socialProviders: { google: { clientId: 'synthetic-google-client', clientSecret: 'synthetic-google-secret',
        tokenEndpoint: `${endpoint}/token`, jwksEndpoint: `${endpoint}/jwks` } },
      account: { accountLinking: { enabled: true, disableImplicitLinking: true } },
      databaseHooks: { user: { create: { before: employeeGoogleSignupBefore(invitations) } } },
    });
    const context = await auth.$context;
    await context.runMigrations();
    const cookie = response => response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const signIn = async proof => {
      const response = await auth.handler(new Request(`${origin}/api/auth/sign-in/social`, {
        method: 'POST', headers: { origin, cookie: proof, 'content-type': 'application/json' },
        body: JSON.stringify({ provider: 'google', requestSignUp: true, callbackURL: `/employee-invitations/${id}` }),
      }));
      assert.equal(response.status, 200);
      const url = new URL((await response.json()).url);
      nonce = url.searchParams.get('nonce');
      return auth.handler(new Request(`${origin}/api/auth/callback/google?code=synthetic-code&state=${url.searchParams.get('state')}`, {
        headers: { cookie: [cookie(response), proof].filter(Boolean).join('; ') },
      }));
    };
    await signIn('');
    assert.equal((await pool.query('select count(*)::int as n from "user"')).rows[0].n, 0);
    email = 'other@example.test';
    await signIn(proofCookie);
    assert.equal((await pool.query('select count(*)::int as n from "user"')).rows[0].n, 0);
    email = 'head@example.test';
    const accepted = await signIn(proofCookie);
    assert.equal(new URL(accepted.headers.get('location'), origin).pathname, `/employee-invitations/${id}`);
    assert.equal((await pool.query('select count(*)::int as n from "user"')).rows[0].n, 1);
    assert.equal((await pool.query('select count(*)::int as n from account where "providerId"=$1', ['google'])).rows[0].n, 1);
    assert.equal((await invitations.status(id, 'synthetic-worker')).state, 'invitation_sent');
  } finally {
    await app?.close();
    await new Promise(resolve => provider.close(resolve));
    await pool.end();
    await socket.stop().catch(() => {});
    await db.close();
  }
});

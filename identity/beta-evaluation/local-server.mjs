import { sharedAssets } from './asset-manifest.mjs';
import './scripts/build-ui.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createEvaluationHandler } from './handler.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';
import QRCode from 'qrcode';

const origin = 'http://localhost:4300';
// Persist only the synthetic loopback fixture so local MFA/admin enrollment
// survives server restarts. This directory is ignored and never used in production.
const db = await PGlite.create(new URL('./.local-data', import.meta.url).pathname);
const postgres = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55971 });
await postgres.start();
const service = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN: origin, IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55971/identity_evaluation' }, { requireMfa: true });
const context = await service.auth.$context;
await context.runMigrations();
await service.pool.query(syntheticStepUpSchema);
await service.pool.query(await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8'));
const existingLookup = await context.internalAdapter.findUserByEmail('demo@example.test');
const existingUser = existingLookup?.user || existingLookup || null;
const user = existingUser || await context.internalAdapter.createUser({ name: 'Synthetic user', email: 'demo@example.test', emailVerified: true });
const seedFresh = !existingUser;
if (seedFresh) await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-demo-password') });
if (seedFresh) await service.pool.query('insert into "managedIdentityAdmin" ("userId", "createdBy") values ($1, $1)', [user.id]);
if (seedFresh) await context.adapter.create({ model: 'oauthClient', data: {
  clientId: 'synthetic-browser-client', redirectUris: ['http://localhost:4300/evaluation/callback'],
  tokenEndpointAuthMethod: 'none', applicationType: 'native', grantTypes: ['authorization_code'], responseTypes: ['code'],
  scopes: ['openid', 'profile'], skipConsent: false, requirePKCE: true, name: 'Synthetic workshop application',
} });
if (seedFresh) await service.pool.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$2,$3,$4)', ['synthetic-vmms-realm', 'synthetic-vmms', 'Synthetic VMMS', user.id]);
if (seedFresh) await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', ['synthetic-vmms-realm', 'synthetic-browser-client', user.id]);
if (seedFresh) await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', ['synthetic-vmms-realm', user.id, user.id]);
const handler = createEvaluationHandler({ auth: service.auth, pool: service.pool, origin, digestKey: 'synthetic-local-evaluation-key-only', ownerEmail: user.email, availablePasskeys: service.availablePasskeys });
const assets = new Map([...sharedAssets,
  ['/favicon-16x16.png', ['../../public/favicon-16x16.png', 'image/png']],
  ['/favicon-32x32.png', ['../../public/favicon-32x32.png', 'image/png']],
  ['/apple-touch-icon.png', ['../../public/apple-touch-icon.png', 'image/png']],
]);
// The synthetic page intentionally uses inline bootstrap code; keep this exception
// loopback-only and separate from the production CSP, which uses external assets.
const send = (response, status, body, type) => { response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': 'default-src \'self\'; script-src \'self\' \'unsafe-inline\'; style-src \'self\' \'unsafe-inline\'; img-src \'self\' data:; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'', 'referrer-policy': 'no-referrer' }); response.end(body); };
const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== 'localhost:4300' && request.headers.host !== '127.0.0.1:4300') return send(response, 400, 'Bad request', 'text/plain');
    const url = new URL(request.url, origin);
    if (request.method === 'GET' && url.pathname === '/') { response.writeHead(302, { location: `${origin}/sign-in` }); return response.end(); }
    if (request.method === 'GET' && url.pathname === '/admin') return send(response, 200, await readFile(new URL('./web/admin.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && url.pathname === '/auth-error') return send(response, 200, await readFile(new URL('./web/auth-error.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && ['/sign-in', '/forgot-password', '/reset-password', '/mfa', '/consent', '/account'].includes(url.pathname)) return send(response, 200, await readFile(new URL('./web/index.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && assets.has(url.pathname)) {
      const [path, type] = assets.get(url.pathname);
      return send(response, 200, await readFile(new URL(path, import.meta.url)), type);
    }
    if (request.method === 'POST' && url.pathname === '/local-sign-in') {
      console.log('local-sign-in form request received');
      const body = await new Promise(resolve => { let data = ''; request.on('data', chunk => { data += chunk; }); request.on('end', () => resolve(data)); });
      const form = new URLSearchParams(body);
      const headers = new Headers({ 'content-type': 'application/json', origin, cookie: request.headers.cookie || '' });
      const result = await handler(new Request(`${origin}/api/auth/sign-in/email`, { method: 'POST', headers, body: JSON.stringify({ email: form.get('email') || '', password: form.get('password') || '' }) }));
      if (!result.ok) { console.log(`local-sign-in auth response ${result.status}`); return send(response, result.status, await result.text(), 'application/json'); }
      console.log('local-sign-in auth response 200; redirecting to mfa');
      const cookies = result.headers.getSetCookie();
      response.writeHead(303, { location: `${origin}/mfa?returnTo=%2Fadmin`, ...(cookies.length ? { 'set-cookie': cookies } : {}) });
      return response.end();
    }
    if (request.method === 'GET' && url.pathname === '/api/auth/managed/qr-code') {
      const uri = url.searchParams.get('uri');
      if (!isTotpUri(uri) || (request.headers.origin && request.headers.origin !== url.origin)) return send(response, 400, JSON.stringify({ error: 'Invalid QR request' }), 'application/json');
      return send(response, 200, JSON.stringify({ dataUrl: await QRCode.toDataURL(uri, { width: 256, margin: 2 }) }), 'application/json');
    }
    if (!url.pathname.startsWith('/api/auth/') && !['/evaluation/step-up', '/evaluation/capabilities'].includes(url.pathname)) return send(response, 404, 'Not found', 'text/plain');
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > 65536) return send(response, 413, 'Request too large', 'text/plain'); chunks.push(chunk); }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    const init = { method: request.method, headers };
    if (chunks.length && request.method !== 'GET' && request.method !== 'HEAD') init.body = Buffer.concat(chunks);
    const result = await handler(new Request(url, init));
    if (/^\/api\/auth\/(two-factor\/verify-(totp|backup-code)|managed\/step-up)$/.test(url.pathname)) {
      const error = result.ok ? null : await result.clone().json().catch(() => null);
      const allowedCodes = new Set(['INVALID_CODE', 'INVALID_BACKUP_CODE', 'INVALID_TWO_FACTOR_COOKIE', 'TOO_MANY_ATTEMPTS']);
      console.log(JSON.stringify({ event: 'mfa-verification', route: url.pathname, status: result.status,
        reason: allowedCodes.has(error?.code) ? error.code : result.ok ? 'accepted' : 'rejected' }));
    }
    response.statusCode = result.status;
    result.headers.forEach((value, name) => { if (name !== 'set-cookie') response.setHeader(name, value); });
    const setCookies = result.headers.getSetCookie(); if (setCookies.length) response.setHeader('set-cookie', setCookies);
    response.setHeader('cache-control', 'no-store'); response.setHeader('x-content-type-options', 'nosniff'); response.setHeader('referrer-policy', 'no-referrer');
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch { if (!response.headersSent) send(response, 500, 'Request failed', 'text/plain'); else response.end(); }
});

function isTotpUri(value) {
  if (typeof value !== 'string' || value.length < 16 || value.length > 2048 || !value.startsWith('otpauth://totp/')) return false;
  try { const parsed = new URL(value); return !parsed.username && !parsed.password && !parsed.hash && parsed.hostname === 'totp' && parsed.searchParams.has('secret'); } catch { return false; }
}

server.listen(4300, 'localhost', () => console.log('Synthetic identity evaluation listening on http://localhost:4300/sign-in'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(async () => { await service.close(); await postgres.stop(); await db.close(); }));

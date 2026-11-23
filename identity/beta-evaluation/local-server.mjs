import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { createEvaluationAuth } from './auth.mjs';
import { createEvaluationHandler } from './handler.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';

const origin = 'http://localhost:4300';
const db = await PGlite.create();
const postgres = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55971 });
await postgres.start();
const service = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN: origin, IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55971/identity_evaluation' }, { requireMfa: true });
const context = await service.auth.$context;
await context.runMigrations();
await service.pool.query(syntheticStepUpSchema);
await service.pool.query(await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8'));
const user = await context.internalAdapter.createUser({ name: 'Synthetic user', email: 'demo@example.test', emailVerified: true });
await context.internalAdapter.createAccount({ userId: user.id, providerId: 'credential', accountId: user.id, password: await context.password.hash('synthetic-demo-password') });
await service.pool.query('insert into "managedIdentityAdmin" ("userId", "createdBy") values ($1, $1)', [user.id]);
console.log('DEBUG: Created user', user.id, user.email);
await context.adapter.create({ model: 'oauthClient', data: {
  clientId: 'synthetic-browser-client', redirectUris: ['http://localhost:4300/evaluation/callback'],
  tokenEndpointAuthMethod: 'none', applicationType: 'native', grantTypes: ['authorization_code'], responseTypes: ['code'],
  scopes: ['openid', 'profile'], skipConsent: false, requirePKCE: true, name: 'Synthetic workshop application',
} });
await service.pool.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$2,$3,$4)', ['synthetic-vmms-realm', 'synthetic-vmms', 'Synthetic VMMS', user.id]);
await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', ['synthetic-vmms-realm', 'synthetic-browser-client', user.id]);
await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3)', ['synthetic-vmms-realm', user.id, user.id]);
const handler = createEvaluationHandler({ auth: service.auth, pool: service.pool, origin, digestKey: 'synthetic-local-evaluation-key-only', ownerEmail: user.email, availablePasskeys: service.availablePasskeys });
const assets = new Map([
  ['/assets/sign-in.css', ['public/assets/sign-in.css', 'text/css; charset=utf-8']],
  ['/assets/sign-in.js', ['public/assets/sign-in.js', 'text/javascript; charset=utf-8']],
  ['/assets/admin.js', ['public/assets/admin.js', 'text/javascript; charset=utf-8']],
  ['/assets/passkey-client.mjs', ['public/assets/passkey-client.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/logo.webp', ['public/assets/logo.webp', 'image/webp']],
  ['/assets/workshop.webp', ['public/assets/workshop.webp', 'image/webp']],
]);
const send = (response, status, body, type) => { response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': 'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'', 'referrer-policy': 'no-referrer' }); response.end(body); };
const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== 'localhost:4300' && request.headers.host !== '127.0.0.1:4300') return send(response, 400, 'Bad request', 'text/plain');
    const url = new URL(request.url, origin);
    if (request.method === 'GET' && url.pathname === '/') { response.writeHead(302, { location: `${origin}/sign-in` }); return response.end(); }
    if (request.method === 'GET' && url.pathname === '/admin') return send(response, 200, await readFile(new URL('./web/admin.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && ['/sign-in', '/mfa', '/consent', '/account'].includes(url.pathname)) return send(response, 200, await readFile(new URL('./web/index.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && assets.has(url.pathname)) {
      const [path, type] = assets.get(url.pathname);
      return send(response, 200, await readFile(new URL(path, import.meta.url)), type);
    }
    if (!url.pathname.startsWith('/api/auth/') && !['/evaluation/step-up', '/evaluation/capabilities'].includes(url.pathname)) return send(response, 404, 'Not found', 'text/plain');
    const chunks = []; let size = 0;
    for await (const chunk of request) { size += chunk.length; if (size > 65536) return send(response, 413, 'Request too large', 'text/plain'); chunks.push(chunk); }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    const init = { method: request.method, headers };
    if (chunks.length && request.method !== 'GET' && request.method !== 'HEAD') init.body = Buffer.concat(chunks);
    const result = await handler(new Request(url, init));
    response.statusCode = result.status;
    result.headers.forEach((value, name) => { if (name !== 'set-cookie') response.setHeader(name, value); });
    const setCookies = result.headers.getSetCookie(); if (setCookies.length) response.setHeader('set-cookie', setCookies);
    response.setHeader('cache-control', 'no-store'); response.setHeader('x-content-type-options', 'nosniff'); response.setHeader('referrer-policy', 'no-referrer');
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch { if (!response.headersSent) send(response, 500, 'Request failed', 'text/plain'); else response.end(); }
});
server.listen(4300, '::', () => console.log('Synthetic identity evaluation listening on http://localhost:4300/sign-in'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(async () => { await service.close(); await postgres.stop(); await db.close(); }));

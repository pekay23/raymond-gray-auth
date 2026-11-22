import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createProductionAuth } from './auth.mjs';
import { createEvaluationHandler } from './handler.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';

const origin = process.env.IDENTITY_LOCAL_ORIGIN ?? 'http://localhost:4300';
process.env.AUTH_PUBLIC_URL = origin;

const requiredEnv = [
  'AUTH_SECRET',
  'AUTH_DIGEST_KEY',
  'AUTH_DATABASE_URL',
  'AUTH_GOOGLE_CLIENT_ID',
  'AUTH_GOOGLE_CLIENT_SECRET',
  'AUTH_OAUTH_CLIENT_ADMIN_EMAIL',
];

for (const key of requiredEnv) {
  if (!process.env[key]) {
    console.error(`Missing required environment variable: ${key}`);
    process.exit(1);
  }
}

const service = createProductionAuth(process.env, {
  requireTotp: process.env.REQUIRE_TOTP === 'true',
  enablePasskeys: process.env.ENABLE_PASSKEYS !== 'false',
});

const context = await service.auth.$context;
await context.runMigrations();
await service.pool.query(syntheticStepUpSchema);
await service.pool.query(await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8'));

const handler = createEvaluationHandler({
  auth: service.auth,
  pool: service.pool,
  origin,
  digestKey: service.digestKey,
  ownerEmail: service.origin.includes('localhost') ? 'owner@example.test' : undefined,
  availableProviders: service.availableProviders,
  availablePasskeys: service.availablePasskeys,
});

const assets = new Map([
  ['/assets/sign-in.css', ['public/assets/sign-in.css', 'text/css; charset=utf-8']],
  ['/assets/sign-in.js', ['public/assets/sign-in.js', 'text/javascript; charset=utf-8']],
  ['/assets/admin.js', ['public/assets/admin.js', 'text/javascript; charset=utf-8']],
  ['/assets/passkey-client.mjs', ['public/assets/passkey-client.mjs', 'text/javascript; charset=utf-8']],
  ['/assets/logo.webp', ['public/assets/logo.webp', 'image/webp']],
  ['/assets/workshop.webp', ['public/assets/workshop.webp', 'image/webp']],
]);

const send = (response, status, body, type) => {
  response.writeHead(status, {
    'content-type': type,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-security-policy': 'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
};

const server = createServer(async (request, response) => {
  try {
    if (request.headers.host !== 'localhost:4300') return send(response, 400, 'Bad request', 'text/plain');
    const url = new URL(request.url, origin);
    if (request.method === 'GET' && url.pathname === '/') {
      response.writeHead(302, { location: `${origin}/sign-in` });
      return response.end();
    }
    if (request.method === 'GET' && url.pathname === '/admin') return send(response, 200, await readFile(new URL('./web/admin.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && ['/sign-in', '/mfa', '/consent', '/account'].includes(url.pathname)) return send(response, 200, await readFile(new URL('./web/index.html', import.meta.url)), 'text/html; charset=utf-8');
    if (request.method === 'GET' && assets.has(url.pathname)) {
      const [path, type] = assets.get(url.pathname);
      return send(response, 200, await readFile(new URL(path, import.meta.url)), type);
    }
    if (!url.pathname.startsWith('/api/auth/') && !['/evaluation/step-up', '/evaluation/capabilities'].includes(url.pathname)) return send(response, 404, 'Not found', 'text/plain');
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > 65536) return send(response, 413, 'Request too large', 'text/plain');
      chunks.push(chunk);
    }
    const headers = new Headers();
    for (const [name, value] of Object.entries(request.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value);
    const init = { method: request.method, headers };
    if (chunks.length && request.method !== 'GET' && request.method !== 'HEAD') init.body = Buffer.concat(chunks);
    const result = await handler(new Request(url, init));
    response.statusCode = result.status;
    result.headers.forEach((value, name) => {
      if (name !== 'set-cookie') response.setHeader(name, value);
    });
    const setCookies = result.headers.getSetCookie();
    if (setCookies.length) response.setHeader('set-cookie', setCookies);
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.end(Buffer.from(await result.arrayBuffer()));
  } catch (err) {
    console.error('Request error:', err);
    if (!response.headersSent) send(response, 500, `Request failed: ${err?.message || String(err)}`, 'text/plain');
    else response.end();
  }
});

server.on('error', (err) => console.error('Server error:', err));
server.listen(4300, '0.0.0.0', () => console.log(`Production test server listening on ${origin}/sign-in`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(async () => { await service.close(); }));

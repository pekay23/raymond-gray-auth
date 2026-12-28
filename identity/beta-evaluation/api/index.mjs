import { readFile } from 'node:fs/promises';
import { createProductionAuth, createProtectedPreviewAuth } from '../auth.mjs';
import { createManagedHandler } from '../handler.mjs';

let service;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': 'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'; img-src \'self\' data: https://api.qrserver.com; connect-src \'self\'' };

export default {
  async fetch(request) {
    try {
      const production = process.env.VERCEL_ENV === 'production';
      service ??= production ? createProductionAuth() : createProtectedPreviewAuth();
      const url = new URL(request.url);
      if (url.origin !== service.origin) return new Response(null, { status: 403, headers });
      // Serve static assets from /assets/
      if (request.method === 'GET' && url.pathname.startsWith('/assets/')) {
        const assetPath = url.pathname.replace('/assets/', '');
        const assetFile = new URL(`../public/assets/${assetPath}`, import.meta.url);
        try {
          const content = await readFile(assetFile);
          const ext = assetPath.split('.').pop().toLowerCase();
          const mimeTypes = {
            'js': 'application/javascript; charset=utf-8',
            'css': 'text/css; charset=utf-8',
            'webp': 'image/webp',
            'png': 'image/png',
            'jpg': 'image/jpeg',
            'jpeg': 'image/jpeg',
            'svg': 'image/svg+xml',
            'ico': 'image/x-icon',
            'json': 'application/json',
            'mjs': 'application/javascript; charset=utf-8',
          };
          return new Response(content, {
            headers: {
              ...headers,
              'content-type': mimeTypes[ext] || 'application/octet-stream',
              'cache-control': 'public, max-age=31536000, immutable',
            }
          });
        } catch {
          return new Response(null, { status: 404, headers });
        }
      }
      // Serve QR code for TOTP enrollment
      if (request.method === 'GET' && url.pathname === '/api/auth/managed/qr-code') {
        const uri = url.searchParams.get('uri');
        if (!isTotpUri(uri) || !sameOriginFetch(request, url.origin)) return new Response(null, { status: 400, headers });
        try {
          const QRCode = await import('qrcode');
          const dataUrl = await QRCode.default.toDataURL(uri, { width: 256, margin: 2, color: { dark: '#111827', light: '#ffffff' } });
          return new Response(JSON.stringify({ dataUrl }), { headers: { ...headers, 'content-type': 'application/json' } });
        } catch {
          return new Response(JSON.stringify({ error: 'QR code unavailable.' }), { status: 503, headers: { ...headers, 'content-type': 'application/json' } });
        }
      }
      if (request.method === 'GET' && url.pathname === '/auth-error') {
        return new Response(await readFile(new URL('../web/auth-error.html', import.meta.url)), { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
      }
      if (request.method === 'GET' && ['/sign-in', '/forgot-password', '/reset-password', '/mfa', '/consent', '/account', '/admin'].includes(url.pathname)) {
        if (url.pathname === '/admin') return new Response(await readFile(new URL('../web/admin.html', import.meta.url)), { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
        return new Response(await readFile(new URL('../web/index.html', import.meta.url)), { headers: { ...headers, 'content-type': 'text/html; charset=utf-8' } });
      }
      if (!url.pathname.startsWith('/api/auth/') && (!production && !['/evaluation/step-up', '/evaluation/capabilities'].includes(url.pathname))) return new Response(null, { status: 404, headers });
      let safeRequest = request;
      if (!['GET', 'HEAD'].includes(request.method)) {
        const body = await request.arrayBuffer();
        if (body.byteLength > 65536) return new Response(null, { status: 413, headers });
        safeRequest = new Request(request.url, { method: request.method, headers: request.headers, body });
      }
      const handler = createManagedHandler({ auth: service.auth, pool: service.pool, origin: service.origin, digestKey: service.digestKey, ownerEmail: process.env.AUTH_OAUTH_CLIENT_ADMIN_EMAIL, availableProviders: service.availableProviders, availablePasskeys: service.availablePasskeys, passwordResetAvailable: service.passwordResetAvailable, includeEvaluationRoutes: !production });
      const response = await handler(safeRequest);
      for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
      return response;
    } catch {
      return new Response('Service unavailable', { status: 503, headers });
    }
  },
};

function isTotpUri(value) {
  if (typeof value !== 'string' || value.length < 16 || value.length > 2048 || !value.startsWith('otpauth://totp/')) return false;
  try {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password && !parsed.hash && parsed.hostname === 'totp' && parsed.searchParams.has('secret');
  } catch { return false; }
}

function sameOriginFetch(request, origin) {
  const fetchSite = request.headers.get('sec-fetch-site');
  const requestOrigin = request.headers.get('origin');
  return (!requestOrigin || requestOrigin === origin) && (!fetchSite || fetchSite === 'same-origin' || fetchSite === 'same-site');
}

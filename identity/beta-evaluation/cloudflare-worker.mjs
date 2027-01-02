import { createScopedRealmLogout, scopedRealmConfig } from './scoped-realm-logout.mjs';
import { createEmployeePilot, createEmployeePilotPool } from '../../provisioning/src/employee-worker-pilot.mjs';
import { employeePilotEnabled } from '../../provisioning/src/employee-pilot-policy.mjs';
import { schemaReady } from './schema-readiness.mjs';
import { createCloudflareAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { allowVmmsLogoutConfirmationRedirect } from './logout-confirmation-csp.mjs';

const productionOrigin = 'https://auth.raymond-gray.org';
const previewOrigin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const pages = new Map([['/auth-error','/auth-error.html'],['/sign-in','/index.html'],['/forgot-password','/index.html'],['/reset-password','/index.html'],['/mfa','/index.html'],['/consent','/index.html'],['/account','/index.html'],['/admin','/admin.html']]);
const commonHeaders = {'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'; script-src \'self\'; style-src \'self\'; style-src-attr \'unsafe-inline\'; img-src \'self\' data:; connect-src \'self\''};
const response = (status, body = null) => new Response(body, {status, headers:commonHeaders});

function previewScopedRealmLogout(env, service, origin) {
  if (!env.AUTH_SCOPED_REALM_REVOCATION) return null;
  const receiver = env.VMMS_SCOPED_LOGOUT_RECEIVER;
  if (env.RG_AUTH_MODE !== 'preview' || typeof receiver?.fetch !== 'function') {
    throw Error('Scoped logout requires the private preview service binding');
  }
  const config = scopedRealmConfig(env.AUTH_SCOPED_REALM_REVOCATION, origin);
  return createScopedRealmLogout({
    pool: service.pool, auth: service.auth, config,
    fetcher: (url, init) => Number.isSafeInteger(config.expiresAt) && config.expiresAt <= Math.floor(Date.now()/1000)
      ? Promise.resolve(new Response(null, {status:503})) : receiver.fetch(new Request(url, init)),
  });
}

async function checkPreviewToken(request, env) {
  const token = request.headers.get('x-rg-staging-token');
  if (!token || token.length > 256 || !env.STAGING_ACCESS_TOKEN) return false;
  const enc = new TextEncoder();
  const [a,b] = await Promise.all([crypto.subtle.digest('SHA-256',enc.encode(token)),crypto.subtle.digest('SHA-256',enc.encode(env.STAGING_ACCESS_TOKEN))]);
  const aa = new Uint8Array(a), bb = new Uint8Array(b); let diff=0;
  for(let i=0;i<aa.length;i++) diff |= aa[i] ^ bb[i];
  return diff===0;
}

function boundedHeaders(result, preview) {
  const headers = new Headers(result.headers);
  for(const [key,value] of Object.entries(commonHeaders)) headers.set(key,value);
  if(preview) headers.set('x-robots-tag','noindex, nofollow');
  return new Response(result.body,{status:result.status,statusText:result.statusText,headers});
}

async function boundedRequest(request) {
  const headers = new Headers(request.headers); headers.delete('x-rg-staging-token');
  // Ignore any supplied proxy hint; Cloudflare's ingress header is the trusted source.
  const clientIp = headers.get('cf-connecting-ip');
  headers.delete('x-forwarded-for'); headers.delete('x-real-ip');
  if(clientIp) headers.set('x-forwarded-for',clientIp);
  if(['GET','HEAD'].includes(request.method)) return new Request(request.url,{method:request.method,headers});
  const length = Number(headers.get('content-length') || 0);
  if(!Number.isFinite(length) || length > 65536) return null;
  if(!request.body) return new Request(request.url,{method:request.method,headers});
  const reader = request.body.getReader(), chunks=[]; let total=0;
  for(;;){const {done,value}=await reader.read();if(done) break;total += value.byteLength;if(total>65536){await reader.cancel();return null;}chunks.push(value);}
  const data=new Uint8Array(total);let offset=0;for(const chunk of chunks){data.set(chunk,offset);offset+=chunk.byteLength;}
  return new Request(request.url,{method:request.method,headers,body:data});
}

// Injection points are solely for local synthetic adapter tests; deployment uses real factories.
export function createCloudflareWorker({ createService = createCloudflareAuth, createHandler = createManagedHandler, createPilotPool = createEmployeePilotPool, createPilot = createEmployeePilot } = {}) {
  return { async fetch(request,env,ctx) {
    const origin = new URL(request.url).origin;
    const path = new URL(request.url).pathname;
    const preview=env.RG_AUTH_MODE==='preview';
    const production=env.RG_AUTH_MODE==='production';
    if(!preview&&!production) return response(503);
    if(origin !== (preview?previewOrigin:productionOrigin)) return response(403);
    if(preview && !(await checkPreviewToken(request,env))) return response(404);
    if(preview && env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN!==previewOrigin) return response(503);
    if(production && (env.AUTH_PUBLIC_URL!==productionOrigin || env.AUTH_EMPLOYEE_PILOT_ENABLED || env.AUTH_EMPLOYEE_PILOT_CLIENT_ID || env.AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID || env.AUTH_EMPLOYEE_PILOT_UNTIL || env.AUTH_SCOPED_REALM_REVOCATION)) return response(503);
    const pilotRoute = path.startsWith('/internal/v1/vmms/invitations') || path.startsWith('/employee-invitations/') ||
      ['/employee-invitation.js','/employee-invitation.css'].includes(path);
    if (pilotRoute) {
      try { if (!preview || !employeePilotEnabled(env, origin)) return response(404); }
      catch { return response(503); }
    }
    // Root is a fixed entry point to the existing sign-in surface; never forward user-controlled query parameters.
    if(path==='/' && ['GET','HEAD'].includes(request.method)) return boundedHeaders(Response.redirect(new URL('/sign-in',origin),302),preview);
    if(['GET','HEAD'].includes(request.method) && (pages.has(path) || /^\/assets\/[A-Za-z0-9_./-]+$/.test(path))) {
      if(path.includes('..') || !env.ASSETS) return response(404);
      const asset = new URL(pages.get(path)||path,origin);
      return boundedHeaders(await env.ASSETS.fetch(new Request(asset,{method:request.method})),preview);
    }
    const scopedCheck = path === '/internal/v1/realm-memberships/check' && preview && Boolean(env.AUTH_SCOPED_REALM_REVOCATION);
    if(!pilotRoute && !scopedCheck && !path.startsWith('/api/auth/') && !(preview&&['/evaluation/step-up','/evaluation/capabilities'].includes(path))) return response(404);
    // TOTP QR is rendered in the browser; never accept a TOTP secret in an HTTP query.
    if(path==='/api/auth/managed/qr-code') return response(404);
    let service, pilotPool;
    const background = [];
    // Better Auth can send reset mail outside the response path. Keep the
    // request-local pool alive until those tasks finish, using the Worker
    // lifetime extension rather than an untracked promise.
    const backgroundTask = path === '/api/auth/request-password-reset' && typeof ctx?.waitUntil === 'function'
      ? task => { background.push(task); } : undefined;
    try {
      const safeRequest=await boundedRequest(request);if(!safeRequest)return response(413);
      // Request-local PostgreSQL pool and Better Auth instance: no cross-request I/O handles.
      service=createService(env,origin,{backgroundTask});
      if(service.verifyDatabaseScope) await service.verifyDatabaseScope();
      if (pilotRoute) {
        pilotPool = createPilotPool(env, origin);
        const handler = await createPilot({ env, origin, service, pilotPool });
        return boundedHeaders(await handler(safeRequest), true);
      }
      if (path === '/api/auth/managed/readiness' && request.method === 'GET') {
        return response(await schemaReady(service.pool) ? 200 : 503);
      }
      const scopedRealmLogout = preview ? previewScopedRealmLogout(env, service, origin) : null;
      const handler=createHandler({auth:service.auth,pool:service.pool,origin:service.origin,scopedRealmLogout,digestKey:service.digestKey,durableRateLimit:true,ownerEmail:env.AUTH_OAUTH_CLIENT_ADMIN_EMAIL,availableProviders:service.availableProviders,availablePasskeys:service.availablePasskeys,passwordResetAvailable:service.passwordResetAvailable,includeEvaluationRoutes:preview,resendApiKey:production?env.RESEND_API_KEY:'',emailFrom:production?env.EMAIL_FROM:''});
      const result=boundedHeaders(await handler(safeRequest),preview);
      if (scopedRealmLogout && ['/api/auth/managed/admin/memberships','/api/auth/managed/admin/realms/status',
        '/api/auth/managed/admin/clients/status','/api/auth/managed/admin/user-status'].includes(path) && request.method === 'POST' && result.ok && ctx?.waitUntil) {
        background.push(scopedRealmLogout.drain());
      }
      return production ? allowVmmsLogoutConfirmationRedirect(safeRequest,result) : result;
    } catch {return response(503,'Service unavailable');}
    finally {
      if (pilotPool) await pilotPool.close().catch(()=>{});
      if (service) {
        if (background.length && ctx?.waitUntil) {
          ctx.waitUntil(Promise.allSettled(background).then(() => service.close()).catch(() => {}));
        } else await service.close().catch(()=>{});
      }
    }
  }, async scheduled(_event, env, ctx) {
    if (env.RG_AUTH_MODE !== 'preview' || !env.AUTH_SCOPED_REALM_REVOCATION ||
        env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN !== previewOrigin) return;
    const scheduledConfig = scopedRealmConfig(env.AUTH_SCOPED_REALM_REVOCATION, previewOrigin);
    if (!Number.isSafeInteger(scheduledConfig.expiresAt) || scheduledConfig.expiresAt <= Math.floor(Date.now()/1000)) return;
    const task = (async () => {
      const service = createService(env, previewOrigin);
      try {
        if (service.verifyDatabaseScope) await service.verifyDatabaseScope();
        await previewScopedRealmLogout(env, service, previewOrigin).drain();
      } finally { await service.close(); }
    })();
    if (ctx?.waitUntil) ctx.waitUntil(task);
    else await task;
  }};
}
export default createCloudflareWorker();

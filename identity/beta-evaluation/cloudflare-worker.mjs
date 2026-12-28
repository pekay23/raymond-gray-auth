import { schemaReady } from './schema-readiness.mjs';
import { createCloudflareAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { allowVmmsLogoutConfirmationRedirect } from './logout-confirmation-csp.mjs';

const productionOrigin = 'https://auth.raymond-gray.org';
const previewOrigin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const pages = new Map([['/sign-in','/index.html'],['/forgot-password','/index.html'],['/reset-password','/index.html'],['/mfa','/index.html'],['/consent','/index.html'],['/account','/index.html'],['/admin','/admin.html']]);
const commonHeaders = {'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'no-referrer','content-security-policy':'default-src \'self\'; base-uri \'none\'; frame-ancestors \'none\'; form-action \'self\'; script-src \'self\'; style-src \'self\'; style-src-attr \'unsafe-inline\'; img-src \'self\' data:; connect-src \'self\''};
const response = (status, body = null) => new Response(body, {status, headers:commonHeaders});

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
export function createCloudflareWorker({ createService = createCloudflareAuth, createHandler = createManagedHandler } = {}) {
  return { async fetch(request,env) {
    const origin = new URL(request.url).origin;
    const path = new URL(request.url).pathname;
    const preview=env.RG_AUTH_MODE==='preview';
    const production=env.RG_AUTH_MODE==='production';
    if(!preview&&!production) return response(503);
    if(origin !== (preview?previewOrigin:productionOrigin)) return response(403);
    if(preview && !(await checkPreviewToken(request,env))) return response(404);
    if(preview && env.AUTH_CLOUDFLARE_PREVIEW_ORIGIN!==previewOrigin) return response(503);
    if(production && env.AUTH_PUBLIC_URL!==productionOrigin) return response(503);
    // Root is a fixed entry point to the existing sign-in surface; never forward user-controlled query parameters.
    if(path==='/' && ['GET','HEAD'].includes(request.method)) return boundedHeaders(Response.redirect(new URL('/sign-in',origin),302),preview);
    if(['GET','HEAD'].includes(request.method) && (pages.has(path) || /^\/assets\/[A-Za-z0-9_./-]+$/.test(path))) {
      if(path.includes('..') || !env.ASSETS) return response(404);
      const asset = new URL(pages.get(path)||path,origin);
      return boundedHeaders(await env.ASSETS.fetch(new Request(asset,{method:request.method})),preview);
    }
    if(!path.startsWith('/api/auth/') && !(preview&&['/evaluation/step-up','/evaluation/capabilities'].includes(path))) return response(404);
    // TOTP QR is rendered in the browser; never accept a TOTP secret in an HTTP query.
    if(path==='/api/auth/managed/qr-code') return response(404);
    let service;
    let phase = 'request';
    try {
      const safeRequest=await boundedRequest(request);if(!safeRequest)return response(413);
      // Request-local PostgreSQL pool and Better Auth instance: no cross-request I/O handles.
      phase='service';
      service=createService(env,origin);
      phase='database-scope';
      if(service.verifyDatabaseScope) await service.verifyDatabaseScope();
      phase='handler';
      if (production && path === '/api/auth/managed/readiness' && request.method === 'GET') {
        return response(await schemaReady(service.pool) ? 200 : 503);
      }
      const handler=createHandler({auth:service.auth,pool:service.pool,origin:service.origin,digestKey:service.digestKey,ownerEmail:env.AUTH_OAUTH_CLIENT_ADMIN_EMAIL,availableProviders:service.availableProviders,availablePasskeys:service.availablePasskeys,passwordResetAvailable:service.passwordResetAvailable,includeEvaluationRoutes:preview,resendApiKey:production?env.RESEND_API_KEY:'',emailFrom:production?env.EMAIL_FROM:''});
      const result=boundedHeaders(await handler(safeRequest),preview);
      return production ? allowVmmsLogoutConfirmationRedirect(safeRequest,result) : result;
    } catch (error) {
      if (preview) {
        // The preview token is already verified. Expose only fixed diagnostic categories.
        const message = String(error?.message || '').toLowerCase();
        const categories = [
          ['failed to initialize database adapter', 'adapter-initialization'],
          ['database schema', 'schema-definition'], ['database index', 'index-definition'],
          ['database field-level', 'index-definition'], ['permission denied', 'permission'],
          ['does not exist', 'missing-object'], ['database is not provided', 'database-configuration'],
          ['different request', 'cross-request-io'], ['certificate', 'tls'], ['tls', 'tls'],
          ['connect', 'connection'], ['socket', 'connection'], ['scope', 'scope'],
          ['cannot read propert', 'property-access'], ['not implemented', 'not-implemented'],
          ['unsupported', 'unsupported'], ['cookie', 'cookie'], ['crypto', 'crypto'],
          ['timeout', 'timeout'], ['header', 'headers'], ['origin', 'origin'],
          ['adapter', 'adapter'], ['database', 'database'], ['fetch', 'fetch'],
        ];
        const category = categories.find(([match]) => message.includes(match))?.[1]
          || (error?.name === 'TypeError' ? 'type-error' : 'other');
        const locations = String(error?.stack || '').match(/[a-zA-Z0-9_-]+\.(?:mjs|js|cjs):[0-9]+:[0-9]+/g)?.slice(0, 4).join(',') || 'unavailable';
        return new Response('Service unavailable', { status: 503, headers: {
          ...commonHeaders, 'x-rg-preview-failure': `${phase}:${category}`,
          'x-rg-preview-location': locations,
          'x-rg-preview-code': typeof error?.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : 'unavailable',
        } });
      }
      return response(503,'Service unavailable');
    }
    finally {if(service) await service.close().catch(()=>{});}
  }};
}
export default createCloudflareWorker();

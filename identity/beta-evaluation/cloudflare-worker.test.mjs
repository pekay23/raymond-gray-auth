import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCloudflareAuth } from './auth.mjs';
import { createCloudflareWorker } from './cloudflare-worker.mjs';

const preview='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const prod='https://auth.raymond-gray.org';
const token='synthetic-test-token';
const previewEnv={RG_AUTH_MODE:'preview',AUTH_CLOUDFLARE_PREVIEW_ORIGIN:preview,AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'cloudflare_migration_fixture',STAGING_ACCESS_TOKEN:token,AUTH_PREVIEW_SECRET:'synthetic-preview-secret-012345678901234567890123456789',AUTH_PREVIEW_DIGEST_KEY:'synthetic-preview-digest-012345678901234567890123456789',AUTH_PREVIEW_DATABASE_URL:'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime?sslmode=require'};
const prodEnv={RG_AUTH_MODE:'production',AUTH_PUBLIC_URL:prod,AUTH_GOOGLE_CLIENT_ID:'synthetic-google-id',AUTH_GOOGLE_CLIENT_SECRET:'synthetic-google-secret',AUTH_OAUTH_CLIENT_ADMIN_EMAIL:'owner@example.test',AUTH_OWNER_BOOTSTRAP_EMAIL:'owner@example.test',RESEND_API_KEY:'synthetic-resend-token',EMAIL_FROM:'owner@example.test',AUTH_SECRET:'synthetic-production-secret-012345678901234567890123456789',AUTH_DIGEST_KEY:'synthetic-production-digest-012345678901234567890123456789',AUTH_DATABASE_URL:'postgresql://raymond_auth_managed_runtime:synthetic@ep-dry-feather-bdqi9rwi-pooler.c-8.us-east-2.aws.neon.tech/raymond_gray_auth_managed?sslmode=require'};
const req=(path,{origin=preview,auth=true,method='GET',body,extra={}}={})=>new Request(origin+path,{method,headers:{...(auth?{'x-rg-staging-token':token}:{}),...extra},...(body!==undefined?{body}:{})});

test('scoped logout requires a private preview binding and is rejected in production', async () => {
  const config = JSON.stringify({realmId:'pilot',clientId:'oidc',serviceClientId:'reader',
    backchannelUri:'https://receiver.example.test/api/v1/auth/oidc/backchannel-logout'});
  const worker = createCloudflareWorker({
    createService: () => ({origin:preview, pool:{}, auth:{}, close:async()=>{}}),
    createHandler: ({scopedRealmLogout}) => async () => new Response(scopedRealmLogout ? 'enabled' : 'disabled'),
  });
  const path = '/api/auth/synthetic';
  assert.equal((await worker.fetch(req(path), {...previewEnv,AUTH_SCOPED_REALM_REVOCATION:config})).status,503);
  let calls=0;
  const env = {...previewEnv,AUTH_SCOPED_REALM_REVOCATION:config,VMMS_SCOPED_LOGOUT_RECEIVER:{
    fetch:async()=>{calls++;return new Response(null,{status:204});}
  }};
  assert.equal(await (await worker.fetch(req(path),env)).text(),'enabled');
  assert.equal(calls,0);
  assert.equal((await worker.fetch(req('/',{origin:prod,auth:false}),{...prodEnv,AUTH_SCOPED_REALM_REVOCATION:config})).status,503);
});

test('Cloudflare guard isolates synthetic and production hosts/credentials without Vercel flags',async()=>{
  for(const change of [{RG_AUTH_MODE:'invalid'},{AUTH_CLOUDFLARE_PREVIEW_ORIGIN:prod},{AUTH_DATABASE_URL:prodEnv.AUTH_DATABASE_URL},{AUTH_GOOGLE_CLIENT_ID:'fake'},{RESEND_API_KEY:'fake'},{AUTH_PREVIEW_DATABASE_URL:prodEnv.AUTH_DATABASE_URL},{AUTH_PREVIEW_SECRET:'short'},{AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'public'},{AUTH_CLOUDFLARE_FIXTURE_SCHEMA:undefined},{AUTH_PREVIEW_DATABASE_URL:previewEnv.AUTH_PREVIEW_DATABASE_URL.replace('identity_eval_runtime','neondb_owner')},{AUTH_PREVIEW_DATABASE_URL:`${previewEnv.AUTH_PREVIEW_DATABASE_URL}&options=-c%20search_path%3Dpublic`}])assert.throws(()=>createCloudflareAuth({...previewEnv,...change},preview));
  assert.throws(()=>createCloudflareAuth(previewEnv,prod));
  for(const change of [{AUTH_PUBLIC_URL:preview},{AUTH_PREVIEW_SECRET:'fake'},{AUTH_DATABASE_URL:previewEnv.AUTH_PREVIEW_DATABASE_URL},{AUTH_SECRET:'short'},{STAGING_ACCESS_TOKEN:'fixture-token'},{AUTH_GOOGLE_CLIENT_SECRET:undefined},{AUTH_DATABASE_URL:prodEnv.AUTH_DATABASE_URL.replace('raymond_auth_managed_runtime','neondb_owner')}])assert.throws(()=>createCloudflareAuth({...prodEnv,...change},prod));
  assert.throws(()=>createCloudflareAuth(prodEnv,preview));
  const stage=createCloudflareAuth(previewEnv,preview);assert.equal(stage.origin,preview);assert.deepEqual(stage.availableProviders,[]);await stage.close();
  const live=createCloudflareAuth(prodEnv,prod);assert.equal(live.origin,prod);assert.equal(live.availablePasskeys,true);assert.equal(live.auth.options.plugins.find(p=>p.id==='passkey').options.authenticatorSelection.userVerification,'required');assert.ok(live.auth.options.plugins.some(p=>p.id==='two-factor'));await live.close();
});

test('private stage token precedes any assets or service, origin is fixed, and static assets are served from binding',async()=>{
  let calls=0;const env={...previewEnv,ASSETS:{fetch:async request=>{calls++;assert.equal(new URL(request.url).pathname,'/index.html');return new Response('synthetic html',{headers:{'content-type':'text/html'}});}}};
  const worker=createCloudflareWorker({createService:()=>{throw Error('unexpected auth');}});
  assert.equal((await worker.fetch(req('/sign-in',{auth:false}),env)).status,404);assert.equal(calls,0);
  assert.equal((await worker.fetch(req('/sign-in',{origin:prod}),env)).status,403);assert.equal(calls,0);
  const r=await worker.fetch(req('/sign-in'),env);assert.equal(r.status,200);assert.equal(await r.text(),'synthetic html');assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('x-robots-tag'),'noindex, nofollow');assert.equal(calls,1);
  assert.equal((await worker.fetch(req('/.env'),env)).status,404);
});

test('synthetic request adapter strips stage credential and untrusted proxy hints, preserves cookies, closes each pool',async()=>{
  let created=0,closed=0;const calls=[];
  const worker=createCloudflareWorker({createService:()=>({origin:preview,auth:{},pool:{id:++created},close:async()=>{closed++;}}),createHandler:({pool})=>async request=>{calls.push(pool.id);assert.equal(request.headers.get('x-rg-staging-token'),null);assert.equal(request.headers.get('x-real-ip'),null);assert.equal(request.headers.get('x-forwarded-for'),'192.0.2.1');assert.equal(await request.text(),'{}');const headers=new Headers();headers.append('set-cookie','a=1; Secure; HttpOnly');headers.append('set-cookie','b=2; Secure; HttpOnly');return new Response('synthetic',{headers});}});
  const request=()=>req('/api/auth/synthetic',{method:'POST',body:'{}',extra:{'x-real-ip':'untrusted','x-forwarded-for':'untrusted','cf-connecting-ip':'192.0.2.1'}});
  for(let i=0;i<2;i++){const r=await worker.fetch(request(),previewEnv);assert.equal(r.status,200);assert.equal(r.headers.getSetCookie().length,2);assert.equal(await r.text(),'synthetic');}
  assert.deepEqual(calls,[1,2]);assert.equal(created,2);assert.equal(closed,2);
  assert.equal((await worker.fetch(req('/api/auth/synthetic',{method:'POST',body:'x'.repeat(65537)}),previewEnv)).status,413);assert.equal(created,2);
});

test('pool closes even if handler throws and errors do not leak private reason',async()=>{
  let closed=0;const worker=createCloudflareWorker({createService:()=>({origin:preview,close:async()=>{closed++;}}),createHandler:()=>async()=>{throw Error('synthetic private failure');}});
  const r=await worker.fetch(req('/api/auth/synthetic'),previewEnv);assert.equal(r.status,503);assert.equal(await r.text(),'Service unavailable');assert.equal(closed,1);
});

test('background delivery retains the request pool until the Worker lifetime task settles', async () => {
  let finish, closed = 0, lifetime;
  const delivery = new Promise(resolve => { finish = resolve; });
  const worker = createCloudflareWorker({
    createService: (_env, _origin, { backgroundTask }) => ({
      origin: preview, close: async () => { closed++; },
      auth: { deliver: () => backgroundTask(delivery) },
    }),
    createHandler: ({ auth }) => async () => {
      auth.deliver();
      return new Response('accepted');
    },
  });
  const response = await worker.fetch(req('/api/auth/request-password-reset', { method: 'POST' }), previewEnv, {
    waitUntil: promise => { lifetime = promise; },
  });
  assert.equal(await response.text(), 'accepted');
  assert.ok(lifetime);
  assert.equal(closed, 0);
  finish();
  await lifetime;
  assert.equal(closed, 1);
});

test('canonical root redirects only GET/HEAD to existing sign-in, discards arbitrary redirect queries, keeps preview private',async()=>{
  const worker=createCloudflareWorker({createService:()=>{throw Error('root must never initialize a database');}});
  for(const method of ['GET','HEAD']){
    const r=await worker.fetch(req('/?next=https://example.invalid&redirect_uri=https://example.invalid',{origin:prod,auth:false,method}),prodEnv);
    assert.equal(r.status,302);assert.equal(r.headers.get('location'),`${prod}/sign-in`);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(r.headers.get('referrer-policy'),'no-referrer');assert.equal(r.headers.get('set-cookie'),null);
  }
  assert.equal((await worker.fetch(req('/',{origin:prod,auth:false,method:'POST'}),prodEnv)).status,404);
  assert.equal((await worker.fetch(req('/',{origin:'https://example.invalid',auth:false}),prodEnv)).status,403);
  assert.equal((await worker.fetch(req('/',{auth:false}),previewEnv)).status,404);
  const gated=await worker.fetch(req('/?next=https://example.invalid'),previewEnv);assert.equal(gated.status,302);assert.equal(gated.headers.get('location'),`${preview}/sign-in`);assert.equal(gated.headers.get('x-robots-tag'),'noindex, nofollow');
});

test('production VMMS logout confirmation allows only the registered return origin', async () => {
  const worker=createCloudflareWorker({
    createService:()=>({origin:prod,close:async()=>{}}),
    createHandler:()=>async()=>new Response('<form>Confirm logout</form>',{headers:{'content-type':'text/html'}})
  });
  const path=`/api/auth/oauth2/end-session?client_id=synthetic&post_logout_redirect_uri=${encodeURIComponent('https://vmms.raymond-gray.org/api/v1/auth/oidc/logout/callback')}`;
  const live=await worker.fetch(req(path,{origin:prod,auth:false}),prodEnv);
  assert.match(live.headers.get('content-security-policy'),/form-action 'self' https:\/\/vmms\.raymond-gray\.org;/);
  const other=await worker.fetch(req(path.replace('vmms.raymond-gray.org','other.example'),{origin:prod,auth:false}),prodEnv);
  assert.match(other.headers.get('content-security-policy'),/form-action 'self';/);
  const stage=await worker.fetch(req(path),previewEnv);
  assert.match(stage.headers.get('content-security-policy'),/form-action 'self';/);
});

test('sign-in errors serve a fixed static page without forwarding query details', async () => {
  const worker = createCloudflareWorker({ createService: () => { throw Error('static page must not access the database'); } });
  const env = { ...prodEnv, ASSETS: { fetch: async request => {
    assert.equal(new URL(request.url).pathname, '/auth-error.html');
    assert.equal(new URL(request.url).search, '');
    return new Response('synthetic error page');
  } } };
  const response = await worker.fetch(req('/auth-error?error_description=untrusted', { origin: prod, auth: false }), env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(await response.text(), 'synthetic error page');
  assert.equal((await worker.fetch(req('/auth-error', { auth: false }), previewEnv)).status, 404);
});

// Disposable local harness only. All synthetic fixture and authentication material stays in process memory.
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { chromium } from 'playwright';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { syntheticStepUpSchema } from './step-up.mjs';
import { createPreviewFixtureWorker } from './cloudflare-preview-fixture-worker.mjs';

const preview = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const local = 'http://localhost:4385';
const database = 'postgresql://synthetic:synthetic@127.0.0.1:55985/identity_evaluation?options=-c%20search_path%3Dcloudflare_migration_fixture';
const sha = body => createHash('sha256').update(body).digest('hex');
const fixtureId = randomUUID();
const password = randomBytes(48).toString('base64url');
const email = `stage-review-${fixtureId}@example.test`;
const userId = `stage-review-user-${fixtureId}`;
const clientId = `stage-review-client-${fixtureId}`;
const realmId = `stage-review-realm-${fixtureId}`;
const token = randomBytes(48).toString('base64url');
const ownerToken = randomBytes(32).toString('base64url');
const create = JSON.stringify({ fixtureId, password });
const retire = JSON.stringify({ fixtureId });
const env = { RG_AUTH_MODE:'preview', AUTH_CLOUDFLARE_PREVIEW_ORIGIN:preview, AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'cloudflare_migration_fixture', STAGING_ACCESS_TOKEN:ownerToken, STAGING_TEST_ACCESS_TOKEN:token, STAGING_TEST_ACCESS_EXPIRES_AT:new Date(Date.now()+20*60*1000).toISOString(), STAGING_FIXTURE_ID:fixtureId, STAGING_FIXTURE_CREATE_SHA256:sha(create), STAGING_FIXTURE_RETIRE_SHA256:sha(retire) };
const req = (action, body) => new Request(`${preview}/__stage-fixture/${action}`, { method:'POST', headers:{ origin:preview, 'content-type':'application/json', 'x-rg-staging-token':token }, body });
const db = await PGlite.create();
const wire = new PGLiteSocketServer({ db,host:'127.0.0.1',port:55985 });
let service, browser, server, phase='database';
function makeService() {
  const current = createEvaluationAuth({ IDENTITY_EVALUATION_ORIGIN:local, IDENTITY_EVALUATION_DATABASE_URL:database }, { requireMfa:true });
  return { ...current, availableProviders:[], verifyDatabaseScope:async()=>{
    const result=await current.pool.query('select current_schema() as schema');
    assert.equal(result.rows[0]?.schema,'cloudflare_migration_fixture');
  } };
}
const worker = createPreviewFixtureWorker({ createService:makeService });
try {
  await db.exec('create schema cloudflare_migration_fixture; set search_path=cloudflare_migration_fixture;');
  await db.exec(await readFile(new URL('./migrations/000_better_auth_schema.sql',import.meta.url),'utf8'));
  await db.exec(await readFile(new URL('./migrations/002_identity_control_plane.sql',import.meta.url),'utf8'));
  await db.exec(syntheticStepUpSchema);
  await wire.start();
  service=makeService();
  for(let i=0;i<4;i++) await service.pool.query('insert into "user" (id,name,email,"emailVerified","twoFactorEnabled") values ($1,$2,$3,true,false)',[`existing-${i}`,'Existing synthetic fixture',`existing-${i}@example.test`]);
  await service.close();service=null;
  phase='finite hook creation';
  assert.equal((await worker.fetch(req('create',create),env)).status,200);
  assert.equal((await(await worker.fetch(req('create',create),env)).json()).state,'already-created');
  service=makeService();
  const handler=createManagedHandler({auth:service.auth,pool:service.pool,origin:local,digestKey:'synthetic-review-digest',availableProviders:[],availablePasskeys:true,includeEvaluationRoutes:true});
  server=createServer(async (request,response)=>{
    try {
      const url=new URL(request.url,local);
      if(request.headers.host!=='localhost:4385'){response.writeHead(400);response.end();return;}
      if(request.method==='GET'&&['/sign-in','/mfa','/consent','/account','/admin'].includes(url.pathname)){
        const filename=url.pathname==='/admin'?'admin.html':'index.html';
        response.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'});
        response.end(await readFile(new URL(`./.cloudflare-stage-assets/${filename}`,import.meta.url)));return;
      }
      if(request.method==='GET'&&/^\/assets\/[A-Za-z0-9_.-]+$/.test(url.pathname)&&!url.pathname.includes('..')){
        const mime=url.pathname.endsWith('.css')?'text/css':url.pathname.endsWith('.js')||url.pathname.endsWith('.mjs')?'text/javascript':url.pathname.endsWith('.png')?'image/png':'image/webp';
        response.writeHead(200,{'content-type':mime});response.end(await readFile(new URL(`./.cloudflare-stage-assets${url.pathname}`,import.meta.url)));return;
      }
      if(!url.pathname.startsWith('/api/auth/')){response.writeHead(404);response.end();return;}
      const chunks=[];let bytes=0;
      for await(const chunk of request){bytes+=chunk.length;if(bytes>65536){response.writeHead(413);response.end();return;}chunks.push(chunk);}
      const headers=new Headers();for(const [name,value] of Object.entries(request.headers))if(value!==undefined)headers.set(name,Array.isArray(value)?value.join(', '):value);
      const result=await handler(new Request(url,{method:request.method,headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})}));
      result.headers.forEach((value,name)=>{if(name!=='set-cookie')response.setHeader(name,value);});
      const cookies=result.headers.getSetCookie();if(cookies.length)response.setHeader('set-cookie',cookies);
      response.statusCode=result.status;response.end(Buffer.from(await result.arrayBuffer()));
    }catch{if(!response.headersSent)response.writeHead(503);response.end();}
  });
  await new Promise(resolve=>server.listen(4385,'127.0.0.1',resolve));
  phase='locked browser launch';
  browser=await chromium.launch(process.env.CI === 'true' ? {headless:true} : {channel:'chrome',headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block'});
  let externalRequests=0;const errors=[];
  const callback=`${preview}/evaluation/callback`;
  await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===local)return route.continue();if(url.origin===preview&&url.pathname==='/evaluation/callback')return route.fulfill({status:200,contentType:'text/plain',body:'Synthetic callback only'});externalRequests++;return route.abort();});
  const page=await context.newPage();page.on('pageerror',error=>errors.push(error.name));
  const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
  const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true}});
  const session=async()=>(await context.request.get(`${local}/api/auth/get-session`)).json();
  const admin=async()=>(await context.request.get(`${local}/api/auth/managed/admin/overview`)).status();
  const verifier=randomBytes(32).toString('base64url');
  const nonce=randomUUID(),state=randomUUID();
  const params=new URLSearchParams({response_type:'code',client_id:clientId,redirect_uri:callback,scope:'openid profile',state,nonce,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  phase='normal OAuth sign-in and MFA enrollment';
  await page.goto(`${local}/api/auth/oauth2/authorize?${params}`);
  await page.locator('#email').fill(email);await page.locator('#password').fill(password);await page.getByRole('button',{name:'Sign in',exact:true}).click();
  await page.getByRole('button',{name:'Start setup'}).waitFor({timeout:15000});
  assert.equal(await admin(),403);
  await page.locator('#enroll-password').fill(password);await page.getByRole('button',{name:'Start setup'}).click();
  await page.locator('#setup-key').waitFor({state:'visible',timeout:15000});
  const factor=new TextDecoder().decode(base32.decode(await page.locator('#setup-key').textContent()));
  const otp=()=>createOTP(factor).totp();
  await page.locator('#setup-code').fill(await otp());await page.getByRole('button',{name:'Finish setup'}).click();
  await page.locator('#backup-codes-saved').check();await page.locator('#finish-enrollment').click();
  await page.waitForURL(url=>url.pathname==='/consent',{timeout:15000});
  await page.waitForFunction(()=>document.querySelector('#consent-description')?.textContent!=='Checking application details…');
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.waitForURL(url=>url.origin===preview&&url.pathname==='/evaluation/callback',{timeout:15000});
  const returned=new URL(page.url());assert.equal(returned.searchParams.get('state'),state);assert.ok(returned.searchParams.get('code'));
  const exchange=await fetch(`${local}/api/auth/oauth2/token`,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,redirect_uri:callback,code:returned.searchParams.get('code'),code_verifier:verifier})});
  assert.equal(exchange.status,200);
  const {id_token}=await exchange.json();const metadata=await(await context.request.get(`${local}/api/auth/.well-known/openid-configuration`)).json();
  assert.equal(new URL(metadata.jwks_uri).origin,local);assert.equal(metadata.issuer,`${local}/api/auth`);const keys=await(await context.request.get(metadata.jwks_uri)).json();const {payload}=await jwtVerify(id_token,createLocalJWKSet(keys),{issuer:metadata.issuer,audience:clientId});
  assert.equal(payload.nonce,nonce);assert.equal(payload.acr,'urn:raymond-gray:auth:mfa');assert.ok(payload.amr?.includes('mfa'));
  console.log('Hook-seeded synthetic OAuth and signed MFA token passed');
  phase='passkey registration';
  await page.goto(`${local}/account?returnTo=%2Faccount`);await page.locator('#passkey-add-form').waitFor({state:'visible',timeout:15000});
  await page.locator('#passkey-name').fill('Synthetic hook review passkey');await page.getByRole('button',{name:'Add a passkey'}).click();
  await page.waitForFunction(()=>document.querySelector('#passkey-list')?.textContent.includes('Synthetic hook review passkey'),null,{timeout:20000});
  const credentials=await cdp.send('WebAuthn.getCredentials',{authenticatorId});assert.equal(credentials.credentials.length,1);assert.equal(credentials.credentials[0].isResidentCredential,true);
  phase='identity audit and portal';
  assert.equal(await admin(),200);
  assert.equal((await context.request.get(`${local}/api/auth/managed/admin/users/${userId}/subject`)).status(),400);
  const subject=await context.request.get(`${local}/api/auth/managed/admin/users/${userId}/subject?purpose=synthetic%20acceptance`);assert.equal(subject.status(),200);assert.equal((await subject.json()).subject,userId);
  await page.goto(`${local}/admin`,{waitUntil:'domcontentloaded'});await page.locator('.sidebar-brand img').waitFor({state:'visible',timeout:15000});
  for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
    await page.setViewportSize(viewport);await page.locator('[data-tab-target=realms]').click();
    const ok=await page.evaluate(()=>document.querySelector('.sidebar-brand img').naturalWidth>0&&document.querySelector('[data-tab-target=realms]').classList.contains('active')&&document.documentElement.scrollWidth<=innerWidth);assert.ok(ok);
  }
  phase='sign-out UI race under delayed actual passkey list';
  let releaseList, pendingList=false, signoutPosts=0;
  const listGate=new Promise(resolve=>{releaseList=resolve;});
  page.on('request',r=>{if(new URL(r.url()).pathname==='/api/auth/sign-out'&&r.method()==='POST')signoutPosts++;});
  await context.route(`${local}/api/auth/passkey/list-user-passkeys`,async route=>{
    pendingList=true;
    await listGate;
    await route.continue().catch(()=>{});
  });
  await page.getByRole('link',{name:'Account security'}).click();
  await page.waitForURL(url=>url.pathname==='/account'&&url.searchParams.get('returnTo')==='/account');
  await page.locator('#sign-out').waitFor({state:'visible',timeout:15000});
  for(let i=0;i<100&&!pendingList;i++) await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(pendingList,true);
  await page.locator('#sign-out').click();
  await page.waitForURL(url=>url.pathname==='/sign-in',{timeout:15000});
  assert.equal(signoutPosts,1);
  console.log('Sign-out works while passkey list pending: exactly one actual sign-out POST and navigation to sign-in.');
  releaseList();
  await context.unroute(`${local}/api/auth/passkey/list-user-passkeys`);

  phase='passkey challenge and fresh MFA';
  phase='sign-out session cleared';
  await page.waitForURL(url=>url.pathname==='/sign-in',{timeout:15000});assert.equal(await session(),null);
  console.log('Actual sign-out session cleared.');
  phase='passkey sign-in button and challenge';
  await page.goto(`${local}/sign-in?returnTo=%2Faccount`);await page.locator('#passkey-sign-in').waitFor({state:'visible',timeout:15000});await page.locator('#passkey-sign-in').click();
  phase='passkey factor challenge visible';
  await page.locator('#code').waitFor({state:'visible',timeout:15000});assert.notEqual((await session())?.session?.twoFactorVerified,true);assert.equal(await admin(),403);
  phase='wrong MFA denied';
  const current=await otp();await page.locator('#code').fill(current==='000000'?'111111':'000000');
  const [invalid]=await Promise.all([page.waitForResponse(r=>['/api/auth/managed/step-up','/api/auth/two-factor/verify-totp'].includes(new URL(r.url()).pathname)),page.locator('#verify button[type=submit]').click()]);assert.ok(invalid.status()>=400);assert.equal(await admin(),403);
  await new Promise(resolve=>setTimeout(resolve,Math.max(1000,31000-Date.now()%30000)));
  phase='valid fresh MFA accepted';
  await page.locator('#code').fill(await otp());const [valid]=await Promise.all([page.waitForResponse(r=>['/api/auth/managed/step-up','/api/auth/two-factor/verify-totp'].includes(new URL(r.url()).pathname)),page.locator('#verify button[type=submit]').click()]);assert.ok(valid.ok());await page.waitForURL(url=>['/account','/admin'].includes(url.pathname));assert.equal((await session()).session.twoFactorVerified,true);assert.equal(await admin(),200);
  assert.equal(externalRequests,0);assert.equal(errors.length,0);console.log('Actual resident passkey, additional MFA, identity audit and responsive portal passed');
  await cdp.send('WebAuthn.removeVirtualAuthenticator',{authenticatorId});await context.close();await browser.close();browser=null;
  await new Promise(resolve=>server.close(resolve));server=null;await service.close();service=null;
  phase='exact fixture retirement';
  const retired=await worker.fetch(req('retire',retire),env);assert.equal(retired.status,200);assert.equal((await retired.json()).state,'retired');
  service=makeService();
  const counts=await service.pool.query('select (select count(*)::int from "user" where "emailVerified"=true) active_users,(select count(*)::int from "user" where id=$1 and "emailVerified"=false) retired_tombstone,(select count(*)::int from "account" where "userId"=$1) credentials,(select count(*)::int from "session" where "userId"=$1) sessions,(select count(*)::int from "passkey" where "userId"=$1) passkeys,(select count(*)::int from "twoFactor" where "userId"=$1) factors,(select count(*)::int from "managedIdentityAdmin" where "userId"=$1) admins,(select count(*)::int from "managedRealm" where id=$2) realms,(select count(*)::int from "oauthClient" where "clientId"=$3) clients,(select count(*)::int from evaluation_step_up_attempts where user_id=$1) step_up_attempts,(select count(*)::int from "managedIdentityAudit" where "actorId"=$1) retained_audit',[userId,realmId,clientId]);
  assert.equal(counts.rows[0].active_users,4);assert.equal(counts.rows[0].retired_tombstone,1);for(const key of ['credentials','sessions','passkeys','factors','step_up_attempts','admins','realms','clients'])assert.equal(counts.rows[0][key],0);assert.equal(counts.rows[0].retained_audit,1);
  console.log(JSON.stringify({retired:true,counts:counts.rows[0],externalRequests,errors}));
}catch(error){console.log(JSON.stringify({failedPhase:phase,error:error.name,location:error.stack?.split('\n').find(l=>l.includes('preview-fixture-browser-harness.mjs')),statusActual:typeof error.actual==='number'?error.actual:undefined,statusExpected:typeof error.expected==='number'?error.expected:undefined}));process.exitCode=1;}
finally {if(browser)await browser.close();if(server)await new Promise(resolve=>server.close(resolve));if(service)await service.close();await wire.stop();await db.close();}

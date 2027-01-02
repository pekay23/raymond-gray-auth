import {test} from 'node:test';
import pgDriver from 'pg';
import {isolatedSchemaDdl,schema} from '../../scripts/standalone-isolated-schema.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {chromium} from 'playwright';
import * as oidc from 'openid-client';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {createEvaluationAuth} from './auth.mjs';
import {createManagedHandler} from './handler.mjs';
import {createCloudflareWorker} from './cloudflare-worker.mjs';
import {sharedAssets} from './asset-manifest.mjs';
import {realmAccessAllowed} from './control-plane.mjs';
import {proofSubject,proofEmail} from './standalone-proof-access.mjs';

test('local browser uses the finite proof gate for password and essential OIDC', {timeout:90000},async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rgb-')), db=await PGlite.create();
  const pg=new PGLiteSocketServer({db,path:join(dir,'.s.PGSQL.5432'),maxConnections:12});
  const stage='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
  const callback='https://localhost:18443/api/v1/auth/oidc/callback';
  const gate='synthetic-browser-gate-'.repeat(4);
  const env={RG_AUTH_MODE:'preview',AUTH_CLOUDFLARE_PREVIEW_ORIGIN:stage,STAGING_ACCESS_TOKEN:'original',
    STANDALONE_PROOF_GATE:gate,STANDALONE_PROOF_FROM:new Date(Date.now()-1000).toISOString(),
    STANDALONE_PROOF_UNTIL:new Date(Date.now()+600000).toISOString()};
  const OriginalPool=pgDriver.Pool;
  pgDriver.Pool=class extends OriginalPool {
    constructor(options){super({...options,options:`-c search_path=${schema}`});}
  };
  let local,service,browser,worker,handler;
  const server=createServer(async (incoming,outgoing)=>{
    try {
      if(!local || incoming.headers.host!==new URL(local).host) return outgoing.writeHead(400).end();
      const url=new URL(incoming.url,stage);
      const chunks=[];for await(const chunk of incoming)chunks.push(chunk);
      const body=Buffer.concat(chunks);
      const response=await worker.fetch(new Request(url,{method:incoming.method,headers:incoming.headers,
        ...(body.length?{body}:{})}),env);
      outgoing.statusCode=response.status;
      for(const [key,value] of response.headers) {
        if(key==='set-cookie')continue;
        outgoing.setHeader(key,key==='location'?value.replace(stage,local):value);
      }
      const cookies=response.headers.getSetCookie();if(cookies.length)outgoing.setHeader('set-cookie',cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    }catch {outgoing.writeHead(500).end();}
  });
  try {
    const ddl=(await isolatedSchemaDdl()).replaceAll('(current_database()=\'postgres\' and current_user=\'postgres\' and current_schema()=\'public\')',
      `(current_database()='postgres' and current_user='postgres' and current_schema()='${schema}')`);
    await db.exec(`begin;${ddl}commit;set search_path=${schema},pg_catalog;`);
    await pg.start();
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    local=`http://localhost:${server.address().port}`;
    service=createEvaluationAuth({IDENTITY_EVALUATION_ORIGIN:local,
      IDENTITY_EVALUATION_DATABASE_URL:`postgresql://synthetic:synthetic@127.0.0.1/identity_evaluation?host=${encodeURIComponent(dir)}`},
    {requireMfa:true,proofOnly:true,clientPrivileges:async()=>false});
    const ctx=await service.auth.$context;
    const user=await ctx.internalAdapter.createUser({id:proofSubject,name:'Synthetic proof',email:proofEmail,emailVerified:true});
    const actor=await ctx.internalAdapter.createUser({name:'Synthetic actor',email:'actor@example.test',emailVerified:false,banned:true});
    await service.pool.query('insert into "managedIdentityAdmin" ("userId","createdBy") values ($1,$2)',[user.id,actor.id]);
    const password='synthetic-browser-password-123';
    await ctx.internalAdapter.createAccount({userId:user.id,providerId:'credential',accountId:user.id,password:await ctx.password.hash(password)});
    const client='rg-standalone-login-proof-v1',realm='rg-standalone-login-proof-realm-v1';
    await ctx.adapter.create({model:'oauthClient',data:{clientId:client,redirectUris:[callback],
      tokenEndpointAuthMethod:'none',applicationType:'native',grantTypes:['authorization_code'],responseTypes:['code'],
      scopes:['openid'],skipConsent:false,requirePKCE:true,name:'Synthetic proof application'}});
    await service.pool.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$1,$1,$2)',[realm,user.id]);
    await service.pool.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)',[realm,client,user.id]);
    await service.pool.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$2)',[realm,user.id]);
    assert.equal(await realmAccessAllowed({pool:service.pool,clientId:client,userId:user.id}),true);
    handler=createManagedHandler({auth:service.auth,pool:service.pool,origin:local,digestKey:'synthetic-test-digest'});
    const assets={fetch:async request=>{
      const path=new URL(request.url).pathname;
      if(path==='/admin.html')return new Response(await readFile(new URL('./web/admin.html',import.meta.url)),{headers:{'content-type':'text/html'}});
      if(path==='/index.html')return new Response(await readFile(new URL('./web/index.html',import.meta.url)),{headers:{'content-type':'text/html'}});
      const entry=sharedAssets.get(path);
      if(!entry)return new Response(null,{status:404});
      const [file,type]=entry;
      const source=['admin.js','sign-in.js','portal.js','auth-shell.css'].includes(file.split('/').at(-1))?`web/client/${file.split('/').at(-1)}`:file;
      return new Response(await readFile(new URL(`./${source}`,import.meta.url)),{headers:{'content-type':type}});
    }};
    env.ASSETS=assets;
    worker=createCloudflareWorker({createService:(_env,_origin,options)=>{
      assert.equal(options.proofOnly,true);
      return {...service,close:async()=>{}};
    },createHandler:()=>async request=>{
      const url=new URL(request.url);
      const headers=new Headers(request.headers);
      return handler(new Request(local+url.pathname+url.search,{method:request.method,headers,
        ...(['GET','HEAD'].includes(request.method)?{}:{body:await request.arrayBuffer()})}));
    }});
    const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:undefined});
    const context=await browser.newContext({serviceWorkers:'block'});
    let callbackUrl;
    await context.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin===new URL(callback).origin && url.pathname===new URL(callback).pathname) {
        callbackUrl=url;return route.fulfill({status:200,body:'Synthetic callback'});
      }
      if(url.origin!==local)return route.abort();
      return route.continue({headers:{...route.request().headers(),'x-rg-standalone-proof-token':gate}});
    });
    const page=await context.newPage(), paths=[];
    page.on('framenavigated',frame=>{if(frame===page.mainFrame())paths.push(new URL(frame.url()).pathname);});
    async function login() {
      await page.locator('#email').fill(proofEmail);await page.locator('#password').fill(password);
      await page.locator('#login button[type=submit]').click();
    }
    await page.goto(`${local}/`);await login();
    await page.waitForURL(`${local}/account`);
    assert.ok(!paths.includes('/mfa'));
    await page.evaluate(()=>fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
    const customFetch=async(input,init={})=>{
      const r=new Request(input,init);assert.equal(new URL(r.url).origin,local);
      const h=new Headers(r.headers);h.set('x-rg-standalone-proof-token',gate);
      return fetch(new Request(r,{headers:h,redirect:'error'}));
    };
    const configuration=await oidc.discovery(new URL(`${local}/api/auth`),client,undefined,oidc.None(),
      {[oidc.customFetch]:customFetch,execute:[oidc.allowInsecureRequests]});
    oidc.enableNonRepudiationChecks(configuration);
    const verifier=oidc.randomPKCECodeVerifier(),state=oidc.randomState(),nonce=oidc.randomNonce();
    const authorization=oidc.buildAuthorizationUrl(configuration,{redirect_uri:callback,scope:'openid',state,nonce,
      code_challenge:await oidc.calculatePKCECodeChallenge(verifier),code_challenge_method:'S256',
      acr_values:'urn:raymond-gray:auth:mfa',max_age:'300',prompt:'login',
      claims:JSON.stringify({id_token:{acr:{essential:true,values:['urn:raymond-gray:auth:mfa']}}})});
    await page.goto(authorization.href);await login();
    await page.locator('#enroll').waitFor();await page.locator('#enroll-password').fill(password);
    await page.locator('#enroll button[type=submit]').click();
    await page.locator('#setup').waitFor();
    const otp=createOTP(new TextDecoder().decode(base32.decode(await page.locator('#setup-key').innerText())));
    await page.locator('#setup-code').fill(await otp.totp());await page.locator('#confirm button[type=submit]').click();
    await page.locator('#backup-codes-saved').check();await page.locator('#finish-enrollment').click();
    if(await page.locator('#verify').isVisible()) {
      await page.locator('#code').fill(await otp.totp());await page.locator('#verify button[type=submit]').click();
    }
    await page.locator('#accept').click();await page.waitForURL(url=>url.origin===new URL(callback).origin);
    assert.ok(callbackUrl);
    const tokens=await oidc.authorizationCodeGrant(configuration,callbackUrl,{expectedState:state,expectedNonce:nonce,pkceCodeVerifier:verifier,idTokenExpected:true});
    assert.equal(tokens.claims().sub,proofSubject);
    assert.equal(tokens.claims().acr,'urn:raymond-gray:auth:mfa');
    assert.ok(tokens.claims().amr.includes('mfa'));
    await page.goto(`${local}/account`);
    await page.evaluate(()=>fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
    await page.goto(`${local}/sign-in`);await login();
    await page.locator('#code').waitFor();
    await page.locator('#code').fill(await otp.totp());
    await page.locator('#verify button[type=submit]').click();
    await page.waitForURL(`${local}/account`);
    await page.evaluate(()=>fetch('/api/auth/sign-out',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}));
    await page.goto(`${local}/sign-in?returnTo=%2Fadmin`);await login();
    await page.locator('#code').waitFor();
    await page.locator('#code').fill(await otp.totp());
    await page.locator('#verify button[type=submit]').click();
    await page.waitForURL(`${local}/admin`);
    await page.locator('#console').waitFor({state:'visible'});
    const eligible=await page.evaluate(async()=>{const r=await fetch('/api/auth/managed/admin/eligibility');return r.ok && (await r.json()).eligible===true;});
    assert.equal(eligible,true);
  } finally {
    pgDriver.Pool=OriginalPool;
    if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));
    if(service)await service.close();await pg.stop().catch(()=>{});await db.close();await rm(dir,{recursive:true,force:true});
  }
});

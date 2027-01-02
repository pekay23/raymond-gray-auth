import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {createEvaluationAuth} from './auth.mjs';
import {createEvaluationHandler} from './handler.mjs';
import {createCloudflareWorker} from './cloudflare-worker.mjs';
import {syntheticStepUpSchema} from './step-up.mjs';
import {sharedAssets} from './asset-manifest.mjs';

test('standalone sign-in reaches only the allowed portal after verification', {timeout:120000},async()=>{
  const directory=await mkdtemp('/tmp/rg-landing-');
  const db=await PGlite.create();
  const socket=new PGLiteSocketServer({db,path:join(directory,'.s.PGSQL.5432')});
  const url=new URL('postgresql://synthetic:synthetic@127.0.0.1/identity_evaluation');
  url.searchParams.set('host',directory);
  let origin,service,handler,browser,started=false;
  // Exercise the actual production entry routing without contacting its origin.
  const publicOrigin='https://auth.raymond-gray.org';
  const entryWorker=createCloudflareWorker({createService:()=>{throw Error('root must not open a database');}});
  const server=createServer(async(incoming,outgoing)=>{
    try{
      if(!origin||incoming.headers.host!==new URL(origin).host)return outgoing.writeHead(400).end();
      const requestUrl=new URL(incoming.url,origin);
      if(incoming.method==='GET'&&requestUrl.pathname==='/'){
        const entry=await entryWorker.fetch(new Request(`${publicOrigin}/${requestUrl.search}`),{
          RG_AUTH_MODE:'production',AUTH_PUBLIC_URL:publicOrigin,
        });
        const location=entry.headers.get('location');
        assert.equal(location,`${publicOrigin}/sign-in`);
        return outgoing.writeHead(entry.status,{location:new URL(location).pathname}).end();
      }
      if(incoming.method==='GET'&&['/sign-in','/mfa','/account','/admin','/consent'].includes(requestUrl.pathname)){
        outgoing.setHeader('content-type','text/html; charset=utf-8');
        return outgoing.end(await readFile(new URL(requestUrl.pathname==='/admin'?'./web/admin.html':'./web/index.html',import.meta.url)));
      }
      if(incoming.method==='GET'&&sharedAssets.has(requestUrl.pathname)){
        const [path,type]=sharedAssets.get(requestUrl.pathname);
        const source=['admin.js','sign-in.js','portal.js','auth-shell.css'].includes(path.split('/').at(-1))
          ? `web/client/${path.split('/').at(-1)}` : path;
        outgoing.setHeader('content-type',type);
        return outgoing.end(await readFile(new URL(source,import.meta.url)));
      }
      if(!requestUrl.pathname.startsWith('/api/auth/'))return outgoing.writeHead(404).end();
      const chunks=[];for await(const chunk of incoming)chunks.push(chunk);
      const body=Buffer.concat(chunks);
      const response=await handler(new Request(requestUrl,{method:incoming.method,headers:incoming.headers,...(body.length?{body}:{})}));
      outgoing.statusCode=response.status;
      for(const [key,value] of response.headers)if(key!=='set-cookie')outgoing.setHeader(key,value);
      const cookies=response.headers.getSetCookie();if(cookies.length)outgoing.setHeader('set-cookie',cookies);
      outgoing.end(Buffer.from(await response.arrayBuffer()));
    }catch{outgoing.writeHead(500).end();}
  });
  try{
    await socket.start();started=true;
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    origin=`http://localhost:${server.address().port}`;
    service=createEvaluationAuth({IDENTITY_EVALUATION_ORIGIN:origin,IDENTITY_EVALUATION_DATABASE_URL:url.href},{requireMfa:true});
    const context=await service.auth.$context;await context.runMigrations();
    await service.pool.query(syntheticStepUpSchema);
    await service.pool.query(await readFile(new URL('./migrations/002_identity_control_plane.sql',import.meta.url),'utf8'));
    const user=await context.internalAdapter.createUser({name:'Synthetic',email:'landing@example.test',emailVerified:true});
    const password='synthetic-landing-password';
    await context.internalAdapter.createAccount({userId:user.id,providerId:'credential',accountId:user.id,password:await context.password.hash(password)});
    await service.pool.query('insert into "managedIdentityAdmin"("userId","createdBy") values($1,$1)',[user.id]);
    handler=createEvaluationHandler({auth:service.auth,pool:service.pool,origin,digestKey:'synthetic-landing-digest'});
    const post=(path,body,cookie='')=>service.auth.handler(new Request(`${origin}/api/auth/${path}`,{
      method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify(body),
    }));
    const initial=await post('sign-in/email',{email:user.email,password});assert.equal(initial.status,200);
    const cookie=initial.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const setup=await post('two-factor/enable',{password},cookie);assert.equal(setup.status,200);
    const secret=new TextDecoder().decode(base32.decode(new URL((await setup.json()).totpURI).searchParams.get('secret')));
    const otp=createOTP(secret);
    assert.equal((await post('two-factor/verify-totp',{code:await otp.totp()},cookie)).status,200);
    const chrome='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    browser=await chromium.launch({executablePath:existsSync(chrome)?chrome:undefined});
    for(const [entry,destination] of [['/','/account'],['/?next=https%3A%2F%2Fexample.test','/account'],['/sign-in?returnTo=%2Faccount','/account'],
      ['/sign-in?returnTo=%2Fadmin','/admin'],['/sign-in?returnTo=https%3A%2F%2Fexample.test','/account']]){
      const page=await browser.newPage();await page.goto(`${origin}${entry}`);
      await page.locator('#email').fill(user.email);await page.locator('#password').fill(password);
      await page.locator('#login button[type=submit]').click();
      await page.locator('#code').fill(await otp.totp());await page.locator('#verify button[type=submit]').click();
      await page.waitForURL(value=>value.pathname===destination);
      if(destination==='/admin'){
        const eligibility=await page.request.get(`${origin}/api/auth/managed/admin/eligibility`);
        assert.equal((await eligibility.json()).eligible,true);
        await service.pool.query('delete from "managedIdentityAdmin" where "userId"=$1',[user.id]);
        const denied=await page.request.get(`${origin}/api/auth/managed/admin/eligibility`);
        assert.equal((await denied.json()).eligible,false);
        assert.equal((await page.request.get(`${origin}/api/auth/managed/admin/users`)).status(),403);
        await service.pool.query('insert into "managedIdentityAdmin"("userId","createdBy") values($1,$1)',[user.id]);
      }
      await page.close();
    }
    // Simulate a trusted social-provider callback after creating a real local
    // MFA session. No external Google endpoint or credentials are used.
    const social=await browser.newPage();
    await social.route('**/api/auth/managed/capabilities',async route=>{
      const response=await route.fetch();
      const data=await response.json();
      await route.fulfill({response,json:{...data,providers:['google']}});
    });
    await social.route('**/api/auth/sign-in/social',async route=>{
      const request=social.context().request;
      const login=await request.post(`${origin}/api/auth/sign-in/email`,{
        headers:{origin},data:{email:user.email,password},
      });
      assert.equal(login.status(),200);
      assert.equal((await login.json()).twoFactorRedirect,true);
      const verify=await request.post(`${origin}/api/auth/two-factor/verify-totp`,{
        headers:{origin},data:{code:await otp.totp()},
      });
      assert.equal(verify.status(),200);
      // A social-provider session does not itself prove a fresh TOTP check.
      await service.pool.query('update "session" set "twoFactorVerified"=false, "twoFactorVerifiedAt"=null where "userId"=$1',[user.id]);
      await route.fulfill({json:{url:`${origin}/mfa`,redirect:true}});
    });
    await social.goto(`${origin}/sign-in`);
    await social.locator('#google-sign-in').click();
    await social.waitForURL(value=>value.pathname==='/mfa');
    await social.locator('#verify').waitFor({state:'visible'});
    await social.locator('#code').fill(await otp.totp());
    await social.locator('#verify button[type=submit]').click();
    await social.waitForURL(value=>value.pathname==='/account');
    await social.close();
    const unauth=await browser.newContext();
    const denied=await unauth.request.get(`${origin}/api/auth/managed/admin/eligibility`);
    assert.equal((await denied.json()).eligible,false);
    assert.equal((await unauth.request.get(`${origin}/api/auth/managed/admin/users`)).status(),403);
    await unauth.close();
  }finally{
    if(browser)await browser.close();
    await new Promise(resolve=>server.close(resolve));
    if(service)await service.close();
    if(started)await socket.stop();
    await db.close();await rm(directory,{recursive:true,force:true});
  }
});

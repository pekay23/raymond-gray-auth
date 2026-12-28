import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {createEvaluationAuth} from './auth.mjs';
import {createCloudflareWorker} from './cloudflare-worker.mjs';

const canonical='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const fixtureOrigin='http://127.0.0.1:4300';
const env={RG_AUTH_MODE:'preview',AUTH_CLOUDFLARE_PREVIEW_ORIGIN:canonical,STAGING_ACCESS_TOKEN:'synthetic-fixture-token'};
// This test-only factory can only connect to isolated local PostgreSQL wire fixture.
// No loopback exception or environment is included in the release Worker factory.
test('Cloudflare request wrapper carries actual synthetic Better Auth session and MFA across independently closed pools', {timeout:60000}, async()=>{
  const db=await PGlite.create(); const postgres=new PGLiteSocketServer({db,host:'127.0.0.1',port:55447,maxConnections:16});
  let started=false,seed,created=0,closed=0;
  const evaluation={IDENTITY_EVALUATION_ORIGIN:fixtureOrigin,IDENTITY_EVALUATION_DATABASE_URL:'postgresql://synthetic:synthetic@127.0.0.1:55447/identity_evaluation'};
  try {
    await postgres.start();started=true;
    seed=createEvaluationAuth(evaluation,{requireMfa:true});const context=await seed.auth.$context;await context.runMigrations();const user=await context.internalAdapter.createUser({name:'Synthetic',email:'fixture@example.test',emailVerified:true});await context.internalAdapter.createAccount({userId:user.id,providerId:'credential',accountId:user.id,password:await context.password.hash('synthetic-password-123')});
    await seed.close();seed=null;
    const worker=createCloudflareWorker({createService:()=>{const service=createEvaluationAuth(evaluation,{requireMfa:true});created++;const close=service.close;return {...service,close:async()=>{await close();closed++;}};},createHandler:({auth})=>async request=>{
      // Test adapter rewrites only canonical synthetic requests to the locally guarded origin.
      const target=new URL(new URL(request.url).pathname+new URL(request.url).search,fixtureOrigin);
      const headers=new Headers(request.headers);headers.set('origin',fixtureOrigin);
      return auth.handler(new Request(target,{method:request.method,headers,...(['GET','HEAD'].includes(request.method)?{}:{body:await request.arrayBuffer()})}));
    }});
    const post=(path,body,cookie='')=>worker.fetch(new Request(`${canonical}/api/auth/${path}`,{method:'POST',headers:{'content-type':'application/json','x-rg-staging-token':env.STAGING_ACCESS_TOKEN,cookie},body:JSON.stringify(body)}),env);
    const get=(path,cookie='')=>worker.fetch(new Request(`${canonical}/api/auth/${path}`,{headers:{'x-rg-staging-token':env.STAGING_ACCESS_TOKEN,cookie}}),env);
    const cookies=response=>response.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const anon=await worker.fetch(new Request(`${canonical}/api/auth/get-session`),env);assert.equal(anon.status,404);assert.equal(created,0);
    const signup=await post('sign-up/email',{name:'Denied',email:'denied@example.test',password:'synthetic-password-123'});assert.equal(signup.status,400);
    const login=await post('sign-in/email',{email:'fixture@example.test',password:'synthetic-password-123'});assert.equal(login.status,200);const sessionCookie=cookies(login);assert.ok(sessionCookie);assert.equal((await (await get('get-session',sessionCookie)).json()).user.id,user.id);
    const enable=await post('two-factor/enable',{password:'synthetic-password-123'},sessionCookie);assert.equal(enable.status,200);const {totpURI}=await enable.json();const secret=new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret')));
    const enrollment=await post('two-factor/verify-totp',{code:await createOTP(secret).totp()},sessionCookie);assert.equal(enrollment.status,200);
    const nextLogin=await post('sign-in/email',{email:'fixture@example.test',password:'synthetic-password-123'});assert.equal((await nextLogin.json()).twoFactorRedirect,true);const pending=cookies(nextLogin);assert.equal(await (await get('get-session',pending)).json(),null);
    const correct=await post('two-factor/verify-totp',{code:await createOTP(secret).totp()},pending);assert.equal(correct.status,200);assert.equal((await (await get('get-session',cookies(correct))).json()).user.id,user.id);assert.equal(created,closed);assert.ok(created>=8);
  }finally{if(seed)await seed.close();if(started)await postgres.stop();await db.close();}
});

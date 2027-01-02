import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PGlite} from '@electric-sql/pglite';
import {PGLiteSocketServer} from '@electric-sql/pglite-socket';
import {base32} from '@better-auth/utils/base32';
import {createOTP} from '@better-auth/utils/otp';
import {createEvaluationAuth} from './auth.mjs';
import {createCloudflareWorker} from './cloudflare-worker.mjs';
import {proofGateMatches,proofSubject,proofEmail} from './standalone-proof-access.mjs';

const origin='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const gate='synthetic-proof-gate-'.repeat(4);
const now=Date.now();
const env={RG_AUTH_MODE:'preview',AUTH_CLOUDFLARE_PREVIEW_ORIGIN:origin,
  STAGING_ACCESS_TOKEN:'original-synthetic-gate',STANDALONE_PROOF_GATE:gate,
  STANDALONE_PROOF_FROM:new Date(now-1000).toISOString(),STANDALONE_PROOF_UNTIL:new Date(now+300000).toISOString()};
const req=(url=origin,token=gate)=>new Request(url,{headers:{'x-rg-standalone-proof-token':token}});

test('finite proof gate is staging-only and fails closed without the exact secret and time window',async()=>{
  assert.equal(await proofGateMatches(req(),env,now),true);
  for(const [request,config,time] of [
    [req(origin,'wrong'),env,now],[req('https://auth.raymond-gray.org'),env,now],
    [req(),{...env,RG_AUTH_MODE:'production'},now],[req(),{...env,STANDALONE_PROOF_GATE:''},now],
    [req(),env,now+300001],[req(),env,now-2000],
    [req(),{...env,STANDALONE_PROOF_UNTIL:new Date(now+7200000).toISOString()},now],
    [req(),{...env,STANDALONE_PROOF_FROM:'invalid'},now],
  ]) assert.equal(await proofGateMatches(request,config,time),false);
  let calls=0;
  const worker=createCloudflareWorker({createService:()=>{calls++;throw Error();}});
  assert.equal((await worker.fetch(new Request(`${origin}/evaluation/capabilities`,{headers:{'x-rg-standalone-proof-token':gate}}),env)).status,404);
  assert.equal((await worker.fetch(new Request(`${origin}/api/auth/managed/admin/users`,{headers:{'x-rg-standalone-proof-token':gate}}),env)).status,404);
  assert.equal(calls,0);
});

test('real Better Auth restricts proof to the synthetic subject including signed pending MFA', {timeout:60000}, async()=>{
  const dir=await mkdtemp(join(tmpdir(),'rgp-'));
  const db=await PGlite.create();
  const server=new PGLiteSocketServer({db,path:join(dir,'.s.PGSQL.5432'),maxConnections:8});
  let normal,restricted;
  try {
    await server.start();
    const config={IDENTITY_EVALUATION_ORIGIN:'http://127.0.0.1:4300',
      IDENTITY_EVALUATION_DATABASE_URL:`postgresql://synthetic:synthetic@127.0.0.1/identity_evaluation?host=${encodeURIComponent(dir)}`};
    normal=createEvaluationAuth(config,{requireMfa:true});
    const context=await normal.auth.$context;await context.runMigrations();
    const user=await context.internalAdapter.createUser({id:proofSubject,name:'Synthetic proof',email:proofEmail,emailVerified:true});
    assert.equal(user.id,proofSubject);
    const other=await context.internalAdapter.createUser({name:'Other synthetic',email:'other@example.test',emailVerified:true});
    const password='synthetic-password-12345';
    for(const u of [user,other]) await context.internalAdapter.createAccount({
      userId:u.id,providerId:'credential',accountId:u.id,password:await context.password.hash(password)});
    restricted=createEvaluationAuth(config,{requireMfa:true,proofOnly:true});
    const base=config.IDENTITY_EVALUATION_ORIGIN;
    const post=(auth,path,body,cookie='')=>auth.handler(new Request(`${base}/api/auth/${path}`,{
      method:'POST',headers:{origin:base,'content-type':'application/json',cookie},body:JSON.stringify(body)}));
    const cookies=r=>r.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    assert.equal((await post(restricted.auth,'sign-in/email',{email:other.email,password})).status,403);
    const foreign=await post(normal.auth,'sign-in/email',{email:other.email,password});
    assert.equal(foreign.status,200);
    const foreignSession=await restricted.auth.handler(new Request(`${base}/api/auth/get-session`,{headers:{cookie:cookies(foreign)}}));
    assert.equal(foreignSession.status,403);
    const login=await post(restricted.auth,'sign-in/email',{email:proofEmail,password});
    assert.equal(login.status,200);const session=cookies(login);
    const enabled=await post(restricted.auth,'two-factor/enable',{password},session);
    assert.equal(enabled.status,200);
    const {totpURI}=await enabled.json();
    const otp=createOTP(new TextDecoder().decode(base32.decode(new URL(totpURI).searchParams.get('secret'))));
    assert.equal((await post(restricted.auth,'two-factor/verify-totp',{code:await otp.totp()},session)).status,200);
    const pending=await post(restricted.auth,'sign-in/email',{email:proofEmail,password});
    assert.equal((await pending.json()).twoFactorRedirect,true);
    assert.equal((await post(restricted.auth,'two-factor/verify-totp',{code:await otp.totp()},cookies(pending))).status,200);
    const foreignPending=await post(restricted.auth,'two-factor/verify-totp',{code:'123456'},'');
    assert.equal(foreignPending.status,403);
    assert.equal((await post(restricted.auth,'sign-in/email',{email:proofEmail,password,
      oauth_query:'client_id=foreign&redirect_uri=https%3A%2F%2Fexample.test&response_type=code&code_challenge_method=S256'})).status,403);
    assert.equal((await post(restricted.auth,'sign-up/email',{email:'new@example.test',password,name:'Other'})).status,403);
  } finally {
    if(restricted)await restricted.close();if(normal)await normal.close();
    await server.stop().catch(()=>{});await db.close();await rm(dir,{recursive:true,force:true});
  }
});

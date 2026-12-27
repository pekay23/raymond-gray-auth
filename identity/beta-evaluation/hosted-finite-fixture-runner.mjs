// Manual, approved, isolated stage only. Secrets are generated in this process and sent to Wrangler stdin.
// Never log CLI output, response bodies, URLs with queries, credentials, assertion values, or browser traces.
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { verifyHostedFixture } from './hosted-finite-fixture-browser.mjs';
import { waitForProtectedStage } from './hosted-finite-fixture-readiness.mjs';
const origin='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const account='b92155512e8604bae644ef0e55f94749';
const stage='raymond-gray-auth-staging';
const old='6dcd16f2-ff14-4ff1-bd40-207305dea856';
const priorTemporary='732ff564-98bf-4601-87bf-662df0aea019';
const priorClean='21272575-09c4-4b11-97b4-65827c8a9d2d';
// Independently read back from successful approved inactive upload run 52032572809.
const candidate='bea553ed-904f-456f-a921-02100591d91b';
const candidateEtag='0ec67ecc49c49d17e030c7ac187295499f11a4b204808e4b735d0f09f0d006b8';
const sha=x=>createHash('sha256').update(x).digest('hex');
const config='wrangler.auth-staging.json';
const core='wrangler.auth-staging-core.json';
const expected=['ASSETS','AUTH_CLOUDFLARE_FIXTURE_SCHEMA','AUTH_CLOUDFLARE_PREVIEW_ORIGIN','AUTH_PREVIEW_DATABASE_URL','AUTH_PREVIEW_DIGEST_KEY','AUTH_PREVIEW_SECRET','RG_AUTH_MODE','STAGING_ACCESS_TOKEN'].sort();
const names=['STAGING_TEST_ACCESS_TOKEN','STAGING_TEST_ACCESS_EXPIRES_AT','STAGING_FIXTURE_ID','STAGING_FIXTURE_CREATE_SHA256','STAGING_FIXTURE_RETIRE_SHA256'];
const scope=process.env.CLOUDFLARE_ACCOUNT_ID===account&&!!process.env.CLOUDFLARE_API_TOKEN&&process.env.GITHUB_REPOSITORY==='pekay23/raymond-gray-auth'&&process.env.GITHUB_REF==='refs/heads/codex/auth-final-stage-hosted-review'&&process.env.GITHUB_EVENT_NAME==='workflow_dispatch';
let phase='preflight',configured=false,createAttempted=false,created=false,retired=false,testVersion=null,safeVersion=null,coreVersion=null,success=false;
const update=p=>{phase=p;console.log('Phase:',p);};
const fixtureId=randomUUID(),password=randomBytes(48).toString('base64url'),token=randomBytes(48).toString('base64url'),wrongToken=randomBytes(48).toString('base64url');
const create=JSON.stringify({fixtureId,password}),retire=JSON.stringify({fixtureId});
const clear=Object.fromEntries(names.map(n=>[n,null]));
const base='https://api.cloudflare.com/client/v4/accounts/'+account+'/workers/scripts/'+stage;
async function cf(path,timeout=30000) {
  const r=await fetch(base+path,{headers:{Authorization:'Bearer '+process.env.CLOUDFLARE_API_TOKEN},redirect:'error',signal:AbortSignal.timeout(timeout)});
  if(!r.ok)throw Error('Cloudflare readback failed');const j=await r.json();if(!j.success)throw Error('Cloudflare readback failed');return j.result;
}
const active=async(timeout)=>{const rows=(await cf('/deployments',timeout)).deployments[0].versions;assert.equal(rows.length,1);assert.equal(rows[0].percentage,100);return rows[0].version_id;};
const latest=async()=>(await cf('/versions')).items[0].id;
async function version(id,temp=false,tag,etag) {
  assert.match(id,/^[0-9a-f-]{36}$/);
  const v=await cf('/versions/'+id);assert.equal(v.id,id);
  if(tag)assert.equal(v.annotations?.['workers/tag'],tag);
  if(etag) {
    assert.equal(v.resources.script.etag,etag);
    assert.deepEqual(v.resources.script.named_handlers,[{name:'createPreviewFixtureWorker',handlers:['class']}]);
    assert.deepEqual(v.resources.script_runtime.assets,{html_handling:'none',not_found_handling:'none',serve_directly:false,raw_run_worker_first:true,base_path:'/'});
    assert.equal(v.resources.script_runtime.compatibility_date,'2026-12-23');
  }
  const bindings=v.resources.bindings;assert.deepEqual(bindings.map(b=>b.name).sort(),temp?[...expected,...names].sort():expected);
  for(const b of bindings) {
    if(b.name==='RG_AUTH_MODE')assert.equal(b.text,'preview');
    if(b.name==='AUTH_CLOUDFLARE_PREVIEW_ORIGIN')assert.equal(b.text,origin);
    if(b.name==='AUTH_CLOUDFLARE_FIXTURE_SCHEMA')assert.equal(b.text,'cloudflare_migration_fixture');
    if(b.name==='ASSETS')assert.equal(b.type,'assets');
    if(b.name.startsWith('AUTH_PREVIEW_')||b.name==='STAGING_ACCESS_TOKEN'||names.includes(b.name))assert.equal(b.type,'secret_text');
  }
  return v;
}
function wrang(args,input) {
  const r=spawnSync('bunx',['wrangler@4.176.2',...args],{input,encoding:'utf8',timeout:180000,maxBuffer:16*1024*1024,env:{...process.env,WRANGLER_SEND_METRICS:'false',CI:'true'}});
  if(r.status!==0||r.error)throw Error('Wrangler command failed');
}
async function deploy(id,cfg=config) {
  wrang(['versions','deploy',id+'@100','--config',cfg,'--yes']);
}
async function stageFetch(path,options={}) {
  if(!path.startsWith('/')||path.startsWith('//'))throw Error('Untrusted path');
  return fetch(origin+path,{redirect:'manual',signal:AbortSignal.timeout(45000),...options});
}
async function hook(action,body,gate=token) {
  return stageFetch('/__stage-fixture/'+action,{method:'POST',headers:{'content-type':'application/json',origin,'x-rg-staging-token':gate},body});
}
const signIn=(gate,timeout=10000)=>stageFetch('/sign-in',{signal:AbortSignal.timeout(timeout),...(gate?{headers:{'x-rg-staging-token':gate}}:{})});
async function waitReady(expectedVersion,previousVersion,expectsTemporaryAccess) {
  return waitForProtectedStage({expectedVersion,previousVersion,expectsTemporaryAccess,readActive:active,
    readStatuses:async timeout=>{
      const [anonymous,wrong,temporary]=await Promise.all([signIn(undefined,timeout),signIn(wrongToken,timeout),signIn(token,timeout)]);
      return {anonymous:anonymous.status,wrong:wrong.status,temporary:temporary.status};
    },
    onStatus:status=>console.log(JSON.stringify({readiness:expectsTemporaryAccess?'activate':'deny',...status})),
  });
}
async function checkStatus(label,response,expectedStatus) {
  console.log(JSON.stringify({check:label,status:response.status}));assert.equal(response.status,expectedStatus);return response;
}
async function retireFixture() {
  const r=await hook('retire',retire);
  console.log(JSON.stringify({check:'retire exact fixture',status:r.status}));
  if(r.status===200) {assert.equal((await r.json()).state,'retired');retired=true;console.log('Exact fixture retirement confirmed.');}
  else if(createAttempted)throw Error('Fixture retirement not confirmed');
}
try {
  assert.equal(scope,true);
  assert.match(candidate,/^[0-9a-f-]{36}$/);
  assert.equal(sha(await readFile(config)),'089f44ae1dac96189061f9291677e071d8c2a7ce51d0f832504aa9f3bd36d2ea');
  assert.equal(sha(await readFile(core)),'6d2ebfbff8fe439ea8477601ae4a767931ce4f454e60ecb7a8567f52e25d2387');
  assert.equal(await active(),old);assert.equal(await latest(),candidate);
  await version(old);
  await version(priorTemporary,true,'auth-finite-hosted-test',candidateEtag);
  await version(priorClean,false,'auth-finite-access-removed',candidateEtag);
  await version(candidate,false,'auth-finite-review-b7fd6b9',candidateEtag);
  const subdomain=await cf('/subdomain');assert.equal(subdomain.enabled,true);assert.equal(subdomain.previews_enabled,false);
  await waitReady(old,old,false);
  assert.equal(await latest(),candidate);assert.equal(await active(),old);
  update('install finite staging-only credential on inactive version');
  console.log('Synthetic fixture ID (not a credential):',fixtureId);
  const expiry=new Date(Date.now()+25*60*1000).toISOString();
  const temp={STAGING_TEST_ACCESS_TOKEN:token,STAGING_TEST_ACCESS_EXPIRES_AT:expiry,STAGING_FIXTURE_ID:fixtureId,STAGING_FIXTURE_CREATE_SHA256:sha(create),STAGING_FIXTURE_RETIRE_SHA256:sha(retire)};
  configured=true;
  wrang(['versions','secret','bulk','--config',config,'--tag','auth-finite-hosted-test'],JSON.stringify(temp));
  testVersion=await latest();assert.notEqual(testVersion,candidate);await version(testVersion,true,'auth-finite-hosted-test',candidateEtag);assert.equal(await active(),old);
  update('activate exact finite stage version');
  await deploy(testVersion);
  update('bounded protected staging readiness');
  await waitReady(testVersion,old,true);
  await checkStatus('wrong-token hook denied',await hook('create',create,wrongToken),404);
  await checkStatus('altered-body hook denied',await hook('create',JSON.stringify({fixtureId,password,extra:true})),404);
  update('create exact isolated synthetic fixture');
  createAttempted=true;const result=await hook('create',create);
  await checkStatus('fixture create',result,200);created=true;assert.equal((await result.json()).state,'created');
  const retry=await hook('create',create);await checkStatus('fixture idempotent replay',retry,200);assert.equal((await retry.json()).state,'already-created');
  await verifyHostedFixture({fixtureId,password,token,phase:update});
  success=true;
} catch(error) {
  console.log(JSON.stringify({failedPhase:phase,error:error.name}));
} finally {
  if(configured) {
    try {
      update('retire fixture if activated and remove temporary access');
      const current=await active();
      const last=await latest();
      if(!testVersion && last!==candidate) {await version(last,true,'auth-finite-hosted-test',candidateEtag);testVersion=last;}
      if(createAttempted&&current===testVersion) await retireFixture();
      if(createAttempted&&!retired)throw Error('Unretired fixture');
      assert.ok(current===old||current===testVersion);
      assert.ok(await latest()===candidate||await latest()===testVersion);
      if(await latest()===testVersion) {
        wrang(['versions','secret','bulk','--config',config,'--tag','auth-finite-access-removed'],JSON.stringify(clear));
        safeVersion=await latest();await version(safeVersion,false,'auth-finite-access-removed',candidateEtag);
      }
      if(success&&retired) {
        update('upload exact validated non-hook core stage');
        // Assets and core bundle were independently verified before credentials were introduced.
        wrang(['versions','upload','--config',core,'--keep-vars','--tag','auth-stage-verified-b7fd6b9']);
        coreVersion=await latest();await version(coreVersion,false,'auth-stage-verified-b7fd6b9');await deploy(coreVersion,core);
        await waitReady(coreVersion,testVersion,false);
        await checkStatus('retired hook denied',await hook('create',create),404);
        console.log('Verified protected core stage active:',coreVersion);
      } else {
        update('restore original stage');
        if(await active()!==old)await deploy(old);
        await waitReady(old,testVersion??old,false);
      }
      assert.equal(await active(),success?coreVersion:old);
      await version(await active());
      await version(await latest());
    } catch(error) {
      success=false;console.log(JSON.stringify({cleanupFailed:phase,error:error.name,fixtureId,createAttempted,created,retired}));
      // Exposure must be shut even if a fixture retirement is blocked. Old version is known to have no temporary bindings.
      try {const current=await active();if(current===testVersion||current===safeVersion||current===coreVersion||current===old) {if(current!==old)await deploy(old);await waitReady(old,current===old?(testVersion??old):current,false);console.log('Original stage restored after cleanup failure.');}else {console.log('Unexpected active stage version; no overwrite, independent operator check required.');}}catch {console.log('Original stage rollback needs immediate independent operator check.');}
    }
  }
}
if(!success||!retired)process.exitCode=1;

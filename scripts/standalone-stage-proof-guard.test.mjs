import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {authorize,branch,candidate,deploymentVersion,validateBindings,rollbackAction} from './standalone-stage-proof-guard.mjs';
const a='11111111-1111-1111-1111-111111111111', b='22222222-2222-2222-2222-222222222222', c='33333333-3333-3333-3333-333333333333';
const now=Date.now(), sha='a'.repeat(40), nonce='b'.repeat(32);
const valid={ref:branch,repository:'pekay23/raymond-gray-auth',event:'workflow_dispatch',requested:candidate,
  approvedSha:sha,workflowSha:sha,nonce,approvedNonce:nonce,expires:new Date(now+1800000).toISOString(),
  actor:'reviewer',triggeringActor:'reviewer',approvedActor:'reviewer',now};
test('requires fresh exact owner opt-in and dispatch ref',()=>{
  authorize(valid);
  for(const change of [{ref:'refs/heads/main'},{event:'push'},{requested:'other'},{approvedSha:'c'.repeat(40)},
    {nonce:'bad'},{approvedNonce:''},{actor:'other'},{triggeringActor:'other'},{approvedActor:''},
    {expires:new Date(now-1).toISOString()},{expires:new Date(now+3600001).toISOString()}])
    assert.throws(()=>authorize({...valid,...change}));
});
test('only a single active version and known rollback target are accepted',()=>{
  assert.equal(deploymentVersion([{created_on:'2026-01-01',versions:[{version_id:a,percentage:100}]}]),a);
  assert.throws(()=>deploymentVersion([{created_on:'2026-01-01',versions:[{version_id:a,percentage:50}]}]));
  assert.equal(rollbackAction(a,a,b),'none');assert.equal(rollbackAction(b,a,b),'rollback');
  assert.throws(()=>rollbackAction(c,a,b));
});
test('rejects extra or missing staging bindings',()=>{
  const bindings=['ASSETS','RG_AUTH_MODE','AUTH_CLOUDFLARE_PREVIEW_ORIGIN','AUTH_CLOUDFLARE_FIXTURE_SCHEMA',
    'AUTH_PREVIEW_DATABASE_URL','AUTH_PREVIEW_DIGEST_KEY','AUTH_PREVIEW_SECRET','STAGING_ACCESS_TOKEN']
    .map(name=>({name,type:name==='ASSETS'?'assets':name.startsWith('AUTH_PREVIEW_')||name==='STAGING_ACCESS_TOKEN'?'secret_text':'plain_text'}));
  validateBindings(bindings);
  assert.throws(()=>validateBindings([...bindings,{name:'PRODUCTION_DB',type:'secret_text'}]));
  assert.throws(()=>validateBindings(bindings.slice(1)));
  assert.throws(()=>validateBindings(bindings.map(b=>b.name==='STAGING_ACCESS_TOKEN'?{...b,name:'AUTH_STAGING_ACCESS_TOKEN'}:b)));
  assert.throws(()=>validateBindings(bindings.map(b=>b.name==='AUTH_PREVIEW_SECRET'?{...b,type:'plain_text'}:b)));
});

test('one approval can only be used by its first dispatch and first attempt', async ()=>{
  const {firstDispatch}=await import('./standalone-stage-proof-guard.mjs');
  const runs=[{id:100,event:'workflow_dispatch',display_title:`standalone-proof-${nonce}`},
    {id:101,event:'workflow_dispatch',display_title:`standalone-proof-${nonce}`}];
  const pages=[{total_count:2,workflow_runs:runs}];
  firstDispatch(pages,100,1,nonce);
  assert.throws(()=>firstDispatch(pages,101,1,nonce));
  assert.throws(()=>firstDispatch(pages,100,2,nonce));
  assert.throws(()=>firstDispatch([{total_count:3,workflow_runs:runs}],100,1,nonce));
});

test('activation requires enough time for rollback',()=>{
  authorize({...valid,minRemainingMs:35*60_000,expires:new Date(now+40*60_000).toISOString()});
  assert.throws(()=>authorize({...valid,minRemainingMs:35*60_000}));
});

test('registered workflow keeps verification, legacy deployment and proof separate',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/auth-staging.yml',import.meta.url),'utf8');
  const [legacy,proof]=workflow.split('  standalone-login-proof:');
  assert.ok(proof);
  assert.match(legacy,/options: \[verify, legacy-deploy, standalone-proof\]/);
  assert.match(legacy,/default: verify/);
  assert.match(legacy,/inputs\.mode == 'legacy-deploy'/);
  assert.match(proof,/github\.event_name == 'workflow_dispatch' && inputs\.mode == 'standalone-proof'/);
  assert.match(proof,/environment: auth-standalone-proof/);
  assert.doesNotMatch(proof,/secrets\.(CLOUDFLARE_API_TOKEN|NEON_API_KEY|AUTH_STAGING_ACCESS_TOKEN)/);
  assert.match(proof,/ref: 19552bd4a3d273602f260a8b797a48cf20ad1a1a/);
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {inspectEmployeeHyperdrive} from './inspect-employee-hyperdrive.mjs';

test('existing Hyperdrive inspection is fixed, read-only and redacted',async()=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/codex/ui-proof-auth-bridge',
    GITHUB_SHA:'a'.repeat(40),CONFIRM_UI_SHA:'a'.repeat(40),CLOUDFLARE_HYPERDRIVE_READ_TOKEN:'synthetic-read',
    CLOUDFLARE_API_TOKEN:'different-synthetic-write'};
  const hd={id:'54f1c13d23104bb09218dae6e4c2d6d9',name:'raymond-gray-vmms-employee-stage',
    caching:{disabled:true},origin:{scheme:'postgres',database:'raymond_gray_vmms_employee_stage',
      user:'vmms_employee_stage_worker',host:'ep-ancient-snow-bjasmex7-pooler.c-3.eu-west-2.aws.neon.tech',port:5432}};
  let calls=0;
  const fetcher=async(url,options)=>{
    calls++;
    assert.equal(url,'https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/hyperdrive/configs/54f1c13d23104bb09218dae6e4c2d6d9');
    assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
    assert.equal(options.headers.authorization,'Bearer synthetic-read');
    return Response.json({success:true,result:hd});
  };
  await assert.rejects(inspectEmployeeHyperdrive({...env,GITHUB_REF:'refs/heads/main'},fetcher));
  await assert.rejects(inspectEmployeeHyperdrive({...env,CONFIRM_UI_SHA:'b'.repeat(40)},fetcher));
  await assert.rejects(inspectEmployeeHyperdrive({...env,CLOUDFLARE_HYPERDRIVE_READ_TOKEN:''},fetcher));
  assert.equal(calls,0);
  const success=await inspectEmployeeHyperdrive(env,fetcher);
  assert.equal(success.result,'matched');assert.ok(Object.values(success.checks).every(Boolean));
  assert.deepEqual(await inspectEmployeeHyperdrive(env,async()=>new Response('private detail',{status:403})),
    {result:'http-failed',status:403});
  assert.deepEqual(await inspectEmployeeHyperdrive(env,async()=>{throw Error('private detail');}),{result:'network-failed'});
  assert.deepEqual(await inspectEmployeeHyperdrive(env,async()=>new Response('private detail')),{result:'invalid-response'});
  const mismatch=await inspectEmployeeHyperdrive(env,async()=>Response.json({success:true,result:{...hd,origin:{...hd.origin,host:'private detail'}}}));
  assert.equal(mismatch.result,'metadata-mismatch');assert.equal(mismatch.checks.host,false);
  assert.ok(!JSON.stringify(mismatch).includes('private detail'));
});

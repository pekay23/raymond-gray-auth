import {test} from 'node:test';
import assert from 'node:assert/strict';
import {uiHyperdriveId,verifyUiHyperdrive,reviewedUiHyperdriveId} from './ui-proof-hyperdrive.mjs';

test('UI Hyperdrive pin requires exact isolated origin and disabled caching',async()=>{
  const env={UI_PROOF_HYPERDRIVE_ID:reviewedUiHyperdriveId,CLOUDFLARE_API_TOKEN:'synthetic'};
  const valid={id:env.UI_PROOF_HYPERDRIVE_ID,name:'raymond-gray-vmms-ui-proof-stage',caching:{disabled:true},
    origin:{scheme:'postgresql',database:'raymond_gray_vmms_employee_stage',user:'vmms_staff_ui_proof_worker',
      host:'ep-ancient-snow-bjasmex7.c-3.eu-west-2.aws.neon.tech',port:5432}};
  let calls=0;
  const fetcher=async(url)=>{
    calls++;
    assert.ok(String(url).endsWith(`/hyperdrive/configs/${env.UI_PROOF_HYPERDRIVE_ID}`));
    return Response.json({success:true,result:valid});
  };
  assert.throws(()=>uiHyperdriveId({}));
  assert.throws(()=>uiHyperdriveId({UI_PROOF_HYPERDRIVE_ID:'a'.repeat(32)}));
  await assert.rejects(verifyUiHyperdrive({...env,UI_PROOF_HYPERDRIVE_ID:'54f1c13d23104bb09218dae6e4c2d6d9'},fetcher));
  assert.equal(calls,0);
  assert.equal(await verifyUiHyperdrive(env,fetcher),env.UI_PROOF_HYPERDRIVE_ID);
  await assert.rejects(verifyUiHyperdrive(env,async()=>new Response('private detail',{status:403})),
    error=>error.code==='hyperdrive-http-403'&&error.message==='hyperdrive-http-403');
  await assert.rejects(verifyUiHyperdrive(env,async()=>new Response('private detail')),
    error=>error.code==='hyperdrive-response');
  await assert.rejects(verifyUiHyperdrive(env,async()=>Response.json({success:true,result:{...valid,origin:{...valid.origin,host:'other.example.test'}}})),
    error=>error.code==='hyperdrive-host');
  for(const changed of [{id:'b'.repeat(32)},{name:'other'},{caching:{disabled:false}},
    {origin:{...valid.origin,database:'other'}},{origin:{...valid.origin,user:'other'}},
    {origin:{...valid.origin,host:'other.example.test'}}]){
    await assert.rejects(verifyUiHyperdrive(env,async()=>Response.json({success:true,result:{...valid,...changed}})));
  }
});

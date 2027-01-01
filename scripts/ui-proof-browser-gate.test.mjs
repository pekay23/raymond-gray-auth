import {test} from 'node:test';
import assert from 'node:assert/strict';
import {installAuthStagingGate,authStagingOrigin} from './ui-proof-browser-gate.mjs';

test('protected browser header is restricted to exact Auth origin without following redirects',async()=>{
  let matcher,handler;
  await assert.rejects(installAuthStagingGate({},'short'));
  await installAuthStagingGate({route:async(m,h)=>{matcher=m;handler=h;}},'synthetic-gate-token-0123456789');
  assert.equal(matcher(new URL(`${authStagingOrigin}/sign-in`)),true);
  for(const origin of ['https://raymond-gray-vmms-ui-proof-stage.workers.dev',
    'https://raymond-gray-auth-staging.mazisiparkes.workers.dev.example.test'])
    assert.equal(matcher(new URL(origin)),false);
  let fulfilled=false;
  await handler({request:()=>({url:()=>`${authStagingOrigin}/api/auth/get-session`,allHeaders:async()=>({cookie:'synthetic'})}),
    fetch:async options=>{assert.equal(options.maxRedirects,0);assert.equal(options.headers['x-rg-staging-token'],'synthetic-gate-token-0123456789');return {status:302};},
    fulfill:async({response})=>{assert.equal(response.status,302);fulfilled=true;}});
  assert.equal(fulfilled,true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { waitForProtectedStage } from './hosted-finite-fixture-readiness.mjs';
const old='old',target='target';
function fixture(rows,{expectsTemporaryAccess=true,timeoutMs=60000}={}) {
  let step=0,time=0,fixtureWrites=0,logs=[];
  const current=()=>rows[Math.min(step,rows.length-1)];
  const state={expectedVersion:target,previousVersion:old,expectsTemporaryAccess,timeoutMs,intervalMs:3000,now:()=>time,sleep:async ms=>{time+=ms;step++;},readActive:async()=>current().version,readStatuses:async()=>({anonymous:current().anonymous??404,wrong:current().wrong??404,temporary:current().temporary}),onStatus:x=>logs.push(x)};
  return {run:async()=>{const result=await waitForProtectedStage(state);fixtureWrites++;return result;},writes:()=>fixtureWrites,logs:()=>logs,time:()=>time};
}
test('activation waits through control-plane and edge propagation, then two stable observations before fixture writes',async()=>{
 const f=fixture([{version:old,temporary:404},{version:target,temporary:404},{version:target,temporary:200},{version:target,temporary:200}]);
 assert.deepEqual(await f.run(),{attempts:4,temporary:200});assert.equal(f.writes(),1);
 assert.deepEqual(f.logs().map(x=>x.temporary),[404,404,200,200]);
});
test('temporary readiness resets on regression',async()=>{
 const f=fixture([{version:target,temporary:200},{version:target,temporary:404},{version:target,temporary:200},{version:target,temporary:200}]);assert.equal((await f.run()).attempts,4);
});
test('rollback waits until the old expected metadata and temporary denial are stable',async()=>{
 const f=fixture([{version:old,temporary:200},{version:target,temporary:200},{version:target,temporary:404},{version:target,temporary:404}],{expectsTemporaryAccess:false});assert.equal((await f.run()).attempts,4);
});
for(const [name,row,error] of [
 ['anonymous acceptance',{version:target,temporary:200,anonymous:200},/negative access/],
 ['wrong token acceptance',{version:target,temporary:200,wrong:200},/negative access/],
 ['unexpected version',{version:'drift',temporary:200},/Unexpected stage version/],
 ['temporary unexpected 503',{version:target,temporary:503},/Unexpected temporary/],
 ['anonymous unexpected 503',{version:target,temporary:404,anonymous:503},/negative access/],
]) test(name+' immediately fails without fixture writes',async()=>{const f=fixture([row]);await assert.rejects(f.run(),error);assert.equal(f.writes(),0);assert.equal(f.logs().length,1);});
test('valid token never ready: bounded timeout, no fixture writes',async()=>{
 const f=fixture([{version:target,temporary:404}],{timeoutMs:9000});await assert.rejects(f.run(),/timeout/);assert.equal(f.time(),9000);assert.equal(f.writes(),0);
});
test('rollback token never denied: bounded timeout',async()=>{
 const f=fixture([{version:target,temporary:200}],{expectsTemporaryAccess:false,timeoutMs:9000});await assert.rejects(f.run(),/timeout/);assert.equal(f.time(),9000);assert.equal(f.writes(),0);
});
test('edge access ready but control-plane still previous: never writes',async()=>{
 const f=fixture([{version:old,temporary:200}],{timeoutMs:9000});await assert.rejects(f.run(),/timeout/);assert.equal(f.writes(),0);
});

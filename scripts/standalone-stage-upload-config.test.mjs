import {test} from 'node:test';
import assert from 'node:assert/strict';
import {prepareUpload,proofWindow} from './standalone-stage-upload-config.mjs';
import {validateProofBindings,validateBindings} from './standalone-stage-proof-guard.mjs';
const now=Date.now(), expires=new Date(now+45*60000).toISOString();
const config={name:'raymond-gray-auth-staging',vars:{RG_AUTH_MODE:'preview'}};
const gate='synthetic-proof-gate-'.repeat(4);
const database='postgresql://rg_standalone_worker_v1:synthetic@ep-dry-resonance-bnnphps8.c-10.us-east-2.aws.neon.tech/identity_preview_runtime?sslmode=require';
test('upload preserves original config and keeps the generated gate out of plain variables',()=>{
  const result=prepareUpload({gate,database,expires,config,now});
  assert.deepEqual(config.vars,{RG_AUTH_MODE:'preview'});
  assert.equal(result.secrets.STANDALONE_PROOF_GATE,gate);
  assert.ok(!JSON.stringify(result.config).includes(gate));
  assert.equal(result.config.vars.STANDALONE_PROOF_UNTIL,expires);
  for(const input of [{gate:'short',database,expires,config,now},{gate,database,expires,config:{...config,name:'production'},now},
    {gate,database,expires,config:{...config,vars:{RG_AUTH_MODE:'production'}},now}])
    assert.throws(()=>prepareUpload(input));
  for(const invalid of [database.replace('ep-dry-resonance-bnnphps8.c-10.us-east-2.aws.neon.tech','ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech'),database.replace('resonance-bnnphps8.c-10','resonance-bnnphps8-pooler.c-10'),database.replace('rg_standalone_worker_v1','identity_eval_runtime')])
    assert.throws(()=>prepareUpload({gate,database:invalid,expires,config,now}));
  assert.throws(()=>proofWindow(new Date(now+1000).toISOString(),now));
  assert.throws(()=>proofWindow(new Date(now+61*60000).toISOString(),now));
});
test('uploaded version requires the exact additional bindings and approved expiry',()=>{
  const types={ASSETS:'assets',AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'plain_text',
    AUTH_CLOUDFLARE_PREVIEW_ORIGIN:'plain_text',AUTH_PREVIEW_DATABASE_URL:'secret_text',
    AUTH_PREVIEW_DIGEST_KEY:'secret_text',AUTH_PREVIEW_SECRET:'secret_text',RG_AUTH_MODE:'plain_text',
    STAGING_ACCESS_TOKEN:'secret_text'};
  const base=Object.entries(types).map(([name,type])=>({name,type}));
  const extra=[{name:'AUTH_STANDALONE_PROOF_DATABASE_URL',type:'secret_text'},{name:'STANDALONE_PROOF_GATE',type:'secret_text'},
    {name:'STANDALONE_PROOF_FROM',type:'plain_text',text:new Date(now).toISOString()},
    {name:'STANDALONE_PROOF_UNTIL',type:'plain_text',text:expires}];
  validateBindings(base);validateProofBindings([...base,...extra],expires,now);
  assert.throws(()=>validateBindings([...base,...extra]));
  assert.throws(()=>validateProofBindings(base,expires,now));
  assert.throws(()=>validateProofBindings([...base,...extra,extra[0]],expires,now));
  assert.throws(()=>validateProofBindings([...base,...extra],new Date(now+50*60000).toISOString(),now));
  assert.throws(()=>validateProofBindings([...base,...extra],expires,now+46*60000));
});

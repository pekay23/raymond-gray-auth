import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createCloudflareAuth} from './auth.mjs';
const origin='https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
const host='ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech';
const url=role=>`postgresql://${role}:synthetic-only@${host}/identity_preview_runtime?sslmode=require`;
const env={RG_AUTH_MODE:'preview',AUTH_CLOUDFLARE_PREVIEW_ORIGIN:origin,
  AUTH_CLOUDFLARE_FIXTURE_SCHEMA:'cloudflare_migration_fixture',
  AUTH_PREVIEW_DATABASE_URL:url('identity_eval_runtime'),
  AUTH_STANDALONE_PROOF_DATABASE_URL:url('rg_standalone_worker_v1'),
  AUTH_PREVIEW_SECRET:'synthetic-secret-'.repeat(5),AUTH_PREVIEW_DIGEST_KEY:'synthetic-digest-'.repeat(5)};
test('only the proof path uses the isolated worker role; normal staging retains its original binding',async()=>{
  const proof=createCloudflareAuth(env,origin,{proofOnly:true});
  const normal=createCloudflareAuth(env,origin);
  try {
    assert.equal(proof.pool.options.options,'-c search_path=cloudflare_standalone_proof_v1');
    assert.equal(normal.pool.options.options,'-c search_path=cloudflare_migration_fixture');
    for(const value of [undefined,url('identity_eval_runtime'),url('neondb_owner'),
      url('rg_standalone_worker_v1').replace(host,'other.example.test'),
      `${url('rg_standalone_worker_v1')}&options=bad`])
      assert.throws(()=>createCloudflareAuth({...env,AUTH_STANDALONE_PROOF_DATABASE_URL:value},origin,{proofOnly:true}));
  } finally {await proof.close();await normal.close();}
});

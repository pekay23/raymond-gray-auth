import {authorize,validateBindings,validateProofBindings,rollbackAction} from './standalone-stage-proof-guard.mjs';
import {readFileSync} from 'node:fs';
const e=process.env;
try {
  if(process.argv[2]==='authorize') authorize({ref:e.GITHUB_REF,repository:e.GITHUB_REPOSITORY,event:e.GITHUB_EVENT_NAME,
    requested:e.REQUESTED_SHA,approvedSha:e.APPROVED_SHA,workflowSha:e.GITHUB_SHA,nonce:e.REQUEST_NONCE,
    approvedNonce:e.APPROVED_NONCE,expires:e.APPROVED_EXPIRES,actor:e.PROOF_ACTOR,
    triggeringActor:e.PROOF_TRIGGERING_ACTOR,approvedActor:e.APPROVED_ACTOR,
    minRemainingMs:e.REQUIRE_WINDOW==='true'?35*60_000:0});
  else if(process.argv[2]==='bindings') {
    const data=JSON.parse(readFileSync(0,'utf8'));
    if(!data.success) throw Error();
    validateBindings(data.result?.bindings);
    const values=Object.fromEntries(data.result.bindings.map(b=>[b.name,b.text]));
    if(values.RG_AUTH_MODE!=='preview' || values.AUTH_CLOUDFLARE_PREVIEW_ORIGIN!=='https://raymond-gray-auth-staging.mazisiparkes.workers.dev'
      || values.AUTH_CLOUDFLARE_FIXTURE_SCHEMA!=='cloudflare_migration_fixture') throw Error();
  } else if(process.argv[2]==='version-bindings') {
    const version=JSON.parse(readFileSync(0,'utf8'));
    if(version.id!==e.UPLOADED_VERSION) throw Error();
    validateProofBindings(version.resources?.bindings,e.APPROVED_EXPIRES);
    const values=Object.fromEntries(version.resources.bindings.map(b=>[b.name,b.text]));
    if(values.RG_AUTH_MODE!=='preview' || values.AUTH_CLOUDFLARE_PREVIEW_ORIGIN!=='https://raymond-gray-auth-staging.mazisiparkes.workers.dev'
      || values.AUTH_CLOUDFLARE_FIXTURE_SCHEMA!=='cloudflare_migration_fixture') throw Error();
  } else if(process.argv[2]==='rollback') console.log(rollbackAction(e.CURRENT_VERSION,e.PREVIOUS_VERSION,e.UPLOADED_VERSION));
  else if(process.argv[2]==='upload') {
    const lines=readFileSync(e.WRANGLER_OUTPUT_FILE_PATH,'utf8').trim().split('\n').map(JSON.parse);
    const rows=lines.filter(x=>x.type==='version-upload' && x.worker_name==='raymond-gray-auth-staging');
    if(rows.length!==1 || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rows[0].version_id)) throw Error();
    console.log(rows[0].version_id);
  } else throw Error();
} catch { console.error('Standalone staging gate rejected');process.exitCode=1; }

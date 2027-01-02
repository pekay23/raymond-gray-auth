// Called only by the protected staging job. Never log the secret or config contents.
import {readFileSync,writeFileSync,appendFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
export function proofWindow(expires,now=Date.now()) {
  const end=Date.parse(expires || '');
  if(!Number.isFinite(end) || end-now<35*60000 || end-now>60*60000) throw Error('Invalid proof window');
  return {from:new Date(now).toISOString(),until:new Date(end).toISOString()};
}
export function prepareUpload({gate,database,expires,config,now=Date.now()}) {
  if(typeof gate!=='string' || gate.length<48 || gate.length>256) throw Error('Invalid proof gate');
  let db;
  try {db=new URL(database);} catch {throw Error('Invalid isolated worker database');}
  if(db.protocol!=='postgresql:' || db.hostname!=='ep-dry-resonance-bnnphps8.c-10.us-east-2.aws.neon.tech'
    || db.username!=='rg_standalone_worker_v1' || !db.password || db.pathname!=='/identity_preview_runtime'
    || db.port || db.hash || [...db.searchParams].length!==1 || db.searchParams.get('sslmode')!=='require') throw Error('Invalid isolated worker database');
  const {from,until}=proofWindow(expires,now);
  if(config.name!=='raymond-gray-auth-staging' || config.vars?.RG_AUTH_MODE!=='preview'
    || Object.keys(config.vars).some(k=>k.startsWith('STANDALONE_PROOF_'))) throw Error('Unexpected staging config');
  return {config:{...config,vars:{...config.vars,STANDALONE_PROOF_FROM:from,STANDALONE_PROOF_UNTIL:until}},
    secrets:{STANDALONE_PROOF_GATE:gate,AUTH_STANDALONE_PROOF_DATABASE_URL:database}};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    if(process.argv[2]==='initialize') {
      if(process.env.GITHUB_ACTIONS!=='true' || !process.env.GITHUB_ENV || process.env.GITHUB_RUN_ATTEMPT!=='1') throw Error();
      const gate=randomBytes(48).toString('base64url');
      // GitHub's masking command is consumed by the runner before logs are stored.
      process.stdout.write(`::add-mask::${gate}\n`);
      appendFileSync(process.env.GITHUB_ENV,`STAGING_GATE=${gate}\n`,{mode:0o600});
    } else {
      const file=process.env.RUNNER_TEMP;
      if(!file || !process.env.STAGING_GATE) throw Error();
      const base=JSON.parse(readFileSync('candidate/wrangler.auth-staging.json','utf8'));
      const result=prepareUpload({gate:process.env.STAGING_GATE,database:process.env.STANDALONE_WORKER_DATABASE_URL,expires:process.env.APPROVED_EXPIRES,config:base});
      writeFileSync('candidate/.standalone-proof-config.json',JSON.stringify(result.config),{mode:0o600,flag:'wx'});
      writeFileSync(`${file}/standalone-proof-secret.json`,JSON.stringify(result.secrets),{mode:0o600,flag:'wx'});
    }
  } catch {console.error('Staging proof upload preparation rejected');process.exitCode=1;}
}

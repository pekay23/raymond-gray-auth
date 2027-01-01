import {readFile} from 'node:fs/promises';
import {uiProof} from './ui-proof-stage.mjs';
const mode=process.argv[2];
if(!['enabled','disabled'].includes(mode)) throw Error('invalid mode');
const config=JSON.parse(await readFile(new URL('../wrangler.auth-staging.json',import.meta.url),'utf8'));
if(config.name!=='raymond-gray-auth-staging'||config.vars.RG_AUTH_MODE!=='preview'||
  config.vars.AUTH_CLOUDFLARE_FIXTURE_SCHEMA!=='cloudflare_migration_fixture'||
  config.account_id!=='b92155512e8604bae644ef0e55f94749'||config.services?.length||
  config.vars.AUTH_SCOPED_REALM_REVOCATION) throw Error('invalid staging target');
config.triggers={crons:mode==='enabled'?['* * * * *']:[]};
if(mode==='enabled'){
  config.services=[{binding:'VMMS_SCOPED_LOGOUT_RECEIVER',service:uiProof.worker}];
  config.vars.AUTH_EMPLOYEE_PILOT_ENABLED='true';
  config.vars.AUTH_EMPLOYEE_PILOT_CLIENT_ID=uiProof.employeeClient;
  config.vars.AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID=uiProof.client;
  config.vars.AUTH_EMPLOYEE_PILOT_UNTIL=String(Math.floor(Date.now()/1000)+1200);
  config.vars.AUTH_SCOPED_REALM_REVOCATION=JSON.stringify({
    realmId:uiProof.realm,clientId:uiProof.client,serviceClientId:uiProof.reader,
    backchannelUri:`${uiProof.origin}/api/v1/auth/oidc/backchannel-logout`,
    expiresAt:Math.floor(Date.now()/1000)+1800,
  });
}
process.stdout.write(`${JSON.stringify(config,null,2)}\n`);

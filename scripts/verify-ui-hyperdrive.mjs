// Run only in the protected read-only CI step before each UI proof operation.
import {appendFile} from 'node:fs/promises';
import {verifyUiHyperdrive,UiHyperdriveGuardError} from './ui-proof-hyperdrive.mjs';

try{
  const env=process.env;
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REF!=='refs/heads/codex/ui-proof-auth-bridge'||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'')||env.CONFIRM_UI_SHA!==env.GITHUB_SHA||
    !/^\d+$/.test(env.GITHUB_RUN_ID||'')||!env.GITHUB_ENV) throw Error();
  const id=await verifyUiHyperdrive(env);
  const at=Math.floor(Date.now()/1000);
  await appendFile(env.GITHUB_ENV,`UI_HYPERDRIVE_VERIFIED_ID=${id}\nUI_HYPERDRIVE_VERIFIED_SHA=${env.GITHUB_SHA}\nUI_HYPERDRIVE_VERIFIED_RUN=${env.GITHUB_RUN_ID}\nUI_HYPERDRIVE_VERIFIED_AT=${at}\n`);
  console.log('Protected Hyperdrive metadata verified.');
}catch(error){
  console.error(error instanceof UiHyperdriveGuardError?error.code:'Hyperdrive verification rejected.');
  process.exitCode=1;
}

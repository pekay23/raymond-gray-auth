// Protected staging only. Pin the exact reviewed ID on every dispatch and
// independently verify its non-secret origin metadata before using it.
export const uiHyperdriveAccount='b92155512e8604bae644ef0e55f94749';
export const reviewedUiHyperdriveId='5f638b2cd21d40998a6e46ce5929637f';
export class UiHyperdriveGuardError extends Error {
  constructor(code){super(code);this.code=code;}
}
export function uiHyperdriveId(env){
  const id=env.UI_PROOF_HYPERDRIVE_ID;
  if(id!==reviewedUiHyperdriveId)
    throw Error('UI Hyperdrive pin rejected');
  return id;
}
export async function verifyUiHyperdrive(env,fetcher=fetch){
  const id=uiHyperdriveId(env);
  if(!env.CLOUDFLARE_HYPERDRIVE_READ_TOKEN) throw new UiHyperdriveGuardError('hyperdrive-token-missing');
  let response;
  try{response=await fetcher(`https://api.cloudflare.com/client/v4/accounts/${uiHyperdriveAccount}/hyperdrive/configs/${id}`,{
    method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
    headers:{authorization:`Bearer ${env.CLOUDFLARE_HYPERDRIVE_READ_TOKEN}`}});}
  catch{throw new UiHyperdriveGuardError('hyperdrive-network');}
  if(!response.ok) throw new UiHyperdriveGuardError(`hyperdrive-http-${response.status}`);
  let body;
  try{body=await response.json();}catch{throw new UiHyperdriveGuardError('hyperdrive-response');}
  const hd=body?.success&&body.result, origin=hd?.origin;
  const checks=[
    ['response',!!hd],['id',hd?.id===id],['name',hd?.name==='raymond-gray-vmms-ui-proof-stage'],
    ['cache',hd?.caching?.disabled===true],['scheme',['postgres','postgresql'].includes(origin?.scheme)],
    ['database',origin?.database==='raymond_gray_vmms_employee_stage'],
    ['user',origin?.user==='vmms_staff_ui_proof_worker'],
    ['host',origin?.host==='ep-ancient-snow-bjasmex7.c-3.eu-west-2.aws.neon.tech'],
    ['port',Number(origin?.port)===5432],
  ];
  const failed=checks.find(([,ok])=>!ok);
  if(failed) throw new UiHyperdriveGuardError(`hyperdrive-${failed[0]}`);
  return id;
}

// A protected, read-only CI step supplies this short-lived attestation to
// subsequent steps in the same run. No token reaches mutation-capable steps.
export function requireUiHyperdriveAttestation(env){
  const id=uiHyperdriveId(env),now=Math.floor(Date.now()/1000),at=Number(env.UI_HYPERDRIVE_VERIFIED_AT);
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REF!=='refs/heads/codex/ui-proof-auth-bridge'||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'')||!/^\d+$/.test(env.GITHUB_RUN_ID||'')||
    env.UI_HYPERDRIVE_VERIFIED_ID!==id||env.UI_HYPERDRIVE_VERIFIED_SHA!==env.GITHUB_SHA||
    env.UI_HYPERDRIVE_VERIFIED_RUN!==env.GITHUB_RUN_ID||!Number.isSafeInteger(at)||at>now||now-at>300)
    throw new UiHyperdriveGuardError('hyperdrive-attestation');
  return id;
}

// Protected staging only. Pin the exact reviewed ID on every dispatch and
// independently verify its non-secret origin metadata before using it.
export const uiHyperdriveAccount='b92155512e8604bae644ef0e55f94749';
export const reviewedUiHyperdriveId='7766aea54efb485d81227aad737b7c6f';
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
  let response;
  try{response=await fetcher(`https://api.cloudflare.com/client/v4/accounts/${uiHyperdriveAccount}/hyperdrive/configs/${id}`,{
    headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`}});}
  catch{throw new UiHyperdriveGuardError('hyperdrive-network');}
  if(!response.ok) throw new UiHyperdriveGuardError(`hyperdrive-http-${response.status}`);
  let body;
  try{body=await response.json();}catch{throw new UiHyperdriveGuardError('hyperdrive-response');}
  const hd=body?.success&&body.result, origin=hd?.origin;
  const checks=[
    ['response',!!hd],['id',hd?.id===id],['name',hd?.name==='raymond-gray-vmms-ui-proof-stage'],
    ['cache',hd?.caching?.disabled===true],['scheme',origin?.scheme==='postgresql'],
    ['database',origin?.database==='raymond_gray_vmms_employee_stage'],
    ['user',origin?.user==='vmms_staff_ui_proof_worker'],
    ['host',origin?.host==='ep-ancient-snow-bjasmex7.c-3.eu-west-2.aws.neon.tech'],
    ['port',Number(origin?.port)===5432],
  ];
  const failed=checks.find(([,ok])=>!ok);
  if(failed) throw new UiHyperdriveGuardError(`hyperdrive-${failed[0]}`);
  return id;
}

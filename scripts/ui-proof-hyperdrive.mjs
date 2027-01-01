// Protected staging only. Pin the exact reviewed ID on every dispatch and
// independently verify its non-secret origin metadata before using it.
export const uiHyperdriveAccount='b92155512e8604bae644ef0e55f94749';
export const reviewedUiHyperdriveId='14985739a3554c28bf781378eb91888c';
export function uiHyperdriveId(env){
  const id=env.UI_PROOF_HYPERDRIVE_ID;
  if(id!==reviewedUiHyperdriveId)
    throw Error('UI Hyperdrive pin rejected');
  return id;
}
export async function verifyUiHyperdrive(env,fetcher=fetch){
  const id=uiHyperdriveId(env);
  const response=await fetcher(`https://api.cloudflare.com/client/v4/accounts/${uiHyperdriveAccount}/hyperdrive/configs/${id}`,{
    headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`}});
  const body=response.ok?await response.json():null;
  const hd=body?.success&&body.result, origin=hd?.origin;
  if(!hd||hd.id!==id||hd.name!=='raymond-gray-vmms-ui-proof-stage'||hd.caching?.disabled!==true||
    origin?.scheme!=='postgresql'||origin.database!=='raymond_gray_vmms_employee_stage'||
    origin.user!=='vmms_staff_ui_proof_worker'||origin.host!=='ep-ancient-snow-bjasmex7.c-3.eu-west-2.aws.neon.tech'||
    Number(origin.port)!==5432) throw Error('UI Hyperdrive scope rejected');
  return id;
}

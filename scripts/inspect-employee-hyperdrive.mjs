// Read-only diagnostic for the existing non-pilot staging configuration.
// Never print provider bodies, credentials, connection strings or error details.
import {pathToFileURL} from 'node:url';
import {uiHyperdriveAccount} from './ui-proof-hyperdrive.mjs';

const id='54f1c13d23104bb09218dae6e4c2d6d9';
export async function inspectEmployeeHyperdrive(env,fetcher=fetch){
  if(env.GITHUB_ACTIONS!=='true'||env.GITHUB_REF!=='refs/heads/codex/ui-proof-auth-bridge'||
    !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'')||env.CONFIRM_UI_SHA!==env.GITHUB_SHA||
    !env.CLOUDFLARE_HYPERDRIVE_READ_TOKEN) throw Error('diagnostic configuration rejected');
  let response;
  try{
    response=await fetcher(`https://api.cloudflare.com/client/v4/accounts/${uiHyperdriveAccount}/hyperdrive/configs/${id}`,{
      method:'GET',redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{authorization:`Bearer ${env.CLOUDFLARE_HYPERDRIVE_READ_TOKEN}`}});
  }catch{return {result:'network-failed'};}
  if(!response.ok) return {result:'http-failed',status:response.status};
  let body;
  try{body=await response.json();}catch{return {result:'invalid-response'};}
  if(body?.success!==true||!body.result) return {result:'api-rejected'};
  const hd=body.result,origin=hd.origin;
  const checks={
    id:hd.id===id,name:hd.name==='raymond-gray-vmms-employee-stage',
    cache:hd.caching?.disabled===true,scheme:origin?.scheme==='postgres',
    database:origin?.database==='raymond_gray_vmms_employee_stage',
    user:origin?.user==='vmms_employee_stage_worker',
    host:origin?.host==='ep-ancient-snow-bjasmex7-pooler.c-3.eu-west-2.aws.neon.tech',
    port:Number(origin?.port)===5432,
  };
  return {result:Object.values(checks).every(Boolean)?'matched':'metadata-mismatch',checks};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const result=await inspectEmployeeHyperdrive(process.env);
    console.log(JSON.stringify(result));
    if(result.result!=='matched') process.exitCode=1;
  }catch{console.error('diagnostic configuration rejected');process.exitCode=1;}
}

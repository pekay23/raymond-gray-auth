import {createHash} from 'node:crypto';
import {validateBindings,worker} from './standalone-stage-proof-guard.mjs';
const accountCommitment='3d52962c2332187169bac1ed5b0592210c227ff66ee7f4d4d9cd11020e556bd0';
const account=process.env.CLOUDFLARE_ACCOUNT_ID || '';
try {
  if(createHash('sha256').update(account).digest('hex')!==accountCommitment || !process.env.CLOUDFLARE_API_TOKEN) throw Error();
  const get=async path=>{
    const r=await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/${path}`,{
      headers:{authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`},redirect:'error',signal:AbortSignal.timeout(30000)});
    const data=await r.json();if(!r.ok || !data.success) throw Error();return data;
  };
  const script=`workers/scripts/${worker}`;
  const settings=(await get(`${script}/settings`)).result;
  validateBindings(settings.bindings);
  const values=Object.fromEntries(settings.bindings.map(b=>[b.name,b.text]));
  if(values.RG_AUTH_MODE!=='preview' || values.AUTH_CLOUDFLARE_PREVIEW_ORIGIN!=='https://raymond-gray-auth-staging.mazisiparkes.workers.dev'
    || values.AUTH_CLOUDFLARE_FIXTURE_SCHEMA!=='cloudflare_migration_fixture') throw Error();
  const subdomain=(await get(`${script}/subdomain`)).result;
  if(subdomain.enabled!==true || subdomain.previews_enabled!==false) throw Error();
  const schedules=(await get(`${script}/schedules`)).result;
  if(!Array.isArray(schedules.schedules) || schedules.schedules.length!==0) throw Error();
  const routes=(await get(`${script}/routes?show_zonename=true`)).result;
  if(!Array.isArray(routes) || routes.length!==0) throw Error();
  const domains=await get(`workers/domains/records?service=${worker}&environment=production&per_page=100`);
  if(!Array.isArray(domains.result) || domains.result.length!==0 || (domains.result_info?.total_count || 0)!==0) throw Error();
  console.log('Staging metadata matches the restricted baseline');
} catch {console.error('Staging metadata unavailable or unexpected');process.exitCode=1;}

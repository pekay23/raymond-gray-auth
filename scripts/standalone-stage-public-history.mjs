// Public, unauthenticated history avoids adding Actions privileges to the reusable workflow.
// A private repository, rate limit, truncated response or API failure fails closed.
import {firstDispatch} from './standalone-stage-proof-guard.mjs';
try {
  if(process.env.GITHUB_REPOSITORY!=='pekay23/raymond-gray-auth') throw Error();
  const pages=[];
  const since=new Date(Date.now()-2*60*60_000).toISOString();
  for(let page=1;page<=10;page++) {
    const url=new URL('https://api.github.com/repos/pekay23/raymond-gray-auth/actions/workflows/auth-staging.yml/runs');
    url.search=new URLSearchParams({event:'workflow_dispatch',created:`>=${since}`,'per_page':'100',page:String(page)}).toString();
    const response=await fetch(url,{headers:{accept:'application/vnd.github+json','user-agent':'rg-auth-stage-proof'},
      redirect:'error',signal:AbortSignal.timeout(30000)});
    if(!response.ok) throw Error();
    const data=await response.json();pages.push(data);
    if(!Number.isInteger(data.total_count) || data.total_count>1000 || !Array.isArray(data.workflow_runs)) throw Error();
    if(pages.reduce((n,p)=>n+p.workflow_runs.length,0)>=data.total_count) break;
  }
  firstDispatch(pages,process.env.GITHUB_RUN_ID,process.env.GITHUB_RUN_ATTEMPT,process.env.REQUEST_NONCE);
} catch {console.error('Standalone staging dispatch history unavailable or replayed');process.exitCode=1;}

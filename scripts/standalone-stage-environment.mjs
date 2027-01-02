import {branch} from './standalone-stage-proof-guard.mjs';
import {pathToFileURL} from 'node:url';

export function protectedEnvironment(environment,policies,reviewPolicy,actor) {
  const rules=environment?.protection_rules;
  const rule=Array.isArray(rules) && rules.find(r=>r.type==='required_reviewers');
  const reviewers=Array.isArray(rule?.reviewers) && rule.reviewers.length>0 && (
    (reviewPolicy==='independent-review' && rule.prevent_self_review===true)
    || (reviewPolicy==='sole-owner-pekay23' && actor==='pekay23' && rule.prevent_self_review===false
      && rule.reviewers.length===1 && rule.reviewers[0].type==='User' && rule.reviewers[0].reviewer?.login==='pekay23'));
  const policy=environment?.deployment_branch_policy;
  return environment?.name==='auth-standalone-proof' && reviewers
    && policy?.protected_branches===false && policy?.custom_branch_policies===true
    && policies?.total_count===1 && Array.isArray(policies.branch_policies) && policies.branch_policies.length===1
    && (policies.branch_policies[0].type===undefined || policies.branch_policies[0].type==='branch')
    && policies.branch_policies[0].name===branch.replace('refs/heads/','');
}

export function reviewApproved(history,environment,policy,actor,nonce) {
  if(!Array.isArray(history) || !Number.isSafeInteger(environment?.id) || !/^[a-f0-9]{32,64}$/.test(nonce || '')) return false;
  const reviews=history.filter(r=>Array.isArray(r.environments) && r.environments.some(e=>e.id===environment.id && e.name==='auth-standalone-proof'));
  if(reviews.some(r=>r.state==='rejected')) return false;
  return reviews.some(r=>r.state==='approved' && r.comment===`standalone-proof-${nonce}` && (
    (policy==='sole-owner-pekay23' && actor==='pekay23' && r.user?.login==='pekay23')
    || (policy==='independent-review' && typeof r.user?.login==='string' && r.user.login!==actor)));
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    if(process.env.GITHUB_REPOSITORY!=='pekay23/raymond-gray-auth' || !process.env.GH_READ_TOKEN
      || !/^[0-9]+$/.test(process.env.GITHUB_RUN_ID || '') || process.env.GITHUB_RUN_ATTEMPT!=='1') throw Error();
    const base='https://api.github.com/repos/pekay23/raymond-gray-auth/environments/auth-standalone-proof';
    const get=async url=>{
      const response=await fetch(url,{headers:{authorization:`Bearer ${process.env.GH_READ_TOKEN}`,
        accept:'application/vnd.github+json','user-agent':'rg-auth-stage-proof'},redirect:'error',signal:AbortSignal.timeout(30000)});
      if(!response.ok) throw Error();
      return response.json();
    };
    const environment=await get(base);
    const policies=await get(`${base}/deployment-branch-policies?per_page=100`);
    const policy=process.env.APPROVED_REVIEW_POLICY, actor=process.env.APPROVED_ACTOR;
    if(!protectedEnvironment(environment,policies,policy,actor)) throw Error();
    const history=await get(`https://api.github.com/repos/pekay23/raymond-gray-auth/actions/runs/${process.env.GITHUB_RUN_ID}/approvals`);
    if(!reviewApproved(history,environment,policy,actor,process.env.REQUEST_NONCE)) throw Error();
    console.log('Standalone environment protections verified');
  } catch {console.error('Standalone environment protections unavailable or insufficient');process.exitCode=1;}
}

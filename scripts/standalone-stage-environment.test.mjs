import {test} from 'node:test';
import assert from 'node:assert/strict';
import {protectedEnvironment,reviewApproved} from './standalone-stage-environment.mjs';

test('requires independent reviewers and the exact deployment branch',()=>{
  const env={id:123,name:'auth-standalone-proof',protection_rules:[{type:'required_reviewers',prevent_self_review:true,
    reviewers:[{type:'User'}]}],deployment_branch_policy:{protected_branches:false,custom_branch_policies:true}};
  const policies={total_count:1,branch_policies:[{type:'branch',name:'codex/standalone-login-stage-proof-v5'}]};
  const verify=(e,p)=>protectedEnvironment(e,p,'independent-review','operator');
  assert.equal(verify(env,policies),true);
  assert.equal(verify(env,{total_count:1,branch_policies:[{name:policies.branch_policies[0].name}]}),true);
  for(const bad of [{...env,name:'auth-staging'},{...env,protection_rules:[]},
    {...env,protection_rules:[{...env.protection_rules[0],prevent_self_review:false}]},
    {...env,deployment_branch_policy:{protected_branches:true,custom_branch_policies:false}}])
    assert.equal(verify(bad,policies),false);
  for(const bad of [{...policies,total_count:2},{...policies,branch_policies:[{type:'branch',name:'*'}]},
    {...policies,branch_policies:[{type:'tag',name:policies.branch_policies[0].name}]}])
    assert.equal(verify(env,bad),false);
  const sole={...env,protection_rules:[{type:'required_reviewers',prevent_self_review:false,
    reviewers:[{type:'User',reviewer:{login:'pekay23'}}]}]};
  assert.equal(protectedEnvironment(sole,policies,'sole-owner-pekay23','pekay23'),true);
  assert.equal(protectedEnvironment(sole,policies,'independent-review','pekay23'),false);
  assert.equal(protectedEnvironment(sole,policies,'sole-owner-pekay23','other'),false);
  sole.protection_rules[0].reviewers.push({type:'User',reviewer:{login:'other'}});
  assert.equal(protectedEnvironment(sole,policies,'sole-owner-pekay23','pekay23'),false);
});

test('requires the actual run approval for the exact environment, owner and nonce',()=>{
  const env={id:123,name:'auth-standalone-proof'}, nonce='a'.repeat(32);
  const receipt={state:'approved',comment:`standalone-proof-${nonce}`,environments:[env],user:{login:'pekay23'}};
  const verify=h=>reviewApproved(h,env,'sole-owner-pekay23','pekay23',nonce);
  assert.equal(verify([receipt]),true);
  for(const bad of [{...receipt,comment:''},{...receipt,user:{login:'other'}},
    {...receipt,environments:[{...env,id:456}]},{...receipt,state:'rejected'}])
    assert.equal(verify([bad]),false);
  assert.equal(verify([receipt,{...receipt,state:'rejected'}]),false);
  assert.equal(reviewApproved([receipt],env,'independent-review','pekay23',nonce),false);
});

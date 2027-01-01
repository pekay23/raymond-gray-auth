import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {PGlite} from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import {uiProof,uiProofStage} from './ui-proof-stage.mjs';

test('isolated UI bootstrap, registration, secret custody and retirement', {timeout:60000},async()=>{
  const db=new PGlite(), bindings=new Map();
  const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/codex/ui-proof-auth-bridge',
    GITHUB_SHA:'a'.repeat(40),CONFIRM_UI_SHA:'a'.repeat(40),
    CONFIRM_SCOPE:uiProof.client,NEON_API_KEY:'synthetic',CLOUDFLARE_API_TOKEN:'synthetic',
    AUTH_STAGING_ACCESS_TOKEN:'synthetic-gate'};
  const fetcher=async(input,options={})=>{
    const url=String(input);
    if(url.startsWith('https://console.neon.tech/')){
      assert.equal(new URL(url).searchParams.get('database_name'),'identity_preview_runtime');
      return Response.json({uri:'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime'});
    }
    if(url.endsWith('/raymond-gray-auth-staging/settings')) return Response.json({success:true,result:{bindings:[]}});
    if(url.endsWith('/raymond-gray-auth-staging/schedules')) return Response.json({success:true,result:{schedules:[]}});
    if(url.endsWith('/raymond-gray-vmms-employee-stage/subdomain')) return Response.json({success:true,result:{enabled:false}});
    if(url.endsWith('/raymond-gray-vmms-employee-stage/settings')) return Response.json({success:true,result:{
      bindings:[{name:'VMMS_EMPLOYEE_STAGE_ENABLED',type:'plain_text',text:'disabled'}]}});
    const base=`https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/${uiProof.worker}`;
    assert.ok(url.startsWith(`${base}/`));
    if(url===`${base}/settings`) return Response.json({success:true,result:{bindings:[
      {name:'AUTH_STAGE',type:'service',service:'raymond-gray-auth-staging'},
      {name:'EMPLOYEE_STAGE_DB',type:'hyperdrive',id:'a'.repeat(32)},
      {name:'EMPLOYEE_WORKER_DB',type:'hyperdrive',id:uiProof.employeeHyperdriveId},
      {name:'STAFF_UI_PROOF_ENABLED',type:'plain_text',text:'false'},
      ...[...bindings.keys()].map(name=>({name,type:'secret_text'})),
    ]}});
    if(url===`${base}/secrets`&&options.method==='PUT'){
      const {name,text}=JSON.parse(options.body);bindings.set(name,text);
    }else if(url.startsWith(`${base}/secrets/`)&&options.method==='DELETE') bindings.delete(url.split('/').at(-1));
    else throw Error('unexpected request');
    return Response.json({success:true,result:{}});
  };
  const query=async(sql,params)=>{
    if(sql.startsWith('select current_user')) return {rows:[{role:'identity_eval_runtime',db:'identity_preview_runtime',schema:'cloudflare_migration_fixture'}]};
    const result=await db.query(sql,params);return {...result,rowCount:result.affectedRows||result.rows.length};
  };
  const makePool=()=>({connect:async()=>({query,release(){}}),end:async()=>{}});
  const options={fetcher,makePool,hyperdriveId:'a'.repeat(32)};
  try{
    await db.exec('create role raymond_auth_managed_runtime');
    for(const file of ['000_better_auth_schema.sql','001_auth_step_up_attempts.sql','002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql','004_client_operations.sql','005_oauth_provider_fields.sql',
      '006_central_identity_suspension.sql','007_durable_auth_rate_limit.sql','008_scoped_realm_logout.sql'])
      await db.exec(await readFile(new URL(`../identity/beta-evaluation/migrations/${file}`,import.meta.url),'utf8'));
    await db.exec(`insert into "user"(id,name,email,"emailVerified",banned)
      values('rg-employee-pilot-bootstrap','Synthetic','bootstrap@example.test',true,true);
      insert into "oauthResource"(id,identifier,name,"accessTokenTtl","accessTokenFormat","allowedScopes",disabled)
      values('resource','https://raymond-gray-auth-staging.mazisiparkes.workers.dev/internal/v1/realm-memberships/check',
      'Synthetic',300,'jwt','["realm.membership.read"]',true);
      insert into "oauthResource"(id,identifier,name,"accessTokenTtl","allowedScopes",disabled)
      values('employee-resource','https://raymond-gray-auth-staging.mazisiparkes.workers.dev/internal/v1/vmms/invitations',
      'Synthetic',300,'["employee.invitations"]',false);
      insert into "oauthClient"(id,"clientId",disabled,"tokenEndpointAuthMethod","grantTypes","clientCredentialsScopes","redirectUris")
      values('employee','rg-vmms-employee-pilot-v1',true,'client_secret_post','["client_credentials"]','["employee.invitations"]','[]');
      insert into "oauthClientResource"(id,"clientId","resourceId") values('employee-link','rg-vmms-employee-pilot-v1',
      'https://raymond-gray-auth-staging.mazisiparkes.workers.dev/internal/v1/vmms/invitations');`);
    await assert.rejects(uiProofStage(env,'bootstrap',{fetcher,makePool}));
    await assert.rejects(uiProofStage({...env,GITHUB_REF:'refs/heads/main'},'bootstrap',options));
    await uiProofStage(env,'bootstrap',options);
    assert.equal(bindings.size,4);
    for(const [id,key] of [[uiProof.client,'OIDC_CLIENT_SECRET'],[uiProof.reader,'REALM_CLIENT_SECRET'],
      [uiProof.employeeClient,'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET']]){
      const row=(await db.query('select "clientSecret",disabled from "oauthClient" where "clientId"=$1',[id])).rows[0];
      assert.equal(row.disabled,false);
      assert.equal(row.clientSecret,createHash('sha256').update(bindings.get(key)).digest('base64url'));
    }
    await uiProofStage(env,'verify',options);
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await db.exec(`insert into "managedRealmMembership"("realmId","userId","createdBy")
      values('rg-vmms-ui-proof','rg-employee-pilot-bootstrap','rg-employee-pilot-bootstrap')`);
    await assert.rejects(uiProofStage(env,'retire',options));
    await db.exec('update "managedRealmMembership" set status=\'suspended\' where "realmId"=\'rg-vmms-ui-proof\'');
    await uiProofStage(env,'retire',options);
    assert.equal(bindings.size,0);
    assert.equal((await db.query('select disabled from "oauthClient" where "clientId"=$1',[uiProof.employeeClient])).rows[0].disabled,true);
    assert.equal((await db.query('select status from "managedRealm" where id=$1',[uiProof.realm])).rows[0].status,'suspended');
    assert.equal((await db.query('select count(*)::int as n from "managedRealmMembership" where "realmId"=$1 and status=\'active\'',[uiProof.realm])).rows[0].n,0);
    // Retired rows remain for audit. Reuse requires both old clients to have
    // expired and their exact original registration to be intact.
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await db.query(`update "oauthClient" set "expiresAt"=now()-interval '61 minutes'
      where "clientId" in ($1,$2)`,[uiProof.client,uiProof.reader]);
    await db.query(`update "oauthClient" set "redirectUris"='["https://other.example.test/callback"]'
      where "clientId"=$1`,[uiProof.client]);
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await db.query('update "oauthClient" set "redirectUris"=$2::jsonb where "clientId"=$1',
      [uiProof.client,JSON.stringify([`${uiProof.origin}/api/v1/auth/oidc/callback`])]);
    await uiProofStage(env,'bootstrap',options);
    assert.equal(bindings.size,4);
    await uiProofStage(env,'verify',options);
    await uiProofStage(env,'retire',options);
    assert.equal(bindings.size,0);
  }finally{await db.close();}
});

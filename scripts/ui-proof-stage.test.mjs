import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {PGlite} from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import {uiProof,uiProofStage} from './ui-proof-stage.mjs';
import {reviewedUiHyperdriveId,verifyUiHyperdrive} from './ui-proof-hyperdrive.mjs';
import {requireUiPregrant} from './ui-proof-pregrant.mjs';
import {guardUiDeployment} from './ui-proof-deployment-guard.mjs';
import {makeUiStageConfig} from './ui-proof-stage-config.mjs';
import {seedUiProofFixtures,retireUiProofFixtures} from './ui-proof-runner.mjs';

test('guard failures expose only a fixed stage name',async()=>{
  const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/codex/ui-proof-auth-bridge',
    GITHUB_SHA:'a'.repeat(40),CONFIRM_UI_SHA:'a'.repeat(40),
    UI_PROOF_HYPERDRIVE_ID:reviewedUiHyperdriveId,CONFIRM_SCOPE:uiProof.client,
    NEON_API_KEY:'synthetic',CLOUDFLARE_API_TOKEN:'synthetic',CLOUDFLARE_HYPERDRIVE_READ_TOKEN:'synthetic-read',AUTH_STAGING_ACCESS_TOKEN:'synthetic'};
  await assert.rejects(uiProofStage(env,'preflight',{verifyHyperdrive:verifyUiHyperdrive,fetcher:async()=>{throw Error('sensitive provider detail');}}),
    error=>error.stage==='hyperdrive-network'&&error.message==='UI staging guard failed at hyperdrive-network');
  await assert.rejects(uiProofStage({},'preflight'),
    error=>error.stage==='configuration'&&error.message==='UI staging guard failed at configuration');
  let calls=0;
  await assert.rejects(uiProofStage(env,'preflight',{fetcher:async()=>{calls++;throw Error();}}),
    error=>error.stage==='hyperdrive-attestation');
  assert.equal(calls,0);
});

test('isolated UI bootstrap, registration, secret custody and retirement', {timeout:60000},async()=>{
  const db=new PGlite(), bindings=new Map();
  let authBindings=[],schedules=[],uiEnabled=false;
  const env={GITHUB_ACTIONS:'true',GITHUB_REF:'refs/heads/codex/ui-proof-auth-bridge',
    GITHUB_SHA:'a'.repeat(40),CONFIRM_UI_SHA:'a'.repeat(40),
    GITHUB_RUN_ID:'123',UI_HYPERDRIVE_VERIFIED_ID:reviewedUiHyperdriveId,
    UI_HYPERDRIVE_VERIFIED_SHA:'a'.repeat(40),UI_HYPERDRIVE_VERIFIED_RUN:'123',
    UI_HYPERDRIVE_VERIFIED_AT:String(Math.floor(Date.now()/1000)),
    UI_PROOF_HYPERDRIVE_ID:reviewedUiHyperdriveId,
    CONFIRM_SCOPE:uiProof.client,NEON_API_KEY:'synthetic',CLOUDFLARE_API_TOKEN:'synthetic',
    CLOUDFLARE_HYPERDRIVE_READ_TOKEN:'synthetic-read',AUTH_STAGING_ACCESS_TOKEN:'synthetic-gate'};
  const fetcher=async(input,options={})=>{
    const url=String(input);
    if(url.endsWith(`/hyperdrive/configs/${env.UI_PROOF_HYPERDRIVE_ID}`)) return Response.json({success:true,result:{
      id:env.UI_PROOF_HYPERDRIVE_ID,name:uiProof.worker,caching:{disabled:true},origin:{scheme:'postgresql',
        database:'raymond_gray_vmms_employee_stage',user:'vmms_staff_ui_proof_worker',
        host:'ep-ancient-snow-bjasmex7.c-3.eu-west-2.aws.neon.tech',port:5432}}});
    if(url.startsWith('https://console.neon.tech/')){
      assert.equal(new URL(url).searchParams.get('database_name'),'identity_preview_runtime');
      return Response.json({uri:'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime'});
    }
    if(url.endsWith('/raymond-gray-auth-staging/settings')) return Response.json({success:true,result:{bindings:authBindings}});
    if(url.endsWith('/raymond-gray-auth-staging/schedules')) return Response.json({success:true,result:{schedules}});
    if(url.endsWith('/raymond-gray-vmms-employee-stage/subdomain')) return Response.json({success:true,result:{enabled:false}});
    if(url.endsWith('/raymond-gray-vmms-employee-stage/settings')) return Response.json({success:true,result:{
      bindings:[{name:'VMMS_EMPLOYEE_STAGE_ENABLED',type:'plain_text',text:'disabled'}]}});
    const base=`https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/${uiProof.worker}`;
    assert.ok(url.startsWith(`${base}/`));
    if(url===`${base}/settings`) return Response.json({success:true,result:{bindings:[
      {name:'AUTH_STAGE',type:'service',service:'raymond-gray-auth-staging'},
      {name:'EMPLOYEE_STAGE_DB',type:'hyperdrive',id:reviewedUiHyperdriveId},
      {name:'EMPLOYEE_WORKER_DB',type:'hyperdrive',id:uiProof.employeeHyperdriveId},
      {name:'STAFF_UI_PROOF_ENABLED',type:'plain_text',text:String(uiEnabled)},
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
  const options={fetcher,makePool,verifyHyperdrive:verifyUiHyperdrive};
  try{
    await db.exec('create role raymond_auth_managed_runtime');
    for(const file of ['000_better_auth_schema.sql','001_auth_step_up_attempts.sql','002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql','004_client_operations.sql','005_oauth_provider_fields.sql',
      '006_central_identity_suspension.sql','007_durable_auth_rate_limit.sql','008_scoped_realm_logout.sql'])
      await db.exec(await readFile(new URL(`../identity/beta-evaluation/migrations/${file}`,import.meta.url),'utf8'));
    await db.exec(`insert into "user"(id,name,email,"emailVerified",banned,"banReason","twoFactorEnabled")
      values('rg-employee-pilot-bootstrap','Synthetic','bootstrap@example.test',true,true,null,false),
      ('rg-employee-pilot-admin-20261231','Synthetic admin','employee-pilot-admin-20261231@example.test',true,true,
      'Synthetic employee pilot retired',false);
      insert into account(id,"accountId","providerId","userId","updatedAt")
      values('synthetic-admin-account','rg-employee-pilot-admin-20261231','credential',
      'rg-employee-pilot-admin-20261231',now());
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
    await assert.rejects(uiProofStage({...env,UI_PROOF_HYPERDRIVE_ID:'invalid'},'bootstrap',options));
    await assert.rejects(uiProofStage({...env,GITHUB_REF:'refs/heads/main'},'bootstrap',options));
    await uiProofStage(env,'preflight',options);
    assert.equal(bindings.size,0);
    // Replay each protected preflight boundary using only the synthetic
    // provider responses and in-memory database. No network requests occur.
    const boundaries=[
      ['hyperdrive-network','/hyperdrive/configs/'],
      ['ui-worker-metadata',`/workers/scripts/${uiProof.worker}/settings`],
      ['auth-baseline','/raymond-gray-auth-staging/settings'],
      ['private-worker-baseline','/raymond-gray-vmms-employee-stage/subdomain'],
      ['neon-connection-scope','https://console.neon.tech/'],
    ];
    for(const [stage,match] of boundaries){
      const failFetch=async(url,init)=>{
        if(String(url).includes(match)) throw Error('synthetic private provider detail');
        return fetcher(url,init);
      };
      await assert.rejects(uiProofStage(env,'preflight',{...options,fetcher:failFetch}),
        error=>error.stage===stage&&error.message===`UI staging guard failed at ${stage}`);
    }
    const queries=[
      ['database-scope','select current_user'],
      ['administrator-pregrant','select 1 from "user" u where'],
      ['schema-and-resource-scope','as migrated'],
      ['employee-client-scope','as client,'],
    ];
    for(const [stage,match] of queries){
      const failQuery=async(sql,params)=>{
        if(sql.includes(match)) throw Error('synthetic private database detail');
        return query(sql,params);
      };
      const failPool=()=>({connect:async()=>({query:failQuery,release(){}}),end:async()=>{}});
      await assert.rejects(uiProofStage(env,'preflight',{...options,makePool:failPool}),
        error=>error.stage===stage&&error.message===`UI staging guard failed at ${stage}`);
    }
    assert.equal(bindings.size,0);
    await assert.rejects(uiProofStage({...env,UI_PROOF_HYPERDRIVE_ID:'invalid'},'preflight',options));
    await assert.rejects(uiProofStage(env,'bootstrap',{...options,fetcher:async()=>Response.json({
      success:true,result:{id:env.UI_PROOF_HYPERDRIVE_ID,name:uiProof.worker,caching:{disabled:false},origin:{}}
    })}));
    const grant=async()=>db.exec(`insert into "managedIdentityAdmin"("userId","createdBy")
      values('rg-employee-pilot-admin-20261231','rg-employee-pilot-bootstrap');
      insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
      values(gen_random_uuid()::text,'rg-employee-pilot-bootstrap','employee_pilot.synthetic_admin_granted',
      'user','rg-employee-pilot-admin-20261231','employee_pilot','success');`);
    const revoke=async()=>db.exec(`delete from "managedIdentityAdmin" where "userId"='rg-employee-pilot-admin-20261231';
      insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
      values(gen_random_uuid()::text,'rg-employee-pilot-bootstrap','employee_pilot.synthetic_admin_revoked',
      'user','rg-employee-pilot-admin-20261231','employee_pilot','success');`);
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await grant();
    await assert.rejects(uiProofStage(env,'preflight',options));
    await requireUiPregrant({query});
    // Match the restricted runtime's read-only administrator table access.
    await db.exec(`create role ui_proof_test_runtime;
      grant usage on schema public to ui_proof_test_runtime;
      grant select on "managedIdentityAdmin","managedIdentityAudit","session","twoFactor","managedRealmMembership","user",account
        to ui_proof_test_runtime;
      grant update on "user" to ui_proof_test_runtime;
      set role ui_proof_test_runtime;`);
    try{await requireUiPregrant({query});}
    finally{await db.exec('reset role');}
    await uiProofStage(env,'bootstrap',options);
    assert.equal(bindings.size,4);
    for(const [id,key] of [[uiProof.client,'OIDC_CLIENT_SECRET'],[uiProof.reader,'REALM_CLIENT_SECRET'],
      [uiProof.employeeClient,'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET']]){
      const row=(await db.query('select "clientSecret",disabled from "oauthClient" where "clientId"=$1',[id])).rows[0];
      assert.equal(row.disabled,false);
      assert.equal(row.clientSecret,createHash('sha256').update(bindings.get(key)).digest('base64url'));
    }
    await uiProofStage(env,'verify',options);
    await db.exec('update "managedIdentityAdmin" set "createdAt"=now()-interval \'11 minutes\'');
    await assert.rejects(uiProofStage(env,'verify',options));
    await db.exec('update "managedIdentityAdmin" set "createdAt"=now()-interval \'5 seconds\'');
    const verify=(e,mode,o)=>uiProofStage(e,mode,{...o,makePool});
    await guardUiDeployment(env,'deploy',{fetcher,verify});
    const enabled=await makeUiStageConfig('enabled');
    const disabled=await makeUiStageConfig('disabled');
    assert.equal(enabled.services[0].service,uiProof.worker);
    assert.deepEqual(enabled.triggers.crons,['* * * * *']);
    assert.deepEqual(disabled.triggers.crons,[]);
    assert.equal(disabled.services?.length||0,0);
    const now=Math.floor(Date.now()/1000);
    assert.equal(Number(enabled.vars.AUTH_EMPLOYEE_PILOT_UNTIL)-now,1200);
    assert.equal(JSON.parse(enabled.vars.AUTH_SCOPED_REALM_REVOCATION).expiresAt-now,1800);
    authBindings=[
      ...Object.entries(enabled.vars).map(([name,value])=>({name,type:'plain_text',text:value})),
      {name:'VMMS_SCOPED_LOGOUT_RECEIVER',type:'service',service:uiProof.worker}
    ];
    schedules=[{cron:'* * * * *'}];
    uiEnabled=true;
    await assert.rejects(guardUiDeployment(env,'disable',{fetcher,verify}));
    // Exercise the actual fixture lifecycle with the independently supplied
    // grant. Browser and signed delivery are separate hosted proof gates.
    const accounts=[
      {id:'rg-vmms-ui-proof-admin-20261231',email:'vmms-ui-proof-admin-20261231@example.test',password:'synthetic-password-admin'},
      {id:'rg-vmms-ui-proof-switch-20261231',email:'vmms-ui-proof-switch-20261231@example.test',password:'synthetic-password-switch'}
    ];
    const authAdmin={id:'rg-employee-pilot-admin-20261231',email:'employee-pilot-admin-20261231@example.test',
      password:'synthetic-password-owner'};
    const pool=makePool();
    await seedUiProofFixtures(pool,accounts,authAdmin);
    await retireUiProofFixtures(pool);
    uiEnabled=false;
    await guardUiDeployment(env,'disable',{fetcher,verify});
    authBindings=[];schedules=[];
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await db.exec(`insert into "managedRealmMembership"("realmId","userId","createdBy")
      values('rg-vmms-ui-proof','rg-employee-pilot-bootstrap','rg-employee-pilot-bootstrap')`);
    await assert.rejects(uiProofStage(env,'retire',options));
    await db.exec('update "managedRealmMembership" set status=\'suspended\' where "realmId"=\'rg-vmms-ui-proof\'');
    await db.exec(`insert into "managedRealmLogoutOutbox"
      (id,"realmId","userId","clientId",version,"revokedAt","actorId")
      values('synthetic-outbox','rg-vmms-ui-proof','rg-employee-pilot-bootstrap',
      'rg-vmms-ui-proof-oidc-v1',2,now(),'rg-employee-pilot-bootstrap')`);
    await assert.rejects(uiProofStage(env,'retire',options));
    await revoke();
    await assert.rejects(uiProofStage(env,'retire',options));
    await db.exec('update "managedRealmLogoutOutbox" set status=\'delivered\' where id=\'synthetic-outbox\'');
    await uiProofStage(env,'retire',options);
    assert.equal(bindings.size,0);
    // A partial secret transfer must remain recoverable through retirement.
    await db.query(`update "oauthClient" set "expiresAt"=now()-interval '61 minutes'
      where "clientId" in ($1,$2)`,[uiProof.client,uiProof.reader]);
    await uiProofStage(env,'preflight',options);
    assert.equal(bindings.size,0);
    await grant();
    const failTransfer=async(url,init)=>{
      if(String(url).endsWith('/secrets')&&JSON.parse(init.body).name==='REALM_CLIENT_SECRET')
        return new Response(null,{status:500});
      return fetcher(url,init);
    };
    await assert.rejects(uiProofStage(env,'bootstrap',{fetcher:failTransfer,makePool}));
    await assert.rejects(uiProofStage(env,'retire',options));
    await revoke();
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
    await assert.rejects(uiProofStage(env,'preflight',options));
    await assert.rejects(uiProofStage(env,'bootstrap',options));
    await db.query('update "oauthClient" set "redirectUris"=$2::jsonb where "clientId"=$1',
      [uiProof.client,JSON.stringify([`${uiProof.origin}/api/v1/auth/oidc/callback`])]);
    await grant();
    await uiProofStage(env,'bootstrap',options);
    assert.equal(bindings.size,4);
    await uiProofStage(env,'verify',options);
    await revoke();
    await uiProofStage(env,'retire',options);
    assert.equal(bindings.size,0);
  }finally{await db.close();}
});

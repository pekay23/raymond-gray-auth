import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import {seedUiProofFixtures,retireUiProofFixtures} from './ui-proof-runner.mjs';

test('UI synthetic fixture lifecycle keeps the temporary admin grant external', {timeout:60000},async()=>{
  const db=new PGlite();
  const pool={connect:async()=>({release(){},query:async(sql,params)=>{
    if(sql==='select current_user as role,current_database() as db,current_schema() as schema')
      return {rows:[{role:'identity_eval_runtime',db:'identity_preview_runtime',schema:'cloudflare_migration_fixture'}]};
    const result=await db.query(sql,params);
    return {...result,rowCount:result.affectedRows||result.rows.length};
  }})};
  const accounts=[
    {id:'rg-vmms-ui-proof-admin-20261231',email:'vmms-ui-proof-admin-20261231@example.test',password:'synthetic-password-for-test-admin'},
    {id:'rg-vmms-ui-proof-switch-20261231',email:'vmms-ui-proof-switch-20261231@example.test',password:'synthetic-password-for-test-switch'}
  ];
  const authAdmin={id:'rg-employee-pilot-admin-20261231',email:'employee-pilot-admin-20261231@example.test',
    password:'synthetic-password-for-auth-test'};
  try{
    await db.exec('create role raymond_auth_managed_runtime');
    for(const file of ['000_better_auth_schema.sql','001_auth_step_up_attempts.sql','002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql','004_client_operations.sql','005_oauth_provider_fields.sql',
      '006_central_identity_suspension.sql','007_durable_auth_rate_limit.sql'])
      await db.exec(await readFile(new URL(`../identity/beta-evaluation/migrations/${file}`,import.meta.url),'utf8'));
    await db.exec(`insert into "user"(id,name,email,"emailVerified",banned,"banReason","twoFactorEnabled")
      values('rg-employee-pilot-bootstrap','Synthetic actor','bootstrap@example.test',true,true,null,false),
      ('rg-employee-pilot-admin-20261231','Synthetic admin','employee-pilot-admin-20261231@example.test',
      true,true,'Synthetic employee pilot retired',false);
      insert into account(id,"accountId","providerId","userId","updatedAt")
      values('synthetic-account','rg-employee-pilot-admin-20261231','credential','rg-employee-pilot-admin-20261231',now());
      insert into "managedRealm"(id,slug,name,"createdBy")
      values('rg-vmms-ui-proof','rg-vmms-ui-proof','Synthetic','rg-employee-pilot-bootstrap');`);
    await assert.rejects(seedUiProofFixtures(pool,accounts,authAdmin));
    // Simulate the separately controlled owner transaction while the account
    // remains banned. The runner never grants or removes administrator access.
    await db.exec(`insert into "managedIdentityAdmin"("userId","createdBy")
      values('rg-employee-pilot-admin-20261231','rg-employee-pilot-bootstrap')`);
    await assert.rejects(seedUiProofFixtures(pool,accounts,authAdmin));
    await db.exec(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
      values('synthetic-grant-audit','rg-employee-pilot-bootstrap','employee_pilot.synthetic_admin_granted',
      'user','rg-employee-pilot-admin-20261231','employee_pilot','success')`);
    await db.exec('update "managedIdentityAdmin" set "createdAt"=now()-interval \'11 minutes\'');
    await assert.rejects(seedUiProofFixtures(pool,accounts,authAdmin));
    await db.exec('update "managedIdentityAdmin" set "createdAt"=now()-interval \'1 second\'');
    await seedUiProofFixtures(pool,accounts,authAdmin);
    assert.equal((await db.query('select count(*)::int as n from "managedIdentityAdmin"')).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int as n from account where "providerId"=\'google\'')).rows[0].n,2);
    await assert.rejects(seedUiProofFixtures(pool,accounts,authAdmin));
    await retireUiProofFixtures(pool);
    assert.equal((await db.query('select count(*)::int as n from "managedIdentityAdmin"')).rows[0].n,1);
    assert.equal((await db.query('select count(*)::int as n from "user" where banned=true')).rows[0].n,4);
    assert.equal((await db.query('select count(*)::int as n from account where password is not null')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int as n from account where "providerId"=\'google\'')).rows[0].n,0);
    assert.equal((await db.query('select count(*)::int as n from "managedIdentityAudit" where action like \'ui_proof.synthetic_provider_%\'')).rows[0].n,4);
  }finally{await db.close();}
});

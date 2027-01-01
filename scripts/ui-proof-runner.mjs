// Protected staging CI only. Seed passwords and TOTP material never leave this process.
import {randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {uiProof} from './ui-proof-stage.mjs';
import {proveUi} from './ui-proof-browser.mjs';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {hashPassword}=await import(pathToFileURL(require.resolve('better-auth/crypto')).href);
const ids=['rg-vmms-ui-proof-admin-20261231','rg-vmms-ui-proof-switch-20261231'];
const emails=['vmms-ui-proof-admin-20261231@example.test','vmms-ui-proof-switch-20261231@example.test'];
const googleAccounts=['synthetic-google-vmms-ui-admin-20261231','synthetic-google-vmms-ui-switch-20261231'];
const authAdminId='rg-employee-pilot-admin-20261231';
const authAdminEmail='employee-pilot-admin-20261231@example.test';
const check=value=>{if(!value)throw Error('protected scope rejected');};
async function checkDatabase(db){
  const {rows:[scope]}=await db.query('select current_user as role,current_database() as db,current_schema() as schema');
  check(scope?.role==='identity_eval_runtime'&&scope.db==='identity_preview_runtime'&&scope.schema==='cloudflare_migration_fixture');
}

async function poolFor(env){
  check(env.GITHUB_ACTIONS==='true' && env.GITHUB_REF==='refs/heads/codex/ui-proof-auth-bridge' &&
    env.CONFIRM_UI_SHA===env.GITHUB_SHA && /^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'') &&
    env.UI_PROOF_ENABLED==='synthetic-only' && env.UI_PROOF_MEMBERSHIP_APPROVED==='synthetic-only' &&
    env.NEON_API_KEY && env.CLOUDFLARE_API_TOKEN && env.AUTH_STAGING_ACCESS_TOKEN &&
    /^[a-f0-9]{32}$/.test(uiProof.hyperdriveId||''));
  const cfBase='https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/';
  async function settings(worker){
    const res=await fetch(`${cfBase+worker}/settings`,{headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`}});
    check(res.ok);const body=await res.json();check(body.success);return body.result.bindings;
  }
  const ui=await settings(uiProof.worker),auth=await settings('raymond-gray-auth-staging');
  const plain=(b,n)=>b.find(x=>x.name===n&&x.type==='plain_text')?.text;
  const from=Date.parse(plain(ui,'STAFF_UI_PROOF_FROM')),until=Date.parse(plain(ui,'STAFF_UI_PROOF_UNTIL'));
  const scoped=JSON.parse(plain(auth,'AUTH_SCOPED_REALM_REVOCATION')||'null');
  check(plain(ui,'STAFF_UI_PROOF_ENABLED')==='synthetic-only' && Number.isFinite(from) && Number.isFinite(until) &&
    from<=Date.now() && until>Date.now() && until-from<=1800000 &&
    ui.some(b=>b.name==='EMPLOYEE_STAGE_DB'&&b.type==='hyperdrive'&&b.id===uiProof.hyperdriveId) &&
    ui.some(b=>b.name==='EMPLOYEE_WORKER_DB'&&b.type==='hyperdrive'&&b.id===uiProof.employeeHyperdriveId) &&
    ui.some(b=>b.name==='AUTH_STAGE'&&b.type==='service'&&b.service==='raymond-gray-auth-staging') &&
    ['OIDC_CLIENT_SECRET','REALM_CLIENT_SECRET','AUTH_STAGING_ACCESS_TOKEN','SESSION_SECRET','VMMS_EMPLOYEE_STAGE_CLIENT_SECRET'].every(
      n=>ui.some(b=>b.name===n&&b.type==='secret_text')) &&
    plain(auth,'AUTH_EMPLOYEE_PILOT_ENABLED')==='true' &&
    Number(plain(auth,'AUTH_EMPLOYEE_PILOT_UNTIL'))>Date.now()/1000 &&
    Number(plain(auth,'AUTH_EMPLOYEE_PILOT_UNTIL'))<=Date.now()/1000+1200 &&
    plain(auth,'AUTH_EMPLOYEE_PILOT_CLIENT_ID')===uiProof.employeeClient &&
    plain(auth,'AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID')===uiProof.client &&
    scoped?.realmId===uiProof.realm && scoped.clientId===uiProof.client && scoped.serviceClientId===uiProof.reader &&
    scoped.backchannelUri===`${uiProof.origin}/api/v1/auth/oidc/backchannel-logout` &&
    scoped.expiresAt>Date.now()/1000 && scoped.expiresAt<=Date.now()/1000+1800 &&
    auth.some(b=>b.name==='VMMS_SCOPED_LOGOUT_RECEIVER'&&b.type==='service'&&b.service===uiProof.worker));
  const url=new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search=new URLSearchParams({branch_id:'br-late-boat-bdmon37g',endpoint_id:'ep-raspy-grass-bdzmtr7w',
    database_name:'identity_preview_runtime',role_name:'identity_eval_runtime',pooled:'false'});
  const response=await fetch(url,{headers:{authorization:`Bearer ${env.NEON_API_KEY}`,accept:'application/json'}});
  check(response.ok);const uri=new URL((await response.json()).uri);
  check(uri.protocol==='postgresql:'&&uri.hostname==='ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech'&&
    decodeURIComponent(uri.username)==='identity_eval_runtime'&&uri.pathname==='/identity_preview_runtime'&&
    !uri.port&&!uri.searchParams.has('options'));
  uri.search='';uri.searchParams.set('sslmode','verify-full');
  const pool=new pg.Pool({connectionString:uri.href,max:2,connectionTimeoutMillis:10000,
    options:'-c search_path=cloudflare_migration_fixture'});
  const {rows:[scope]}=await pool.query('select current_user as role,current_database() as db,current_schema() as schema');
  if(scope?.role!=='identity_eval_runtime'||scope.db!=='identity_preview_runtime'||scope.schema!=='cloudflare_migration_fixture'){
    await pool.end();throw Error('database scope rejected');
  }
  return pool;
}
export async function seedUiProofFixtures(pool,accounts,authAdmin){
  check(accounts.length===2&&accounts.every((a,i)=>a.id===ids[i]&&a.email===emails[i]&&a.password.length>=24)&&
    authAdmin.id===authAdminId&&authAdmin.email===authAdminEmail&&authAdmin.password.length>=24);
  const db=await pool.connect();
  try{
    await db.query('begin');
    await checkDatabase(db);
    const actor=await db.query('select 1 from "user" where id=$1 and banned=true and email like \'%@example.test\'',[uiProof.actor]);
    const realm=await db.query('select 1 from "managedRealm" where id=$1 and status=\'active\'',[uiProof.realm]);
    const collision=await db.query('select 1 from "user" where id=any($1::text[]) or lower(email)=any($2::text[])',[ids,emails]);
    check(actor.rowCount===1&&realm.rowCount===1&&collision.rowCount===0);
    const previous=await db.query(`select 1 from "user" where id=$1 and email=$2 and banned=true
      and "banReason"='Synthetic employee pilot retired' and "twoFactorEnabled"=false for update`,[authAdminId,authAdminEmail]);
    // The owner grants the exact banned fixture before activation. This avoids
    // racing a human action against a running browser job. Require its paired,
    // recent audit event before enabling the synthetic login.
    const privileges=await db.query(`select 1 from "managedIdentityAdmin" a
      where a."userId"=$1 and a."createdBy"=$2
        and a."createdAt" between now()-interval '10 minutes' and now()
        and exists(select 1 from "managedIdentityAudit" e
          where e."actorId"=$2 and e."targetId"=$1 and e."targetType"='user'
            and e.action='employee_pilot.synthetic_admin_granted' and e.outcome='success'
            and e."createdAt" between a."createdAt" and now())
      for update`,[authAdminId,uiProof.actor]);
    const sessions=await db.query('select 1 from "session" where "userId"=$1',[authAdminId]);
    const factors=await db.query('select 1 from "twoFactor" where "userId"=$1',[authAdminId]);
    const otherAccounts=await db.query('select 1 from account where "userId"=$1 and "providerId"<>\'credential\'',[authAdminId]);
    const memberships=await db.query('select 1 from "managedRealmMembership" where "userId"=$1 and status=\'active\'',[authAdminId]);
    check(previous.rowCount===1&&privileges.rowCount===1&&!sessions.rowCount&&!factors.rowCount&&
      !otherAccounts.rowCount&&!memberships.rowCount);
    const updated=await db.query('update account set password=$3,"updatedAt"=now() where "userId"=$1 and "providerId"=$2',
      [authAdminId,'credential',await hashPassword(authAdmin.password)]);
    check(updated.rowCount===1);
    await db.query('update "user" set banned=false,"banReason"=null,"banExpires"=null,"updatedAt"=now() where id=$1',[authAdminId]);
    for(const account of accounts){
      await db.query('insert into "user"(id,name,email,"emailVerified",banned,"twoFactorEnabled") values($1,$2,$3,true,false,false)',
        [account.id,`Synthetic UI proof ${account.id===ids[0]?'administrator':'switch target'}`,account.email]);
      await db.query('insert into account(id,"accountId","providerId","userId",password,"updatedAt") values($1,$2,\'credential\',$2,$3,now())',
        [randomUUID(),account.id,await hashPassword(account.password)]);
      await db.query('insert into account(id,"accountId","providerId","userId","updatedAt") values($1,$2,\'google\',$3,now())',
        [randomUUID(),googleAccounts[ids.indexOf(account.id)],account.id]);
      await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
        values($1,$2,'ui_proof.synthetic_provider_linked','user',$3,'administration','success')`,
      [randomUUID(),uiProof.actor,account.id]);
    }
    await db.query('commit');
  }catch{await db.query('rollback').catch(()=>{});throw Error('synthetic seed rejected');}
  finally{db.release();}
}
export async function retireUiProofFixtures(pool){
  const db=await pool.connect();
  try{
    await db.query('begin');
    await checkDatabase(db);
    for(const [id,email] of [...ids.map((id,i)=>[id,emails[i]]),[authAdminId,authAdminEmail]]){
      const row=await db.query('select 1 from "user" where id=$1 and email=$2 for update',[id,email]);
      check(row.rowCount===1);
      await db.query('update "user" set banned=true,"banReason"=$2,"banExpires"=null,"twoFactorEnabled"=false,"updatedAt"=now() where id=$1',
        [id,id===authAdminId?'Synthetic employee pilot retired':'Synthetic UI proof retired']);
      await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1',[id]);
      await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1',[id]);
      await db.query('delete from "session" where "userId"=$1',[id]);
      await db.query('delete from "twoFactor" where "userId"=$1',[id]);
      await db.query('update account set password=null,"updatedAt"=now() where "userId"=$1 and "providerId"=\'credential\'',[id]);
      if(ids.includes(id)){
        const removed=await db.query('delete from account where "userId"=$1 and "providerId"=\'google\' and "accountId"=$2',
          [id,googleAccounts[ids.indexOf(id)]]);
        check(removed.rowCount===1);
        await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
          values($1,$2,'ui_proof.synthetic_provider_retired','user',$3,'administration','success')`,
        [randomUUID(),uiProof.actor,id]);
      }
    }
    await db.query('commit');
  }catch{await db.query('rollback').catch(()=>{});throw Error('synthetic retirement requires review');}
  finally{db.release();}
}
export async function runUiProof(env=process.env){
  const pool=await poolFor(env);
  const accounts=ids.map((id,i)=>({id,email:emails[i],password:randomBytes(32).toString('base64url')}));
  const authAdmin={id:authAdminId,email:authAdminEmail,password:randomBytes(32).toString('base64url')};
  let seeded=false;
  try{
    await seedUiProofFixtures(pool,accounts,authAdmin);seeded=true;
    console.log('Synthetic identities seeded with the separately authorized temporary admin grant.');
    let proofPassed=false;
    try{
      const result=await proveUi({gateToken:env.AUTH_STAGING_ACCESS_TOKEN,authAdmin,admin:accounts[0],target:accounts[1]},env);
      proofPassed=true;return result;
    }finally{
      const deadlineDelivery=Date.now()+150000;
      while(true){
        const pending=await pool.query(`select count(*)::int as n from "managedRealmLogoutOutbox"
          where "realmId"=$1 and status='pending'`,[uiProof.realm]);
        const active=await pool.query(`select count(*)::int as n from "managedRealmMembership"
          where "realmId"=$1 and status='active'`,[uiProof.realm]);
        const delivered=await pool.query(`select count(*)::int as n from "managedRealmLogoutOutbox"
          where "realmId"=$1 and status='delivered'`,[uiProof.realm]);
        if(!pending.rows[0].n&&!active.rows[0].n&&(!proofPassed||delivered.rows[0].n>=2))break;
        check(Date.now()<deadlineDelivery);await delay(3000);
      }
    }
  }finally{try{if(seeded)await retireUiProofFixtures(pool);}finally{await pool.end();}}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await runUiProof();console.log('Synthetic UI proof and credential retirement completed.');}
  catch{console.error('Synthetic UI proof failed; inspect protected cleanup and remove the temporary admin grant.');process.exitCode=1;}
}

// Protected staging CI only. Never run against production or a local developer database.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import {uiHyperdriveId,requireUiHyperdriveAttestation,UiHyperdriveGuardError} from './ui-proof-hyperdrive.mjs';
import {requireUiPregrant,requireUiPregrantAbsent} from './ui-proof-pregrant.mjs';

export const uiProof = Object.freeze({
  worker:'raymond-gray-vmms-ui-proof-stage',
  origin:'https://raymond-gray-vmms-ui-proof-stage.workers.dev',
  authOrigin:'https://raymond-gray-auth-staging.mazisiparkes.workers.dev',
  realm:'rg-vmms-ui-proof', client:'rg-vmms-ui-proof-oidc-v1',
  reader:'rg-vmms-ui-proof-membership-read-v1',
  employeeHyperdriveId:'54f1c13d23104bb09218dae6e4c2d6d9',
  employeeClient:'rg-vmms-employee-pilot-v1',
  actor:'rg-employee-pilot-bootstrap',
});
const callback = `${uiProof.origin}/api/v1/auth/oidc/callback`;
const logout = `${uiProof.origin}/api/v1/auth/oidc/logout/callback`;
const backchannel = `${uiProof.origin}/api/v1/auth/oidc/backchannel-logout`;
const audience = `${uiProof.authOrigin}/internal/v1/realm-memberships/check`;
const employeeAudience=`${uiProof.authOrigin}/internal/v1/vmms/invitations`;
const employeeBinding='VMMS_EMPLOYEE_STAGE_CLIENT_SECRET';
const hash = value => createHash('sha256').update(value).digest('base64url');

class UiProofGuardFailure extends Error {
  constructor(stage){super(`UI staging guard failed at ${stage}`);this.stage=stage;}
}

// Only fixed stage names may reach CI output. Never expose provider errors,
// connection strings, query parameters or secret values.
export async function uiProofStage(env, mode, options={}) {
  const progress={stage:'configuration'};
  try{return await runUiProofStage(env,mode,options,progress);}
  catch(error){throw new UiProofGuardFailure(error instanceof UiHyperdriveGuardError?error.code:progress.stage);}
}

async function runUiProofStage(env, mode, {fetcher=fetch, makePool=options=>new pg.Pool(options),verifyHyperdrive=requireUiHyperdriveAttestation}={}, progress) {
  if (env.GITHUB_ACTIONS!=='true' || env.GITHUB_REF!=='refs/heads/codex/ui-proof-auth-bridge' ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA||'') || env.CONFIRM_UI_SHA!==env.GITHUB_SHA ||
      env.CONFIRM_SCOPE!==uiProof.client || !['preflight','bootstrap','verify','retire'].includes(mode) ||
      !env.NEON_API_KEY || !env.CLOUDFLARE_API_TOKEN ||
      (['preflight','bootstrap'].includes(mode) && !env.AUTH_STAGING_ACCESS_TOKEN)) throw Error('configuration rejected');
  const hyperdriveId=uiHyperdriveId(env);
  progress.stage='hyperdrive-metadata';
  await verifyHyperdrive(env,fetcher);
  progress.stage='ui-worker-metadata';
  const cfBase=`https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/${uiProof.worker}`;
  async function cf(path,method='GET',body) {
    const res=await fetcher(cfBase+path,{method,headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`,
      'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    if(!res.ok) throw Error('worker operation rejected');
    const result=await res.json(); if(!result.success) throw Error('worker operation rejected');
    return result.result;
  }
  const bindings=(await cf('/settings'))?.bindings||[];
  const has=(name,type)=>bindings.some(b=>b.name===name&&b.type===type);
  const plain=(name,value)=>bindings.some(b=>b.name===name&&b.type==='plain_text'&&b.text===value);
  if (!bindings.some(b=>b.name==='AUTH_STAGE'&&b.type==='service'&&b.service==='raymond-gray-auth-staging') ||
      !bindings.some(b=>b.name==='EMPLOYEE_STAGE_DB'&&b.type==='hyperdrive'&&b.id===hyperdriveId) ||
      !bindings.some(b=>b.name==='EMPLOYEE_WORKER_DB'&&b.type==='hyperdrive'&&b.id===uiProof.employeeHyperdriveId) ||
      !plain('STAFF_UI_PROOF_ENABLED','false') ||
      (['preflight','bootstrap'].includes(mode) && ['OIDC_CLIENT_SECRET','REALM_CLIENT_SECRET','AUTH_STAGING_ACCESS_TOKEN',employeeBinding].some(n=>bindings.some(b=>b.name===n))) ||
      (mode==='verify' && !['OIDC_CLIENT_SECRET','REALM_CLIENT_SECRET','AUTH_STAGING_ACCESS_TOKEN',employeeBinding].every(n=>has(n,'secret_text'))))
    throw Error('worker scope rejected');
  if(mode!=='verify'){
    progress.stage='auth-baseline';
    const authBase='https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/raymond-gray-auth-staging';
    const readAuth=async path=>{
      const response=await fetcher(authBase+path,{headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`}});
      if(!response.ok) throw Error('Auth staging inspection rejected');
      const result=await response.json();
      if(!result.success) throw Error('Auth staging inspection rejected');
      return result.result;
    };
    const authBindings=(await readAuth('/settings'))?.bindings;
    const schedules=(await readAuth('/schedules'))?.schedules;
    if(!Array.isArray(authBindings)||!Array.isArray(schedules)||schedules.length ||
      authBindings.some(b=>['AUTH_SCOPED_REALM_REVOCATION','VMMS_SCOPED_LOGOUT_RECEIVER',
        'AUTH_EMPLOYEE_PILOT_ENABLED','AUTH_EMPLOYEE_PILOT_UNTIL'].includes(b.name)))
      throw Error('Auth scoped deployment must be disabled');
  }
  progress.stage='private-worker-baseline';
  const privateBase='https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/raymond-gray-vmms-employee-stage';
  const readPrivate=async path=>{
    const res=await fetcher(privateBase+path,{headers:{authorization:`Bearer ${env.CLOUDFLARE_API_TOKEN}`}});
    if(!res.ok) throw Error('private pilot inspection rejected');
    const body=await res.json();if(!body.success) throw Error('private pilot inspection rejected');
    return body.result;
  };
  const privateDomain=await readPrivate('/subdomain'),privateBindings=(await readPrivate('/settings'))?.bindings;
  if(privateDomain?.enabled!==false||privateDomain.previews_enabled===true||!Array.isArray(privateBindings)||
    !privateBindings.some(b=>b.name==='VMMS_EMPLOYEE_STAGE_ENABLED'&&b.type==='plain_text'&&b.text==='disabled')||
    privateBindings.some(b=>b.name===employeeBinding)) throw Error('private pilot must be disabled');
  progress.stage='neon-connection-scope';
  const url=new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search=new URLSearchParams({branch_id:'br-late-boat-bdmon37g',endpoint_id:'ep-raspy-grass-bdzmtr7w',
    database_name:'identity_preview_runtime',role_name:'identity_eval_runtime',pooled:'false'});
  const response=await fetcher(url,{headers:{authorization:`Bearer ${env.NEON_API_KEY}`,accept:'application/json'}});
  if(!response.ok) throw Error('preview connection unavailable');
  const uri=new URL((await response.json()).uri);
  if(uri.protocol!=='postgresql:' || uri.hostname!=='ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
     decodeURIComponent(uri.username)!=='identity_eval_runtime' || uri.pathname!=='/identity_preview_runtime' ||
     uri.port || uri.searchParams.has('options')) throw Error('preview scope rejected');
  uri.search='';uri.searchParams.set('sslmode','verify-full');
  const pool=makePool({connectionString:uri.href,max:1,connectionTimeoutMillis:10000,options:'-c search_path=cloudflare_migration_fixture'});
  let db, committed=false;
  try {
    progress.stage='database-scope';
    db=await pool.connect();
    const {rows:[scope]}=await db.query('select current_user as role,current_database() as db,current_schema() as schema');
    if(scope?.role!=='identity_eval_runtime'||scope.db!=='identity_preview_runtime'||scope.schema!=='cloudflare_migration_fixture')
      throw Error('database scope rejected');
    await db.query(mode==='preflight'?'begin read only':'begin');
    progress.stage='administrator-pregrant';
    if(mode==='preflight') await requireUiPregrantAbsent(db);
    if(mode==='bootstrap'||mode==='verify') await requireUiPregrant(db);
    progress.stage='schema-and-resource-scope';
    const {rows:[safe]}=await db.query(`select
      exists(select 1 from "managedIdentitySchemaMigration" where version=8) as migrated,
      exists(select 1 from "user" where id=$1 and banned=true and email like '%@example.test') as actor,
      exists(select 1 from "oauthResource" where identifier=$2 and (not $3::boolean or disabled=true) and "accessTokenTtl"=300
        and "accessTokenFormat"='jwt' and "allowedScopes"='["realm.membership.read"]'::jsonb) as resource,
      not exists(select 1 from "oauthClientResource" r join "oauthClient" c on c."clientId"=r."clientId"
        where r."resourceId"=$2 and c.disabled=false and ($3::boolean or c."clientId"<>$4)) as no_active_reader`,
    [uiProof.actor,audience,['preflight','bootstrap'].includes(mode),uiProof.reader]);
    if(!safe || !Object.values(safe).every(v=>v===true)) throw Error('preview preflight rejected');
    progress.stage='employee-client-scope';
    const {rows:[employee]}=await db.query(`select
      exists(select 1 from "oauthClient" where "clientId"=$1 and "tokenEndpointAuthMethod"='client_secret_post'
        and "grantTypes"='["client_credentials"]'::jsonb and "clientCredentialsScopes"='["employee.invitations"]'::jsonb
        and ($3::boolean is null or disabled=$3)) as client,
      exists(select 1 from "oauthResource" where identifier=$2 and disabled=false and "accessTokenTtl"=300
        and "allowedScopes"='["employee.invitations"]'::jsonb) as resource,
      exists(select 1 from "oauthClientResource" where "clientId"=$1 and "resourceId"=$2) as link,
      not exists(select 1 from "oauthClientResource" r join "oauthClient" c on c."clientId"=r."clientId"
        where r."resourceId"=$2 and c.disabled=false and c."clientId"<>$1) as exclusive`,
    [uiProof.employeeClient,employeeAudience,mode==='retire'?null:['preflight','bootstrap'].includes(mode)]);
    if(!employee||!Object.values(employee).every(v=>v===true)) throw Error('employee client scope rejected');
    if(['preflight','bootstrap'].includes(mode)) {
      progress.stage='retired-registration';
      const {rows:[collision]}=await db.query(`select
        exists(select 1 from "managedRealm" where id=$1 or slug=$1) as realm,
        exists(select 1 from "oauthClient" where "clientId" in ($2,$3)) as client`,[uiProof.realm,uiProof.client,uiProof.reader]);
      const reuse=collision.realm || collision.client;
      if(reuse){
        // A previous pilot retains its audit-linked records. Reuse only the
        // exact retired, expired registration after checking all associations.
        const {rows:[retired]}=await db.query(`select
          exists(select 1 from "managedRealm" where id=$1 and slug=$1 and status='suspended' and "createdBy"=$8) as realm,
          exists(select 1 from "managedRealmClient" where "realmId"=$1 and "clientId"=$2 and "createdBy"=$8)
            and not exists(select 1 from "managedRealmClient" where "realmId"=$1 and "clientId"<>$2) as link,
          exists(select 1 from "oauthClient" where "clientId"=$2 and disabled=true and "expiresAt"<=now()-interval '1 hour'
            and "subjectType"='public' and "tokenEndpointAuthMethod"='client_secret_basic' and "requirePKCE"=true
            and "backchannelLogoutUri"=$4 and "redirectUris"=$5::jsonb and "postLogoutRedirectUris"=$6::jsonb) as client,
          exists(select 1 from "oauthClient" where "clientId"=$3 and disabled=true and "expiresAt"<=now()-interval '1 hour'
            and "tokenEndpointAuthMethod"='client_secret_post' and "grantTypes"='["client_credentials"]'::jsonb
            and "clientCredentialsScopes"='["realm.membership.read"]'::jsonb) as reader,
          exists(select 1 from "oauthClientResource" where "clientId"=$3 and "resourceId"=$7)
            and not exists(select 1 from "oauthClientResource" where
              ("clientId"=$3 and "resourceId"<>$7) or "clientId"=$2) as resource,
          not exists(select 1 from "managedRealmMembership" where "realmId"=$1 and status='active')
            and not exists(select 1 from "managedRealmLogoutOutbox" where "realmId"=$1 and status='pending') as idle,
          exists(select 1 from "managedIdentityAudit" where "actorId"=$8 and "targetId"=$1
            and action='ui_proof.retired' and outcome='success') as audited`,
        [uiProof.realm,uiProof.client,uiProof.reader,backchannel,JSON.stringify([callback]),JSON.stringify([logout]),audience,uiProof.actor]);
        if(!retired || !Object.values(retired).every(v=>v===true)) throw Error('registration collision');
      }
      if(mode==='preflight'){await db.query('rollback');return;}
      progress.stage='registration-and-transfer';
      const clientSecret=randomBytes(32).toString('base64url'), readerSecret=randomBytes(32).toString('base64url'),
        employeeSecret=randomBytes(32).toString('base64url');
      const rotated=await db.query(`update "oauthClient" set "clientSecret"=$2,"expiresAt"=now()+interval '20 minutes',
        "updatedAt"=now() where "clientId"=$1 and disabled=true`,[uiProof.employeeClient,hash(employeeSecret)]);
      if(rotated.rowCount!==1) throw Error('employee rotation rejected');
      if(reuse){
        const rotatedClients=await db.query(`update "oauthClient" set "clientSecret"=case when "clientId"=$1 then $3 else $4 end,
          "expiresAt"=now()+interval '30 minutes',"updatedAt"=now()
          where "clientId" in ($1,$2) and disabled=true and "expiresAt"<=now()`,
        [uiProof.client,uiProof.reader,hash(clientSecret),hash(readerSecret)]);
        const reopened=await db.query('update "managedRealm" set status=\'active\',"updatedAt"=now() where id=$1 and status=\'suspended\'',[uiProof.realm]);
        if(rotatedClients.rowCount!==2 || reopened.rowCount!==1) throw Error('retired registration rejected');
      } else {
        await db.query('insert into "managedRealm"(id,slug,name,"createdBy") values($1,$1,\'Synthetic VMMS UI proof\',$2)',[uiProof.realm,uiProof.actor]);
        await db.query(`insert into "oauthClient"(id,"clientId","clientSecret",name,disabled,"subjectType",scopes,
        "clientCredentialsScopes","redirectUris","postLogoutRedirectUris","backchannelLogoutUri",
        "backchannelLogoutSessionRequired","tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes",
        "requirePKCE","enableEndSession","createdAt","updatedAt","expiresAt")
        values($1,$2,$3,'Synthetic VMMS UI proof',true,'public','["openid"]','[]',$4,$5,$6,false,
        'client_secret_basic','web','["authorization_code"]','["code"]',true,true,now(),now(),now()+interval '30 minutes')`,
        [randomUUID(),uiProof.client,hash(clientSecret),JSON.stringify([callback]),JSON.stringify([logout]),backchannel]);
        await db.query(`insert into "oauthClient"(id,"clientId","clientSecret",name,disabled,scopes,"clientCredentialsScopes",
        "redirectUris","tokenEndpointAuthMethod","applicationType","grantTypes","createdAt","updatedAt","expiresAt")
        values($1,$2,$3,'Synthetic UI membership reader',true,'[]','["realm.membership.read"]','[]',
        'client_secret_post','web','["client_credentials"]',now(),now(),now()+interval '30 minutes')`,
        [randomUUID(),uiProof.reader,hash(readerSecret)]);
        await db.query('insert into "managedRealmClient"("realmId","clientId","createdBy") values($1,$2,$3)',
          [uiProof.realm,uiProof.client,uiProof.actor]);
        await db.query('insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())',
          [randomUUID(),uiProof.reader,audience]);
      }
      await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
        values($1,$2,'ui_proof.bootstrap','realm',$3,'administration','success')`,
      [randomUUID(),uiProof.actor,uiProof.realm]);
      await db.query('commit');committed=true;
      // Transfer generated values directly to the exact staging Worker.
      for(const [name,text] of [['OIDC_CLIENT_SECRET',clientSecret],['REALM_CLIENT_SECRET',readerSecret],
        ['AUTH_STAGING_ACCESS_TOKEN',env.AUTH_STAGING_ACCESS_TOKEN],[employeeBinding,employeeSecret]]) {
        await cf('/secrets','PUT',{name,type:'secret_text',text});
      }
      await db.query('begin');
      const enabled=await db.query('update "oauthClient" set disabled=false,"updatedAt"=now() where "clientId" in ($1,$2) and disabled=true',
        [uiProof.client,uiProof.reader]);
      const employeeEnabled=await db.query('update "oauthClient" set disabled=false,"updatedAt"=now() where "clientId"=$1 and disabled=true',
        [uiProof.employeeClient]);
      const resource=await db.query('update "oauthResource" set disabled=false,"updatedAt"=now() where identifier=$1 and disabled=true',[audience]);
      if(enabled.rowCount!==2 || employeeEnabled.rowCount!==1 || resource.rowCount!==1) throw Error('enable rejected');
      await db.query('commit');committed=false;
    } else {
      progress.stage='registration-verification-or-retirement';
      // The existing shared resource must not have any other active client.
      const {rows:[state]}=await db.query(`select
        exists(select 1 from "managedRealm" where id=$1 and slug=$1) as realm,
        exists(select 1 from "managedRealmClient" where "realmId"=$1 and "clientId"=$2) as link,
        exists(select 1 from "oauthClient" where "clientId"=$2 and "subjectType"='public' and
          "tokenEndpointAuthMethod"='client_secret_basic' and "backchannelLogoutUri"=$4 and
          "redirectUris"=$5::jsonb and "postLogoutRedirectUris"=$6::jsonb and "requirePKCE"=true) as client,
        exists(select 1 from "oauthClient" where "clientId"=$3 and "tokenEndpointAuthMethod"='client_secret_post'
          and "clientCredentialsScopes"='["realm.membership.read"]'::jsonb) as reader,
        not exists(select 1 from "oauthClientResource" r join "oauthClient" c on c."clientId"=r."clientId"
          where r."resourceId"=$7 and c.disabled=false and c."clientId"<>$3) as exclusive`,
      [uiProof.realm,uiProof.client,uiProof.reader,backchannel,JSON.stringify([callback]),JSON.stringify([logout]),audience]);
      if(!state || !Object.values(state).every(v=>v===true)) throw Error('registration scope rejected');
      if(mode==='verify'){
        const {rows:[enabled]}=await db.query(`select
          (select count(*)::int from "oauthClient" where "clientId" in ($1,$2) and disabled=false and "expiresAt">now()) as n,
          exists(select 1 from "oauthResource" where identifier=$3 and disabled=false) as resource,
          exists(select 1 from "oauthClient" where "clientId"=$4 and disabled=false and "expiresAt">now()) as employee`,
        [uiProof.client,uiProof.reader,audience,uiProof.employeeClient]);
        if(enabled.n!==2 || !enabled.resource || !enabled.employee) throw Error('registration not active');
      }
      if(mode==='retire') {
        const {rows:[pending]}=await db.query(`select count(*)::int as n from "managedRealmLogoutOutbox"
          where "realmId"=$1 and status='pending'`,[uiProof.realm]);
        const {rows:[active]}=await db.query(`select count(*)::int as n from "managedRealmMembership"
          where "realmId"=$1 and status='active'`,[uiProof.realm]);
        const {rows:[admin]}=await db.query(`select count(*)::int as n from "managedIdentityAdmin"
          where "userId"='rg-employee-pilot-admin-20261231'`);
        if(pending.n || active.n || admin.n) throw Error('memberships, outbox and temporary admin must be reconciled before retirement');
        await db.query('update "managedRealm" set status=\'suspended\',"updatedAt"=now() where id=$1',[uiProof.realm]);
        await db.query('update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId" in ($1,$2)',[uiProof.client,uiProof.reader]);
        await db.query('update "oauthResource" set disabled=true,"updatedAt"=now() where identifier=$1',[audience]);
        await db.query('update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId"=$1',[uiProof.employeeClient]);
        await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
          values($1,$2,'ui_proof.retired','realm',$3,'administration','success')`,
        [randomUUID(),uiProof.actor,uiProof.realm]);
        await db.query('commit');committed=true;
        for(const name of ['OIDC_CLIENT_SECRET','REALM_CLIENT_SECRET','AUTH_STAGING_ACCESS_TOKEN',employeeBinding])
          if(has(name,'secret_text')) await cf(`/secrets/${name}`,'DELETE');
      } else await db.query('rollback');
    }
  } catch {
    if(db) await db.query('rollback').catch(()=>{});
    throw Error(`UI proof operation failed safely; committed=${committed}`);
  } finally {db?.release();await pool.end();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {await uiProofStage(process.env,process.argv[2]);console.log('UI staging operation completed.');}
  catch (error) {console.error(error instanceof UiProofGuardFailure?error.message:'UI staging operation failed safely.');process.exitCode=1;}
}

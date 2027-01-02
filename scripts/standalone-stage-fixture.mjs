// Protected staging runner only. Never print connection URIs, credentials or browser artifacts.
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {authorize,origin,subject,email,clientId,callback} from './standalone-stage-proof-guard.mjs';
import {proveStandalone} from './standalone-stage-browser-proof.mjs';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {hashPassword}=await import(pathToFileURL(require.resolve('better-auth/crypto')).href);
const realm='rg-standalone-login-proof-realm-v1';
const actorCommitment='7de12cedf3ad506c1ab334c9a85a0de4580cc511baac0b8b444e9d3c5314641b';
function approvedActor() {
  const actor=process.env.STANDALONE_FIXTURE_ACTOR;
  check(typeof actor==='string' && createHash('sha256').update(actor).digest('hex')===actorCommitment);
  return actor;
}
const check=value=>{if(!value) throw Error('Synthetic fixture rejected');};

// The owner provisions a dedicated limited role on the pinned isolated endpoint.
// No Neon management API access is needed or accepted by this runner.
const hostCommitment='c375cc25c58b04dbb5f303dd00b18ab2fb548dc93f06751a8d5831d152903a8e';
export function fixtureConnectionString(value,expectedHost=hostCommitment) {
  let uri;
  try {uri=new URL(value);} catch {throw Error('Synthetic database scope rejected');}
  check(uri.protocol==='postgresql:' && createHash('sha256').update(uri.hostname).digest('hex')===expectedHost
    && decodeURIComponent(uri.username)==='rg_standalone_proof_runtime' && Boolean(uri.password)
    && uri.pathname==='/identity_preview_runtime' && (!uri.port || uri.port==='5432')
    && !uri.hash && [...uri.searchParams].length===1 && uri.searchParams.get('sslmode')==='verify-full');
  return uri.href;
}

export function fixtureScopeMatches(scope) {
  return scope?.role==='rg_standalone_proof_runtime' && scope.db==='identity_preview_runtime'
    && scope.schema==='cloudflare_migration_fixture' && scope.limited===true && scope.finite===true
    && scope.noGrantAuthority===true;
}

export const fixtureScopeSql=`select current_user as role,current_database() as db,current_schema() as schema,
  (not r.rolsuper and not r.rolcreatedb and not r.rolcreaterole and not r.rolreplication and not r.rolbypassrls
    and not exists(select 1 from pg_auth_members where member=r.oid)
    and not exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
      where n.nspname=current_schema() and c.relowner=r.oid)
    and not exists(select 1 from pg_namespace where nspname=current_schema() and nspowner=r.oid)
    and not exists(select 1 from pg_database where datname=current_database() and datdba=r.oid)
    and not has_schema_privilege(current_user,current_schema(),'CREATE')
    and not has_database_privilege(current_user,current_database(),'CREATE')) as limited,
  (r.rolvaliduntil>now()+interval '35 minutes' and r.rolvaliduntil<=now()+interval '60 minutes') as finite,
  (not exists(select 1 from unnest(array['managedIdentityAdmin','managedIdentityAudit','managedRealm',
    'managedRealmClient','managedRealmMembership']) as t(name)
    where has_any_column_privilege(current_user,format('%I.%I',current_schema(),t.name),'INSERT,UPDATE')
      or has_table_privilege(current_user,format('%I.%I',current_schema(),t.name),'DELETE,TRUNCATE'))) as "noGrantAuthority"
  from pg_roles r where r.rolname=current_user`;

async function poolFor(env) {
  authorize({ref:env.GITHUB_REF,repository:env.GITHUB_REPOSITORY,event:env.GITHUB_EVENT_NAME,
    requested:env.REQUESTED_SHA,approvedSha:env.APPROVED_SHA,workflowSha:env.GITHUB_SHA,nonce:env.REQUEST_NONCE,
    approvedNonce:env.APPROVED_NONCE,expires:env.APPROVED_EXPIRES,actor:env.PROOF_ACTOR,
    triggeringActor:env.PROOF_TRIGGERING_ACTOR,approvedActor:env.APPROVED_ACTOR});
  check(env.GITHUB_ACTIONS==='true' && env.GITHUB_RUN_ATTEMPT==='1' && env.STAGING_GATE);
  const uri=fixtureConnectionString(env.STANDALONE_FIXTURE_DATABASE_URL);
  const pool=new pg.Pool({connectionString:uri,max:1,connectionTimeoutMillis:10000,
    options:'-c search_path=cloudflare_migration_fixture'});
  try {
    const {rows:[scope]}=await pool.query(fixtureScopeSql);
    check(fixtureScopeMatches(scope));
    return pool;
  } catch {await pool.end();throw Error('Synthetic database scope rejected');}
}

// The owner independently creates the banned user, admin grant, realm, client and membership.
// This check never grants privileges. A fresh audited receipt is required before activation.
export async function checkPregrant(db,actor=approvedActor()) {
  const {rows:[r]}=await db.query(`select
    exists(select 1 from "user" where id=$1 and email=$2 and "emailVerified"=true and banned=true
      and "banReason"='Standalone proof awaiting approval' and "twoFactorEnabled"=false) as identity,
    exists(select 1 from "managedIdentityAdmin" where "userId"=$1 and "createdBy"=$3
      and "createdAt" between now()-interval '10 minutes' and now()) as admin,
    exists(select 1 from "managedIdentityAudit" where id='standalone-login-proof-grant-v1' and "actorId"=$3
      and "targetId"=$1 and action='standalone_proof.synthetic_admin_granted' and outcome='success'
      and "createdAt" between now()-interval '10 minutes' and now()) as audit,
    exists(select 1 from "user" where id=$3 and email='bootstrap@example.test' and banned=true) as actor,
    exists(select 1 from "managedRealm" where id=$4 and slug=$4 and status='active' and "createdBy"=$3) as realm,
    exists(select 1 from "oauthClient" where "clientId"=$5 and disabled=true and "subjectType"='public'
      and "tokenEndpointAuthMethod"='none' and "requirePKCE"=true and "redirectUris"=$6::jsonb
      and scopes='["openid"]'::jsonb and "grantTypes"='["authorization_code"]'::jsonb and "expiresAt">now()+interval '5 minutes') as client,
    exists(select 1 from "managedRealmClient" where "realmId"=$4 and "clientId"=$5 and "createdBy"=$3)
      and not exists(select 1 from "managedRealmClient" where ("clientId"=$5 and "realmId"<>$4)
        or ("realmId"=$4 and "clientId"<>$5)) as link,
    exists(select 1 from "managedRealmMembership" where "realmId"=$4 and "userId"=$1 and status='active' and "createdBy"=$3)
      and not exists(select 1 from "managedRealmMembership" where "userId"=$1 and "realmId"<>$4) as membership,
    not exists(select 1 from account where "userId"=$1) and not exists(select 1 from "session" where "userId"=$1)
      and not exists(select 1 from "twoFactor" where "userId"=$1)
      and not exists(select 1 from passkey where "userId"=$1) as clean,
    not exists(select 1 from "managedIdentityAudit" where id='standalone-login-proof-revoke-v1') as not_revoked`,
  [subject,email,actor,realm,clientId,JSON.stringify([callback])]);
  return Boolean(r && Object.values(r).every(v=>v===true));
}

export async function activateFixture(pool,password,actor=approvedActor()) {
  const db=await pool.connect();
  try {
    await db.query('begin');
    await db.query('select 1 from "user" where id=$1 for update',[subject]);
    check(await checkPregrant(db,actor));
    await db.query('insert into account(id,"accountId","providerId","userId",password,"updatedAt") values($1,$2,\'credential\',$2,$3,now())',
      [randomUUID(),subject,await hashPassword(password)]);
    const user=await db.query('update "user" set banned=false,"banReason"=null,"banExpires"=null,"updatedAt"=now() where id=$1 and banned=true',[subject]);
    const client=await db.query('update "oauthClient" set disabled=false,"updatedAt"=now() where "clientId"=$1 and disabled=true and "expiresAt">now()',[clientId]);
    check(user.rowCount===1 && client.rowCount===1);
    await db.query('commit');
  } catch {await db.query('rollback').catch(()=>{});throw Error('Synthetic activation rejected');}
  finally {db.release();}
}

// Runtime cleanup disables access; the owner must still revoke the admin grant and membership.
export async function retireFixture(pool,actor=approvedActor()) {
  const db=await pool.connect();
  try {
    await db.query('begin');
    const row=await db.query('select 1 from "user" where id=$1 and email=$2 for update',[subject,email]);
    check(row.rowCount===1);
    const ownership=await db.query(`select 1 from "managedIdentityAdmin" a
      join "managedIdentityAudit" e on e.id='standalone-login-proof-grant-v1' and e."targetId"=a."userId"
      where a."userId"=$1 and a."createdBy"=$2 and e."actorId"=$2
      and e.action='standalone_proof.synthetic_admin_granted'
      and not exists(select 1 from "managedIdentityAudit" where id='standalone-login-proof-revoke-v1')`,
    [subject,actor]);
    check(ownership.rowCount===1);
    const client=await db.query(`select 1 from "oauthClient" where "clientId"=$1 and "subjectType"='public'
      and "tokenEndpointAuthMethod"='none' and "redirectUris"=$2::jsonb`,[clientId,JSON.stringify([callback])]);
    const passkeys=await db.query('select 1 from passkey where "userId"=$1',[subject]);
    check(client.rowCount===1 && passkeys.rowCount===0);
    const others=await db.query('select 1 from account where "userId"=$1 and "providerId"<>\'credential\'',[subject]);
    check(others.rowCount===0);
    await db.query('update "user" set banned=true,"banReason"=\'Standalone proof retired\',"banExpires"=null,"twoFactorEnabled"=false,"updatedAt"=now() where id=$1',[subject]);
    await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1',[subject]);
    await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1',[subject]);
    await db.query('delete from "session" where "userId"=$1',[subject]);
    await db.query('delete from "twoFactor" where "userId"=$1',[subject]);
    await db.query('delete from account where "userId"=$1 and "providerId"=\'credential\'',[subject]);
    await db.query('update "oauthClient" set disabled=true,"expiresAt"=now(),"updatedAt"=now() where "clientId"=$1',[clientId]);
    await db.query('commit');
  } catch {await db.query('rollback').catch(()=>{});throw Error('Synthetic retirement requires owner action');}
  finally {db.release();}
}

async function main(mode,env) {
  check(['preflight','proof'].includes(mode));
  const pool=await poolFor(env);
  try {
    if(mode==='preflight') {
      const response=await fetch(`${origin}/api/auth/.well-known/openid-configuration`,{
        headers:{'x-rg-staging-token':env.STAGING_GATE},redirect:'error',signal:AbortSignal.timeout(30000)});
      check(response.ok && (await response.json()).issuer===`${origin}/api/auth`);
      const deadline=Date.now()+5*60_000;
      while(!(await checkPregrant(pool))) {check(Date.now()<deadline);await delay(3000);}
      console.log('Independent synthetic pregrant verified');return;
    }
    const password=randomBytes(32).toString('base64url');
    check(await checkPregrant(pool));
    // A lost commit response can leave activation committed. Always retire after
    // a validated pregrant, including when the activation response is uncertain.
    try {
      await activateFixture(pool,password);
      await proveStandalone({gate:env.STAGING_GATE,password});
    } finally {await retireFixture(pool);}
    console.log('Synthetic browser proof passed; owner revocation still required');
  } finally {await pool.end();}
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {await main(process.argv[2],process.env);}
  catch {console.error('Synthetic proof stopped; owner must revoke and verify cleanup');process.exitCode=1;}
}

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require=createRequire(new URL('../identity/beta-evaluation/package.json',import.meta.url));
const {PGlite}=await import(pathToFileURL(require.resolve('@electric-sql/pglite')).href);
import {activateFixture,checkPregrant,retireFixture,fixtureConnectionString,fixtureScopeMatches,fixtureScopeSql} from './standalone-stage-fixture.mjs';
const root=new URL('../',import.meta.url);
test('only the exact direct isolated fixture connection is accepted',()=>{
  const uri='postgresql://rg_standalone_proof_runtime:synthetic@synthetic.example.test/identity_preview_runtime?sslmode=verify-full';
  const hostHash=createHash('sha256').update('synthetic.example.test').digest('hex');
  assert.equal(fixtureConnectionString(uri,hostHash),uri);
  const dedicated=uri.replace('synthetic.example.test','ep-dry-resonance-bnnphps8.c-10.us-east-2.aws.neon.tech');
  assert.equal(fixtureConnectionString(dedicated),dedicated);
  assert.throws(()=>fixtureConnectionString(dedicated.replace('ep-dry-resonance-bnnphps8.c-10.us-east-2.aws.neon.tech','ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech')));
  assert.throws(()=>fixtureConnectionString(dedicated.replace('resonance-bnnphps8.c-10','resonance-bnnphps8-pooler.c-10')));
  for(const bad of [undefined,'',uri.replace('runtime:','owner:'),uri.replace('synthetic.example','other.example'),
    uri.replace('identity_preview_runtime','production'),uri.replace('verify-full','require'),
    `${uri}&options=unsafe`,`${uri}#fragment`,uri.replace('postgresql:','https:')])
    assert.throws(()=>fixtureConnectionString(bad,hostHash));
});
test('database guard rejects elevated, unbounded or grant-capable roles',async ()=>{
  const db=await PGlite.create();
  try {
    await db.exec(`create schema cloudflare_standalone_proof_v1;
      create role rg_standalone_proof_runtime login valid until 'infinity';
      grant usage on schema cloudflare_standalone_proof_v1 to rg_standalone_proof_runtime;
      set search_path=cloudflare_standalone_proof_v1,pg_catalog;`);
    for(const table of ['managedIdentityAdmin','managedIdentityAudit','managedRealm','managedRealmClient','managedRealmMembership'])
      await db.exec(`create table "${table}" (id text)`);
    await db.exec('set role rg_standalone_proof_runtime');
    let scope=(await db.query(fixtureScopeSql)).rows[0];
    assert.equal(scope.finite,false);
    await db.exec('reset role; alter role rg_standalone_proof_runtime valid until \'2026-01-01\'; set role rg_standalone_proof_runtime');
    assert.equal((await db.query(fixtureScopeSql)).rows[0].finite,false);
    await db.exec('reset role; alter role rg_standalone_proof_runtime valid until \'now\';');
    await db.exec('alter role rg_standalone_proof_runtime valid until \'infinity\';');
    const {rows:[{deadline}]}=await db.query('select (now()+interval \'45 minutes\')::text as deadline');
    await db.exec(`alter role rg_standalone_proof_runtime valid until '${deadline}'; set role rg_standalone_proof_runtime`);
    scope=(await db.query(fixtureScopeSql)).rows[0];
    assert.equal(scope.limited,true);assert.equal(scope.finite,true);assert.equal(scope.noGrantAuthority,true);
    assert.equal(fixtureScopeMatches(scope),false); // Local database is not the pinned database.
    assert.equal(fixtureScopeMatches({...scope,db:'identity_preview_runtime'}),true);
    await db.exec('reset role; grant update(id) on "managedIdentityAdmin" to rg_standalone_proof_runtime; set role rg_standalone_proof_runtime');
    assert.equal((await db.query(fixtureScopeSql)).rows[0].noGrantAuthority,false);
    await db.exec('reset role; revoke update(id) on "managedIdentityAdmin" from rg_standalone_proof_runtime; create role elevated; grant elevated to rg_standalone_proof_runtime; set role rg_standalone_proof_runtime');
    assert.equal((await db.query(fixtureScopeSql)).rows[0].limited,false);
  } finally {await db.close();}
});
test('owner grant, runtime activation and retirement, owner revoke on isolated PostgreSQL', {timeout:120000}, async ()=>{
  const db=await PGlite.create();
  try {
    await db.exec('create role raymond_auth_managed_runtime; create role identity_eval_runtime; create schema cloudflare_migration_fixture; set search_path=cloudflare_migration_fixture,pg_catalog');
    const dir=new URL('identity/beta-evaluation/migrations/',root);
    for(const file of (await readdir(dir)).filter(f=>f.endsWith('.sql')).sort()) {
      let sql=await readFile(new URL(file,dir),'utf8');
      // The synthetic in-memory database has a different name and schema.
      sql=sql.replace('(current_database()=\'postgres\' and current_user=\'postgres\' and current_schema()=\'public\')',
        '(current_database()=\'postgres\' and current_user=\'postgres\' and current_schema()=\'cloudflare_migration_fixture\')');
      await db.exec(sql);
    }
    await db.query(`insert into "user"(id,name,email,"emailVerified",banned,"twoFactorEnabled")
      values('synthetic-test-owner','Synthetic actor','bootstrap@example.test',false,true,false)`);
    // Synthetic owner setup exists only in the in-memory test database.
    const grant=`begin;
      insert into "user"(id,name,email,"emailVerified",banned,"banReason","twoFactorEnabled")
        values('rg-standalone-login-proof-user-v1','Synthetic','standalone-login-proof@example.test',true,true,
          'Standalone proof awaiting approval',false);
      insert into "managedIdentityAdmin"("userId","createdBy")
        values('rg-standalone-login-proof-user-v1','synthetic-test-owner');
      insert into "managedRealm"(id,slug,name,"createdBy") values('rg-standalone-login-proof-realm-v1',
        'rg-standalone-login-proof-realm-v1','Synthetic','synthetic-test-owner');
      insert into "oauthClient"(id,"clientId",name,disabled,"subjectType",scopes,"clientCredentialsScopes","redirectUris",
        "tokenEndpointAuthMethod","applicationType","grantTypes","responseTypes","requirePKCE","createdAt","updatedAt","expiresAt")
        values(gen_random_uuid()::text,'rg-standalone-login-proof-v1','Synthetic',true,'public','["openid"]','[]',
          '["https://localhost:18443/api/v1/auth/oidc/callback"]','none','native','["authorization_code"]','["code"]',true,now(),now(),now()+interval '20 minutes');
      insert into "managedRealmClient"("realmId","clientId","createdBy")
        values('rg-standalone-login-proof-realm-v1','rg-standalone-login-proof-v1','synthetic-test-owner');
      insert into "managedRealmMembership"("realmId","userId","createdBy")
        values('rg-standalone-login-proof-realm-v1','rg-standalone-login-proof-user-v1','synthetic-test-owner');
      insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
        values('standalone-login-proof-grant-v1','synthetic-test-owner','standalone_proof.synthetic_admin_granted',
          'user','rg-standalone-login-proof-user-v1','administration','success');
      commit;`;
    const revoke=`begin;
      update "user" set banned=true where id='rg-standalone-login-proof-user-v1';
      update "oauthClient" set disabled=true,"expiresAt"=now() where "clientId"='rg-standalone-login-proof-v1';
      update "managedRealmMembership" set status='suspended' where "userId"='rg-standalone-login-proof-user-v1';
      update "managedRealm" set status='suspended' where id='rg-standalone-login-proof-realm-v1';
      delete from "managedIdentityAdmin" where "userId"='rg-standalone-login-proof-user-v1';
      insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
        values('standalone-login-proof-revoke-v1','synthetic-test-owner','standalone_proof.synthetic_admin_revoked',
          'user','rg-standalone-login-proof-user-v1','administration','success');
      commit;`;
    const pool={connect:async()=>({query:async (...args)=>{
      const result=await db.query(...args);return {...result,rowCount:result.rows.length || result.affectedRows || 0};
    },release:()=>{}}),query:(...args)=>db.query(...args)};
    assert.equal(await checkPregrant(pool,'synthetic-test-owner'),false);
    await db.exec(grant);
    await db.query(`update "managedIdentityAdmin" set "createdAt"=now()-interval '11 minutes'
      where "userId"='rg-standalone-login-proof-user-v1'`);
    assert.equal(await checkPregrant(pool,'synthetic-test-owner'),false);
    await db.query(`update "managedIdentityAdmin" set "createdAt"=now()
      where "userId"='rg-standalone-login-proof-user-v1'`);
    assert.equal(await checkPregrant(pool,'synthetic-test-owner'),true);
    await assert.rejects(db.exec(grant));
    await db.exec('rollback');
    // Exercise the actual fixture lifecycle using the proposed restricted grants.
    await db.exec(`create role rg_standalone_proof_runtime login;
      grant usage on schema cloudflare_migration_fixture to rg_standalone_proof_runtime;
      grant select on "user",account,"session","twoFactor",passkey,"managedIdentityAdmin",
        "managedIdentityAudit","managedRealm","managedRealmClient","managedRealmMembership",
        "oauthClient","oauthAccessToken","oauthRefreshToken" to rg_standalone_proof_runtime;
      grant insert,delete on account to rg_standalone_proof_runtime;
      grant delete on "session","twoFactor" to rg_standalone_proof_runtime;
      grant update(banned,"banReason","banExpires","twoFactorEnabled","updatedAt") on "user" to rg_standalone_proof_runtime;
      grant update(disabled,"expiresAt","updatedAt") on "oauthClient" to rg_standalone_proof_runtime;
      grant update(revoked) on "oauthAccessToken","oauthRefreshToken" to rg_standalone_proof_runtime;
      set role rg_standalone_proof_runtime;`);
    await activateFixture(pool,'synthetic-test-password-only','synthetic-test-owner');
    assert.equal(await checkPregrant(pool,'synthetic-test-owner'),false);
    await retireFixture(pool,'synthetic-test-owner');
    await db.exec('reset role');
    await db.query(`insert into account(id,"accountId","providerId","userId","updatedAt")
      values('foreign','foreign','google','rg-standalone-login-proof-user-v1',now())`);
    await assert.rejects(retireFixture(pool,'synthetic-test-owner'));
    await db.query('delete from account where id=\'foreign\'');
    await db.exec(revoke);
    const {rows:[state]}=await db.query(`select
      (select count(*)::int from "managedIdentityAdmin" where "userId"='rg-standalone-login-proof-user-v1') as grants,
      (select count(*)::int from account where "userId"='rg-standalone-login-proof-user-v1') as accounts,
      (select disabled from "oauthClient" where "clientId"='rg-standalone-login-proof-v1') as disabled,
      (select banned from "user" where id='rg-standalone-login-proof-user-v1') as banned,
      (select status from "managedRealm" where id='rg-standalone-login-proof-realm-v1') as realm`);
    assert.deepEqual(state,{grants:0,accounts:0,disabled:true,banned:true,realm:'suspended'});

  } finally {await db.close();}
});

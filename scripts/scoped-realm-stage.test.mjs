import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PGlite } from '../identity/beta-evaluation/node_modules/@electric-sql/pglite/dist/index.js';
import { scopedRealmStage } from './scoped-realm-stage.mjs';

test('protected scoped bootstrap, verification and retirement use only the isolated target', { timeout: 60000 }, async () => {
  const db = new PGlite();
  const env = { GITHUB_ACTIONS:'true', GITHUB_REF:'refs/heads/codex/employee-invite-staging',
    CONFIRM_SCOPE:'rg-vmms-membership-read-pilot-v1', NEON_API_KEY:'synthetic', CLOUDFLARE_API_TOKEN:'synthetic',
    AUTH_STAGING_ACCESS_TOKEN:'synthetic-gate' };
  let secret, privateBinding = false, gateBinding = false;
  const fetcher = async (url, options = {}) => {
    const path = String(url);
    if (path.startsWith('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri')) {
      assert.equal(new URL(path).searchParams.get('branch_id'),'br-late-boat-bdmon37g');
      return Response.json({uri:'postgresql://identity_eval_runtime:synthetic@ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech/identity_preview_runtime'});
    }
    assert.ok(path.startsWith('https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/raymond-gray-vmms-employee-stage/'));
    if (path.endsWith('/subdomain')) return Response.json({success:true,result:{enabled:false,previews_enabled:false}});
    if (path.endsWith('/settings')) return Response.json({success:true,result:{bindings:[
      {name:'AUTH_EMPLOYEE_STAGE',type:'service',service:'raymond-gray-auth-staging'},
      {name:'VMMS_EMPLOYEE_STAGE_ENABLED',type:'plain_text',text:'disabled'},
      ...(gateBinding ? [{name:'AUTH_STAGING_ACCESS_TOKEN',type:'secret_text'}] : []),
      ...(privateBinding ? [{name:'VMMS_REALM_STAGE_CLIENT_SECRET',type:'secret_text'}] : []),
    ]}});
    if (path.endsWith('/secrets') && options.method === 'PUT') {
      const data = JSON.parse(options.body);
      if (data.name === 'AUTH_STAGING_ACCESS_TOKEN') { assert.equal(data.text,env.AUTH_STAGING_ACCESS_TOKEN); gateBinding = true; }
      else { assert.equal(data.name,'VMMS_REALM_STAGE_CLIENT_SECRET'); secret = data.text; privateBinding = true; }
      return Response.json({success:true,result:{}});
    }
    if (path.endsWith('/secrets/VMMS_REALM_STAGE_CLIENT_SECRET') && options.method === 'DELETE') {
      privateBinding = false; secret = undefined; return Response.json({success:true,result:{}});
    }
    if (path.endsWith('/secrets/AUTH_STAGING_ACCESS_TOKEN') && options.method === 'DELETE') {
      gateBinding = false; return Response.json({success:true,result:{}});
    }
    throw Error('unexpected target');
  };
  const query = async (sql, params) => {
    if (sql.startsWith('select current_user')) return {rows:[{role:'identity_eval_runtime',db:'identity_preview_runtime',schema:'cloudflare_migration_fixture'}]};
    if (sql.startsWith('-- Additive')) { await db.exec(sql); return {rows:[],rowCount:0}; }
    const result = await db.query(sql,params);
    return {...result,rowCount:result.affectedRows || result.rows.length};
  };
  const makePool = () => ({connect:async()=>({query,release(){}}),end:async()=>{}});
  try {
    await db.exec('create role raymond_auth_managed_runtime');
    for (const file of ['000_better_auth_schema.sql','001_auth_step_up_attempts.sql','002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql','004_client_operations.sql','005_oauth_provider_fields.sql',
      '006_central_identity_suspension.sql','007_durable_auth_rate_limit.sql']) {
      await db.exec(await readFile(new URL(`../identity/beta-evaluation/migrations/${file}`,import.meta.url),'utf8'));
    }
    await db.exec(`insert into "user"(id,name,email,"emailVerified") values('actor','Synthetic','actor@example.test',true);
      insert into "oauthClient"(id,"clientId",disabled,"subjectType","tokenEndpointAuthMethod","redirectUris")
        values('staff','rg-vmms-employee-pilot-oidc-v1',true,'public','none','[]');
      insert into "managedRealm"(id,slug,name,"createdBy") values('rg-vmms-employee-pilot','pilot','Pilot','actor');
      insert into "managedRealmClient"("realmId","clientId","createdBy") values('rg-vmms-employee-pilot','rg-vmms-employee-pilot-oidc-v1','actor');`);
    await assert.rejects(scopedRealmStage({...env,GITHUB_REF:'refs/heads/main'},'bootstrap',{fetcher,makePool}));
    await scopedRealmStage(env,'bootstrap',{fetcher,makePool});
    const {rows:[reader]} = await db.query('select "clientSecret" from "oauthClient" where "clientId"=$1',[env.CONFIRM_SCOPE]);
    assert.equal(reader.clientSecret,createHash('sha256').update(secret).digest('base64url'));
    await scopedRealmStage(env,'verify',{fetcher,makePool});
    await assert.rejects(scopedRealmStage(env,'bootstrap',{fetcher,makePool}));
    await scopedRealmStage(env,'retire',{fetcher,makePool});
    assert.equal(privateBinding,false);
    assert.equal(gateBinding,false);
    assert.equal((await db.query('select disabled from "oauthClient" where "clientId"=$1',[env.CONFIRM_SCOPE])).rows[0].disabled,true);
    await scopedRealmStage(env,'bootstrap',{fetcher,makePool});
    await scopedRealmStage(env,'verify',{fetcher,makePool});
    await scopedRealmStage(env,'retire',{fetcher,makePool});
    assert.equal(privateBinding,false); assert.equal(gateBinding,false);
  } finally { await db.close(); }
});

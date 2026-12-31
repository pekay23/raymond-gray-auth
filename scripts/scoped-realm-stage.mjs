// Protected CI only. No database URLs or credential values leave this process.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const account = 'b92155512e8604bae644ef0e55f94749';
const worker = 'raymond-gray-vmms-employee-stage';
const staff = 'rg-vmms-employee-pilot-oidc-v1';
const service = 'rg-vmms-membership-read-pilot-v1';
const realm = 'rg-vmms-employee-pilot';
const origin = 'https://raymond-gray-auth-staging.mazisiparkes.workers.dev';
export const scopedStageConfig = {
  realmId: realm, clientId: staff, serviceClientId: service,
  backchannelUri: 'https://raymond-gray-vmms-employee-stage.workers.dev/api/v1/auth/oidc/backchannel-logout',
};
const audience = `${origin  }/internal/v1/realm-memberships/check`;

export async function scopedRealmStage(env, mode, { fetcher = fetch, makePool = options => new pg.Pool(options),
  readMigration = () => readFile(new URL('../identity/beta-evaluation/migrations/008_scoped_realm_logout.sql', import.meta.url), 'utf8') } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/codex/employee-invite-staging' ||
      !['bootstrap','verify','inspect','retire'].includes(mode) || env.CONFIRM_SCOPE !== service ||
      !env.NEON_API_KEY || !env.CLOUDFLARE_API_TOKEN ||
      (mode === 'bootstrap' && !env.AUTH_STAGING_ACCESS_TOKEN)) throw Error('configuration rejected');
  const cfBase = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}`;
  async function cf(path, method = 'GET', body) {
    const result = await fetcher(cfBase + path, { method, headers: {
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json',
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!result.ok) throw Error('private binding operation rejected');
    const data = await result.json();
    if (!data.success) throw Error('private binding operation rejected');
    return data.result;
  }
  const subdomain = await cf('/subdomain');
  const bindings = (await cf('/settings'))?.bindings || [];
  const secretName = 'VMMS_REALM_STAGE_CLIENT_SECRET';
  if (subdomain?.enabled !== false || subdomain.previews_enabled === true ||
      !bindings.some(b => b.name === 'AUTH_EMPLOYEE_STAGE' && b.type === 'service' && b.service === 'raymond-gray-auth-staging') ||
      !bindings.some(b => b.name === 'VMMS_EMPLOYEE_STAGE_ENABLED' && b.type === 'plain_text' && b.text === 'disabled') ||
      bindings.some(b => b.name === 'VMMS_REALM_STAGE_ENABLED' && b.text !== 'disabled') ||
      (mode === 'bootstrap' && bindings.some(b => b.name === 'AUTH_STAGING_ACCESS_TOKEN')) ||
      (['verify','retire'].includes(mode) && !bindings.some(b => b.name === 'AUTH_STAGING_ACCESS_TOKEN' && b.type === 'secret_text')) ||
      (mode === 'bootstrap' && bindings.some(b => b.name === secretName)) ||
      (['verify','retire'].includes(mode) && !bindings.some(b => b.name === secretName && b.type === 'secret_text'))) {
    throw Error('private worker scope rejected');
  }
  const url = new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search = new URLSearchParams({ branch_id:'br-late-boat-bdmon37g', endpoint_id:'ep-raspy-grass-bdzmtr7w',
    database_name:'identity_preview_runtime', role_name:'identity_eval_runtime', pooled:'false' }).toString();
  const response = await fetcher(url, { headers: { authorization: `Bearer ${env.NEON_API_KEY}`, accept:'application/json' } });
  if (!response.ok) throw Error('preview connection unavailable');
  const uri = new URL((await response.json()).uri);
  if (uri.protocol !== 'postgresql:' || uri.hostname !== 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
      decodeURIComponent(uri.username) !== 'identity_eval_runtime' || uri.pathname !== '/identity_preview_runtime' ||
      uri.port || uri.searchParams.has('options')) throw Error('preview connection scope rejected');
  uri.search = ''; uri.searchParams.set('sslmode','verify-full');
  const pool = makePool({ connectionString:uri.href, max:1, connectionTimeoutMillis:10000,
    options:'-c search_path=cloudflare_migration_fixture' });
  let db, committed = false, phase = 'database-scope';
  try {
    db = await pool.connect();
    const { rows:[scope] } = await db.query('select current_user as role,current_database() as db,current_schema() as schema');
    if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' ||
        scope.schema !== 'cloudflare_migration_fixture') throw Error('database scope rejected');
    if (mode === 'inspect') {
      const {rows:[state]} = await db.query(`select
        exists(select 1 from "managedIdentitySchemaMigration" where version=8) as migrated,
        exists(select 1 from "oauthClient" where "clientId"=$1 and disabled=true and "backchannelLogoutUri" is null) as staff_retired,
        exists(select 1 from "oauthClient" where "clientId"=$1 and disabled=false and "backchannelLogoutUri"=$3) as staff_enabled,
        exists(select 1 from "oauthClient" where "clientId"=$2) as reader_exists,
        exists(select 1 from "oauthResource" where identifier=$4) as resource_exists`,
      [staff,service,scopedStageConfig.backchannelUri,audience]);
      return {...state, reader_binding:bindings.some(b=>b.name===secretName && b.type==='secret_text'),
        gate_binding:bindings.some(b=>b.name==='AUTH_STAGING_ACCESS_TOKEN' && b.type==='secret_text')};
    } else if (mode === 'bootstrap') {
      phase = 'registration-preflight';
      const { rows:[staffRow] } = await db.query(`select "subjectType",disabled,"backchannelLogoutUri",
        "tokenEndpointAuthMethod" from "oauthClient" where "clientId"=$1`, [staff]);
      const { rows: links } = await db.query('select "clientId" from "managedRealmClient" where "realmId"=$1', [realm]);
      const { rows:[existing] } = await db.query(`select
        (select count(*)::int from "oauthClient" where "clientId"=$1) as clients,
        (select count(*)::int from "oauthResource" where identifier=$2) as resources,
        (select count(*)::int from "managedIdentitySchemaMigration" where version=8) as migrations`, [service,audience]);
      if (!staffRow?.disabled || staffRow.subjectType !== 'public' || staffRow.tokenEndpointAuthMethod !== 'none' ||
          staffRow.backchannelLogoutUri || links.length !== 1 || links[0].clientId !== staff) throw Error('registration collision');
      const fresh = !existing.clients && !existing.resources && !existing.migrations;
      const retired = existing.clients === 1 && existing.resources === 1 && existing.migrations === 1;
      if (!fresh && !retired) throw Error('registration collision');
      if (retired) {
        const {rows:[safe]} = await db.query(`select
          exists(select 1 from "oauthClient" where "clientId"=$1 and disabled=true and
            "tokenEndpointAuthMethod"='client_secret_post' and "grantTypes"='["client_credentials"]'::jsonb and
            "clientCredentialsScopes"='["realm.membership.read"]'::jsonb) as reader,
          exists(select 1 from "oauthResource" where identifier=$2 and disabled=true and "accessTokenTtl"=300
            and "accessTokenFormat"='jwt' and "allowedScopes"='["realm.membership.read"]'::jsonb) as resource,
          exists(select 1 from "oauthClientResource" where "clientId"=$1 and "resourceId"=$2) as link,
          not exists(select 1 from "managedRealmLogoutOutbox" where "realmId"=$3 and status='pending') as drained`,
        [service,audience,realm]);
        if (!safe || !Object.values(safe).every(value=>value===true)) throw Error('retired scope rejected');
      } else {
        phase = 'migration';
        await db.query(await readMigration());
      }
      const secret = randomBytes(32).toString('base64url');
      const hash = createHash('sha256').update(secret).digest('base64url');
      phase = 'registration';
      await db.query('begin');
      if (fresh) {
        await db.query(`insert into "oauthResource"(id,identifier,name,"accessTokenTtl","accessTokenFormat","allowedScopes",disabled,"createdAt","updatedAt")
        values($1,$2,'Synthetic VMMS membership check',300,'jwt','["realm.membership.read"]',false,now(),now())`, [randomUUID(),audience]);
        await db.query(`insert into "oauthClient"(id,"clientId","clientSecret",name,disabled,scopes,"clientCredentialsScopes","redirectUris",
        "tokenEndpointAuthMethod","applicationType","grantTypes","createdAt","updatedAt","expiresAt")
        values($1,$2,$3,'Synthetic VMMS membership reader',true,'[]','["realm.membership.read"]','[]','client_secret_post','web',
        '["client_credentials"]',now(),now(),now()+interval '24 hours')`, [randomUUID(),service,hash]);
        await db.query('insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())', [randomUUID(),service,audience]);
      } else {
        await db.query('update "oauthResource" set disabled=false,"updatedAt"=now() where identifier=$1 and disabled=true',[audience]);
        await db.query(`update "oauthClient" set "clientSecret"=$2,"expiresAt"=now()+interval '1 hour',"updatedAt"=now()
          where "clientId"=$1 and disabled=true`,[service,hash]);
      }
      await db.query('commit'); committed = true;
      phase = 'binding';
      await cf('/secrets','PUT',{ name:'AUTH_STAGING_ACCESS_TOKEN', type:'secret_text', text:env.AUTH_STAGING_ACCESS_TOKEN });
      await cf('/secrets','PUT',{ name:secretName, type:'secret_text', text:secret });
      phase = 'enable';
      await db.query('begin');
      const update = await db.query(`update "oauthClient" set "backchannelLogoutUri"=$2,
        "backchannelLogoutSessionRequired"=false,disabled=false,"updatedAt"=now() where "clientId"=$1 and disabled=true`,
      [staff,scopedStageConfig.backchannelUri]);
      const enabled = await db.query('update "oauthClient" set disabled=false,"updatedAt"=now() where "clientId"=$1 and disabled=true',[service]);
      if (update.rowCount !== 1 || enabled.rowCount !== 1) throw Error('enable rejected');
      await db.query('commit');
    } else if (mode === 'verify') {
      const { rows:[state] } = await db.query(`select
        exists(select 1 from "managedIdentitySchemaMigration" where version=8) as migrated,
        exists(select 1 from "oauthClient" where "clientId"=$1 and disabled=false and "backchannelLogoutUri"=$3
          and "backchannelLogoutSessionRequired"=false and "subjectType"='public') as staff,
        exists(select 1 from "oauthClient" where "clientId"=$2 and disabled=false and "tokenEndpointAuthMethod"='client_secret_post'
          and "grantTypes"='["client_credentials"]'::jsonb and "clientCredentialsScopes"='["realm.membership.read"]'::jsonb) as reader,
        exists(select 1 from "oauthResource" where identifier=$4 and disabled=false and "accessTokenTtl"=300
          and "accessTokenFormat"='jwt' and "allowedScopes"='["realm.membership.read"]'::jsonb) as resource,
        exists(select 1 from "oauthClientResource" where "clientId"=$2 and "resourceId"=$4) as link`,
      [staff,service,scopedStageConfig.backchannelUri,audience]);
      if (!state || !Object.values(state).every(value => value === true)) throw Error('stage verification rejected');
    } else {
      await db.query('begin');
      const reader = await db.query(`update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId"=$1
        and "tokenEndpointAuthMethod"='client_secret_post' and "clientCredentialsScopes"='["realm.membership.read"]'::jsonb`, [service]);
      const client = await db.query(`update "oauthClient" set disabled=true,"backchannelLogoutUri"=null,
        "backchannelLogoutSessionRequired"=null,"updatedAt"=now() where "clientId"=$1 and "backchannelLogoutUri"=$2`,
      [staff,scopedStageConfig.backchannelUri]);
      if (reader.rowCount !== 1 || client.rowCount !== 1) throw Error('retirement scope rejected');
      await db.query('update "oauthResource" set disabled=true,"updatedAt"=now() where identifier=$1',[audience]);
      await db.query('commit'); committed = true;
      await cf(`/secrets/${secretName}`,'DELETE');
      await cf('/secrets/AUTH_STAGING_ACCESS_TOKEN','DELETE');
    }
  } catch (error) {
    if (db) await db.query('rollback').catch(()=>{});
    const code = typeof error?.code === 'string' && /^[A-Z0-9]{5}$/.test(error.code) ? error.code : 'none';
    throw Error(`protected operation failed at ${phase}; sqlstate=${code}; committed=${committed}`);
  } finally { db?.release(); await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await scopedRealmStage(process.env,process.argv[2]);
    console.log(result ? JSON.stringify(result) : 'Scoped staging operation completed.');
  } catch (error) {
    const allowed = ['configuration rejected','private binding operation rejected','private worker scope rejected',
      'preview connection unavailable','preview connection scope rejected'];
    const message = String(error?.message || '');
    console.error(allowed.includes(message) || /^protected operation failed at [a-z-]+; sqlstate=[A-Z0-9]{4,5}; committed=(true|false)$/.test(message)
      ? message : 'Scoped staging operation failed safely.');
    process.exitCode=1;
  }
}

// Manual staging bootstrap only. Secrets remain inside the protected runner.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { pilotAudience } from '../provisioning/src/employee-pilot-policy.mjs';

const project = 'broad-hill-03193529';
const branch = 'br-late-boat-bdmon37g';
const endpoint = 'ep-raspy-grass-bdzmtr7w';
const account = 'b92155512e8604bae644ef0e55f94749';
const worker = 'raymond-gray-vmms-employee-stage';
const serviceId = 'rg-vmms-employee-pilot-v1';
const staffId = 'rg-vmms-employee-pilot-oidc-v1';

export async function bootstrapEmployeePilot(env, { fetcher = fetch, makePool = options => new pg.Pool(options) } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/auth-staging-candidate' ||
      !env.NEON_API_KEY || !env.CLOUDFLARE_API_TOKEN || !env.AUTH_STAGING_ACCESS_TOKEN) throw Error('configuration rejected');
  const cfBase = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}`;
  const cf = async (suffix, method = 'GET', body) => {
    const response = await fetcher(cfBase + suffix, { method, headers: {
      authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json',
    }, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw Error('Cloudflare operation rejected');
    const result = await response.json();
    if (!result.success) throw Error('Cloudflare operation rejected');
    return result.result;
  };
  const subdomain = await cf('/subdomain');
  if (subdomain?.enabled !== false || subdomain?.previews_enabled === true) throw Error('private Worker required');
  const settings = await cf('/settings');
  const bindings = settings?.bindings || [];
  if (!bindings.some(binding => binding.name === 'AUTH_EMPLOYEE_STAGE' && binding.type === 'service' &&
      binding.service === 'raymond-gray-auth-staging') ||
      !bindings.some(binding => binding.name === 'VMMS_EMPLOYEE_STAGE_CLIENT_ID' && binding.type === 'plain_text' && binding.text === serviceId) ||
      !bindings.some(binding => binding.name === 'VMMS_EMPLOYEE_STAGE_ENABLED' && binding.type === 'plain_text' && binding.text === 'disabled') ||
      bindings.some(binding => ['VMMS_EMPLOYEE_STAGE_CLIENT_SECRET', 'AUTH_STAGING_ACCESS_TOKEN'].includes(binding.name))) {
    throw Error('Worker binding collision or target mismatch');
  }
  const uriUrl = new URL(`https://console.neon.tech/api/v2/projects/${project}/connection_uri`);
  uriUrl.search = new URLSearchParams({ branch_id: branch, endpoint_id: endpoint, database_name: 'identity_preview_runtime',
    role_name: 'identity_eval_runtime', pooled: 'false' }).toString();
  const uriResponse = await fetcher(uriUrl, { headers: { authorization: `Bearer ${env.NEON_API_KEY}`, accept: 'application/json' } });
  if (!uriResponse.ok) throw Error('preview connection unavailable');
  const uri = new URL((await uriResponse.json()).uri);
  if (uri.protocol !== 'postgresql:' || uri.hostname !== `${endpoint}.c-8.us-east-2.aws.neon.tech` ||
      decodeURIComponent(uri.username) !== 'identity_eval_runtime' || uri.pathname !== '/identity_preview_runtime' || uri.port ||
      uri.searchParams.has('options')) throw Error('preview connection scope rejected');
  uri.search = '';
  uri.searchParams.set('sslmode', 'verify-full');
  const pool = makePool({ connectionString: uri.href, max: 1, connectionTimeoutMillis: 10000,
    options: '-c search_path=cloudflare_migration_fixture' });
  const secret = randomBytes(32).toString('base64url');
  const hashed = createHash('sha256').update(secret).digest('base64url');
  const db = await pool.connect();
  let committed = false;
  try {
    await db.query('BEGIN');
    const { rows: [scope] } = await db.query('select current_user as role,current_database() as db,current_schema() as schema');
    if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' || scope.schema !== 'cloudflare_migration_fixture') throw Error('database scope rejected');
    const { rows: [collision] } = await db.query('select count(*)::int as n from "oauthClient" where "clientId"=$1', [serviceId]);
    const { rows: [staff] } = await db.query('select "subjectType",disabled,"tokenEndpointAuthMethod","redirectUris" from "oauthClient" where "clientId"=$1', [staffId]);
    const { rows: [realm] } = await db.query('select 1 from "managedRealmClient" where "realmId"=$1 and "clientId"=$2', ['rg-vmms-employee-pilot', staffId]);
    if (collision.n || !realm || staff?.subjectType !== 'public' || staff.disabled ||
        staff.tokenEndpointAuthMethod !== 'none' ||
        JSON.stringify(staff.redirectUris) !== '["https://localhost:18443/api/v1/auth/oidc/callback"]') throw Error('registration collision or staff scope rejected');
    const { rows: resources } = await db.query('select "allowedScopes","accessTokenTtl",disabled from "oauthResource" where identifier=$1', [pilotAudience]);
    if (resources.length && (resources[0].disabled || resources[0].accessTokenTtl !== 300 ||
        JSON.stringify(resources[0].allowedScopes) !== '["employee.invitations"]')) throw Error('resource policy collision');
    if (!resources.length) await db.query(
      'insert into "oauthResource"(id,identifier,name,"accessTokenTtl","allowedScopes",disabled,"createdAt","updatedAt") values($1,$2,$3,300,$4,false,now(),now())',
      [randomUUID(), pilotAudience, 'Synthetic employee pilot', JSON.stringify(['employee.invitations'])]);
    await db.query(`insert into "oauthClient"(id,"clientId","clientSecret",name,disabled,scopes,"clientCredentialsScopes","redirectUris",
      "tokenEndpointAuthMethod","applicationType","grantTypes","createdAt","updatedAt","expiresAt")
      values($1,$2,$3,$4,true,$5,$6,$7,'client_secret_post','web',$8,now(),now(),now()+interval '24 hours')`,
    [randomUUID(), serviceId, hashed, 'Synthetic VMMS employee service', '[]', '["employee.invitations"]', '[]', '["client_credentials"]']);
    await db.query('insert into "oauthClientResource"(id,"clientId","resourceId","createdAt") values($1,$2,$3,now())',
      [randomUUID(), serviceId, pilotAudience]);
    await db.query('COMMIT');
    committed = true;
    await cf('/secrets', 'PUT', { name: 'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET', type: 'secret_text', text: secret });
    await cf('/secrets', 'PUT', { name: 'AUTH_STAGING_ACCESS_TOKEN', type: 'secret_text', text: env.AUTH_STAGING_ACCESS_TOKEN });
    const enabled = await db.query('update "oauthClient" set disabled=false,"updatedAt"=now() where "clientId"=$1 and disabled=true', [serviceId]);
    if (enabled.rowCount !== 1) throw Error('client enable rejected');
  } catch {
    if (!committed) await db.query('ROLLBACK').catch(() => {});
    throw Error(committed ? 'bootstrap incomplete; review client state and protected bindings' : 'bootstrap rejected');
  } finally { db.release(); await pool.end(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await bootstrapEmployeePilot(process.env); console.log('Staging pilot client and protected bindings configured.'); }
  catch (error) { console.error(error.message.startsWith('bootstrap ') ? error.message : 'Staging pilot bootstrap failed safely.'); process.exitCode = 1; }
}

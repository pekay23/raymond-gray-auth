// Retire only the fixed, synthetic staging pilot after the private worker is disabled.
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const workerUrl = 'https://api.cloudflare.com/client/v4/accounts/b92155512e8604bae644ef0e55f94749/workers/scripts/raymond-gray-vmms-employee-stage';
const userId = 'rg-employee-pilot-head-7dfd58ac';
const actorId = 'rg-employee-pilot-bootstrap';
const email = 'head-7dfd58ac-f3d4-492a-8c9b-131790dd698a@example.test';
export async function retireEmployeeFixture(env, { fetcher = fetch, makePool = options => new pg.Pool(options) } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/codex/employee-invite-staging' ||
      !env.NEON_API_KEY || !env.CLOUDFLARE_API_TOKEN) throw Error('configuration rejected');
  const cf = async (suffix, method = 'GET') => {
    const response = await fetcher(workerUrl + suffix, { method, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}` } });
    if (!response.ok) throw Error('protected binding rejected');
    const result = await response.json();
    if (!result.success) throw Error('protected binding rejected');
    return result.result;
  };
  const subdomain = await cf('/subdomain');
  const bindings = (await cf('/settings'))?.bindings || [];
  if (subdomain?.enabled !== false || subdomain?.previews_enabled === true ||
      !bindings.some(b => b.name === 'AUTH_EMPLOYEE_STAGE' && b.type === 'service' && b.service === 'raymond-gray-auth-staging') ||
      !bindings.some(b => b.name === 'VMMS_EMPLOYEE_STAGE_ENABLED' && b.type === 'plain_text' && b.text === 'disabled') ||
      !bindings.some(b => b.name === 'VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD' && b.type === 'secret_text')) throw Error('disabled private fixture required');
  const url = new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search = new URLSearchParams({ branch_id: 'br-late-boat-bdmon37g', endpoint_id: 'ep-raspy-grass-bdzmtr7w',
    database_name: 'identity_preview_runtime', role_name: 'identity_eval_runtime', pooled: 'false' }).toString();
  const response = await fetcher(url, { headers: { authorization: `Bearer ${env.NEON_API_KEY}`, accept: 'application/json' } });
  if (!response.ok) throw Error('preview connection unavailable');
  const uri = new URL((await response.json()).uri);
  if (uri.protocol !== 'postgresql:' || uri.hostname !== 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
      decodeURIComponent(uri.username) !== 'identity_eval_runtime' || uri.pathname !== '/identity_preview_runtime' ||
      uri.port || uri.searchParams.has('options')) throw Error('preview scope rejected');
  uri.search = '';
  uri.searchParams.set('sslmode', 'verify-full');
  const pool = makePool({ connectionString: uri.href, max: 1, connectionTimeoutMillis: 10000,
    options: '-c search_path=cloudflare_migration_fixture' });
  const db = await pool.connect();
  let committed = false;
  try {
    await db.query('BEGIN');
    const { rows: [scope] } = await db.query('select current_user as role,current_database() as db,current_schema() as schema');
    if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' || scope.schema !== 'cloudflare_migration_fixture') throw Error();
    const { rows: [user] } = await db.query('select id from "user" where id=$1 and email=$2 for update', [userId, email]);
    const { rows: [active] } = await db.query('select count(*)::int as n from "managedRealmMembership" where "userId"=$1 and status=\'active\'', [userId]);
    const { rows: [actor] } = await db.query('select id from "user" where id=$1 and banned=true', [actorId]);
    if (!user || !actor || active.n) throw Error();
    await db.query('update "user" set banned=true,"banReason"=$2,"banExpires"=null,"twoFactorEnabled"=false,"updatedAt"=now() where id=$1 and email=$3',
      [userId, 'Synthetic employee pilot retired', email]);
    await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [userId]);
    await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [userId]);
    await db.query('delete from "session" where "userId"=$1', [userId]);
    await db.query('delete from "twoFactor" where "userId"=$1', [userId]);
    const clients = await db.query('update "oauthClient" set disabled=true,"updatedAt"=now() where "clientId"=any($1::text[]) and disabled=false',
      [['rg-vmms-employee-pilot-v1', 'rg-vmms-employee-pilot-oidc-v1']]);
    if (clients.rowCount !== 2) throw Error();
    await db.query('insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome) values($1,$2,$3,$4,$5,$6,$7)',
      [randomUUID(), actorId, 'employee_pilot.fixture_retired', 'user', userId, 'employee_pilot', 'success']);
    await db.query('COMMIT');
    committed = true;
    for (const name of ['VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD', 'VMMS_EMPLOYEE_STAGE_CLIENT_SECRET', 'AUTH_STAGING_ACCESS_TOKEN']) {
      if (bindings.some(b => b.name === name && b.type === 'secret_text')) await cf(`/secrets/${  name}`, 'DELETE');
    }
  } catch {
    if (!committed) await db.query('ROLLBACK').catch(() => {});
    throw Error(committed ? 'binding cleanup incomplete' : 'fixture retirement rejected');
  } finally { db.release(); await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await retireEmployeeFixture(process.env); console.log('Synthetic pilot retired.'); }
  catch (error) { console.error(error.message === 'binding cleanup incomplete' ? error.message : 'Synthetic pilot retirement failed safely.'); process.exitCode = 1; }
}

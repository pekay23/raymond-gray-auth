// One synthetic identity for the approved pilot. Run only in protected CI.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const require = createRequire(new URL('../identity/beta-evaluation/package.json', import.meta.url));
const { hashPassword } = await import(pathToFileURL(require.resolve('better-auth/crypto')).href);
const account = 'b92155512e8604bae644ef0e55f94749';
const worker = 'raymond-gray-vmms-employee-stage';
const userId = 'rg-employee-pilot-head-7dfd58ac';
const email = 'head-7dfd58ac-f3d4-492a-8c9b-131790dd698a@example.test';

export async function seedEmployeeFixture(env, { fetcher = fetch, makePool = options => new pg.Pool(options) } = {}) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REF !== 'refs/heads/codex/employee-invite-staging' ||
      !env.NEON_API_KEY || !env.CLOUDFLARE_API_TOKEN) throw Error('configuration rejected');
  const cf = async (suffix, method = 'GET', body) => {
    const response = await fetcher(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}${suffix}`, {
      method, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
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
      bindings.some(b => b.name === 'VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD')) throw Error('private disabled target required');
  const url = new URL('https://console.neon.tech/api/v2/projects/broad-hill-03193529/connection_uri');
  url.search = new URLSearchParams({ branch_id: 'br-late-boat-bdmon37g', endpoint_id: 'ep-raspy-grass-bdzmtr7w',
    database_name: 'identity_preview_runtime', role_name: 'identity_eval_runtime', pooled: 'false' }).toString();
  const response = await fetcher(url, { headers: { authorization: `Bearer ${env.NEON_API_KEY}`, accept: 'application/json' } });
  if (!response.ok) throw Error('preview connection unavailable');
  const uri = new URL((await response.json()).uri);
  if (uri.protocol !== 'postgresql:' || uri.hostname !== 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
      decodeURIComponent(uri.username) !== 'identity_eval_runtime' || uri.pathname !== '/identity_preview_runtime' || uri.port ||
      uri.searchParams.has('options')) throw Error('preview scope rejected');
  uri.search = '';
  uri.searchParams.set('sslmode', 'verify-full');
  const pool = makePool({ connectionString: uri.href, max: 1, connectionTimeoutMillis: 10000,
    options: '-c search_path=cloudflare_migration_fixture' });
  const password = randomBytes(32).toString('base64url');
  const hashed = await hashPassword(password);
  const db = await pool.connect();
  let committed = false;
  try {
    await db.query('BEGIN');
    const { rows: [scope] } = await db.query('select current_user as role,current_database() as db,current_schema() as schema');
    if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' || scope.schema !== 'cloudflare_migration_fixture') throw Error();
    const { rows: [collision] } = await db.query('select count(*)::int as n from "user" where id=$1 or lower(email)=$2', [userId, email]);
    if (collision.n) throw Error();
    await db.query('insert into "user"(id,name,email,"emailVerified",banned,"twoFactorEnabled") values($1,$2,$3,true,false,false)',
      [userId, 'Synthetic employee pilot Head', email]);
    await db.query('insert into account(id,"accountId","providerId","userId",password,"updatedAt") values($1,$2,$3,$4,$5,now())',
      [randomUUID(), userId, 'credential', userId, hashed]);
    await db.query('insert into account(id,"accountId","providerId","userId","updatedAt") values($1,$2,$3,$4,now())',
      [randomUUID(), 'synthetic-google-7dfd58ac', 'google', userId]);
    await db.query('COMMIT');
    committed = true;
    await cf('/secrets', 'PUT', { name: 'VMMS_EMPLOYEE_STAGE_SYNTHETIC_PASSWORD', type: 'secret_text', text: password });
  } catch {
    if (!committed) await db.query('ROLLBACK').catch(() => {});
    else await db.query('update "user" set banned=true,"banReason"=$2 where id=$1 and email=$3',
      [userId, 'Incomplete synthetic pilot fixture', email]).catch(() => {});
    throw Error('synthetic fixture rejected');
  } finally { db.release(); await pool.end(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await seedEmployeeFixture(process.env); console.log('Approved synthetic identity seeded and protected binding stored.'); }
  catch { console.error('Synthetic fixture setup failed safely.'); process.exitCode = 1; }
}

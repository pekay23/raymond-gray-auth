import pg from 'pg';
import { employeePilotEnabled, pilotOrigin, pilotAudience } from './employee-pilot-policy.mjs';
export { pilotOrigin, pilotAudience } from './employee-pilot-policy.mjs';
import { createLocalJWKSet } from 'jose';
import { EmployeeStagingInvitations } from './employee-core.mjs';
import { employeeServiceVerifier, employeeVerifiedSession } from './employee-trust.mjs';
import { createSyntheticDelivery } from './employee-synthetic-delivery.mjs';
import { createEmployeeWorkerHandler } from './employee-worker.mjs';

export const pilotSchema = 'cloudflare_employee_pilot';

// Never called in production. The additional schema and client must be separately
// provisioned and reviewed before the feature flag can be enabled.
export function createEmployeePilotPool(env, origin) {
  if (!employeePilotEnabled(env, origin)) throw Error('pilot disabled');
  const database = new URL(env.AUTH_PREVIEW_DATABASE_URL || '');
  if (database.protocol !== 'postgresql:' || database.hostname !== 'ep-raspy-grass-bdzmtr7w.c-8.us-east-2.aws.neon.tech' ||
      database.pathname !== '/identity_preview_runtime' || database.username !== 'identity_eval_runtime' ||
      database.port || database.searchParams.has('options') || database.searchParams.get('sslmode') !== 'require') throw Error('pilot database rejected');
  database.search = '';
  database.searchParams.set('sslmode', 'verify-full');
  const pool = new pg.Pool({ connectionString: database.href, max: 2, connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000, options: `-c search_path=${pilotSchema}` });
  return {
    pool,
    async verifyScope() {
      const { rows: [scope] } = await pool.query('select current_user as role,current_database() as db,current_schema() as schema,array_to_json(current_schemas(false)) as schemas');
      if (scope?.role !== 'identity_eval_runtime' || scope.db !== 'identity_preview_runtime' ||
          scope.schema !== pilotSchema || scope.schemas?.length !== 1 || scope.schemas[0] !== pilotSchema) throw Error('pilot scope rejected');
    },
    close: () => pool.end(),
  };
}

export async function createEmployeePilot({ env, origin, service, pilotPool }) {
  if (env.RG_AUTH_MODE !== 'preview' || env.AUTH_EMPLOYEE_PILOT_ENABLED !== 'true' || origin !== pilotOrigin) throw Error('pilot disabled');
  await pilotPool.verifyScope();
  const { rows: principals } = await service.pool.query(
    'select "grantTypes","clientCredentialsScopes","tokenEndpointAuthMethod",disabled from "oauthClient" where "clientId"=$1',
    [env.AUTH_EMPLOYEE_PILOT_CLIENT_ID]);
  const principal = principals[0];
  if (principals.length !== 1 || principal.disabled || principal.tokenEndpointAuthMethod !== 'client_secret_post' ||
      JSON.stringify(principal.grantTypes) !== '["client_credentials"]' ||
      JSON.stringify(principal.clientCredentialsScopes) !== '["employee.invitations"]') throw Error('scoped service client required');
  const { rows: clients } = await service.pool.query(
    'select "subjectType",disabled from "oauthClient" where "clientId"=$1', [env.AUTH_EMPLOYEE_PILOT_OIDC_CLIENT_ID]);
  if (clients.length !== 1 || clients[0].subjectType !== 'public' || clients[0].disabled) throw Error('public staff client required');
  const invitations = new EmployeeStagingInvitations({
    pool: pilotPool.pool, issuer: `${origin}/api/auth`,
    enqueueDelivery: (db, message) => delivery.enqueue(db, message),
  });
  const delivery = await createSyntheticDelivery({ keyMaterial: env.AUTH_PREVIEW_DIGEST_KEY, pool: pilotPool.pool, invitations });
  const keys = await service.auth.handler(new Request(`${origin}/api/auth/jwks`));
  if (!keys.ok) throw Error('pilot keys unavailable');
  const verifyService = employeeServiceVerifier({
    issuer: `${origin}/api/auth`, audience: pilotAudience, clientId: env.AUTH_EMPLOYEE_PILOT_CLIENT_ID,
    jwks: createLocalJWKSet(await keys.json()),
  });
  const getVerifiedSession = employeeVerifiedSession({
    auth: service.auth, issuer: `${origin}/api/auth`, resolveSubject: async current => current.user.id,
    hasGoogleAccount: async id => (await service.pool.query(
      'select 1 from account where "userId"=$1 and "providerId"=$2', [id, 'google'])).rowCount === 1,
  });
  return createEmployeeWorkerHandler({ invitations, delivery, verifyService, getVerifiedSession, origin, assets: env.ASSETS });
}

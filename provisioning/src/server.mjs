import pg from 'pg';
import { createApp } from './app.mjs';
import { ServiceTokenVerifier } from './service-auth.mjs';
import { InvitationRepository } from './repository.mjs';
import { KeycloakAdmin } from './keycloak-admin.mjs';
import { InvitationWorker } from './worker.mjs';

function required(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required configuration: ${name}`);
  return value;
}

function assertLocalEndpoint(value, name) {
  const url = new URL(value);
  if (!['keycloak', 'localhost', '127.0.0.1', '::1'].includes(url.hostname)) {
    throw new Error(`${name} must use the isolated local staging service`);
  }
  return url.toString().replace(/\/$/, '');
}

const issuer = required('AUTH_ISSUER').replace(/\/$/, '');
assertLocalEndpoint(issuer, 'AUTH_ISSUER');
const keycloakBaseUrl = assertLocalEndpoint(required('KEYCLOAK_BASE_URL'), 'KEYCLOAK_BASE_URL');
const databaseUrl = new URL(required('PROVISIONING_DATABASE_URL'));
if (!['provisioning-db', 'localhost', '127.0.0.1', '::1'].includes(databaseUrl.hostname)) {
  throw new Error('PROVISIONING_DATABASE_URL must use the isolated local staging database');
}
const pool = new pg.Pool({ connectionString: databaseUrl.toString(), max: 8, application_name: 'rg-auth-provisioning' });
const repository = new InvitationRepository(pool);
const identityProvider = new KeycloakAdmin({
  baseUrl: keycloakBaseUrl,
  realm: required('KEYCLOAK_REALM'),
  clientId: required('KEYCLOAK_ADMIN_CLIENT_ID'),
  clientSecret: required('KEYCLOAK_ADMIN_CLIENT_SECRET'),
  provisionedGroupId: required('KEYCLOAK_PROVISIONED_GROUP_ID'),
  provisionedGroupPath: required('KEYCLOAK_PROVISIONED_GROUP_PATH'),
});
const worker = new InvitationWorker({ repository, identityProvider });
const tokenVerifier = new ServiceTokenVerifier({
  issuer,
  audience: required('AUTH_PROVISIONING_AUDIENCE'),
  callerClientId: required('VMMS_WORKER_CLIENT_ID'),
  requiredRole: 'identity.invite',
});

await pool.query('SELECT 1');
const app = createApp({ repository, tokenVerifier, worker, issuer, logger: { level: 'info' } });
const port = Number(process.env.PORT ?? '8088');
await app.listen({ host: process.env.HOST ?? '127.0.0.1', port });
let polling = false;
const poll = setInterval(async () => {
  if (polling) return;
  polling = true;
  try { await worker.runOnce(); await worker.reconcileEnrollment(); await worker.reconcileProvisioningMembershipCleanup(); }
  catch { app.log.error('Provisioning worker cycle failed'); }
  finally { polling = false; }
}, 5_000);
poll.unref();

async function shutdown() {
  clearInterval(poll);
  await app.close();
  await pool.end();
}
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

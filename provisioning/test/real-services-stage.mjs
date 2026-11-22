import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import net from 'node:net';
import pg from 'pg';

const root = process.cwd();
const dockerCommand = process.platform === 'win32' ? 'docker.exe' : 'docker';
const project = `rg-auth-prov-stage-${randomUUID().slice(0, 8)}`;
const composeFile = 'provisioning/compose.staging.yaml';
async function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen({ host: '127.0.0.1', port: 0 }, () => {
      const { port } = server.address();
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}
const ports = Object.fromEntries(await Promise.all(['KEYCLOAK', 'DATABASE', 'SMTP', 'MAILPIT_UI', 'API'].map(async (name) => [name, await allocatePort()])));
const localUrl = `http://127.0.0.1:${ports.KEYCLOAK}`;
const realm = 'provisioning-stage';
const workerClientId = 'vmms-worker-stage';
const adminClientId = 'auth-provisioner-stage';
const apiAudience = 'vmms-provisioning-api';
const provisioningGroupName = 'vmms-provisioned-identities';
const provisioningOperatorGroupName = 'vmms-provisioning-workers';
const secrets = Object.fromEntries(['PROVISIONING_DB_PASSWORD', 'PROVISIONING_MIGRATION_PASSWORD', 'PROVISIONING_RUNTIME_PASSWORD', 'KEYCLOAK_DB_PASSWORD', 'KEYCLOAK_ADMIN_PASSWORD', 'WORKER_CLIENT_SECRET', 'ADMIN_CLIENT_SECRET']
  .map((key) => [key, randomBytes(32).toString('base64url')]));
const composeEnv = { ...dockerEnvironment(), ...secrets,
  STAGE_KEYCLOAK_PORT: String(ports.KEYCLOAK), STAGE_DATABASE_PORT: String(ports.DATABASE),
  STAGE_SMTP_PORT: String(ports.SMTP), STAGE_MAILPIT_UI_PORT: String(ports.MAILPIT_UI) };
let composeStarted = false;
let apiProcess;
const safeApiDiagnostics = [];

function safeCommandOutput(output) {
  let safe = String(output ?? '');
  for (const value of Object.values(secrets)) {
    if (value) safe = safe.replaceAll(value, '[redacted]');
  }
  safe = safe.replace(/((?:password|secret|token|authorization)[=: ]+)[^\s,;]+/gi, '$1[redacted]');
  return safe.split(/\r?\n/).filter(Boolean).slice(-24).join('\n').slice(-4_000);
}

let activeCommand;
let shutdownSignal;
function run(command, args, env = process.env, timeoutMs = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    activeCommand = child;
    let stdout = '';
    let stderr = '';
    const collect = (which) => (chunk) => {
      const text = chunk.toString();
      if (which === 'out') stdout = `${stdout}${text}`.slice(-1_000_000);
      else stderr = `${stderr}${text}`.slice(-1_000_000);
    };
    child.stdout.on('data', collect('out'));
    child.stderr.on('data', collect('err'));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.once('error', (error) => { clearTimeout(timer); activeCommand = undefined; reject(error); });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      activeCommand = undefined;
      if (code === 0) return resolve(safeCommandOutput(`${stdout}\n${stderr}`));
      const reason = signal ? `was interrupted or timed out after ${timeoutMs}ms` : `exited with ${code ?? 'unknown status'}`;
      const details = safeCommandOutput(`${stdout}\n${stderr}`);
      reject(new Error(`${command} ${reason}${details ? `\n${details}` : ''}`));
    });
  });
}

function compose(args, env = composeEnv, timeoutMs = 120_000) {
  return run(dockerCommand, ['compose', '--project-name', project, '--file', composeFile, ...args], env, timeoutMs);
}

async function captureComposeLogs() {
  try {
    const output = await run(dockerCommand, ['compose', '--project-name', project, '--file', composeFile, 'logs', '--no-color', '--tail=80'], composeEnv, 30_000);
    return output ? `\nIsolated service log tail (redacted):\n${output}` : '';
  }
  catch (error) { return `\nCould not collect isolated service logs: ${safeCommandOutput(error.message)}`; }
}

async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', () => reject(new Error(`Required local staging port ${port} is already in use`)));
    server.listen({ host: '127.0.0.1', port }, () => server.close(resolve));
  });
}

async function waitFor(url, predicate = (response) => response.ok, timeoutMs = 150_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (shutdownSignal) throw new Error(`Interrupted by ${shutdownSignal}`);
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
      if (predicate(response)) return response;
    } catch { /* service is still starting */ }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error('Local staging service did not become ready');
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    shutdownSignal = signal;
    activeCommand?.kill(signal);
    if (apiProcess && apiProcess.exitCode === null) apiProcess.kill(signal);
  });
}

async function jsonRequest(url, init = {}, allowStatus = []) {
  let response;
  try { response = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(30_000) }); }
  catch { throw new Error(`Local staging request timed out at ${new URL(url).pathname}`); }
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { /* avoid returning provider error text */ }
  if (!response.ok && !allowStatus.includes(response.status)) throw new Error(`Local staging request failed with status ${response.status} at ${new URL(url).pathname}`);
  return { response, body };
}

async function adminAccessToken() {
  const form = new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: 'stage-admin', password: secrets.KEYCLOAK_ADMIN_PASSWORD });
  const { body } = await jsonRequest(`${localUrl}/realms/master/protocol/openid-connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  return body.access_token;
}

async function adminApi(token, path, init = {}, allowStatus = []) {
  return jsonRequest(`${localUrl}/admin/realms/${realm}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  }, allowStatus);
}

async function rootAdminApi(token, path = '', init = {}) {
  return jsonRequest(`${localUrl}/admin/realms${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}), ...init.headers },
  });
}

async function ensureClient(token, clientId, secret) {
  const found = await adminApi(token, `/clients?clientId=${encodeURIComponent(clientId)}`);
  let client = found.body.find((item) => item.clientId === clientId);
  const config = {
    clientId,
    enabled: true,
    protocol: 'openid-connect',
    publicClient: false,
    serviceAccountsEnabled: true,
    fullScopeAllowed: false,
    standardFlowEnabled: false,
    directAccessGrantsEnabled: false,
    clientAuthenticatorType: 'client-secret',
    secret,
  };
  if (!client) {
    await adminApi(token, '/clients', { method: 'POST', body: JSON.stringify(config) });
    const created = await adminApi(token, `/clients?clientId=${encodeURIComponent(clientId)}`);
    client = created.body.find((item) => item.clientId === clientId);
  } else {
    await adminApi(token, `/clients/${client.id}`, { method: 'PUT', body: JSON.stringify({ ...client, ...config }) });
  }
  if (!client?.id) throw new Error('Local staging client was not created');
  return client.id;
}

async function ensureRole(token, clientUuid, roleName) {
  const current = await adminApi(token, `/clients/${clientUuid}/roles/${encodeURIComponent(roleName)}`, {}, [404]);
  if (current.response.status !== 404) return current.body;
  await adminApi(token, `/clients/${clientUuid}/roles`, { method: 'POST', body: JSON.stringify({ name: roleName }) });
  return (await adminApi(token, `/clients/${clientUuid}/roles/${encodeURIComponent(roleName)}`)).body;
}

async function ensureAudienceClient(token) {
  const found = await adminApi(token, `/clients?clientId=${encodeURIComponent(apiAudience)}`);
  let client = found.body.find((item) => item.clientId === apiAudience);
  if (!client) {
    await adminApi(token, '/clients', { method: 'POST', body: JSON.stringify({
      clientId: apiAudience,
      enabled: true,
      protocol: 'openid-connect',
      publicClient: true,
      standardFlowEnabled: false,
      directAccessGrantsEnabled: false,
      serviceAccountsEnabled: false,
    }) });
    const created = await adminApi(token, `/clients?clientId=${encodeURIComponent(apiAudience)}`);
    client = created.body.find((item) => item.clientId === apiAudience);
  }
  if (!client?.id) throw new Error('Local staging API audience client was not created');
}

async function mapClientRoles(token, targetClientUuid, serviceAccountUserId, roles) {
  const existing = await adminApi(token, `/users/${serviceAccountUserId}/role-mappings/clients/${targetClientUuid}`);
  const existingNames = new Set(existing.body.map((role) => role.name));
  const missing = roles.filter((role) => !existingNames.has(role.name));
  if (missing.length) await adminApi(token, `/users/${serviceAccountUserId}/role-mappings/clients/${targetClientUuid}`, { method: 'POST', body: JSON.stringify(missing) });
}

async function ensureClientRoleScopes(token, sourceClientUuid, targetClientUuid, roles) {
  const response = await adminApi(token, `/clients/${sourceClientUuid}/scope-mappings/clients/${targetClientUuid}`);
  const existingNames = new Set(response.body.map((role) => role.name));
  const missing = roles.filter((role) => !existingNames.has(role.name));
  if (missing.length) await adminApi(token, `/clients/${sourceClientUuid}/scope-mappings/clients/${targetClientUuid}`, { method: 'POST', body: JSON.stringify(missing) });
}

async function ensureAudienceMapper(token, clientUuid, audience) {
  const mapperName = `Audience ${audience}`;
  const existing = await adminApi(token, `/clients/${clientUuid}/protocol-mappers/models`);
  if (existing.body.some((mapper) => mapper.name === mapperName)) return;
  await adminApi(token, `/clients/${clientUuid}/protocol-mappers/models`, { method: 'POST', body: JSON.stringify({
    name: mapperName,
    protocol: 'openid-connect',
    protocolMapper: 'oidc-audience-mapper',
    config: { 'included.client.audience': audience, 'id.token.claim': 'false', 'access.token.claim': 'true' },
  }) });
}

async function ensureDefaultClientScope(token, clientUuid, scopeName) {
  const scopes = await adminApi(token, `/client-scopes?search=${encodeURIComponent(scopeName)}`);
  const target = scopes.body.find((scope) => scope.name === scopeName);
  if (!target?.id) throw new Error(`Local Keycloak ${scopeName} client scope is unavailable`);
  const attached = await adminApi(token, `/clients/${clientUuid}/default-client-scopes`);
  if (attached.body.some((scope) => scope.id === target.id)) return;
  await adminApi(token, `/clients/${clientUuid}/default-client-scopes/${target.id}`, { method: 'PUT' });
}

async function ensureRealmGroup(token, name) {
  const found = await adminApi(token, `/groups?search=${encodeURIComponent(name)}`);
  let group = found.body.find((item) => item.name === name);
  if (!group) {
    await adminApi(token, '/groups', { method: 'POST', body: JSON.stringify({ name }) });
    const created = await adminApi(token, `/groups?search=${encodeURIComponent(name)}`);
    group = created.body.find((item) => item.name === name);
  }
  if (!group?.id || !group.path) throw new Error(`Local Keycloak ${name} group was not created`);
  return group;
}

async function ensureUserGroupMembership(token, userId, group) {
  const groups = await adminApi(token, `/users/${userId}/groups`);
  if (groups.body.some((item) => item.id === group.id)) return;
  await adminApi(token, `/users/${userId}/groups/${group.id}`, { method: 'PUT' });
}

async function createFineGrainedPermissions(token, adminPermissionsClientId, provisioningGroup, workerGroup) {
  const base = `/clients/${adminPermissionsClientId}/authz/resource-server`;
  const policyName = 'vmms-provisioning-workers-policy';
  await adminApi(token, `${base}/policy/group`, { method: 'POST', body: JSON.stringify({
    name: policyName, logic: 'POSITIVE', groups: [{ id: workerGroup.id }],
  }) });
  await adminApi(token, `${base}/permission/scope`, { method: 'POST', body: JSON.stringify({
    name: 'vmms-provisioning-identities-scope',
    resourceType: 'Groups',
    scopes: ['view', 'view-members', 'manage-members', 'manage-membership'],
    resources: [provisioningGroup.id],
    policies: [policyName],
  }) });
}

async function preflightAdminClient(provisionedGroup, unrelatedGroup, unrelatedUserId, unrelatedRole) {
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: adminClientId, client_secret: secrets.ADMIN_CLIENT_SECRET });
  const { body } = await jsonRequest(`${localUrl}/realms/${realm}/protocol/openid-connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  const claims = JSON.parse(Buffer.from(body.access_token.split('.')[1], 'base64url').toString('utf8'));
  const roles = claims.resource_access?.['realm-management']?.roles ?? [];
  const headers = { authorization: `Bearer ${body.access_token}` };
  const deniedCreateName = `forbidden-${randomUUID().slice(0, 8)}`;
  const [groupResponse, unrelatedRead, unrelatedReset, clientsResponse, unrelatedGroupCreate, unrelatedRoleMapping] = await Promise.all([
    fetch(`${localUrl}/admin/realms/${realm}/groups/${provisionedGroup.id}/members?max=1`, { headers, signal: AbortSignal.timeout(10_000) }),
    fetch(`${localUrl}/admin/realms/${realm}/users/${unrelatedUserId}`, { headers, signal: AbortSignal.timeout(10_000) }),
    fetch(`${localUrl}/admin/realms/${realm}/users/${unrelatedUserId}/reset-password`, { method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ type: 'password', value: 'Synthetic-NotUsed-2026!', temporary: true }), signal: AbortSignal.timeout(10_000) }),
    fetch(`${localUrl}/admin/realms/${realm}/clients`, { headers, signal: AbortSignal.timeout(10_000) }),
    fetch(`${localUrl}/admin/realms/${realm}/users`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ username: deniedCreateName, email: `${deniedCreateName}@workshop.test`, enabled: true, groups: [unrelatedGroup.path] }), signal: AbortSignal.timeout(10_000) }),
    fetch(`${localUrl}/admin/realms/${realm}/users/${unrelatedUserId}/role-mappings/realm`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify([unrelatedRole]), signal: AbortSignal.timeout(10_000) }),
  ]);
  const result = { issuer: claims.iss, audience: claims.aud, scope: claims.scope, authorizedParty: claims.azp, managementRoles: roles, provisionedGroupMembersStatus: groupResponse.status, unrelatedUserStatus: unrelatedRead.status, unrelatedPasswordResetStatus: unrelatedReset.status, clientListingStatus: clientsResponse.status, unrelatedGroupAssignmentStatus: unrelatedGroupCreate.status, unrelatedRoleAssignmentStatus: unrelatedRoleMapping.status };
  process.stdout.write(`STAGING ADMIN CLAIM CHECK ${JSON.stringify(result)}\n`);
  if (!groupResponse.ok || unrelatedRead.status !== 403 || unrelatedReset.status !== 403 || clientsResponse.status !== 403 || unrelatedGroupCreate.status !== 403 || unrelatedRoleMapping.status !== 403 || roles.length) {
    throw new Error('Local Keycloak fine-grained permission preflight did not enforce its expected allow/deny boundary');
  }
}

async function bootstrapRealm() {
  const token = await adminAccessToken();
  const settings = {
    realm,
    enabled: true,
    registrationAllowed: false,
    loginWithEmailAllowed: true,
    duplicateEmailsAllowed: false,
    verifyEmail: true,
    smtpServer: { host: 'mailpit', port: '1025', from: 'no-reply@auth.raymond-gray.test', fromDisplayName: 'Raymond Gray Staging', auth: 'false', ssl: 'false', starttls: 'false' },
  };
  const existingRealms = await rootAdminApi(token);
  const realmExists = existingRealms.body.some((item) => item.realm === realm);
  if (realmExists) await rootAdminApi(token, `/${realm}`, { method: 'PUT', body: JSON.stringify({ ...existingRealms.body.find((item) => item.realm === realm), ...settings, adminPermissionsEnabled: true }) });
  else await rootAdminApi(token, '', { method: 'POST', body: JSON.stringify(settings) });
  if (!realmExists) await rootAdminApi(token, `/${realm}`, { method: 'PUT', body: JSON.stringify({ ...settings, adminPermissionsEnabled: true }) });

  await ensureAudienceClient(token);
  const workerUuid = await ensureClient(token, workerClientId, secrets.WORKER_CLIENT_SECRET);
  const workerRole = await ensureRole(token, workerUuid, 'identity.invite');
  const workerService = await adminApi(token, `/clients/${workerUuid}/service-account-user`);
  await mapClientRoles(token, workerUuid, workerService.body.id, [workerRole]);
  await ensureClientRoleScopes(token, workerUuid, workerUuid, [workerRole]);
  await ensureAudienceMapper(token, workerUuid, apiAudience);

  const adminUuid = await ensureClient(token, adminClientId, secrets.ADMIN_CLIENT_SECRET);
  const managementClients = await adminApi(token, '/clients?clientId=realm-management');
  const managementUuid = managementClients.body.find((item) => item.clientId === 'realm-management')?.id;
  if (!managementUuid) throw new Error('Local Keycloak management client was not found');
  const adminService = await adminApi(token, `/clients/${adminUuid}/service-account-user`);
  const provisionedGroup = await ensureRealmGroup(token, provisioningGroupName);
  const workerGroup = await ensureRealmGroup(token, provisioningOperatorGroupName);
  const unrelatedGroup = await ensureRealmGroup(token, 'synthetic-unrelated-identities');
  await ensureUserGroupMembership(token, adminService.body.id, workerGroup);
  const fineGrainedClients = await adminApi(token, '/clients?clientId=admin-permissions');
  const fineGrainedUuid = fineGrainedClients.body.find((item) => item.clientId === 'admin-permissions')?.id;
  if (!fineGrainedUuid) throw new Error('Local Keycloak fine-grained permissions client was not created');
  await createFineGrainedPermissions(token, fineGrainedUuid, provisionedGroup, workerGroup);
  await ensureDefaultClientScope(token, adminUuid, 'kc-admin-api');
  const outsiderName = `outside-${randomUUID().slice(0, 8)}`;
  const outsider = await adminApi(token, '/users', { method: 'POST', body: JSON.stringify({ username: outsiderName, email: `${outsiderName}@workshop.test`, enabled: true, emailVerified: false }) });
  if (outsider.response.status !== 201) throw new Error('Could not create the isolated synthetic unrelated user');
  const outsiderId = outsider.response.headers.get('location')?.split('/').filter(Boolean).at(-1);
  if (!outsiderId) throw new Error('Could not identify isolated synthetic unrelated user');
  const unrelatedRoleName = `synthetic-unrelated-${randomUUID().slice(0, 8)}`;
  await adminApi(token, '/roles', { method: 'POST', body: JSON.stringify({ name: unrelatedRoleName }) });
  const unrelatedRole = (await adminApi(token, `/roles/${unrelatedRoleName}`)).body;
  await preflightAdminClient(provisionedGroup, unrelatedGroup, outsiderId, unrelatedRole);
  return { provisionedGroup, outsiderId, outsiderEmail: `${outsiderName}@workshop.test` };
}

function apiEnvironment(provisionedGroupId) {
  const runtimePassword = encodeURIComponent(secrets.PROVISIONING_RUNTIME_PASSWORD);
  return {
    ...platformEnvironment(),
    AUTH_ISSUER: `${localUrl}/realms/${realm}`,
    AUTH_PROVISIONING_AUDIENCE: apiAudience,
    VMMS_WORKER_CLIENT_ID: workerClientId,
    PROVISIONING_DATABASE_URL: `postgresql://provisioning_runtime:${runtimePassword}@127.0.0.1:${ports.DATABASE}/provisioning_stage`,
    KEYCLOAK_BASE_URL: localUrl,
    KEYCLOAK_REALM: realm,
    KEYCLOAK_ADMIN_CLIENT_ID: adminClientId,
    KEYCLOAK_ADMIN_CLIENT_SECRET: secrets.ADMIN_CLIENT_SECRET,
    KEYCLOAK_PROVISIONED_GROUP_ID: provisionedGroupId,
    KEYCLOAK_PROVISIONED_GROUP_PATH: '/vmms-provisioned-identities',
    HOST: '127.0.0.1',
    PORT: String(ports.API),
  };
}

function platformEnvironment() {
  const allowed = new Set(['path', 'systemroot', 'windir', 'temp', 'tmp', 'pathext', 'comspec']);
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase())));
}

function dockerEnvironment() {
  const allowed = new Set([
    'userprofile', 'home', 'appdata', 'localappdata', 'programdata', 'programfiles', 'programfiles(x86)', 'programw6432',
    'docker_config', 'docker_cli_plugin_extra_dirs', 'docker_host', 'docker_context',
    'docker_tls_verify', 'docker_cert_path', 'docker_api_version', 'docker_default_platform',
  ]);
  return { ...platformEnvironment(), ...Object.fromEntries(Object.entries(process.env).filter(([key]) => allowed.has(key.toLowerCase()))) };
}

function migrationEnvironment() {
  const migrationPassword = encodeURIComponent(secrets.PROVISIONING_MIGRATION_PASSWORD);
  return {
    ...platformEnvironment(),
    PROVISIONING_MIGRATION_DATABASE_URL: `postgresql://provisioning_migrator:${migrationPassword}@127.0.0.1:${ports.DATABASE}/provisioning_stage`,
  };
}

async function verifyRuntimeDatabasePermissions() {
  const password = encodeURIComponent(secrets.PROVISIONING_RUNTIME_PASSWORD);
  const pool = new pg.Pool({ connectionString: `postgresql://provisioning_runtime:${password}@127.0.0.1:${ports.DATABASE}/provisioning_stage`, max: 1 });
  try {
    const checks = [
      ['CREATE TABLE runtime_must_not_create (id integer)', 'CREATE denied'],
      ['ALTER TABLE provisioning_audit_events ADD COLUMN runtime_must_not_add integer', 'ALTER denied'],
      ['TRUNCATE provisioning_audit_events', 'TRUNCATE denied'],
      ['UPDATE provisioning_audit_events SET event_type = \'tampered\'', 'UPDATE denied'],
      ['DELETE FROM provisioning_audit_events', 'DELETE denied'],
    ];
    for (const [sql, label] of checks) {
      await assertDatabaseDenied(pool, sql, label);
    }
    const ownership = await pool.query('SELECT tableowner FROM pg_tables WHERE schemaname = \'public\' AND tablename = \'provisioning_audit_events\'');
    if (ownership.rows[0]?.tableowner !== 'provisioning_migrator') throw new Error('Runtime role owns the append-only audit table');
  } finally { await pool.end(); }
  process.stdout.write('PASS runtime database role cannot alter schema or mutate append-only audit records\n');
}

async function assertDatabaseDenied(pool, sql, label) {
  try { await pool.query(sql); }
  catch { return; }
  throw new Error(`Runtime database privilege check failed: ${label}`);
}

async function clientAccessToken() {
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: workerClientId, client_secret: secrets.WORKER_CLIENT_SECRET });
  const { body } = await jsonRequest(`${localUrl}/realms/${realm}/protocol/openid-connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  return body.access_token;
}

async function verifyApiAndCapturedEmail({ provisionedGroup, outsiderEmail }) {
  const environment = apiEnvironment(provisionedGroup.id);
  apiProcess = spawn(process.execPath, ['provisioning/src/server.mjs'], { cwd: root, env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  apiProcess.once('exit', () => {});
  for (const stream of [apiProcess.stdout, apiProcess.stderr]) {
    let pending = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? '';
      for (const line of lines) {
        try {
          const item = JSON.parse(line);
          if (item.msg === 'Permanent auth provider rejection' && typeof item.code === 'string') {
            safeApiDiagnostics.push({ msg: item.msg, code: item.code });
          }
        } catch { /* never forward unparsed service logs */ }
      }
    });
  }
  await waitFor(`http://127.0.0.1:${ports.API}/health/ready`, (response) => response.ok);
  const token = await clientAccessToken();
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
  const tokenRoles = claims.resource_access?.[workerClientId]?.roles ?? [];
  process.stdout.write(`STAGING TOKEN CLAIM CHECK ${JSON.stringify({ issuer: claims.iss, audience: claims.aud, authorizedParty: claims.azp, hasInviteRole: tokenRoles.includes('identity.invite'), lifetimeSeconds: claims.exp - claims.iat })}\n`);
  const headers = { authorization: `Bearer ${token}` };
  const operationId = randomUUID();
  const email = `synthetic-${operationId.slice(0, 8)}@workshop.test`;
  const body = { operationId, email, displayName: 'Synthetic Staging Technician' };
  const created = await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': operationId }, body: JSON.stringify(body),
  });
  if (created.body.operationId !== operationId || created.body.state !== 'queued') throw new Error('Staging invitation request did not enter the queue');

  let status;
  const deadline = Date.now() + 90_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    const response = await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations/${operationId}`, { headers });
    status = response.body;
  } while (status.state !== 'invitation_sent' && status.state !== 'manual_review' && status.state !== 'failed' && Date.now() < deadline);
  if (status.state !== 'invitation_sent') throw new Error(`Staging invitation did not reach delivery acceptance (state: ${status.state}${status.failureCode ? `; ${status.failureCode}` : safeApiDiagnostics.length ? `; ${safeApiDiagnostics[0].code}` : ''})`);

  const provisionedLookup = await jsonRequest(`${localUrl}/admin/realms/${realm}/groups/${provisionedGroup.id}/members?first=0&max=100`, { headers: { authorization: `Bearer ${await adminClientAccessToken()}` } });
  const provisionedUser = provisionedLookup.body.find((user) => user.username === `vmms-${operationId}`);
  if (!provisionedUser) {
    throw new Error('Fine-grained service account could not resolve the identity it provisioned inside its dedicated group');
  }

  const mail = await jsonRequest(`http://127.0.0.1:${ports.MAILPIT_UI}/api/v1/messages?limit=100`);
  const matchingMessages = (mail.body.messages ?? []).filter((message) => JSON.stringify(message).toLowerCase().includes(email));
  if (matchingMessages.length !== 1) throw new Error('Expected one synthetic invitation in local Mailpit capture');
  if (status.identity || 'email' in status) throw new Error('Unenrolled operation response exposed identity or email data');

  const resent = await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations/${operationId}/resend`, { method: 'POST', headers });
  if (resent.body.expiresAt !== status.expiresAt || resent.body.resendCount !== 1) throw new Error('Resend changed expiry or exceeded the resend policy');
  const secondResend = await fetch(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations/${operationId}/resend`, { method: 'POST', headers, signal: AbortSignal.timeout(5_000) });
  if (secondResend.status !== 409) throw new Error('A second resend was not denied');
  const resendDeadline = Date.now() + 45_000;
  let resendMessages = [];
  while (Date.now() < resendDeadline) {
    const inbox = await jsonRequest(`http://127.0.0.1:${ports.MAILPIT_UI}/api/v1/messages?limit=100`);
    resendMessages = (inbox.body.messages ?? []).filter((message) => JSON.stringify(message).toLowerCase().includes(email));
    if (resendMessages.length === 2) break;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  if (resendMessages.length !== 2) throw new Error('Expected one local Mailpit message for each permitted send');
  const duplicateOperationId = randomUUID();
  await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations`, {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': duplicateOperationId },
    body: JSON.stringify({ operationId: duplicateOperationId, email: outsiderEmail, displayName: 'Synthetic Duplicate Recipient' }),
  });
  let duplicateStatus;
  const duplicateDeadline = Date.now() + 30_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    duplicateStatus = (await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations/${duplicateOperationId}`, { headers })).body;
  } while (duplicateStatus.state !== 'manual_review' && duplicateStatus.state !== 'failed' && Date.now() < duplicateDeadline);
  if (duplicateStatus.state !== 'manual_review') throw new Error('Duplicate recipient was not routed to manual review');
  const rootToken = await adminAccessToken();
  await adminApi(rootToken, `/users/${encodeURIComponent(provisionedUser.id)}`, {
    method: 'PUT', body: JSON.stringify({ ...provisionedUser, emailVerified: true, requiredActions: [] }),
  });
  await adminApi(rootToken, `/users/${encodeURIComponent(provisionedUser.id)}/reset-password`, {
    method: 'PUT', body: JSON.stringify({ type: 'password', value: `Synthetic-${randomBytes(24).toString('base64url')}`, temporary: false }),
  });
  let enrolledStatus;
  const enrollmentDeadline = Date.now() + 45_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    enrolledStatus = (await jsonRequest(`http://127.0.0.1:${ports.API}/internal/v1/vmms/invitations/${operationId}`, { headers })).body;
  } while (enrolledStatus.state !== 'enrolled' && Date.now() < enrollmentDeadline);
  if (enrolledStatus.state !== 'enrolled') throw new Error('Synthetic enrollment was not reconciled by the provisioning worker');
  let groupMembership;
  const cleanupDeadline = Date.now() + 45_000;
  do {
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    groupMembership = (await adminApi(rootToken, `/users/${encodeURIComponent(provisionedUser.id)}/groups`)).body;
  } while (groupMembership.some((group) => group.id === provisionedGroup.id) && Date.now() < cleanupDeadline);
  if (groupMembership.some((group) => group.id === provisionedGroup.id)) throw new Error('Enrolled identity remained in the provisioning permission group');
  process.stdout.write('PASS synthetic enrollment reconciliation and provisioning-group membership cleanup\n');
  process.stdout.write('PASS isolated Keycloak invitation, local Mailpit capture, fixed expiry and one-resend limit\n');
}

async function adminClientAccessToken() {
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: adminClientId, client_secret: secrets.ADMIN_CLIENT_SECRET });
  const { body } = await jsonRequest(`${localUrl}/realms/${realm}/protocol/openid-connect/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
  return body.access_token;
}

let phase = 'checking loopback ports';
try {
  for (const port of Object.values(ports)) await assertPortFree(port);
  phase = 'starting isolated local services';
  composeStarted = true;
  phase = 'building isolated local images';
  process.stdout.write(`STAGING ${phase}\n`);
  await compose(['--progress', 'plain', 'build'], composeEnv, 600_000);
  phase = 'starting isolated local services';
  process.stdout.write(`STAGING ${phase}\n`);
  await compose(['up', '-d'], composeEnv, 300_000);
  phase = 'waiting for Keycloak discovery and Mailpit readiness';
  process.stdout.write(`STAGING ${phase}\n`);
  await waitFor(`${localUrl}/realms/master/.well-known/openid-configuration`, (response) => response.ok, 600_000);
  await waitFor(`http://127.0.0.1:${ports.MAILPIT_UI}/api/v1/info`);
  const dbPassword = encodeURIComponent(secrets.PROVISIONING_DB_PASSWORD);
  const dbPool = new pg.Pool({ connectionString: `postgresql://provisioning_stage:${dbPassword}@127.0.0.1:${ports.DATABASE}/provisioning_stage`, connectionTimeoutMillis: 1000, max: 1 });
  let databaseReady = false;
  for (let attempt = 0; attempt < 45; attempt += 1) {
    try { await dbPool.query('SELECT 1'); databaseReady = true; break; }
    catch { await new Promise((resolve) => setTimeout(resolve, 500)); }
  }
  await dbPool.end();
  if (!databaseReady) throw new Error('Local staging database did not become ready');
  await run(process.execPath, ['provisioning/scripts/migrate.mjs'], migrationEnvironment());
  await verifyRuntimeDatabasePermissions();
  process.stdout.write('PASS isolated Keycloak dev-file, PostgreSQL ledger and Mailpit are ready\n');
  phase = 'configuring isolated synthetic Keycloak realm and clients';
  const realmFixture = await bootstrapRealm();
  process.stdout.write('PASS synthetic realm and least-purpose staging clients are configured\n');
  phase = 'exercising the API and local mail capture';
  await verifyApiAndCapturedEmail(realmFixture);
} catch (error) {
  const serviceLogs = composeStarted ? await captureComposeLogs() : '';
  process.stderr.write(`Staging verification stopped while ${phase}: ${error.message}${serviceLogs}\n`);
  process.exitCode = 1;
} finally {
  if (apiProcess && apiProcess.exitCode === null) apiProcess.kill('SIGTERM');
  if (composeStarted) {
    try { await compose(['down', '--volumes', '--remove-orphans']); }
    catch { process.stderr.write('Staging compose cleanup failed; inspect only this run project before removing resources.\n'); process.exitCode = 1; }
  }
}


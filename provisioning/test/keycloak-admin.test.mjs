import test from 'node:test';
import assert from 'node:assert/strict';
import { KeycloakAdmin } from '../src/keycloak-admin.mjs';

test('creates an unverified local identity and sends a fixed-expiry enrollment action', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/protocol/openid-connect/token')) {
      return new Response(JSON.stringify({ access_token: 'synthetic-admin-token', expires_in: 60 }), { status: 200 });
    }
    if (init.method === 'POST' && String(url).endsWith('/users')) {
      return new Response(null, { status: 201, headers: { location: 'http://keycloak/admin/realms/stage/users/synthetic-user-id' } });
    }
    if (init.method === 'DELETE' && String(url).includes('/groups/synthetic-group-id')) return new Response(null, { status: 204 });
    if (String(url).includes('/groups/synthetic-group-id/members?')) return new Response('[]', { status: 200 });
    if (String(url).includes('/execute-actions-email')) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${init.method ?? 'GET'} ${url}`);
  };
  const admin = new KeycloakAdmin({ baseUrl: 'http://keycloak:8080', realm: 'stage', clientId: 'stage-admin', clientSecret: 'synthetic-secret', provisionedGroupId: 'synthetic-group-id', provisionedGroupPath: '/vmms-identities', fetchImpl });
  const operation = {
    operationId: 'be62e65f-5149-4ce5-a196-7c4d99ce22df',
    recipientEmail: 'person@workshop.test',
    displayName: 'Synthetic Person',
    expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  };
  const identity = await admin.ensureIdentity(operation);
  assert.deepEqual(identity, { kind: 'ready', userId: 'synthetic-user-id' });
  const create = calls.find((call) => call.init.method === 'POST' && call.url.endsWith('/users'));
  const createBody = JSON.parse(create.init.body);
  assert.equal(createBody.emailVerified, false);
  assert.deepEqual(createBody.requiredActions, ['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
  assert.deepEqual(createBody.groups, ['/vmms-identities']);
  assert.equal('realmRoles' in createBody, false);
  assert.equal('clientRoles' in createBody, false);

  await admin.sendEnrollmentEmail(identity.userId, operation.expiresAt);
  const emailCall = calls.find((call) => call.url.includes('/execute-actions-email'));
  const query = new URL(emailCall.url).searchParams;
  assert.ok(Number(query.get('lifespan')) <= 86_400 && Number(query.get('lifespan')) > 86_000);
  assert.deepEqual(JSON.parse(emailCall.init.body), ['VERIFY_EMAIL', 'UPDATE_PASSWORD']);
  assert.equal(new URL(emailCall.url).searchParams.has('redirect_uri'), false);
  await admin.removeFromProvisioningGroup(identity.userId);
  assert.ok(calls.some((call) => call.init.method === 'DELETE' && call.url.endsWith('/groups/synthetic-group-id')));
});

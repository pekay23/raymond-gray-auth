import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { acceptPendingInvitation, createInvitationSignupHooks, realmAccessAllowed } from './control-plane.mjs';
import { createManagedHandler } from './handler.mjs';

test('realm admin, invitation enrollment, and cross-realm isolation', { timeout: 60000 }, async () => {
  const db = new PGlite();
  const query = async (sql, params) => { const result = await db.query(sql, params); return { ...result, rowCount: result.rows.length || result.affectedRows || 0 }; };
  const pool = {
    query,
    connect: async () => ({ query, release() {} }),
  };
  try {
    await db.exec(await readFile(new URL('./migrations/000_better_auth_schema.sql', import.meta.url), 'utf8'));
    await db.exec('create role raymond_auth_managed_runtime');
    await db.exec('alter default privileges for role postgres grant all on tables to raymond_auth_managed_runtime');
    const controlPlaneMigration = await readFile(new URL('./migrations/002_identity_control_plane.sql', import.meta.url), 'utf8');
    await db.exec(controlPlaneMigration);
    await db.exec(controlPlaneMigration);
    await db.exec(await readFile(new URL('./migrations/006_central_identity_suspension.sql', import.meta.url), 'utf8'));
    const grants = await db.query(`select
      has_table_privilege('raymond_auth_managed_runtime','"managedRealm"','INSERT') as can_create_realms,
      has_table_privilege('raymond_auth_managed_runtime','"managedIdentityInvitation"','UPDATE') as can_manage_invitations,
      has_table_privilege('raymond_auth_managed_runtime','"managedIdentityAudit"','INSERT') as can_append_audit,
      has_table_privilege('raymond_auth_managed_runtime','"managedIdentityAudit"','UPDATE') as can_rewrite_audit,
      has_table_privilege('raymond_auth_managed_runtime','"managedIdentityAudit"','DELETE') as can_delete_audit`);
    assert.deepEqual(grants.rows[0], { can_create_realms: true, can_manage_invitations: true, can_append_audit: true, can_rewrite_audit: false, can_delete_audit: false });
    await db.query('insert into "user" (id,name,email,"emailVerified","twoFactorEnabled") values ($1,$2,$3,true,true)', ['owner', 'Owner', 'owner@example.test']);
    const session = { user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date(), token: 'synthetic-session' } };
    let currentSession = session;
    const revocationRequests = [];
    const auth = { api: { getSession: async () => currentSession }, $context: Promise.resolve({
      internalAdapter: { deleteUserSessions: async userId => { revocationRequests.push(userId); } },
    }) };
    const handler = createManagedHandler({ pool, auth, origin: 'https://auth.example.test', ownerEmail: 'owner@example.test' });
    const get = path => handler(new Request(`https://auth.example.test/api/auth/managed/admin${path}`));
    const post = (path, body, origin = 'https://auth.example.test') => handler(new Request(`https://auth.example.test/api/auth/managed/admin${path}`, { method: 'POST', headers: { origin, cookie: 'better-auth.session_token=synthetic', 'content-type': 'application/json' }, body: JSON.stringify(body) }));

    assert.deepEqual(await (await get('/eligibility')).json(), { eligible: true, canSuspend: true });
    currentSession = { ...session, session: { ...session.session, twoFactorVerifiedAt: new Date(0) } };
    assert.deepEqual(await (await get('/eligibility')).json(), { eligible: true, canSuspend: true });
    assert.equal((await get('/overview')).status, 403);
    currentSession = null;
    assert.deepEqual(await (await get('/eligibility')).json(), { eligible: false, canSuspend: false });
    currentSession = { ...session, user: { ...session.user, id: 'other', email: 'other@example.test' } };
    assert.deepEqual(await (await get('/eligibility')).json(), { eligible: false, canSuspend: false });
    assert.equal((await get('/realms')).status, 403);
    assert.equal((await post('/invitations', { email: 'other@example.test', realmIds: [] })).status, 403);
    currentSession = session;
    const deniedOrigin = await post('/realms', { slug: 'hostile', name: 'Hostile' }, 'https://attacker.example');
    assert.equal(deniedOrigin.status, 403);
    currentSession = null;
    assert.equal((await post('/realms', { slug: 'anonymous', name: 'Anonymous' })).status, 403);
    currentSession = { ...session, session: { ...session.session, twoFactorVerifiedAt: new Date(Date.now() - 2 * 60 * 60_000 - 20 * 60_000) } };
    assert.equal((await post('/realms', { slug: 'stale-mfa', name: 'Stale MFA' })).status, 403);
    currentSession = session;
    const first = await post('/realms', { slug: 'vmms', name: 'VMMS' });
    const second = await post('/realms', { slug: 'portal', name: 'Raymond Gray Portal' });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const vmms = await first.json();
    const portal = await second.json();
    assert.equal((await get('/realms')).status, 200);
    for (const [id, clientId] of [['client-vmms', 'vmms-web-prod'], ['client-portal', 'portal-web-prod']]) {
      await db.query('insert into "oauthClient" (id,"clientId","redirectUris") values ($1,$2,$3)', [id, clientId, JSON.stringify(['https://app.example.test/callback'])]);
    }
    const linkVmms = await post('/clients/link', { realmId: vmms.id, clientId: 'vmms-web-prod' });
    assert.equal(linkVmms.status, 200, JSON.stringify(await linkVmms.json()));
    const linkPortal = await post('/clients/link', { realmId: portal.id, clientId: 'portal-web-prod' });
    assert.equal(linkPortal.status, 200, JSON.stringify(await linkPortal.json()));
    assert.equal((await (await get('/clients')).json()).clients.length, 2);

    const invitationResponse = await post('/invitations', { email: 'tech@example.test', name: 'VMMS Technician', realmIds: [vmms.id] });
    assert.equal(invitationResponse.status, 201);
    const invitation = await invitationResponse.json();
    assert.equal(invitation.signInUrl, 'https://auth.example.test/sign-in');
    assert.equal((await (await get('/invitations')).json()).invitations.length, 1);
    for (const [type, id] of [['accounts', 'owner'], ['realms', vmms.id], ['applications', 'vmms-web-prod'], ['invitations', invitation.id]]) {
      const response = await get(`/record?type=${type}&id=${id}`);
      assert.equal(response.status, 200, `record ${type}`);
    }
    for (const path of ['/realms', '/clients', '/users', '/invitations']) {
      const firstPage = await (await get(`${path}?limit=1`)).json();
      if (firstPage.nextCursor) {
        assert.equal((await get(`${path}?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor)}`)).status, 200);
      }
    }
    assert.equal((await get('/audit?limit=1')).status, 200);
    const signupHooks = createInvitationSignupHooks({ pool });
    assert.equal((await post('/invitations', { email: 'tech@example.test', name: 'Duplicate', realmIds: [vmms.id] })).status, 409);
    assert.equal(await signupHooks.user.create.before({ email: 'stranger@example.test', emailVerified: true }), false);
    assert.equal(await signupHooks.user.create.before({ email: 'tech@example.test', emailVerified: false }), false);
    assert.equal((await signupHooks.user.create.before({ email: 'TECH@example.test', name: 'Google supplied name', emailVerified: true })).data.name, 'VMMS Technician');
    await db.query('insert into "managedIdentityInvitation" (id,email,name,"invitedBy","expiresAt") values ($1,$2,$3,$4,now()-interval \'1 minute\')', ['expired-invite', 'expired@example.test', 'Expired', 'owner']);
    assert.equal(await signupHooks.user.create.before({ email: 'expired@example.test', emailVerified: true }), false);
    assert.equal((await post('/invitations', { email: 'expired@example.test', name: 'Renewed invite', realmIds: [vmms.id] })).status, 201);
    assert.equal((await db.query('select status from "managedIdentityInvitation" where id=$1', ['expired-invite'])).rows[0].status, 'expired');
    await db.query('insert into "user" (id,name,email,"emailVerified","twoFactorEnabled") values ($1,$2,$3,true,false)', ['tech-user', 'Tech', 'tech@example.test']);
    await signupHooks.user.create.after({ id: 'tech-user', email: 'tech@example.test', emailVerified: true });
    assert.equal(await acceptPendingInvitation(pool, 'tech-user'), false);
    assert.equal(await acceptPendingInvitation(pool, 'tech-user'), false);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'vmms-web-prod', userId: 'tech-user' }), true);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'portal-web-prod', userId: 'tech-user' }), false);
    const oidcAuth = { api: { getSession: async () => ({ user: { id: 'tech-user' } }) }, handler: async () => new Response('authorized', { status: 200 }) };
    const oidcGate = createManagedHandler({ auth: oidcAuth, pool, origin: 'https://auth.example.test' });
    const authorize = clientId => oidcGate(new Request(`https://auth.example.test/api/auth/oauth2/authorize?client_id=${clientId}`));
    const continueOrConsent = path => oidcGate(new Request(`https://auth.example.test/api/auth/oauth2/${path}`, { method: 'POST', headers: { origin: 'https://auth.example.test', 'content-type': 'application/json' }, body: JSON.stringify({ postLogin: true, accept: true, oauth_query: 'client_id=portal-web-prod' }) }));
    assert.equal((await authorize('vmms-web-prod')).status, 200);
    assert.equal((await authorize('portal-web-prod')).status, 403);
    assert.equal((await continueOrConsent('continue')).status, 403);
    assert.equal((await continueOrConsent('consent')).status, 403);
    const accepted = await db.query('select status,"acceptedUserId" from "managedIdentityInvitation" where id=$1', [invitation.id]);
    assert.deepEqual(accepted.rows[0], { status: 'accepted', acceptedUserId: 'tech-user' });
    const audit = await db.query('select action,"actorId" from "managedIdentityAudit" where action=$1', ['invitation.accepted']);
    assert.deepEqual(audit.rows, [{ action: 'invitation.accepted', actorId: 'tech-user' }]);
    assert.equal((await (await get('/users?q=tech')).json()).users.length, 1);
    assert.equal((await get('/users/tech-user/subject')).status, 400);
    // Simulate an installation that applied the original version of migration 002.
    await db.exec('alter table "managedIdentityAudit" drop column purpose');
    assert.equal((await get('/users/tech-user/subject?purpose=VMMS%20identity%20verification')).status, 503);
    const auditMigration = await readFile(new URL('./migrations/003_audit_lookup_purpose.sql', import.meta.url), 'utf8');
    await db.exec(auditMigration);
    await db.exec(auditMigration);
    assert.equal((await db.query('select version from "managedIdentitySchemaMigration" where version=3')).rows.length, 1);
    const subject = await get('/users/tech-user/subject?purpose=VMMS%20identity%20verification');
    assert.equal(subject.status, 200);
    assert.deepEqual(await subject.json(), { subject: 'tech-user', issuer: 'https://auth.example.test/api/auth' });
    const subjectAudit = await db.query('select action,"targetType","targetId",purpose,"outcome" from "managedIdentityAudit" where action=$1', ['user.subject.read']);
    assert.deepEqual(subjectAudit.rows, [{ action: 'user.subject.read', targetType: 'user', targetId: 'tech-user', purpose: 'VMMS identity verification', outcome: 'success' }]);
    assert.equal((await get('/users/not-a-user/subject?purpose=VMMS%20identity%20verification')).status, 404);
    const sortedFirst = await (await get('/users?sort=name&direction=asc&limit=1')).json();
    assert.equal(sortedFirst.users[0].name, 'Owner');
    assert.ok(sortedFirst.nextCursor);
    const sortedSecond = await (await get(`/users?sort=name&direction=asc&limit=1&cursor=${encodeURIComponent(sortedFirst.nextCursor)}`)).json();
    assert.equal(sortedSecond.users[0].name, 'Tech');
    const reversed = await (await get('/users?sort=name&direction=desc&limit=1')).json();
    assert.equal(reversed.users[0].name, 'Tech');
    assert.equal((await get('/users?sort=bad&direction=asc')).status, 400);
    const sortedClients = await (await get('/clients?sort=clientId&direction=desc&limit=1')).json();
    assert.equal(sortedClients.clients[0].clientId, 'vmms-web-prod');
    assert.ok(sortedClients.nextCursor);
    const sortedInvitations = await (await get('/invitations?sort=email&direction=asc&limit=1')).json();
    assert.equal(sortedInvitations.invitations[0].email, 'expired@example.test');
    const auditPage = await (await get('/audit?sort=action&direction=asc&limit=1')).json();
    assert.equal(auditPage.events.length, 1);
    assert.ok(auditPage.events[0].purpose);
    assert.notEqual(auditPage.nextOffset, null);
    assert.equal((await get('/audit?sort=bad')).status, 400);

    // An existing employee/customer identity can gain a realm without a new user.
    assert.equal((await post('/memberships', { userId: 'tech-user', realmId: portal.id, action: 'grant' })).status, 200);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'portal-web-prod', userId: 'tech-user' }), true);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'vmms-web-prod', userId: 'tech-user' }), true);
    assert.equal((await db.query('select id from "user" where id=$1', ['tech-user'])).rows.length, 1);

    await db.query('insert into "oauthRefreshToken" (id,token,"clientId","userId","expiresAt","createdAt",scopes) values ($1,$2,$3,$4,now()+interval \'1 hour\',now(),$5)', ['refresh-vmms', 'refresh-token-vmms', 'vmms-web-prod', 'tech-user', JSON.stringify(['openid'])]);
    await db.query('insert into "oauthAccessToken" (id,token,"clientId","userId","expiresAt","createdAt",scopes) values ($1,$2,$3,$4,now()+interval \'1 hour\',now(),$5)', ['access-vmms', 'access-token-vmms', 'vmms-web-prod', 'tech-user', JSON.stringify(['openid'])]);
    assert.equal((await post('/memberships', { userId: 'tech-user', realmId: vmms.id, action: 'revoke' })).status, 200);
    assert.deepEqual(revocationRequests, ['tech-user']);
    const sessionAudit = await db.query('select action from "managedIdentityAudit" where "targetId"=$1 and purpose=$2 order by action', ['tech-user', 'realm_membership']);
    assert.deepEqual(sessionAudit.rows.map(row => row.action), ['user.sessions_revocation_requested', 'user.sessions_revoked']);
    assert.equal((await (await post('/memberships', { userId: 'tech-user', realmId: vmms.id, action: 'revoke' })).json()).changed, false);
    assert.equal(revocationRequests.length, 2);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'vmms-web-prod', userId: 'tech-user' }), false);
    assert.equal((await authorize('vmms-web-prod')).status, 403);
    const revoked = await db.query('select r.revoked as "refreshRevoked",a.revoked as "accessRevoked" from "oauthRefreshToken" r join "oauthAccessToken" a on a."clientId"=r."clientId" where r.id=$1', ['refresh-vmms']);
    assert.ok(revoked.rows[0].refreshRevoked && revoked.rows[0].accessRevoked);
    const other = await post('/memberships', { userId: 'tech-user', realmId: portal.id, action: 'grant' });
    assert.equal(other.status, 200);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'portal-web-prod', userId: 'tech-user' }), true);
    await db.query('insert into "oauthRefreshToken" (id,token,"clientId","userId","expiresAt","createdAt",scopes) values ($1,$2,$3,$4,now()+interval \'1 hour\',now(),$5)', ['refresh-portal', 'refresh-token-portal', 'portal-web-prod', 'tech-user', JSON.stringify(['openid'])]);
    assert.equal((await post('/clients/status', { clientId: 'portal-web-prod', disabled: true })).status, 200);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'portal-web-prod', userId: 'tech-user' }), false);
    const disabledRefresh = await db.query('select revoked from "oauthRefreshToken" where id=$1', ['refresh-portal']);
    assert.ok(disabledRefresh.rows[0].revoked);
    assert.equal((await post('/clients/status', { clientId: 'portal-web-prod', disabled: false })).status, 200);
    assert.equal((await post('/realms/status', { realmId: portal.id, status: 'suspended' })).status, 200);
    assert.equal(await realmAccessAllowed({ pool, clientId: 'portal-web-prod', userId: 'tech-user' }), false);
  } finally {
    await db.close();
  }
});

test('managed OAuth client creation dispatches through Better Auth server API after MFA', async () => {
  const session = {
    user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true },
    session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date(), token: 'synthetic-session' },
  };
  let registration;
  const auth = { api: {
    getSession: async () => session,
    adminCreateOAuthClient: async input => {
      registration = input;
      return Response.json({ client_id: 'synthetic-client', client_secret: 'one-time-secret' }, { status: 201 });
    },
  }, handler: async () => new Response(null, { status: 599 }) };
  const handler = createManagedHandler({ pool: { query: async () => ({ rowCount: 0 }) }, auth, origin: 'https://auth.example.test', ownerEmail: 'owner@example.test' });
  const body = { client_name: 'VMMS test', redirect_uris: ['https://vmms.example.test/callback'], application_type: 'web', token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email', require_pkce: true, enable_end_session: true, skip_consent: false };
  const response = await handler(new Request('https://auth.example.test/api/auth/admin/oauth2/create-client', { method: 'POST', headers: { origin: 'https://auth.example.test', cookie: 'session=synthetic', 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  assert.equal(response.status, 201);
  assert.equal((await response.json()).client_id, 'synthetic-client');
  assert.deepEqual(registration.body, body);
  assert.equal(registration.headers.get('cookie'), 'session=synthetic');
});

test('OAuth client registration requires fresh MFA and exact HTTPS redirects', async () => {
  const origin = 'https://auth.example.test';
  let current = { user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() } };
  const auth = { api: { getSession: async () => current, adminCreateOAuthClient: async () => new Response('{}', { status: 201 }) }, handler: async () => new Response('{}', { status: 404 }) };
  const pool = { query: async () => ({ rows: [], rowCount: 0 }), connect: async () => { throw new Error('unused'); } };
  const handler = createManagedHandler({ auth, pool, origin, ownerEmail: 'owner@example.test' });
  const send = (redirect, backchannel, overrides = {}) => handler(new Request(`${origin}/api/auth/admin/oauth2/create-client`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect], application_type: 'web', token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email', require_pkce: true, skip_consent: false, enable_end_session: true, ...(backchannel ? { backchannel_logout_uri: backchannel, backchannel_logout_session_required: true } : {}), ...overrides }) }));
  assert.equal((await send('https://vmms.example.test/callback', 'https://vmms.example.test/api/logout')).status, 201);
  assert.equal((await send('https://*.example.test/callback')).status, 400);
  assert.equal((await send('https://vmms.example.test/callback', 'https://*.example.test/logout')).status, 400);
  assert.equal((await send('https://vmms.example.test/callback', undefined, { require_pkce: false })).status, 400);
  current = { ...current, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date(Date.now() - 2 * 60 * 60_000 - 20 * 60_000) } };
  assert.equal((await send('https://vmms.example.test/callback')).status, 403);
});

test('loopback HTTP OAuth redirects are limited to the local evaluation issuer', async () => {
  const session = { user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() } };
  const auth = { api: { getSession: async () => session, adminCreateOAuthClient: async () => new Response('{}', { status: 201 }) }, handler: async () => new Response('{}', { status: 404 }) };
  const pool = { query: async () => ({ rows: [], rowCount: 0 }) };
  const local = createManagedHandler({ auth, pool, origin: 'http://localhost:4300', includeEvaluationRoutes: true, ownerEmail: 'owner@example.test' });
  const preview = createManagedHandler({ auth, pool, origin: 'https://auth.example.test', includeEvaluationRoutes: true, ownerEmail: 'owner@example.test' });
  const body = (redirect, applicationType = 'native') => JSON.stringify({ redirect_uris: [redirect], application_type: applicationType, token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email', require_pkce: true, skip_consent: false, enable_end_session: true });
  const request = (handler, origin, redirect, applicationType = 'native') => handler(new Request(`${origin}/api/auth/admin/oauth2/create-client`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: body(redirect, applicationType) }));
  assert.equal((await request(local, 'http://localhost:4300', 'http://127.0.0.1:4100/api/v1/auth/oidc/callback')).status, 201);
  assert.equal((await request(local, 'http://localhost:4300', 'http://external.example.test/callback')).status, 400);
  assert.equal((await request(preview, 'https://auth.example.test', 'http://127.0.0.1:4100/api/v1/auth/oidc/callback')).status, 400);
  assert.equal((await request(local, 'http://localhost:4300', 'http://127.0.0.1:4100/api/v1/auth/oidc/callback', 'web')).status, 400);
});

test('client creation records intent and completion without storing the secret', async () => {
  const origin = 'https://auth.example.test';
  const session = { user: { id: 'owner', email: 'owner@example.test', emailVerified: true, twoFactorEnabled: true }, session: { twoFactorVerified: true, twoFactorVerifiedAt: new Date() } };
  const body = { client_name: 'Synthetic app', redirect_uris: ['https://app.example.test/callback'], application_type: 'web', token_endpoint_auth_method: 'client_secret_basic', grant_types: ['authorization_code'], response_types: ['code'], scope: 'openid profile email', require_pkce: true, enable_end_session: true, skip_consent: false };
  const invoke = async failure => {
    const records = [];
    let creates = 0;
    const pool = { query: async (_sql, values) => {
      records.push(values);
      if ((failure === 'intent' && records.length === 1) || (failure === 'completion' && records.length === 2)) throw new Error('synthetic audit failure');
      return { rowCount: 1 };
    } };
    const auth = { api: { getSession: async () => session, adminCreateOAuthClient: async () => {
      creates++;
      return Response.json({ client_id: 'synthetic-client', client_secret: 'synthetic-secret' }, { status: 201 });
    } } };
    const handler = createManagedHandler({ pool, auth, origin, ownerEmail: 'owner@example.test' });
    const response = await handler(new Request(`${origin}/api/auth/admin/oauth2/create-client`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
    return { response, records, creates };
  };
  const denied = await invoke('intent');
  assert.equal(denied.response.status, 503);
  assert.equal(denied.creates, 0);
  const success = await invoke();
  assert.equal(success.response.status, 201);
  assert.deepEqual(success.records.map(record => record[2]), ['client.creation_requested', 'client.created']);
  assert.equal(success.records[1][4], 'synthetic-client');
  assert.equal(JSON.stringify(success.records).includes('synthetic-secret'), false);
  const pending = await invoke('completion');
  assert.equal(pending.response.headers.get('x-auth-audit-pending'), 'true');
  assert.equal((await pending.response.json()).client_secret, 'synthetic-secret');
});

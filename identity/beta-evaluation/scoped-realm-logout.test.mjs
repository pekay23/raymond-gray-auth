import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { PGLiteSocketServer } from '@electric-sql/pglite-socket';
import { signJWT } from 'better-auth/plugins';
import { createLocalJWKSet, jwtVerify } from 'jose';
import { createEvaluationAuth } from './auth.mjs';
import { createManagedHandler } from './handler.mjs';
import { acceptPendingInvitation } from './control-plane.mjs';
import { createScopedRealmLogout, scopedRealmConfig } from './scoped-realm-logout.mjs';

test('scoped revoke is durable, signed, retried, versioned and preserves shared sessions', { timeout: 120000 }, async () => {
  const db = new PGlite();
  const socket = new PGLiteSocketServer({ db, host: '127.0.0.1', port: 55474 });
  let service, started = false;
  const query = async (sql, params) => {
    const result = await db.query(sql, params);
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 };
  };
  const pool = { query, connect: async () => ({ query, release() {} }) };
  const config = scopedRealmConfig({ realmId: 'realm-vmms', clientId: 'client-vmms', serviceClientId: 'svc-vmms',
    backchannelUri: 'https://vmms.example.test/api/v1/auth/oidc/backchannel-logout' }, 'https://auth.example.test');
  let deliveries = 0, received, fail = true;
  try {
    await db.exec('create role raymond_auth_managed_runtime');
    for (const file of ['000_better_auth_schema.sql','001_auth_step_up_attempts.sql','002_identity_control_plane.sql',
      '003_audit_lookup_purpose.sql','004_client_operations.sql','005_oauth_provider_fields.sql',
      '006_central_identity_suspension.sql','007_durable_auth_rate_limit.sql','008_scoped_realm_logout.sql']) {
      await db.exec(await readFile(new URL(`./migrations/${file}`, import.meta.url), 'utf8'));
    }
    await socket.start(); started = true;
    service = createEvaluationAuth({ IDENTITY_EVALUATION_DATABASE_URL: 'postgresql://synthetic:synthetic@127.0.0.1:55474/identity_evaluation' }, { includeOAuth: true, requireMfa: true, scopedRealm: config });
    const context = await service.auth.$context;
    await query(`insert into "user"(id,name,email,"emailVerified",banned,"twoFactorEnabled") values
      ('admin','Admin','admin@example.test',true,false,true),('target','Target','target@example.test',true,false,true)`);
    await query('insert into "managedRealm"(id,slug,name,status,"createdBy") values (\'realm-vmms\',\'vmms\',\'VMMS\',\'active\',\'admin\'),(\'realm-other\',\'other\',\'Other\',\'active\',\'admin\')');
    await query(`insert into "oauthClient"(id,"clientId","subjectType",disabled,"redirectUris","backchannelLogoutUri","backchannelLogoutSessionRequired",
      "tokenEndpointAuthMethod","grantTypes","clientCredentialsScopes") values
      ('c1','client-vmms','public',false,'[]',$1,false,'none','["authorization_code"]','[]'),
      ('c2','client-other','public',false,'[]',null,false,'none','["authorization_code"]','[]'),
      ('c3','svc-vmms','public',false,'[]',null,false,'client_secret_post','["client_credentials"]','["realm.membership.read"]')`, [config.backchannelUri]);
    await query(`insert into "managedRealmClient"("realmId","clientId","createdBy") values
      ('realm-vmms','client-vmms','admin'),('realm-other','client-other','admin')`);
    await query(`insert into "managedRealmMembership"("realmId","userId","createdBy") values
      ('realm-vmms','target','admin'),('realm-other','target','admin')`);
    await query(`insert into session(id,token,"userId","expiresAt","twoFactorVerified","updatedAt") values
      ('s1','synthetic-shared-session','target',now()+interval '1 hour',true,now())`);
    const jwks = await (await service.auth.handler(new Request(`${service.origin}/api/auth/jwks`))).json();
    const keys = createLocalJWKSet(jwks);
    let fresh = true, clientUpdate;
    const auth = { $context: service.auth.$context,
      handler: () => service.auth.handler(new Request(`${service.origin}/api/auth/jwks`)),
      api: { adminUpdateOAuthClient: async ({ body }) => { clientUpdate = body; }, getSession: async () => ({ user: { id: 'admin', email: 'admin@example.test', emailVerified: true, twoFactorEnabled: true },
        session: { twoFactorVerified: true, twoFactorVerifiedAt: fresh ? new Date() : new Date(0) } }) } };
    const scoped = createScopedRealmLogout({ pool, auth, config, fetcher: async (url, options) => {
      assert.equal(url, config.backchannelUri);
      deliveries++;
      const token = options.body.get('logout_token');
      const verified = await jwtVerify(token, keys, { issuer: config.issuer, audience: config.clientId, typ: 'logout+jwt', algorithms: ['EdDSA','RS256'] });
      received = verified.payload;
      return new Response(null, { status: fail ? 503 : 204 });
    } });
    const secret = 'synthetic-only-scoped-reader';
    await query('update "oauthClient" set "clientSecret"=$1,"applicationType"=\'web\' where "clientId"=\'svc-vmms\'',
      [createHash('sha256').update(secret).digest('base64url')]);
    await query(`insert into "oauthResource"(id,identifier,name,"accessTokenTtl","accessTokenFormat","allowedScopes",disabled)
      values('resource', $1,'Synthetic',300,'jwt','["realm.membership.read"]',false)
      on conflict(identifier) do update set "accessTokenTtl"=300,"accessTokenFormat"='jwt',"allowedScopes"=excluded."allowedScopes",disabled=false`, [config.audience]);
    await query(`insert into "oauthClientResource"(id,"clientId","resourceId","createdAt")
      values('link','svc-vmms',$1,now())`, [config.audience]);
    const tokenResponse = await service.auth.handler(new Request(`${service.origin}/api/auth/oauth2/token`, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type:'client_credentials', client_id:'svc-vmms', client_secret:secret,
        scope:'realm.membership.read', resource:config.audience }),
    }));
    assert.equal(tokenResponse.status, 200);
    const { access_token } = await tokenResponse.json();
    const localScoped = createScopedRealmLogout({ pool, auth, config: { ...config, issuer: `${service.origin}/api/auth` } });
    const verified = await localScoped.checkRequest(new Request(config.audience, { method:'POST',
      headers: { authorization:`Bearer ${access_token}`, 'content-type':'application/json' }, body:'{"subject":"target"}' }));
    assert.equal(verified.status, 200);
    const handler = createManagedHandler({ auth, pool, origin: 'https://auth.example.test', ownerEmail: 'admin@example.test', scopedRealmLogout: scoped });
    const membership = action => handler(new Request('https://auth.example.test/api/auth/managed/admin/memberships', {
      method: 'POST', headers: { origin: 'https://auth.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ realmId: 'realm-vmms', userId: 'target', action }),
    }));
    const updateClient = backchannel => handler(new Request('https://auth.example.test/api/auth/managed/admin/clients/update', {
      method: 'POST', headers: { origin: 'https://auth.example.test', 'content-type': 'application/json' },
      body: JSON.stringify({ clientId: config.clientId, name: 'VMMS', redirectUris: ['https://vmms.example.test/callback'], logoutUris: [], backchannel }),
    }));
    assert.equal((await updateClient('https://wrong.example.test/logout')).status, 400);
    assert.equal((await updateClient(config.backchannelUri)).status, 200);
    assert.equal(clientUpdate.update.backchannel_logout_session_required, false);
    fresh = false;
    assert.equal((await membership('revoke')).status, 403);
    fresh = true;
    await query('update "oauthClient" set "backchannelLogoutUri"=$1 where "clientId"=$2', ['https://wrong.example.test/logout', 'client-vmms']);
    assert.equal((await membership('revoke')).status, 500);
    assert.equal((await scoped.check('target').catch(() => null)), null);
    await query('update "oauthClient" set "backchannelLogoutUri"=$1 where "clientId"=$2', [config.backchannelUri, 'client-vmms']);
    assert.equal((await membership('revoke')).status, 200);
    assert.equal((await scoped.check('target')).status, 'suspended');
    assert.equal((await scoped.check('target')).version, 2);
    assert.equal((await query('select count(*)::int as n from session')).rows[0].n, 1);
    await scoped.drain();
    assert.equal(deliveries, 1);
    assert.equal(received.rg_membership_version, 2);
    assert.equal(received.rg_membership_status, 'suspended');
    assert.equal(received.sub, 'target');
    assert.equal(received.sid, undefined);
    assert.ok(received.events['http://schemas.openid.net/event/backchannel-logout']);
    const eventId = received.jti, cutoff = received.rg_revoked_at;
    assert.equal((await query('select status from "managedRealmLogoutOutbox"')).rows[0].status, 'pending');
    fail = false;
    await query('update "managedRealmLogoutOutbox" set "nextAttemptAt"=now()');
    await scoped.drain();
    assert.equal(deliveries, 2);
    assert.equal(received.jti, eventId);
    assert.equal(received.rg_revoked_at, cutoff);
    assert.equal((await query('select status from "managedRealmLogoutOutbox"')).rows[0].status, 'delivered');
    assert.equal((await membership('grant')).status, 200);
    const active = await scoped.check('target');
    assert.equal(active.status, 'active'); assert.equal(active.version, 3); assert.equal(active.revoked_at, cutoff);
    assert.equal((await query('select count(*)::int as n from session')).rows[0].n, 1);
    assert.equal((await query('select status from "managedRealmMembership" where "realmId"=\'realm-other\'')).rows[0].status, 'active');
    const now = Math.floor(Date.now()/1000);
    const token = async overrides => signJWT({ context }, { header: { typ: 'at+jwt' }, payload: {
      iss: config.issuer, aud: config.audience, sub: config.serviceClientId, client_id: config.serviceClientId,
      scope: 'realm.membership.read', iat: now, exp: now+120, ...overrides,
    } });
    const check = bearer => scoped.checkRequest(new Request(config.audience, { method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' }, body: '{"subject":"target"}' }));
    const response = await check(await token({}));
    assert.equal(response.status, 200); assert.equal((await response.json()).version, 3);
    const expired = createScopedRealmLogout({ pool, auth, config: { ...config, expiresAt: now - 1 } });
    const expiredRead = await expired.checkRequest(new Request(config.audience, { method: 'POST',
      headers: { authorization: `Bearer ${await token({})}`, 'content-type': 'application/json' }, body: '{"subject":"target"}' }));
    assert.equal(expiredRead.status, 403);
    assert.equal((await expired.check('target')).status, 'active');
    assert.equal((await check(await token({ aud: 'https://wrong.example.test' }))).status, 403);
    assert.equal((await check(await token({ scope: 'other' }))).status, 403);
    assert.equal((await check(await token({ sub: 'other' }))).status, 403);
    assert.equal((await membership('revoke')).status, 200);
    assert.equal((await membership('grant')).status, 200);
    await scoped.drain();
    assert.equal(deliveries, 2);
    assert.equal((await query('select count(*)::int as n from "managedRealmLogoutOutbox" where status=\'superseded\'')).rows[0].n, 1);
    const adminPost = (path, body) => handler(new Request(`https://auth.example.test/api/auth/managed/admin/${path}`, {
      method: 'POST', headers: { origin: 'https://auth.example.test', 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    assert.equal((await adminPost('realms/status', { realmId: config.realmId, status: 'suspended' })).status, 200);
    assert.equal((await adminPost('realms/status', { realmId: config.realmId, status: 'active' })).status, 200);
    assert.equal((await scoped.check('target')).status, 'suspended');
    assert.equal((await membership('grant')).status, 200);
    assert.equal((await adminPost('clients/status', { clientId: config.clientId, disabled: true })).status, 200);
    await scoped.drain();
    assert.equal((await adminPost('clients/status', { clientId: config.clientId, disabled: false })).status, 200);
    assert.equal((await scoped.check('target')).status, 'suspended');
    await query(`insert into "managedIdentityInvitation"(id,email,name,"invitedBy","expiresAt")
      values('old-invite','target@example.test','Target','admin',now()+interval '1 hour')`);
    await query('insert into "managedInvitationRealm"("invitationId","realmId") values(\'old-invite\',\'realm-vmms\')');
    assert.equal(await acceptPendingInvitation(pool, 'target'), false);
    assert.equal((await scoped.check('target')).status, 'suspended');
    assert.equal((await query('select count(*)::int as n from session')).rows[0].n, 1);
  } finally {
    if (service) await service.close();
    if (started) await socket.stop();
    await db.close();
  }
});

test('scoped logout configuration rejects unsafe or ambiguous endpoints', () => {
  const config = { realmId: 'realm', clientId: 'client', serviceClientId: 'service', backchannelUri: 'https://vmms.example.test/logout' };
  assert.equal(scopedRealmConfig(null, 'https://auth.example.test'), null);
  for (const uri of ['http://vmms.example.test/logout', 'https://127.0.0.1/logout', 'https://user:pass@vmms.example.test/logout',
    'https://vmms.example.test/*', 'https://vmms.example.test/logout#fragment']) {
    assert.throws(() => scopedRealmConfig({ ...config, backchannelUri: uri }, 'https://auth.example.test'));
  }
  assert.throws(() => scopedRealmConfig({ ...config, serviceClientId: 'client' }, 'https://auth.example.test'));
});

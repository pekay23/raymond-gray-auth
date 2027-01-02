// Opt-in, client-scoped OIDC Back-Channel Logout. The OP session is never deleted.
import { randomUUID } from 'node:crypto';
import { signJWT } from 'better-auth/plugins';
import { createLocalJWKSet, jwtVerify } from 'jose';

const eventType = 'http://schemas.openid.net/event/backchannel-logout';
const checkPath = '/internal/v1/realm-memberships/check';
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,255}$/.test(value);
function httpsEndpoint(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !u.hash && !value.includes('*') &&
      !/^(localhost|127\.|0\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|\[)/i.test(u.hostname) &&
      u.href === value;
  } catch { return false; }
}
export function scopedRealmConfig(value, origin) {
  if (!value) return null;
  const config = typeof value === 'string' ? JSON.parse(value) : value;
  if (!config || !['realmId','clientId','serviceClientId'].every(k => safeId(config[k])) ||
      config.clientId === config.serviceClientId || !httpsEndpoint(config.backchannelUri) ||
      (config.expiresAt !== undefined && !Number.isSafeInteger(config.expiresAt)) ||
      new URL(origin).protocol !== 'https:' || new URL(origin).origin !== origin) throw Error('Invalid scoped realm configuration');
  return Object.freeze({ ...config, origin, issuer: `${origin}/api/auth`, audience: `${origin}${checkPath}` });
}
export function createScopedRealmLogout({ pool, auth, config, fetcher = fetch }) {
  if (!config) return null;
  async function verifyRegistration(db, { allowDisabled = false } = {}) {
    const { rows } = await db.query(`select c."subjectType",c.disabled,c."backchannelLogoutUri",c."backchannelLogoutSessionRequired"
      from "managedRealmClient" r join "oauthClient" c on c."clientId"=r."clientId"
      where r."realmId"=$1 and c."clientId"=$2`, [config.realmId, config.clientId]);
    const linked = await db.query('select count(*)::int as n from "managedRealmClient" where "realmId"=$1', [config.realmId]);
    if (linked.rows[0]?.n !== 1 || rows.length !== 1 || rows[0].subjectType !== 'public' || (!allowDisabled && rows[0].disabled) ||
        rows[0].backchannelLogoutUri !== config.backchannelUri || rows[0].backchannelLogoutSessionRequired === true) {
      throw Error('Scoped logout registration mismatch');
    }
    return { disabled: Boolean(rows[0].disabled) };
  }
  async function enqueue(db, { userId, actorId }) {
    await verifyRegistration(db, { allowDisabled: true });
    const { rows: [membership] } = await db.query(`select version,"revokedAt" from "managedRealmMembership"
      where "realmId"=$1 and "userId"=$2 and status='suspended'`, [config.realmId, userId]);
    if (!membership?.revokedAt || !Number.isSafeInteger(membership.version)) throw Error('Membership version unavailable');
    const id = randomUUID();
    await db.query(`insert into "managedRealmLogoutOutbox"(id,"realmId","userId","clientId",version,"revokedAt","actorId")
      values($1,$2,$3,$4,$5,$6,$7) on conflict ("realmId","userId","clientId",version) do nothing`,
    [id, config.realmId, userId, config.clientId, membership.version, membership.revokedAt, actorId]);
  }
  async function suspendMembers(db, actorId, userId = null) {
    await db.query('select id from "managedRealm" where id=$1 for update', [config.realmId]);
    await verifyRegistration(db, { allowDisabled: true });
    const { rows } = await db.query(`update "managedRealmMembership" set status='suspended',"updatedAt"=now()
      where "realmId"=$1 and status='active' and ($2::text is null or "userId"=$2) returning "userId"`, [config.realmId, userId]);
    for (const row of rows) {
      await enqueue(db, { userId: row.userId, actorId });
      await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
        values($1,$2,'membership.revoke','realm',$3,'realm_membership','success')`,
      [randomUUID(), actorId, `${config.realmId}:${row.userId}`]);
    }
    return rows.length;
  }
  async function check(subject) {
    if (!safeId(subject)) throw Error('Invalid subject');
    const registration = await verifyRegistration(pool, { allowDisabled: true });
    const { rows: [row] } = await pool.query(`select m.status,m.version,m."revokedAt",r.status as "realmStatus",u.banned
      from "managedRealmMembership" m join "managedRealm" r on r.id=m."realmId"
      join "user" u on u.id=m."userId" where m."realmId"=$1 and m."userId"=$2`, [config.realmId, subject]);
    const status = !row ? 'absent' : row.status === 'active' && row.realmStatus === 'active' && !row.banned && !registration.disabled ? 'active' : 'suspended';
    return { issuer: config.issuer, client_id: config.clientId, realm_id: config.realmId, subject, status,
      version: row?.version ?? 0, revoked_at: row?.revokedAt ? Math.floor(new Date(row.revokedAt).getTime()/1000) : null };
  }
  async function checkRequest(request) {
    if (request.method !== 'POST' || request.headers.has('cookie')) return new Response(null, { status: 401 });
    if (Number.isSafeInteger(config.expiresAt) && config.expiresAt <= Math.floor(Date.now()/1000)) {
      return new Response(null, { status: 403 });
    }
    try {
      const header = request.headers.get('authorization') || '';
      if (!header.startsWith('Bearer ') || header.length > 16384) throw Error();
      const keys = await auth.handler(new Request(`${config.issuer}/jwks`));
      if (!keys.ok) throw Error();
      const { payload } = await jwtVerify(header.slice(7), createLocalJWKSet(await keys.json()), {
        issuer: config.issuer, audience: config.audience, algorithms: ['EdDSA','RS256'], typ: 'at+jwt',
        requiredClaims: ['sub','iat','exp','client_id','scope'],
      });
      if (payload.aud !== config.audience || payload.sub !== config.serviceClientId ||
          payload.client_id !== config.serviceClientId || payload.scope !== 'realm.membership.read' ||
          !Number.isFinite(payload.iat) || !Number.isFinite(payload.exp) || payload.iat > Date.now()/1000+5 ||
          payload.exp <= payload.iat || payload.exp-payload.iat > 300) throw Error();
      const { rows } = await pool.query(`select "grantTypes","clientCredentialsScopes","tokenEndpointAuthMethod",disabled
        from "oauthClient" where "clientId"=$1`, [config.serviceClientId]);
      const client = rows[0];
      if (!client || client.disabled || client.tokenEndpointAuthMethod !== 'client_secret_post' ||
          JSON.stringify(client.grantTypes) !== '["client_credentials"]' ||
          JSON.stringify(client.clientCredentialsScopes) !== '["realm.membership.read"]') throw Error();
      const body = await request.json();
      if (!body || Object.keys(body).length !== 1 || !safeId(body.subject)) throw Error();
      return Response.json(await check(body.subject), { headers: { 'cache-control': 'no-store' } });
    } catch { return new Response(null, { status: 403 }); }
  }
  async function drain() {
    const leaseId = randomUUID();
    const { rows } = await pool.query(`update "managedRealmLogoutOutbox" set "leaseId"=$1,
      "leaseUntil"=now()+interval '60 seconds',attempts=attempts+1
      where id in (select id from "managedRealmLogoutOutbox" where status='pending' and "nextAttemptAt"<=now()
        and ("leaseUntil" is null or "leaseUntil"<now()) and "realmId"=$2 and "clientId"=$3
        order by "nextAttemptAt" for update skip locked limit 20) returning *`, [leaseId, config.realmId, config.clientId]);
    for (const event of rows) {
      let outcome = 'retry';
      try {
        const state = await check(event.userId);
        if (state.status !== 'suspended' || state.version !== event.version) outcome = 'superseded';
        else {
          await verifyRegistration(pool, { allowDisabled: true });
          const context = await auth.$context;
          const iat = Math.floor(Date.now()/1000);
          const token = await signJWT({ context }, { header: { typ: 'logout+jwt' }, payload: {
            iss: config.issuer, aud: config.clientId, sub: event.userId, iat, exp: iat+120, jti: event.id,
            events: { [eventType]: {} }, rg_realm_id: config.realmId, rg_membership_version: event.version,
            rg_revoked_at: Math.floor(new Date(event.revokedAt).getTime()/1000), rg_membership_status: 'suspended',
          } });
          const response = await fetcher(config.backchannelUri, { method: 'POST', redirect: 'error',
            signal: AbortSignal.timeout(10000), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: new URLSearchParams({ logout_token: token }) });
          if (response.status === 200 || response.status === 204) outcome = 'delivered';
        }
      } catch { /* A failed delivery remains durable for retry. */ }
      const db = await pool.connect();
      try {
        await db.query('begin');
        const updated = outcome === 'retry'
          ? await db.query(`update "managedRealmLogoutOutbox" set "leaseId"=null,"leaseUntil"=null,"lastError"='delivery_failed',
              "nextAttemptAt"=now()+($3 * interval '1 second') where id=$1 and "leaseId"=$2`,
          [event.id, leaseId, Math.min(3600, 15 * 2**Math.min(event.attempts-1, 8))])
          : await db.query(`update "managedRealmLogoutOutbox" set status=$3,"leaseId"=null,"leaseUntil"=null,
              "lastError"=null,"completedAt"=now() where id=$1 and "leaseId"=$2`, [event.id, leaseId, outcome]);
        if (updated.rowCount) await db.query(`insert into "managedIdentityAudit"(id,"actorId",action,"targetType","targetId",purpose,outcome)
          values($1,$2,$3,'realm_logout',$4,'realm_membership',$5)`,
        [randomUUID(), event.actorId, `realm_logout.${outcome}`, event.id, outcome === 'retry' ? 'denied' : 'success']);
        await db.query('commit');
      } catch { await db.query('rollback').catch(() => {}); throw Error('Logout outbox update failed'); }
      finally { db.release(); }
    }
    return rows.length;
  }
  return { config, verifyRegistration, enqueue, suspendMembers, check, checkRequest, drain };
}

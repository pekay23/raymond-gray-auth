import { readAdminRecords } from './admin-read-model.mjs';
import { sortedAdminPage } from './admin-list-sorting.mjs';
import { randomUUID } from 'node:crypto';
import { APIError, createAuthEndpoint, sensitiveSessionMiddleware } from 'better-auth/api';
import { z } from 'zod';
import { hasFreshMfa } from './mfa-assurance.mjs';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

function parseLimit(limitParam) {
  const limit = parseInt(limitParam, 10);
  if (isNaN(limit) || limit < 1) return DEFAULT_LIMIT;
  return Math.min(limit, MAX_LIMIT);
}

function parseCursor(cursorParam) {
  return cursorParam || null;
}

export function createControlPlane({ pool, auth, origin, ownerEmail, scopedRealmLogout, revokeUserSessions = async () => {}, resendApiKey = process.env.RESEND_API_KEY, emailFrom = process.env.EMAIL_FROM }) {
  const owner = String(ownerEmail || '').trim().toLowerCase();

  async function sendInvitationEmail({ email, name, realmNames }) {
    if (!resendApiKey || !emailFrom) return { sent: false, reason: 'email_not_configured' };
    const signInUrl = `${origin}/sign-in`;
    const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' })[character]);
    const realmList = realmNames.map(escapeHtml).join(', ');
    let response;
    try { response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${resendApiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: emailFrom,
        to: [email],
        subject: 'You have access to Raymond Gray services',
        text: `Hello ${name},\n\nYou have been invited to: ${realmNames.join(', ')}.\n\nSign in with Google using ${email} to activate your access: ${signInUrl}\n\nAfter sign-in, your account and selected realm access will be activated automatically.`,
        html: `<p>Hello ${escapeHtml(name)},</p><p>You have been invited to: ${realmList}.</p><p>Sign in with Google using <strong>${escapeHtml(email)}</strong> to activate your access:</p><p><a href="${escapeHtml(signInUrl)}">Sign in to Raymond Gray</a></p><p>After sign-in, your account and selected realm access will be activated automatically.</p>`,
      }),
    }); } catch { return { sent: false, reason: 'provider_unavailable' }; }
    if (!response.ok) return { sent: false, reason: 'provider_rejected' };
    return { sent: true };
  }

  async function isAdministrator(user) {
    if (!user?.emailVerified || !user.id || !user.email) return false;
    if (user.email.toLowerCase() === owner) return true;
    const result = await pool.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [user.id]);
    return result.rowCount > 0;
  }

  async function administrator(request) {
    const current = await auth.api.getSession({ headers: request.headers });
    if (!hasFreshMfa(current?.session, current?.user) || !await isAdministrator(current?.user)) return null;
    return current;
  }

  async function transaction(work) {
    const client = await pool.connect();
    try { await client.query('begin'); const value = await work(client); await client.query('commit'); return value; }
    catch (error) { await client.query('rollback'); throw error; }
    finally { client.release(); }
  }
  async function log(db, actorId, action, targetType, targetId, purpose = 'administration') {
    await db.query('insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",purpose,outcome) values ($1,$2,$3,$4,$5,$6,$7)', [randomUUID(), actorId, action, targetType, targetId, purpose, 'success']);
  }

  async function startClientOperation(actorId, clientId, action) {
    const id = randomUUID();
    const result = await pool.query(`insert into "managedClientOperation" (id,"clientId","actorId",action,status)
      values ($1,$2,$3,$4,'pending') on conflict do nothing returning id`, [id, clientId, actorId, action]);
    return result.rowCount ? id : null;
  }

  async function completeClientOperation(id, actorId, action, clientId) {
    await transaction(async db => {
      await log(db, actorId, action, 'client', clientId);
      await db.query('update "managedClientOperation" set status=$2,"resolvedAt"=now() where id=$1 and status=$3', [id, 'completed', 'pending']);
    });
  }

  return async request => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/auth/managed/admin/')) return null;
    if (url.pathname === '/api/auth/managed/admin/revoke-user-sessions') return null;
    if (request.method !== 'GET' && request.headers.get('origin') !== origin) return json({ error: 'forbidden' }, 403);
    // Navigation eligibility discloses only the signed-in user's own status.
    // Every administration operation still requires fresh MFA.
    if (url.pathname === '/api/auth/managed/admin/eligibility' && request.method === 'GET') {
      const current = await auth.api.getSession({ headers: request.headers });
      return json({ eligible: await isAdministrator(current?.user), canSuspend: Boolean(owner && current?.user?.emailVerified && current.user.email.toLowerCase() === owner) });
    }
    const actor = await administrator(request);
    if (!actor) return json({ error: 'administrator MFA required' }, 403);
    const path = url.pathname.slice('/api/auth/managed/admin'.length);
    try {
      if (request.method === 'GET' && path === '/recovery') {
        const result = await pool.query(`select r.id,r."userId",u.email,r."caseReference",r."expiresAt",r."requestedBy"
          from "managedFactorRecovery" r join "user" u on u.id=r."userId"
          where r.status='pending' and r."expiresAt">now() order by r."createdAt" desc limit 100`);
        return json({ requests: result.rows });
      }
      if (request.method === 'POST' && path === '/recovery/request') {
        if (!owner || actor.user.email.toLowerCase() !== owner) return json({ error: 'Identity owner required.' }, 403);
        const body = await request.json().catch(() => null);
        if (!body || typeof body.userId !== 'string' || !body.userId || body.userId.length > 255 ||
            typeof body.caseReference !== 'string' || !/^CASE-[A-Z0-9-]{4,64}$/.test(body.caseReference) ||
            body.identityVerified !== true) return json({ error: 'A verified case reference is required.' }, 400);
        if (body.userId === actor.user.id) return json({ error: 'Self recovery is prohibited.' }, 403);
        const result = await transaction(async db => {
          const target = await db.query('select id from "user" where id=$1 for update', [body.userId]);
          if (!target.rowCount) return null;
          await db.query('update "managedFactorRecovery" set status=\'expired\' where "userId"=$1 and status=\'pending\' and "expiresAt"<=now()', [body.userId]);
          const id = randomUUID();
          const inserted = await db.query(`insert into "managedFactorRecovery" (id,"userId","requestedBy","caseReference",status,"expiresAt")
            values ($1,$2,$3,$4,'pending',now()+interval '24 hours') on conflict do nothing returning id`,
          [id, body.userId, actor.user.id, body.caseReference]);
          if (!inserted.rowCount) return { conflict: true };
          await log(db, actor.user.id, 'user.factor_recovery_requested', 'user', body.userId);
          return { id };
        });
        if (!result) return json({ error: 'Identity not found.' }, 404);
        if (result.conflict) return json({ error: 'A recovery request is already pending.' }, 409);
        return json({ ok: true, id: result.id });
      }
      if (request.method === 'POST' && path === '/recovery/approve') {
        const body = await request.json().catch(() => null);
        if (!body || typeof body.id !== 'string' || !body.id || body.id.length > 255 || body.identityVerified !== true) {
          return json({ error: 'Independent verification is required.' }, 400);
        }
        const result = await transaction(async db => {
          const found = await db.query('select "userId" from "managedFactorRecovery" where id=$1', [body.id]);
          if (!found.rowCount) return 'missing';
          const targetId = found.rows[0].userId;
          await db.query('select id from "user" where id=$1 for update', [targetId]);
          const requestRow = await db.query(`select r."requestedBy",r.status,r."expiresAt">now() as valid,
            u.email as "requesterEmail",u."emailVerified" as "requesterVerified",u.banned as "requesterBanned"
            from "managedFactorRecovery" r join "user" u on u.id=r."requestedBy" where r.id=$1 for update of r`, [body.id]);
          const recovery = requestRow.rows[0];
          const reviewer = await db.query('select 1 from "managedIdentityAdmin" where "userId"=$1', [actor.user.id]);
          if (!reviewer.rowCount || !owner || recovery.requesterEmail.toLowerCase() !== owner ||
              !recovery.requesterVerified || recovery.requesterBanned ||
              actor.user.id === recovery.requestedBy || actor.user.id === targetId ||
              actor.user.email.toLowerCase() === owner) return 'denied';
          if (recovery.status !== 'pending' || !recovery.valid) return 'expired';
          await db.query('update "user" set banned=true,"banReason"=$2,"banExpires"=null,"twoFactorEnabled"=false,"updatedAt"=now() where id=$1', [targetId, 'factor_recovery']);
          await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [targetId]);
          await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [targetId]);
          await db.query('delete from "session" where "userId"=$1', [targetId]);
          await db.query('delete from "passkey" where "userId"=$1', [targetId]);
          await db.query('delete from "twoFactor" where "userId"=$1', [targetId]);
          await db.query('update "managedFactorRecovery" set status=\'completed\',"reviewedBy"=$2,"reviewedAt"=now() where id=$1', [body.id, actor.user.id]);
          await log(db, actor.user.id, 'user.factor_recovery_approved', 'user', targetId);
          return 'completed';
        });
        if (result === 'missing') return json({ error: 'Recovery request not found.' }, 404);
        if (result === 'denied') return json({ error: 'A different authorized reviewer is required.' }, 403);
        if (result === 'expired') return json({ error: 'Recovery request is no longer pending.' }, 409);
        return json({ ok: true });
      }
      if (request.method === 'POST' && path === '/user-status') {
        if (!owner || actor.user.email.toLowerCase() !== owner) return json({ error: 'Identity owner required.' }, 403);
        const body = await request.json().catch(() => null);
        if (!body || typeof body.userId !== 'string' || !body.userId || body.userId.length > 255 ||
            typeof body.suspended !== 'boolean' || !['security_incident', 'departure', 'reinstatement'].includes(body.reason) ||
            (body.suspended ? body.reason === 'reinstatement' : body.reason !== 'reinstatement')) {
          return json({ error: 'Invalid identity status request.' }, 400);
        }
        if (body.userId === actor.user.id) return json({ error: 'The identity owner cannot change their own status.' }, 403);
        const result = await transaction(async db => {
          if (!body.suspended && scopedRealmLogout) {
            await db.query('select id from "managedRealm" where id=$1 for update', [scopedRealmLogout.config.realmId]);
          }
          const target = await db.query('select id,banned from "user" where id=$1 for update', [body.userId]);
          if (!target.rowCount) return null;
          if (Boolean(target.rows[0].banned) === body.suspended) return { changed: false };
          if (!body.suspended && scopedRealmLogout) await scopedRealmLogout.suspendMembers(db, actor.user.id, body.userId);
          await db.query('update "user" set banned=$2,"banReason"=$3,"banExpires"=null,"updatedAt"=now() where id=$1',
            [body.userId, body.suspended, body.suspended ? body.reason : null]);
          if (body.suspended) {
            await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [body.userId]);
            await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1', [body.userId]);
            await db.query('delete from "session" where "userId"=$1', [body.userId]);
          }
          await log(db, actor.user.id, body.suspended ? 'user.suspended' : 'user.reinstated', 'user', body.userId, body.reason);
          return { changed: true };
        });
        return result ? json({ ok: true, ...result }) : json({ error: 'Identity not found.' }, 404);
      }
      if (request.method === 'GET' && path === '/client-operations') {
        const result = await pool.query('select id,"clientId",action,status,"createdAt" from "managedClientOperation" where status=$1 order by "createdAt" desc limit 100', ['pending']);
        return json({ operations: result.rows });
      }
      const readResponse = await readAdminRecords({ request, path, url, pool, parseLimit });
      if (readResponse) return readResponse;
      if (request.method === 'GET' && path === '/overview') {
        const [realms, users, clients] = await Promise.all([
          pool.query('select count(*)::int as count from "managedRealm" where status=$1', ['active']),
          pool.query('select count(*)::int as count from "user"'),
          pool.query('select count(*)::int as count from "managedRealmClient"')
        ]);
        return json({ realms: realms.rows[0].count, users: users.rows[0].count, clients: clients.rows[0].count });
      }
      if (request.method === 'GET' && path === '/realms') {
        const limit = parseLimit(url.searchParams.get('limit'));
        const cursor = parseCursor(url.searchParams.get('cursor'));
        let query = 'select r.id,r.slug,r.name,r.status,r."createdAt", count(distinct rc."clientId")::int as "clientCount",count(distinct m."userId") filter (where m.status=$1)::int as "memberCount" from "managedRealm" r left join "managedRealmClient" rc on rc."realmId"=r.id left join "managedRealmMembership" m on m."realmId"=r.id group by r.id order by r.id';
        const params = ['active'];
        if (cursor) {
          query = query.replace(' group by r.id', ' where r.id > $2 group by r.id');
          params.push(cursor);
        }
        query += ` limit ${limit + 1}`;
        const result = await pool.query(query, params);
        const hasMore = result.rows.length > limit;
        const items = hasMore ? result.rows.slice(0, -1) : result.rows;
        const nextCursor = hasMore ? items[items.length - 1].id : null;
        return json({ realms: items, nextCursor, hasMore });
      }
      if (request.method === 'GET' && path === '/clients') {
        const limit = parseLimit(url.searchParams.get('limit'));
        const cursor = parseCursor(url.searchParams.get('cursor'));
        let query = 'select c."clientId",c.name,c."applicationType",(c."clientSecret" is not null) as "hasSecret",c."redirectUris",c."postLogoutRedirectUris",c."backchannelLogoutUri",coalesce(c.disabled,false) as disabled,r.id as "realmId",r.name as "realmName" from "managedRealmClient" m join "managedRealm" r on r.id=m."realmId" join "oauthClient" c on c."clientId"=m."clientId" order by c."clientId"';
        const params = [];
        const sorted = await sortedAdminPage({ pool, url, key: 'clients', query, params, limit });
        if (sorted) return sorted;
        if (cursor) {
          query = query.replace(' order by c."clientId"', ' where c."clientId" > $1 order by c."clientId"');
          params.push(cursor);
        }
        query += ` limit ${limit + 1}`;
        const result = await pool.query(query, params);
        const hasMore = result.rows.length > limit;
        const items = hasMore ? result.rows.slice(0, -1) : result.rows;
        const nextCursor = hasMore ? items[items.length - 1].clientId : null;
        return json({ clients: items, nextCursor, hasMore });
      }
      if (request.method === 'GET' && path === '/users') {
        const q = (url.searchParams.get('q') || '').trim().slice(0, 100);
        const limit = parseLimit(url.searchParams.get('limit'));
        const cursor = parseCursor(url.searchParams.get('cursor'));
        let query = 'select u.id,u.name,u.email,u."emailVerified",u."twoFactorEnabled",u.banned,u."createdAt",coalesce(json_agg(json_build_object(\'realmId\',r.id,\'slug\',r.slug,\'name\',r.name,\'status\',m.status)) filter (where r.id is not null),\'[]\') as memberships from "user" u left join "managedRealmMembership" m on m."userId"=u.id left join "managedRealm" r on r.id=m."realmId" where ($1=\'\' or lower(u.email) like lower($1) or lower(u.name) like lower($1)) group by u.id order by u.id desc';
        const params = [q ? `%${q}%` : ''];
        const sorted = await sortedAdminPage({ pool, url, key: 'users', query, params, limit });
        if (sorted) return sorted;
        if (cursor) {
          query = query.replace(' group by u.id', ' and u.id < $2 group by u.id');
          params.push(cursor);
        }
        query += ` limit ${limit + 1}`;
        const result = await pool.query(query, params);
        const hasMore = result.rows.length > limit;
        const items = hasMore ? result.rows.slice(0, -1) : result.rows;
        const nextCursor = hasMore ? items[items.length - 1].id : null;
        return json({ users: items, nextCursor, hasMore });
      }
      if (request.method === 'GET' && path.startsWith('/users/') && path.endsWith('/subject')) {
        const userId = decodeURIComponent(path.slice('/users/'.length, -'/subject'.length));
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(userId)) return json({ error: 'Invalid account identifier.' }, 400);
        const purpose = (url.searchParams.get('purpose') || '').trim().slice(0, 200);
        if (purpose.length < 3) return json({ error: 'A purpose is required.' }, 400);
        const result = await transaction(async db => {
          const user = await db.query('select id from "user" where id=$1', [userId]);
          if (!user.rowCount) return null;
          await log(db, actor.user.id, 'user.subject.read', 'user', userId, purpose);
          return { subject: user.rows[0].id, issuer: `${origin}/api/auth` };
        });
        return result ? json(result) : json({ error: 'Account not found.' }, 404);
      }
      if (request.method === 'GET' && path === '/invitations') {
        const limit = parseLimit(url.searchParams.get('limit'));
        const cursor = parseCursor(url.searchParams.get('cursor'));
        let query = 'select i.id,i.email,i.name,case when i.status=$1 and i."expiresAt"<=now() then $2 else i.status end as status,i."expiresAt",i."createdAt",coalesce(json_agg(json_build_object(\'realmId\',r.id,\'slug\',r.slug,\'name\',r.name)) filter (where r.id is not null),\'[]\') as realms from "managedIdentityInvitation" i left join "managedInvitationRealm" ir on ir."invitationId"=i.id left join "managedRealm" r on r.id=ir."realmId" group by i.id order by i.id desc';
        const params = ['pending', 'expired'];
        const sorted = await sortedAdminPage({ pool, url, key: 'invitations', query, params, limit });
        if (sorted) return sorted;
        if (cursor) {
          query = query.replace(' group by i.id', ' group by i.id having i.id < $3');
          params.push(cursor);
        }
        query += ` limit ${limit + 1}`;
        const result = await pool.query(query, params);
        const hasMore = result.rows.length > limit;
        const items = hasMore ? result.rows.slice(0, -1) : result.rows;
        const nextCursor = hasMore ? items[items.length - 1].id : null;
        return json({ invitations: items, nextCursor, hasMore });
      }
      if (request.method !== 'POST') return json({ error: 'not found' }, 404);
      const body = await request.json();
      if (path === '/client-operations/resolve') {
        const id = String(body.id || '');
        const reason = String(body.reason || '').trim();
        if (!/^[a-f0-9-]{36}$/.test(id) || reason.length < 10 || reason.length > 200 || body.confirmed !== true)
          return json({ error: 'Confirm the independently verified outcome and provide a reason.' }, 400);
        const resolved = await transaction(async db => {
          const result = await db.query('update "managedClientOperation" set status=$2,"resolvedAt"=now(),"resolvedBy"=$3,resolution=$4 where id=$1 and status=$5 returning "clientId"', [id, 'resolved', actor.user.id, reason, 'pending']);
          if (!result.rowCount) return false;
          await log(db, actor.user.id, 'client.operation_resolved', 'client', result.rows[0].clientId, reason);
          return true;
        });
        return resolved ? json({ ok: true }) : json({ error: 'Pending operation not found.' }, 404);
      }
      if (path === '/realms') {
        const slug = String(body.slug || '').trim().toLowerCase();
        const name = String(body.name || '').trim();
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || !name || name.length > 100) return json({ error: 'Provide a valid realm name and slug.' }, 400);
        const id = randomUUID();
        await transaction(async db => {
          await db.query('insert into "managedRealm" (id,slug,name,"createdBy") values ($1,$2,$3,$4)', [id, slug, name, actor.user.id]);
          await log(db, actor.user.id, 'realm.created', 'realm', id);
        });
        return json({ id, slug, name, status: 'active' }, 201);
      }
      if (path === '/realms/status') {
        const id = String(body.realmId || '');
        const status = body.status;
        if (!id || typeof status !== 'string' || !['active', 'suspended'].includes(status)) return json({ error: 'Invalid realm status.' }, 400);
        const changed = await transaction(async db => {
          if (scopedRealmLogout?.config.realmId === id && status === 'suspended') {
            await scopedRealmLogout.suspendMembers(db, actor.user.id);
          }
          const realm = await db.query('update "managedRealm" set status=$2,"updatedAt"=now() where id=$1 returning id', [id, status]);
          if (!realm.rowCount) return false;
          if (status === 'suspended') {
            await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "clientId" in (select "clientId" from "managedRealmClient" where "realmId"=$1)', [id]);
            await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "clientId" in (select "clientId" from "managedRealmClient" where "realmId"=$1)', [id]);
          }
          await log(db, actor.user.id, `realm.${status}`, 'realm', id);
          return true;
        });
        return changed ? json({ ok: true }) : json({ error: 'Realm not found.' }, 404);
      }
      if (path === '/memberships') {
        const realmId = String(body.realmId || '');
        const userId = String(body.userId || '');
        const action = body.action;
        if (!realmId || !userId || typeof action !== 'string' || !['grant', 'revoke'].includes(action)) return json({ error: 'Invalid membership request.' }, 400);
        const result = await transaction(async db => {
          const scoped = scopedRealmLogout?.config.realmId === realmId;
          const realm = await db.query('select id from "managedRealm" where id=$1 and status=$2 for update', [realmId, 'active']);
          if (!realm.rowCount) return false;
          if (scoped) await scopedRealmLogout.verifyRegistration(db, { allowDisabled: action === 'revoke' });
          const user = await db.query('select id,banned from "user" where id=$1 and "emailVerified"=true for update', [userId]);
          if (!user.rowCount || (scoped && action === 'grant' && user.rows[0].banned)) return false;
          const membership = await db.query('select status from "managedRealmMembership" where "realmId"=$1 and "userId"=$2 for update', [realmId, userId]);
          if (action === 'grant') {
            if (membership.rows[0]?.status === 'active') return { changed: false, revokeSessions: false };
            await db.query('insert into "managedRealmMembership" ("realmId","userId","createdBy") values ($1,$2,$3) on conflict ("realmId","userId") do update set status=$4,"updatedAt"=now()', [realmId, userId, actor.user.id, 'active']);
          }
          else {
            if (!membership.rowCount) return false;
            if (membership.rows[0].status === 'suspended') return { changed: false, revokeSessions: !scoped };
            await db.query('update "managedRealmMembership" set status=$3,"updatedAt"=now() where "realmId"=$1 and "userId"=$2', [realmId, userId, 'suspended']);
            await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "userId"=$1 and "clientId" in (select "clientId" from "managedRealmClient" where "realmId"=$2)', [userId, realmId]);
            await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "userId"=$1 and "clientId" in (select "clientId" from "managedRealmClient" where "realmId"=$2)', [userId, realmId]);
            if (scoped) await scopedRealmLogout.enqueue(db, { userId, actorId: actor.user.id });
          }
          await log(db, actor.user.id, `membership.${action}`, 'realm', `${realmId}:${userId}`);
          return { changed: true, revokeSessions: action === 'revoke' && !scoped };
        });
        if (!result) return json({ error: 'Active realm and verified account required.' }, 404);
        let sessionRevocationWarning = null;
        if (result.revokeSessions) {
          try {
            await revokeUserSessions(userId, request);
          } catch {
            // Core revocation already committed; session revocation failure is non-fatal but should be logged
            console.error('Session revocation failed after membership change');
            sessionRevocationWarning = 'Membership revoked, but active sessions could not be fully revoked. User may need to sign out manually.';
          }
        }
        return json({ ok: true, changed: result.changed, warning: sessionRevocationWarning });
      }
      if (path === '/invitations') {
        const email = String(body.email || '').trim().toLowerCase();
        const name = String(body.name || '').trim();
        const realmIds = Array.isArray(body.realmIds) ? [...new Set(body.realmIds.map(value => String(value)))] : [];
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || !name || name.length > 100 || realmIds.length < 1 || realmIds.length > 20) return json({ error: 'Provide a valid email, name, and one or more realms.' }, 400);
        const id = randomUUID();
        const created = await transaction(async db => {
          const user = await db.query('select id from "user" where lower(email)=$1', [email]);
          if (user.rowCount) return { exists: true };
          const expired = await db.query('update "managedIdentityInvitation" set status=$2 where email=$1 and status=$3 and "expiresAt"<=now() returning id', [email, 'expired', 'pending']);
          for (const invite of expired.rows) await log(db, actor.user.id, 'invitation.expired', 'invitation', invite.id);
          // Check for existing pending invitation for this email to prevent race condition duplicates
          const existing = await db.query('select id from "managedIdentityInvitation" where email=$1 and status=$2 and "expiresAt">now()', [email, 'pending']);
          if (existing.rowCount) return { duplicate: true };
          const activeRealms = await db.query('select id,name from "managedRealm" where id=any($1::text[]) and status=$2 for update', [realmIds, 'active']);
          if (activeRealms.rowCount !== realmIds.length) return { invalidRealm: true };
          await db.query('insert into "managedIdentityInvitation" (id,email,name,"invitedBy","expiresAt") values ($1,$2,$3,$4,now()+interval \'7 days\')', [id, email, name, actor.user.id]);
          for (const realmId of realmIds) await db.query('insert into "managedInvitationRealm" ("invitationId","realmId") values ($1,$2)', [id, realmId]);
          await log(db, actor.user.id, 'invitation.created', 'invitation', id);
          return { exists: false, realmNames: activeRealms.rows.map(realm => realm.name) };
        });
        if (created.exists) return json({ error: 'This email already has a central account. Search for it and grant realm access directly.' }, 409);
        if (created.duplicate) return json({ error: 'A pending invitation for this email already exists.' }, 409);
        if (created.invalidRealm) return json({ error: 'Every selected realm must be active.' }, 400);
        const delivery = await sendInvitationEmail({ email, name, realmNames: created.realmNames });
        await pool.query('insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",outcome) values ($1,$2,$3,$4,$5,$6)', [randomUUID(), actor.user.id, delivery.sent ? 'invitation.email_sent' : 'invitation.email_failed', 'invitation', id, delivery.sent ? 'success' : 'denied']);
        return json({ id, email, name, status: 'pending', signInUrl: `${origin}/sign-in`, emailSent: delivery.sent }, 201);
      }
      if (path === '/invitations/send') {
        const id = String(body.id || '');
        const invite = await pool.query('select i.id,i.email,i.name,coalesce(array_agg(r.name order by r.name) filter (where r.id is not null),array[]::text[]) as "realmNames" from "managedIdentityInvitation" i left join "managedInvitationRealm" ir on ir."invitationId"=i.id left join "managedRealm" r on r.id=ir."realmId" and r.status=$2 where i.id=$1 and i.status=$3 and i."expiresAt">now() group by i.id', [id, 'active', 'pending']);
        if (!invite.rowCount) return json({ error: 'Active pending invitation not found.' }, 404);
        const delivery = await sendInvitationEmail({ email: invite.rows[0].email, name: invite.rows[0].name, realmNames: invite.rows[0].realmNames });
        await pool.query('insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",outcome) values ($1,$2,$3,$4,$5,$6)', [randomUUID(), actor.user.id, delivery.sent ? 'invitation.email_resent' : 'invitation.email_failed', 'invitation', id, delivery.sent ? 'success' : 'denied']);
        return json({ emailSent: delivery.sent, error: delivery.sent ? undefined : 'Invitation remains active, but email delivery could not be confirmed.' });
      }
      if (path === '/invitations/revoke') {
        const id = String(body.id || '');
        const result = await transaction(async db => {
          const invitation = await db.query('update "managedIdentityInvitation" set status=$2,"revokedAt"=now() where id=$1 and status=$3 returning id', [id, 'revoked', 'pending']);
          if (invitation.rowCount) await log(db, actor.user.id, 'invitation.revoked', 'invitation', id);
          return invitation.rowCount;
        });
        return result ? json({ ok: true }) : json({ error: 'Pending invitation not found.' }, 404);
      }
      if (path === '/clients/link') {
        const realmId = String(body.realmId || '');
        const clientId = String(body.clientId || '');
        if (!realmId || !clientId) return json({ error: 'Realm and client ID required.' }, 400);
        if (scopedRealmLogout?.config.realmId === realmId) return json({ error: 'Scoped realm client binding is fixed by configuration.' }, 409);
        const result = await transaction(async db => {
          const realm = await db.query('select id from "managedRealm" where id=$1 and status=$2 for update', [realmId, 'active']);
          const client = await db.query('select "clientId" from "oauthClient" where "clientId"=$1 and coalesce(disabled,false)=false for update', [clientId]);
          if (!realm.rowCount || !client.rowCount) return false;
          await db.query('insert into "managedRealmClient" ("realmId","clientId","createdBy") values ($1,$2,$3)', [realmId, clientId, actor.user.id]);
          await log(db, actor.user.id, 'client.linked', 'client', clientId);
          return true;
        });
        if (!result) return json({ error: 'Active realm and OIDC client required.' }, 404);
        return json({ ok: true });
      }
      if (path === '/clients/update' || path === '/clients/rotate') {
        const clientId = String(body.clientId || '');
        const assigned = await pool.query('select c."postLogoutRedirectUris" from "managedRealmClient" m join "oauthClient" c on c."clientId"=m."clientId" where m."clientId"=$1', [clientId]);
        if (!assigned.rowCount) return json({ error: 'Assigned client not found.' }, 404);
        if (path === '/clients/rotate') {
          const operationId = await startClientOperation(actor.user.id, clientId, 'rotate');
          if (!operationId) return json({ error: 'A previous client operation needs review before another change.' }, 409);
          let result;
          try { result = await auth.api.rotateClientSecret({ headers: request.headers, body: { client_id: clientId } }); }
          catch { return json({ error: 'Rotation outcome is uncertain. Review the pending operation before retrying.', operationId }, 502); }
          if (!result?.client_secret) return json({ error: 'Rotation returned no secret. Review the operation before retrying.', operationId }, 502);
          let auditPending = false;
          try { await completeClientOperation(operationId, actor.user.id, 'client.secret_rotated', clientId); }
          catch { auditPending = true; }
          return json({ clientSecret: result.client_secret, operationId, auditPending });
        }
        const validUrl = value => {
          if (typeof value !== 'string' || value.includes('*')) return false;
          try {
            const url = new URL(value);
            return (url.protocol === 'https:' || (new URL(origin).protocol === 'http:' && url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname))) && !url.username && !url.password && !url.hash;
          } catch { return false; }
        };
        const name = String(body.name || '').trim();
        const redirects = body.redirectUris;
        const logout = body.logoutUris;
        const backchannel = body.backchannel || null;
        if (!name || name.length > 100 || !Array.isArray(redirects) || !redirects.length || !redirects.every(validUrl) ||
          !Array.isArray(logout) || !logout.every(validUrl) || (backchannel && !validUrl(backchannel))) return json({ error: 'Enter a name and exact valid redirect URLs.' }, 400);
        const scopedClient = scopedRealmLogout?.config.clientId === clientId;
        if (scopedClient && backchannel !== scopedRealmLogout.config.backchannelUri) return json({ error: 'The scoped client requires its configured backchannel URI.' }, 400);
        if (!logout.length && assigned.rows[0].postLogoutRedirectUris?.length) return json({ error: 'The provider cannot clear existing logout URLs through this editor. Enter at least one URL.' }, 400);
        const operationId = await startClientOperation(actor.user.id, clientId, 'update');
        if (!operationId) return json({ error: 'A previous client operation needs review before another change.' }, 409);
        try {
          await auth.api.adminUpdateOAuthClient({ headers: request.headers, body: { client_id: clientId, update: {
            client_name: name, redirect_uris: redirects, ...(logout.length ? { post_logout_redirect_uris: logout } : {}),
            backchannel_logout_uri: backchannel, backchannel_logout_session_required: scopedClient ? false : Boolean(backchannel)
          } } });
        } catch { return json({ error: 'Update outcome is uncertain. Review the pending operation before retrying.', operationId }, 502); }
        try { await completeClientOperation(operationId, actor.user.id, 'client.updated', clientId); }
        catch { return json({ ok: true, auditPending: true, operationId }); }
        return json({ ok: true, operationId });
      }
      if (path === '/clients/status') {
        const clientId = String(body.clientId || '');
        const disabled = body.disabled;
        if (!clientId || typeof disabled !== 'boolean') return json({ error: 'Invalid client status.' }, 400);
        const changed = await transaction(async db => {
          if (scopedRealmLogout?.config.clientId === clientId && disabled) {
            await scopedRealmLogout.suspendMembers(db, actor.user.id);
          }
          const client = await db.query('update "oauthClient" set disabled=$2,"updatedAt"=now() where "clientId"=$1 and exists (select 1 from "managedRealmClient" where "clientId"=$1) returning "clientId"', [clientId, disabled]);
          if (!client.rowCount) return false;
          if (disabled) {
            await db.query('update "oauthRefreshToken" set revoked=coalesce(revoked,now()) where "clientId"=$1', [clientId]);
            await db.query('update "oauthAccessToken" set revoked=coalesce(revoked,now()) where "clientId"=$1', [clientId]);
          }
          await log(db, actor.user.id, disabled ? 'client.disabled' : 'client.enabled', 'client', clientId);
          return true;
        });
        return changed ? json({ ok: true }) : json({ error: 'Assigned OIDC client not found.' }, 404);
      }
      return json({ error: 'not found' }, 404);
    } catch (error) {
      const correlationId = randomUUID();
      console.error('Control plane error', { correlationId, category: ['23505', '42P01', '42703'].includes(error?.code) ? error.code : 'internal' });
      if (error?.code === '23505') return json({ error: 'That slug, membership, or client assignment already exists.' }, 409);
      if (error?.code === '42P01') return json({ error: 'Control plane migration is not installed.' }, 503);
      if (error?.code === '42703' && /column "purpose" of relation "managedIdentityAudit" does not exist/.test(error.message)) return json({ error: 'Audit lookup requires a database migration. Contact your administrator.', correlationId }, 503);
      return json({ error: 'Request could not be completed.', correlationId }, 500);
    }
  };
}

export async function realmAccessAllowed({ pool, clientId, userId }) {
  if (!clientId || !userId) return false;
  try {
    // Fast path: check if user has any pending invitation without a transaction
    const hasPending = await pool.query('select 1 from "managedIdentityInvitation" i join "user" u on lower(u.email)=i.email and u."emailVerified"=true where u.id=$1 and i.status=$2 and i."expiresAt">now() limit 1', [userId, 'pending']);
    if (hasPending.rowCount) {
      // Only run the transactional acceptance if a candidate exists
      await acceptPendingInvitation(pool, userId);
    }
    const result = await pool.query('select 1 from "managedRealmClient" rc join "managedRealm" r on r.id=rc."realmId" and r.status=$3 join "managedRealmMembership" m on m."realmId"=r.id and m.status=$3 join "user" u on u.id=m."userId" and u."emailVerified"=true where rc."clientId"=$1 and m."userId"=$2 and exists (select 1 from "oauthClient" c where c."clientId"=rc."clientId" and coalesce(c.disabled,false)=false)', [clientId, userId, 'active']);
    return result.rowCount > 0;
  } catch {
    console.warn('Realm access check failed');
    return false;
  }
}

export async function acceptPendingInvitation(pool, userId) {
  const db = await pool.connect();
  try {
    await db.query('begin');
    const invite = await db.query('select i.id,i."invitedBy" from "managedIdentityInvitation" i join "user" u on lower(u.email)=i.email and u."emailVerified"=true where u.id=$1 and i.status=$2 and i."expiresAt">now() order by i."createdAt" limit 1 for update', [userId, 'pending']);
    if (!invite.rowCount) { await db.query('commit'); return false; }
    await db.query('select id from "user" where id=$1 for update', [userId]);
    const suspended = await db.query(`select 1 from "managedRealmMembership" m join "managedInvitationRealm" ir
      on ir."realmId"=m."realmId" where ir."invitationId"=$1 and m."userId"=$2 and m.status='suspended'`, [invite.rows[0].id, userId]);
    if (suspended.rowCount) { await db.query('commit'); return false; }
    await db.query('insert into "managedRealmMembership" ("realmId","userId",status,"createdBy") select ir."realmId",$2,$3,i."invitedBy" from "managedInvitationRealm" ir join "managedRealm" r on r.id=ir."realmId" and r.status=$4 join "managedIdentityInvitation" i on i.id=ir."invitationId" where ir."invitationId"=$1 on conflict ("realmId","userId") do nothing', [invite.rows[0].id, userId, 'active', 'active']);
    await db.query('update "managedIdentityInvitation" set status=$2,"acceptedUserId"=$3,"acceptedAt"=now() where id=$1', [invite.rows[0].id, 'accepted', userId]);
    await db.query('insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",outcome) values ($1,$2,$3,$4,$5,$6)', [randomUUID(), userId, 'invitation.accepted', 'invitation', invite.rows[0].id, 'success']);
    await db.query('commit');
    return true;
  } catch (error) { await db.query('rollback'); throw error; }
  finally { db.release(); }
}

export function createInvitationSignupHooks({ pool, ownerBootstrapEmail }) {
  const owner = String(ownerBootstrapEmail || '').trim().toLowerCase();
  return {
    user: { create: {
      before: async user => {
        const email = typeof user?.email === 'string' ? user.email.trim().toLowerCase() : '';
        if (!user?.emailVerified || !email) return false;
        if (owner && email === owner) return { data: user };
        try {
          const invite = await pool.query('select name from "managedIdentityInvitation" where email=$1 and status=$2 and "expiresAt">now()', [email, 'pending']);
          return invite.rowCount ? { data: { ...user, name: invite.rows[0].name } } : false;
        } catch { return false; }
      },
      after: async user => {
        if (!user?.emailVerified || !user.id) return;
        try { await acceptPendingInvitation(pool, user.id); } catch { /* OIDC remains fail-closed; next authorization retries acceptance. */ }
      },
    } },
  };
}

export function createSessionRevocationPlugin({ ownerEmail, pool }) {
  const owner = String(ownerEmail || '').trim().toLowerCase();
  return {
    id: 'managed-session-revocation',
    endpoints: {
      revokeManagedUserSessions: createAuthEndpoint('/managed/admin/revoke-user-sessions', {
        method: 'POST',
        use: [sensitiveSessionMiddleware],
        requireHeaders: true,
        body: z.object({ userId: z.string().min(1).max(255) }).strict(),
      }, async ctx => {
        const current = ctx.context.session;
        if (!owner || current?.user?.emailVerified !== true || current.user.email.toLowerCase() !== owner || !hasFreshMfa(current.session, current.user)) throw APIError.from('FORBIDDEN', { message: 'A fresh-MFA identity administrator is required.' });
        // Record intent before revocation so an unavailable audit store cannot
        // silently authorize an unaudited administrative action.
        const audit = action => pool.query(
          'insert into "managedIdentityAudit" (id,"actorId",action,"targetType","targetId",purpose,outcome) values ($1,$2,$3,$4,$5,$6,$7)',
          [randomUUID(), current.user.id, action, 'user', ctx.body.userId, 'administration', 'success'],
        );
        try {
          await audit('user.sessions_revocation_requested');
        } catch {
          throw APIError.from('INTERNAL_SERVER_ERROR', { message: 'Session revocation could not be audited.' });
        }
        await ctx.context.internalAdapter.deleteUserSessions(ctx.body.userId);
        try {
          await audit('user.sessions_revoked');
        } catch {
          throw APIError.from('INTERNAL_SERVER_ERROR', { message: 'Session revocation may have completed; review the audit record before retrying.' });
        }
        return ctx.json({ ok: true });
      }),
    },
  };
}

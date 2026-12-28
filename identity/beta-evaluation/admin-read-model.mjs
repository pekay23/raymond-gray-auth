import { auditOrder } from './admin-list-sorting.mjs';

const json = (body, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });

export async function readAdminRecords({ request, path, url, pool, parseLimit }) {
  if (request.method === 'GET' && path === '/record') {
    const type = url.searchParams.get('type');
    const id = url.searchParams.get('id') || '';
    if (!id || id.length > 256) return json({ error: 'Invalid record identifier.' }, 400);
    const queries = {
      applications: 'select c."clientId",c.name,c."applicationType",(c."clientSecret" is not null) as "hasSecret",c."redirectUris",c."postLogoutRedirectUris",c."backchannelLogoutUri",coalesce(c.disabled,false) as disabled,r.id as "realmId",r.name as "realmName" from "managedRealmClient" m join "managedRealm" r on r.id=m."realmId" join "oauthClient" c on c."clientId"=m."clientId" where c."clientId"=$1',
      accounts: 'select u.id,u.name,u.email,u."emailVerified",u."twoFactorEnabled",u.banned,u."createdAt",coalesce(json_agg(json_build_object(\'realmId\',r.id,\'name\',r.name,\'status\',m.status)) filter (where r.id is not null),\'[]\') as memberships from "user" u left join "managedRealmMembership" m on m."userId"=u.id left join "managedRealm" r on r.id=m."realmId" where u.id=$1 group by u.id',
      realms: 'select r.id,r.name,r.slug,r.status,r."createdAt",count(distinct m."userId") filter (where m.status=\'active\')::int as "memberCount",count(distinct c."clientId")::int as "clientCount" from "managedRealm" r left join "managedRealmMembership" m on m."realmId"=r.id left join "managedRealmClient" c on c."realmId"=r.id where r.id=$1 group by r.id',
      invitations: 'select i.id,i.name,i.email,case when i.status=\'pending\' and i."expiresAt"<=now() then \'expired\' else i.status end as status,i."expiresAt",i."createdAt",coalesce(json_agg(json_build_object(\'realmId\',r.id,\'name\',r.name)) filter (where r.id is not null),\'[]\') as realms from "managedIdentityInvitation" i left join "managedInvitationRealm" ir on ir."invitationId"=i.id left join "managedRealm" r on r.id=ir."realmId" where i.id=$1 group by i.id',
    };
    if (!Object.hasOwn(queries, type)) return json({ error: 'Unknown record type.' }, 400);
    const result = await pool.query(queries[type], [id]);
    return result.rowCount ? json({ record: result.rows[0] }) : json({ error: 'Record not found.' }, 404);
  }
  if (request.method === 'GET' && path === '/audit') {
    const offset = Number(url.searchParams.get('offset') || 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000) return json({ error: 'Invalid audit offset.' }, 400);
    const limit = parseLimit(url.searchParams.get('limit'));
    const order = auditOrder(url);
    if (!order) return json({ error: 'Invalid audit sorting.' }, 400);
    const result = await pool.query(`select a.id,a.action,a."targetType",a."targetId",a.outcome,a.purpose,a."createdAt",u.email as "actorEmail" from "managedIdentityAudit" a join "user" u on u.id=a."actorId" order by ${order} limit $1 offset $2`, [limit + 1, offset]);
    return json({ events: result.rows.slice(0, limit), nextOffset: result.rows.length > limit ? offset + limit : null });
  }
  return null;
}

const columns = {
  users: { name: 'name', email: 'email', status: 'emailVerified', created: 'createdAt' },
  clients: { name: 'name', realm: 'realmName', type: 'applicationType', status: 'disabled', clientId: 'clientId' },
  invitations: { email: 'email', name: 'name', status: 'status', created: 'createdAt' },
  audit: { time: 'createdAt', action: 'action', actor: 'actorEmail', target: 'targetId', purpose: 'purpose', outcome: 'outcome' },
};
const ids = { users: 'id', clients: 'clientId', invitations: 'id', audit: 'id' };

export function auditOrder(url) {
  const sort = url.searchParams.get('sort') || 'time';
  const direction = url.searchParams.get('direction') || 'desc';
  if (!Object.hasOwn(columns.audit, sort) || !['asc', 'desc'].includes(direction)) return null;
  const expressions = { time: 'a."createdAt"', action: 'a.action', actor: 'u.email', target: 'a."targetId"', purpose: 'a.purpose', outcome: 'a.outcome' };
  return `${expressions[sort]} ${direction} nulls last, a.id ${direction}`;
}

// Only identifiers from this allowlist are interpolated into SQL.
export async function sortedAdminPage({ pool, url, key, query, params, limit }) {
  if (!url.searchParams.has('sort')) return null;
  const sort = url.searchParams.get('sort');
  const column = Object.hasOwn(columns[key] || {}, sort) ? columns[key][sort] : null;
  const direction = url.searchParams.get('direction') || 'asc';
  const cursor = url.searchParams.get('cursor') || 's:0';
  if (!column || !['asc', 'desc'].includes(direction) || !/^s:\d{1,6}$/.test(cursor)) {
    return Response.json({ error: 'Invalid sorting or page cursor.' }, { status: 400 });
  }
  const offset = Number(cursor.slice(2));
  const base = query.slice(0, query.lastIndexOf(' order by '));
  const result = await pool.query(`select * from (${base}) as page order by "${column}" ${direction} nulls last, "${ids[key]}" asc limit ${limit + 1} offset ${offset}`, params);
  const hasMore = result.rows.length > limit;
  return Response.json({ [key]: result.rows.slice(0, limit), nextCursor: hasMore ? `s:${offset + limit}` : null, hasMore }, { headers: { 'cache-control': 'no-store' } });
}

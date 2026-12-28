export async function schemaReady(pool) {
  try {
    const { rows: [result] } = await pool.query(`
      select
        (select count(*) = 4 from "managedIdentitySchemaMigration" where version in (2,3,4,5)) as versions,
        has_table_privilege(current_user, '"managedClientOperation"', 'SELECT')
          and has_table_privilege(current_user, '"managedClientOperation"', 'INSERT')
          and has_table_privilege(current_user, '"managedClientOperation"', 'UPDATE') as operations,
        exists(select 1 from information_schema.columns
          where table_schema=current_schema() and table_name='managedIdentityAudit'
          and column_name='purpose' and is_nullable='NO') as audit,
        exists(select 1 from information_schema.columns where table_schema=current_schema()
          and table_name='oauthClient' and column_name='idTokenSignedResponseAlg')
          and exists(select 1 from information_schema.columns where table_schema=current_schema()
          and table_name='oauthResource' and column_name='accessTokenFormat') as provider
    `);
    return result?.versions === true && result.operations === true && result.audit === true && result.provider === true;
  } catch { return false; }
}

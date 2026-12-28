export async function schemaReady(pool) {
  try {
    const { rows: [result] } = await pool.query(`
      select
        (select count(*) = 6 from "managedIdentitySchemaMigration" where version in (2,3,4,5,6,7)) as versions,
        has_table_privilege(current_user, '"managedClientOperation"', 'SELECT')
          and has_table_privilege(current_user, '"managedClientOperation"', 'INSERT')
          and has_table_privilege(current_user, '"managedClientOperation"', 'UPDATE') as operations,
        exists(select 1 from information_schema.columns
          where table_schema=current_schema() and table_name='managedIdentityAudit'
          and column_name='purpose' and is_nullable='NO') as audit,
        exists(select 1 from information_schema.columns where table_schema=current_schema()
          and table_name='oauthClient' and column_name='idTokenSignedResponseAlg')
          and exists(select 1 from information_schema.columns where table_schema=current_schema()
          and table_name='oauthResource' and column_name='accessTokenFormat') as provider,
        exists(select 1 from information_schema.columns where table_schema=current_schema()
          and table_name='user' and column_name='banned' and is_nullable='NO')
          and has_table_privilege(current_user, '"managedFactorRecovery"', 'SELECT')
          and has_table_privilege(current_user, '"managedFactorRecovery"', 'INSERT')
          and has_table_privilege(current_user, '"managedFactorRecovery"', 'UPDATE')
          and has_table_privilege(current_user, '"user"', 'UPDATE')
          and has_table_privilege(current_user, '"session"', 'DELETE')
          and has_table_privilege(current_user, '"passkey"', 'DELETE')
          and has_table_privilege(current_user, '"twoFactor"', 'DELETE')
          and has_table_privilege(current_user, '"oauthRefreshToken"', 'UPDATE')
          and has_table_privilege(current_user, '"oauthAccessToken"', 'UPDATE')
          and (select count(*)=3 from pg_trigger t
            join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
            where n.nspname=current_schema() and not t.tgisinternal and t.tgenabled in ('O','A')
            and ((c.relname='session' and t.tgname='managed_identity_session_guard')
              or (c.relname='oauthRefreshToken' and t.tgname='managed_identity_refresh_guard')
              or (c.relname='oauthAccessToken' and t.tgname='managed_identity_access_guard'))) as suspension,
        has_table_privilege(current_user, '"managedAuthRateLimit"', 'SELECT')
          and has_table_privilege(current_user, '"managedAuthRateLimit"', 'INSERT')
          and has_table_privilege(current_user, '"managedAuthRateLimit"', 'UPDATE')
          and has_table_privilege(current_user, '"managedAuthRateLimit"', 'DELETE') as rate_limit
    `);
    return result?.versions === true && result.operations === true && result.audit === true && result.provider === true && result.suspension === true && result.rate_limit === true;
  } catch { return false; }
}

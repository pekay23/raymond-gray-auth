-- Additive, scoped storage for Better Auth's cross-Worker rate limiter.
begin;
set local lock_timeout = '5s';
do $$
begin
  if not (
    (current_database()='raymond_gray_auth_managed' and current_schema()='public')
    or (current_database()='identity_preview_runtime' and current_schema()='cloudflare_migration_fixture')
    or (current_database()='postgres' and current_user='postgres' and current_schema()='public')
  ) then raise exception 'Unexpected identity migration scope'; end if;
  if not exists (select 1 from "managedIdentitySchemaMigration" where version=6) then
    raise exception 'Identity migration 6 is required';
  end if;
end $$;
create table if not exists "managedAuthRateLimit" (
  key text primary key check (length(key)=64),
  count integer not null check (count > 0),
  "expiresAt" timestamptz not null
);
create index if not exists managed_auth_rate_limit_expiry on "managedAuthRateLimit" ("expiresAt");
revoke all on "managedAuthRateLimit" from public;
do $$
declare runtime_role name;
begin
  runtime_role := case when current_schema()='cloudflare_migration_fixture'
    then 'identity_eval_runtime' else 'raymond_auth_managed_runtime' end;
  if exists (select 1 from pg_roles where rolname=runtime_role) then
    execute format('grant select, insert, update, delete on "managedAuthRateLimit" to %I', runtime_role);
  elsif current_database() <> 'postgres' then
    raise exception 'Required identity runtime role is missing';
  end if;
end $$;
insert into "managedIdentitySchemaMigration" (version) values (7) on conflict (version) do nothing;
commit;

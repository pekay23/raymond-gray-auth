-- Additive Better Auth admin-plugin fields and issuance guards.
begin;
set local lock_timeout = '5s';
-- Refuse unrelated databases and schemas. The postgres/postgres combination
-- is reserved for the in-memory synthetic PostgreSQL test fixture.
do $$
begin
  if not (
    (current_database()='raymond_gray_auth_managed' and current_schema()='public')
    or (current_database()='identity_preview_runtime' and current_schema()='cloudflare_migration_fixture')
    or (current_database()='postgres' and current_user='postgres' and current_schema()='public')
  ) then raise exception 'Unexpected identity migration scope'; end if;
end $$;
alter table "user" add column if not exists role text;
alter table "user" add column if not exists banned boolean not null default false;
alter table "user" add column if not exists "banReason" text;
alter table "user" add column if not exists "banExpires" timestamptz;
alter table "session" add column if not exists "impersonatedBy" text;

-- Serialize new sessions and stored tokens with suspension of their user.
create or replace function managed_reject_suspended_identity() returns trigger
language plpgsql as $$
declare suspended boolean;
begin
  if new."userId" is null then return new; end if;
  select banned into suspended from "user" where id = new."userId" for share;
  if suspended then
    raise exception 'Identity is suspended' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function managed_reject_suspended_identity() from public;
drop trigger if exists managed_identity_session_guard on "session";
create trigger managed_identity_session_guard before insert or update of "userId" on "session"
  for each row execute function managed_reject_suspended_identity();
drop trigger if exists managed_identity_refresh_guard on "oauthRefreshToken";
create trigger managed_identity_refresh_guard before insert or update of "userId" on "oauthRefreshToken"
  for each row execute function managed_reject_suspended_identity();
drop trigger if exists managed_identity_access_guard on "oauthAccessToken";
create trigger managed_identity_access_guard before insert or update of "userId" on "oauthAccessToken"
  for each row execute function managed_reject_suspended_identity();
-- Recovery requests contain only an opaque case reference, never proof documents.
create table if not exists "managedFactorRecovery" (
  id text primary key,
  "userId" text not null references "user"(id) on delete restrict,
  "requestedBy" text not null references "user"(id) on delete restrict,
  "reviewedBy" text references "user"(id) on delete restrict,
  "caseReference" text not null,
  status text not null check (status in ('pending','completed','expired')),
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default now(),
  "reviewedAt" timestamptz,
  check ("reviewedBy" is null or "reviewedBy" <> "requestedBy"),
  check ("userId" <> "requestedBy" and ("reviewedBy" is null or "userId" <> "reviewedBy"))
);
create unique index if not exists managed_factor_recovery_pending
  on "managedFactorRecovery" ("userId") where status='pending';
revoke all on table "managedFactorRecovery" from public;
do $$
declare runtime_role name;
begin
  runtime_role := case when current_schema()='cloudflare_migration_fixture'
    then 'identity_eval_runtime' else 'raymond_auth_managed_runtime' end;
  if exists (select 1 from pg_roles where rolname=runtime_role) then
    execute format('grant select, insert, update on table "managedFactorRecovery" to %I', runtime_role);
    execute format('grant select, update on table "user" to %I', runtime_role);
    execute format('grant delete on table "session", "passkey", "twoFactor" to %I', runtime_role);
    execute format('grant update on table "oauthRefreshToken", "oauthAccessToken" to %I', runtime_role);
  elsif current_database() <> 'postgres' then
    raise exception 'Required identity runtime role is missing';
  end if;
end $$;
insert into "managedIdentitySchemaMigration" (version) values (6) on conflict (version) do nothing;
commit;

-- Additive, opt-in realm membership versioning and client logout outbox.
begin;
set local lock_timeout = '5s';
do $$
begin
  if not ((current_database()='identity_preview_runtime' and current_schema()='cloudflare_migration_fixture')
    or (current_database()='postgres' and current_user='postgres' and current_schema()='public')) then
    raise exception 'Scoped logout migration is limited to isolated preview';
  end if;
  if not exists (select 1 from "managedIdentitySchemaMigration" where version=7) then
    raise exception 'Identity migration 7 is required';
  end if;
end $$;
alter table "managedRealmMembership" add column if not exists version integer not null default 1 check (version > 0);
alter table "managedRealmMembership" add column if not exists "revokedAt" timestamptz;
create or replace function managed_membership_version() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
    new."revokedAt" := case when new.status='suspended' then clock_timestamp() else null end;
  elsif new.status is distinct from old.status then
    new.version := old.version + 1;
    new."revokedAt" := case when new.status='suspended' then clock_timestamp() else old."revokedAt" end;
  else
    new.version := old.version;
    new."revokedAt" := old."revokedAt";
  end if;
  return new;
end $$;
revoke all on function managed_membership_version() from public;
drop trigger if exists managed_membership_version_guard on "managedRealmMembership";
create trigger managed_membership_version_guard before insert or update on "managedRealmMembership"
  for each row execute function managed_membership_version();
create table if not exists "managedRealmLogoutOutbox" (
  id text primary key,
  "realmId" text not null references "managedRealm"(id),
  "userId" text not null references "user"(id),
  "clientId" text not null references "oauthClient"("clientId"),
  version integer not null check (version > 0),
  "revokedAt" timestamptz not null,
  "actorId" text not null references "user"(id),
  status text not null default 'pending' check (status in ('pending','delivered','superseded')),
  attempts integer not null default 0 check (attempts >= 0),
  "nextAttemptAt" timestamptz not null default now(),
  "leaseUntil" timestamptz,
  "leaseId" text,
  "lastError" text,
  "completedAt" timestamptz,
  unique ("realmId","userId","clientId",version)
);
create index if not exists managed_realm_logout_due on "managedRealmLogoutOutbox" ("nextAttemptAt") where status='pending';
revoke all on "managedRealmLogoutOutbox" from public;
do $$
begin
  if current_schema()='cloudflare_migration_fixture' and exists(select 1 from pg_roles where rolname='identity_eval_runtime') then
    grant select, insert, update on "managedRealmLogoutOutbox" to identity_eval_runtime;
  end if;
end $$;
insert into "managedIdentitySchemaMigration"(version) values(8) on conflict(version) do nothing;
commit;

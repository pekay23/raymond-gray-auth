begin;
set local lock_timeout = '5s';
create table if not exists "managedClientOperation" (
  id text primary key,
  "clientId" text not null,
  "actorId" text not null,
  action text not null check (action in ('rotate','update')),
  status text not null check (status in ('pending','completed','resolved')),
  "createdAt" timestamptz not null default now(),
  "resolvedAt" timestamptz,
  "resolvedBy" text,
  resolution text
);
create unique index if not exists "managedClientOperation_pending_client"
  on "managedClientOperation" ("clientId") where status='pending';
do $$ begin
  if exists (select 1 from pg_roles where rolname='raymond_auth_managed_runtime') then
    grant select, insert, update on "managedClientOperation" to raymond_auth_managed_runtime;
    grant select on "managedIdentitySchemaMigration" to raymond_auth_managed_runtime;
  elsif current_user = 'neondb_owner' then
    raise exception 'Required runtime role raymond_auth_managed_runtime does not exist';
  end if;
end $$;
insert into "managedIdentitySchemaMigration" (version) values (4) on conflict (version) do nothing;
commit;

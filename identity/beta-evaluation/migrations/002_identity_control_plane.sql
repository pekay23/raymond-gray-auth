begin;
create table if not exists "managedRealm" (
  id text primary key,
  slug text not null unique,
  name text not null,
  status text not null default 'active' check (status in ('active','suspended')),
  "createdBy" text not null references "user"(id) on delete restrict,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);

create table if not exists "managedRealmClient" (
  "realmId" text not null references "managedRealm"(id) on delete restrict,
  "clientId" text not null unique references "oauthClient"("clientId") on delete restrict,
  "createdBy" text not null references "user"(id) on delete restrict,
  "createdAt" timestamptz not null default now(),
  primary key ("realmId", "clientId")
);

create table if not exists "managedRealmMembership" (
  "realmId" text not null references "managedRealm"(id) on delete restrict,
  "userId" text not null references "user"(id) on delete restrict,
  status text not null default 'active' check (status in ('active','suspended')),
  "createdBy" text not null references "user"(id) on delete restrict,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  primary key ("realmId", "userId")
);

create table if not exists "managedIdentityAdmin" (
  "userId" text primary key references "user"(id) on delete restrict,
  "createdBy" text not null references "user"(id) on delete restrict,
  "createdAt" timestamptz not null default now()
);

create table if not exists "managedIdentityInvitation" (
  id text primary key,
  email text not null,
  name text not null,
  status text not null default 'pending' check (status in ('pending','accepted','revoked','expired')),
  "invitedBy" text not null references "user"(id) on delete restrict,
  "acceptedUserId" text references "user"(id) on delete restrict,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default now(),
  "acceptedAt" timestamptz,
  "revokedAt" timestamptz
);
create unique index if not exists "managedIdentityInvitation_pending_email_uidx" on "managedIdentityInvitation"(email) where status='pending';
create table if not exists "managedInvitationRealm" (
  "invitationId" text not null references "managedIdentityInvitation"(id) on delete restrict,
  "realmId" text not null references "managedRealm"(id) on delete restrict,
  primary key ("invitationId", "realmId")
);
create index if not exists "managedIdentityInvitation_email_status_idx" on "managedIdentityInvitation"(email,status,"expiresAt");

create table if not exists "managedIdentityAudit" (
  id text primary key,
  "actorId" text not null references "user"(id) on delete restrict,
  action text not null,
  "targetType" text not null,
  "targetId" text not null,
  purpose text not null default 'administration',
  outcome text not null check (outcome in ('success','denied')),
  "createdAt" timestamptz not null default now()
);
alter table "managedIdentityAudit" add column if not exists purpose text not null default 'administration';
create index if not exists "managedRealmMembership_user_idx" on "managedRealmMembership"("userId", status);
create index if not exists "managedIdentityAudit_created_idx" on "managedIdentityAudit"("createdAt" desc);

create table if not exists "managedIdentitySchemaMigration" (version integer primary key, "appliedAt" timestamptz not null default now());

-- Production Neon tables are created by neondb_owner while the application
-- connects through raymond_auth_managed_runtime. Keep administrative access
-- explicit, and keep audit history append-only for the runtime role.
revoke all on table "managedRealm", "managedRealmClient", "managedRealmMembership",
  "managedIdentityAdmin", "managedIdentityInvitation", "managedInvitationRealm",
  "managedIdentityAudit", "managedIdentitySchemaMigration" from public;
do $$
declare
  runtime_role name;
begin
  select rolname into runtime_role
  from pg_roles
  where rolname in ('raymond_auth_managed_runtime', 'identity_eval_runtime')
  order by case rolname when 'raymond_auth_managed_runtime' then 0 else 1 end
  limit 1;
  if runtime_role is not null then
    execute format('revoke all on table "managedRealm" from %I', runtime_role);
    execute format('revoke all on table "managedRealmClient" from %I', runtime_role);
    execute format('revoke all on table "managedRealmMembership" from %I', runtime_role);
    execute format('revoke all on table "managedIdentityAdmin" from %I', runtime_role);
    execute format('revoke all on table "managedIdentityInvitation" from %I', runtime_role);
    execute format('revoke all on table "managedInvitationRealm" from %I', runtime_role);
    execute format('revoke all on table "managedIdentityAudit" from %I', runtime_role);
    execute format('revoke all on table "managedIdentitySchemaMigration" from %I', runtime_role);
    execute format('grant select, insert, update on table "managedRealm" to %I', runtime_role);
    execute format('grant select, insert on table "managedRealmClient" to %I', runtime_role);
    execute format('grant select, insert, update on table "managedRealmMembership" to %I', runtime_role);
    execute format('grant select on table "managedIdentityAdmin" to %I', runtime_role);
    execute format('grant select, insert, update on table "managedIdentityInvitation" to %I', runtime_role);
    execute format('grant select, insert on table "managedInvitationRealm" to %I', runtime_role);
    execute format('grant select, insert on table "managedIdentityAudit" to %I', runtime_role);
  elsif current_user = 'neondb_owner' then
    raise exception 'Required runtime role raymond_auth_managed_runtime does not exist';
  end if;
end $$;

insert into "managedIdentitySchemaMigration" (version) values (2) on conflict (version) do nothing;
commit;

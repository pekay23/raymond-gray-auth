-- Add the lookup purpose to installations that already applied migration 002.
begin;
set local lock_timeout = '5s';
alter table "managedIdentityAudit" add column if not exists purpose text not null default 'administration';
insert into "managedIdentitySchemaMigration" (version) values (3) on conflict (version) do nothing;
commit;

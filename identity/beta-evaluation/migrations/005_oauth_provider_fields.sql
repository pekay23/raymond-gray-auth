-- Additive fields required by the pinned OAuth provider upgrade.
begin;
set local lock_timeout = '5s';
alter table "oauthClient" add column if not exists "idTokenSignedResponseAlg" text;
alter table "oauthResource" add column if not exists "accessTokenFormat" text;
insert into "managedIdentitySchemaMigration" (version) values (5) on conflict (version) do nothing;
commit;

#!/usr/bin/env bash
set -Eeuo pipefail

psql \
  --set=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=keycloak_db_password="$KEYCLOAK_DB_PASSWORD" <<'SQL'
CREATE ROLE keycloak_stage LOGIN PASSWORD :'keycloak_db_password';
SQL

psql \
  --set=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=provisioning_migration_password="$PROVISIONING_MIGRATION_PASSWORD" \
  --set=provisioning_runtime_password="$PROVISIONING_RUNTIME_PASSWORD" <<'SQL'
CREATE ROLE provisioning_migrator LOGIN PASSWORD :'provisioning_migration_password';
CREATE ROLE provisioning_runtime LOGIN PASSWORD :'provisioning_runtime_password';
ALTER DATABASE provisioning_stage OWNER TO provisioning_migrator;
GRANT CONNECT ON DATABASE provisioning_stage TO provisioning_runtime;
ALTER SCHEMA public OWNER TO provisioning_migrator;
SQL

psql \
  --set=ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --command "CREATE DATABASE keycloak_stage OWNER keycloak_stage;"

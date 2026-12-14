#!/usr/bin/env bash
# The official PG image runs this exactly once for this Compose project's new volume.
(
  set -euo pipefail
  : "${TRYOUT_RUNTIME_PASSWORD:?missing disposable runtime password}"
  psql -X -w -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v runtime_password="$TRYOUT_RUNTIME_PASSWORD" <<'SQL'
CREATE ROLE open_etf_tryout_runtime LOGIN PASSWORD :'runtime_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
REVOKE ALL ON DATABASE open_etf_tryout FROM PUBLIC;
GRANT CONNECT ON DATABASE open_etf_tryout TO open_etf_tryout_runtime;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
SQL
  psql -X -w --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v runtime_role=open_etf_tryout_runtime -f /opt/tryout/postgres-runtime.sql
)

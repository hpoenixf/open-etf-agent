#!/usr/bin/env bash
# Opt-in local/CI fixture. Never takes a connection string from the environment.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
suffix=$(openssl rand -hex 6)
database="owner_memory_${suffix}"
role="memory_fixture_${suffix}"
password=$(openssl rand -hex 24)
admin_password=$(openssl rand -hex 24)
container=$(POSTGRES_PASSWORD="$admin_password" docker run -d -e POSTGRES_PASSWORD -p 127.0.0.1::5432 pgvector/pgvector:1.0.0-pg17)
trap 'docker rm -fv "$container" >/dev/null' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
for ((i=0; i<60; i++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
binding=$(docker port "$container" 5432/tcp)
[[ "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || exit 1
port="${BASH_REMATCH[1]}"
admin() { docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
admin -d postgres -v db="$database" -v role="$role" -v pw="$password" <<'SQL'
CREATE ROLE :"role" LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"db";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"role";
SQL
printf "CREATE EXTENSION vector;\n" | admin -d "$database"
node --input-type=module -e 'import {ownerMemorySchema} from "./src/owner-memory/pg.mts";console.log(ownerMemorySchema)' | admin -d "$database"
admin -d "$database" -v role="$role" <<'SQL'
GRANT USAGE ON SCHEMA public TO :"role";
GRANT SELECT,INSERT,UPDATE ON TABLE public.owner_memory_records,public.owner_memory_revisions TO :"role";
SQL
# The fresh conversation uses the normal Workspace host and its compiled browser assets.
node scripts/build.mjs
# A test-only URL for the disposable database; this is not a platform DSN.
env -i PATH="$PATH" LANG=C OPEN_ETF_OWNER_MEMORY_TEST_PG_URL="postgresql://$role:$password@127.0.0.1:$port/$database" \
  node --test --test-reporter=spec test/owner-memory-postgres.test.mjs

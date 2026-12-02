#!/usr/bin/env bash
# Restart the disposable database while the original Runtime process is alive.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
[[ "$#" == 0 ]] || { echo 'This drill provisions its own database' >&2; exit 2; }
if [[ ${DOCKER_HOST:-unix:///var/run/docker.sock} != unix://* ]] ||
   [[ $(docker context inspect --format '{{(index .Endpoints "docker").Host}}') != unix://* ]]; then
  echo 'A local Docker engine is required for the isolated restart drill' >&2
  exit 2
fi
schema=scripts/deploy/postgres-runtime.sql
fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-runtime-restart.XXXXXXXX")
container= holder=
cleanup() {
  if [[ -n "$holder" ]] && kill -0 "$holder" 2>/dev/null; then
    kill "$holder" 2>/dev/null || true
    wait "$holder" 2>/dev/null || true
  fi
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
suffix=$(openssl rand -hex 6)
role="runtime_$suffix" migration="migration_$suffix" database="restart_$suffix"
app_password=$(openssl rand -hex 24)
bootstrap_password=$(openssl rand -hex 24)
if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::add-mask::%s\n' "$app_password" "$bootstrap_password"; fi
container=$(POSTGRES_PASSWORD="$bootstrap_password" docker run -d -e POSTGRES_PASSWORD \
  -p 127.0.0.1::5432 postgres:17)
locate_server() {
  local attempt endpoint
  for ((attempt=0; attempt<60; attempt++)); do
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
    sleep 1
  done
  docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres
  endpoint=$(docker port "$container" 5432/tcp)
  [[ $endpoint =~ ^127\.0\.0\.1:([0-9]+)$ ]] || { echo 'Unexpected test port binding' >&2; return 1; }
  url="postgresql://$role:$app_password@127.0.0.1:${BASH_REMATCH[1]}/$database"
}
locate_server
admin_psql() { docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
admin_psql -d postgres -v runtime="$role" -v migration="$migration" -v pw="$app_password" -v db="$database" <<'SQL'
CREATE ROLE :"migration" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE :"runtime" LOGIN PASSWORD :'pw' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"db" OWNER :"migration";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO :"runtime";
SQL
{
  printf '%s\n' 'SET ROLE :"migration";'
  cat "$schema"
} | admin_psql -d "$database" -v migration="$migration" -v runtime_role="$role"
owners=$(admin_psql -At -d "$database" -v migration="$migration" -v runtime="$role" <<'SQL'
SELECT n.nspowner = m.oid AND d.datdba = m.oid AND NOT m.rolcanlogin
  AND NOT (m.rolsuper OR m.rolcreatedb OR m.rolcreaterole OR m.rolreplication OR m.rolbypassrls)
  AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
  AND NOT pg_has_role(r.oid, m.oid, 'MEMBER')
FROM pg_namespace n, pg_database d, pg_roles m, pg_roles r
WHERE n.nspname='open_etf_runtime' AND d.datname=current_database() AND m.rolname=:'migration' AND r.rolname=:'runtime';
SQL
)
[[ "$owners" == t ]] || { echo 'Migration and runtime owner separation failed' >&2; exit 1; }
echo 'Candidate schema installed by a NOLOGIN migration owner; runtime login has no membership'

fixture_env=(env -i "PATH=$PATH" LANG=C "TMPDIR=$fixture_dir")
fixture=scripts/acceptance/v118-server-restart.mjs
"${fixture_env[@]}" OPEN_ETF_TEST_POSTGRES_URL="$url" node "$fixture" hold "$fixture_dir" "cold-$suffix" \
  >"$fixture_dir/holder.out" 2>&1 &
holder=$!
for ((attempt=0; attempt<450; attempt++)); do
  if [[ -f "$fixture_dir/frozen.json" ]]; then break; fi
  if ! kill -0 "$holder" 2>/dev/null; then break; fi
  sleep 0.1
done
if [[ ! -f "$fixture_dir/frozen.json" ]]; then
  awk '/^Restart fixture /' "$fixture_dir/holder.out"
  echo 'The live Runtime did not establish the original receipts' >&2
  exit 1
fi
docker restart "$container" >/dev/null
locate_server
"${fixture_env[@]}" OPEN_ETF_TEST_POSTGRES_URL="$url" node "$fixture" cold "$fixture_dir" "cold-$suffix"
touch "$fixture_dir/cold-finished"
wait "$holder"
holder=
awk '/^Original process stayed alive/' "$fixture_dir/holder.out"

# The existing qualification helper provisions a different fresh database,
# supplies only its fixture URL and rejects partially skipped TAP suites.
source scripts/acceptance/v118-project-restore.sh
qualify_added_case profiles test/v118-hosted-profiles.test.mjs
grep -Fqx '# tests 2' "$fixture_dir/profiles.tap"
echo 'Both hosted profile cases passed in their own migrated database'

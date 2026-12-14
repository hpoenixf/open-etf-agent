#!/usr/bin/env bash
# Bootstrap a single disposable database. One optional local commit adds a second source measurement.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
cold=false
if [[ ${1:-} == --cold-snapshot ]]; then
  cold=true
  shift
  if (($#)); then echo 'The cold snapshot samples the current checkout' >&2; exit 2; fi
fi
if (($# > 1)) || [[ -n "${1:-}" && ! $1 =~ ^[0-9a-f]{40}$ ]]; then
  echo 'Pass at most one full comparison commit' >&2
  exit 2
fi
if [[ -n "${1:-}" ]]; then git cat-file -e "$1^{commit}"; fi
work=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-history.XXXXXXXX")
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
suffix=$(openssl rand -hex 6)
role="runtime_$suffix"
database="qualification_$suffix"
app_password=$(openssl rand -hex 24)
bootstrap_password=$(openssl rand -hex 24)
if [[ ${GITHUB_ACTIONS:-} == true ]]; then printf '::add-mask::%s\n' "$app_password" "$bootstrap_password"; fi
container=$(POSTGRES_PASSWORD="$bootstrap_password" docker run -d -e POSTGRES_PASSWORD \
  -p 127.0.0.1::5432 postgres:17 -c shared_preload_libraries=pg_stat_statements)
for ((attempt=0; attempt<60; attempt++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then break; fi
  sleep 1
done
docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres
endpoint=$(docker port "$container" 5432/tcp)
if [[ ! $endpoint =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then exit 1; fi
url="postgresql://$role:$app_password@127.0.0.1:${BASH_REMATCH[1]}/$database"
admin() { docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"; }
admin -d postgres -v app_role="$role" -v app_password="$app_password" -v fixture_db="$database" <<'SQL'
CREATE ROLE :"app_role" LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"fixture_db";
REVOKE ALL ON DATABASE :"fixture_db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"fixture_db" TO :"app_role";
SQL
admin -d "$database" -v runtime_role="$role" -f - < scripts/deploy/postgres-runtime.sql
if [[ "$cold" == true ]]; then
  admin -d "$database" -c 'CREATE EXTENSION pg_stat_statements SCHEMA public'
  echo "Cold snapshot source $(git rev-parse HEAD)"
  env -i PATH="$PATH" LANG=C TMPDIR="$work" OPEN_ETF_TEST_POSTGRES_URL="$url" \
    node scripts/acceptance/v118-cold-snapshot.mjs
  exit
fi
admin -d "$database" -v app_role="$role" -f - < scripts/acceptance/v118-admission-history.sql
measure() {
  echo "Admission history source $1"
  shift
  env -i PATH="$PATH" LANG=C TMPDIR="$work" OPEN_ETF_TEST_POSTGRES_URL="$url" \
    node scripts/acceptance/v118-admission-history.mjs "$@"
}
if [[ -n "${1:-}" ]]; then
  mkdir "$work/prior"
  git archive "$1" | tar -x -C "$work/prior"
  ln -s "$PWD/node_modules" "$work/prior/node_modules"
  measure "$1" "$work/prior" --pinned-archive
fi
measure "$(git rev-parse HEAD)" "$PWD"

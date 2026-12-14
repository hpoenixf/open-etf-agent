#!/usr/bin/env bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")/../.."

# The real Workspace fixture serves generated browser modules from dist/browser.
node scripts/browser-assets.mjs --write

# Provision only this disposable database. Ignore application/database variables
# inherited from the shell and never accept an existing database URL.
mkdir -p test-output
fixture_dir=$(mktemp -d "$PWD/test-output/jaeger-pg-fixture.XXXXXXXX")
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
runtime_password=$(openssl rand -hex 24)
bootstrap_password=$(openssl rand -hex 24)
container=$(POSTGRES_PASSWORD="$bootstrap_password" docker run --detach \
  -e POSTGRES_PASSWORD -p 127.0.0.1::5432 postgres:17)
ready=0
for ((attempt=0; attempt<60; attempt++)); do
  if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then ready=1; break; fi
  sleep 1
done
if ((!ready)); then echo 'Disposable PostgreSQL did not become ready' >&2; exit 1; fi
socket=$(docker port "$container" 5432/tcp)
[[ "$socket" =~ ^127\.0\.0\.1:([0-9]+)$ ]] || exit 1
url="postgresql://jaeger_runtime:$runtime_password@127.0.0.1:${BASH_REMATCH[1]}/jaeger_fixture"
admin_psql() {
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@" \
    >"$fixture_dir/provision.log" 2>&1
}
admin_psql -d postgres -v runtime_password="$runtime_password" <<'SQL'
CREATE ROLE jaeger_runtime LOGIN PASSWORD :'runtime_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE jaeger_fixture;
REVOKE ALL ON DATABASE jaeger_fixture FROM PUBLIC;
GRANT CONNECT ON DATABASE jaeger_fixture TO jaeger_runtime;
SQL
run_fixture() {
  local status=0
  env -i PATH="$PATH" HOME="$fixture_dir" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_TEST_POSTGRES_URL="$url" \
    node --test-reporter=tap "$3" "$1" >"$fixture_dir/tests.tap" 2>&1 || status=$?
  awk '/^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^(not )?ok [0-9]+ - /' "$fixture_dir/tests.tap"
  if ((status)); then return "$status"; fi
  awk -v expected="$2" '
    /^# tests [0-9]+$/ { tests=$3 }
    /^# pass [0-9]+$/ { passed=$3 }
    END { exit !(tests == expected && passed == expected) }
  ' "$fixture_dir/tests.tap"
}
admin_psql -d jaeger_fixture -v runtime_role=jaeger_runtime -f - < scripts/deploy/postgres-runtime.sql
run_fixture missing-addon 1 test/fixtures/jaeger-receipts-postgres.mjs
admin_psql -d jaeger_fixture -v runtime_role=jaeger_runtime -f - < scripts/deploy/postgres-jaeger-receipts.sql
run_fixture ready 4 test/fixtures/jaeger-receipts-postgres.mjs
admin_psql -d jaeger_fixture -v runtime_role=jaeger_runtime -f - < scripts/deploy/postgres-daily-watch.sql
run_fixture ready 3 test/fixtures/jaeger-owner-postgres.mjs
run_fixture ready 4 test/fixtures/gui-jaeger-postgres.mjs

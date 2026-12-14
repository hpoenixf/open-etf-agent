#!/usr/bin/env bash
# Opt-in local/CI fixture. Never takes a connection string from the environment.
set -euo pipefail
umask 077
tests=(test/home-recommendations-postgres.test.mjs)
browser_env=()
if [[ -n ${GUI_HOME_PLAYWRIGHT:-} || -n ${GUI_HOME_CHROMIUM:-} ]]; then
  : "${GUI_HOME_PLAYWRIGHT:?Set GUI_HOME_PLAYWRIGHT and GUI_HOME_CHROMIUM together}"
  : "${GUI_HOME_CHROMIUM:?Set GUI_HOME_PLAYWRIGHT and GUI_HOME_CHROMIUM together}"
  browser_env=("GUI_HOME_PLAYWRIGHT=$GUI_HOME_PLAYWRIGHT" "GUI_HOME_CHROMIUM=$GUI_HOME_CHROMIUM")
  tests+=(test/home-recommendations-owner-e2e.test.mjs)
fi
run_home_tests() {
  local url=$1
  # Test-only URL and explicitly requested local browser paths. No host variables or keys.
  env -i PATH="$PATH" LANG=C OPEN_ETF_HOME_TEST_PG_URL="$url" "${browser_env[@]}" \
    node --no-experimental-sqlite --test --test-reporter=spec "${tests[@]}"
}
cd "$(git rev-parse --show-toplevel)"
suffix=$(openssl rand -hex 6)
database="home_rec_${suffix}"
role="home_fixture_${suffix}"
password=$(openssl rand -hex 24)
admin_password=$(openssl rand -hex 24)
container=$(POSTGRES_PASSWORD="$admin_password" docker run -d -e POSTGRES_PASSWORD -p 127.0.0.1::5432 postgres:17)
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
admin -d "$database" -v runtime_role="$role" < scripts/deploy/postgres-runtime.sql
admin -d "$database" -v runtime_role="$role" < scripts/deploy/postgres-daily-watch.sql
node --input-type=module -e 'import {homeRecommendationMigration} from "./src/home-recommendations/postgres.mts";console.log(homeRecommendationMigration + ";")' | admin -d "$database"
admin -d "$database" -v role="$role" <<'SQL'
GRANT USAGE ON SCHEMA public TO :"role";
GRANT SELECT,INSERT,UPDATE ON TABLE public.home_recommendation_feeds TO :"role";
SQL
run_home_tests "postgresql://$role:$password@127.0.0.1:$port/$database"

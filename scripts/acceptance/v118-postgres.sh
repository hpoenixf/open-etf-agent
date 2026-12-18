#!/usr/bin/env bash
set -euo pipefail
umask 077

# This qualification owns its database and accepts no external connection string.
cd "$(git rev-parse --show-toplevel)"
mode=${1:-qualify}
if [[ "$mode" == --workspace-artifact ]]; then
  [[ $# == 2 ]] || { echo 'Supply the extracted Workspace artifact directory' >&2; exit 2; }
  workspace_artifact=$(realpath "$2")
elif (( $# > 1 )) || [[ "$mode" != qualify && "$mode" != --restore-project && "$mode" != --async-http-gate && "$mode" != --async-running-http-gate && "$mode" != --async-owner-http-gate && "$mode" != --async-openai-http-gate ]]; then
  echo 'Usage: v118-postgres.sh [--workspace-artifact DIR | --restore-project | --async-http-gate | --async-running-http-gate | --async-owner-http-gate | --async-openai-http-gate]' >&2
  exit 2
fi
schema=scripts/deploy/postgres-runtime.sql
if [[ "$mode" == --workspace-artifact ]]; then
  schema="$workspace_artifact/dist/scripts/deploy/postgres-runtime.sql"
fi
test_files=(test/postgres-default-cancellation.test.mjs test/v118-driver-commit-ack.test.mjs test/v118-role-immutability.test.mjs test/postgres-runtime*.test.mjs test/postgres-publication-restart.test.mjs test/postgres-http-restart.test.mjs test/project-postgres-composition.test.mjs test/local-gui-scheduled-worker-role.test.mjs test/local-gui-daily-watch.test.mjs test/local-gui-daily-digest.test.mjs test/local-gui-daily-continuity.test.mjs test/daily-brief-web-recovery.test.mjs test/research-follow-ups-postgres.test.mjs test/daily-brief-budget.test.mjs test/daily-web-url-refusal.test.mjs test/exa-http-discovery.test.mjs test/local-gui-linked-pdf.test.mjs test/local-gui-material-preflight.test.mjs test/owner-recent-context-http.test.mjs test/scheduled-smtp-daily.test.mjs test/research-intent-persistence.test.mjs)
required=("$schema" scripts/deploy/postgres-request-usage.sql scripts/deploy/postgres-answer-feedback.sql scripts/deploy/postgres-research-follow-ups.sql "${test_files[@]}")
if [[ "$mode" == --restore-project ]]; then
  required=("$schema" scripts/acceptance/v118-project-restore.sh scripts/acceptance/v118-project-restore.mjs)
fi
for file in "${required[@]}"; do
  if [[ ! -f "$file" ]]; then
    printf 'Missing qualification input: %s\n' "$file" >&2
    exit 1
  fi
done

fixture_dir=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-pg.XXXXXXXX")
container=
cleanup() {
  if [[ -n "$container" ]]; then docker rm -fv "$container" >/dev/null 2>&1 || true; fi
  rm -rf -- "$fixture_dir"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

suffix=$(openssl rand -hex 6)
role="runtime_$suffix"
database="qualification_$suffix"
app_password=$(openssl rand -hex 24)
bootstrap_password=$(openssl rand -hex 24)
container=$(POSTGRES_PASSWORD="$bootstrap_password" docker run -d \
  -e POSTGRES_PASSWORD -p 127.0.0.1::5432 postgres:17)
wait_for_server() {
  local attempt
  for ((attempt=0; attempt<60; attempt++)); do
    # The Docker entrypoint uses a socket-only server while initializing.
    if docker exec "$container" pg_isready -q -h 127.0.0.1 -U postgres; then return 0; fi
    sleep 1
  done
  echo 'PostgreSQL did not become ready on the isolated loopback port' >&2
  return 1
}
wait_for_server
fixture_endpoint() {
  local binding
  binding=$(docker port "$container" 5432/tcp)
  if [[ ! "$binding" =~ ^127\.0\.0\.1:([0-9]+)$ ]]; then
    echo 'Unexpected PostgreSQL port binding' >&2
    return 1
  fi
  url="postgresql://$role:$app_password@127.0.0.1:${BASH_REMATCH[1]}/$database"
}
fixture_endpoint
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  printf '::add-mask::%s\n' "$bootstrap_password" "$app_password"
fi
admin_psql() {
  docker exec -i "$container" psql -X -q -v ON_ERROR_STOP=1 -U postgres "$@"
}
admin_psql -d postgres -v app_role="$role" -v app_password="$app_password" -v fixture_db="$database" <<'SQL'
CREATE ROLE :"app_role" LOGIN PASSWORD :'app_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE DATABASE :"fixture_db";
REVOKE ALL ON DATABASE :"fixture_db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"fixture_db" TO :"app_role";
SQL
admin_psql -d "$database" -v runtime_role="$role" -f - < "$schema"
run_workspace_quickstart() {
  local status=0
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_TEST_POSTGRES_URL="$url" \
    node scripts/ci/workspace-postgres-smoke.mjs "$@" >"$fixture_dir/workspace-quickstart.log" 2>&1 || status=$?
  if ((status)); then
    # Keep one known stage/code after fixture deletion; never echo raw diagnostics.
    awk '
      /^Workspace PostgreSQL quickstart failure: stage=(warm-workspace|cold-workspace) code=browser-asset-(status|mime|bytes|graph) asset=\/([a-z0-9][a-z0-9._\/-]*[.]mjs)?$/ && length($0) <= 400 {
        print; found=1; exit
      }
      /^Workspace PostgreSQL quickstart failure: stage=(setup|warm-start|warm-workspace|submit|settle|warm-report|cold-start|cold-workspace|cold-report|cold-state|duplicate|storage-check|cleanup) code=(timeout|check-failed|unclassified)$/ {
        print; found=1; exit
      }
      END { exit !found }
    ' "$fixture_dir/workspace-quickstart.log" >&2 || \
      echo 'Workspace PostgreSQL quickstart failure: stage=process code=unclassified' >&2
    return "$status"
  fi
  awk '/^\{"artifact":(true|false),"backend":"postgres@1","originalReportReadBack":true,"providerCalls":0\}$/ { receipt=$0; seen++ } END { if (seen != 1) exit 1; print receipt }' \
    "$fixture_dir/workspace-quickstart.log" || {
      echo 'Workspace PostgreSQL quickstart failure: stage=receipt code=check-failed' >&2
      return 1
    }
}
if [[ "$mode" == --workspace-artifact ]]; then
  run_workspace_quickstart "$workspace_artifact"
  exit
fi
if [[ "$mode" == --restore-project ]]; then
  # The restore drill reuses only this freshly provisioned container and role.
  source scripts/acceptance/v118-project-restore.sh
  restore_project_checkpoint
  exit
fi
# The explicit PG ingress must succeed with the addon and refuse to create a
# Project before it is installed. Run this against the actual isolated database.
check_workspace_startup() {
  local status=0
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_TEST_POSTGRES_URL="$url" \
    node --test-reporter=tap test/fixtures/workspace-postgres-startup.mjs "$1" \
    >"$fixture_dir/workspace-startup.tap" 2>&1 || status=$?
  awk '/^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^not ok [0-9]+ - /' \
    "$fixture_dir/workspace-startup.tap"
  if ((status)); then
    echo "Workspace and Worker PostgreSQL startup check failed: $1" >&2
    return "$status"
  fi
  awk '
    /^# tests [0-9]+$/ { tests=$3 }
    /^# pass [0-9]+$/ { passed=$3 }
    END { exit !(tests == 1 && passed == 1) }
  ' "$fixture_dir/workspace-startup.tap"
}
if [[ "$mode" == qualify ]]; then check_workspace_startup missing-daily-schema; fi
admin_psql -d "$database" -v runtime_role="$role" -f - < scripts/deploy/postgres-daily-watch.sql
admin_psql -d "$database" -v runtime_role="$role" -f - < scripts/deploy/postgres-research-follow-ups.sql
admin_psql -d "$database" -v runtime_role="$role" -f - < scripts/deploy/postgres-request-usage.sql
admin_psql -d "$database" -v runtime_role="$role" -f - < scripts/deploy/postgres-answer-feedback.sql
if [[ "$mode" == qualify ]]; then check_workspace_startup ready; fi
if [[ "$mode" == qualify ]]; then run_workspace_quickstart; fi
if [[ "$mode" == --async-http-gate || "$mode" == --async-running-http-gate || "$mode" == --async-owner-http-gate || "$mode" == --async-openai-http-gate ]]; then
  # This narrow gate owns the same isolated database. The baseline suite must
  # not turn green on its behalf when this specific test is unregistered.
  gate_name='the real GUI responds to an independent history request while cancel waits on a Session lock'
  gate_flag=OPEN_ETF_TEST_ASYNC_HTTP_GATE
  if [[ "$mode" == --async-running-http-gate ]]; then
    gate_name='the real GUI responds to independent history while cancelling a running turn under a Session lock'
    gate_flag=OPEN_ETF_TEST_ASYNC_RUNNING_HTTP_GATE
  elif [[ "$mode" == --async-owner-http-gate || "$mode" == --async-openai-http-gate ]]; then
    gate_name='Owner freeform history remains responsive while a new turn waits on its Admission owner'
    gate_flag=OPEN_ETF_TEST_ASYNC_OWNER_HTTP_GATE
  fi
  gate_result=0
  openai_first=0
  if [[ "$mode" == --async-openai-http-gate ]]; then openai_first=1; fi
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" \
    OPEN_ETF_TEST_POSTGRES_URL="$url" "$gate_flag=1" OPEN_ETF_TEST_OWNER_OPENAI_FIRST="$openai_first" \
    node --test --test-reporter=tap --test-name-pattern="^$gate_name$" \
    test/postgres-http-restart.test.mjs >"$fixture_dir/http-gate.tap" 2>&1 || gate_result=$?
  awk '/^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^(not )?ok [0-9]+ - /' \
    "$fixture_dir/http-gate.tap"
  awk '/^# owner_http_timing_ms \{"baselineMs":\[[0-9]+,[0-9]+,[0-9]+\],"heldMs":[0-9]+,"historyMs":[0-9]+,"completedWhileLocked":(true|false),"waitingAtRelease":(true|false)\}$/' \
    "$fixture_dir/http-gate.tap"
  awk '/^# owner_fifo_history_ms [0-9]+$|^# owner_final_dispatch_history_ms [0-9]+$/' "$fixture_dir/http-gate.tap"
  if ((openai_first)); then
    awk '/^# owner_http_first_hop openai-responses posts=1$/' "$fixture_dir/http-gate.tap"
  fi
  if ((gate_result)); then
    # Only print fixed failure descriptions, never the raw TAP or database URL.
    if grep -Fq 'independent history must respond before release of the first request’s lock' "$fixture_dir/http-gate.tap"; then
      echo 'HTTP cancellation gate: independent history timed out while the Session lock was held' >&2
    elif grep -Fq 'first confirm that the real HTTP cancellation is waiting in PostgreSQL' "$fixture_dir/http-gate.tap"; then
      echo 'HTTP cancellation gate: did not observe cancellation waiting in PostgreSQL' >&2
    elif grep -Fq 'final dispatch and same-run Cancel blocked independent history for 1.5 seconds' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: same-run Cancel blocked independent history during final dispatch' >&2
    elif grep -Fq 'did not see final dispatch wait on the held ticket' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: the final dispatch did not reach the held ticket' >&2
    elif grep -Fq 'same-run Cancel did not reach the Web handler' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: same-run Cancel did not enter the Web handler' >&2
    elif grep -Fq 'dispatch must hold the real Session fence' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: final dispatch did not hold the expected Session lock' >&2
    elif grep -Fq 'independent history exceeded 1.5 seconds under the Admission lock' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: independent history exceeded 1.5 seconds while the Admission lock was held' >&2
    elif grep -Fq 'selected lock scope did not own prior turn' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: the prior turn was not settled by the selected Admission owner' >&2
    elif grep -Fq 'did not observe a real Owner request waiting on the Admission lock' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: did not observe a new Owner request waiting on the Admission lock' >&2
    elif grep -Fq 'independent history exceeded 1.5 seconds during FIFO acquisition' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: independent history exceeded 1.5 seconds during FIFO acquisition' >&2
    elif grep -Fq 'the FIFO ticket was not durably queued before locking' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: did not observe the independent request queued before locking' >&2
    elif grep -Fq 'did not observe the queued FIFO writer waiting on its lock' "$fixture_dir/http-gate.tap"; then
      echo 'Owner HTTP gate: PostgreSQL did not report FIFO lock contention' >&2
    else
      echo 'HTTP gate: failed without reaching a classified lock assertion' >&2
    fi
    exit "$gate_result"
  fi
  awk -v name="$gate_name" '
    /^ok [0-9]+ - / {
      line=$0
      sub(/^ok [0-9]+ - /, "", line)
      if (line == name) named++
    }
    /^# tests [0-9]+$/ { tests=$3 }
    /^# pass [0-9]+$/ { passed=$3 }
    END { exit !(tests == 1 && passed == 1 && named == 1) }
  ' "$fixture_dir/http-gate.tap" || {
    echo 'The required PostgreSQL HTTP case did not pass' >&2
    exit 1
  }
  printf 'Verified PostgreSQL HTTP gate %s at %s\n' "$mode" "$(git rev-parse HEAD)"
  exit
fi

admin_psql -d "$database" -v app_role="$role" <<'SQL'
CREATE SCHEMA fixture_probe;
CREATE TABLE fixture_probe.commits (id integer PRIMARY KEY);
GRANT USAGE ON SCHEMA fixture_probe TO :"app_role";
GRANT INSERT, SELECT ON fixture_probe.commits TO :"app_role";
-- Only these temporary, scope-specific records can interrupt an owner transaction.
CREATE TABLE fixture_probe.faults (
  scope text PRIMARY KEY,
  phase text NOT NULL CHECK (phase IN ('cancel', 'release'))
);
GRANT SELECT, INSERT, DELETE ON fixture_probe.faults TO :"app_role";
CREATE FUNCTION fixture_probe.interrupt_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $fault$
BEGIN
  IF EXISTS (
    SELECT 1 FROM fixture_probe.faults AS f
    WHERE f.scope = NEW.scope AND f.phase = TG_ARGV[0]
  ) THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'synthetic transaction interruption';
  END IF;
  RETURN NEW;
END;
$fault$;
REVOKE ALL ON FUNCTION fixture_probe.interrupt_owner() FROM PUBLIC;
CREATE TRIGGER fixture_cancel BEFORE UPDATE OF status ON open_etf_runtime.runs
FOR EACH ROW WHEN (NEW.status = 'cancelled')
EXECUTE FUNCTION fixture_probe.interrupt_owner('cancel');
CREATE TRIGGER fixture_release BEFORE INSERT ON open_etf_runtime.local_releases
FOR EACH ROW EXECUTE FUNCTION fixture_probe.interrupt_owner('release');
SQL

test_node() {
  env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" OPEN_ETF_TEST_POSTGRES_URL="$url" OPEN_ETF_TEST_POSTGRES_FAULTS=1 node "$@"
}
test_node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { Client } from 'pg';
const client = new Client({connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL});
await client.connect();
try {
  const {rows: [row]} = await client.query(`
    SELECT current_setting('server_version') AS version,
      rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls OR
      has_database_privilege(current_user, current_database(), 'CREATE') OR
      has_schema_privilege(current_user, 'public', 'CREATE') AS privileged
    FROM pg_roles WHERE rolname = current_user
  `);
  assert.match(row.version, /^17\./);
  assert.equal(row.privileged, false);
  await client.query('BEGIN');
  await client.query('INSERT INTO fixture_probe.commits VALUES (1)');
  await client.query('COMMIT');
  console.log('PostgreSQL', row.version, 'low-privilege role committed');
} finally { await client.end(); }
JS
docker restart "$container" >/dev/null
wait_for_server
fixture_endpoint
test_node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {Client} from 'pg';
const client = new Client({connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL});
await client.connect();
try {
  const {rows} = await client.query('SELECT id FROM fixture_probe.commits');
  assert.deepEqual(rows, [{id: 1}]);
  console.log('Independent Node process read the committed row after the database restarted');
} finally { await client.end(); }
JS

readiness() {
  test_node --input-type=module - "$1" <<'JS'
import assert from 'node:assert/strict';
import {verifyPostgresRuntime} from './src/postgres/async-transaction.mts';
const check = () => verifyPostgresRuntime(process.env.OPEN_ETF_TEST_POSTGRES_URL);
if (process.argv[2] === 'ready') {
  assert.equal(await check(), undefined);
} else {
  await assert.rejects(check, error => error.code === 'POSTGRES_UNAVAILABLE');
}
JS
}
readiness ready
admin_psql -d "$database" -v app_role="$role" <<'SQL'
REVOKE UPDATE ON open_etf_runtime.requests FROM :"app_role";
SQL
readiness unavailable
admin_psql -d "$database" -v app_role="$role" <<'SQL'
GRANT UPDATE ON open_etf_runtime.requests TO :"app_role";
SQL
readiness ready
admin_psql -d "$database" -v app_role="$role" <<'SQL'
SELECT pg_get_serial_sequence('open_etf_runtime.requests', 'sequence') AS request_seq \gset
REVOKE USAGE ON SEQUENCE :request_seq FROM :"app_role";
SQL
readiness unavailable
admin_psql -d "$database" -v app_role="$role" <<'SQL'
SELECT pg_get_serial_sequence('open_etf_runtime.requests', 'sequence') AS request_seq \gset
GRANT USAGE ON SEQUENCE :request_seq TO :"app_role";
SQL
readiness ready
echo 'Readiness refused missing table UPDATE and identity sequence USAGE; both recovered after grant'

# Keep the raw reporter in the private temporary directory. Output assertions
# use names, counts, domain codes and source locations.
result=0
# The browser uses only its explicit test runner/executable and a disposable home.
# Do not leak the CI environment or provider settings into fixture processes.
env -i PATH="$PATH" LANG=C HOME="$fixture_dir" TMPDIR="$fixture_dir" \
  OPEN_ETF_TEST_POSTGRES_URL="$url" OPEN_ETF_TEST_POSTGRES_FAULTS=1 \
  GUI_PDF_PLAYWRIGHT="${GUI_PDF_PLAYWRIGHT:-}" GUI_PDF_CHROMIUM="${GUI_PDF_CHROMIUM:-}" \
  node --test --test-reporter=tap --test-concurrency=1 "${test_files[@]}" >"$fixture_dir/tests.tap" 2>&1 || result=$?
awk '/^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^not ok [0-9]+ - /' "$fixture_dir/tests.tap"
# Only emit the fixture's aggregate latency measurements, not request or SQL logs.
awk '/^# open_etf_event_loop \{"postgresDelayMs":[0-9]+,"unrelatedRequestAfterMs":[0-9]+,"asyncControlMs":[0-9]+,"runtimeStorageMs":[0-9]+\}$/' "$fixture_dir/tests.tap"
if ((result)); then
  awk '/^# open_etf_dispatch_fence [A-Z][A-Z0-9_]+$/ && length($0) <= 96' "$fixture_dir/tests.tap"
  awk '
    /^not ok [0-9]+ - / { failure=1; next }
    /^ok [0-9]+ - / || /^1\.\./ { failure=0 }
    failure && /^[[:space:]]+(code|error):/ {
      value=$0
      sub(/^[[:space:]]+(code|error):[[:space:]]*/, "", value)
      gsub(/[\047"]/, "", value)
      if (value ~ /^[A-Z][A-Z0-9_]*$/ && length(value) <= 70) print "  code " value
    }
    failure && match($0, /(^|[ (\/])(test|src)\/([A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.mjs:[0-9]+(:[0-9]+)?/) {
      path=substr($0,RSTART,RLENGTH)
      sub(/^[ (\/]/, "", path)
      if (!seen[path]++) print "  at " path
    }
  ' "$fixture_dir/tests.tap"
  exit "$result"
fi
awk '
  /^# tests [0-9]+$/ { tests=$3 }
  /^# pass [0-9]+$/ { passed=$3 }
  END { exit !(tests > 0 && passed == tests) }
' "$fixture_dir/tests.tap"
# The standalone reminders have a different role and do not use the
# Workspace runtime connection. Preserve real interruption and confirmation
# coverage in this existing, disposable PostgreSQL qualification.
reminder_role="reminder_$suffix"
reminder_password=$(openssl rand -hex 24)
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
  printf '::add-mask::%s\n' "$reminder_password"
fi
admin_psql -d "$database" -v reminder_role="$reminder_role" -v reminder_password="$reminder_password" -v fixture_db="$database" <<'SQL'
CREATE ROLE :"reminder_role" LOGIN PASSWORD :'reminder_password' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT CONNECT ON DATABASE :"fixture_db" TO :"reminder_role";
SQL
admin_psql -d "$database" -v reminder_role="$reminder_role" -f - < scripts/deploy/postgres-local-reminders.sql
reminder_url="postgresql://$reminder_role:$reminder_password@${url#*@}"
reminder_result=0
env -i PATH="$PATH" LANG=C TMPDIR="$fixture_dir" \
  OPEN_ETF_TEST_REMINDERS_POSTGRES_URL="$reminder_url" \
  node --test --test-reporter=tap --test-concurrency=1 \
  test/action-reminders-cli.test.mjs test/action-confirmation-cli.test.mjs test/action-confirmation-interrupt.test.mjs \
  >"$fixture_dir/reminders.tap" 2>&1 || reminder_result=$?
awk '/^# (tests|pass|fail|cancelled|skipped|todo) [0-9]+$/ || /^not ok [0-9]+ - /' "$fixture_dir/reminders.tap"
if ((reminder_result)); then exit "$reminder_result"; fi
awk '
  /^# tests [0-9]+$/ { tests=$3 }
  /^# pass [0-9]+$/ { passed=$3 }
  END { exit !(tests > 0 && passed == tests) }
' "$fixture_dir/reminders.tap"
printf 'Verified commit %s\n' "$(git rev-parse HEAD)"

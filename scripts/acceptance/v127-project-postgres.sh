#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${V127_PG_BIN:?Set V127_PG_BIN to the PostgreSQL 17 binary directory}"
V127_NODE=${V127_NODE:-node}
V127_PORT=${V127_PORT:-55427}
V127_REPO=$(cd "$(dirname "$0")/../.." && pwd -P)
V127_DATA=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-v127-pg.XXXXXXXX")
V127_STARTED=0
cleanup() {
  local result=$?
  if [ "$V127_STARTED" = 1 ]; then "$V127_PG_BIN/pg_ctl" -D "$V127_DATA/cluster" -m immediate -w stop >/dev/null 2>&1 || true; fi
  if [ "$result" = 0 ] && [ "${V127_KEEP_DATA:-0}" != 1 ]; then rm -rf -- "$V127_DATA";
  else printf 'Retained isolated acceptance state: %s\n' "$V127_DATA"; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mkdir "$V127_DATA/cluster"
"$V127_PG_BIN/initdb" -D "$V127_DATA/cluster" -A trust --no-locale --encoding=UTF8 > "$V127_DATA/initdb.log"
"$V127_PG_BIN/pg_ctl" -D "$V127_DATA/cluster" -l "$V127_DATA/postgres.log" -o "-h 127.0.0.1 -k '' -p $V127_PORT" -w start
V127_STARTED=1
cd "$V127_REPO"
V127_ADMIN=$(id -un)
V127_DB=v127_qualification
V127_PROJECT_ROLE=v127_project_runtime
V127_QUEUE_ROLE=v127_queue_runtime
export V127_BOOTSTRAP_URL="postgresql://$V127_ADMIN@127.0.0.1:$V127_PORT/postgres"
export V127_BOOTSTRAP_DATABASE_URL="postgresql://$V127_ADMIN@127.0.0.1:$V127_PORT/$V127_DB"
# The embedded distribution contains no psql. Execute the original migration
# bytes through its existing pg dependency, replacing only psql's fixed role
# variable and single error-control directive. This is test bootstrap only.
"$V127_NODE" --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Client} from 'pg';
const client=new Client({connectionString:process.env.V127_BOOTSTRAP_URL});
await client.connect();
try{
  for(const sql of [
    'CREATE ROLE v127_project_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    'CREATE ROLE v127_queue_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
    'CREATE DATABASE v127_qualification',
    'REVOKE ALL ON DATABASE v127_qualification FROM PUBLIC',
    'GRANT CONNECT ON DATABASE v127_qualification TO v127_project_runtime,v127_queue_runtime'
  ])await client.query(sql);
}finally{await client.end();}
const source=await readFile('scripts/deploy/postgres-runtime.sql');
const text=source.toString('utf8');
assert.deepEqual(text.split('\n').filter(line=>line.startsWith('\\')),['\\set ON_ERROR_STOP on']);
const sql=text.replace('\\set ON_ERROR_STOP on\n','').replaceAll(':"runtime_role"','"v127_project_runtime"');
const migration=new Client({connectionString:process.env.V127_BOOTSTRAP_DATABASE_URL});
await migration.connect();
try{await migration.query(sql);}finally{await migration.end();}
console.log(JSON.stringify({migration:'scripts/deploy/postgres-runtime.sql',sha256:createHash('sha256').update(source).digest('hex'),originalSchema:true}));
JS
# The existing explicit init is the migration-owner operation. Runtime commands
# below never use this bootstrap connection or create their own schema.
SCHEDULE_DELIVERY_DATABASE_URL="postgresql://$V127_ADMIN@127.0.0.1:$V127_PORT/$V127_DB" \
  "$V127_NODE" src/schedule-delivery/cli.mjs init --workspace synthetic-composed-owner --journal "$V127_DATA/journal"
"$V127_NODE" --input-type=module <<'JS'
import {Client} from 'pg';
const client=new Client({connectionString:process.env.V127_BOOTSTRAP_DATABASE_URL});await client.connect();
try{await client.query(`
  REVOKE CREATE ON SCHEMA public FROM PUBLIC;
  GRANT USAGE ON SCHEMA schedule_delivery TO v127_queue_runtime;
  GRANT SELECT,INSERT ON ALL TABLES IN SCHEMA schedule_delivery TO v127_queue_runtime;
  GRANT UPDATE ON schedule_delivery.tasks,schedule_delivery.occurrences,schedule_delivery.deliveries TO v127_queue_runtime;
  GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA schedule_delivery TO v127_queue_runtime;
`);}finally{await client.end();}
JS
export OPEN_ETF_AGENT_RUNTIME_STORE=postgres
export OPEN_ETF_AGENT_RUNTIME_DATABASE_URL="postgresql://$V127_PROJECT_ROLE@127.0.0.1:$V127_PORT/$V127_DB"
export SCHEDULE_DELIVERY_DATABASE_URL="postgresql://$V127_QUEUE_ROLE@127.0.0.1:$V127_PORT/$V127_DB"
export V127_COMPOSITION_ROOT="$V127_DATA"
export V127_COMPOSITION_CLUSTER="$V127_DATA/cluster"
export V127_PG_BIN
"$V127_NODE" --version
"$V127_PG_BIN/postgres" --version
# Only the fixture that creates and drops its own randomized queue schemas
# receives the isolated bootstrap URL. The process recovery scenario below
# and the Project API always use the restricted runtime roles.
SCHEDULE_DELIVERY_TEST_DATABASE_URL="$V127_BOOTSTRAP_DATABASE_URL" \
SCHEDULE_DELIVERY_TEST_DRIVER="$V127_REPO/node_modules/pg/lib/index.js" \
OPEN_ETF_TEST_POSTGRES_URL="$OPEN_ETF_AGENT_RUNTIME_DATABASE_URL" \
  "$V127_NODE" --test --test-reporter=tap --test-concurrency=1 \
    test/schedule-delivery-native.test.mjs test/schedule-delivery-adapter-contract.test.mjs \
    test/postgres-default-cancellation.test.mjs test/postgres-runtime-project-control.test.mjs
unset V127_BOOTSTRAP_URL V127_BOOTSTRAP_DATABASE_URL
"$V127_NODE" --test --test-reporter=tap --test-concurrency=1 \
  test/schedule-delivery-project-postgres.test.mjs test/scheduled-tasks-cli.test.mjs

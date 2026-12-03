#!/usr/bin/env bash
set -euo pipefail
umask 077
: "${V124_PG_BIN:?Set V124_PG_BIN to a PostgreSQL 17 bin directory}"
V124_NODE=${V124_NODE:-node}
V124_PORT=${V124_PORT:-55424}
V124_ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
V124_TEMP=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-v124-pg.XXXXXXXX")
V124_STARTED=0
cleanup() {
  if [ "$V124_STARTED" = 1 ]; then "$V124_PG_BIN/pg_ctl" -D "$V124_TEMP/cluster" -m immediate -w stop >/dev/null 2>&1 || true; fi
  if [ "${V124_KEEP_DATA:-0}" != 1 ]; then rm -rf -- "$V124_TEMP"; fi
}
trap cleanup EXIT INT TERM
"$V124_PG_BIN/initdb" -D "$V124_TEMP/cluster" -A trust --no-locale --encoding=UTF8 > "$V124_TEMP/initdb.log"
"$V124_PG_BIN/pg_ctl" -D "$V124_TEMP/cluster" -l "$V124_TEMP/postgres.log" -o "-h 127.0.0.1 -k '' -p $V124_PORT" -w start
V124_STARTED=1
V124_ADMIN=$(id -un)
export V124_TEST_BOOTSTRAP_URL="postgresql://$V124_ADMIN@127.0.0.1:$V124_PORT/postgres"
export V124_TEST_ADMIN_URL="postgresql://$V124_ADMIN@127.0.0.1:$V124_PORT/v124_delivery_fixture"
export V124_TEST_DATABASE_URL="postgresql://v124_runtime_fixture@127.0.0.1:$V124_PORT/v124_delivery_fixture"
export V124_TEST_ISOLATED=1
cd "$V124_ROOT"
"$V124_NODE" --input-type=module <<'JS'
import pg from 'pg';
const client = new pg.Client({connectionString:process.env.V124_TEST_BOOTSTRAP_URL});
await client.connect();
try {
  await client.query('CREATE ROLE v124_runtime_fixture LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS');
  await client.query('CREATE DATABASE v124_delivery_fixture');
  await client.query('REVOKE ALL ON DATABASE v124_delivery_fixture FROM PUBLIC');
  await client.query('GRANT CONNECT ON DATABASE v124_delivery_fixture TO v124_runtime_fixture');
} finally { await client.end(); }
JS
"$V124_NODE" --version
"$V124_PG_BIN/postgres" --version
if [ "$#" -gt 0 ]; then
  "$V124_NODE" --test --test-reporter=tap --test-concurrency=1 "$@"
else
  "$V124_NODE" --test --test-reporter=tap --test-concurrency=1 test/research-recovery-postgres.test.mjs
fi

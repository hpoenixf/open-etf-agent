#!/usr/bin/env bash
set -euo pipefail
# Only a fresh disposable cluster is started. Never consumes a hosted DB URL.
: "${V127_PG_BIN:?Set V127_PG_BIN to the directory containing initdb, postgres and pg_ctl}"
: "${V127_PG_DRIVER:?Set V127_PG_DRIVER to an installed node-postgres entry (pg/lib/index.js)}"
V127_NODE=${V127_NODE:-node}
V127_ROOT=$(cd "$(dirname "$0")/../.." && pwd -P)
V127_DATA=$(mktemp -d "${TMPDIR:-/tmp}/open-etf-v127.XXXXXX")
V127_PORT=${V127_PORT:-55427}
V127_STARTED=0
cleanup() {
  if [ "$V127_STARTED" = 1 ]; then "$V127_PG_BIN/pg_ctl" -D "$V127_DATA/cluster" -m immediate -w stop >/dev/null 2>&1 || true; fi
  if [ "${V127_KEEP_DATA:-0}" != 1 ]; then rm -rf "$V127_DATA"; fi
}
trap cleanup EXIT INT TERM
mkdir "$V127_DATA/cluster"
"$V127_PG_BIN/initdb" -D "$V127_DATA/cluster" -A trust --no-locale --encoding=UTF8 > "$V127_DATA/initdb.log"
# TCP loopback is portable to runners whose workspace mount disallows Unix sockets.
"$V127_PG_BIN/pg_ctl" -D "$V127_DATA/cluster" -l "$V127_DATA/postgres.log" -o "-h 127.0.0.1 -k '' -p $V127_PORT" -w start
V127_STARTED=1
export SCHEDULE_DELIVERY_TEST_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:$V127_PORT/postgres"
export SCHEDULE_DELIVERY_TEST_DRIVER="$V127_PG_DRIVER"
export SCHEDULE_DELIVERY_TEST_CLUSTER="$V127_DATA/cluster"
export SCHEDULE_DELIVERY_TEST_PG_BIN="$V127_PG_BIN"
export SCHEDULE_DELIVERY_TEST_PORT="$V127_PORT"
cd "$V127_ROOT"
"$V127_NODE" --version
"$V127_PG_BIN/postgres" --version
if [ "$#" -gt 0 ]; then
  "$V127_NODE" --test --test-concurrency=1 "$@"
else
  "$V127_NODE" --test --test-concurrency=1 test/schedule-delivery-*.test.mjs
fi

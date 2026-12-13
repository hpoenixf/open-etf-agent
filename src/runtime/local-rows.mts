// Runtime SQL uses numbered, bound parameters. The SQLite offline owner keeps
// its own file recovery, schema checks and transaction boundaries.
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

import { isArrayBufferView } from 'node:util/types';
import type { InteractionRow, QueryRow } from '../session/contracts.mts';
import type { RunRoot } from '../session/definition.mts';
import type { RunRow } from '../session/row-view.mts';
import type { ReleaseRecord, RequestRow, StopRecord, Ticket } from '../admission/contracts.mts';

type Row = Record<string, unknown>;
function scalar(value: unknown): SQLInputValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    isArrayBufferView(value)
  )
    return value;
  throw new TypeError('INVALID_SQLITE_PARAMETER');
}

function bindings(params: readonly unknown[]): Record<string, SQLInputValue> {
  return Object.fromEntries(params.map((value, index) => ['$' + (index + 1), scalar(value)]));
}

export function localRows(database: DatabaseSync) {
  // The local owners admit their SQLite schemas before issuing domain queries.
  // Only their exact projections carry named columns; ad hoc SQL stays untyped.
  function row(sql: 'PRAGMA application_id'): { application_id: number };
  function row(sql: 'PRAGMA user_version'): { user_version: number };
  function row(
    sql:
      | "SELECT count(*) AS n FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"
      | 'SELECT count(*) AS n FROM requests'
  ): { n: number };
  function row(
    sql: 'SELECT * FROM roots WHERE root_id=$1',
    id: string
  ): (RunRoot & Row) | undefined;
  function row(
    sql: 'SELECT * FROM ordinary_responses WHERE run_id=$1',
    id: string
  ): InteractionRow | undefined;
  function row(
    sql: 'SELECT * FROM protected_query_facts WHERE run_id=$1 AND call_id=$2',
    ...params: string[]
  ): QueryRow | undefined;
  function row(
    sql:
      | 'SELECT COUNT(*) AS n FROM protected_query_facts WHERE run_id=$1'
      | 'SELECT COUNT(*) AS n FROM protected_dependencies WHERE run_id=$1',
    ...params: string[]
  ): { n: number };
  function row(
    sql: 'SELECT fact FROM protected_dependencies WHERE run_id=$1 AND result_ref=$2',
    ...params: string[]
  ): { fact: string } | undefined;
  function row(
    sql: 'SELECT * FROM local_releases WHERE ticket_id=$1',
    ticketId: string
  ): ReleaseRecord | undefined;
  function row(
    sql: 'SELECT * FROM expiry_stops WHERE ticket_id=$1',
    ticketId: string
  ): StopRecord | undefined;
  function row(
    sql: `SELECT sequence, request_id AS "ticketId", reservation_id AS "reservationId",
    root_id AS "rootId", run_id AS "runId", model_ordinal AS "modelOrdinal", round,
    input_hash AS "inputHash", owner, fence, deadline_at AS "deadlineAt", state,
    created_at AS "createdAt", updated_at AS "updatedAt" FROM requests WHERE request_id=$1`,
    ticketId: string
  ): Ticket | undefined;
  function row(sql: string, ...params: unknown[]): Row | undefined;
  function row(sql: string, ...params: unknown[]): Row | undefined {
    const statement = database.prepare(sql);
    return params.length ? statement.get(bindings(params)) : statement.get();
  }
  function rows(
    sql: "SELECT sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name"
  ): { sql: string }[];
  function rows(
    sql: "SELECT request_id FROM requests WHERE root_id=$1 AND state IN ('unknown','dispatched') ORDER BY sequence",
    rootId: string
  ): RequestRow[];
  function rows(
    sql: 'SELECT * FROM human_interactions WHERE run_id=$1 ORDER BY ordinal',
    id: string
  ): InteractionRow[];
  function rows(
    sql:
      | 'SELECT * FROM runs WHERE parent_run_id=$1'
      | 'SELECT * FROM runs WHERE parent_run_id=$1 ORDER BY created_at,run_id',
    id: string
  ): (RunRow & Row)[];
  function rows(sql: string, ...params: unknown[]): Row[];
  function rows(sql: string, ...params: unknown[]): Row[] {
    const statement = database.prepare(sql);
    return params.length ? statement.all(bindings(params)) : statement.all();
  }

  return {
    dialect: 'local' as const,
    get profileVersion() {
      const version = database.prepare('PRAGMA user_version').get()?.user_version;
      if (typeof version !== 'number') throw new Error('UNSUPPORTED_SESSION_SCHEMA');
      return version;
    },
    row,
    rows,
    scan(sql: string, ...params: unknown[]) {
      const statement = database.prepare(sql);
      return params.length ? statement.iterate(bindings(params)) : statement.iterate();
    },
    change(sql: string, ...params: unknown[]) {
      const statement = database.prepare(sql);
      return (params.length ? statement.run(bindings(params)) : statement.run()).changes;
    },
    hasTable(name: string) {
      return Boolean(
        database.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)
      );
    },
    exec(sql: string): undefined {
      database.exec(sql);
    },
    close() {
      database.close();
    }
  };
}

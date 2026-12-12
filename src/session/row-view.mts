export interface RunRow {
  readonly run_id: string;
  readonly root_id: string;
  readonly parent_run_id: string | null;
  readonly directory: string;
  readonly definition: string;
  readonly snapshot: string;
  readonly status: string;
  readonly owner: string | null;
  readonly fence: number;
  readonly lease_until: number;
}

export interface RootRow {
  readonly status: string;
  readonly model_used: number;
  readonly tool_used: number;
}

export interface Validators<R extends RunRow, T extends RootRow, D, S> {
  definition(bytes: string): D;
  snapshot(bytes: string): S;
  correspondence(row: R, root: T, definition: D, snapshot: S): void;
}

export type SessionRowView<D, S> = {
  runId: string;
  rootId: string;
  parentRunId: string | null;
  directory: string;
  definition: D;
  snapshot: S;
  status: string;
  rootStatus: string;
  owner: string | null;
  fence: number;
  leaseUntil: number;
  rootUsage: { model: number; tool: number };
};

interface SyncRootReader<T extends RootRow> {
  row(sql: string, id: string): T | undefined;
}

interface AsyncRootReader<T extends RootRow> {
  query(sql: string, params: [string]): Promise<{ rows: T[] }>;
}

const rootQuery = 'SELECT * FROM roots WHERE root_id=$1';

function rootRequired<T extends RootRow>(root: T | undefined): T {
  if (!root) throw Object.assign(new Error('CORRUPT_ROOT'), { code: 'CORRUPT_ROOT' });
  return root;
}

// Keep stored-row parsing and validation behind the original Session callbacks.
// Neither adapter accepts a pre-projected (and potentially unvalidated) state.
function project<R extends RunRow, T extends RootRow, D, S>(
  row: R,
  root: T,
  validators: Validators<R, T, D, S>
): SessionRowView<D, S> {
  const definition = validators.definition(row.definition);
  const snapshot = validators.snapshot(row.snapshot);
  validators.correspondence(row, root, definition, snapshot);
  return {
    runId: row.run_id,
    rootId: row.root_id,
    parentRunId: row.parent_run_id,
    directory: row.directory,
    definition,
    snapshot,
    status: row.status,
    rootStatus: root.status,
    owner: row.owner,
    fence: row.fence,
    leaseUntil: row.lease_until,
    rootUsage: { model: root.model_used, tool: root.tool_used }
  };
}

export function readSessionRowViewSync<R extends RunRow, T extends RootRow, D, S>(
  db: SyncRootReader<T>,
  row: R,
  validators: Validators<R, T, D, S>,
  validateProfile: (row: R, state: SessionRowView<D, S>) => void
): SessionRowView<D, S> {
  const root = rootRequired(db.row(rootQuery, row.root_id));
  const state = project(row, root, validators);
  validateProfile(row, state);
  return state;
}

// The caller must hold the transaction's Session scope exclusively and supply
// the same profile checks as the sync owner (including any additional SQL).
// No runtime owner is switched to this reader while it can race a sync writer.
export async function readSessionRowViewAsync<
  R extends RunRow,
  T extends RootRow,
  D,
  S,
  Tx extends AsyncRootReader<T>
>(
  transaction: Tx,
  row: R,
  validators: Validators<R, T, D, S>,
  validateProfile: (transaction: Tx, row: R, state: SessionRowView<D, S>) => void | Promise<void>
): Promise<SessionRowView<D, S>> {
  const result = await transaction.query(rootQuery, [row.root_id]);
  const state = project(row, rootRequired(result.rows[0]), validators);
  await validateProfile(transaction, row, state);
  return state;
}

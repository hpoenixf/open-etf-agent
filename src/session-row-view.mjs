const rootQuery = 'SELECT * FROM roots WHERE root_id=$1';

function rootRequired(root) {
  if (!root) throw Object.assign(new Error('CORRUPT_ROOT'), { code: 'CORRUPT_ROOT' });
  return root;
}

// Keep stored-row parsing and validation behind the original Session callbacks.
// Neither adapter accepts a pre-projected (and potentially unvalidated) state.
function project(row, root, validators) {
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

export function readSessionRowViewSync(db, row, validators, validateProfile) {
  const root = rootRequired(db.row(rootQuery, row.root_id));
  const state = project(row, root, validators);
  validateProfile(row, state);
  return state;
}

// The caller must hold the transaction's Session scope exclusively and supply
// the same profile checks as the sync owner (including any additional SQL).
// No runtime owner is switched to this reader while it can race a sync writer.
export async function readSessionRowViewAsync(transaction, row, validators, validateProfile) {
  const result = await transaction.query(rootQuery, [row.root_id]);
  const state = project(row, rootRequired(result.rows[0]), validators);
  await validateProfile(transaction, row, state);
  return state;
}

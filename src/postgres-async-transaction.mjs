import pg from 'pg';
import { postgresRuntimeClientOptions, qualifyPostgresRuntimeClient } from './postgres-runtime-client.mjs';

const failure = code => Object.assign(new Error(code), { code });
const scopePattern = /^[a-f0-9]{64}$/;
const sqlStatePattern = /^[A-Z0-9]{5}$/;

function queryFailure(error) {
  const code = error?.code;
  if (!(error instanceof pg.DatabaseError) || typeof code !== 'string' ||
      !sqlStatePattern.test(code) || code.startsWith('08') || code.startsWith('57P0'))
    return failure('POSTGRES_ACK_UNKNOWN');
  return failure('POSTGRES_SQL_' + code);
}

// One physical connection and one transaction. Internal SQL only; callers
// must not wait on tools, external providers or user I/O inside the callback.
// A later Session/Admission slice will own its savepoints and lock order.
export async function runPostgresScopeTransaction(client, { scope, readOnly = false }, work) {
  if (typeof scope !== 'string' || !scopePattern.test(scope)) throw failure('POSTGRES_CONFIG');
  const query = async (sql, params = []) => {
    try { return await client.query(sql, params); }
    catch (error) { throw queryFailure(error); }
  };

  let transactionOpen = false;
  let active = false;
  let pending;
  let statementFailure;
  try {
    await query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    transactionOpen = true;
    await query("SELECT set_config('open_etf_runtime.scope', $1, true)", [scope]);
    if (!readOnly) {
      const key = Buffer.from(scope.slice(0, 16), 'hex').readBigInt64BE().toString();
      await query('SELECT pg_advisory_xact_lock($1::bigint)', [key]);
    }
    active = true;
    const result = await work({
      query(sql, params) {
        if (!active) throw failure('POSTGRES_OWNER_CLOSED');
        if (pending) {
          statementFailure ??= failure('POSTGRES_TRANSACTION_PARALLEL_QUERY');
          throw statementFailure;
        }
        const statement = query(sql, params);
        pending = statement;
        statement.then(
          () => { pending = undefined; },
          error => { statementFailure ??= error; pending = undefined; }
        );
        return statement;
      }
    });
    active = false;
    if (pending) {
      await pending.catch(() => {});
      throw failure('POSTGRES_TRANSACTION_QUERY_NOT_AWAITED');
    }
    if (statementFailure) throw statementFailure;
    await query('COMMIT');
    transactionOpen = false;
    return result;
  } catch (error) {
    active = false;
    if (pending) await pending.catch(() => {});
    if (transactionOpen && error?.code !== 'POSTGRES_ACK_UNKNOWN' && statementFailure?.code !== 'POSTGRES_ACK_UNKNOWN') {
      try { await query('ROLLBACK'); } catch { /* keep the original failure */ }
    }
    // A dropped connection may have committed. Send no more SQL and never
    // replay it here. The owner must use a fresh connection to read its receipt.
    if (statementFailure?.code === 'POSTGRES_ACK_UNKNOWN') throw statementFailure;
    throw error;
  }
}

export async function withPostgresRuntimeScope(connectionString, options, work) {
  const client = new pg.Client(postgresRuntimeClientOptions(connectionString));
  client.on('error', () => {}); // promise failures below carry only redacted codes
  try {
    let tables;
    try {
      await client.connect();
      tables = await qualifyPostgresRuntimeClient(client);
    } catch {
      throw failure('POSTGRES_UNAVAILABLE');
    }
    return await runPostgresScopeTransaction(client, options, scope => work(scope, tables));
  } finally {
    // Cleanup does not invalidate an acknowledged COMMIT or replace a failure.
    await client.end().catch(() => {});
  }
}

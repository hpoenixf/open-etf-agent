import { createHash } from 'node:crypto';
import pg from 'pg';
import {
  postgresRuntimeClientOptions,
  qualifyPostgresRuntimeClient
} from './postgres-runtime-client.mjs';

const failure = (code) => Object.assign(new Error(code), { code });
const scopePattern = /^[a-f0-9]{64}$/;
const sqlStatePattern = /^[A-Z0-9]{5}$/;
const scopeSetting = "SELECT set_config('open_etf_runtime.scope', $1, true)";
const scopeLock = 'SELECT pg_advisory_xact_lock($1::bigint)';
const lockKey = (scope) => Buffer.from(scope.slice(0, 16), 'hex').readBigInt64BE().toString();
const scopeName = (value) =>
  typeof value === 'string' &&
  value.length > 0 &&
  Buffer.byteLength(value) <= 512 &&
  !/[\u0000-\u001f]/.test(value);
const bindingScope = (binding, kind) =>
  createHash('sha256')
    .update(JSON.stringify([binding.workspace, kind, binding.namespace]))
    .digest('hex');

function queryFailure(error) {
  const code = error?.code;
  if (
    !(error instanceof pg.DatabaseError) ||
    typeof code !== 'string' ||
    !sqlStatePattern.test(code) ||
    code.startsWith('08') ||
    code.startsWith('57P0')
  )
    return failure('POSTGRES_ACK_UNKNOWN');
  return failure('POSTGRES_SQL_' + code);
}

// One physical connection and one transaction. Internal SQL only; callers
// must not wait on tools, external providers or user I/O inside the callback.
// A later Session/Admission slice will own its savepoints and lock order.
export async function runPostgresScopeTransaction(client, { scope, readOnly = false }, work) {
  if (typeof scope !== 'string' || !scopePattern.test(scope)) throw failure('POSTGRES_CONFIG');
  const query = async (sql, params = []) => {
    try {
      return await client.query(sql, params);
    } catch (error) {
      throw queryFailure(error);
    }
  };

  let transactionOpen = false;
  let active = false;
  let pending;
  let statementFailure;
  try {
    await query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    transactionOpen = true;
    await query(scopeSetting, [scope]);
    if (!readOnly) await query(scopeLock, [lockKey(scope)]);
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
          () => {
            pending = undefined;
          },
          (error) => {
            statementFailure ??= error;
            pending = undefined;
          }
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
    if (
      transactionOpen &&
      error?.code !== 'POSTGRES_ACK_UNKNOWN' &&
      statementFailure?.code !== 'POSTGRES_ACK_UNKNOWN'
    ) {
      try {
        await query('ROLLBACK');
      } catch {
        /* keep the original failure */
      }
    }
    // A dropped connection may have committed. Send no more SQL and never
    // replay it here. The owner must use a fresh connection to read its receipt.
    if (statementFailure?.code === 'POSTGRES_ACK_UNKNOWN') throw statementFailure;
    throw error;
  }
}

async function withQualifiedRuntimeClient(connectionString, work) {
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
    return await work(client, tables);
  } finally {
    // Cleanup does not invalidate an acknowledged COMMIT or replace a failure.
    await client.end().catch(() => {});
  }
}

export function withPostgresRuntimeScope(connectionString, options, work) {
  return withQualifiedRuntimeClient(connectionString, (client, tables) =>
    runPostgresScopeTransaction(client, options, (scope) => work(scope, tables))
  );
}

// Bind an async operation to the exact existing Session owner. A caller
// cannot supply a raw scope or implicitly create a missing Session profile.
export function withExistingPostgresSession(session, { profileVersion, readOnly = true }, work) {
  if (
    !scopeName(session?.workspace) ||
    !scopeName(session?.namespace) ||
    typeof session.connectionString !== 'string' ||
    typeof readOnly !== 'boolean' ||
    ![2, 3, 4, 5, 6, 7].includes(profileVersion)
  )
    throw failure('POSTGRES_CONFIG');
  return withPostgresRuntimeScope(
    session.connectionString,
    {
      scope: bindingScope(session, 'session'),
      readOnly
    },
    async (transaction, tables) => {
      const result = await transaction.query('SELECT kind, profile_version FROM owner_bindings');
      if (!result.rows.length) throw failure('SESSION_NOT_FOUND');
      if (
        result.rows.length !== 1 ||
        result.rows[0].kind !== 'session' ||
        result.rows[0].profile_version !== profileVersion
      )
        throw failure('POSTGRES_PROFILE_MISMATCH');
      return await work(transaction, tables);
    }
  );
}

function assertDispatchBindings(session, admission) {
  if (
    !scopeName(session?.workspace) ||
    !scopeName(session?.namespace) ||
    !scopeName(admission?.namespace) ||
    session.workspace !== admission.workspace ||
    typeof session.connectionString !== 'string' ||
    session.connectionString !== admission.connectionString
  )
    throw failure('POSTGRES_SCOPE_MISMATCH');
}

// The final dispatch proof reads the Session under its lock before changing
// the Admission ticket. Both locks remain held until the one outer COMMIT.
// No nested commit and no callback is given authority to switch SQL scopes.
// Do not bind this path while same-process competing owners can still block
// in the legacy synchronous bridge waiting on one of these locks.
export async function runPostgresDispatchProof(
  client,
  session,
  admission,
  readSession,
  updateAdmission
) {
  assertDispatchBindings(session, admission);
  const sessionScope = bindingScope(session, 'session');
  const admissionScope = bindingScope(admission, 'admission');
  return runPostgresScopeTransaction(client, { scope: sessionScope }, async (transaction) => {
    let phase = 'session';
    const view = (expected) => ({
      query(sql, params) {
        if (phase !== expected) throw failure('POSTGRES_OWNER_CLOSED');
        return transaction.query(sql, params);
      }
    });
    try {
      let state;
      try {
        state = await readSession(view('session'));
      } finally {
        phase = 'switching';
      }
      await transaction.query(scopeLock, [lockKey(admissionScope)]);
      await transaction.query(scopeSetting, [admissionScope]);
      phase = 'admission';
      return await updateAdmission(view('admission'), state);
    } finally {
      phase = 'closed';
    }
  });
}

// Own the connection boundary for the eventual async Session/Admission caller.
// The Session projector receives only its scoped transaction and the qualified
// table inventory. It must validate the same profile as the current Session.
export function withPostgresDispatchProof(session, admission, readSession, updateAdmission) {
  assertDispatchBindings(session, admission);
  return withQualifiedRuntimeClient(session.connectionString, (client, tables) =>
    runPostgresDispatchProof(
      client,
      session,
      admission,
      (transaction) => readSession(transaction, tables),
      updateAdmission
    )
  );
}

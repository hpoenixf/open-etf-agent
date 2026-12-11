import pg from 'pg';
import { createHash } from 'node:crypto';
import {
  postgresRuntimeClientOptions,
  qualifyPostgresRuntimeClient
} from './postgres-runtime-client.mjs';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey,
  validPostgresScopeName
} from './postgres-owner-scope.mjs';

const failure = (code) => Object.assign(new Error(code), { code });
const scopePattern = /^[a-f0-9]{64}$/;
const sqlStatePattern = /^[A-Z0-9]{5}$/;
const scopeSetting = "SELECT set_config('open_etf_runtime.scope', $1, true)";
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
    if (!readOnly) await query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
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

function validateConnection(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw failure('POSTGRES_CONFIG');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw failure('POSTGRES_CONFIG');
}

export async function verifyPostgresRuntime(connectionString) {
  validateConnection(connectionString);
  await withQualifiedRuntimeClient(connectionString, () => undefined);
}

// Existing bindings only require an MVCC snapshot. Two first-time openers
// recheck the same immutable binding under the owner lock before inserting.
export async function preparePostgresOwner(
  binding,
  { kind, profileVersion, readOnly = false, existingOnly = false },
  inspect
) {
  validateConnection(binding?.connectionString);
  if (
    !validPostgresScopeName(binding.workspace) ||
    !validPostgresScopeName(binding.namespace) ||
    !['session', 'admission'].includes(kind)
  )
    throw failure('POSTGRES_CONFIG');
  const scope = postgresOwnerScope(binding, kind);
  return withQualifiedRuntimeClient(binding.connectionString, async (client, tables) => {
    const open = (reading) =>
      runPostgresScopeTransaction(client, { scope, readOnly: reading }, async (tx) => {
        const [owner] = (await tx.query('SELECT kind, profile_version FROM owner_bindings')).rows;
        if (
          owner &&
          (owner.kind !== kind ||
            (profileVersion !== undefined && owner.profile_version !== profileVersion))
        )
          throw failure('POSTGRES_PROFILE_MISMATCH');
        const version = owner?.profile_version ?? profileVersion ?? 2;
        if (!owner) {
          if (readOnly || existingOnly)
            throw failure(kind === 'session' ? 'SESSION_NOT_FOUND' : 'ADMISSION_OWNER_MISSING');
          if (reading) return null;
          await tx.query('INSERT INTO owner_bindings(kind, profile_version) VALUES ($1, $2)', [
            kind,
            version
          ]);
        }
        await inspect?.(tx, tables, version);
        return version;
      });
    const existing = await open(true);
    return existing ?? (await open(false));
  });
}

export function withPostgresRuntimeScope(connectionString, options, work) {
  return withQualifiedRuntimeClient(connectionString, (client, tables) =>
    runPostgresScopeTransaction(client, options, (scope) => work(scope, tables))
  );
}

// Bind an async operation to the exact existing Session owner. A caller
// cannot supply a raw scope or implicitly create a missing Session profile.
export function withExistingPostgresSession(
  session,
  { profileVersion, profileVersions, readOnly = true },
  work
) {
  const allowed =
    profileVersions === undefined
      ? [profileVersion]
      : Array.isArray(profileVersions) && [...profileVersions];
  if (
    !validPostgresScopeName(session?.workspace) ||
    !validPostgresScopeName(session?.namespace) ||
    typeof session.connectionString !== 'string' ||
    typeof readOnly !== 'boolean' ||
    !allowed ||
    allowed.length === 0 ||
    (profileVersion !== undefined && profileVersions !== undefined) ||
    allowed.some((version) => ![2, 3, 4, 5, 6, 7].includes(version))
  )
    throw failure('POSTGRES_CONFIG');
  return withPostgresRuntimeScope(
    session.connectionString,
    {
      scope: postgresOwnerScope(session, 'session'),
      readOnly
    },
    async (transaction, tables) => {
      const result = await transaction.query('SELECT kind, profile_version FROM owner_bindings');
      if (!result.rows.length) throw failure('SESSION_NOT_FOUND');
      if (
        result.rows.length !== 1 ||
        result.rows[0].kind !== 'session' ||
        !allowed.includes(result.rows[0].profile_version)
      )
        throw failure('POSTGRES_PROFILE_MISMATCH');
      return await work(transaction, tables, result.rows[0].profile_version);
    }
  );
}

function assertDispatchBindings(session, admission) {
  if (
    !validPostgresScopeName(session?.workspace) ||
    !validPostgresScopeName(session?.namespace) ||
    !validPostgresScopeName(admission?.namespace) ||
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
  const sessionScope = postgresOwnerScope(session, 'session');
  const admissionScope = postgresOwnerScope(admission, 'admission');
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
      await transaction.query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(admissionScope)]);
      await transaction.query(scopeSetting, [admissionScope]);
      phase = 'admission';
      return await updateAdmission(view('admission'), state);
    } finally {
      phase = 'closed';
    }
  });
}

// Transitional, process-local ordering for the native final proof and its
// legacy same-run cancel/heartbeat writers. Never hold this queue across a
// provider call. PostgreSQL still owns ordering and fences across processes.
const dispatchSessionTurns = new Map();
export function withPostgresDispatchSessionTurn(session, operation) {
  const key = createHash('sha256')
    .update(session.connectionString)
    .update(postgresOwnerScope(session, 'session'))
    .digest('hex');
  const previous = dispatchSessionTurns.get(key) ?? Promise.resolve();
  const result = previous.then(operation);
  const tail = result.then(
    () => undefined,
    () => undefined
  );
  dispatchSessionTurns.set(key, tail);
  return result.finally(() => {
    if (dispatchSessionTurns.get(key) === tail) dispatchSessionTurns.delete(key);
  });
}

// Own the connection boundary for the eventual async Session/Admission caller.
// The Session projector receives only its scoped transaction and the qualified
// table inventory. It must validate the same profile as the current Session.
export function withPostgresDispatchProof(session, admission, readSession, updateAdmission) {
  assertDispatchBindings(session, admission);
  return withPostgresDispatchSessionTurn(session, () =>
    withQualifiedRuntimeClient(session.connectionString, (client, tables) =>
      runPostgresDispatchProof(
        client,
        session,
        admission,
        (transaction) => readSession(transaction, tables),
        updateAdmission
      )
    )
  );
}

import pg, { type Client, type QueryResult, type QueryResultRow } from 'pg';
import type { PostgresBinding, PostgresOwnerKind } from './owner-scope.mts';
import { postgresRuntimeClientOptions, qualifyPostgresRuntimeClient } from './runtime-client.mts';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey,
  validPostgresScopeName
} from './owner-scope.mts';

type SqlClient = Pick<Client, 'query'>;
type Result<T> = T | Promise<T>;
type ScopeOptions = { scope: string; readOnly?: boolean };
type OwnerOptions = {
  kind: PostgresOwnerKind;
  profileVersion?: number;
  readOnly?: boolean;
  existingOnly?: boolean;
};
type ExistingOptions = (
  | { profileVersion: number; profileVersions?: never }
  | { profileVersion?: never; profileVersions: readonly number[] }
) & { readOnly?: boolean };
type BindingRow = { kind: PostgresOwnerKind; profile_version: number };

export interface PostgresTransaction {
  query<Row extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params?: unknown[]
  ): Promise<QueryResult<Row>>;
}

type SessionWork<T> = (
  tx: PostgresTransaction,
  tables: readonly string[],
  version: number
) => Result<T>;
type ScopeWork<T> = (tx: PostgresTransaction, tables: readonly string[]) => Result<T>;
type Admit<S, T> = (tx: PostgresTransaction, state: S) => Result<T>;

function codeOf(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}
const failure = (code: string) => Object.assign(new Error(code), { code });
const scopePattern = /^[a-f0-9]{64}$/;
const sqlStatePattern = /^[A-Z0-9]{5}$/;
const scopeSetting = "SELECT set_config('open_etf_runtime.scope', $1, true)";
function queryFailure(error: unknown) {
  const code = codeOf(error);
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
export async function runPostgresScopeTransaction<T>(
  client: SqlClient,
  { scope, readOnly = false }: ScopeOptions,
  work: (tx: PostgresTransaction) => Result<T>
): Promise<T> {
  if (typeof scope !== 'string' || !scopePattern.test(scope)) throw failure('POSTGRES_CONFIG');
  const query = async <Row extends QueryResultRow = Record<string, unknown>>(
    sql: string,
    params: unknown[] = []
  ) => {
    try {
      return await client.query<Row>(sql, params);
    } catch (error) {
      throw queryFailure(error);
    }
  };

  let transactionOpen = false;
  let active = false;
  let pending: Promise<QueryResult<QueryResultRow>> | undefined;
  let statementFailure: unknown;
  try {
    await query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    transactionOpen = true;
    await query(scopeSetting, [scope]);
    if (!readOnly) await query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
    active = true;
    const result = await work({
      query<Row extends QueryResultRow>(sql: string, params?: unknown[]) {
        if (!active) throw failure('POSTGRES_OWNER_CLOSED');
        if (pending) {
          statementFailure ??= failure('POSTGRES_TRANSACTION_PARALLEL_QUERY');
          throw statementFailure;
        }
        const statement = query<Row>(sql, params);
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
      codeOf(error) !== 'POSTGRES_ACK_UNKNOWN' &&
      codeOf(statementFailure) !== 'POSTGRES_ACK_UNKNOWN'
    ) {
      try {
        await query('ROLLBACK');
      } catch {
        /* keep the original failure */
      }
    }
    // A dropped connection may have committed. Send no more SQL and never
    // replay it here. The owner must use a fresh connection to read its receipt.
    if (codeOf(statementFailure) === 'POSTGRES_ACK_UNKNOWN') throw statementFailure;
    throw error;
  }
}

async function withQualifiedRuntimeClient<T>(
  connectionString: string,
  work: (client: SqlClient, tables: readonly string[]) => Result<T>
): Promise<T> {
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

function validateConnection(connectionString: string) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw failure('POSTGRES_CONFIG');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw failure('POSTGRES_CONFIG');
}

export async function verifyPostgresRuntime(
  connectionString: string,
  requiredFeatures: readonly string[] = []
) {
  await verifiedPostgresTables(connectionString, requiredFeatures);
}

export async function verifiedPostgresTables(
  connectionString: string,
  requiredFeatures: readonly string[] = []
) {
  validateConnection(connectionString);
  return withQualifiedRuntimeClient(connectionString, (_, tables) => {
    if (!requiredFeatures.every((table) => tables.includes(table)))
      throw failure('POSTGRES_REQUIRED_FEATURE_SCHEMA');
    return tables;
  });
}

// Existing bindings only require an MVCC snapshot. Two first-time openers
// recheck the same immutable binding under the owner lock before inserting.
export async function preparePostgresOwner(
  binding: PostgresBinding,
  { kind, profileVersion, readOnly = false, existingOnly = false }: OwnerOptions,
  inspect?: SessionWork<unknown>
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
    const open = (reading: boolean) =>
      runPostgresScopeTransaction(client, { scope, readOnly: reading }, async (tx) => {
        const [owner] = (
          await tx.query<BindingRow>('SELECT kind, profile_version FROM owner_bindings')
        ).rows;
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

export function withPostgresRuntimeScope<T>(
  connectionString: string,
  options: ScopeOptions,
  work: ScopeWork<T>
): Promise<T> {
  return withQualifiedRuntimeClient(connectionString, (client, tables) =>
    runPostgresScopeTransaction(client, options, (scope) => work(scope, tables))
  );
}

// Bind an async operation to the exact existing Session owner. A caller
// cannot supply a raw scope or implicitly create a missing Session profile.
export function withExistingPostgresSession<T>(
  session: PostgresBinding,
  { profileVersion, profileVersions, readOnly = true }: ExistingOptions,
  work: SessionWork<T>
): Promise<T> {
  const allowed: readonly number[] | false =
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
      const result = await transaction.query<BindingRow>(
        'SELECT kind, profile_version FROM owner_bindings'
      );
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

function assertDispatchBindings(session: PostgresBinding, admission: PostgresBinding) {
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
export async function runPostgresDispatchProof<S, T>(
  client: SqlClient,
  session: PostgresBinding,
  admission: PostgresBinding,
  readSession: (tx: PostgresTransaction) => Result<S>,
  updateAdmission: Admit<S, T>
): Promise<T> {
  assertDispatchBindings(session, admission);
  const sessionScope = postgresOwnerScope(session, 'session');
  const admissionScope = postgresOwnerScope(admission, 'admission');
  return runPostgresScopeTransaction(client, { scope: sessionScope }, async (transaction) => {
    let phase: PostgresOwnerKind | 'switching' | 'closed' = 'session';
    const view = (expected: PostgresOwnerKind): PostgresTransaction => ({
      query<Row extends QueryResultRow>(sql: string, params?: unknown[]) {
        if (phase !== expected) throw failure('POSTGRES_OWNER_CLOSED');
        return transaction.query<Row>(sql, params);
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

// Process-local ordering for the native final proof and same-run cancel,
// response and Child transactions. Never hold this queue across a
// provider call. PostgreSQL still owns ordering and fences across processes.
const dispatchSessionTurns = new Map<string, Promise<void>>();
export function withPostgresDispatchSessionTurn<T>(
  session: PostgresBinding,
  operation: () => Result<T>
): Promise<T> {
  const key = postgresScopeLockKey(postgresOwnerScope(session, 'session'));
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

// Own the connection boundary for the paired Session/Admission caller.
// The Session projector receives only its scoped transaction and the qualified
// table inventory. It must validate the same profile as the current Session.
export function withPostgresDispatchProof<S, T>(
  session: PostgresBinding,
  admission: PostgresBinding,
  readSession: ScopeWork<S>,
  updateAdmission: Admit<S, T>
): Promise<T> {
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

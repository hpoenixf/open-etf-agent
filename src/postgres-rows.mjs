import { createHash } from 'node:crypto';
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { withPostgresRuntimeScope } from './postgres-async-transaction.mjs';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey,
  validPostgresScopeName
} from './postgres-owner-scope.mjs';

const handles = new Map();
const sessionBindings = new WeakMap();
const proofStack = [];
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

function validateConnection(connectionString) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    fail('POSTGRES_CONFIG');
  }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) fail('POSTGRES_CONFIG');
}

async function connect(connectionString) {
  const { port1, port2 } = new MessageChannel();
  const signal = new SharedArrayBuffer(8);
  const worker = new Worker(new URL('./postgres-client-worker.mjs', import.meta.url), {
    workerData: { connectionString, port: port2, signal },
    transferList: [port2],
    // Keep test-runner and inspector arguments out of an independent driver thread.
    execArgv: []
  });
  let dead = false,
    sequence = 0;
  const ready = await new Promise((resolve) => {
    const finish = (result) => {
      clearTimeout(timer);
      worker.off('message', message);
      worker.off('error', error);
      worker.off('exit', error);
      resolve(result);
    };
    const message = (msg) =>
      finish(msg.ready === true && Array.isArray(msg.tables) ? msg.tables : null);
    const error = () => finish(false);
    const timer = setTimeout(error, 8000);
    worker.once('message', message);
    worker.once('error', error);
    worker.once('exit', error);
  });
  worker.on('error', () => {
    dead = true;
  });
  worker.on('exit', () => {
    dead = true;
  });
  const close = () => {
    dead = true;
    port1.close();
    void worker.terminate();
  };
  if (!ready) {
    close();
    fail('POSTGRES_UNAVAILABLE');
  }

  // The transaction callbacks in Runtime are synchronous and include nested
  // Session/Admission proofs. Only the short database operation waits here.
  // Network I/O is performed by node-postgres in the worker; no transaction
  // callback can wait for provider, user, filesystem or mail I/O.
  const status = new Int32Array(signal);
  function request(sql, params = [], closing = false) {
    if (dead || (!closing && Atomics.load(status, 1) !== 0)) {
      close();
      fail('POSTGRES_UNAVAILABLE');
    }
    const id = ++sequence;
    const before = Atomics.load(status, 0);
    port1.postMessage({ id, sql, params, close: closing });
    if (Atomics.wait(status, 0, before, 10000) === 'timed-out') {
      close();
      fail('POSTGRES_ACK_UNKNOWN');
    }
    const reply = receiveMessageOnPort(port1)?.message;
    if (!reply || reply.id !== id) {
      close();
      fail('POSTGRES_ACK_UNKNOWN');
    }
    if (reply.failure) {
      if (!reply.sqlstate || reply.sqlstate.startsWith('08') || reply.sqlstate === '57P01') {
        close();
        fail('POSTGRES_ACK_UNKNOWN');
      }
      fail('POSTGRES_SQL_' + reply.sqlstate);
    }
    return reply;
  }
  return {
    request,
    tables: Object.freeze(ready),
    active: [],
    scope: null,
    users: 0,
    get usable() {
      return !dead && Atomics.load(status, 1) === 0;
    },
    close() {
      try {
        if (this.usable) request('', [], true);
      } catch {
        /* disposing an idle connection cannot invalidate an acknowledged commit */
      } finally {
        close();
      }
    }
  };
}

async function acquire(connectionString, replaceDead = true) {
  validateConnection(connectionString);
  // The digest keeps the secret out of map keys readable in app diagnostics.
  const key = createHash('sha256').update(connectionString).digest('hex');
  let pending = handles.get(key);
  if (!pending) {
    pending = connect(connectionString);
    handles.set(key, pending);
  }
  let connection;
  try {
    connection = await pending;
  } catch (error) {
    if (handles.get(key) === pending) handles.delete(key);
    throw error;
  }
  // A new operation may reconnect to read a committed receipt even while an
  // older Session still holds the disconnected handle. No SQL is replayed.
  if (!connection.usable) {
    if (handles.get(key) === pending) handles.delete(key);
    if (!replaceDead) fail('POSTGRES_UNAVAILABLE');
    return acquire(connectionString, false);
  }
  connection.users++;
  return {
    connection,
    release() {
      if (--connection.users === 0) {
        if (handles.get(key) === pending) handles.delete(key);
        connection.close();
      }
    }
  };
}

function workspaceIdentity(binding) {
  if (binding === undefined) return undefined;
  return createHash('sha256')
    .update(JSON.stringify([binding.connectionString, binding.workspace]))
    .digest('hex');
}

export function bindPostgresSession(session, binding) {
  if (binding !== undefined) sessionBindings.set(session, workspaceIdentity(binding));
  return session;
}

export function assertAdmissionWorkspace(session, binding) {
  if (sessionBindings.get(session) !== workspaceIdentity(binding)) fail('POSTGRES_SCOPE_MISMATCH');
}

export async function verifyPostgresRuntime(connectionString) {
  const handle = await acquire(connectionString);
  try {
    handle.connection.request('SELECT 1');
  } finally {
    handle.release();
  }
}

// The same connection owns an entire nested proof. Session obtains its lock
// before Admission. A callback failure aborts the nested append and outer
// owner mutation together. Independent processes coordinate in PostgreSQL.
export async function openPostgresRows(
  binding,
  { kind, profileVersion, readOnly = false, existingOnly = false }
) {
  if (!validPostgresScopeName(binding?.workspace) || !validPostgresScopeName(binding?.namespace))
    fail('POSTGRES_CONFIG');
  const scope = postgresOwnerScope(binding, kind);
  const { connection, release } = await acquire(binding.connectionString);
  const query = connection.request;
  let closed = false;
  function activate() {
    if (closed) fail('POSTGRES_OWNER_CLOSED');
    if (connection.scope !== scope) {
      query("SELECT set_config('open_etf_runtime.scope', $1, false)", [scope]);
      connection.scope = scope;
    }
  }
  function transaction(fn, reading = readOnly) {
    if (closed) fail('POSTGRES_OWNER_CLOSED');
    const scopeProof = proofStack.at(-1);
    if (
      scopeProof &&
      (scopeProof.connection !== connection || scopeProof.workspace !== binding.workspace)
    )
      fail('POSTGRES_SCOPE_MISMATCH');
    const outer = connection.active.at(-1);
    if (
      outer &&
      ((outer.readOnly && !reading) || (outer.kind === 'admission' && kind === 'session'))
    )
      fail('POSTGRES_LOCK_ORDER');
    const depth = connection.active.length,
      savepoint = 'owner_' + depth;
    query(
      outer
        ? 'SAVEPOINT ' + savepoint
        : reading
          ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'
          : 'BEGIN'
    );
    const previous = connection.scope;
    connection.active.push({ kind, readOnly: reading });
    proofStack.push({ connection, workspace: binding.workspace });
    try {
      activate();
      if (!reading) query(POSTGRES_SCOPE_LOCK, [postgresScopeLockKey(scope)]);
      const result = fn();
      if (result && typeof result.then === 'function') fail('ASYNC_TRANSACTION_REFUSED');
      if (outer && previous !== scope) {
        query("SELECT set_config('open_etf_runtime.scope', $1, false)", [previous ?? '']);
        connection.scope = previous;
      }
      query(outer ? 'RELEASE SAVEPOINT ' + savepoint : 'COMMIT');
      return result;
    } catch (error) {
      // A lost COMMIT acknowledgement is never retried. Reopen and query the
      // immutable receipt to determine what PostgreSQL accepted.
      try {
        query(outer ? 'ROLLBACK TO SAVEPOINT ' + savepoint : 'ROLLBACK');
      } catch {
        /* preserve the original error */
      }
      connection.scope = null;
      throw error;
    } finally {
      proofStack.pop();
      connection.active.pop();
    }
  }
  const execute = (sql, params) => {
    activate();
    return query(sql, params);
  };
  try {
    const bindingSql = 'SELECT kind, profile_version FROM owner_bindings';
    const insertBinding = 'INSERT INTO owner_bindings(kind, profile_version) VALUES ($1, $2)';
    const checked = (existing) => {
      if (existing) {
        if (
          existing.kind !== kind ||
          (profileVersion !== undefined && existing.profile_version !== profileVersion)
        )
          fail('POSTGRES_PROFILE_MISMATCH');
        return existing.profile_version;
      }
      if (readOnly || existingOnly)
        fail(kind === 'session' ? 'SESSION_NOT_FOUND' : 'ADMISSION_OWNER_MISSING');
      return undefined;
    };
    let actualVersion;
    if (kind === 'admission') {
      // Existing owners do not need a write lock. The first opener checks
      // again inside the same scoped lock before creating the binding.
      const lookup = async ({ query: sql }) => checked((await sql(bindingSql)).rows[0]);
      actualVersion = await withPostgresRuntimeScope(
        binding.connectionString,
        { scope, readOnly: true },
        lookup
      );
      if (actualVersion === undefined) {
        actualVersion = await withPostgresRuntimeScope(
          binding.connectionString,
          { scope },
          async (owner) => {
            const existing = await lookup(owner);
            if (existing !== undefined) return existing;
            const version = profileVersion ?? 2;
            await owner.query(insertBinding, [kind, version]);
            return version;
          }
        );
      }
    } else {
      actualVersion = transaction(() => {
        const existing = checked(query(bindingSql).rows[0]);
        if (existing !== undefined) return existing;
        const version = profileVersion ?? 2;
        query(insertBinding, [kind, version]);
        return version;
      }, readOnly || existingOnly);
    }
    return {
      dialect: 'postgres',
      profileVersion: actualVersion,
      transaction,
      consistentRead(fn) {
        return transaction(fn, true);
      },
      row(sql, ...params) {
        return execute(sql, params).rows[0];
      },
      rows(sql, ...params) {
        return execute(sql, params).rows;
      },
      scan(sql, ...params) {
        return execute(sql, params).rows;
      },
      hasTable(name) {
        return connection.tables.includes(name);
      },
      change(sql, ...params) {
        if (readOnly) fail('POSTGRES_READ_ONLY');
        return execute(sql, params).count;
      },
      close() {
        if (!closed) {
          closed = true;
          release();
        }
      }
    };
  } catch (error) {
    release();
    throw error;
  }
}

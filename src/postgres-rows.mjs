import { createHash } from 'node:crypto';
import { Worker, MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import {
  preparePostgresOwner,
  withPostgresDispatchSessionTurn
} from './postgres-async-transaction.mjs';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from './postgres-owner-scope.mjs';

export { verifyPostgresRuntime } from './postgres-async-transaction.mjs';

const handles = new Map();
const sessionBindings = new WeakMap();
const proofStack = [];
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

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
  function request(sql, params = []) {
    if (dead || Atomics.load(status, 1) !== 0) {
      close();
      fail('POSTGRES_UNAVAILABLE');
    }
    const id = ++sequence;
    const before = Atomics.load(status, 0);
    port1.postMessage({ id, sql, params });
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
      if (!this.usable) return close();
      // All SQL replies were already received. Closing the last idle owner
      // needs no acknowledgement and cannot replay or invalidate a commit.
      dead = true;
      const deadline = setTimeout(close, 10000);
      deadline.unref();
      worker.once('exit', () => clearTimeout(deadline));
      try {
        port1.postMessage({ close: true });
        port1.close();
        worker.unref();
      } catch {
        close();
      }
    }
  };
}

async function acquire(connectionString, replaceDead = true) {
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

// A legacy synchronous writer must not wait on an advisory lock whose native
// transaction needs this same event loop to finish. Track the database lock
// key (including when two local clients use different URLs for the same DB).
const localSessionLocks = new Map();
function localSessionLock(scope) {
  const key = postgresScopeLockKey(scope);
  let lock = localSessionLocks.get(key);
  if (!lock) {
    lock = { key, writers: 0, nativeWrite: null };
    localSessionLocks.set(key, lock);
  }
  return lock;
}
function forgetIdleLock(lock) {
  if (!lock.writers && !lock.nativeWrite) localSessionLocks.delete(lock.key);
}
export function cancelWithPostgresSessionOwner(binding, preferNative, nativeCancel, legacyCancel) {
  return withPostgresSessionOwnerWrite(binding, { preferNative }, nativeCancel, legacyCancel);
}

export async function withPostgresSessionOwnerWrite(
  binding,
  { preferNative = false },
  nativeWrite,
  legacyWrite
) {
  const lock = localSessionLock(postgresOwnerScope(binding, 'session'));
  if (lock.writers && !preferNative) return withPostgresDispatchSessionTurn(binding, legacyWrite);
  // Each operation independently validates its target and any persisted receipt.
  const result = (lock.nativeWrite ?? Promise.resolve()).then(nativeWrite);
  const settled = result.then(
    () => {},
    () => {}
  );
  lock.nativeWrite = settled;
  try {
    return await result;
  } finally {
    if (lock.nativeWrite === settled) {
      lock.nativeWrite = null;
      forgetIdleLock(lock);
    }
  }
}

// The same connection owns an entire nested proof. Session obtains its lock
// before Admission. A callback failure aborts the nested append and outer
// owner mutation together. Independent processes coordinate in PostgreSQL.
export async function openPostgresRows(binding, options, inspect) {
  const { kind, readOnly = false } = options;
  const actualVersion = await preparePostgresOwner(binding, options, inspect);
  const scope = postgresOwnerScope(binding, kind);
  const lock = kind === 'session' && !readOnly ? localSessionLock(scope) : null;
  // Owner qualification is native. Reserve before exposing a synchronous connection.
  if (lock) lock.writers++;
  const releaseWriter = () => {
    if (lock) {
      lock.writers--;
      forgetIdleLock(lock);
    }
  };
  let handle;
  try {
    while (lock?.nativeWrite) await lock.nativeWrite;
    handle = await acquire(binding.connectionString);
  } catch (error) {
    releaseWriter();
    throw error;
  }
  const { connection, release } = handle;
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
        try {
          release();
        } finally {
          releaseWriter();
        }
      }
    }
  };
}

import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';
import { mutableTables, requiredTables, optionalTables } from './postgres-schema.mjs';

// pg returns BIGINT (including COUNT) as text. Runtime fences, clocks and
// counters must stay exact when crossing the existing JavaScript interface.
const types = {
  getTypeParser(oid, format) {
    if (oid !== 20 || format === 'binary') return pg.types.getTypeParser(oid, format);
    return (value) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new Error('POSTGRES_INTEGER_RANGE');
      return number;
    };
  }
};
const client = new pg.Client({
  connectionString: workerData.connectionString,
  application_name: 'open-etf-runtime',
  connectionTimeoutMillis: 5000,
  statement_timeout: 8000,
  lock_timeout: 5000,
  idle_in_transaction_session_timeout: 12000,
  types
});
const { port, signal } = workerData;
const status = new Int32Array(signal);
let unavailable = false;
function disconnected() {
  unavailable = true;
  Atomics.store(status, 1, 1);
}
client.on('error', disconnected);
client.on('end', disconnected);
try {
  await client.connect();
  await client.query('SET search_path TO pg_catalog, open_etf_runtime');
  const check =
    await client.query(`SELECT v.version, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
    has_schema_privilege(current_user, 'open_etf_runtime', 'CREATE') AS can_ddl
    FROM open_etf_runtime.schema_version v JOIN pg_roles r ON r.rolname = current_user`);
  const role = check.rows[0];
  if (
    check.rowCount !== 1 ||
    role.version !== 1 ||
    role.rolsuper ||
    role.rolbypassrls ||
    role.rolcreatedb ||
    role.rolcreaterole ||
    role.rolreplication ||
    role.can_ddl
  )
    throw new Error('POSTGRES_RUNTIME_BINDING');
  const catalog = await client.query(
    `SELECT c.relname FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
    WHERE s.nspname = 'open_etf_runtime' AND c.relkind = 'r' AND c.relrowsecurity AND c.relforcerowsecurity
    AND has_table_privilege(current_user, c.oid, 'SELECT') AND has_table_privilege(current_user, c.oid, 'INSERT')
    AND has_table_privilege(current_user, c.oid, 'UPDATE') = (c.relname = ANY($2::text[]))
    AND NOT has_table_privilege(current_user, c.oid, 'DELETE') AND NOT has_table_privilege(current_user, c.oid, 'TRUNCATE')
    AND c.relname = ANY($1::text[])`,
    [[...requiredTables, ...optionalTables], mutableTables]
  );
  const tables = catalog.rows.map((row) => row.relname);
  if (requiredTables.some((table) => !tables.includes(table)))
    throw new Error('POSTGRES_RUNTIME_SCHEMA');
  // A separate runtime role may still use ordinary schema-v1 projects when
  // another role installed an addon. Advertise only proved optional capabilities.
  // Its feature owner rejects a declared Run when the capability is absent.
  const sequence = await client.query(
    "SELECT has_sequence_privilege(current_user, pg_get_serial_sequence('open_etf_runtime.requests', 'sequence'), 'USAGE') AS allowed"
  );
  if (sequence.rows[0]?.allowed !== true) throw new Error('POSTGRES_RUNTIME_SEQUENCE');
  parentPort.postMessage({ ready: true, tables });
} catch {
  await client.end().catch(() => {});
  parentPort.postMessage({ ready: false });
  port.close();
}

port.on('message', async ({ id, sql, params, close }) => {
  try {
    if (unavailable) throw new Error('unavailable');
    if (close) {
      await client.end();
      port.postMessage({ id, rows: [], count: 0 });
      port.close();
    } else {
      const result = await client.query(sql, params);
      port.postMessage({ id, rows: result.rows, count: result.rowCount });
    }
  } catch (error) {
    // SQL error strings can include row values and credentials. Only return a SQLSTATE.
    const sqlstate = /^[A-Z0-9]{5}$/.test(error?.code) ? error.code : undefined;
    port.postMessage({ id, failure: true, sqlstate });
  } finally {
    Atomics.store(status, 0, id);
    Atomics.notify(status, 0);
  }
});

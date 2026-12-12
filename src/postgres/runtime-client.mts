import pg, { type Client, type ClientConfig } from 'pg';
import { mutableTables, requiredTables, optionalTables } from './schema.mts';

interface RuntimeRole {
  version: number;
  rolsuper: boolean;
  rolbypassrls: boolean;
  rolcreatedb: boolean;
  rolcreaterole: boolean;
  rolreplication: boolean;
  can_ddl: boolean;
}

// pg returns BIGINT (including COUNT) as text. Runtime fences, clocks and
// counters must stay exact when crossing the existing JavaScript interface.
const types = {
  getTypeParser(oid: number, format?: 'text' | 'binary'): (value: string | Buffer) => unknown {
    if (oid !== 20 || format === 'binary') return pg.types.getTypeParser(oid, format);
    return (value: string | Buffer) => {
      const number = Number(value);
      if (!Number.isSafeInteger(number)) throw new Error('POSTGRES_INTEGER_RANGE');
      return number;
    };
  }
};
export function postgresRuntimeClientOptions(connectionString: string): ClientConfig {
  return {
    connectionString,
    application_name: 'open-etf-runtime',
    connectionTimeoutMillis: 5000,
    statement_timeout: 8000,
    lock_timeout: 5000,
    idle_in_transaction_session_timeout: 12000,
    types
  };
}

// Check each physical connection before it can see workspace data.
export async function qualifyPostgresRuntimeClient(
  client: Pick<Client, 'query'>
): Promise<readonly string[]> {
  await client.query('SET search_path TO pg_catalog, open_etf_runtime');
  const check =
    await client.query<RuntimeRole>(`SELECT v.version, r.rolsuper, r.rolbypassrls, r.rolcreatedb, r.rolcreaterole, r.rolreplication,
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
  const catalog = await client.query<{ relname: string }>(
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
  const sequence = await client.query<{ allowed: boolean }>(
    "SELECT has_sequence_privilege(current_user, pg_get_serial_sequence('open_etf_runtime.requests', 'sequence'), 'USAGE') AS allowed"
  );
  if (sequence.rows[0]?.allowed !== true) throw new Error('POSTGRES_RUNTIME_SEQUENCE');
  return Object.freeze(tables);
}

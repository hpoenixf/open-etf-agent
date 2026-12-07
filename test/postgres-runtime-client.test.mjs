import assert from 'node:assert/strict';
import test from 'node:test';
import {
  postgresRuntimeClientOptions,
  qualifyPostgresRuntimeClient
} from '../src/postgres-runtime-client.mjs';
import { requiredTables, optionalTables, mutableTables } from '../src/postgres-schema.mjs';

const permitted = { rowCount: 1, rows: [{ version: 1 }] };
const schema = { rows: requiredTables.map((relname) => ({ relname })) };
const sequence = { rows: [{ allowed: true }] };
function fakeClient(responses) {
  const calls = [];
  return {
    calls,
    async query(...args) {
      calls.push(args);
      return responses[calls.length - 1];
    }
  };
}

test('PostgreSQL client options keep timeout bounds and do not round BIGINT', () => {
  const options = postgresRuntimeClientOptions('postgres://fixture.invalid/test');
  const decode = options.types.getTypeParser(20, 'text');
  assert.equal(decode('9007199254740991'), Number.MAX_SAFE_INTEGER);
  assert.throws(() => decode('9007199254740992'), /POSTGRES_INTEGER_RANGE/);
  assert.deepEqual(
    [
      options.connectionTimeoutMillis,
      options.statement_timeout,
      options.lock_timeout,
      options.idle_in_transaction_session_timeout
    ],
    [5000, 8000, 5000, 12000]
  );
});

test('client qualification only advertises tables available to this runtime role', async () => {
  const client = fakeClient([{}, permitted, schema, sequence]);
  const tables = await qualifyPostgresRuntimeClient(client);
  assert.equal(client.calls[0][0], 'SET search_path TO pg_catalog, open_etf_runtime');
  assert.deepEqual(client.calls[2][1], [[...requiredTables, ...optionalTables], mutableTables]);
  assert.deepEqual(tables, [...requiredTables]);
  assert.equal(Object.isFrozen(tables), true);
});

test('client qualification rejects an overprivileged role before inspecting tables', async () => {
  const client = fakeClient([{}, { rowCount: 1, rows: [{ version: 1, rolbypassrls: true }] }]);
  await assert.rejects(qualifyPostgresRuntimeClient(client), /POSTGRES_RUNTIME_BINDING/);
  assert.equal(client.calls.length, 2);
});

test('client qualification rejects missing required schema or sequence usage', async () => {
  const missingTable = fakeClient([{}, permitted, { rows: schema.rows.slice(1) }]);
  await assert.rejects(qualifyPostgresRuntimeClient(missingTable), /POSTGRES_RUNTIME_SCHEMA/);
  const missingSequence = fakeClient([{}, permitted, schema, { rows: [{ allowed: false }] }]);
  await assert.rejects(qualifyPostgresRuntimeClient(missingSequence), /POSTGRES_RUNTIME_SEQUENCE/);
});

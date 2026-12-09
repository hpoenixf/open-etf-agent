import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';
import {
  postgresRuntimeClientOptions,
  qualifyPostgresRuntimeClient
} from './postgres-runtime-client.mjs';

const client = new pg.Client(postgresRuntimeClientOptions(workerData.connectionString));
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
  const tables = await qualifyPostgresRuntimeClient(client);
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

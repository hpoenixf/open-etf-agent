import { mkdir, lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { openLocalDatabase, requireLocalDatabase } from './local-database.mjs';
import { withPostgresRuntimeScope } from './postgres-async-transaction.mjs';
import { postgresOwnerScope, validPostgresScopeName } from './postgres-owner-scope.mjs';
import { localRows } from './local-runtime-rows.mjs';
import { runSessionEffectsAsync, runSessionEffectsSync } from './session-row-effects.mjs';
import { safeDirectory } from './storage-files.mjs';

export const receiptRetentionMs = 7 * 24 * 60 * 60 * 1000;
const hour = 60 * 60 * 1000,
  maxReceipts = 50000;
const validTime = (n) => Number.isSafeInteger(n) && n > 0;
const validId = (s) => typeof s === 'string' && /^[0-9a-f]{32}$/.test(s);
const fileFor = async (projectDir) => {
  const dir = join(await safeDirectory(projectDir), 'jaeger-export');
  let created = false;
  try {
    await mkdir(dir, { mode: 0o700 });
    created = true;
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
  }
  await safeDirectory(dir);
  const file = join(dir, 'receipts.sqlite');
  const accepted = (s) => (!process.getuid || s.uid === process.getuid()) && (s.mode & 0o077) === 0;
  if (!accepted(await lstat(dir))) throw new Error('insecure telemetry directory');
  // A missing database in an existing telemetry directory is loss, not a new
  // installation. Never silently recreate it and lose the replay horizon.
  if (created) {
    const handle = await open(file, 'wx', 0o600);
    await handle.close();
  } else if (!(await lstat(file)).size) throw new Error('empty telemetry store');
  for (const name of [file, file + '-journal', file + '-wal', file + '-shm']) {
    const stat = await lstat(name).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    if (stat && (!stat.isFile() || stat.nlink !== 1 || !accepted(stat)))
      throw new Error('insecure telemetry store');
  }
  return file;
};
async function localStore(dir, work) {
  requireLocalDatabase();
  const db = openLocalDatabase(await fileFor(dir));
  try {
    db.exec(`PRAGMA secure_delete=ON; PRAGMA auto_vacuum=INCREMENTAL; BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS clock (id INTEGER PRIMARY KEY CHECK (id=1), started INTEGER NOT NULL, high INTEGER NOT NULL, swept INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS receipt (trace_id TEXT PRIMARY KEY, recorded INTEGER NOT NULL, state TEXT NOT NULL) STRICT;
      CREATE INDEX IF NOT EXISTS receipt_age ON receipt(recorded);`);
    const { result, sweeps } = runSessionEffectsSync(localRows(db), work('clock', 'receipt'));
    db.exec('COMMIT');
    if (sweeps) db.exec('PRAGMA incremental_vacuum(256)');
    return result;
  } finally {
    db.close();
  }
}

function hostedStore(postgres, work) {
  if (!validPostgresScopeName(postgres?.workspace) || !postgres.connectionString)
    throw new Error('invalid telemetry binding');
  const scope = postgresOwnerScope(
    { workspace: postgres.workspace, namespace: 'jaeger-export' },
    'telemetry'
  );
  return withPostgresRuntimeScope(postgres.connectionString, { scope }, async ({ query }) => {
    // The exporter has narrower UPDATE privileges than general runtime tables,
    // plus DELETE for expired receipts. Check its optional schema independently.
    const check =
      await query(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='open_etf_runtime' AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity
       AND c.relname IN ('jaeger_clock','jaeger_receipt')
       AND has_table_privilege(c.oid, 'SELECT') AND has_table_privilege(c.oid, 'INSERT')
       AND NOT has_table_privilege(c.oid, 'TRUNCATE,UPDATE')
       AND has_table_privilege(c.oid, 'DELETE') = (c.relname='jaeger_receipt')
       AND CASE WHEN c.relname='jaeger_clock'
         THEN has_column_privilege(c.oid,'high','UPDATE') AND has_column_privilege(c.oid,'swept','UPDATE')
         ELSE has_column_privilege(c.oid,'state','UPDATE') END`);
    if (check.rowCount !== 2) throw new Error('invalid telemetry schema');
    const { result } = await runSessionEffectsAsync(
      { query },
      work('open_etf_runtime.jaeger_clock', 'open_etf_runtime.jaeger_receipt')
    );
    return result;
  });
}

export function jaegerReceipts(now, postgres) {
  function inStore(dir, act) {
    function* work(clock, receipt) {
      const time = now();
      if (!validTime(time)) throw new Error('invalid telemetry clock');
      // A new hosted scope starts a fresh replay horizon. Never recover old
      // exports from a local database or send runs predating the cutover.
      yield [
        'change',
        `INSERT INTO ${clock}(id,started,high,swept) VALUES (1,$1,$1,0) ON CONFLICT DO NOTHING`,
        time
      ];
      const prior = yield ['row', `SELECT started,high,swept FROM ${clock} WHERE id=1`];
      if (
        !validTime(prior.started) ||
        !validTime(prior.high) ||
        prior.started > prior.high ||
        (prior.swept !== 0 && !validTime(prior.swept)) ||
        prior.swept > prior.high
      )
        throw new Error('invalid telemetry clock state');
      const high = Math.max(prior.high, time);
      const sweeps = act === null || high - prior.swept >= hour;
      yield [
        'change',
        `UPDATE ${clock} SET high=$1,swept=$2 WHERE id=1`,
        high,
        sweeps ? high : prior.swept
      ];
      if (sweeps)
        yield ['change', `DELETE FROM ${receipt} WHERE recorded<=$1`, high - receiptRetentionMs];
      const result = act
        ? yield* act({ receipt, trusted: time === high, started: prior.started, high })
        : undefined;
      return { result, sweeps };
    }
    return postgres === undefined ? localStore(dir, work) : hostedStore(postgres, work);
  }
  return {
    sweep: (dir) => inStore(dir, null),
    async begin(dir, traceId, admittedAt) {
      if (!validId(traceId) || !validTime(admittedAt)) return false;
      return inStore(dir, function* ({ receipt, trusted, started, high }) {
        // The frozen admission time prevents replay even after its receipt expires.
        if (
          !trusted ||
          admittedAt < started ||
          admittedAt > high ||
          admittedAt <= high - receiptRetentionMs
        )
          return false;
        const size = yield ['row', `SELECT count(*) n FROM ${receipt}`];
        if (size.n >= maxReceipts) return false;
        const inserted = yield [
          'change',
          `INSERT INTO ${receipt}(trace_id,recorded,state) VALUES ($1,$2,'unknown') ON CONFLICT DO NOTHING`,
          traceId,
          high
        ];
        return inserted === 1;
      });
    },
    async settle(dir, traceId, state) {
      if (!validId(traceId) || !['transport-accepted', 'rejected', 'partial'].includes(state))
        return;
      await inStore(dir, function* ({ receipt, high }) {
        yield [
          'change',
          `UPDATE ${receipt} SET state=$1 WHERE trace_id=$2 AND state='unknown' AND recorded>$3`,
          state,
          traceId,
          high - receiptRetentionMs
        ];
      });
    }
  };
}

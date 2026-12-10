import { lstat, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { ensureSafeDirectory } from './storage-files.mjs';
import { localRows } from './local-runtime-rows.mjs';
import { openLocalDatabase, requireLocalDatabase } from './local-database.mjs';
import { withPostgresRuntimeScope } from './postgres-async-transaction.mjs';
import { postgresOwnerScope, validPostgresScopeName } from './postgres-owner-scope.mjs';
import { dailyTables } from './postgres-schema.mjs';
import { runSessionEffectsAsync, runSessionEffectsSync } from './session-row-effects.mjs';

const fail = (code) => {
  throw Object.assign(new Error(code), { code, status: 500 });
};

export function withDailyPostgres(postgres, readOnly, work) {
  if (!validPostgresScopeName(postgres?.workspace) || !postgres.connectionString)
    fail('POSTGRES_CONFIG');
  const scope = postgresOwnerScope(
    { workspace: postgres.workspace, namespace: 'daily-watch@1' },
    'gui'
  );
  return withPostgresRuntimeScope(postgres.connectionString, { scope, readOnly }, (tx, tables) => {
    if (!dailyTables.every((table) => tables.includes(table))) fail('GUI_DAILY_SCHEMA_REQUIRED');
    return work(tx);
  });
}

export async function openDailyStore(projectDir, postgres) {
  const path = join(projectDir, 'gui-daily-watch');
  if (postgres) {
    // Only the offline cutover command may inspect the old database. Even an
    // interrupted copy or a symlink here must not look like an empty schedule.
    try {
      await lstat(path);
      fail('GUI_DAILY_MIGRATION_REQUIRED');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await withDailyPostgres(postgres, true, () => {});
    return {
      run: (effects, readOnly) =>
        withDailyPostgres(postgres, readOnly, (tx) => runSessionEffectsAsync(tx, effects)),
      close() {}
    };
  }
  requireLocalDatabase();
  const directory = await ensureSafeDirectory(path);
  const file = join(directory, 'watch.sqlite');
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) fail('GUI_DAILY_STORAGE_INVALID');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const db = openLocalDatabase(file);
  try {
    await chmod(file, 0o600);
    db.exec(`PRAGMA busy_timeout=1000; PRAGMA foreign_keys=ON;
   CREATE TABLE IF NOT EXISTS watch(id TEXT PRIMARY KEY,question TEXT NOT NULL,local_time TEXT NOT NULL,enabled INTEGER NOT NULL,after_ms INTEGER NOT NULL,email_enabled INTEGER NOT NULL,email_version TEXT,config_version TEXT,question_revision INTEGER NOT NULL DEFAULT 1);
   CREATE TABLE IF NOT EXISTS occurrence(watch_id TEXT NOT NULL REFERENCES watch(id),day TEXT NOT NULL,instant INTEGER NOT NULL,question TEXT NOT NULL,conversation_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT,status TEXT NOT NULL,email_state TEXT NOT NULL,email_version TEXT,question_revision INTEGER,baseline TEXT,PRIMARY KEY(watch_id,day));`);
    // 0.42 watch-v1 rows remain readable. Their earlier snapshots did not
    // freeze definition revisions, so they cannot confer baseline authority.
    db.exec('BEGIN IMMEDIATE');
    try {
      const watchColumns = new Set(
        db
          .prepare('PRAGMA table_info(watch)')
          .all()
          .map((x) => x.name)
      );
      const occurrenceColumns = new Set(
        db
          .prepare('PRAGMA table_info(occurrence)')
          .all()
          .map((x) => x.name)
      );
      if (!watchColumns.has('email_confirmed_at_ms'))
        db.exec('ALTER TABLE watch ADD COLUMN email_confirmed_at_ms INTEGER');
      if (!watchColumns.has('digest_version'))
        db.exec('ALTER TABLE watch ADD COLUMN digest_version TEXT');
      if (!watchColumns.has('question_revision'))
        db.exec('ALTER TABLE watch ADD COLUMN question_revision INTEGER NOT NULL DEFAULT 1');
      if (!occurrenceColumns.has('question_revision'))
        db.exec('ALTER TABLE occurrence ADD COLUMN question_revision INTEGER');
      if (!occurrenceColumns.has('baseline'))
        db.exec('ALTER TABLE occurrence ADD COLUMN baseline TEXT');
      db.exec(`
  CREATE TABLE IF NOT EXISTS digest_config(id INTEGER PRIMARY KEY CHECK(id=1),local_time TEXT NOT NULL,enabled INTEGER NOT NULL,after_ms INTEGER NOT NULL,recipient_version TEXT);
  CREATE TABLE IF NOT EXISTS digest_day(day TEXT PRIMARY KEY,instant INTEGER NOT NULL,status TEXT NOT NULL,recipient_version TEXT NOT NULL,rows_json TEXT NOT NULL);
 `);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  const rows = localRows(db);
  return {
    run(effects, readOnly) {
      db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE');
      try {
        const result = runSessionEffectsSync(rows, effects);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close()
  };
}

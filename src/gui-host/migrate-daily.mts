// Offline cutover only. The running PG host does not depend on SQLite here.
// Never rename, delete, checkpoint or open for writing the old daily ledger.
import { createHash } from 'node:crypto';
import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { safeDirectory } from '../storage/files.mts';
import { inspectResearchProject } from '../research-project/project.mts';
import { projectPostgres } from '../research-project/persistence.mts';
import { acquirePostgresScheduledWorker } from '../postgres/scheduled-worker.mts';
import type { PostgresTransaction } from '../postgres/async-transaction.mts';
import { dailyTransaction, refuseLegacyDaily } from './daily-postgres.mts';
import { dailySlot, reject } from './daily-watch.mts';

// The column lists, query and insertion names below are constants. No SQL,
// object names, paths or configuration are taken from a legacy database.
const layouts = [
  {
    table: 'watch',
    fields:
      'position,id,question,local_time,enabled,after_ms,email_enabled,email_version,config_version,question_revision,email_confirmed_at_ms,digest_version',
    order: 'position'
  },
  {
    table: 'occurrence',
    fields:
      'watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,email_version,question_revision,baseline',
    order: 'watch_id,day'
  },
  {
    table: 'digest_config',
    fields: 'id,local_time,enabled,after_ms,recipient_version',
    order: 'id'
  },
  { table: 'digest_day', fields: 'day,instant,status,recipient_version,rows_json', order: 'day' }
] as const;
type Value = number | string | null;
type Row = Record<string, Value>;
type Snapshot = Row[][];
const hash = (snapshot: Snapshot) =>
  createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
const imported = (table: string) => table === 'occurrence' || table === 'digest_day';
function invalid(): never {
  reject(409, 'GUI_DAILY_IMPORT_INVALID');
}

function validate(snapshot: Snapshot) {
  const [watches, occurrences, configs, days] = snapshot;
  const ids = new Set(watches.map((row) => row.id));
  const validDay = (day: Value, instant: Value) =>
    typeof instant === 'number' &&
    Number.isSafeInteger(instant) &&
    dailySlot(instant, '00:00').date === day;
  if (configs.length > 1) invalid();
  for (const row of occurrences) {
    if (
      typeof row.day !== 'string' ||
      !ids.has(row.watch_id) ||
      !validDay(row.day, row.instant) ||
      row.message_id !== 'day-' + row.day ||
      row.conversation_id !== 'daily-' + row.watch_id + '-' + row.day.slice(0, 4)
    )
      invalid();
    if (row.baseline !== null) JSON.parse(String(row.baseline));
  }
  for (const row of days) {
    const frozen: unknown = JSON.parse(String(row.rows_json));
    if (
      !validDay(row.day, row.instant) ||
      !Array.isArray(frozen) ||
      frozen.some((x) => !x || !ids.has(x.watchId))
    )
      invalid();
  }
}

async function loadSnapshot(projectDir: string): Promise<Snapshot> {
  const dir = await safeDirectory(join(projectDir, 'gui-daily-watch'));
  const file = join(dir, 'watch.sqlite');
  // No live journal or implicit recovery of a deployed ledger. The operator
  // supplies a quiesced copy with a separately verified workspace checkpoint.
  if ((await readdir(dir)).some((name) => name.startsWith('watch.sqlite-'))) invalid();
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1) invalid();
  const db = new DatabaseSync(file, { readOnly: true, timeout: 1000 });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    if (
      db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      invalid();
    const tables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all();
    if (
      tables.length !== layouts.length ||
      layouts.some((layout) => !tables.some((x) => x.name === layout.table))
    )
      invalid();
    const rows = layouts.map(({ table, fields, order }) => {
      const expected = fields.split(',').filter((name) => name !== 'position');
      const actual = db
        .prepare('PRAGMA table_xinfo(' + table + ')')
        .all()
        .map((x) => x.name);
      if (expected.length !== actual.length || expected.some((name) => !actual.includes(name)))
        invalid();
      const columns = fields.replace(/^position,/, 'rowid AS position,');
      const result = db
        .prepare('SELECT ' + columns + ' FROM ' + table + ' ORDER BY ' + order)
        .all();
      for (const row of result)
        for (const value of Object.values(row)) {
          if (value !== null && typeof value !== 'string' && !Number.isSafeInteger(value))
            invalid();
        }
      return result as Row[];
    });
    validate(rows);
    return rows;
  } finally {
    db.close();
  }
}

async function checkSnapshot(tx: PostgresTransaction, source: Snapshot) {
  const destination: Snapshot = [];
  for (const { table, fields, order } of layouts) {
    // Refuse to certify a live or partially diverged workspace.
    if (
      imported(table) &&
      (await tx.query('SELECT 1 FROM daily_' + table + ' WHERE NOT imported LIMIT 1')).rowCount
    )
      invalid();
    const { rows } = await tx.query<Row>(
      'SELECT ' + fields + ' FROM daily_' + table + ' ORDER BY ' + order
    );
    destination.push(rows);
  }
  if (hash(source) !== hash(destination)) reject(409, 'GUI_DAILY_IMPORT_MISMATCH');
}

type Mode = 'import' | 'verify' | 'initialize-empty';
export async function migrateDaily(projectDir: string, mode: Mode) {
  const dir = await safeDirectory(projectDir);
  const record = await inspectResearchProject({ projectDir: dir });
  const db = projectPostgres(record);
  if (!db || !['import', 'verify', 'initialize-empty'].includes(mode))
    reject(409, 'GUI_DAILY_IMPORT_CONFIG');
  // Web writes must be stopped separately. Never import while another native
  // scheduler for this project holds its dedicated PostgreSQL session.
  const lease = await acquirePostgresScheduledWorker(db);
  try {
    const empty = mode === 'initialize-empty';
    if (empty) await refuseLegacyDaily(dir);
    const source: Snapshot = empty ? [[], [], [], []] : await loadSnapshot(dir);
    const origin = empty ? 'verified-empty' : hash(source);
    if (!(await lease.held())) reject(409, 'GUI_DAILY_IMPORT_FENCE_LOST');
    if (mode !== 'verify')
      await dailyTransaction(db, false, async (tx, existing) => {
        if (existing) {
          if (existing !== origin) reject(409, 'GUI_DAILY_IMPORT_CONFLICT');
        } else {
          await tx.query('INSERT INTO daily_binding(origin) VALUES ($1)', [origin]);
          for (const [index, { table, fields }] of layouts.entries()) {
            const columns = fields.split(',');
            const placeholders = columns.map((_, i) => '$' + (i + 1)).join(',');
            const sql =
              'INSERT INTO daily_' +
              table +
              '(' +
              fields +
              (imported(table) ? ',imported' : '') +
              ') VALUES(' +
              placeholders +
              (imported(table) ? ',true' : '') +
              ')';
            for (const row of source[index])
              await tx.query(
                sql,
                columns.map((name) => row[name])
              );
          }
        }
        await checkSnapshot(tx, source);
        if (!(await lease.held())) reject(409, 'GUI_DAILY_IMPORT_FENCE_LOST');
      });
    // Verify with a second physical connection and a second source snapshot.
    // A lost COMMIT acknowledgement is never caught and retried here.
    await dailyTransaction(db, true, async (tx, existing) => {
      if (origin !== existing) reject(409, 'GUI_DAILY_IMPORT_CONFLICT');
      await checkSnapshot(tx, source);
    });
    if (!empty && hash(await loadSnapshot(dir)) !== origin) reject(409, 'GUI_DAILY_IMPORT_CHANGED');
    if (!(await lease.held())) reject(409, 'GUI_DAILY_IMPORT_FENCE_LOST');
    return {
      verified: true,
      counts: Object.fromEntries(layouts.map(({ table }, i) => [table, source[i].length]))
    };
  } finally {
    await lease.close();
  }
}

if (import.meta.main) {
  const [mode, dir, ...extra] = process.argv.slice(2);
  try {
    if (
      !dir ||
      extra.length ||
      (mode !== 'import' && mode !== 'verify' && mode !== 'initialize-empty')
    )
      reject(400, 'GUI_DAILY_IMPORT_USAGE');
    console.log(JSON.stringify(await migrateDaily(dir, mode)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    console.error(code && /^[A-Z][A-Z0-9_]{2,72}$/.test(code) ? code : 'GUI_DAILY_IMPORT_FAILED');
    process.exitCode = 1;
  }
}

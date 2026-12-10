// Offline, explicit cutover only. Never imported by the running GUI. Quiesce
// both versions and back up the paired project/database before invoking.
import { DatabaseSync } from 'node:sqlite';
import { lstat, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { inspectResearchProject } from '../../src/research-project.mjs';
import { projectPostgres } from '../../src/project-persistence.mjs';
import { safeDirectory } from '../../src/storage-files.mjs';
import { withDailyPostgres } from '../../src/gui-daily-store.mjs';

// Explicit columns exclude generated ordering and tenant scope. Reinsert the
// watches in original order. No pointer, identifier or SQL comes from argv.
const tables = [
  [
    'watch',
    'id,question,local_time,enabled,after_ms,email_enabled,email_version,config_version,question_revision,email_confirmed_at_ms,digest_version',
    'rowid'
  ],
  [
    'occurrence',
    'watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,email_version,question_revision,baseline',
    'watch_id,day'
  ],
  ['digest_config', 'id,local_time,enabled,after_ms,recipient_version', 'id'],
  ['digest_day', 'day,instant,status,recipient_version,rows_json', 'day']
];
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const select = ([name, fields, order]) =>
  'SELECT ' + fields + ' FROM ' + name + ' ORDER BY ' + order;

async function snapshot(projectDir) {
  const dir = await safeDirectory(join(projectDir, 'gui-daily-watch'));
  const file = join(dir, 'watch.sqlite');
  const stat = await lstat(file);
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    !stat.size ||
    (await readdir(dir)).some((name) => name !== 'watch.sqlite')
  )
    fail('GUI_DAILY_SOURCE_UNSAFE');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; BEGIN');
    if (
      db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      fail('GUI_DAILY_SOURCE_INVALID');
    const names = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )
      .all()
      .map((row) => row.name);
    if (!isDeepStrictEqual(names, tables.map(([name]) => name).sort()))
      fail('GUI_DAILY_SOURCE_SCHEMA');
    return tables.map((table) => {
      const fields = table[1].split(',').sort();
      if (
        !isDeepStrictEqual(
          db
            .prepare('PRAGMA table_info(' + table[0] + ')')
            .all()
            .map((x) => x.name)
            .sort(),
          fields
        )
      )
        fail('GUI_DAILY_SOURCE_SCHEMA');
      return db
        .prepare(select(table))
        .all()
        .map((row) => ({ ...row }));
    });
  } finally {
    db.close();
  }
}

async function main() {
  const [flag, path, ...extra] = process.argv.slice(2);
  if (flag !== '--project' || !path || extra.length) fail('GUI_DAILY_IMPORT_USAGE');
  const projectDir = await safeDirectory(resolve(path));
  const postgres = projectPostgres(await inspectResearchProject({ projectDir }));
  if (!postgres) fail('GUI_DAILY_HOSTED_PROJECT_REQUIRED');
  const source = await snapshot(projectDir);
  const readBack = async (tx) => {
    const data = [];
    for (const table of tables) data.push((await tx.query(select(table))).rows);
    return data;
  };
  await withDailyPostgres(postgres, false, async (tx) => {
    const current = await readBack(tx);
    if (isDeepStrictEqual(current, source)) return;
    if (current.some((rows) => rows.length)) fail('GUI_DAILY_TARGET_CONFLICT');
    for (const [i, [name, fields]] of tables.entries()) {
      const columns = fields.split(',');
      const slots = columns.map((_, j) => '$' + (j + 1)).join(',');
      for (const row of source[i])
        await tx.query(
          'INSERT INTO ' + name + ' (' + fields + ') VALUES (' + slots + ')',
          columns.map((key) => row[key])
        );
    }
    if (!isDeepStrictEqual(await readBack(tx), source)) fail('GUI_DAILY_IMPORT_MISMATCH');
  });
  if (
    !isDeepStrictEqual(await withDailyPostgres(postgres, true, readBack), source) ||
    !isDeepStrictEqual(await snapshot(projectDir), source)
  )
    fail('GUI_DAILY_IMPORT_MISMATCH');
  console.log(
    JSON.stringify({
      verified: true,
      counts: Object.fromEntries(tables.map(([name], i) => [name, source[i].length]))
    })
  );
}
try {
  await main();
} catch (error) {
  console.error(
    /^(GUI_DAILY_|PROJECT_POSTGRES_|POSTGRES_)[A-Z0-9_]+$/.test(error.code)
      ? error.code
      : 'GUI_DAILY_IMPORT_FAILED'
  );
  process.exitCode = 1;
}

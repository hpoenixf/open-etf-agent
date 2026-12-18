// Explicit provisioning for a new PostgreSQL project only. No legacy read or copy.
import { safeDirectory } from '../storage/files.mts';
import { inspectResearchProject } from '../research-project/project.mts';
import { projectPostgres } from '../research-project/persistence.mts';
import { acquirePostgresScheduledWorker } from '../postgres/scheduled-worker.mts';
import type { PostgresTransaction } from '../postgres/async-transaction.mts';
import { dailyTransaction, refuseLegacyDaily } from './daily-postgres.mts';
import { reject } from './daily-watch.mts';

async function requireEmpty(tx: PostgresTransaction) {
  const {
    rows: [state]
  } = await tx.query<{ occupied: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM daily_watch)
      OR EXISTS (SELECT 1 FROM daily_occurrence)
      OR EXISTS (SELECT 1 FROM daily_digest_config)
      OR EXISTS (SELECT 1 FROM daily_digest_day) AS occupied`
  );
  if (state?.occupied !== false) reject(409, 'GUI_DAILY_INITIALIZE_NOT_EMPTY');
}

export async function initializeEmptyDaily(projectDir: string) {
  const dir = await safeDirectory(projectDir);
  await refuseLegacyDaily(dir);
  const record = await inspectResearchProject({ projectDir: dir });
  const db = projectPostgres(record);
  if (!db) reject(409, 'GUI_DAILY_INITIALIZE_POSTGRES_REQUIRED');
  const lease = await acquirePostgresScheduledWorker(db);
  const requireLease = async () => {
    if (!(await lease.held())) reject(409, 'GUI_DAILY_INITIALIZE_FENCE_LOST');
  };
  try {
    await requireLease();
    await dailyTransaction(db, false, async (tx, origin) => {
      if (origin !== undefined && origin !== 'verified-empty')
        reject(409, 'GUI_DAILY_INITIALIZE_BINDING_EXISTS');
      await requireEmpty(tx);
      await refuseLegacyDaily(dir);
      if (origin === undefined)
        await tx.query("INSERT INTO daily_binding(origin) VALUES ('verified-empty')");
      await requireLease();
    });
    // Read back using a second connection. A lost COMMIT is never retried here.
    await dailyTransaction(db, true, async (tx, origin) => {
      if (origin !== 'verified-empty') reject(409, 'GUI_DAILY_INITIALIZE_READBACK');
      await requireEmpty(tx);
    });
    await requireLease();
    return {
      verified: true,
      counts: { watch: 0, occurrence: 0, digest_config: 0, digest_day: 0 }
    };
  } finally {
    await lease.close();
  }
}

if (import.meta.main) {
  const [mode, dir, ...extra] = process.argv.slice(2);
  try {
    if (mode === 'import' || mode === 'verify') reject(410, 'GUI_DAILY_LEGACY_IMPORT_RETIRED');
    if (mode !== 'initialize-empty' || !dir || extra.length)
      reject(400, 'GUI_DAILY_INITIALIZE_USAGE');
    console.log(JSON.stringify(await initializeEmptyDaily(dir)));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    console.error(
      code && /^[A-Z][A-Z0-9_]{2,72}$/.test(code) ? code : 'GUI_DAILY_INITIALIZE_FAILED'
    );
    process.exitCode = 1;
  }
}

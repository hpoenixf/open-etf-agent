// Temporary programmatic/test fixture adapter. PostgreSQL Workspace startup
// never loads this module. Offline operator import is a separate read-only tool.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstat, chmod } from 'node:fs/promises';
import { ensureSafeDirectory } from '../storage-files.mjs';
import { watchSnapshot, type WatchGuard, type WatchDefinition } from '../schedule/daily-watch.mts';
import {
  dailySlot,
  dailySlot as computeDailySlot,
  dueWatch,
  occurrence,
  watchEmail,
  reject,
  show,
  statusMap,
  watchIdPattern,
  watchInput,
  watchView,
  type WatchRow,
  type OccurrenceRow,
  type BaselineCandidate,
  type Binding,
  type ClaimOptions,
  type ReadOptions
} from './daily-watch.mts';
import {
  digestRow,
  validateDigest,
  type DigestConfig,
  type DigestDay,
  type DigestRow,
  type SlotWatch
} from './daily-digest.mts';

function queryOne<T extends object>(
  statement: import('node:sqlite').StatementSync,
  ...args: import('node:sqlite').SQLInputValue[]
) {
  // The SQL statements and v1 local ledger schema are fixed by this module.
  return statement.get(...args) as T | undefined;
}
function openDailyDigestSchedule(
  db: DatabaseSync,
  { now, dailySlot }: { now: () => number; dailySlot: typeof computeDailySlot }
) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS digest_config(id INTEGER PRIMARY KEY CHECK(id=1),local_time TEXT NOT NULL,enabled INTEGER NOT NULL,after_ms INTEGER NOT NULL,recipient_version TEXT);
  CREATE TABLE IF NOT EXISTS digest_day(day TEXT PRIMARY KEY,instant INTEGER NOT NULL,status TEXT NOT NULL,recipient_version TEXT NOT NULL,rows_json TEXT NOT NULL);
 `);
  const config = () =>
    db.prepare('SELECT * FROM digest_config WHERE id=1').get() as DigestConfig | undefined;
  function describe(version: string | null) {
    const row = config();
    return {
      localTime: row?.local_time ?? null,
      enabled: row?.enabled === 1,
      requiresConfirmation: row?.enabled === 1 && version !== row.recipient_version,
      history: db
        .prepare('SELECT day,status FROM digest_day ORDER BY day DESC LIMIT 14')
        .all()
        .map((x) => ({ date: x.day, status: x.status === 'claimed' ? 'unknown' : x.status }))
    };
  }
  return {
    describe,
    save(input: unknown, recipientVersion: string | null) {
      validateDigest(input, recipientVersion);
      const old = config(),
        enabled = Number(input.enabled),
        version = input.enabled ? recipientVersion : null;
      if (
        !old ||
        old.local_time !== input.localTime ||
        old.enabled !== enabled ||
        old.recipient_version !== version
      )
        db.prepare(
          'INSERT INTO digest_config VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET local_time=excluded.local_time,enabled=excluded.enabled,after_ms=excluded.after_ms,recipient_version=excluded.recipient_version'
        ).run(input.localTime, enabled, Number(now()), version);
      return describe(recipientVersion);
    },
    confirmed(date: string, recipientVersion: string | null) {
      const current = config(),
        day = db.prepare('SELECT * FROM digest_day WHERE day=?').get(date) as DigestDay | undefined;
      if (
        current?.enabled !== 1 ||
        recipientVersion == null ||
        current.recipient_version !== recipientVersion ||
        day?.recipient_version !== recipientVersion ||
        day.status !== 'claimed' ||
        day.instant < current.after_ms
      )
        return false;
      const lookup = db.prepare('SELECT digest_version FROM watch WHERE id=?');
      return (JSON.parse(day.rows_json) as DigestRow[]).every(
        (row) => lookup.get(row.watchId)?.digest_version === recipientVersion
      );
    },
    claim(recipientVersion: string | null, profileVersion: string | null, autorun: boolean) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const finish = <T,>(value: T) => {
          db.exec('COMMIT');
          return value;
        };
        const setting = config();
        if (
          !setting?.enabled ||
          !recipientVersion ||
          setting.recipient_version !== recipientVersion
        )
          return finish(null);
        const current = Number(now()),
          { date, instant } = dailySlot(current, setting.local_time);
        if (
          instant > current ||
          instant < setting.after_ms ||
          db.prepare('SELECT 1 FROM digest_day WHERE day=?').get(date)
        )
          return finish(null);
        const rows = (
          db
            .prepare(
              `SELECT w.id,w.local_time,w.enabled,w.config_version,w.after_ms,
     o.status,o.conversation_id,o.message_id,o.run_id
     FROM watch w LEFT JOIN occurrence o ON o.watch_id=w.id AND o.day=?
     WHERE w.digest_version=? ORDER BY w.local_time,w.rowid`
            )
            .all(date, recipientVersion) as SlotWatch[]
        ).map((x) => digestRow(x, current, dailySlot, profileVersion, autorun));
        db.prepare("INSERT INTO digest_day VALUES(?,?,'claimed',?,?)").run(
          date,
          instant,
          recipientVersion,
          JSON.stringify(rows)
        );
        return finish({ date, rows });
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    settle(date: string, status: string) {
      if (!['accepted', 'not-dispatched', 'unknown', 'unavailable', 'empty'].includes(status))
        reject(500, 'GUI_DIGEST_SETTLEMENT_INVALID');
      db.prepare("UPDATE digest_day SET status=? WHERE day=? AND status='claimed'").run(
        status,
        date
      );
    },
    pending: () =>
      db
        .prepare("SELECT day AS date FROM digest_day WHERE status='claimed' ORDER BY day DESC")
        .all() as { date: string }[]
  };
}

export async function openLegacyGuiDailyWatch(
  projectDir: string,
  { now = Date.now }: { now?: () => number } = {}
) {
  const directory = await ensureSafeDirectory(join(projectDir, 'gui-daily-watch'));
  const file = join(directory, 'watch.sqlite');
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) reject(500, 'GUI_DAILY_STORAGE_INVALID');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
  }
  const db = new DatabaseSync(file);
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
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  } catch (error) {
    db.close();
    throw error;
  }
  const watchById = db.prepare('SELECT * FROM watch WHERE id=?');
  const byId = (id: string) => queryOne<WatchRow>(watchById, id);
  const latest = db.prepare('SELECT * FROM occurrence WHERE watch_id=? ORDER BY day DESC LIMIT 14');
  const pending = db.prepare(
    "SELECT * FROM occurrence WHERE status IN ('claimed','submitted') ORDER BY day"
  );
  const scheduleSnapshot = () =>
    watchSnapshot(
      db
        .prepare('SELECT id,question,local_time,enabled,question_revision FROM watch')
        .all() as WatchDefinition[]
    );
  const ledger = {
    digest: openDailyDigestSchedule(db, { now, dailySlot }),
    list: ({ emailVersion = null, configVersion = null, digestVersion = null }: ReadOptions = {}) =>
      (db.prepare('SELECT * FROM watch ORDER BY rowid').all() as WatchRow[]).map((row) =>
        watchView(row, latest.all(row.id) as OccurrenceRow[], {
          emailVersion,
          configVersion,
          digestVersion
        })
      ),
    save(
      value: unknown,
      id?: string,
      {
        emailVersion: confirmedVersion = null,
        configVersion = null,
        digestVersion: confirmedDigest = null,
        fullWatchEmail = false
      }: ReadOptions = {}
    ) {
      const {
          question,
          localTime,
          enabled,
          requestId,
          emailEnabled: requestedEmail,
          digestEnabled: requestedDigest
        } = watchInput(value),
        time = Number(now());
      let emailEnabled = requestedEmail,
        emailVersion = emailEnabled === true ? (confirmedVersion ?? null) : null;
      let digestVersion = requestedDigest === true ? confirmedDigest : null;
      if (id === undefined) {
        emailEnabled ??= false;
        id = requestId ?? 'w' + randomUUID().replaceAll('-', '').slice(0, 24);
        db.prepare(
          'INSERT OR IGNORE INTO watch (id,question,local_time,enabled,after_ms,email_enabled,email_version,config_version,digest_version,email_confirmed_at_ms) VALUES(?,?,?,?,?,?,?,?,?,?)'
        ).run(
          id,
          question,
          localTime,
          Number(enabled),
          time,
          Number(emailEnabled),
          emailVersion,
          configVersion,
          digestVersion,
          fullWatchEmail && emailEnabled === true && emailVersion ? time : null
        );
        const saved = byId(id);
        if (
          !saved ||
          saved.question !== question ||
          saved.local_time !== localTime ||
          saved.enabled !== Number(enabled) ||
          saved.email_enabled !== Number(emailEnabled) ||
          saved.email_version !== emailVersion ||
          saved.config_version !== configVersion ||
          saved.digest_version !== digestVersion
        )
          reject(409, 'GUI_DAILY_ID_CONFLICT');
      } else {
        if (requestId !== undefined) reject(400, 'GUI_DAILY_WATCH_INVALID');
        const before = watchIdPattern.test(id) && byId(id);
        if (!before) reject(404, 'NOT_FOUND');
        const emailConfirmedAt =
          requestedEmail === undefined
            ? before.email_confirmed_at_ms
            : fullWatchEmail && emailEnabled && emailVersion
              ? before.email_enabled === 1 && before.email_version === emailVersion
                ? (before.email_confirmed_at_ms ?? time)
                : time
              : null;
        if (requestedDigest === undefined) digestVersion = before.digest_version;
        if (emailEnabled === undefined) {
          emailEnabled = before.email_enabled === 1;
          emailVersion = before.email_version;
        }
        if (
          before.local_time !== localTime ||
          before.question !== question ||
          before.enabled !== Number(enabled) ||
          before.config_version !== configVersion
        )
          db.prepare(
            'UPDATE watch SET question=?,local_time=?,enabled=?,after_ms=?,email_enabled=?,email_version=?,email_confirmed_at_ms=?,config_version=?,question_revision=question_revision+? WHERE id=?'
          ).run(
            question,
            localTime,
            Number(enabled),
            time,
            Number(emailEnabled),
            emailVersion,
            emailConfirmedAt,
            configVersion,
            Number(before.question !== question),
            id
          );
        else if (
          before.email_enabled !== Number(emailEnabled) ||
          before.email_version !== emailVersion ||
          before.email_confirmed_at_ms !== emailConfirmedAt
        )
          db.prepare(
            'UPDATE watch SET email_enabled=?,email_version=?,email_confirmed_at_ms=? WHERE id=?'
          ).run(Number(emailEnabled), emailVersion, emailConfirmedAt, id);
        if (before.digest_version !== digestVersion)
          db.prepare('UPDATE watch SET digest_version=? WHERE id=?').run(digestVersion, id);
      }
      const saved = byId(id);
      if (!saved) reject(500, 'GUI_DAILY_STORAGE_INVALID');
      return show(saved);
    },
    claim(
      configVersion: string | null = null,
      { perWatchEmail = true, fullWatchEmail = false, emailVersion = null }: ClaimOptions = {}
    ) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const time = Number(now());
        for (const row of db
          .prepare('SELECT * FROM watch WHERE enabled=1 ORDER BY local_time,rowid')
          .all() as WatchRow[]) {
          const claim = dueWatch(row, time, configVersion, {
            perWatchEmail,
            fullWatchEmail,
            emailVersion
          });
          if (!claim) continue;
          const { date, instant, conversationId, messageId, emailAllowed } = claim;
          const inserted = db
            .prepare(
              "INSERT OR IGNORE INTO occurrence (watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,email_version,question_revision) VALUES(?,?,?,?,?,?,NULL,'claimed',?,?,?)"
            )
            .run(
              row.id,
              date,
              instant,
              row.question,
              conversationId,
              messageId,
              emailAllowed ? 'pending' : 'off',
              row.email_version,
              row.question_revision
            );
          if (inserted.changes) {
            db.exec('COMMIT');
            return {
              watchId: row.id,
              date,
              question: row.question,
              revision: row.question_revision,
              conversationId,
              messageId
            };
          }
        }
        db.exec('COMMIT');
        return null;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    baselineCandidates({ watchId: id, date, revision }: Binding & { revision: number }) {
      return db
        .prepare(
          "SELECT day AS date,conversation_id AS conversationId,message_id AS messageId,run_id AS runId FROM occurrence WHERE watch_id=? AND day<? AND question_revision=? AND status='completed' ORDER BY day DESC"
        )
        .all(id, date, revision) as BaselineCandidate[];
    },
    freezeBaseline({ watchId: id, date }: Binding, baseline: unknown) {
      const encoded = JSON.stringify(baseline);
      const row = db
        .prepare('SELECT baseline FROM occurrence WHERE watch_id=? AND day=?')
        .get(id, date);
      if (!row || (row.baseline !== null && row.baseline !== encoded))
        reject(500, 'GUI_DAILY_BASELINE_CHANGED');
      db.prepare(
        'UPDATE occurrence SET baseline=? WHERE watch_id=? AND day=? AND baseline IS NULL'
      ).run(encoded, id, date);
    },
    settlement({ watchId: id, date }: Binding, status: string, runId: string | null = null) {
      if (!statusMap.has(status)) reject(500, 'GUI_DAILY_SETTLEMENT_INVALID');
      db.prepare(
        "UPDATE occurrence SET status=?, run_id=COALESCE(run_id,?) WHERE watch_id=? AND day=? AND status IN ('claimed','submitted')"
      ).run(status, runId, id, date);
    },
    emailConfirmed(
      id: string,
      date: string,
      version: string | null,
      { fullWatchEmail = false } = {}
    ) {
      const binding = db
        .prepare(
          "SELECT o.email_version AS old,w.email_version AS current,w.enabled,w.email_confirmed_at_ms AS consentAt,o.instant FROM occurrence o JOIN watch w ON w.id=o.watch_id WHERE o.watch_id=? AND o.day=? AND o.status='completed' AND o.email_state='pending' AND w.email_enabled=1"
        )
        .get(id, date) as
        | {
            old: string | null;
            current: string | null;
            enabled: number;
            consentAt: number | null;
            instant: number;
          }
        | undefined;
      return (
        version !== null &&
        binding?.old === version &&
        binding.current === version &&
        (!fullWatchEmail ||
          (binding.enabled === 1 &&
            binding.consentAt !== null &&
            binding.consentAt <= binding.instant))
      );
    },
    acceptedBrief(id: string, date: string, version: string) {
      const row = queryOne<OccurrenceRow>(
        db.prepare(`SELECT o.* FROM occurrence o JOIN watch w ON w.id=o.watch_id
          WHERE o.watch_id=? AND o.day=? AND o.status='completed' AND o.email_state='accepted'
          AND w.enabled=1 AND w.email_enabled=1 AND o.email_version=? AND w.email_version=o.email_version
          AND w.after_ms<=o.instant AND w.question_revision=o.question_revision
          AND (w.email_confirmed_at_ms IS NULL OR w.email_confirmed_at_ms<=o.instant)`),
        id,
        date,
        version
      );
      return row ? watchEmail(row) : null;
    },
    pendingEmail: () =>
      (
        db
          .prepare(
            "SELECT * FROM occurrence WHERE status='completed' AND email_state='pending' ORDER BY day LIMIT 8"
          )
          .all() as OccurrenceRow[]
      ).map(watchEmail),
    emailSettlement({ watchId: id, date }: Binding, state: string) {
      if (!['accepted', 'not-dispatched', 'unknown', 'unavailable'].includes(state))
        reject(500, 'GUI_DAILY_EMAIL_SETTLEMENT_INVALID');
      db.prepare(
        "UPDATE occurrence SET email_state=? WHERE watch_id=? AND day=? AND email_state='pending'"
      ).run(state, id, date);
    },
    pending: () =>
      (pending.all() as OccurrenceRow[]).map((row) => ({
        ...occurrence(row),
        watchId: row.watch_id
      })),
    close: () => db.close()
  };
  return {
    ...ledger,
    scheduleSnapshot,
    save(value: unknown, id?: string, options: ReadOptions = {}, guard?: WatchGuard) {
      if (!guard) return ledger.save(value, id, options);
      const { requestId } = watchInput(value);
      if (id !== undefined || !requestId) reject(400, 'GUI_DAILY_WATCH_INVALID');
      db.exec('BEGIN IMMEDIATE');
      try {
        if (!byId(requestId) && scheduleSnapshot().scheduleSetHash !== guard.expectedHash)
          reject(409, 'HOME_SCHEDULE_RECOMMENDATION_STALE');
        const result = ledger.save(value, id, options);
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    }
  };
}

import type { DatabaseSync } from 'node:sqlite';
import type { dailySlot as computeDailySlot } from './daily-watch.mts';
export type DigestConfig = {
  local_time: string;
  enabled: number;
  after_ms: number;
  recipient_version: string | null;
};
export type DigestDay = {
  recipient_version: string;
  status: string;
  instant: number;
  rows_json: string;
};
export type SlotWatch = {
  id: string;
  local_time: string;
  enabled: number;
  config_version: string | null;
  after_ms: number;
  status: string | null;
  conversation_id: string | null;
  message_id: string | null;
  run_id: string | null;
};
export type DigestRow = {
  watchId: string;
  localTime: string;
  status: string;
  conversationId?: string;
  messageId?: string;
  runId?: string;
};
// Persistent control plane for one Owner digest slot. No model or mail provider
// is called here. SQLite claims the local-day identity and freezes its rows.
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
function fail(status: number, code: string): never {
  throw Object.assign(new Error(code), { status, code });
}

export function validateDigest(
  input: unknown,
  recipientVersion: string | null
): asserts input is { enabled: boolean; localTime: string } {
  if (
    !input ||
    typeof input !== 'object' ||
    !('enabled' in input) ||
    !('localTime' in input) ||
    Array.isArray(input) ||
    Object.keys(input).sort().join(',') !== 'enabled,localTime' ||
    typeof input.enabled !== 'boolean' ||
    typeof input.localTime !== 'string' ||
    !time.test(input.localTime)
  )
    fail(400, 'GUI_DIGEST_INVALID');
  if (input.enabled && !recipientVersion) fail(409, 'GUI_DIGEST_NOT_CONFIGURED');
}
export function digestRow(
  x: SlotWatch,
  current: number,
  dailySlot: typeof computeDailySlot,
  profileVersion: string | null,
  autorun: boolean
) {
  const start = dailySlot(current, x.local_time).instant;
  let status = x.status;
  if (status === 'claimed') status = 'unknown';
  if (!status)
    status =
      !x.enabled || !autorun || x.config_version !== profileVersion || start < x.after_ms
        ? 'not-run'
        : start > current
          ? 'not-run'
          : 'pending';
  const row: DigestRow = { watchId: x.id, localTime: x.local_time, status };
  if (status === 'completed') {
    if (x.conversation_id && x.message_id && x.run_id)
      Object.assign(row, {
        conversationId: x.conversation_id,
        messageId: x.message_id,
        runId: x.run_id
      });
    else row.status = 'missing';
  }
  return row;
}
export function openDailyDigestSchedule(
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
        fail(500, 'GUI_DIGEST_SETTLEMENT_INVALID');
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

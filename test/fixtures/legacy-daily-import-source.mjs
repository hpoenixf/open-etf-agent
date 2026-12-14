import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Synthetic rows of the released legacy format. Keep only the input schema
// and fixed test data, not the retired behavior or a serialized database.
export async function seedLegacyDailyImport(projectDir, { question, configVersion, start, due }) {
  const sidecar = join(projectDir, 'gui-daily-watch');
  await mkdir(sidecar, { mode: 0o700 });
  const db = new DatabaseSync(join(sidecar, 'watch.sqlite'));
  const first = 'w' + '1'.repeat(24),
    second = 'w' + '2'.repeat(24);
  const emailVersion = 'injected-owner-mail@1',
    digestVersion = 'synthetic-digest';
  const day = '2027-02-04',
    messageId = 'day-' + day,
    digestQuestion = 'Digest fixture',
    runId = 'synthetic-original';
  const conversation = (id) => 'daily-' + id + '-2027';
  try {
    db.exec(`
      PRAGMA foreign_keys=ON;
      CREATE TABLE watch(id TEXT PRIMARY KEY,question TEXT NOT NULL,local_time TEXT NOT NULL,enabled INTEGER NOT NULL,after_ms INTEGER NOT NULL,email_enabled INTEGER NOT NULL,email_version TEXT,config_version TEXT,question_revision INTEGER NOT NULL DEFAULT 1,email_confirmed_at_ms INTEGER,digest_version TEXT);
      CREATE TABLE occurrence(watch_id TEXT NOT NULL REFERENCES watch(id),day TEXT NOT NULL,instant INTEGER NOT NULL,question TEXT NOT NULL,conversation_id TEXT NOT NULL,message_id TEXT NOT NULL,run_id TEXT,status TEXT NOT NULL,email_state TEXT NOT NULL,email_version TEXT,question_revision INTEGER,baseline TEXT,PRIMARY KEY(watch_id,day));
      CREATE TABLE digest_config(id INTEGER PRIMARY KEY CHECK(id=1),local_time TEXT NOT NULL,enabled INTEGER NOT NULL,after_ms INTEGER NOT NULL,recipient_version TEXT);
      CREATE TABLE digest_day(day TEXT PRIMARY KEY,instant INTEGER NOT NULL,status TEXT NOT NULL,recipient_version TEXT NOT NULL,rows_json TEXT NOT NULL);
    `);
    const watch = db.prepare('INSERT INTO watch VALUES(?, ?, ?, 1, ?, ?, ?, ?, 1, ?, ?)');
    watch.run(
      first,
      question,
      '09:00',
      start,
      due ? 1 : 0,
      due ? emailVersion : null,
      configVersion,
      due ? start : null,
      null
    );
    if (due) {
      watch.run(
        second,
        digestQuestion,
        '09:00',
        start,
        0,
        null,
        configVersion,
        null,
        digestVersion
      );
      const occurrence = db.prepare(
        'INSERT INTO occurrence VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)'
      );
      occurrence.run(
        first,
        day,
        due,
        question,
        conversation(first),
        messageId,
        runId,
        'completed',
        'pending',
        emailVersion,
        'null'
      );
      occurrence.run(
        second,
        day,
        due,
        digestQuestion,
        conversation(second),
        messageId,
        null,
        'claimed',
        'off',
        null,
        null
      );
      db.prepare('INSERT INTO digest_config VALUES (1, ?, 1, ?, ?)').run(
        '09:00',
        start,
        digestVersion
      );
      db.prepare('INSERT INTO digest_day VALUES (?, ?, ?, ?, ?)').run(
        day,
        due,
        'claimed',
        digestVersion,
        JSON.stringify([{ watchId: second, localTime: '09:00', status: 'unknown' }])
      );
    }
  } finally {
    db.close();
  }
  const history = (id) => ({
    date: day,
    scheduledAt: new Date(due).toISOString(),
    conversationId: conversation(id),
    messageId
  });
  const common = {
    localTime: '09:00',
    timeZone: 'Asia/Shanghai',
    enabled: true,
    requiresReview: false
  };
  const expected = due
    ? [
        {
          ...common,
          id: first,
          question,
          emailEnabled: true,
          digestEnabled: false,
          emailConfirmed: true,
          digestConfirmed: false,
          history: [
            {
              ...history(first),
              runId,
              baseline: null,
              emailStatus: 'pending',
              status: 'completed'
            }
          ]
        },
        {
          ...common,
          id: second,
          question: digestQuestion,
          emailEnabled: false,
          digestEnabled: true,
          emailConfirmed: false,
          digestConfirmed: true,
          history: [{ ...history(second), runId: null, emailStatus: 'off', status: 'unknown' }]
        }
      ]
    : undefined;
  return { watchIds: [first, second], day, emailVersion, digestVersion, expected };
}

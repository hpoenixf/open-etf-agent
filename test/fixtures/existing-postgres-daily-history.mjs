import assert from 'node:assert/strict';
import { dailyTransaction } from '../../src/gui-host/daily-postgres.mts';

// Synthetic already-existing PG receipts. There is no legacy file or conversion.
export async function seedExistingPostgresDailyHistory(
  db,
  { question, configVersion, start, due }
) {
  const first = 'w' + '1'.repeat(24),
    second = 'w' + '2'.repeat(24);
  const emailVersion = 'injected-owner-mail@1',
    digestVersion = 'synthetic-digest';
  const day = '2027-02-04',
    messageId = 'day-' + day,
    digestQuestion = 'Digest fixture',
    runId = 'synthetic-original';
  const conversation = (id) => 'daily-' + id + '-2027';
  await dailyTransaction(db, false, async (tx, existing) => {
    assert.equal(existing, undefined);
    await tx.query('INSERT INTO daily_binding(origin) VALUES ($1)', ['a'.repeat(64)]);
    await tx.query(
      `INSERT INTO daily_watch(id,position,question,local_time,enabled,after_ms,email_enabled,
        email_version,config_version,question_revision,email_confirmed_at_ms,digest_version)
      VALUES ($1,1,$2,'09:00',1,$3,1,$4,$5,1,$3,NULL),
        ($6,2,$7,'09:00',1,$3,0,NULL,$5,1,NULL,$8)`,
      [first, question, start, emailVersion, configVersion, second, digestQuestion, digestVersion]
    );
    await tx.query(
      `INSERT INTO daily_occurrence(watch_id,day,instant,question,conversation_id,message_id,
        run_id,status,email_state,email_version,question_revision,baseline,imported)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'completed','pending',$8,1,'null',TRUE),
        ($9,$2,$3,$10,$11,$6,NULL,'claimed','off',NULL,1,NULL,TRUE)`,
      [
        first,
        day,
        due,
        question,
        conversation(first),
        messageId,
        runId,
        emailVersion,
        second,
        digestQuestion,
        conversation(second)
      ]
    );
    await tx.query(
      "INSERT INTO daily_digest_config(id,local_time,enabled,after_ms,recipient_version) VALUES (1,'09:00',1,$1,$2)",
      [start, digestVersion]
    );
    await tx.query(
      "INSERT INTO daily_digest_day(day,instant,status,recipient_version,rows_json,imported) VALUES ($1,$2,'claimed',$3,$4,TRUE)",
      [
        day,
        due,
        digestVersion,
        JSON.stringify([{ watchId: second, localTime: '09:00', status: 'unknown' }])
      ]
    );
  });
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
  const expected = [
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
  ];
  return { watchIds: [first, second], day, emailVersion, digestVersion, expected };
}

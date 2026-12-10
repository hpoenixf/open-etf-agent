import { describeDigest, openDailyDigestSchedule } from './gui-daily-digest.mjs';
import { openDailyStore } from './gui-daily-store.mjs';
import { randomUUID } from 'node:crypto';
export const DAILY_TIME_ZONE = 'Asia/Shanghai';
const clock = new Intl.DateTimeFormat('sv-SE', {
  timeZone: DAILY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit'
});
const zone = new Intl.DateTimeFormat('en', {
  timeZone: DAILY_TIME_ZONE,
  timeZoneName: 'longOffset'
});
const pickDay = (now) => clock.format(now);
const watchId = /^w[0-9a-f]{24}$/;
const timeInput = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const statusMap = new Set(['submitted', 'completed', 'failed', 'cancelled', 'unknown']);
const reject = (status, code) => {
  throw Object.assign(new Error(code), { status, code });
};

export function dailySlot(now, localTime) {
  const date = pickDay(now);
  const offset = zone.formatToParts(now).find((p) => p.type === 'timeZoneName')?.value;
  if (!/^GMT[+-]\d\d:\d\d$/.test(offset) || !timeInput.test(localTime))
    reject(400, 'GUI_DAILY_TIME_INVALID');
  return { date, instant: Date.parse(date + 'T' + localTime + ':00' + offset.slice(3)) };
}

function watchInput(value) {
  if (
    !value ||
    Array.isArray(value) ||
    ![
      'enabled,localTime,question',
      'emailEnabled,enabled,localTime,question',
      'emailEnabled,enabled,localTime,question,requestId',
      'enabled,localTime,question,requestId',
      'digestEnabled,enabled,localTime,question',
      'digestEnabled,enabled,localTime,question,requestId'
    ].includes(Object.keys(value).sort().join(',')) ||
    (value.digestEnabled !== undefined && typeof value.digestEnabled !== 'boolean') ||
    (value.emailEnabled !== undefined && typeof value.emailEnabled !== 'boolean') ||
    (value.requestId !== undefined &&
      (typeof value.requestId !== 'string' || !watchId.test(value.requestId))) ||
    typeof value.localTime !== 'string' ||
    !timeInput.test(value.localTime) ||
    typeof value.enabled !== 'boolean' ||
    typeof value.question !== 'string' ||
    !value.question.trim() ||
    Buffer.byteLength(value.question) > 12000 ||
    value.question.includes('\0') ||
    Buffer.from(value.question).toString('utf8') !== value.question
  )
    reject(400, 'GUI_DAILY_WATCH_INVALID');
  return value;
}
function show(row) {
  return {
    id: row.id,
    question: row.question,
    localTime: row.local_time,
    timeZone: DAILY_TIME_ZONE,
    enabled: row.enabled === 1,
    emailEnabled: row.email_enabled === 1
  };
}
function occurrence(row) {
  return {
    date: row.day,
    scheduledAt: new Date(row.instant).toISOString(),
    conversationId: row.conversation_id,
    messageId: row.message_id,
    runId: row.run_id,
    ...(row.baseline ? { baseline: JSON.parse(row.baseline) } : {}),
    emailStatus: row.email_state,
    status: row.status === 'claimed' ? 'unknown' : row.status
  };
}

export async function openGuiDailyWatch(projectDir, { now = Date.now, postgres } = {}) {
  const store = await openDailyStore(projectDir, postgres);
  // One operation, one transaction. The same ordered SQL runs on the local
  // developer database or on a qualified async PostgreSQL connection.
  const read =
    (fn) =>
    (...args) =>
      store.run(fn(...args), true);
  const write =
    (fn) =>
    (...args) =>
      store.run(fn(...args), false);
  const byId = (id) => ['row', 'SELECT * FROM watch WHERE id=$1', id];
  function* list({ emailVersion = null, configVersion = null, digestVersion = null } = {}) {
    const watches = yield ['rows', 'SELECT * FROM watch ORDER BY rowid'];
    const latest = yield [
      'rows',
      `SELECT * FROM (
        SELECT o.*, row_number() OVER (PARTITION BY watch_id ORDER BY day DESC) AS num FROM occurrence o
      ) recent WHERE num<=14 ORDER BY watch_id,day DESC`
    ];
    const histories = new Map();
    for (const item of latest) {
      if (!histories.has(item.watch_id)) histories.set(item.watch_id, []);
      histories.get(item.watch_id).push(occurrence(item));
    }
    return watches.map((row) => ({
      ...show(row),
      digestEnabled: row.digest_version != null,
      digestConfirmed: digestVersion !== null && row.digest_version === digestVersion,
      emailConfirmed: emailVersion !== null && row.email_version === emailVersion,
      requiresReview: row.enabled === 1 && row.config_version !== configVersion,
      history: histories.get(row.id) ?? []
    }));
  }
  return {
    digest: openDailyDigestSchedule({ read, write, now, dailySlot }),
    list: read(list),
    // One consistent snapshot for the whole HTTP response.
    snapshot: read(function* (versions) {
      return {
        digest: yield* describeDigest(versions.digestVersion),
        items: yield* list(versions)
      };
    }),
    save: write(function* (
      value,
      id,
      {
        emailVersion: confirmedVersion = null,
        configVersion = null,
        digestVersion: confirmedDigest = null,
        fullWatchEmail = false
      } = {}
    ) {
      const { question, localTime, enabled, requestId } = watchInput(value),
        time = Number(now());
      let emailEnabled = value.emailEnabled,
        emailVersion = emailEnabled === true ? (confirmedVersion ?? null) : null;
      let digestVersion = value.digestEnabled === true ? confirmedDigest : null;
      if (id === undefined) {
        emailEnabled ??= false;
        id = requestId ?? 'w' + randomUUID().replaceAll('-', '').slice(0, 24);
        yield [
          'change',
          'INSERT INTO watch (id,question,local_time,enabled,after_ms,email_enabled,email_version,config_version,digest_version,email_confirmed_at_ms) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING',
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
        ];
        const saved = yield byId(id);
        if (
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
        const before = watchId.test(id) && (yield byId(id));
        if (!before) reject(404, 'NOT_FOUND');
        const emailConfirmedAt =
          value.emailEnabled === undefined
            ? before.email_confirmed_at_ms
            : fullWatchEmail && emailEnabled && emailVersion
              ? before.email_enabled === 1 && before.email_version === emailVersion
                ? (before.email_confirmed_at_ms ?? time)
                : time
              : null;
        if (value.digestEnabled === undefined) digestVersion = before.digest_version;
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
          yield [
            'change',
            'UPDATE watch SET question=$1,local_time=$2,enabled=$3,after_ms=$4,email_enabled=$5,email_version=$6,email_confirmed_at_ms=$7,config_version=$8,question_revision=question_revision+$9 WHERE id=$10',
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
          ];
        else if (
          before.email_enabled !== Number(emailEnabled) ||
          before.email_version !== emailVersion ||
          before.email_confirmed_at_ms !== emailConfirmedAt
        )
          yield [
            'change',
            'UPDATE watch SET email_enabled=$1,email_version=$2,email_confirmed_at_ms=$3 WHERE id=$4',
            Number(emailEnabled),
            emailVersion,
            emailConfirmedAt,
            id
          ];
        if (before.digest_version !== digestVersion)
          yield ['change', 'UPDATE watch SET digest_version=$1 WHERE id=$2', digestVersion, id];
      }
      return show(yield byId(id));
    }),

    claim: write(function* (
      configVersion = null,
      { perWatchEmail = true, fullWatchEmail = false, emailVersion = null } = {}
    ) {
      const time = Number(now());
      for (const row of yield [
        'rows',
        'SELECT * FROM watch WHERE enabled=1 ORDER BY local_time,rowid'
      ]) {
        const { date, instant } = dailySlot(time, row.local_time);
        // No catch-up for earlier calendar days or when first enabling/editing a
        // watch after the slot. Keep one occurrence identity even after edits.
        if (instant > time || instant < row.after_ms || row.config_version !== configVersion)
          continue;
        const conversationId = 'daily-' + row.id + '-' + date.slice(0, 4),
          messageId = 'day-' + date;
        const emailAllowed =
          perWatchEmail &&
          row.email_enabled &&
          (!fullWatchEmail ||
            (emailVersion !== null &&
              row.email_version === emailVersion &&
              row.email_confirmed_at_ms !== null &&
              row.email_confirmed_at_ms <= instant));
        const inserted = yield [
          'change',
          "INSERT INTO occurrence (watch_id,day,instant,question,conversation_id,message_id,run_id,status,email_state,email_version,question_revision) VALUES($1,$2,$3,$4,$5,$6,NULL,'claimed',$7,$8,$9) ON CONFLICT DO NOTHING",
          row.id,
          date,
          instant,
          row.question,
          conversationId,
          messageId,
          emailAllowed ? 'pending' : 'off',
          row.email_version,
          row.question_revision
        ];
        if (inserted) {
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

      return null;
    }),
    baselineCandidates: read(function* ({ watchId: id, date, revision }) {
      return yield [
        'rows',
        `SELECT day AS date,conversation_id AS "conversationId",message_id AS "messageId",run_id AS "runId" FROM occurrence WHERE watch_id=$1 AND day<$2 AND question_revision=$3 AND status='completed' ORDER BY day DESC`,
        id,
        date,
        revision
      ];
    }),
    freezeBaseline: write(function* ({ watchId: id, date }, baseline) {
      const encoded = JSON.stringify(baseline);
      const row = yield [
        'row',
        'SELECT baseline FROM occurrence WHERE watch_id=$1 AND day=$2',
        id,
        date
      ];
      if (!row || (row.baseline !== null && row.baseline !== encoded))
        reject(500, 'GUI_DAILY_BASELINE_CHANGED');
      yield [
        'change',
        'UPDATE occurrence SET baseline=$1 WHERE watch_id=$2 AND day=$3 AND baseline IS NULL',
        encoded,
        id,
        date
      ];
    }),
    settlement: write(function* ({ watchId: id, date }, status, runId = null) {
      if (!statusMap.has(status)) reject(500, 'GUI_DAILY_SETTLEMENT_INVALID');
      yield [
        'change',
        "UPDATE occurrence SET status=$1, run_id=COALESCE(run_id,$2) WHERE watch_id=$3 AND day=$4 AND status IN ('claimed','submitted')",
        status,
        runId,
        id,
        date
      ];
    }),
    emailConfirmed: read(function* (id, date, version, { fullWatchEmail = false } = {}) {
      const binding = yield [
        'row',
        `SELECT o.email_version AS old,w.email_version AS "current",w.enabled,w.email_confirmed_at_ms AS "consentAt",o.instant FROM occurrence o JOIN watch w ON w.id=o.watch_id WHERE o.watch_id=$1 AND o.day=$2 AND o.status='completed' AND o.email_state='pending' AND w.email_enabled=1`,
        id,
        date
      ];
      return (
        version !== null &&
        binding?.old === version &&
        binding.current === version &&
        (!fullWatchEmail ||
          (binding.enabled === 1 &&
            binding.consentAt !== null &&
            binding.consentAt <= binding.instant))
      );
    }),

    pendingEmail: read(function* () {
      return (yield [
        'rows',
        "SELECT * FROM occurrence WHERE status='completed' AND email_state='pending' ORDER BY day LIMIT 8"
      ]).map((row) => {
        const label = /^(?:【(早报|晚报)】|(早报|晚报)(?:[：:]|\r?\n|$))/u.exec(row.question);
        return {
          ...occurrence(row),
          watchId: row.watch_id,
          ...(label ? { briefLabel: label[1] ?? label[2] } : {})
        };
      });
    }),
    emailSettlement: write(function* ({ watchId: id, date }, state) {
      if (!['accepted', 'not-dispatched', 'unknown', 'unavailable'].includes(state))
        reject(500, 'GUI_DAILY_EMAIL_SETTLEMENT_INVALID');
      yield [
        'change',
        "UPDATE occurrence SET email_state=$1 WHERE watch_id=$2 AND day=$3 AND email_state='pending'",
        state,
        id,
        date
      ];
    }),

    pending: read(function* () {
      return (yield [
        'rows',
        "SELECT * FROM occurrence WHERE status IN ('claimed','submitted') ORDER BY day"
      ]).map((row) => ({ ...occurrence(row), watchId: row.watch_id }));
    }),
    close: store.close
  };
}

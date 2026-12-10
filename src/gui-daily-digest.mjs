// Freeze the owner digest and its recipients in the same transaction as the claim.
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const fail = (status, code) => {
  throw Object.assign(new Error(code), { status, code });
};

const config = ['row', 'SELECT * FROM digest_config WHERE id=1'];
export function* describeDigest(version) {
  const row = yield config;
  return {
    localTime: row?.local_time ?? null,
    enabled: row?.enabled === 1,
    requiresConfirmation: row?.enabled === 1 && version !== row.recipient_version,
    history: (yield ['rows', 'SELECT day,status FROM digest_day ORDER BY day DESC LIMIT 14']).map(
      (x) => ({ date: x.day, status: x.status === 'claimed' ? 'unknown' : x.status })
    )
  };
}

export function openDailyDigestSchedule({ read, write, now, dailySlot }) {
  return {
    describe: read(describeDigest),
    save: write(function* (input, recipientVersion) {
      if (
        !input ||
        Array.isArray(input) ||
        Object.keys(input).sort().join(',') !== 'enabled,localTime' ||
        typeof input.enabled !== 'boolean' ||
        typeof input.localTime !== 'string' ||
        !time.test(input.localTime)
      )
        fail(400, 'GUI_DIGEST_INVALID');
      if (input.enabled && !recipientVersion) fail(409, 'GUI_DIGEST_NOT_CONFIGURED');
      const old = yield config,
        enabled = Number(input.enabled),
        version = input.enabled ? recipientVersion : null;
      if (
        !old ||
        old.local_time !== input.localTime ||
        old.enabled !== enabled ||
        old.recipient_version !== version
      )
        yield [
          'change',
          old
            ? 'UPDATE digest_config SET local_time=$1,enabled=$2,after_ms=$3,recipient_version=$4 WHERE id=1'
            : 'INSERT INTO digest_config(id,local_time,enabled,after_ms,recipient_version) VALUES(1,$1,$2,$3,$4)',
          input.localTime,
          enabled,
          Number(now()),
          version
        ];
      return yield* describeDigest(recipientVersion);
    }),
    confirmed: read(function* (date, recipientVersion) {
      const current = yield config,
        day = yield ['row', 'SELECT * FROM digest_day WHERE day=$1', date];
      if (
        current?.enabled !== 1 ||
        recipientVersion == null ||
        current.recipient_version !== recipientVersion ||
        day?.recipient_version !== recipientVersion ||
        day.status !== 'claimed' ||
        day.instant < current.after_ms
      )
        return false;
      const confirmed = new Set(
        (yield ['rows', 'SELECT id FROM watch WHERE digest_version=$1', recipientVersion]).map(
          (row) => row.id
        )
      );
      return JSON.parse(day.rows_json).every((row) => confirmed.has(row.watchId));
    }),
    claim: write(function* (recipientVersion, profileVersion, autorun) {
      const setting = yield config;
      if (!setting?.enabled || !recipientVersion || setting.recipient_version !== recipientVersion)
        return null;
      const current = Number(now()),
        { date, instant } = dailySlot(current, setting.local_time);
      if (
        instant > current ||
        instant < setting.after_ms ||
        (yield ['row', 'SELECT 1 FROM digest_day WHERE day=$1', date])
      )
        return null;
      const rows = (yield [
        'rows',
        `SELECT w.id,w.local_time,w.enabled,w.config_version,w.after_ms,
         o.status,o.conversation_id,o.message_id,o.run_id
         FROM watch w LEFT JOIN occurrence o ON o.watch_id=w.id AND o.day=$1
         WHERE w.digest_version=$2 ORDER BY w.local_time,w.rowid`,
        date,
        recipientVersion
      ]).map((x) => {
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
        const row = { watchId: x.id, localTime: x.local_time, status };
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
      });
      yield [
        'change',
        "INSERT INTO digest_day(day,instant,status,recipient_version,rows_json) VALUES($1,$2,'claimed',$3,$4)",
        date,
        instant,
        recipientVersion,
        JSON.stringify(rows)
      ];
      return { date, rows };
    }),
    settle: write(function* (date, status) {
      if (!['accepted', 'not-dispatched', 'unknown', 'unavailable', 'empty'].includes(status))
        fail(500, 'GUI_DIGEST_SETTLEMENT_INVALID');
      yield [
        'change',
        "UPDATE digest_day SET status=$1 WHERE day=$2 AND status='claimed'",
        status,
        date
      ];
    }),
    pending: read(function* () {
      return yield [
        'rows',
        "SELECT day AS date FROM digest_day WHERE status='claimed' ORDER BY day DESC"
      ];
    })
  };
}

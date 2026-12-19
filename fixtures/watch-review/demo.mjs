import { reviewWatches, reviewHistory } from '../../src/schedule/watch-review.mts';
import { observeAlert, alertHistory } from '../../src/schedule/watch-alert.mts';
import { diagnoseWatch } from '../../src/schedule/watch-diagnostics.mts';
import { disclosureWindow } from '../../src/schedule/watch-calendar.mts';
import { dailySlot } from '../../src/gui-host/daily-watch.mts';
import { disciplineHistory, disciplineViews } from '../../src/schedule/watch-discipline.mts';

export const iso = (day, time = '07:05') =>
  '2026-11-' + String(day).padStart(2, '0') + 'T' + time + ':00.000Z';
const day = (n) => iso(n).slice(0, 10);
export const open = (n) => ({
  date: day(n),
  trading: true,
  observedOn: day(n),
  opens: iso(n, '07:00'),
  expires: iso(n, '08:00'),
  recess: [iso(n, '03:30'), iso(n, '05:00')]
});
export const calendar = {
  market: 'SSE',
  zone: 'Asia/Shanghai',
  version: 'demo-1',
  metric: 'fee',
  days: [
    open(6),
    { date: day(7), trading: false },
    { date: day(8), trading: false },
    ...[9, 10, 11, 12, 13].map(open)
  ]
};
export const delayed = {
  zone: 'America/New_York',
  market: 'US',
  metric: 'unit-nav',
  version: 'delayed-1',
  days: [
    { date: day(9), trading: false },
    {
      date: day(10),
      trading: true,
      observedOn: day(6),
      opens: iso(10, '14:00'),
      expires: iso(10, '16:00')
    }
  ]
};
export const owner = 'demo-owner';
export const followUp = { id: 'fu-' + 'a'.repeat(48), state: 'open', revision: 1 };
export const rule = {
  enabled: true,
  version: 'fee-v1',
  instrument: 'SSE:510000',
  priority: 5,
  baseline: 20,
  threshold: 5,
  unit: 'bp',
  source: 'user-rule',
  kind: 'change'
};
export const sample = {
  instrument: rule.instrument,
  metric: 'fee',
  source: 'issuer',
  version: 'notice-v1',
  observedOn: day(9),
  disclosed: iso(9, '07:00'),
  fetched: iso(9, '07:02'),
  status: 'ok',
  value: 15,
  unit: 'bp'
};
export const item = { calendar, followUp, rule, sample };
export const hard = {
  ...item,
  calendar: { ...calendar, metric: 'sector-weight' },
  rule: { ...rule, version: 'sector-v1', kind: 'hard', unit: 'percent', threshold: 20 },
  sample: { ...sample, metric: 'sector-weight', version: 'holdings-v1', unit: 'percent', value: 21 }
};
export const candidateSet = [
  { ...item, sample: { ...sample, version: 'old', value: 20 } },
  item,
  { ...item, sample: { ...sample, source: 'reprint', fetched: iso(9, '07:04') } },
  { ...item, sample: { ...sample, status: 'stale' } },
  { ...item, sample: null }
];
export const host = (directory) => ({
  owner,
  directory,
  now: iso(9),
  budget: 1,
  authorize: (id, revision) => id === followUp.id && revision === 1,
  review: async () => ({ explanation: '合成复核，回查费率公告。' })
});
export const signal = (level, i) => ({
  followUp,
  ruleVersion: 'risk-v1',
  level,
  origin: ['follow-up', 'morning', 'evening'][i % 3],
  at: iso(9, '07:' + String(i + 1).padStart(2, '0')),
  validUntil: iso(9, '08:00'),
  evidence: 'notice-' + i
});
export const alertHost = (directory) => ({
  owner,
  directory,
  now: iso(9, '07:30'),
  binding: () => ({
    enabled: true,
    verified: true,
    revision: 'confirmed-v1',
    recipientRef: 'mock-only'
  }),
  simulate: async ({ idempotencyKey }) => ({
    status: 'accepted',
    receiptId: 'mock-' + idempotencyKey
  })
});
const watchId = 'w' + 'f'.repeat(24);
const config = {
  owner,
  id: watchId,
  after_ms: Date.parse(iso(6, '00:00')),
  local_time: '15:05',
  enabled: 1,
  targets: 2
};
const attempt = (n, covered, status, email_state, changed = null, lag = 30) => {
  const { date, instant } = dailySlot(Date.parse(iso(n)), config.local_time);
  return {
    owner,
    watch_id: watchId,
    day: date,
    instant,
    at: instant + lag * 1000,
    covered,
    reviews: changed ? 1 : 0,
    status,
    email_state,
    changed
  };
};
export const diagnostic = {
  owner,
  watchId,
  calendar,
  from: Date.parse(iso(6, '00:00')),
  now: Date.parse(iso(12, '09:00')),
  configurations: [config],
  heartbeats: [{ owner, at: Date.parse(iso(12, '08:00')) }],
  attempts: [
    attempt(6, 0, 'failed', 'off'),
    attempt(6, 2, 'completed', 'off', false, 90),
    attempt(9, 1, 'completed', 'accepted', true),
    attempt(10, 0, 'failed', 'off'),
    attempt(12, 2, 'completed', 'not-dispatched', true)
  ]
};

if (import.meta.main) {
  const [mode, directory] = process.argv.slice(2);
  const print = (data) => console.log(JSON.stringify(data, null, 2));
  const requireDir = () => {
    if (!directory) throw Error('Choose a private demo directory');
  };
  if (mode === 'review') {
    requireDir();
    const decisions = await reviewWatches(candidateSet, host(directory));
    print({ decisions, history: reviewHistory(directory, owner) });
  } else if (mode === 'alerts') {
    requireDir();
    for (const [i, level] of ['notice', 'notice', 'severe', 'notice', 'clear', 'notice'].entries())
      await observeAlert(signal(level, i), alertHost(directory));
    print(alertHistory(directory, owner, followUp.id, 'risk-v1'));
  } else if (mode === 'discipline') {
    requireDir();
    const [review] = await reviewWatches([hard], {
      ...host(directory),
      review: async () => ({ explanation: '模型认为无需关注', counterevidence: '待确认行业分类' })
    });
    const fact = review.fact;
    const versions = disciplineHistory(
      [
        { rule: fact.rule, snapshot: fact.snapshot },
        { rule: fact.rule, snapshot: { ...fact.snapshot, version: 'holdings-v2', actual: 19 } }
      ],
      () => true
    );
    print({ review, versions, corrected: disciplineViews(versions[1]) });
  } else if (mode === 'calendar') {
    print([
      disclosureWindow({ ...calendar, metric: 'close' }, iso(9, '03:45'), null),
      disclosureWindow(delayed, iso(10, '13:59'), null),
      disclosureWindow(delayed, iso(10, '14:15'), {
        ...sample,
        metric: 'unit-nav',
        unit: 'currency-per-share',
        observedOn: day(6),
        disclosed: iso(10, '14:02'),
        fetched: iso(10, '14:04')
      })
    ]);
  } else if (mode === 'diagnose') print(diagnoseWatch(diagnostic));
  else throw Error('Choose review, alerts, discipline, calendar or diagnose');
}

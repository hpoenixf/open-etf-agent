// Synthetic only. Emit one input document to stdout for inspection or replay.
const day = (n) => '2026-01-' + String(n).padStart(2, '0') + 'T16:00:00Z';
const metric = {
  instrument: 'XTEST:ABC',
  share: 'A',
  indicator: 'tracking-error',
  unit: 'bp',
  basis: 'annualized-v1'
};
const methods = [
  { key: 'Lin', alias: 'Lin', kind: 'human', version: 'manual-v1' },
  {
    key: 'Bot',
    alias: 'Bot',
    kind: 'agent',
    version: 'study-v1',
    model: 'demo@1-temp0',
    prompt: 'p1'
  },
  { key: 'Fixed', alias: 'Fixed', kind: 'rule', version: 'above-v1' }
];
const questions = [],
  entries = [];
for (let i = 1; i <= 11; i++) {
  const id = 'Q' + i,
    due = day(i === 11 ? 25 : 10);
  questions.push({
    id,
    metric: { ...metric, instrument: 'XTEST:' + i },
    baseline: 20,
    baselineRef: 'report/' + id + '/v1#table',
    cutoff: day(1),
    lock: day(4),
    horizon: i === 11 ? 'long' : 'short',
    due,
    event: 'above-baseline',
    disclosure: {
      metric: { ...metric, instrument: 'XTEST:' + i },
      periodEnd: due,
      published: day(i === 11 ? 26 : 11),
      value: i <= 6 ? 22 : 19,
      source: 'filing/' + id + '/v2#table'
    }
  });
  for (const { alias } of methods) {
    if (alias === 'Lin' && ![1, 2, 5].includes(i)) continue;
    if (alias === 'Bot' && i > 4) continue;
    entries.push({
      id: alias + i,
      method: alias,
      question: id,
      report: 'report/' + alias + '/' + id + '/v1',
      evidence: 'notes/' + alias + '/' + id,
      published: day(2),
      recorded: day(3),
      direction: alias === 'Lin' ? 'not-above' : 'above',
      confidence: alias === 'Fixed' ? 0.8 : 'high'
    });
  }
}
export const judgments = {
  asOf: day(15),
  frozenAt: day(1),
  minimum: 12,
  high: 0.8,
  questions,
  methods,
  entries
};
const mark = (n, price) => ({
  instrument: 'XTEST:ABC',
  share: 'A',
  currency: 'CNY',
  unit: 'per-share',
  kind: 'close',
  observed: day(n),
  published: day(n),
  fetched: day(n),
  version: 'exchange-v1',
  price,
  adjustment: 'raw',
  factor: 1
});
export const revision = {
  original: {
    asOf: day(11),
    data: {
      start: mark(1, 10),
      end: mark(10, 9.8),
      events: [{ effective: day(8), known: day(7), version: 'notice-v1', cash: 0.2, ratio: 1 }]
    }
  }
};
const adjusted = {
  start: { ...mark(1, 10), adjustment: 'total-return' },
  end: { ...mark(10, 9.8), adjustment: 'total-return', factor: 1.01 },
  events: []
};
export const correction = {
  original: { asOf: day(11), data: adjusted },
  revised: {
    asOf: day(14),
    data: {
      ...adjusted,
      end: {
        ...adjusted.end,
        version: 'exchange-v2',
        published: day(13),
        fetched: day(13),
        factor: 1.02
      }
    }
  }
};
const sample = (id, p, e) => ({
  id,
  published: day(1),
  recorded: day(2),
  planned: day(p),
  end: day(e)
});
export const execution = {
  asOf: day(12),
  marketRule: 'XTEST: supplied close eligibility; no same-close entry',
  calendarVersion: 'demo-v1',
  policy: 'defer',
  feeBps: 20,
  slippageBps: 10,
  sessions: [
    { at: day(2), state: 'closed' },
    { at: day(3), state: 'halted' },
    { at: day(4), state: 'restricted' },
    { at: day(5), state: 'missing' },
    { at: day(6), state: 'open', price: 10, benchmark: 100 },
    { at: day(7), state: 'open', price: 11, distribution: 0.2, benchmark: 105 }
  ],
  cases: [
    sample('ok', 2, 7),
    sample('blocked', 3, 4),
    sample('missing', 5, 6),
    sample('pending', 6, 15),
    { ...sample('late', 6, 7), recorded: day(8) }
  ]
};
if (import.meta.main) {
  const name = process.argv[2];
  const frozen = structuredClone(judgments);
  frozen.asOf = day(4);
  for (const q of frozen.questions) delete q.disclosure;
  const inputs = { frozen, judgments, revision, correction, execution };
  if (!Object.hasOwn(inputs, name))
    throw Error('Choose frozen, judgments, revision, correction or execution');
  console.log(JSON.stringify(inputs[name], null, 2));
}

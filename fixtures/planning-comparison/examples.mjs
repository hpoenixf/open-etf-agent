const source = (ref) => ({ kind: 'synthetic', ref });
export const event = (id, kind, yuan, start = 1, end = 12, status = 'confirmed') => ({
  id,
  kind,
  cents: 100 * yuan,
  start,
  end,
  status,
  source: source(id)
});
const plan = (initial, floor, events) => ({
  asOf: '2025-12-31',
  assets: [
    {
      id: 'cash',
      kind: 'liquid-cash',
      cents: initial * 100,
      source: source('statement'),
      availableFrom: null
    }
  ],
  floor: { cents: floor * 100, source: source('reserve') },
  events
});
export function cash() {
  const baseline = plan(60000, 50000, [
    event('salary', 'income', 5000),
    event('existing', 'saving', 1000),
    event('annual', 'premium', 20000, 4, 4),
    event('pending', 'bonus', 10000, 1, 1, 'unconfirmed')
  ]);
  baseline.assets.push({
    id: 'locked',
    kind: 'restricted',
    cents: 24000000,
    source: source('maturity'),
    availableFrom: '2027-05-01'
  });
  baseline.retirement = {
    additionalCents: 200000,
    currency: 'CNY',
    timing: 'month-end',
    start: '2026-01-31',
    source: source('gap')
  };
  baseline.desiredSaving = { cents: 250000, source: source('preference') };
  return {
    baseline,
    changes: [
      [30000, 4],
      [20000, 2]
    ].map(([amount, m]) => ({
      eventId: 'annual',
      replacement: event('annual', 'premium', amount, m, m, 'assumed')
    }))
  };
}
export function housing() {
  return {
    principalCents: 300000000,
    options: [12000, 8000].map((expense, i) => ({
      people: 2,
      home: i ? '乙' : '甲',
      budget: plan(3000000, 0, [
        event('income', 'income', 3000),
        { ...event('living', 'expense', expense), includesRent: true },
        { ...event('rent', 'rent', 2500), includedIn: 'living' }
      ])
    }))
  };
}
export function career() {
  const make = (name, monthly, delay) => ({
    name,
    budget: plan(50000, 30000, [
      event('gap', 'expense', 6000, 1, delay, 'assumed'),
      event('course', 'tuition', 12000, 1, 1, 'assumed'),
      event('next', 'income', monthly, delay + 1, 12, 'assumed')
    ]),
    relocates: true,
    familyHours: 10,
    activities: [
      { name: 'study', hours: 4 },
      { name: 'commute', hours: 3 }
    ],
    familyAgreement: 'unknown',
    support: ['合成培训计划'],
    counterexamples: ['入职可能延后'],
    unknowns: ['新收入未确认'],
    exitCondition: '可取消课程',
    sustainable: 'unknown'
  });
  return {
    baseline: plan(50000, 30000, [event('stay', 'income', 8000)]),
    availableHours: 6,
    minimumFamilyHours: 12,
    canMove: false,
    paths: [make('change', 12000, 2), make('lower', 10000, 2), make('delay', 12000, 3)]
  };
}
export function goals() {
  return {
    funds: ['confirmed', 'emergency', 'restricted'].map((kind, i) => ({
      id: 'pool-' + i,
      cents: 10000000,
      kind,
      available: '2026-01-01',
      source: '合成资金池'
    })),
    commitments: ['education', 'care', 'lost-income'].map((kind, i) => ({
      id: kind,
      scope: i ? 'personal' : 'shared',
      kind,
      due: '2026-0' + (i + 1) + '-01',
      priority: i + 1,
      cents: [8000000, 5000000, 200000][i],
      minimumCents: 40000,
      source: '合成预算-' + i,
      inBudget: i === 2,
      agreed: i !== 1
    })),
    revisions: [{ id: 'care', due: '2026-01-01' }]
  };
}
export function liquidity() {
  const quote = {
    base: 'USD',
    terms: 'CNY',
    micros: 7000000,
    asOf: '2026-01-02',
    expires: '2026-01-06',
    source: '合成汇率'
  };
  const item = (id, kind, available) => ({
    id,
    kind,
    available,
    cents: 10000,
    currency: 'CNY',
    valued: '2026-01-02',
    source: '合成对账单',
    quote: null
  });
  return {
    asOf: '2026-01-02',
    base: 'CNY',
    holidays: ['2026-01-12'],
    positions: [
      {
        ...item('usd', 'cash', '2026-01-02'),
        currency: 'USD',
        quote,
        previous: {
          cents: 8000,
          valued: '2025-12-01',
          quote: { ...quote, asOf: '2025-12-01', micros: 6500000 },
          flowLocalCents: 1000,
          flowBaseCents: 6800
        }
      },
      item('locked', 'frozen', '2026-01-02'),
      item('pending', 'redemption', '2026-01-10'),
      item('bill', 'due', '2026-02-15')
    ]
  };
}
if (import.meta.main) {
  const action = process.argv[2];
  const methods = { cash, housing, career, goals, liquidity };
  if (!Object.hasOwn(methods, action)) throw Error('Expected a scenario name');
  console.log(JSON.stringify(methods[action](), null, 2));
}

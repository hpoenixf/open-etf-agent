import { readFile } from 'node:fs/promises';
import { digest, inspectPortfolioInput } from '../../src/portfolio-ledger/model.mts';

export function policy() {
  return {
    policy: 'term-1',
    previous: null,
    pages: [
      'holder: member-A\ninsured: member-B\nbeneficiary: member-C\ncurrency: CNY',
      'payFrom: 2026-01-31\npayThrough: 2026-03-31\ncoverFrom: 2026-01-31\ncoverThrough: 2036-01-30\nfrequency: monthly\npremiumCents: 100000'
    ]
  };
}
export function surrender() {
  const rows = [
    ['premium', 'contract', '2026-01-01', 1000000],
    ['surrender', 'guaranteed', '2027-01-01', 1050000],
    ['surrender', 'illustrated', '2027-01-01', 1100000],
    ['death', 'guaranteed', '2027-01-01', 3000000]
  ];
  return {
    surrenderOn: '2027-01-01',
    rows: rows.map(([kind, basis, date, cents], i) => ({
      id: 'row-' + i,
      kind,
      basis,
      date,
      cents,
      currency: 'CNY',
      document: digest(rows),
      page: 3,
      row: i + 1
    }))
  };
}
export function protection() {
  const source = '合成家庭预算';
  const from = '2025-01-01',
    through = '2027-12-31';
  const cost = (event, kind, monthlyCents) => ({
    id: kind,
    event,
    kind,
    monthlyCents,
    from,
    through,
    source,
    settledOn: null,
    alreadyIncluded: null
  });
  const benefit = (event, kind, cents) => ({
    id: event + '-' + kind,
    event,
    kind,
    cents,
    from,
    through,
    evidence: '合成条款第 2 页'
  });
  return {
    asOf: '2026-01-01',
    months: 3,
    currency: 'CNY',
    assets: [
      { id: 'cash', cents: 100000, source, available: from, reserved: null },
      { id: 'tuition', cents: 2000000, source, available: from, reserved: 'education' }
    ],
    costs: [
      cost('survivor', 'living', 500000),
      { ...cost('survivor', 'mortgage', 300000), settledOn: from },
      cost('survivor', 'remaining-income', 100000),
      cost('recovery', 'lost-income', 600000),
      cost('care', 'care-cost', 400000),
      cost('care', 'caregiver-loss', 200000),
      { ...cost('care', 'living', 400000), id: 'existing', alreadyIncluded: 'retirement' }
    ],
    benefits: [
      benefit('survivor', 'lump', 800000),
      { ...benefit('survivor', 'monthly', 400000), through: '2025-12-31' },
      benefit('recovery', 'reimbursement', 6000000),
      benefit('recovery', 'lump', null),
      { ...benefit('care', 'monthly', 100000), through: '2026-02-01' }
    ]
  };
}
export function calls() {
  const source = '合成缴款记录';
  return {
    fund: 'fund-A',
    asOf: '2026-03-01',
    currency: 'CNY',
    commitmentCents: 100000000,
    liquidCashCents: 8000000,
    notices: [1, 2].map((revision) => ({
      id: 'call-1',
      revision,
      issued: '2026-02-0' + revision,
      due: '2026-03-20',
      cents: revision === 1 ? 9000000 : 10000000,
      source
    })),
    payments: [
      { id: 'paid', notice: null, cents: 60000000, confirmed: true, date: '2026-01-01', source }
    ],
    distributions: [
      { id: 'expected', date: '2026-03-15', cents: 15000000, confirmed: false, source }
    ],
    nav: { asOf: '2025-01-01', cents: 58000000, source, maxAgeDays: 90 }
  };
}
export async function holdings() {
  const raw = JSON.parse(
    await readFile(new URL('../portfolio-ledger/january.json', import.meta.url), 'utf8')
  );
  const { input } = inspectPortfolioInput(raw);
  return {
    input,
    identities: ['000001', '000002', '000003'].map((code) => ({
      market: 'CN-OTC',
      code,
      share: 'A'
    })),
    versionId: 'portfolio:' + digest(input)
  };
}
export async function risk() {
  const { versionId } = await holdings();
  const asOf = '2030-01-31',
    due = '2031-01-31',
    source = '合成披露';
  return {
    purpose: 'long-term-goals',
    version: versionId,
    goals: {
      funds: [{ id: 'pool', cents: 10000, kind: 'confirmed', available: asOf, source }],
      commitments: ['education', 'retirement'].map((kind, i) => ({
        id: kind,
        kind,
        scope: 'shared',
        due,
        priority: i + 1,
        cents: i ? 80000 : 150000,
        minimumCents: 0,
        source,
        inBudget: false,
        agreed: true
      }))
    },
    accounts: [
      { accountId: 'synthetic-a', goal: 'education', available: asOf },
      { accountId: 'synthetic-b', goal: null, available: null }
    ],
    budgets: [
      { goal: 'education', cashPools: ['pool'], monthlyAdditionalCents: 10000 },
      { goal: 'retirement', cashPools: [], monthlyAdditionalCents: null }
    ],
    compositions: ['000001', '000002', '000003'].map((fundCode, i) => ({
      fundCode,
      market: 'CN-OTC',
      share: 'A',
      asOf,
      disclosed: asOf,
      source,
      exposures: [{ assetId: i === 2 ? 'OTHER' : 'SHARED', weightBps: 10000 }]
    })),
    factors: ['SHARED', 'OTHER'].map((assetId) => ({
      assetId,
      assetClass: 'equity',
      currency: 'CNY',
      asOf,
      source
    })),
    scenarios: [
      { id: 'stress', name: '合成压力情景', equityBps: -2000, goldBps: 0, rateBps: 0, fxBps: {} }
    ],
    pair: ['000001', '000002']
  };
}
if (import.meta.main) {
  const methods = {
    surrender,
    protection,
    calls,
    risk,
    policy: () => ({ action: 'preview', id: 'preview-1', input: policy() })
  };
  const key = process.argv[2];
  if (!Object.hasOwn(methods, key)) throw Error('Unknown example');
  console.log(JSON.stringify(await methods[key](), null, 2));
}

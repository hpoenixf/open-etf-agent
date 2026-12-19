import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { checkTargets } from '../../src/portfolio-ledger/target-check.mts';

export const funds = [1, 2, 3, 4].map((n) => ({
  market: 'CN-OTC',
  code: String(n).padStart(6, '0'),
  share: 'A'
}));
export function publication(projectId, expiresAt = Date.now() + 86400000) {
  const sources = {},
    days = ['2026-01-31', '2026-02-28', '2026-03-31'];
  for (const [i, fund] of funds.entries()) {
    for (const [j, cutoff] of days.entries()) {
      const version = 'report-' + i + '-' + j,
        value = i < 2 && j === 2 ? 0.15 : 0.2;
      sources[version] = {
        version,
        instrument: fund.market + ':' + fund.code,
        share: fund.share,
        status: 'published',
        indicator: '管理费率',
        basis: 'annual-management-fee',
        interval: 'annual',
        unit: 'percent',
        cutoff,
        published: cutoff,
        value,
        criterion: { rule: 'fee-15bp', outcome: value > 0.15 ? 'above' : 'within' },
        text: '合成年管理费率 ' + value + '%',
        evidence: { source: '示例公告 ' + cutoff, line: 1, disclosed: cutoff }
      };
    }
  }
  sources.limit = {
    fund: funds[0],
    asOf: days[2],
    input: {
      rule: { version: 'hard-v1', source: 'owner', kind: 'hard', confirmed: true, limit: 20 },
      snapshot: {
        version: 'weights-v2',
        source: 'statement',
        unit: 'percent',
        actual: 21,
        freshness: 'fresh'
      }
    }
  };
  sources.late = {
    ...sources['report-1-2'],
    version: 'late',
    cutoff: '2026-04-01',
    published: '2026-04-01'
  };
  const boards = [1, 2].map((j) => ({
    version: 'board-' + j,
    asOf: days[j],
    entries: funds.map((fund, i) => ({
      fund,
      current: i === 3 && j === 2 ? null : 'report-' + i + '-' + j,
      previous: 'report-' + i + '-' + (j - 1),
      rule: i === 0 && j === 2 ? 'limit' : null
    })),
    arrivals:
      j === 2
        ? [{ fund: funds[1], report: 'late', source: '补充公告', received: '2026-04-01T09:00:00Z' }]
        : []
  }));
  return {
    projectId: z.uuid().parse(projectId),
    expiresAt,
    sources,
    boards,
    allowed: [...Object.keys(sources), ...boards.map((b) => b.version)]
  };
}
export function scenario() {
  return {
    snapshot: {
      version: 'statement-1',
      asOf: '2026-03-31',
      complete: true,
      totalCents: 10000000,
      stale: false,
      buckets: ['stock', 'cash', 'bond'].map((id, i) => ({
        id,
        actualBps: [1800, 2000, 6200][i],
        classified: true,
        currency: 'CNY'
      }))
    },
    rules: {
      version: 'rules-1',
      cashFloorCents: 2000000,
      limits: { stock: 2000 },
      earmarked: [{ purpose: '学费', bucket: 'cash', minimumCents: 1200000 }]
    },
    targets: { stock: 2300, cash: 1500, bond: 6200 }
  };
}
if (import.meta.main)
  console.log(
    JSON.stringify(
      process.argv[2] === 'board'
        ? publication(process.argv[3] ?? randomUUID())
        : await checkTargets(scenario(), Date.parse('2026-04-01')),
      null,
      2
    )
  );

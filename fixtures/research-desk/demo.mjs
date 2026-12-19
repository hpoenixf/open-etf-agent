import { previewBatch } from '../../src/research-project/batch-plan.mts';
import { runBatch, readBatch } from '../../src/research-project/batch.mts';
import { compareReports, renderComparison } from '../../src/research-project/report-change.mts';
import { sourceChoice } from '../../src/research-project/source-choice.mts';
import { counterReview } from '../../src/research-project/counter-review.mts';

const fund = (instrument) => ({ instrument, share: 'A' });
export const plan = {
  batch: 'sample-1',
  method: 'facts-v1',
  authorization: 'demo-only',
  holdings: ['A', 'B'].map(fund),
  watch: ['B', 'C', 'D'].map(fund),
  named: [fund('C')],
  deepLimit: 2,
  budget: 20,
  check: 1,
  deep: 4,
  maxPerCall: 5,
  concurrency: 2
};
export const reports = [
  {
    version: 'ETF-2025',
    instrument: 'SSE:510000',
    share: 'A',
    status: 'published',
    indicator: '管理费率',
    basis: 'annual-management-fee',
    interval: 'annual',
    unit: 'percent',
    cutoff: '2025-12-31',
    published: '2026-01-01',
    value: 0.2,
    criterion: { rule: 'fee-at-most-15bp', outcome: 'above' },
    text: '2025 年度核对（合成）\n管理费为每年 0.20%。',
    evidence: { source: '年度公告 2025', line: 2, disclosed: '2025-12-30' }
  },
  {
    version: 'ETF-2026',
    instrument: 'SSE:510000',
    share: 'A',
    status: 'published',
    indicator: '管理费率',
    basis: 'annual-management-fee',
    interval: 'annual',
    unit: 'percent',
    cutoff: '2026-06-30',
    published: '2026-07-01',
    value: 0.15,
    criterion: { rule: 'fee-at-most-15bp', outcome: 'within' },
    text: '2026 半年度核对（合成）\n该份额管理费已下调至每年 0.15%。',
    evidence: { source: '降费公告 2026', line: 2, disclosed: '2026-06-29' }
  }
];
export const selection = {
  previous: reports[0].version,
  current: reports[1].version,
  authorize: (key) => reports.some((r) => r.version === key),
  read: (key) => reports.find((r) => r.version === key)
};
const query = {
  fund: { market: 'SSE', code: '510000', shareClass: 'A' },
  metric: 'close',
  on: '2026-06-30',
  knownBy: '2026-06-30'
};
export const observation = (provider, value) => ({
  fund: query.fund,
  metric: 'close',
  basis: 'close-unadjusted',
  currency: 'CNY',
  unit: 'currency-per-share',
  value,
  observedOn: query.on,
  reportPeriodEnd: null,
  disclosedOn: query.on,
  retrievedAt: '2026-06-30T08:00:00.000Z',
  status: 'available',
  source: { provider, reference: provider + '-v1', identityEvidence: 'synthetic' }
});
const receipt = (primary, backup) => ({
  query,
  currency: 'CNY',
  tolerance: '0.001',
  primary,
  backup
});
const a = observation('exchange', '1.200'),
  b = observation('archive', '1.201');
const stale = (row) => ({ observation: { ...row, value: null, status: 'stale' } });
export const samples = [
  receipt({ failure: 'timeout' }, { failure: 'daily_limited' }),
  receipt({ failure: 'timeout' }, { observation: b }),
  receipt({ observation: a }, { observation: { ...b, value: '1.22' } }),
  receipt(stale(a), stale(b)),
  receipt({ observation: a }, { observation: b })
];
export const permit = (role) => (role === 'primary' ? 'exchange' : 'archive');
const claim = {
  source: 'notice-1',
  line: 2,
  quote: 'A 类年费率下调至 15 bp',
  instrument: 'SSE:510000',
  share: 'A',
  basis: 'annual',
  effective: '2026-07-01',
  disclosed: '2026-06-15',
  feeBp: 15
};
export const packet = {
  claim: claim.source,
  cutoff: '2026-06-30',
  materials: [
    claim,
    { ...claim, source: 'special', quote: '仅 C 类为 10 bp', share: 'C', feeBp: 10 },
    { ...claim, source: 'other', quote: 'A 类为 18 bp', feeBp: 18 },
    { ...claim, source: 'unsigned', quote: '费率另行通知', feeBp: null },
    {
      ...claim,
      source: 'erratum',
      corrects: claim.source,
      disclosed: '2026-06-22',
      quote: '更正 A 类年费率为 16 bp',
      feeBp: 16
    }
  ]
};
export const reviewOptions = {
  enabled: true,
  authorize: () => true,
  remaining: 4,
  timeoutMs: 1000,
  reviewers: ['scope', 'revisions'].map((name, i) => ({
    name,
    limit: 2,
    async extract(materials) {
      return {
        cost: 1,
        findings: materials
          .filter((m) => (i === 0 ? !m.corrects : !!m.corrects))
          .map((m) => ({
            source: m.source,
            quote: m.quote,
            condition: m.share + ' · ' + m.effective
          }))
      };
    }
  }))
};

if (import.meta.main) {
  const [mode, directory, confirmation, after] = process.argv.slice(2);
  const input = { ...plan, named: [], watch: [fund('C')] };
  const authorize = (grant) => grant === 'demo-only';
  const print = (x) => console.log(JSON.stringify(x, null, 2));
  if (mode === 'preview') print(previewBatch(plan));
  else if (mode === 'compare') console.log(renderComparison(compareReports(selection)));
  else if (mode === 'sources') print(samples.map((s) => sourceChoice(s, permit)));
  else if (mode === 'review') print(await counterReview(packet, reviewOptions));
  else if (mode === 'plan') print(previewBatch(input));
  else if (mode === 'read') print(readBatch(directory, authorize, confirmation));
  else if (mode === 'run' || mode === 'resume') {
    if (after) throw Error('Unexpected argument');
    print(
      await runBatch({
        directory,
        input,
        confirmation,
        authorize,
        onProgress: (page) => console.error(JSON.stringify(page.events.at(-1))),
        async execute(item) {
          const name = item.fund.instrument;
          if (name === 'B' && mode === 'run')
            return { status: 'failed', reason: 'source-timeout', cost: 1, retryable: true };
          if (name === 'A') await new Promise((resolve) => setTimeout(resolve, 75));
          return {
            status: 'completed',
            result: name + ' synthetic research',
            evidence: ['disclosure-' + name],
            cost: item.estimate
          };
        }
      })
    );
  } else throw Error('Choose preview, compare, sources, review, plan, read, run or resume');
}

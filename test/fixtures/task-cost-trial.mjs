import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const cli = JSON.parse(
  readFileSync(
    new URL('../../fixtures/usage/cli-usage-receipt-example.v1.json', import.meta.url),
    'utf8'
  )
);
export function syntheticAttempt(ordinal = 1) {
  return {
    ordinal,
    task: 'title',
    provider: 'example',
    model: 'main',
    durationMs: 700,
    kind: 'primary',
    outcome: 'completed',
    usage: { ...cli.usageDiagnostics[0], ordinal },
    cachedInputTokens: cli.syntheticExampleOnly.cachedInputTokens,
    invoice: null,
    rates: { currency: 'USD', version: 'fixture-1', ...cli.syntheticExampleOnly.microUsdPerToken }
  };
}
const hash = (value) => createHash('sha256').update(value).digest('hex');
// Arithmetic rehearsal only. No Eval verdict, provider rate or measured latency.
const questions = [
  '核对持仓日期',
  '解释未覆盖金额',
  '查明报价币种',
  '识别缺失份额',
  '复核现金需求',
  '核对披露期',
  '保留风险约束',
  '说明净值延迟',
  '区分收益与转入',
  '引用原页证据'
];
const candidateSha = 'a'.repeat(40);
const cases = questions.map((prompt, i) => ({
  caseId: 'fixture-' + (i + 1),
  promptSha256: hash(prompt),
  rubricSha256: hash('demo-only:' + prompt)
}));
export function trial() {
  function batch(fast) {
    return cases.map((item, i) => {
      const row = syntheticAttempt();
      if (fast) {
        row.model = 'small';
        row.durationMs = 350;
        row.rates = { ...row.rates, regularInput: 1, output: 2 };
      }
      return {
        ...item,
        candidateSha,
        runId: (fast ? 'candidate-' : 'base-') + i,
        expectedRequests: 1,
        attempts: [row],
        elapsedMs: row.durationMs + 50,
        quality: { constraints: true, evidence: true, verdict: 'pass' }
      };
    });
  }
  return {
    evidence: 'synthetic',
    currency: 'USD',
    plan: { candidateSha, cases: structuredClone(cases) },
    baseline: batch(false),
    candidate: batch(true)
  };
}

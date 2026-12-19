import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { taskCosts, ticketDiagnostic, compareTaskCosts } from '../src/evaluation/task-cost.mts';
import { syntheticAttempt, trial } from './fixtures/task-cost-trial.mjs';
import { auxiliaryTrial } from '../src/providers/auxiliary-route.mts';

test('counts physical attempts once, charges only uncached input at full price, preserves invoices and unknowns', () => {
  const first = syntheticAttempt(),
    second = syntheticAttempt(2),
    third = syntheticAttempt(3);
  second.kind = 'retry';
  second.invoice = { currency: 'USD', micros: 19 };
  third.kind = 'fallback';
  third.rates = null;
  third.model = 'backup';
  const inspect = (...attempts) => taskCosts({ runId: 'same-run', attempts });
  const report = inspect(first, structuredClone(first), second, third);
  assert.deepEqual(
    report.rows.map((x) => x.charge.source),
    ['estimated', 'billed', 'unknown']
  );
  assert.deepEqual(report.amounts, [{ currency: 'USD', estimatedMicros: 255, billedMicros: 19 }]);
  assert.equal(report.rows[2].charge.micros, null);
  assert.equal(report.tasks[0].requestMs, 2100);
  assert.equal(report.tasks[0].requests, 3);
  assert.equal(report.tasks[0].retries, 1);
  assert.equal(report.tasks[0].fallbacks, 1);
  assert.equal(report.tasks[0].unknown, 1);
  assert.deepEqual(report.tasks[0].models[0], {
    provider: 'example',
    model: 'main',
    protocol: 'responses',
    input: 200,
    output: 40,
    cachedInput: 50,
    requests: 2
  });
  assert.throws(() => inspect(first, { ...first, durationMs: 5 }), /CONFLICTING/);
  assert.throws(() => inspect({ ...first, cachedInputTokens: 101 }), /CACHE/);
  assert.throws(() => inspect({ ...first, ordinal: 4 }), /MISMATCH/);
  for (const change of [
    { cachedInputTokens: null },
    { rates: null },
    { outcome: 'timeout' },
    { usage: null, cachedInputTokens: null }
  ]) {
    assert.equal(inspect({ ...first, ...change }).unknown, 1);
  }
});
test('native usage stays bound to original ordinal, without copying provider keys, raw prompts or receipts', () => {
  const d = ticketDiagnostic({
    state: 'completed',
    modelOrdinal: 1,
    usageReceipt: {
      kind: 'reported',
      protocol: 'responses',
      modelKey: 'secret',
      input: 100,
      output: 20,
      total: 120
    }
  });
  const row = { ...syntheticAttempt(), usage: { ...d, raw: 'secret prompt' } };
  assert.doesNotMatch(JSON.stringify(taskCosts({ runId: 'r', attempts: [row] })), /secret/);
  assert.equal(
    ticketDiagnostic({ state: 'cancelled', usageReceipt: { kind: 'never-sent' } }),
    null
  );
});
test('same ten compare costs, elapsed times and evidence separately. Estimates cannot verify a billed target', () => {
  const data = trial(),
    result = compareTaskCosts(data);
  assert.deepEqual([result.baseline.micros, result.candidate.micros], [2550, 1400]);
  assert.deepEqual([result.baseline.elapsedMs, result.candidate.elapsedMs], [7500, 4000]);
  assert.equal(result.twentyPercentTarget, true);
  assert.equal(result.reportedBilledTarget, false);
  assert.equal(result.enableByDefault, false);
  assert.equal(result.candidate.rows.length, 10);
  data.candidate[4].quality.evidence = false;
  assert.equal(compareTaskCosts(data).qualityChecksPassed, false);
  data.candidate[2].attempts[0].rates.currency = 'CNY';
  assert.equal(compareTaskCosts(data).twentyPercentTarget, null);
  for (const change of [
    { candidateSha: 'e'.repeat(40) },
    { promptSha256: 'e'.repeat(64) },
    { rubricSha256: 'e'.repeat(64) },
    { runId: 'base-1' }
  ]) {
    const altered = trial();
    Object.assign(altered.candidate[0], change);
    assert.throws(() => compareTaskCosts(altered), /MISMATCH/);
  }
});
test('stdin comparison omits prompt text and rejects damaged input without echoing it', () => {
  const run = (input) =>
    spawnSync(process.execPath, ['src/evaluation/task-cost-cli.mts', 'compare'], {
      input,
      encoding: 'utf8'
    });
  const data = trial();
  data.candidate[2].answer = 'private text';
  const good = run(JSON.stringify(data));
  assert.equal(good.status, 0);
  assert.equal(JSON.parse(good.stdout).candidate.micros, 1400);
  const bad = run('private text');
  assert.equal(bad.status, 1);
  assert.doesNotMatch(good.stdout + bad.stderr, /private text/);
});
const primary = { provider: 'demo', model: 'main', maxMicros: 300, cacheSupported: false };
const small = { ...primary, model: 'small', maxMicros: 150, cacheSupported: true };
const settings = { primary, title: small, budgetMicros: 1000, currency: 'USD', cache: true };
const settled = { status: 'settled', currency: 'USD', micros: 75 };
function open(config, attempt = async () => settled, authorized = () => true) {
  const calls = [];
  const runner = auxiliaryTrial(config, {
    authorized,
    attempt: async (request) => {
      calls.push(request);
      return attempt(request);
    }
  });
  return { calls, runner, run: (kind, scope = 'public') => runner.run({ kind, scope }) };
}
test('only opted-in helpers can change model, cache is capability gated, disabling the override restores main', async () => {
  const { calls, run } = open(settings);
  for (const kind of ['title', 'summary', 'memory-candidate', 'research', 'calculation'])
    await run(kind);
  assert.deepEqual(
    calls.map((r) => [r.model, r.promptCache]),
    [
      ['small', true],
      ['main', false],
      ['main', false],
      ['main', false]
    ]
  );
  const disabled = open({ ...settings, title: undefined });
  await disabled.run('title');
  assert.equal(disabled.calls[0].model, 'main');
  const other = open({ ...settings, summary: small, 'memory-candidate': small, cache: false });
  await other.run('summary');
  await other.run('memory-candidate');
  assert.ok(other.calls.every((x) => x.model === 'small' && !x.promptCache));
});
test('fallback requires a known unsent attempt, sufficient shared budget and renewed permission', async () => {
  const unsent = async (q) => (q.fallback ? settled : { status: 'never-sent' });
  const trial = open(settings, unsent);
  assert.equal(await trial.run('title'), 'settled');
  assert.deepEqual(
    trial.calls.map((x) => x.fallback),
    [false, true]
  );
  assert.equal(trial.runner.remainingMicros(), 925);
  const limited = open({ ...settings, budgetMicros: 200 }, unsent);
  assert.equal(await limited.run('title'), 'budget');
  assert.equal(limited.calls.length, 1);
  const revoked = open(settings, unsent, (_, route) => route.model !== 'main');
  assert.equal(await revoked.run('title'), 'denied');
  assert.equal(revoked.calls.length, 1);
  const privateTrial = open({ ...settings, title: { ...small, provider: 'other' } });
  assert.equal(await privateTrial.run('title', 'personal'), 'denied');
  assert.equal(privateTrial.calls.length, 0);
  const timeout = open({ ...settings, budgetMicros: 200 }, async () => {
    throw Error('timeout');
  });
  assert.deepEqual(await Promise.all([timeout.run('title'), timeout.run('title')]), [
    'unknown',
    'budget'
  ]);
  assert.equal(timeout.runner.remainingMicros(), 50);
  assert.equal(timeout.calls.length, 1);
});
test('incomplete denominators cannot qualify, billed reductions still require every quality check', () => {
  const data = trial();
  data.evidence = 'recorded';
  for (const [group, price] of [
    [data.baseline, 100],
    [data.candidate, 80]
  ]) {
    for (const row of group) row.attempts[0].invoice = { currency: 'USD', micros: price };
  }
  assert.equal(compareTaskCosts(data).reportedBilledTarget, true);
  data.candidate[9].quality.constraints = null;
  assert.equal(compareTaskCosts(data).reportedBilledTarget, false);
  data.candidate[9].expectedRequests = 2;
  assert.equal(compareTaskCosts(data).candidate.micros, null);
});
test('a bill beyond its reservation blocks additional spending in this experiment', async () => {
  const mismatch = open(settings, async () => ({ ...settled, micros: 160 }));
  assert.equal(await mismatch.run('title'), 'unknown');
  assert.equal(await mismatch.run('research'), 'budget');
  assert.equal(mismatch.calls.length, 1);
});

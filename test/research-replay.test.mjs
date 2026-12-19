import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { judgments, verifySnapshot } from '../src/evaluation/judgments.mts';
import { executionReplay, revisionReplay } from '../src/evaluation/returns.mts';
import {
  judgments as ledger,
  execution,
  revision,
  correction
} from '../fixtures/replay/example.mjs';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-10, a + ' != ' + b);
test('pair on common questions only and retain both original sources', () => {
  const [short, long] = judgments(ledger);
  const [human, agent, rule] = short.groups;
  assert.equal(human.coverage, 0.3);
  assert.equal(agent.coverage, 0.4);
  const [pair] = short.pairs;
  assert.deepEqual(pair.common, ['Q1', 'Q2']);
  assert.equal(pair.leftSummary.evaluable, 2);
  assert.deepEqual(pair.leftOnly, ['Q5']);
  assert.deepEqual(pair.rightOnly, ['Q3', 'Q4']);
  assert.equal(short.pairs[2].common.length, 4);
  assert.equal(human.rows[0].first.evidence, 'notes/Lin/Q1');
  assert.equal(agent.rows[0].question.disclosure.source, 'filing/Q1/v2#table');
  assert.equal(rule.evaluable, 10);
  assert.equal(long.groups[2].counts.pending, 1);
  assert.equal(long.groups[2].hitRate, null);
  assert.equal(long.groups[2].rows[0].question.disclosure, undefined);
  assert.equal(judgments({ ...ledger, asOf: '2026-01-28T16:00:00Z' })[1].groups[2].evaluable, 1);
});
test('confidence labels stay categorical and numeric calibration uses percentage points', () => {
  const [human, , rule] = judgments(ledger)[0].groups;
  assert.equal(human.calibration[0].overestimatePoints, null);
  const [band] = rule.calibration;
  assert.equal(band.hitRate, 0.6);
  assert.equal(band.overestimatePoints, 20);
  assert.equal(band.smallSample, true);
  assert.deepEqual(band.errors, ['Q7', 'Q8', 'Q9', 'Q10']);
  assert.equal(rule.rows[6].first.report, 'report/Fixed/Q7/v1');
});
test('first eligible answer survives duplicate imports, corrections and withdrawal', () => {
  const l = structuredClone(ledger);
  const first = l.entries[0];
  l.entries.push(
    first,
    { ...first, id: 'fix', direction: 'above', replaces: first.id },
    { ...first, id: 'withdraw', direction: 'withdraw', replaces: 'fix' }
  );
  const row = judgments(l)[0].groups[0].rows[0];
  assert.equal(row.history.length, 3);
  assert.equal(row.status, 'unsupported');
  assert.equal(row.first.id, first.id);
  l.entries.push({ ...first, direction: 'above' });
  assert.throws(() => judgments(l), /Conflicting import/);
});
test('missing time, late imports and known outcomes are excluded', () => {
  const l = structuredClone(ledger);
  for (const [index, time, reason] of [
    [0, null, 'missing-time'],
    [1, '2026-01-05T16:00:00Z', 'late'],
    [2, '2026-01-11T16:00:00Z', 'known-result']
  ]) {
    l.entries[index].recorded = time;
    const row = judgments(l)[0].groups[index].rows[0];
    assert.equal(row.history[0].reason, reason);
    assert.equal(row.status, 'absent');
  }
});
test('disclosure time, absent data, incompatible units and abstentions', () => {
  const atDue = judgments({ ...ledger, asOf: ledger.questions[0].due })[0].groups[2];
  assert.equal(atDue.counts.missing, 10);
  assert.equal(atDue.hitRate, null);
  const l = structuredClone(ledger);
  delete l.questions[0].disclosure;
  l.questions[1].disclosure.metric.unit = '%';
  l.entries.find((e) => e.id === 'Fixed3').direction = 'abstain';
  const rule = judgments(l)[0].groups[2];
  assert.equal(rule.counts.incomparable, 1);
  assert.equal(rule.counts.missing, 1);
  assert.equal(rule.counts.abstain, 1);
  assert.equal(rule.evaluable, 7);
});
test('separate method versions even for the same alias', () => {
  const l = structuredClone(ledger);
  l.methods.push({ ...l.methods[1], key: 'Bot2', prompt: 'p2' });
  l.entries[1].method = 'Bot2';
  assert.deepEqual(
    judgments(l)[0].groups.map((g) => g.evaluable),
    [3, 3, 10, 1]
  );
});
test('cash distribution and split conserve value', () => {
  const { before } = revisionReplay(revision);
  near(before.priceReturn, -0.02);
  near(before.totalReturn, 0);
  const l = structuredClone(revision);
  l.original.data.end.price = 5;
  Object.assign(l.original.data.events[0], { cash: 0, ratio: 2 });
  near(revisionReplay(l).before.totalReturn, 0);
});
test('frozen inputs reproduce the original and later factors stay out', () => {
  const r = revisionReplay(correction);
  assert.deepEqual(r.before, revisionReplay({ original: correction.original }).before);
  near(r.difference, 0.0098);
  assert.deepEqual(r.changed, ['end']);
  assert.throws(
    () => revisionReplay({ original: { ...correction.revised, asOf: correction.original.asOf } }),
    /Unavailable/
  );
  const l = structuredClone(correction);
  l.original.data.events = revision.original.data.events;
  assert.throws(() => revisionReplay(l), /already include/);
});
test('unknown terms keep marks and suppress comparison', () => {
  for (const key of ['share', 'currency', 'factor', 'adjustment']) {
    const l = structuredClone(revision);
    l.original.data.end[key] = null;
    const { before } = revisionReplay(l);
    assert.equal(before.totalReturn, null);
    assert.equal(before.data.end.price, 9.8);
  }
});
test('defer across distinct market states and use matching benchmark dates', () => {
  const { counts, rows } = executionReplay(execution);
  assert.deepEqual(counts, { observable: 1, blocked: 1, pending: 1, missing: 1, late: 1 });
  const [r] = rows;
  assert.deepEqual(
    r.delays.map((d) => d.reason),
    ['closed', 'halted', 'restricted', 'missing']
  );
  assert.equal(r.delayMs, 4 * 86400000);
  near(r.priceReturn, 0.1);
  near(r.totalReturn, 0.12);
  near(r.netExcess, 0.067);
  assert.equal(executionReplay({ ...execution, policy: 'skip' }).rows[0].status, 'blocked');
});
test('same-close entry forbidden and missing benchmark is not zero', () => {
  const l = structuredClone(execution);
  l.cases[0].published = l.cases[0].recorded = l.sessions[0].at;
  delete l.sessions.at(-1).benchmark;
  const [r] = executionReplay(l).rows;
  assert.equal(r.delays[0].reason, 'not-yet-public');
  assert.equal(r.netExcess, null);
  assert.equal(r.benchmark, null);
});
test('CLI accepts a local document and rejects incomplete input without a report', () => {
  for (const [mode, input] of Object.entries({ judgments: ledger, revision, execution })) {
    const result = spawnSync(process.execPath, ['src/evaluation/replay-cli.mts', mode, '-'], {
      input: JSON.stringify(input),
      encoding: 'utf8'
    });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(JSON.parse(result.stdout));
  }
  const bad = spawnSync(process.execPath, ['src/evaluation/replay-cli.mts', 'judgments', '-'], {
    input: '{}',
    encoding: 'utf8'
  });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
});
test('independent snapshot rejects criterion changes and backdated imports', () => {
  const frozen = structuredClone(ledger);
  frozen.asOf = frozen.questions[0].lock;
  for (const q of frozen.questions) delete q.disclosure;
  assert.deepEqual(verifySnapshot(frozen, ledger), judgments(ledger));
  const changed = structuredClone(ledger);
  changed.questions[0].baseline = 1;
  assert.throws(() => verifySnapshot(frozen, changed), /Frozen plan/);
  assert.throws(
    () =>
      verifySnapshot(frozen, {
        ...ledger,
        entries: [...ledger.entries, { ...ledger.entries[0], id: 'backdated' }]
      }),
    /Backdated/
  );
});

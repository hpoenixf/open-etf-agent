import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { reviewHistory, reviewWatches } from '../src/schedule/watch-review.mts';
import { observeAlert, alertHistory, observeDiscipline } from '../src/schedule/watch-alert.mts';
import { disclosureWindow } from '../src/schedule/watch-calendar.mts';
import { discipline, disciplineHistory } from '../src/schedule/watch-discipline.mts';
import { diagnoseWatch } from '../src/schedule/watch-diagnostics.mts';
import {
  iso,
  calendar,
  delayed,
  item,
  hard,
  owner,
  host,
  sample,
  followUp,
  rule,
  signal,
  alertHost,
  candidateSet,
  diagnostic
} from '../fixtures/watch-review/demo.mjs';
const temporary = (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'watch-review-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
test('fee review distinguishes missing, unchanged, stale and syndicated evidence', async (t) => {
  const directory = temporary(t);
  let calls = 0;
  const runner = {
    ...host(directory),
    review: async () => {
      calls++;
      const [entry] = reviewHistory(directory, owner);
      assert.equal(entry.status, 'unknown');
      assert.equal(entry.limit, 1);
      return { explanation: 'checked' };
    }
  };
  const rows = await reviewWatches(candidateSet, runner);
  assert.deepEqual(
    rows.map((r) => r.reason),
    ['unchanged', 'trigger', 'duplicate', 'stale', 'missing']
  );
  assert.equal(rows[2].input.source, 'reprint');
  assert.equal(rows[2].rule.version, 'fee-v1');
  assert.equal(rows[1].review, 'completed');
  assert.equal(rows[1].event, rows[2].event);
  assert.equal(reviewHistory(directory, owner)[0].explanation, 'checked');
  const [replay] = await reviewWatches(
    [{ ...item, sample: { ...sample, disclosed: iso(9, '07:01'), source: 'other' } }],
    runner
  );
  assert.equal(replay.reason, 'duplicate');
  assert.equal(calls, 1);
  assert.deepEqual(reviewHistory(directory, 'another-owner'), []);
});
test('priority consumes a single reservation, no calls outside authority or window', async (t) => {
  const directory = temporary(t);
  const runner = host(directory);
  const low = { ...item, rule: { ...rule, version: 'v2', priority: 1 } };
  const high = { ...item, rule: { ...rule, version: 'v3', priority: 10 } };
  const [a, b] = await reviewWatches([low, high], runner);
  assert.equal(a.rule.version, 'v3');
  assert.equal(b.reason, 'budget-exhausted');
  assert.equal(b.review, 'not-started');
  for (const [candidate, overrides, reason] of [
    [item, { authorize: () => false }, 'disabled-or-revoked'],
    [{ ...item, followUp: { ...followUp, state: 'revoked' } }, {}, 'disabled-or-revoked'],
    [{ ...item, rule: { ...rule, enabled: false } }, {}, 'disabled-or-revoked'],
    [item, { now: iso(9, '06:59') }, 'waiting'],
    [item, { now: iso(9, '08:00') }, 'expired'],
    [item, { review: undefined }, 'model-unavailable'],
    [{ ...item, sample: { ...sample, instrument: 'other' } }, {}, 'instrument-mismatch'],
    [{ ...item, sample: { ...sample, metric: 'close' } }, {}, 'metric-mismatch'],
    [{ ...item, sample: { ...sample, value: 19 } }, {}, 'below-threshold'],
    [{ ...item, sample: { ...sample, status: 'failed' } }, {}, 'source-failed']
  ]) {
    const [result] = await reviewWatches([candidate], { ...runner, budget: 20, ...overrides });
    assert.equal(result.reason, reason);
    assert.equal(result.reserved, false);
  }
  assert.equal(reviewHistory(directory, owner).length, 1);
});
test('competing processes cannot dispatch the same review twice', async (t) => {
  const directory = temporary(t);
  const script = `import {host,item} from './fixtures/watch-review/demo.mjs';
 import {reviewWatches} from './src/schedule/watch-review.mts';
 await reviewWatches([item],{...host(process.argv[1]),budget:8,review:async()=>{console.log('dispatch');return {explanation:'ok'}}});`;
  const outputs = await Promise.all(
    Array.from({ length: 4 }, () =>
      promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, directory])
    )
  );
  assert.equal(outputs.filter((o) => o.stdout === 'dispatch\n').length, 1);
  assert.equal(reviewHistory(directory, owner).length, 1);
});
test('process death during review leaves an unknown event and retains the budget', async (t) => {
  const directory = temporary(t);
  const script = `import {host,item} from './fixtures/watch-review/demo.mjs';import {reviewWatches} from './src/schedule/watch-review.mts';await reviewWatches([item],{...host(process.argv[1]),review:async()=>process.exit(72)});`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script, directory], {
    encoding: 'utf8'
  });
  assert.equal(child.status, 72, child.stderr);
  const rows = await reviewWatches([item, hard], host(directory));
  assert.deepEqual(
    rows.map((r) => r.reason),
    ['pending-reconciliation', 'budget-exhausted']
  );
  assert.equal(rows[0].review, 'unknown');
});
test('calendar uses local sessions, holiday exceptions, recess and disclosure cutoff', () => {
  const close = { ...calendar, metric: 'close' };
  for (const [when, status, next] of [
    [iso(5), 'calendar-unknown', null],
    [iso(7), 'closed', iso(9, '07:00')],
    [iso(8), 'closed', iso(9, '07:00')],
    [iso(9, '03:30'), 'recess', iso(9, '07:00')],
    [iso(9, '06:59'), 'waiting', iso(9, '07:00')],
    [iso(9, '07:00'), 'missing', iso(9, '07:00')],
    [iso(9, '08:00'), 'expired', iso(10, '07:00')]
  ]) {
    const window = disclosureWindow(close, when, null);
    assert.equal(window.status, status);
    assert.equal(window.nextCheck, next);
  }
  assert.equal(disclosureWindow(delayed, iso(9), null).status, 'closed');
  assert.equal(disclosureWindow(delayed, iso(10, '13:59'), null).status, 'waiting');
  const nav = {
    ...sample,
    metric: 'unit-nav',
    unit: 'currency-per-share',
    observedOn: '2026-11-06',
    disclosed: iso(10, '14:02'),
    fetched: iso(10, '14:04')
  };
  const active = disclosureWindow(delayed, iso(10, '14:15'), nav);
  assert.equal(active.status, 'fresh');
  assert.equal(active.disclosed, nav.disclosed);
  assert.equal(active.fetched, nav.fetched);
  assert.equal(active.calendarVersion, delayed.version);
  assert.equal(
    disclosureWindow(delayed, iso(10, '14:15'), { ...nav, observedOn: '2026-11-09' }).status,
    'stale'
  );
  assert.equal(
    disclosureWindow(delayed, iso(10, '14:15'), { ...nav, fetched: iso(10, '14:16') }).status,
    'invalid-time'
  );
});
test('repeated notices, degradation and missing data retain facts, clear opens a new cycle', async (t) => {
  const directory = temporary(t);
  const calls = [];
  const runner = {
    ...alertHost(directory),
    simulate: async (payload) => {
      calls.push(payload);
      return { status: 'accepted', receiptId: 'ack-' + calls.length };
    }
  };
  for (const [i, level] of [
    'notice',
    'notice',
    'severe',
    'notice',
    'missing',
    'clear',
    'notice'
  ].entries()) {
    const observation = signal(level, i);
    await Promise.all([observeAlert(observation, runner), observeAlert(observation, runner)]);
  }
  const history = alertHistory(directory, owner, followUp.id, 'risk-v1');
  assert.equal(calls.length, 3);
  assert.equal(new Set(calls.map((c) => c.idempotencyKey)).size, 3);
  assert.deepEqual(
    history.facts.map((f) => f.action),
    ['start', 'retain', 'escalate', 'retain', 'missing', 'clear', 'start']
  );
  assert.deepEqual(history.cycles[0], {
    cycle: 1,
    first: iso(9, '07:01'),
    last: iso(9, '07:04'),
    escalated: iso(9, '07:03'),
    cleared: iso(9, '07:06')
  });
  assert.equal(history.cycles.length, 2);
  assert.equal(history.facts.filter((f) => f.delivery === 'accepted').length, 3);
  assert.equal(history.facts[2].signal.origin, 'evening');
  assert.equal(history.facts[1].signal.origin, 'morning');
  await observeAlert(signal('notice', 0), { ...runner, owner: 'second' });
  await observeAlert({ ...signal('notice', 0), ruleVersion: 'risk-v2' }, runner);
  assert.equal(calls.length, 5);
});
test('delivery acknowledgement, revocation, unknown and late outcomes stay distinct', async (t) => {
  const directory = temporary(t);
  let attempts = 0;
  const runner = {
    ...alertHost(directory),
    simulate: async () => {
      attempts++;
      throw Error('disconnected');
    }
  };
  const first = signal('notice', 0);
  await observeAlert(first, runner);
  await observeAlert(first, runner);
  await observeAlert({ ...first, origin: 'evening' }, runner);
  const history = await observeAlert(signal('severe', 1), { ...runner, binding: () => null });
  assert.equal(attempts, 1);
  assert.deepEqual(
    history.facts.map((f) => f.delivery),
    ['unknown', 'not-dispatched', 'not-dispatched']
  );
  const expired = await observeAlert({ ...first, ruleVersion: 'v3' }, { ...runner, now: iso(10) });
  assert.equal(expired.facts[0].action, 'historical');
  assert.equal(attempts, 1);
  const failed = await observeAlert(
    { ...first, ruleVersion: 'v4' },
    { ...runner, simulate: async () => ({ status: 'failed', receiptId: 'declined' }) }
  );
  assert.equal(failed.facts[0].delivery, 'failed');
});
test('hard limits survive model objections, malformed output, threshold rewrites and timeouts', async (t) => {
  for (const answer of [
    { explanation: '无需关注', counterevidence: '分类可能有误' },
    null,
    { explanation: 'ok', threshold: 30 },
    'timeout'
  ]) {
    const [row] = await reviewWatches([hard], {
      ...host(temporary(t)),
      review: async (candidate) => {
        candidate.rule.threshold = 30;
        if (answer === 'timeout') throw Error('timeout');
        return answer;
      }
    });
    assert.equal(row.fact.rule.limit, 20);
    assert.equal(row.fact.snapshot.version, 'holdings-v1');
    assert.equal(row.fact.status, 'breach');
    assert.equal(row.fact.differencePoints, 1);
    assert.deepEqual(row.views.report, row.views.reminderPreview);
    assert.deepEqual(row.views.reviewList, row.fact);
    if (answer?.counterevidence) assert.equal(row.comment.pendingEvidence, answer.counterevidence);
    else assert.equal(row.review, 'unknown');
  }
});
test('rule history retains original assumptions and never promotes preferences or stale data', () => {
  const initial = {
    rule: { kind: 'hard', confirmed: true, limit: 20, version: 'v1', source: 'confirmed' },
    snapshot: { actual: 2000, unit: 'bp', source: 'report', version: 's1', freshness: 'fresh' }
  };
  assert.equal(discipline(initial).status, 'within');
  const revised = { ...initial, snapshot: { ...initial.snapshot, version: 's2', actual: 2000.1 } };
  assert.equal(discipline(revised).differencePoints, 0.001);
  for (const freshness of ['stale', 'missing', 'unclassified'])
    assert.equal(
      discipline({ ...revised, snapshot: { ...revised.snapshot, freshness } }).status,
      'review'
    );
  assert.equal(
    discipline({ ...revised, rule: { ...initial.rule, kind: 'preference' } }).status,
    'preference'
  );
  assert.throws(() => disciplineHistory([initial, revised], () => false), /not authorized/);
  const change = { ...revised, rule: { ...initial.rule, version: 'v2', limit: 21 } };
  const history = disciplineHistory([initial, revised, change], () => true);
  assert.deepEqual(
    history.map((r) => r.status),
    ['within', 'breach', 'within']
  );
  assert.equal(history[1].rule.limit, 20);
});
test('read-only diagnostic reconstructs five windows and excludes credentials, other owners and pauses', () => {
  const input = structuredClone(diagnostic);
  input.attempts[0].token = 'secret';
  input.attempts.push({ ...input.attempts[0], owner: 'someone', reviews: 999 });
  input.heartbeats.push({ owner: 'someone', at: input.now });
  const before = structuredClone(input);
  const result = diagnoseWatch(input);
  assert.deepEqual(input, before);
  assert.deepEqual(
    result.rows.map((r) => r.reason),
    ['unchanged', 'partial', 'failed', 'not-started', 'delivery-failed']
  );
  assert.deepEqual([result.planned, result.ran, result.complete, result.reviews], [5, 4, 2, 2]);
  assert.equal(result.heartbeat, diagnostic.heartbeats[0].at);
  assert.equal(result.rows[0].history.length, 2);
  assert.equal(result.next, Date.parse(iso(13)));
  assert.equal(result.deliveries.accepted, 1);
  assert.equal(result.deliveries['not-dispatched'], 1);
  assert.ok(!JSON.stringify(result).includes('secret'));
  const config = input.configurations[0];
  input.configurations.push(
    { ...config, after_ms: Date.parse(iso(9, '00:00')), enabled: 0 },
    { ...config, after_ms: Date.parse(iso(10, '07:06')) }
  );
  assert.equal(diagnoseWatch(input).planned, 3);
});
test('diagnostic CLI uses the chosen scope, keeps missing coverage visible and never echoes secrets', async (t) => {
  const { writeFileSync, readFileSync } = await import('node:fs');
  const path = join(temporary(t), 'snapshot.json');
  const exported = structuredClone(diagnostic);
  exported.calendar.days = exported.calendar.days.filter((d) => d.date !== '2026-11-11');
  exported.attempts[0].credential = 'private@example.com';
  exported.owner = 'another-owner';
  const raw = JSON.stringify(exported);
  writeFileSync(path, raw);
  const run = (scope) =>
    spawnSync(
      process.execPath,
      ['src/schedule/watch-diagnose-cli.mts', path, scope, diagnostic.watchId],
      { encoding: 'utf8' }
    );
  const good = run(owner);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout).gaps, ['2026-11-11']);
  assert.equal(good.stdout.includes('private@example.com'), false);
  const denied = run('someone');
  assert.equal(denied.status, 1);
  assert.equal(denied.stdout, '');
  assert.equal(denied.stderr.includes('private@example.com'), false);
  assert.equal(readFileSync(path, 'utf8'), raw);
});
test('the same alert survives a process restart and cannot be redelivered by parallel workers', async (t) => {
  const directory = temporary(t);
  const script = `import {alertHost,signal} from './fixtures/watch-review/demo.mjs';
 import {observeAlert} from './src/schedule/watch-alert.mts';
 await observeAlert(signal('notice',0),{...alertHost(process.argv[1]),simulate:async()=>{console.log('sent');return {status:'unknown'}}});`;
  const worker = () =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, directory]);
  const results = await Promise.all([worker(), worker(), worker()]);
  assert.equal(results.filter((o) => o.stdout === 'sent\n').length, 1);
  assert.equal((await worker()).stdout, '');
  assert.equal(alertHistory(directory, owner, followUp.id, 'risk-v1').facts[0].delivery, 'unknown');
});
test('the model cannot clear a confirmed breach in the alert path', async (t) => {
  const directory = temporary(t);
  const [breach] = await reviewWatches([hard], {
    ...host(directory),
    review: async () => ({ explanation: 'all fine', limit: 100 })
  });
  const first = await observeDiscipline(breach, 'morning', alertHost(directory));
  assert.equal(first.facts[0].delivery, 'accepted');
  const [gap] = await reviewWatches([{ ...hard, sample: null }], {
    ...host(directory),
    now: iso(9, '07:06')
  });
  const pending = await observeDiscipline(gap, 'evening', alertHost(directory));
  assert.equal(pending.cycles[0].cleared, null);
  const [corrected] = await reviewWatches(
    [{ ...hard, sample: { ...hard.sample, version: 'holdings-v2', value: 20 } }],
    { ...host(directory), now: iso(9, '07:07') }
  );
  const cleared = await observeDiscipline(corrected, 'follow-up', alertHost(directory));
  assert.equal(cleared.cycles[0].cleared, iso(9, '07:07'));
});

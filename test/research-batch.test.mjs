import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { previewBatch } from '../src/research-project/batch-plan.mts';
import { runBatch, readBatch } from '../src/research-project/batch.mts';
import { plan } from '../fixtures/research-desk/demo.mjs';

const input = { ...plan, named: [], watch: [plan.named[0]] };
const ok = (name) => ({ status: 'completed', cost: 2, result: name, evidence: [name + '-source'] });
function setup(t, request = input) {
  const directory = mkdtempSync(join(tmpdir(), 'research-batch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return {
    directory,
    input: request,
    confirmation: previewBatch(request).digest,
    authorize: (grant) => grant === 'demo-only',
    execute: async (item) => ok(item.fund.instrument)
  };
}
test('preview deduplicates, honors explicit priority and exposes share, depth and budget changes', () => {
  const p = previewBatch(plan);
  assert.deepEqual(
    p.items.map((i) => [i.fund.instrument, i.depth]),
    [
      ['C', 'deep'],
      ['A', 'deep'],
      ['B', 'check'],
      ['D', 'check']
    ]
  );
  assert.deepEqual(
    p.items.filter((i) => i.displaced).map((i) => i.fund.instrument),
    ['B', 'D']
  );
  assert.deepEqual(p.items[2].origins, ['holdings', 'watch']);
  assert.equal(p.estimated, 10);
  assert.deepEqual(previewBatch(structuredClone(plan)), p);
  assert.equal(
    previewBatch({ ...plan, holdings: [...plan.holdings, { instrument: 'A', share: 'B' }] }).items
      .length,
    5
  );
  assert.equal(previewBatch({ ...plan, check: null }).estimated, null);
  assert.equal(previewBatch({ ...plan, budget: 9 }).status, 'revise-budget');
  assert.equal(previewBatch({ ...plan, named: [], holdings: [], watch: [] }).status, 'empty');
  const edit = { ...plan.holdings[1], depth: 'deep' };
  assert.equal(previewBatch({ ...plan, edits: [edit] }).status, 'revise-depth');
  const tuned = previewBatch({ ...plan, edits: [edit, { ...plan.holdings[0], depth: 'skip' }] });
  assert.equal(tuned.items[2].depth, 'deep');
  assert.equal(tuned.items[1].depth, 'skip');
  assert.notEqual(tuned.digest, p.digest);
});
test('authorization and confirmation bind every assumption before dispatch', async (t) => {
  const options = setup(t);
  let calls = 0;
  options.execute = async () => {
    calls++;
    return ok('a');
  };
  for (const change of [
    { method: 'new' },
    { authorization: 'other' },
    { budget: 30 },
    { deepLimit: 1 }
  ]) {
    await assert.rejects(runBatch({ ...options, input: { ...input, ...change } }), /Reconfirm/);
  }
  await assert.rejects(runBatch({ ...options, authorize: () => false }), /Reconfirm/);
  await runBatch({ ...options, signal: AbortSignal.abort() });
  assert.equal((await runBatch(options)).cancelled, true);
  assert.equal(calls, 0);
  assert.throws(() => readBatch(options.directory, () => false), /Unavailable/);
});
test('bounded workers deliver C before A, replay deltas and retry only B', async (t) => {
  const options = setup(t);
  const calls = [],
    finished = [],
    events = [];
  let active = 0,
    peak = 0,
    release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const first = await runBatch({
    ...options,
    onProgress: (page) => events.push(page.events.at(-1)),
    execute: async (item) => {
      const name = item.fund.instrument;
      calls.push(name);
      peak = Math.max(peak, ++active);
      if (name === 'A') await wait;
      if (name === 'C') queueMicrotask(release);
      active--;
      finished.push(name);
      return name === 'B'
        ? { status: 'failed', retryable: true, cost: 1, reason: 'timeout' }
        : ok(name);
    }
  });
  assert.equal(peak, 2);
  assert.deepEqual(calls, ['A', 'B', 'C']);
  assert.deepEqual(finished, ['B', 'C', 'A']);
  assert.deepEqual(
    first.rows.map((r) => r.status),
    ['completed', 'failed', 'completed']
  );
  assert.deepEqual([first.completed, first.total, first.portfolio], [2, 3, 'paused']);
  assert.equal(first.actual, 5);
  assert.equal(first.rows[2].attempts.at(-1).receipt.evidence[0], 'C-source');
  const replay = readBatch(options.directory, options.authorize, events[1].cursor);
  assert.deepEqual(replay.progress.events, events.slice(2));
  assert.equal(readBatch(options.directory, options.authorize, 'invalid').progress.mode, 'reset');
  const second = await runBatch({
    ...options,
    execute: async (item) => {
      calls.push(item.fund.instrument);
      return ok('B');
    }
  });
  assert.deepEqual(calls, ['A', 'B', 'C', 'B']);
  assert.equal(second.actual, 7);
  assert.equal(second.completed, 3);
  assert.equal(second.portfolio, 'available');
  assert.deepEqual(
    second.rows.map((r) => r.actual),
    [2, 3, 2]
  );
  assert.deepEqual(second.rows[0], first.rows[0]);
  assert.equal(
    readBatch(options.directory, options.authorize, first.progress.cursor).progress.events.length,
    2
  );
});
test('unknown exceptions remain unpriced on resume and cancellation fences the queue', async (t) => {
  const options = setup(t);
  const controller = new AbortController();
  const calls = [];
  const result = await runBatch({
    ...options,
    signal: controller.signal,
    execute: async (item) => {
      calls.push(item.fund.instrument);
      if (item.fund.instrument === 'A') throw Error('lost');
      controller.abort();
      return ok('B');
    }
  });
  assert.deepEqual(calls, ['A', 'B']);
  assert.deepEqual(
    result.rows.map((r) => r.status),
    ['unknown', 'completed', 'queued']
  );
  assert.equal(result.actual, null);
  assert.equal(result.cancelled, true);
  assert.deepEqual((await runBatch(options)).rows, result.rows);
});
test('restart after process death never repeats an unacknowledged dispatch', async (t) => {
  const options = setup(t);
  const script = `import {runBatch} from './src/research-project/batch.mts';
 await runBatch({...${JSON.stringify(options)},authorize:()=>true,execute:async()=>process.exit(73)})`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8'
  });
  assert.equal(child.status, 73, child.stderr);
  const calls = [];
  const result = await runBatch({
    ...options,
    execute: async (item) => {
      calls.push(item.fund.instrument);
      return ok(item.fund.instrument);
    }
  });
  assert.deepEqual(calls, ['B', 'C']);
  assert.equal(result.rows[0].status, 'unknown');
  assert.equal(result.actual, null);
  assert.equal(result.portfolio, 'paused');
});
test('separate CLI processes resume the exact plan without recharging A and C', (t) => {
  const options = setup(t);
  const cli = (...args) => {
    const r = spawnSync(process.execPath, ['fixtures/research-desk/demo.mjs', ...args], {
      encoding: 'utf8'
    });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  const { digest } = cli('plan');
  const first = cli('run', options.directory, digest);
  const second = cli('resume', options.directory, digest);
  assert.equal(first.completed, 2);
  assert.equal(first.actual, 6);
  assert.equal(second.actual, 10);
  assert.equal(second.completed, 3);
  assert.equal(cli('read', options.directory, first.progress.cursor).progress.events.length, 2);
  assert.equal(second.rows[0].attempts.length, 2);
  assert.equal(second.rows[1].attempts.length, 4);
});
test('a concurrent resume cannot charge the same work while two slots are reserved', async (t) => {
  const options = setup(t);
  const calls = [];
  let release;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const execute = async (item) => {
    calls.push(item.fund.instrument);
    await wait;
    return ok(item.fund.instrument);
  };
  const running = runBatch({ ...options, execute });
  const other = await runBatch({ ...options, execute });
  assert.equal(other.completed, 0);
  assert.deepEqual(calls, ['A', 'B']);
  release();
  assert.equal((await running).completed, 3);
  assert.deepEqual(calls, ['A', 'B', 'C']);
});
test('budget reserves the per-call ceiling and never treats unknown costs as free', async (t) => {
  const request = { ...input, deep: null, check: null, budget: 5 };
  const options = setup(t, request);
  const result = await runBatch({
    ...options,
    execute: async () => ({ status: 'unknown', cost: null })
  });
  assert.deepEqual(
    result.rows.map((r) => r.status),
    ['unknown', 'queued', 'queued']
  );
  assert.equal(result.actual, null);
  assert.deepEqual((await runBatch(options)).rows, result.rows);
});

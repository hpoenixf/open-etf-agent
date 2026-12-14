import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
import { openSession } from '../src/session/owner.mts';
import { deliveryCanonical } from '../src/research-project/delivery-parts.mts';
import { classifyResearchRecovery } from '../src/research-project/recovery.mts';

const worker = new URL('./fixtures/research-recovery-worker.mjs', import.meta.url);
// Keep the SQLite Session's clock fixed while a worker is alive. Move it only
// past the persisted lease after a real SIGKILL, not while CI is descheduled.
const clocks = new Map();
function launch(directory, action, scenario = 'normal', pause = '') {
  const child = spawn(
    process.execPath,
    [worker.pathname, directory, action, scenario, pause, String(clocks.get(directory))],
    {
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );
  const messages = [];
  let buffer = '',
    stderr = '';
  child.stdout.on('data', (bytes) => {
    buffer += bytes.toString();
    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line) messages.push(JSON.parse(line));
    }
  });
  child.stderr.on('data', (bytes) => {
    stderr += bytes.toString();
  });
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  return {
    child,
    exited,
    messages,
    get stderr() {
      return stderr;
    },
    async wait(kind) {
      for (let i = 0; i < 600; i++) {
        const found = messages.find((message) => message.kind === kind);
        if (found) return found;
        const error = messages.find((message) => message.kind === 'error');
        if (error) throw new Error(error.stack ?? error.code);
        if (child.exitCode !== null || child.signalCode) {
          const last = messages.at(-1);
          const summary = {
            code: child.exitCode,
            signal: child.signalCode,
            kind: last?.kind,
            workerStatus: last?.result?.workerStatus,
            phase: last?.result?.run?.snapshot?.phase,
            observationCode: last?.result?.observationCode
          };
          throw new Error(`Worker exited before ${kind}: ${JSON.stringify(summary)} ${stderr}`);
        }
        await delay(10);
      }
      throw new Error(`Worker timeout ${kind}: ${stderr}`);
    },
    async stop() {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      return exited;
    }
  };
}
async function run(
  directory,
  action,
  scenario = 'normal',
  kind = action === 'submit'
    ? 'submitted'
    : action === 'inspect'
      ? 'observed'
      : action === 'cancel'
        ? 'cancelled'
        : 'completed'
) {
  const process = launch(directory, action, scenario);
  try {
    const receipt = await process.wait(kind);
    assert.equal((await process.exited).code, 0, process.stderr);
    return receipt;
  } finally {
    await process.stop();
  }
}
async function setup(t, scenario = 'normal') {
  const directory = await mkdtemp(join(tmpdir(), 'research-recovery-'));
  clocks.set(directory, Date.now());
  t.after(() => {
    clocks.delete(directory);
    return rm(directory, { recursive: true, force: true });
  });
  await run(directory, 'submit', scenario);
  return directory;
}
async function attempts(directory, type = 'model') {
  try {
    return (await readFile(join(directory, `${type}-attempts.jsonl`), 'utf8'))
      .trim()
      .split('\n')
      .filter(Boolean)
      .map(JSON.parse);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}
async function inspect(directory, scenario = 'normal') {
  const store = await openSession({ directory: join(directory, 'session'), readOnly: true });
  try {
    const runId = 'research-' + scenario;
    return { run: store.inspect(runId), parts: store.researchDeliveryParts(runId) };
  } finally {
    store.close();
  }
}
async function killAt(directory, scenario, pause) {
  const process = launch(directory, 'work', scenario, pause);
  try {
    const point = await process.wait('barrier');
    assert.equal((await process.stop()).signal, 'SIGKILL');
    assert.ok(Number.isSafeInteger(point.leaseUntil) && point.leaseUntil > clocks.get(directory));
    clocks.set(directory, point.leaseUntil);
    return point;
  } finally {
    await process.stop();
  }
}

test('real SIGKILL after the first committed part resumes its receipt in a new worker, preserving exact text, PDF citations and chart', async (t) => {
  const directory = await setup(t);
  const stopped = await killAt(directory, 'normal', 'part-committed');
  const before = await inspect(directory);
  assert.equal(before.run.snapshot.phase, 'tool-dispatched');
  assert.equal(before.parts.length, 1);
  const original = Buffer.from(deliveryCanonical(before.parts[0]));
  assert.match(before.parts[0].content.text, /📊\n$/);
  assert.deepEqual(
    before.parts[0].content.citations.map((item) => item.source.page),
    [1, 3]
  );
  assert.equal(before.parts[0].content.citations[0].source.pdf.synthetic, true);
  assert.equal(before.parts[0].content.charts[0].value.view.chart, 'bar');
  const now = clocks.get(directory);
  assert.equal(now, before.run.leaseUntil);
  assert.equal(classifyResearchRecovery(before.run, before.parts, now - 1).action, 'wait-owner');
  assert.equal(classifyResearchRecovery(before.run, before.parts, now).action, 'reconcile-receipt');
  const completed = await run(directory, 'resume');
  assert.notEqual(stopped.pid, completed.pid);
  assert.equal(completed.result.run.status, 'completed', completed.result.run.snapshot.code);
  assert.ok(Buffer.from(deliveryCanonical(completed.parts[0])).equals(original));
  assert.deepEqual(
    completed.parts.map((part) => part.receipt.ordinal),
    [1, 2]
  );
  assert.equal(completed.parts[1].receipt.previousHash, completed.parts[0].receipt.chainHash);
  assert.deepEqual(completed.result.run.rootUsage, { model: 8, tool: 7 });
  const toolResults = completed.result.run.snapshot.messages.filter(
    (message) => message.role === 'tool'
  );
  assert.equal(toolResults.filter((message) => message.callId === 'part-first').length, 1);
  assert.equal(
    toolResults.find((message) => message.callId === 'part-first').result.reconciled,
    true
  );
  assert.equal((await attempts(directory)).length, 8);
  assert.equal(completed.tickets.length, 8);
  assert.ok(completed.tickets.every((ticket) => ticket.state === 'completed'));
  const beforeReplay = await readFile(join(directory, 'model-attempts.jsonl'));
  const replay = await run(directory, 'resume', 'normal', 'refused');
  assert.equal(replay.policy.reason, 'already-terminal');
  assert.ok((await readFile(join(directory, 'model-attempts.jsonl'))).equals(beforeReplay));
  assert.deepEqual(replay.run.rootUsage, completed.result.run.rootUsage);
});

test('real SIGKILL after a result-consumed checkpoint continues later work without a duplicate prior debit', async (t) => {
  const directory = await setup(t);
  await killAt(directory, 'normal', 'first-consumed');
  const before = await inspect(directory);
  assert.equal(before.run.snapshot.phase, 'result-consumed');
  const completed = await run(directory, 'resume');
  assert.equal(completed.result.run.status, 'completed');
  assert.deepEqual(completed.parts[0], before.parts[0]);
  assert.equal((await attempts(directory)).length, 8);
  assert.deepEqual(
    completed.tickets.map((ticket) => ticket.modelOrdinal).sort((a, b) => a - b),
    [1, 2, 3, 4, 5, 6, 7, 8]
  );
});

test('a successful external tool whose result was not committed is unknown after SIGKILL, never resent and never refunded', async (t) => {
  const directory = await setup(t, 'external');
  await killAt(directory, 'external', 'tool-success');
  const before = await inspect(directory, 'external');
  assert.equal(before.run.snapshot.phase, 'tool-dispatched');
  assert.equal(before.run.snapshot.inFlight.callId, 'external');
  assert.equal((await attempts(directory, 'external')).length, 1);
  const reserved = before.run.rootUsage;
  const modelCount = (await attempts(directory)).length;
  for (let i = 0; i < 2; i++) {
    const denied = await run(directory, 'resume', 'external', 'refused');
    assert.equal(denied.policy.reason, 'tool-outcome-unknown');
    assert.deepEqual(denied.run.rootUsage, reserved);
    assert.deepEqual(denied.parts, before.parts);
  }
  // The original Runtime's direct work entry also refuses replay; the observer
  // has not introduced a separate execution or uncertainty authority.
  const settled = await run(directory, 'work', 'external');
  assert.equal(settled.result.run.status, 'failed');
  assert.equal(settled.result.run.snapshot.code, 'TOOL_OUTCOME_UNKNOWN');
  assert.equal(settled.result.run.snapshot.unknownEffects[0].callId, 'external');
  assert.deepEqual(settled.result.run.rootUsage, reserved);
  assert.deepEqual(settled.parts, before.parts);
  assert.equal((await attempts(directory, 'external')).length, 1);
  assert.equal((await attempts(directory)).length, modelCount);
});

test('a truncated provider stream retains prior delivery, original unknown ticket and debit across two fresh processes', async (t) => {
  const directory = await setup(t, 'stream');
  const first = await run(directory, 'work', 'stream');
  assert.equal(first.result.run.status, 'failed');
  assert.equal(first.result.run.snapshot.gatewayOutcome, 'unknown');
  assert.equal(first.parts.length, 1);
  assert.ok(!JSON.stringify(first.parts).includes('Unsealed fragment'));
  const unknown = first.tickets.filter((ticket) => ticket.state === 'unknown');
  assert.equal(unknown.length, 1);
  const before = await attempts(directory);
  for (let i = 0; i < 2; i++) {
    const cold = await run(directory, 'resume', 'stream', 'refused');
    assert.equal(cold.policy.reason, 'terminal-outcome-unknown');
    assert.deepEqual(cold.parts, first.parts);
    assert.deepEqual(cold.run.rootUsage, first.result.run.rootUsage);
    assert.deepEqual(cold.tickets, first.tickets);
  }
  assert.deepEqual(await attempts(directory), before);
});

test('SIGKILL during an in-flight model call shows unknown without reissuing any model POST', async (t) => {
  const directory = await setup(t, 'pending');
  await killAt(directory, 'pending', '');
  const before = await inspect(directory, 'pending');
  assert.equal(before.run.snapshot.phase, 'model-reserved');
  const counts = await attempts(directory);
  const cold = await run(directory, 'resume', 'pending', 'refused');
  assert.equal(cold.policy.reason, 'model-outcome-unknown');
  assert.deepEqual(cold.parts, before.parts);
  assert.deepEqual(cold.run.rootUsage, before.run.rootUsage);
  assert.deepEqual(await attempts(directory), counts);
});

test('user cancellation after a committed part preserves every byte and makes repeated resume read-only', async (t) => {
  const directory = await setup(t);
  await killAt(directory, 'normal', 'part-committed');
  const before = await inspect(directory);
  const cancelled = await run(directory, 'cancel');
  assert.equal(cancelled.run.status, 'cancelled');
  assert.deepEqual(cancelled.parts, before.parts);
  const calls = await attempts(directory);
  const cold = await run(directory, 'resume', 'normal', 'refused');
  assert.equal(cold.policy.reason, 'user-cancelled');
  assert.deepEqual(cold.run.rootUsage, before.run.rootUsage);
  assert.deepEqual(cold.parts, before.parts);
  assert.deepEqual(await attempts(directory), calls);
});

test('a crash after final Publication commits finishes with identical parts and final bytes, without another model request', async (t) => {
  const directory = await setup(t);
  await killAt(directory, 'normal', 'final-committed');
  const before = await inspect(directory);
  const calls = await attempts(directory);
  const completed = await run(directory, 'resume');
  assert.equal(completed.result.run.status, 'completed', completed.result.run.snapshot.code);
  assert.deepEqual(completed.parts, before.parts);
  assert.deepEqual(completed.result.run.rootUsage, before.run.rootUsage);
  assert.equal(
    completed.result.run.snapshot.answer,
    '研究完成；已交付的两段、原始引用和图表保持原样。'
  );
  assert.deepEqual(await attempts(directory), calls);
});

test('two cold workers recovering the same delivered part cannot double execute remaining model attempts', async (t) => {
  const directory = await setup(t);
  await killAt(directory, 'normal', 'part-committed');
  const workers = [launch(directory, 'work'), launch(directory, 'work')];
  try {
    const results = await Promise.all(
      workers.map(async (worker) => {
        const result = await worker.wait('completed');
        assert.equal((await worker.exited).code, 0, worker.stderr);
        return result;
      })
    );
    assert.ok(results.some((result) => result.result.run.status === 'completed'));
    const state = await inspect(directory);
    assert.equal(state.run.status, 'completed');
    assert.equal(state.parts.length, 2);
    assert.equal((await attempts(directory)).length, 8);
    assert.deepEqual(state.run.rootUsage, { model: 8, tool: 7 });
  } finally {
    await Promise.all(workers.map((worker) => worker.stop()));
  }
});

test('a second tool call cannot overwrite a committed partId even with later valid source references', async (t) => {
  const directory = await setup(t, 'duplicate');
  const result = await run(directory, 'work', 'duplicate');
  assert.equal(result.result.run.status, 'failed');
  assert.equal(result.parts.length, 1);
  assert.match(result.parts[0].content.text, /^第一段/);
  const failed = result.result.run.snapshot.messages.find(
    (message) => message.callId === 'part-duplicate'
  )?.result;
  assert.equal(failed.error, 'DELIVERY_PART_CONFLICT');
  assert.ok(!JSON.stringify(result.parts).includes('Attempt to replace'));
});

test('damaged delivery storage fails closed on cold read and is not replaced with an empty ledger', async (t) => {
  const directory = await setup(t);
  const completed = await run(directory, 'work');
  assert.equal(completed.result.run.status, 'completed', JSON.stringify(completed.result));
  assert.equal(completed.parts.length, 2);
  const file = join(directory, 'session', 'session.sqlite');
  const db = new DatabaseSync(file);
  const row = db.prepare('SELECT fact FROM research_delivery_parts WHERE ordinal=1').get();
  const fact = JSON.parse(row.fact);
  fact.content.text = 'Damaged content';
  db.prepare('UPDATE research_delivery_parts SET fact=? WHERE ordinal=1').run(JSON.stringify(fact));
  db.close();
  await assert.rejects(openSession({ directory: join(directory, 'session'), readOnly: true }), {
    code: 'DELIVERY_INTEGRITY_FAILED'
  });
  const check = new DatabaseSync(file, { readOnly: true });
  assert.equal(check.prepare('SELECT COUNT(*) AS n FROM research_delivery_parts').get().n, 2);
  assert.equal(
    JSON.parse(check.prepare('SELECT fact FROM research_delivery_parts WHERE ordinal=1').get().fact)
      .content.text,
    'Damaged content'
  );
  check.close();
});

test('Source-shaped ordinary plugin output cannot become an original citation without the existing Host registration', async (t) => {
  const directory = await setup(t, 'source-spoof');
  const result = await run(directory, 'work', 'source-spoof');
  assert.equal(result.result.run.status, 'failed');
  const messages = result.result.run.snapshot.messages;
  assert.equal(messages.find((message) => message.callId === 'spoof').result.status, 'succeeded');
  assert.equal(
    messages.find((message) => message.callId === 'part-spoof').result.error,
    'DELIVERY_SOURCE_NOT_CONSUMED'
  );
  assert.equal(result.parts.length, 1);
  assert.ok(!JSON.stringify(result.parts).includes('synthetic-fake'));
  const cold = await run(directory, 'resume', 'source-spoof', 'refused');
  assert.deepEqual(cold.parts, result.parts);
  assert.deepEqual(cold.run.rootUsage, result.result.run.rootUsage);
});

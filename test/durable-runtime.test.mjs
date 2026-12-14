import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../src/session/owner.mts';
async function directory() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/recovery-'));
}
async function start(d, mode, stop, runId, leaseClock, stallMs = 0) {
  const child = fork(
    new URL('./fixtures/recovery-process.mjs', import.meta.url),
    [
      d,
      mode,
      stop || '',
      runId || '',
      leaseClock === undefined ? '' : String(leaseClock),
      String(stallMs)
    ],
    { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: [] }
  );
  const messages = [];
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));
  child.stdout.resume();
  child.on('message', (m) => messages.push(m));
  const exited = once(child, 'exit').then(([code, signal]) => ({ code, signal }));
  return {
    child,
    messages,
    exited,
    async wait(predicate) {
      const end = Date.now() + 7000;
      while (Date.now() < end) {
        const value = messages.find(predicate);
        if (value) return value;
        if (child.exitCode !== null || child.signalCode)
          throw new Error(
            'Child ended before checkpoint: ' +
              JSON.stringify({
                exitCode: child.exitCode,
                signal: child.signalCode,
                lastPhase: messages.findLast((m) => m.kind === 'checkpoint')?.phase ?? null,
                outcome: messages
                  .filter((m) => m.kind === 'outcome')
                  .map((m) => ({ status: m.result?.status, code: m.result?.code }))
              }) +
              ' ' +
              stderr
          );
        await delay(10);
      }
      throw new Error('Checkpoint timeout: ' + stderr);
    },
    async stop() {
      if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
      return exited;
    }
  };
}
// Session leases use a controlled clock; Runtime's absolute deadline still uses real wall time.
// Deliberately stall non-deadline cases beyond 150ms without expiring their test-owned lease.
async function recover(mode, phase) {
  const clock = Date.now();
  const d = await directory(),
    first = await start(d, mode, phase, undefined, clock, mode === 'deadline' ? 0 : 220);
  let point;
  try {
    point = await first.wait(
      (m) =>
        m.phase === phase &&
        (mode !== 'report' || m.callId === 'save-one') &&
        (mode !== 'compaction' || m.noteRef)
    );
  } finally {
    await first.stop();
  }
  if (mode === 'deadline') {
    const store = await openSession({ directory: d });
    try {
      await delay(Math.max(0, store.inspect(point.runId).definition.deadlineAt - Date.now() + 1));
    } finally {
      store.close();
    }
  }
  const second = await start(d, mode, '', point.runId, clock + 151);
  try {
    const result = await second.wait((m) => m.kind === 'outcome');
    assert.notEqual(first.child.pid, second.child.pid);
    assert.equal((await second.exited).code, 0);
    return {
      d,
      point,
      result: result.result,
      firstPid: first.child.pid,
      secondPid: second.child.pid
    };
  } finally {
    await second.stop();
  }
}
test('7.3 real kill after proposal seal resumes same Run without another first model request', async () => {
  const { d, point, result } = await recover('basic', 'proposal-sealed');
  assert.equal(result.status, 'completed');
  assert.equal(result.runId, point.runId);
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.rootUsage, { model: 2, tool: 1 });
  const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(events.filter((e) => e.kind === 'model').length, 2);
});
test('7.3 real kill after result commit consumes original receipt exactly once', async () => {
  const { d, point, result } = await recover('basic', 'result-committed');
  assert.equal(result.status, 'completed');
  assert.equal(result.toolsDispatched, 1);
  const store = await openSession({ directory: d });
  try {
    const saved = store.inspect(point.runId);
    assert.equal(saved.snapshot.messages.filter((m) => m.role === 'tool').length, 1);
    assert.equal(saved.snapshot.usedIds.length, 1);
    assert.equal(saved.fence, point.fence + 1);
  } finally {
    store.close();
  }
});
test('7.4 saved artifact before kill is verified not regenerated after restart', async () => {
  const { d, point, result } = await recover('report', 'result-committed');
  assert.equal(result.status, 'completed');
  assert.equal(result.receipt.operationId, 'save-one');
  assert.equal(result.toolsDispatched, 2);
  const store = await openSession({ directory: d });
  try {
    assert.equal(
      store
        .inspect(point.runId)
        .snapshot.messages.filter((m) => m.role === 'tool' && m.result.value?.fileId).length,
      1
    );
  } finally {
    store.close();
  }
});
test('7.3 dispatched-without-result stays unknown and is never retried in a new process', async () => {
  const clock = Date.now(),
    d = await directory(),
    first = await start(d, 'unknown', '', undefined, clock, 220);
  let point;
  try {
    point = await first.wait((m) => m.phase === 'proposal-sealed');
    await first.wait((m) => m.phase === 'effect-dispatched');
  } finally {
    await first.stop();
  }
  await delay(200);
  const second = await start(d, 'unknown', '', point.runId, clock + 151);
  try {
    const { result } = await second.wait((m) => m.kind === 'outcome');
    assert.equal(result.code, 'TOOL_OUTCOME_UNKNOWN');
    assert.equal(result.unknownEffects.length, 1);
    const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(events.filter((e) => e.kind === 'effect').length, 1);
    assert.deepEqual(result.rootUsage, { model: 1, tool: 1 });
  } finally {
    await second.stop();
  }
});

test('7.4 child handoff committed before root consumption is reconciled without another child request', async () => {
  const { d, result } = await recover('child', 'child-handoff');
  assert.equal(result.status, 'completed');
  const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(events.filter((e) => e.kind === 'child-model').length, 2);
  assert.equal(events.filter((e) => e.kind === 'model').length, 2);
  assert.deepEqual(result.rootUsage, { model: 4, tool: 2 });
});
test('7.4 adopted note survives process termination without summary regeneration for that input', async () => {
  const { d, point, result, secondPid } = await recover('compaction', 'working-input');
  assert.equal(result.status, 'completed');
  const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.ok(events.some((e) => e.kind === 'note-input'));
  const store = await openSession({ directory: d });
  try {
    const saved = store.inspect(point.runId);
    assert.ok(saved.snapshot.messages.length > 1);
    assert.equal(saved.fence, point.fence + 1);
  } finally {
    store.close();
  }
  const restoredEvents = events.filter((e) => e.pid === secondPid);
  assert.equal(restoredEvents[0].kind, 'model');
  assert.equal(restoredEvents[0].inputHash, point.workingHash);
  assert.equal(restoredEvents[0].noteRef, point.noteRef);
});
test('7.4 committed Memory mutation survives new process with no repeated intent or live writer lock', async () => {
  const { d, result } = await recover('memory', 'result-committed');
  assert.equal(result.status, 'completed');
  assert.equal(result.toolsDispatched, 1);
  const { readdir } = await import('node:fs/promises');
  assert.equal((await readdir(join(d, 'memory', 'intents'))).length, 1);
  assert.ok(!(await readdir(join(d, 'memory'))).includes('.writer.lock'));
});
test('7.3 cancel during pending model is durable and late proposal cannot dispatch', async () => {
  const clock = Date.now(),
    d = await directory(),
    first = await start(d, 'late', '', undefined, clock);
  try {
    const point = await first.wait((m) => m.phase === 'model-reserved');
    await first.wait((m) => m.phase === 'model-pending');
    const store = await openSession({ directory: d, clock: () => clock });
    try {
      store.cancel(point.runId);
    } finally {
      store.close();
    }
    first.child.send('release-late-proposal');
    const { result } = await first.wait((m) => m.kind === 'outcome');
    assert.equal(result.status, 'cancelled');
    assert.equal(result.toolsDispatched, 0);
    await first.exited;
    const second = await start(d, 'late', '', point.runId, clock + 151);
    try {
      const resumed = await second.wait((m) => m.kind === 'outcome');
      assert.equal(resumed.result.status, 'cancelled');
      assert.equal(resumed.result.rootUsage.model, 1);
    } finally {
      await second.stop();
    }
  } finally {
    await first.stop();
  }
});

test('7.3 a model invocation killed before a sealed proposal remains unknown without refund', async () => {
  const clock = Date.now(),
    d = await directory(),
    first = await start(d, 'modelunknown', '', undefined, clock, 220);
  let point;
  try {
    point = await first.wait((m) => m.phase === 'model-reserved');
    await first.wait((m) => m.phase === 'model-pending');
  } finally {
    await first.stop();
  }
  const second = await start(d, 'modelunknown', '', point.runId, clock + 151);
  try {
    const { result } = await second.wait((m) => m.kind === 'outcome');
    assert.equal(result.code, 'MODEL_OUTCOME_UNKNOWN');
    assert.deepEqual(result.rootUsage, { model: 1, tool: 0 });
    const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(events.filter((e) => e.kind === 'model').length, 1);
  } finally {
    await second.stop();
  }
});
test('7.3 original absolute deadline expires across process restart instead of refreshing', async () => {
  const { d, result } = await recover('deadline', 'proposal-sealed');
  assert.equal(result.code, 'TIMEOUT');
  assert.equal(result.toolsDispatched, 0);
  const store = await openSession({ directory: d });
  try {
    assert.ok(Date.now() > store.inspect(result.runId).definition.deadlineAt);
  } finally {
    store.close();
  }
  const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(events.filter((e) => e.kind === 'model').length, 1);
});
test('7.3 duplicate call IDs remain consumed across process restart', async () => {
  const { d, point, result } = await recover('duplicate', 'result-committed');
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'DUPLICATE_CALL_ID');
  assert.equal(result.runId, point.runId);
  assert.equal(result.toolsDispatched, 1);
  assert.deepEqual(result.rootUsage, { model: 2, tool: 1 });
  const store = await openSession({ directory: d });
  try {
    const saved = store.inspect(point.runId);
    assert.equal(saved.fence, point.fence + 1);
    assert.deepEqual(saved.snapshot.usedIds, ['read-a']);
    assert.equal(
      saved.snapshot.messages.filter((m) => m.role === 'tool' && m.callId === 'read-a').length,
      1
    );
  } finally {
    store.close();
  }
});
test('7.3 consumed tool rejection cannot be skipped by restarting before failure handling', async () => {
  const { d, result } = await recover('rejected', 'result-consumed');
  assert.equal(result.code, 'TOOL_REJECTED');
  assert.equal(result.toolsDispatched, 0);
  const events = (await readFile(join(d, 'attempts.jsonl'), 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse);
  assert.equal(events.filter((e) => e.kind === 'model').length, 1);
});

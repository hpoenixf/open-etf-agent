import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fork, spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { openSession } from '../src/session/owner.mts';
const fixture = resolve('test/fixtures/human-interaction-process.mjs');
function resume(dir, runId = '') {
  const p = spawnSync(process.execPath, [fixture, dir, runId, ''], {
    encoding: 'utf8',
    timeout: 10000
  });
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
}
async function killAt(dir, runId, phase) {
  return new Promise((resolve, reject) => {
    const child = fork(fixture, [dir, runId, phase], { silent: true });
    let event,
      stderr = '';
    child.stderr.on('data', (b) => (stderr += b));
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 10000);
    child.on('message', (m) => {
      if (m.phase === phase) {
        event = m;
        child.kill('SIGKILL');
      }
    });
    child.on('exit', (_, signal) => {
      clearTimeout(timer);
      signal === 'SIGKILL' && event
        ? resolve(event)
        : reject(Error('child checkpoint unavailable ' + stderr));
    });
  });
}
for (const phase of ['result-committed', 'result-consumed', 'model-reserved'])
  test('second answer original-process kill at ' + phase, async () => {
    await mkdir('test-output', { recursive: true });
    const dir = await mkdtemp(resolve('test-output/interaction-kill-'));
    let store;
    try {
      let out = resume(dir).outcome;
      store = await openSession({ directory: dir });
      store.receiveResponse({
        runId: out.runId,
        questionId: out.questionId,
        responseId: 'first',
        text: 'one'
      });
      store.close();
      store = null;
      out = resume(dir, out.runId).outcome;
      assert.equal(out.status, 'awaiting-response');
      store = await openSession({ directory: dir });
      store.receiveResponse({
        runId: out.runId,
        questionId: out.questionId,
        responseId: 'second',
        text: 'two'
      });
      const definition = store.inspect(out.runId).definition;
      store.close();
      store = null;
      await killAt(dir, out.runId, phase);
      await delay(1100);
      const resumed = resume(dir, out.runId);
      store = await openSession({ directory: dir, readOnly: true });
      const saved = store.inspect(out.runId);
      assert.deepEqual(saved.definition, definition);
      assert.equal(store.responseHistory(out.runId).filter((f) => f.adoption).length, 2);
      assert.equal(
        saved.snapshot.messages.filter(
          (m) => m.role === 'tool' && m.result.value?.kind === 'human-interaction@1'
        ).length,
        2
      );
      assert.deepEqual(saved.rootUsage, { model: 3, tool: 2 });
      if (phase === 'model-reserved') {
        assert.equal(resumed.models, 0);
        assert.equal(resumed.outcome.code, 'MODEL_OUTCOME_UNKNOWN');
        assert.equal(saved.snapshot.gatewayOutcome, 'unknown');
      } else {
        assert.equal(resumed.outcome.status, 'completed', resumed.outcome.code);
        assert.equal(resumed.outcome.answer, 'one / two');
      }
    } finally {
      store?.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

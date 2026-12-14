import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fork } from 'node:child_process';
import { openSession } from '../src/session/owner.mts';
function start(args) {
  const child = fork(new URL('./fixtures/control-boundary-child.mjs', import.meta.url), args, {
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    execArgv: ['--max-old-space-size=256']
  });
  let closed = false,
    stderr = '',
    exit;
  const queue = [];
  child.stderr.on('data', (b) => {
    stderr = (stderr + b).slice(-4096);
  });
  child.on('message', (m) => queue.push(m));
  const close = new Promise((resolve) =>
    child.once('close', (code, signal) => {
      closed = true;
      exit = { code, signal, pid: child.pid };
      resolve(exit);
    })
  );
  return {
    child,
    close,
    async wait(kind) {
      const end = Date.now() + 5000;
      while (Date.now() < end) {
        const m = queue.find((x) => x.kind === kind);
        if (m) return m;
        const outcome = queue.find((x) => x.kind === 'outcome');
        if (outcome)
          throw new Error(
            'Owned fixture ended before ' +
              kind +
              ': ' +
              JSON.stringify({
                status: outcome.result?.status,
                code: outcome.result?.code,
                exit: exit ?? null
              })
          );
        if (closed) throw new Error('Owned fixture closed: ' + JSON.stringify(exit) + ' ' + stderr);
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('Owned fixture IPC deadline: ' + stderr);
    },
    async stop() {
      if (!closed) child.kill('SIGKILL');
      return close;
    }
  };
}
for (const mode of ['group', 'reference'])
  test(
    `actual SIGKILL after committed ${mode} boundary recovers original SQLite without replay`,
    { timeout: 10000 },
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const directory = await mkdtemp(resolve('test-output/control-boundary-process-'));
      let first, second, third, store;
      try {
        // Deliberately exceed the fixture lease duration before reaching the boundary.
        first = start([directory, mode, 'stop', '', '', '200']);
        const point = await first.wait('stop');
        assert.equal(point.pid, first.child.pid);
        assert.equal(point.phase, mode === 'group' ? 'result-consumed' : 'result-committed');
        const death = await first.stop();
        assert.equal(death.signal, 'SIGKILL');
        assert.equal(death.code, null);
        store = await openSession({ directory });
        const before = store.inspect(point.runId),
          tick = before.leaseUntil + 1;
        assert.equal(before.status, 'active');
        assert.equal(before.snapshot.phase, point.phase);
        assert.equal(point.childCalls, 0);
        assert.equal(point.calls, mode === 'group' ? 1 : 2);
        let proof;
        if (mode === 'group') {
          const paired = before.snapshot.messages.filter((m) => m.role === 'tool');
          assert.equal(paired.length, 2);
          assert.deepEqual(
            paired.map((m) => m.callId),
            ['mixed-read', 'mixed-child']
          );
          assert.ok(
            paired.every(
              (m) =>
                m.result.dispatched === false &&
                m.result.validation.schemaVersion === 'specialist-group-refusal@1'
            )
          );
          assert.deepEqual(before.rootUsage, { model: 1, tool: 0 });
          assert.equal(store.findChild(point.runId, 'source-check-v1'), null);
          proof = structuredClone(paired);
        } else {
          proof = structuredClone(before.snapshot.result.validation);
          assert.equal(proof.schemaVersion, 'builtin-report-reference-validation@1');
          assert.equal(proof.basis.length, 1);
          assert.ok(proof.basis.every((x) => x.kind !== 'calculation'));
          assert.deepEqual(before.rootUsage, { model: 2, tool: 1 });
        }
        store.close();
        store = null;
        second = start([directory, mode, '', point.runId, String(tick)]);
        const recovered = await second.wait('outcome');
        assert.equal((await second.close).code, 0);
        assert.notEqual(recovered.pid, point.pid);
        assert.equal(recovered.result.runId, point.runId);
        assert.equal(recovered.result.status, 'completed', recovered.result.code);
        assert.equal(recovered.calls, mode === 'group' ? 2 : 3);
        assert.equal(recovered.childCalls, mode === 'group' ? 2 : 0);
        assert.deepEqual(recovered.result.rootUsage, { model: 5, tool: mode === 'group' ? 2 : 3 });
        store = await openSession({ directory, clock: () => tick });
        const after = store.inspect(point.runId);
        assert.deepEqual(after.definition, before.definition);
        assert.equal(after.fence, 2);
        assert.equal(after.snapshot.corrections, 1);
        if (mode === 'group')
          assert.deepEqual(
            after.snapshot.messages.filter((m) => m.role === 'tool').slice(0, 2),
            proof
          );
        else {
          assert.deepEqual(
            after.snapshot.messages.find((m) => m.callId === 'bad').result.validation,
            proof
          );
          assert.ok(after.snapshot.host.results.some((x) => x.kind === 'calculation'));
          assert.ok(recovered.result.receipt);
        }
        store.close();
        store = null;
        third = start([directory, mode, '', point.runId, String(tick)]);
        const terminal = await third.wait('outcome');
        assert.equal((await third.close).code, 0);
        assert.equal(terminal.calls, 0);
        assert.equal(terminal.childCalls, 0);
        assert.equal(terminal.result.status, 'completed');
        assert.deepEqual(terminal.result.rootUsage, recovered.result.rootUsage);
        assert.deepEqual(terminal.result.receipt, recovered.result.receipt);
        t.diagnostic(
          JSON.stringify({
            mode,
            runId: point.runId,
            firstPid: point.pid,
            death,
            secondPid: recovered.pid,
            thirdPid: terminal.pid,
            sessionClock: 'fixed initial clock and controlled leaseUntil+1; not elapsed wall time',
            initialSynchronousBlockMs: 200,
            tick,
            firstModelCalls: point.calls,
            recoveryModelCalls: recovered.calls,
            terminalModelCalls: terminal.calls,
            rootUsage: terminal.result.rootUsage
          })
        );
      } finally {
        store?.close();
        await first?.stop();
        await second?.stop();
        await third?.stop();
        await rm(directory, { recursive: true, force: true });
      }
    }
  );

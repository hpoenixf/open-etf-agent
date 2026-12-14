import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createSharedAdmission } from '../src/admission/owner.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;

test(
  'five occupied PostgreSQL slots survive a worker crash until its original ticket is explicitly recovered',
  {
    skip: !connectionString && 'requires a disposable fixture role',
    timeout: 60000
  },
  async (t) => {
    const workspace = randomUUID();
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'pg-five-slots-')));
    const children = [];
    const owner = await createSharedAdmission({
      directory,
      routeId: 'fixture-route',
      capacity: 5,
      postgres: { connectionString, workspace, namespace: 'fixture-route' }
    });
    t.after(async () => {
      const stopping = [];
      for (const child of children) {
        if (child.exitCode === null && child.signalCode === null) {
          stopping.push(once(child, 'exit'));
          child.kill();
        }
      }
      await Promise.all(stopping);
      owner.close();
      await rm(directory, { recursive: true, force: true });
    });
    function launch(mode, runId) {
      const child = fork(
        new URL('./fixtures/postgres-contention-worker.mjs', import.meta.url),
        [mode, workspace, directory, runId],
        {
          execArgv: [],
          env: { PATH: process.env.PATH, OPEN_ETF_TEST_POSTGRES_URL: connectionString },
          stdio: ['ignore', 'ignore', 'inherit', 'ipc']
        }
      );
      children.push(child);
      function response() {
        return new Promise((resolve, reject) => {
          const finish = (fn) => (value) => {
            child.off('message', received);
            child.off('exit', exited);
            fn(value);
          };
          const received = finish(resolve);
          const exited = finish(() =>
            reject(new Error('Fixture exited before its expected message'))
          );
          child.once('message', received);
          child.once('exit', exited);
        });
      }
      const first = response();
      return {
        child,
        first,
        async request(message) {
          const next = response();
          child.send(message);
          return next;
        }
      };
    }
    const workers = [];
    for (let index = 0; index < 5; index++) {
      const worker = launch('five', 'run-' + index);
      assert.equal(await worker.first, 'dispatched');
      workers.push(worker);
    }
    const sixth = launch('five', 'queued-sixth');
    const until = Date.now() + 12000;
    while ((await owner.snapshot()).requests.length < 6 && Date.now() < until) await delay(20);
    const occupied = await owner.snapshot();
    assert.equal(occupied.occupied, 5);
    assert.deepEqual(
      occupied.requests.map((r) => r.state),
      ['dispatched', 'dispatched', 'dispatched', 'dispatched', 'dispatched', 'queued']
    );
    const ticket = occupied.requests[0];
    const ended = once(workers[0].child, 'exit');
    workers[0].child.kill('SIGKILL');
    assert.deepEqual(await ended, [null, 'SIGKILL']);
    const cold = await launch('capacity-read', 'cold').first;
    assert.equal(cold.capacity, 5);
    assert.equal(cold.occupied, 5);
    assert.deepEqual(
      cold.requests.map((r) => r.state),
      occupied.requests.map((r) => r.state)
    );

    // Only an explicit recovery, with this ticket's later synthetic policy clock,
    // may release local capacity. Its remote and billing outcome remain unknown.
    const recovery = launch('recovery', 'original-recovery');
    assert.equal(await recovery.first, 'ready');
    const released = await recovery.request(ticket);
    assert.equal(released.billing, 'unknown');
    assert.equal(released.remote, 'unknown');
    assert.equal(await sixth.first, 'dispatched');
    assert.equal((await owner.snapshot()).occupied, 5);
    await Promise.all(
      [...workers.slice(1), sixth].map(async (worker) => {
        assert.equal(await worker.request('complete'), 'completed');
      })
    );
    const final = await launch('capacity-read', 'reopened').first;
    assert.equal(final.occupied, 0);
    assert.equal(final.requests.length, 6);
    assert.equal(final.requests[0].id, ticket.ticketId);
    assert.equal(final.requests[0].state, 'unknown');
    assert.equal(final.requests[0].billing, 'unknown');
    assert.equal(final.requests.filter((row) => row.state === 'completed').length, 5);
  }
);

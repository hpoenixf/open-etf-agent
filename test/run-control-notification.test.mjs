import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { run } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'notification',
    version: '1'
  },
  plugins: [],
  adapters: [{ id: 'publication', version: 'publication@1' }]
};
async function setup() {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/notification-window-'));
  const store = await openSession({ directory });
  let calls = 0;
  return {
    directory,
    store,
    calls: () => calls,
    options: {
      question: 'Known final.',
      publication: true,
      requireReport: false,
      outputRoot: join(directory, 'outputs'),
      limits: { maxRounds: 2, maxTools: 2, timeoutMs: 30000 },
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          return { kind: 'final', text: 'Original body.' };
        }
      },
      durable: { store, grantId: 'notify-grant', bindings }
    }
  };
}
test(
  'never-settling notification is unconfirmed, does not own termination, and is not resent',
  { timeout: 5000 },
  async () => {
    const f = await setup();
    let notices = 0;
    try {
      const options = {
        ...f.options,
        durable: {
          ...f.options.durable,
          onPublication() {
            notices++;
            return new Promise(() => {});
          }
        }
      };
      const result = await run(options);
      assert.equal(result.status, 'completed');
      assert.equal(result.controlObservations[0].code, 'PUBLICATION_NOTIFICATION_UNCONFIRMED');
      assert.equal(f.store.confirmPublication(result.publication).content.text, 'Original body.');
      assert.equal(f.store.inspect(result.runId).status, 'completed');
      const again = await run({ ...options, durable: { ...options.durable, runId: result.runId } });
      assert.equal(again.status, 'completed');
      assert.equal(notices, 1);
      assert.equal(f.calls(), 1);
    } finally {
      f.store.close();
      await rm(f.directory, { recursive: true, force: true });
    }
  }
);
test(
  'real user cancellation while notification hangs remains authoritative',
  { timeout: 5000 },
  async () => {
    const f = await setup();
    const abort = new AbortController();
    try {
      const result = await run({
        ...f.options,
        signal: abort.signal,
        durable: {
          ...f.options.durable,
          onPublication() {
            queueMicrotask(() => abort.abort());
            return new Promise(() => {});
          }
        }
      });
      assert.equal(result.status, 'cancelled');
      assert.equal(f.store.inspect(result.runId).status, 'cancelled');
      assert.equal(f.store.confirmPublication(result.publication).content.text, 'Original body.');
      assert.equal(f.calls(), 1);
    } finally {
      f.store.close();
      await rm(f.directory, { recursive: true, force: true });
    }
  }
);
test(
  'late observer rejection after window is handled without retry or changing terminal',
  { timeout: 5000 },
  async () => {
    const f = await setup();
    let reject;
    try {
      const result = await run({
        ...f.options,
        durable: {
          ...f.options.durable,
          onPublication() {
            return new Promise((_, r) => {
              reject = r;
            });
          }
        }
      });
      assert.equal(result.status, 'completed');
      reject(new Error('Late observer failure'));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(f.store.inspect(result.runId).status, 'completed');
      assert.equal(f.calls(), 1);
    } finally {
      f.store.close();
      await rm(f.directory, { recursive: true, force: true });
    }
  }
);
test('an incompatible durable store is rejected before creating a Run or dispatching a model', async () => {
  const f = await setup();
  let creates = 0;
  const { validateCheckpoint, ...old } = f.store;
  const incompatible = {
    ...old,
    create(...args) {
      creates++;
      return f.store.create(...args);
    }
  };
  try {
    await assert.rejects(
      run({ ...f.options, durable: { ...f.options.durable, store: incompatible } }),
      (e) => e.code === 'SESSION_CONTRACT_UNSUPPORTED'
    );
    assert.equal(creates, 0);
    assert.equal(f.calls(), 0);
  } finally {
    f.store.close();
    await rm(f.directory, { recursive: true, force: true });
  }
});

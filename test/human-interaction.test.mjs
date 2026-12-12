import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openSession } from '../src/session.mjs';
import { run } from '../src/runtime.mjs';
import { INTERACTION_PROFILE, INTERACTION_BINDING } from '../src/human-interaction.mjs';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'questions',
    version: '1'
  },
  plugins: [],
  adapters: [INTERACTION_BINDING]
};
async function setup(clock) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/interaction-'));
  let store = await openSession({
    directory,
    profile: INTERACTION_PROFILE,
    ...(clock ? { clock } : {})
  });
  return {
    directory,
    get store() {
      return store;
    },
    async reopen() {
      store.close();
      store = await openSession({
        directory,
        profile: INTERACTION_PROFILE,
        ...(clock ? { clock } : {})
      });
      return store;
    },
    async close() {
      store.close();
      await rm(directory, { recursive: true, force: true });
    }
  };
}
const question = (n) => ({
  kind: 'calls',
  calls: [
    {
      id: 'ask-' + n,
      name: 'ask_response',
      arguments: { question: 'Synthetic clarification ' + n + '?' }
    }
  ]
});
function options(f, gateway, runId, maxQuestions = 3) {
  return {
    question: 'Clarify the synthetic task without gaining authority.',
    gateway,
    ordinaryResponse: true,
    interaction: { schemaVersion: INTERACTION_PROFILE, maxQuestions },
    requireReport: false,
    outputRoot: join(f.directory, 'runs'),
    limits: { maxRounds: 8, maxTools: 8, timeoutMs: 30000 },
    durable: { store: f.store, bindings, grantId: 'original-grant', ...(runId ? { runId } : {}) }
  };
}
const receipt = (out, n, text = 'answer ' + n) => ({
  runId: out.runId,
  questionId: out.questionId,
  responseId: 'response-' + n,
  text
});
test('sequential questions retain original Run, ordered original pairs and cold history', async () => {
  // This tests response identity and persistence, not timeout behavior. Keep
  // the Session clock steady so runner stalls cannot expire its writer lease.
  const sessionTime = Date.now();
  const f = await setup(() => sessionTime);
  let count = 0;
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      count++;
      const replies = messages.filter(
        (m) => m.role === 'tool' && m.result.value?.kind === INTERACTION_PROFILE
      );
      if (replies.length < 3) return question(replies.length + 1);
      assert.deepEqual(
        replies.map((m) => m.result.value.text),
        ['answer 1', 'answer 2', 'answer 3']
      );
      return { kind: 'final', text: 'clarified' };
    }
  };
  try {
    let out = await run(options(f, gateway));
    const runId = out.runId,
      original = f.store.inspect(runId).definition;
    for (let n = 1; n <= 3; n++) {
      assert.equal(out.status, 'awaiting-response', out.code);
      assert.equal(f.store.inspect(runId).owner, null);
      const response = receipt(out, n);
      const accepted = f.store.receiveResponse(response);
      assert.deepEqual(f.store.receiveResponse(response), accepted);
      await f.reopen();
      out = await run(options(f, gateway, runId));
    }
    assert.equal(out.status, 'completed', out.code);
    assert.equal(count, 4);
    assert.deepEqual(f.store.inspect(runId).definition, original);
    assert.deepEqual(f.store.inspect(runId).rootUsage, { model: 4, tool: 3 });
    assert.equal(f.store.responseHistory(runId).filter((f) => f.state === 'adopted').length, 3);
    const cold = await openSession({ directory: f.directory, readOnly: true });
    try {
      assert.equal(cold.schemaVersion, 6);
      assert.equal(cold.responseHistory(runId).length, 3);
    } finally {
      cold.close();
    }
    await run(options(f, gateway, runId));
    assert.equal(count, 4);
  } finally {
    await f.close();
  }
});
test('received is not adopted; waiting is free and conflicts cannot retarget another question', async () => {
  const f = await setup();
  try {
    const gateway = {
      mode: 'fixture',
      async next() {
        return question(1);
      }
    };
    const out = await run(options(f, gateway));
    const before = f.store.inspect(out.runId).rootUsage;
    const again = await run(
      options(
        f,
        {
          mode: 'fixture',
          next() {
            throw Error('not dispatched');
          }
        },
        out.runId
      )
    );
    assert.equal(again.status, 'awaiting-response');
    assert.deepEqual(f.store.inspect(out.runId).rootUsage, before);
    f.store.receiveResponse(receipt(out, 1));
    assert.equal(f.store.responseHistory(out.runId)[0].state, 'received-not-adopted');
    assert.throws(
      () => f.store.receiveResponse(receipt(out, 1, 'changed')),
      /RESPONSE_ID_CONFLICT/
    );
    assert.throws(
      () => f.store.receiveResponse({ ...receipt(out, 1), questionId: 'other' }),
      /RESPONSE_ID_CONFLICT/
    );
    assert.equal(f.store.responseHistory(out.runId)[0].adoption, null);
  } finally {
    await f.close();
  }
});
test('configured question limit preserves original debits and does not mint a fourth fact', async () => {
  const f = await setup();
  try {
    let n = 0;
    const gateway = {
      mode: 'fixture',
      async next() {
        return question(++n);
      }
    };
    let out = await run(options(f, gateway, undefined, 1));
    f.store.receiveResponse(receipt(out, 1));
    out = await run(options(f, gateway, out.runId, 1));
    assert.equal(out.status, 'failed');
    assert.equal(out.code, 'QUESTION_LIMIT');
    assert.equal(f.store.responseHistory(out.runId).length, 1);
    assert.deepEqual(f.store.inspect(out.runId).rootUsage, { model: 2, tool: 1 });
  } finally {
    await f.close();
  }
});
test('cancelled and expired request never adopts, but exact received retry remains a receipt', async () => {
  for (const mode of ['cancel', 'expiry']) {
    let now = Date.now();
    const f = await setup(() => now);
    try {
      const out = await run(
        options(f, {
          mode: 'fixture',
          async next() {
            return question(1);
          }
        })
      );
      const saved = f.store.receiveResponse(receipt(out, 1));
      if (mode === 'cancel') f.store.cancel(out.runId);
      else now = out.deadlineAt + 1;
      assert.deepEqual(f.store.receiveResponse(receipt(out, 1)), saved);
      const later = await run(
        options(
          f,
          {
            mode: 'fixture',
            next() {
              throw Error('not dispatched');
            }
          },
          out.runId
        )
      );
      assert.notEqual(later.status, 'completed');
      assert.equal(f.store.responseHistory(out.runId)[0].adoption, null);
      assert.deepEqual(f.store.inspect(out.runId).rootUsage, { model: 1, tool: 1 });
    } finally {
      await f.close();
    }
  }
});
test('legacy profile rejects new schema without mutating it', async () => {
  const f = await setup();
  try {
    await run(
      options(f, {
        mode: 'fixture',
        async next() {
          return question(1);
        }
      })
    );
    await assert.rejects(
      openSession({ directory: f.directory, profile: 'ordinary-response@1', readOnly: true }),
      /UNSUPPORTED_SESSION_SCHEMA/
    );
    assert.equal(f.store.schemaVersion, 6);
  } finally {
    await f.close();
  }
});
test('new reply IDs cannot reuse another original question receipt', async () => {
  const f = await setup();
  try {
    let n = 0;
    const gateway = {
      mode: 'fixture',
      async next() {
        return question(++n);
      }
    };
    const first = await run(options(f, gateway));
    const oldReceipt = receipt(first, 1);
    f.store.receiveResponse(oldReceipt);
    const second = await run(options(f, gateway, first.runId));
    assert.equal(second.status, 'awaiting-response');
    assert.throws(
      () => f.store.receiveResponse({ ...receipt(second, 2), responseId: oldReceipt.responseId }),
      /RESPONSE_ID_CONFLICT/
    );
    assert.deepEqual(f.store.receiveResponse(oldReceipt).text, 'answer 1');
    assert.equal(f.store.responseHistory(first.runId)[1].receipt, null);
  } finally {
    await f.close();
  }
});
test('original writer fence and stale checkpoint still own second answer adoption', async () => {
  const f = await setup();
  try {
    let n = 0;
    const gateway = {
      mode: 'fixture',
      async next() {
        return question(++n);
      }
    };
    const first = await run(options(f, gateway));
    f.store.receiveResponse(receipt(first, 1));
    const second = await run(options(f, gateway, first.runId));
    f.store.receiveResponse(receipt(second, 2));
    const a = f.store.claim(first.runId, 'owner-a'),
      snapshot = a.read().snapshot;
    assert.throws(() => f.store.claim(first.runId, 'owner-b'), /LEASE_BUSY/);
    a.adoptResponse(snapshot);
    assert.throws(() => a.adoptResponse(snapshot), /STALE_RESPONSE_CHECKPOINT/);
    a.release();
    const b = f.store.claim(first.runId, 'owner-b');
    try {
      assert.throws(() => a.adoptResponse(snapshot), /STALE_WRITER/);
      assert.equal(b.read().snapshot.phase, 'result-committed');
      assert.equal(f.store.responseHistory(first.runId).filter((x) => x.adoption).length, 2);
    } finally {
      b.release();
    }
  } finally {
    await f.close();
  }
});

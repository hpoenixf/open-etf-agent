import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { run } from '../src/composition/runtime.mts';
import { openSession } from '../src/session/owner.mts';
import { sourceCheckBinding, createSpecialistChildBinding } from '../src/child/specialist.mts';
for (const reverse of [false, true])
  for (const repeat of [false, true])
    for (const malformed of [false, true])
      test(`Child original owner rejects entire mixed group atomically reverse=${reverse} repeat=${repeat} malformed=${malformed}`, async () => {
        await mkdir('test-output', { recursive: true });
        const dir = await mkdtemp(resolve('test-output/child-group-'));
        const store = await openSession({ directory: dir });
        let token,
          mainCalls = 0,
          childCalls = 0;
        const question = 'Original bounded question.',
          documents = ['atlas-a', 'atlas-b'];
        const binding = createSpecialistChildBinding({
          store,
          parentClaim: () => token,
          outputRoot: join(dir, 'runs'),
          question,
          documents,
          gatewayFactory: () => ({
            mode: 'fixture',
            async next() {
              childCalls++;
              return { kind: 'final', text: 'No source needed.' };
            }
          })
        });
        const bindings = {
          gateway: {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture',
            model: 'group-tests',
            version: '1'
          },
          plugins: [],
          adapters: [sourceCheckBinding({ question, documents })]
        };
        const options = {
          question,
          gateway: {
            mode: 'fixture',
            async next({ messages }) {
              mainCalls++;
              if (mainCalls === 1 || (repeat && mainCalls === 2)) {
                let calls = [
                  {
                    id: 'read-' + mainCalls,
                    name: 'read_page',
                    arguments: { documentId: 'atlas-a', page: 1 }
                  },
                  {
                    id: 'child-' + mainCalls,
                    name: 'source_check',
                    arguments: malformed ? {} : { question: 'Check sources.' }
                  }
                ];
                if (reverse) calls.reverse();
                return { kind: 'calls', calls };
              }
              const results = messages.filter((m) => m.role === 'tool');
              assert.equal(results.length, 2);
              assert.ok(
                results.every(
                  (m) => m.result.dispatched === false && m.result.status === 'rejected'
                )
              );
              return { kind: 'final', text: 'Bounded response without those operations.' };
            }
          },
          extensions: [binding],
          outputRoot: join(dir, 'runs'),
          allowedTools: ['source_check', 'read_page'],
          allowedDocuments: documents,
          limits: { maxRounds: 5, maxTools: 6, timeoutMs: 30000 },
          durable: { store, grantId: 'group', bindings, onClaim: (t) => (token = t) }
        };
        try {
          const out = await run(options);
          assert.equal(out.status, repeat ? 'failed' : 'completed', out.code);
          assert.equal(out.code, repeat ? 'CORRECTION_LIMIT' : null);
          assert.equal(out.rootUsage.tool, 0);
          assert.equal(childCalls, 0);
          const saved = store.inspect(out.runId);
          assert.equal(saved.snapshot.corrections, 1);
          assert.equal(
            saved.snapshot.messages.filter((m) => m.role === 'tool').length,
            repeat ? 4 : 2
          );
          const before = mainCalls;
          const again = await run({
            ...options,
            durable: { ...options.durable, runId: out.runId }
          });
          assert.equal(again.status, out.status);
          assert.equal(mainCalls, before);
        } finally {
          store.close();
          await rm(dir, { recursive: true, force: true });
        }
      });
test('mixed rejection then real serial Child uses original root budget and cold handoff', async () => {
  await mkdir('test-output', { recursive: true });
  const dir = await mkdtemp(resolve('test-output/child-repair-'));
  let store = await openSession({ directory: dir });
  let token,
    mainCalls = 0,
    childCalls = 0;
  const question = 'Check original sources.',
    documents = ['atlas-a', 'atlas-b'];
  const makeBinding = () =>
    createSpecialistChildBinding({
      store,
      parentClaim: () => token,
      parentRunId: token?.runId,
      outputRoot: join(dir, 'runs'),
      question,
      documents,
      gatewayFactory: () => ({
        mode: 'fixture',
        async next({ messages }) {
          childCalls++;
          return messages.some((m) => m.role === 'tool')
            ? { kind: 'final', text: 'Original source read.' }
            : {
                kind: 'calls',
                calls: [
                  {
                    id: 'child-read',
                    name: 'read_page',
                    arguments: { documentId: 'atlas-a', page: 1 }
                  }
                ]
              };
        }
      })
    });
  const bindings = {
    gateway: {
      mode: 'fixture',
      provider: 'synthetic',
      protocol: 'fixture',
      model: 'child-repair',
      version: '1'
    },
    plugins: [],
    adapters: [sourceCheckBinding({ question, documents })]
  };
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      mainCalls++;
      if (mainCalls === 1)
        return {
          kind: 'calls',
          calls: [
            { id: 'r', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } },
            { id: 'c', name: 'source_check', arguments: { question: 'Read the source.' } }
          ]
        };
      if (mainCalls === 2)
        return {
          kind: 'calls',
          calls: [
            { id: 'serial', name: 'source_check', arguments: { question: 'Read the source.' } }
          ]
        };
      assert.ok(messages.find((m) => m.callId === 'serial').result.value.sources.length);
      return { kind: 'final', text: 'Completed serial check.' };
    }
  };
  const opts = {
    question,
    gateway,
    extensions: [makeBinding()],
    outputRoot: join(dir, 'runs'),
    allowedTools: ['read_page', 'source_check'],
    allowedDocuments: documents,
    limits: { maxRounds: 6, maxTools: 6, timeoutMs: 30000 },
    durable: {
      store,
      grantId: 'group-repair',
      bindings,
      onClaim: (t) => (token = t),
      rootLimits: { model: 10, tool: 10 }
    }
  };
  try {
    const out = await run(opts);
    assert.equal(out.status, 'completed', out.code);
    assert.equal(mainCalls, 3);
    assert.equal(childCalls, 2);
    assert.deepEqual(out.rootUsage, { model: 5, tool: 2 });
    store.close();
    store = await openSession({ directory: dir });
    const cold = await run({
      ...opts,
      extensions: [makeBinding()],
      durable: { ...opts.durable, store, runId: out.runId }
    });
    assert.equal(cold.status, 'completed');
    assert.equal(childCalls, 2);
    assert.equal(mainCalls, 3);
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

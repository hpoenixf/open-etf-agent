import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { projectContext } from '../src/runtime/context.mts';
import { sha256 } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
const group = (id, text) => {
  const value = {
    sourceId: id,
    documentId: id,
    name: id,
    version: '1',
    page: 1,
    text,
    sha256: sha256(text),
    mediaType: 'text/plain; charset=utf-8',
    resultRef: 'result:sha256:' + sha256(id)
  };
  return [
    {
      role: 'assistant',
      calls: [{ id, name: 'read_result', arguments: { resultRef: value.resultRef } }]
    },
    {
      role: 'tool',
      callId: id,
      result: { callId: id, status: 'succeeded', dispatched: true, value }
    }
  ];
};
const messages = () => [
  { role: 'user', content: 'Preserve question' },
  ...group('old', 'x'.repeat(3000)),
  ...group('recent', 'y'.repeat(2000)),
  ...group('latest', 'z'.repeat(2000))
];
const lookup = (ms) => async (id) => {
  const v = ms.find((m) => m.result?.value.sourceId === id)?.result.value;
  if (!v) return null;
  const { text, ...ref } = v;
  return ref;
};
test('soft working set retires exact old read only, preserving newest two groups and originals', async () => {
  const ms = messages(),
    before = structuredClone(ms);
  let fact;
  const out = await projectContext({
    messages: ms,
    maxBytes: 50000,
    lookupSource: lookup(ms),
    olderReadBytes: 100,
    onFit: (v) => {
      fact = v;
    }
  });
  assert.equal(out[2].result.value.kind, 'stored-source-ref');
  assert.deepEqual(out.slice(3), ms.slice(3));
  assert.deepEqual(ms, before);
  assert.equal(fact.softProjectedResults, 1);
  assert.ok(fact.afterBytes < fact.beforeBytes);
  assert.ok(!JSON.stringify(fact).includes('Preserve'));
});
test('unreachable soft target is advisory; failed and opaque results remain unchanged', async () => {
  const ms = messages();
  ms[2].result.status = 'failed';
  ms[2].result.value = '{"large":12345678901234567890}';
  const out = await projectContext({
    messages: ms,
    maxBytes: 50000,
    lookupSource: async () => null,
    olderReadBytes: 1
  });
  assert.deepEqual(out, ms);
});
test('soft projection never enlarges an already fitting view', async () => {
  const ms = messages();
  ms[2].result.value.text = 'x';
  ms[2].result.value.sha256 = sha256('x');
  assert.deepEqual(
    await projectContext({
      messages: ms,
      maxBytes: 50000,
      lookupSource: lookup(ms),
      olderReadBytes: 1
    }),
    ms
  );
});
test('Gateway-only hard envelope fails before reservation, with no new tools or dispatch', async () => {
  await mkdir('test-output', { recursive: true });
  let calls = 0;
  const out = await run({
    question: 'original',
    outputRoot: await mkdtemp(resolve('test-output/fit-v034-')),
    allowedTools: ['read_page'],
    gateway: {
      inputBudget: {
        maxBytes: 1,
        measure: ({ messages, tools }) => Buffer.byteLength(JSON.stringify({ messages, tools }))
      },
      next() {
        calls++;
        throw Error('must not dispatch');
      }
    }
  });
  assert.equal(out.code, 'CONTEXT_CAPACITY_EXCEEDED');
  assert.equal(out.rootUsage.model, 0);
  assert.equal(out.rounds, 0);
  assert.equal(calls, 0);
});

import { createToolHost } from '../src/tools/host.mts';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchTask,
  validateResearchConfig,
  updateResearchProject
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
async function project(configExtra = {}) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/fit-project-'));
  const config = {
    schemaVersion: 'research-project@1',
    gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'context-fit' },
    capabilities: ['report'],
    ...configExtra
  };
  const p = await createResearchProject({ directory: root, config });
  const file = join(root, 'source.txt');
  await writeFile(file, 'Synthetic source '.repeat(250));
  const source = await importProjectSources({ projectDir: root, files: [file] });
  return { root, p, source, config };
}
test('soft policy freezes per task; legacy config and current project updates do not rewrite it', async () => {
  const f = await project({ contextWorkingSetBytes: 256 });
  for (const v of [0, -1, 1048577, 1.5, '2', null])
    assert.throws(() => validateResearchConfig({ ...f.config, contextWorkingSetBytes: v }));
  const args = {
    projectDir: f.root,
    question: 'synthetic',
    sourceManifestSha256: f.source.manifestSha256
  };
  await submitResearchTask({ ...args, runId: 'first' });
  const before = await readFile(join(f.root, 'tasks/first.json'));
  await updateResearchProject({
    projectDir: f.root,
    config: { ...f.config, contextWorkingSetBytes: 512 },
    expectedConfigSha256: f.p.configSha256
  });
  await submitResearchTask({ ...args, runId: 'next' });
  assert.deepEqual(await readFile(join(f.root, 'tasks/first.json')), before);
  assert.equal(
    (await inspectResearchTask({ ...args, runId: 'first' })).run.definition.config
      .contextWorkingSetBytes,
    256
  );
  assert.equal(
    (await inspectResearchTask({ ...args, runId: 'next' })).run.definition.config
      .contextWorkingSetBytes,
    512
  );
  const { contextWorkingSetBytes, ...legacy } = f.config;
  assert.equal(Object.hasOwn(validateResearchConfig(legacy), 'contextWorkingSetBytes'), false);
});
test('recovered working-input rechecks final tools envelope before any reservation', async () => {
  const f = await project();
  const args = {
    projectDir: f.root,
    runId: 'resume',
    question: 'synthetic',
    sourceManifestSha256: f.source.manifestSha256
  };
  await submitResearchTask(args);
  const stop = new AbortController();
  let calls = 0;
  await workResearchTask({
    ...args,
    hostSignal: stop.signal,
    gateway: {
      mode: 'fixture',
      next() {
        calls++;
        throw Error('dispatch forbidden');
      }
    },
    onCheckpoint(v) {
      if (v.phase === 'working-input') stop.abort();
    }
  });
  const before = await inspectResearchTask(args);
  assert.equal(before.run.rootUsage.model, 0);
  assert.ok(before.run.snapshot.working);
  const result = await workResearchTask({
    ...args,
    gateway: {
      mode: 'fixture',
      inputBudget: {
        maxBytes: 1,
        measure: ({ messages, tools }) => Buffer.byteLength(JSON.stringify({ messages, tools }))
      },
      next() {
        calls++;
        throw Error('dispatch forbidden');
      }
    }
  });
  assert.equal(result.run.status, 'failed');
  assert.equal(result.run.snapshot.code, 'CONTEXT_CAPACITY_EXCEEDED');
  assert.equal(result.run.rootUsage.model, 0);
  assert.equal(calls, 0);
});
test('original Host proves soft ref and cold reread returns exact bytes', async () => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/fit-host-'));
  const f = await project();
  const options = {
    directory,
    documentCatalog: f.source.catalog,
    confirmDerivedConsumption: async () => false,
    hostProjection: 'host-results@3',
    projectionOwner: { runId: 'main', rootId: 'main' },
    runIdentity: { runId: 'main', rootId: 'main' }
  };
  const host = await createToolHost(options),
    ms = [{ role: 'user', content: 'Preserve source identities' }];
  const call = {
    id: 'acquire',
    name: 'read_page',
    arguments: { documentId: f.source.catalog.documents[0].id, page: 1 }
  };
  const source = await host.execute(call);
  const ref = source.value.resultRef;
  assert.ok(ref);
  for (let i = 0; i < 4; i++) {
    const c = { id: 'read' + i, name: 'read_result', arguments: { resultRef: ref } },
      result = await host.execute(c);
    ms.push({ role: 'assistant', calls: [c] }, { role: 'tool', callId: c.id, result });
  }
  const original = structuredClone(ms);
  const out = await projectContext({
    messages: ms,
    maxBytes: 50000,
    olderReadBytes: 1,
    lookupSource: host.lookupContextSource,
    projectOwnedResult: host.projectOwnedResult
  });
  assert.equal(out[2].result.value.kind, 'stored-source-ref');
  assert.deepEqual(out.slice(5), ms.slice(5));
  assert.deepEqual(ms, original);
  const cold = await createToolHost({ ...options, restore: host.snapshot() });
  await cold.verifyWorkingInput({ messages: out }, ms);
  const reread = await cold.execute({ id: 'cold', ...out[2].result.value.readWith });
  assert.equal(reread.value.text, source.value.text);
});
test('observer sync and async failures cannot change fit; invalid budget measures fail closed', async () => {
  const ms = messages();
  for (const onFit of [
    () => {
      throw Error('observer');
    },
    async () => {
      throw Error('observer');
    }
  ])
    assert.deepEqual(
      await projectContext({ messages: ms, maxBytes: 50000, lookupSource: lookup(ms), onFit }),
      ms
    );
  for (const v of [NaN, -1, 1.5])
    await assert.rejects(
      projectContext({
        messages: ms,
        maxBytes: 50000,
        lookupSource: lookup(ms),
        additionalBudget: { maxBytes: 50000, measure: () => v }
      })
    );
});
test('soft fitting preserves a multi-call protocol group and rejects mismatched or forged source identity', async () => {
  const ms = messages(),
    second = group('old2', 'b'.repeat(3000));
  ms[1].calls.push(second[0].calls[0]);
  ms.splice(3, 0, second[1]);
  const out = await projectContext({
    messages: ms,
    maxBytes: 50000,
    lookupSource: lookup(ms),
    olderReadBytes: 1
  });
  assert.equal(out[1].calls.length, 2);
  assert.equal(out[2].callId, 'old');
  assert.equal(out[3].callId, 'old2');
  assert.equal(out[2].result.value.kind, 'stored-source-ref');
  assert.equal(out[3].result.value.kind, 'stored-source-ref');
  const forged = messages();
  await assert.rejects(
    projectContext({
      messages: forged,
      maxBytes: 50000,
      olderReadBytes: 1,
      lookupSource: async (id) => ({ ...(await lookup(forged)(id)), version: 'different' })
    }),
    /identity/
  );
});
test('encoded-expanding soft reference stays resident despite lower raw byte size', async () => {
  const ms = messages();
  const out = await projectContext({
    messages: ms,
    maxBytes: 50000,
    olderReadBytes: 1,
    lookupSource: lookup(ms),
    additionalBudget: {
      maxBytes: 50000,
      measure: (v) => (JSON.stringify(v).includes('stored-source-ref') ? 40000 : 10000)
    }
  });
  assert.deepEqual(out, ms);
});
test('Gateway-only narrow profile cannot manufacture reread capability for an oversized acquired source', async () => {
  const f = await project();
  let calls = 0;
  const result = await run({
    question: 'Read the source',
    outputRoot: await mkdtemp(resolve('test-output/fit-narrow-')),
    allowedTools: ['read_page'],
    documentCatalog: f.source.catalog,
    gateway: {
      inputBudget: {
        maxBytes: 2000,
        measure: ({ messages, tools }) => Buffer.byteLength(JSON.stringify({ messages, tools }))
      },
      async next({ tools }) {
        calls++;
        assert.deepEqual(
          tools.map((x) => x.name),
          ['read_page']
        );
        return {
          kind: 'calls',
          calls: [
            {
              id: 'read',
              name: 'read_page',
              arguments: { documentId: f.source.catalog.documents[0].id, page: 1 }
            }
          ]
        };
      }
    }
  });
  assert.equal(result.code, 'CONTEXT_CAPACITY_EXCEEDED');
  assert.equal(calls, 1);
  assert.equal(result.rootUsage.model, 1);
  assert.equal(result.toolsDispatched, 1);
});
import { readTimeline } from '../src/runtime/observe.mts';
test('existing timeline consumes numeric fitting observations without exposing injected payload', async () => {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/fit-observe-'));
  await writeFile(
    join(root, 'run.jsonl'),
    JSON.stringify({
      type: 'context_fit',
      beforeBytes: 1000,
      afterBytes: 500,
      softProjectedResults: 1,
      content: 'private text',
      apiKey: 'synthetic',
      bad: Infinity
    }) + '\n'
  );
  assert.deepEqual((await readTimeline(root)).entries, [
    { type: 'context_fit', beforeBytes: 1000, afterBytes: 500, softProjectedResults: 1 }
  ]);
});
test('Gateway-only preflight does not impose an unconfigured raw one-MiB envelope', async () => {
  await mkdir('test-output', { recursive: true });
  let calls = 0;
  const extension = {
    name: 'read_bulk',
    description: 'Synthetic bounded opaque result',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    validate: () => {},
    execute: async () => ({ text: 'x'.repeat(60000) })
  };
  const result = await run({
    question: 'Read bounded synthetic results',
    outputRoot: await mkdtemp(resolve('test-output/fit-no-raw-')),
    allowedTools: ['read_bulk'],
    extensions: [extension],
    limits: { maxRounds: 20, maxTools: 20, timeoutMs: 30000 },
    gateway: {
      inputBudget: { maxBytes: 100, measure: () => 50 },
      next({ messages }) {
        calls++;
        if (calls <= 18)
          return {
            kind: 'calls',
            calls: [{ id: 'bulk' + calls, name: 'read_bulk', arguments: {} }]
          };
        assert.ok(Buffer.byteLength(JSON.stringify(messages)) > 1048576);
        return { kind: 'final', text: 'Synthetic final' };
      }
    }
  });
  assert.equal(result.status, 'completed', result.code);
  assert.equal(calls, 19);
  assert.equal(result.rootUsage.model, 19);
});
test('project soft policy reaches actual Gateway input while originals and final report remain readable', async () => {
  const f = await project({ contextWorkingSetBytes: 1 });
  const args = {
    projectDir: f.root,
    runId: 'soft-live-fixture',
    question: 'Read synthetic evidence and save its bounded finding.',
    sourceManifestSha256: f.source.manifestSha256
  };
  await submitResearchTask(args);
  let step = 0,
    ref,
    sourceId,
    saw = false;
  const result = await workResearchTask({
    ...args,
    gateway: {
      mode: 'fixture',
      next({ messages }) {
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (values.length) {
          ref = values[0].resultRef;
          sourceId = values[0].sourceId;
        }
        const n = step++;
        if (n === 0)
          return {
            kind: 'calls',
            calls: [
              {
                id: 'source',
                name: 'read_page',
                arguments: { documentId: f.source.catalog.documents[0].id, page: 1 }
              }
            ]
          };
        if (n <= 3)
          return {
            kind: 'calls',
            calls: [{ id: 'again' + n, name: 'read_result', arguments: { resultRef: ref } }]
          };
        if (n === 4) {
          saw = values.some((v) => v.kind === 'stored-source-ref');
          assert.equal(saw, true);
          return {
            kind: 'calls',
            calls: [
              {
                id: 'save',
                name: 'save_report',
                arguments: { text: 'Synthetic evidence was read [1].', sourceIds: [sourceId] }
              }
            ]
          };
        }
        return { kind: 'final', text: 'Saved synthetic report' };
      }
    }
  });
  assert.equal(result.run.status, 'completed', result.run.snapshot.code);
  assert.equal(saw, true);
  const cold = await inspectResearchTask(args);
  assert.equal(
    cold.run.snapshot.messages.find((m) => m.callId === 'again1').result.value.text,
    'Synthetic source '.repeat(250)
  );
});

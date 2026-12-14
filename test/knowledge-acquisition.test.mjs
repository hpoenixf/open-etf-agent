import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, unlink, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { importProjectSources, loadProjectSources } from '../src/research-project/sources.mts';
import {
  acquireKnowledgeVectors,
  inspectKnowledgeAcquisition
} from '../src/knowledge/acquisition.mts';
import { createKnowledgeIndex, queryKnowledge } from '../src/knowledge/index.mts';
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/acquisition-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'notice.md');
  await writeFile(file, 'Cash reserves available.');
  const projectDir = join(root, 'project');
  const { manifestSha256 } = await importProjectSources({ projectDir, files: [file] });
  return {
    projectDir,
    manifestSha256,
    acquisitionId: 'selected-batch',
    provider: { id: 'synthetic', model: 'synthetic-test-only', revision: '1' },
    dimensions: 2,
    queries: ['liquidity'],
    approveSelectedText: true
  };
}
test('acquisition feeds existing hybrid and cold readback, without provider replay', async (t) => {
  const a = await setup(t);
  let calls = 0;
  const embed = async (r) => {
    calls++;
    assert.deepEqual(r.texts, ['Cash reserves available.', 'liquidity']);
    return [
      [1, 0],
      [1, 0]
    ];
  };
  const result = await acquireKnowledgeVectors({ ...a, embed });
  const { catalog } = await loadProjectSources(a);
  const i = createKnowledgeIndex({
    catalog,
    allowedDocuments: catalog.documents.map((d) => d.id),
    config: { algorithm: 'hybrid' },
    vectorEvidence: result.vectorEvidence
  });
  assert.equal(
    queryKnowledge(i, { query: 'liquidity' }).sources[0].text,
    'Cash reserves available.'
  );
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'succeeded');
  const cold = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {inspectKnowledgeAcquisition} from './src/knowledge/acquisition.mts'; console.log((await inspectKnowledgeAcquisition(${JSON.stringify(a)})).status)`
    ],
    { encoding: 'utf8' }
  );
  assert.equal(cold.status, 0, cold.stderr);
  assert.equal(cold.stdout.trim(), 'succeeded');
  await assert.rejects(acquireKnowledgeVectors({ ...a, embed }), { code: 'EEXIST' });
  assert.equal(calls, 1);
});
test('lost response remains unknown and never redispatches', async (t) => {
  const a = await setup(t);
  let calls = 0;
  const embed = async () => {
    calls++;
    throw Error('lost');
  };
  await assert.rejects(acquireKnowledgeVectors({ ...a, embed }), {
    code: 'EMBEDDING_ACQUISITION_INCOMPLETE'
  });
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'unknown');
  await assert.rejects(acquireKnowledgeVectors({ ...a, embed }), { code: 'EEXIST' });
  assert.equal(calls, 1);
});
test('invalid response is observed failure, not semantic success', async (t) => {
  const a = await setup(t);
  await assert.rejects(
    acquireKnowledgeVectors({
      ...a,
      embed: async () => [
        [0, 0],
        [NaN, 1]
      ]
    })
  );
  const r = await inspectKnowledgeAcquisition(a);
  assert.equal(r.status, 'failed');
  assert.equal(r.responseObserved, true);
});
test('bad admission and prior cancellation do not call adapter', async (t) => {
  const a = await setup(t);
  let calls = 0;
  const embed = async () => {
    calls++;
  };
  for (const change of [
    { queries: [''] },
    { queries: ['x', 'x'] },
    { dimensions: 2048 },
    { approveSelectedText: false }
  ])
    await assert.rejects(acquireKnowledgeVectors({ ...a, ...change, embed }));
  await assert.rejects(acquireKnowledgeVectors({ ...a, embed, signal: AbortSignal.abort() }));
  assert.equal(calls, 0);
});
test('same-id concurrency invokes once and in-flight cancellation is unknown', async (t) => {
  const a = await setup(t);
  const controller = new AbortController();
  let calls = 0;
  const embed = async () => {
    calls++;
    controller.abort();
    throw Error('cancelled');
  };
  const out = await Promise.allSettled([
    acquireKnowledgeVectors({ ...a, embed, signal: controller.signal }),
    acquireKnowledgeVectors({ ...a, embed, signal: controller.signal })
  ]);
  assert.equal(out.filter((r) => r.status === 'rejected').length, 2);
  assert.equal(calls, 1);
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'unknown');
});

test('missing terminal remains unknown; corrupt evidence cannot be read as success', async (t) => {
  const a = await setup(t);
  await acquireKnowledgeVectors({
    ...a,
    embed: async () => [
      [1, 0],
      [1, 0]
    ]
  });
  const directory = join(a.projectDir, 'knowledge-acquisitions', a.acquisitionId);
  const evidence = JSON.parse(await readFile(join(directory, 'evidence.json'), 'utf8'));
  evidence.pages[0].vector = [0, 1];
  await writeFile(join(directory, 'evidence.json'), JSON.stringify(evidence));
  await assert.rejects(inspectKnowledgeAcquisition(a), { code: 'EMBEDDING_RECORD_CHANGED' });
  await unlink(join(directory, 'terminal.json'));
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'unknown');
  let calls = 0;
  await assert.rejects(
    acquireKnowledgeVectors({
      ...a,
      embed: async () => {
        calls++;
      }
    }),
    { code: 'EEXIST' }
  );
  assert.equal(calls, 0);
});
test('provider object key order cannot break successful cold readback', async (t) => {
  const a = await setup(t);
  a.provider = { model: 'synthetic-test-only', revision: '1', id: 'synthetic' };
  await acquireKnowledgeVectors({
    ...a,
    embed: async () => [
      [1, 0],
      [1, 0]
    ]
  });
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'succeeded');
});
test('noncooperative timeout settles local wait as unknown and late output cannot publish evidence', async (t) => {
  const a = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const entered = Promise.withResolvers();
  const outcome = assert.rejects(
    acquireKnowledgeVectors({
      ...a,
      timeoutMs: 20,
      embed: () => {
        entered.resolve();
        return pending.promise;
      }
    }),
    { code: 'EMBEDDING_ACQUISITION_INCOMPLETE' }
  );
  // The unknown outcome requires an adapter invocation. Never let filesystem
  // time for the durable attempt determine which side of that boundary we test.
  await Promise.race([
    entered.promise,
    outcome.then(() => assert.fail('acquisition ended before adapter invocation'))
  ]);
  t.mock.timers.tick(20);
  await outcome;
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'unknown');
  pending.resolve([
    [1, 0],
    [1, 0]
  ]);
  await new Promise((r) => setImmediate(r));
  assert.equal((await inspectKnowledgeAcquisition(a)).status, 'unknown');
  await assert.rejects(
    readFile(join(a.projectDir, 'knowledge-acquisitions', a.acquisitionId, 'evidence.json')),
    { code: 'ENOENT' }
  );
});
test('successful terminal requires its original attempt record and invocation accounting', async (t) => {
  const a = await setup(t);
  await acquireKnowledgeVectors({
    ...a,
    embed: async () => [
      [1, 0],
      [1, 0]
    ]
  });
  const dir = join(a.projectDir, 'knowledge-acquisitions', a.acquisitionId);
  const terminal = JSON.parse(await readFile(join(dir, 'terminal.json'), 'utf8'));
  await writeFile(
    join(dir, 'terminal.json'),
    JSON.stringify({ ...terminal, adapterInvocations: 0 })
  );
  await assert.rejects(inspectKnowledgeAcquisition(a), { code: 'EMBEDDING_RECORD_CHANGED' });
  await writeFile(join(dir, 'terminal.json'), JSON.stringify(terminal));
  await unlink(join(dir, 'attempt.json'));
  await assert.rejects(inspectKnowledgeAcquisition(a), { code: 'ENOENT' });
});

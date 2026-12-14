import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  acquireKnowledgeVectors,
  inspectKnowledgeAcquisition
} from '../src/knowledge/acquisition.mts';
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/query-reuse-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'text.md');
  await writeFile(path, 'Cash reserves.');
  const projectDir = join(root, 'project'),
    { manifestSha256 } = await importProjectSources({ projectDir, files: [path] });
  const events = [];
  const backend = {
    identity: { model: 'synthetic', manifestSha256: 'a'.repeat(64) },
    maxTokens: 8,
    tokenize: async (r) => {
      events.push(r.kind);
      return { tokenIds: [1], truncated: false };
    },
    encodeDocument: async (r) => ({
      vector: [1, 0],
      truncated: false,
      tokenIdsSha256: r.tokenIdsSha256
    }),
    encodeQuery: async (r) => ({
      vector: [0, 1],
      truncated: false,
      tokenIdsSha256: r.tokenIdsSha256
    })
  };
  const config = {
    projectDir,
    manifestSha256,
    provider: { id: 'synthetic', model: 'test', revision: '1' },
    dimensions: 2,
    queries: ['cash'],
    backend,
    approveSelectedText: true
  };
  const original = await acquireKnowledgeVectors({ ...config, acquisitionId: 'base' });
  events.length = 0;
  return { config, events, original };
}
test('query-only fork reuses exact admitted pages and records only query encoding', async (t) => {
  const { config, events, original } = await setup(t);
  const result = await acquireKnowledgeVectors({
    ...config,
    acquisitionId: 'fork',
    reuseAcquisitionId: 'base',
    queries: ['liquidity']
  });
  assert.deepEqual(events, ['query']);
  assert.deepEqual(result.vectorEvidence.pages, original.vectorEvidence.pages);
  const dir = join(config.projectDir, 'knowledge-acquisitions', 'fork'),
    plan = JSON.parse(await readFile(join(dir, 'plan.json'))),
    receipt = JSON.parse(await readFile(join(dir, 'encoding.json')));
  assert.equal(plan.schemaVersion, 'knowledge-acquisition-plan@3');
  assert.equal(plan.reuse.acquisitionId, 'base');
  assert.deepEqual(
    receipt.results.map((r) => r.kind),
    ['query']
  );
  assert.equal(
    (await inspectKnowledgeAcquisition({ ...config, acquisitionId: 'fork' })).status,
    'succeeded'
  );
  await assert.rejects(
    acquireKnowledgeVectors({ ...config, acquisitionId: 'fork', reuseAcquisitionId: 'base' }),
    { code: 'EEXIST' }
  );
  assert.deepEqual(events, ['query']);
});
test('query-only reuse rejects mismatched model/provider/dimensions and chains before dispatch', async (t) => {
  const { config, events } = await setup(t);
  for (const change of [
    { provider: { ...config.provider, revision: '2' } },
    { dimensions: 3 },
    {
      backend: {
        ...config.backend,
        identity: { ...config.backend.identity, manifestSha256: 'b'.repeat(64) }
      }
    },
    { backend: { ...config.backend, identity: undefined } }
  ])
    await assert.rejects(
      acquireKnowledgeVectors({
        ...config,
        ...change,
        acquisitionId: 'invalid',
        reuseAcquisitionId: 'base'
      }),
      { code: 'EMBEDDING_REUSE_MISMATCH' }
    );
  assert.deepEqual(events, []);
  await acquireKnowledgeVectors({ ...config, acquisitionId: 'fork', reuseAcquisitionId: 'base' });
  events.length = 0;
  await assert.rejects(
    acquireKnowledgeVectors({ ...config, acquisitionId: 'chain', reuseAcquisitionId: 'fork' }),
    { code: 'EMBEDDING_REUSE_MISMATCH' }
  );
  assert.deepEqual(events, []);
});
test('missing parent receipt prevents fork recovery without replay', async (t) => {
  const { config, events } = await setup(t);
  await acquireKnowledgeVectors({ ...config, acquisitionId: 'fork', reuseAcquisitionId: 'base' });
  await rm(join(config.projectDir, 'knowledge-acquisitions', 'base', 'encoding.json'));
  await assert.rejects(inspectKnowledgeAcquisition({ ...config, acquisitionId: 'fork' }), {
    code: 'ENOENT'
  });
  assert.deepEqual(events, ['query']);
});
test('killed query-only commit remains unknown and same ID cannot redispatch', async (t) => {
  const { fork } = await import('node:child_process'),
    { once } = await import('node:events');
  const { config, events } = await setup(t);
  const child = fork(
    new URL('./fixtures/query-reuse-crash.mjs', import.meta.url),
    [config.projectDir, config.manifestSha256],
    { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
  );
  const ended = once(child, 'exit'),
    timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {
    const [message] = await Promise.race([
      once(child, 'message'),
      ended.then(() => {
        throw Error('worker exited before crash point');
      })
    ]);
    assert.equal(message.phase, 'before-terminal');
    child.kill('SIGKILL');
    await ended;
    assert.equal(child.signalCode, 'SIGKILL');
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
  }
  assert.equal(
    (await inspectKnowledgeAcquisition({ ...config, acquisitionId: 'crash-fork' })).status,
    'unknown'
  );
  await assert.rejects(
    acquireKnowledgeVectors({ ...config, acquisitionId: 'crash-fork', reuseAcquisitionId: 'base' }),
    { code: 'EEXIST' }
  );
  assert.deepEqual(events, []);
});
test('source manifest mismatch refuses reuse before encoding', async (t) => {
  const { config, events } = await setup(t);
  const path = join(config.projectDir, 'different.md');
  await writeFile(path, 'Another authorized snapshot.');
  const { manifestSha256 } = await importProjectSources({
    projectDir: config.projectDir,
    files: [path]
  });
  await assert.rejects(
    acquireKnowledgeVectors({
      ...config,
      manifestSha256,
      acquisitionId: 'wrong-source',
      reuseAcquisitionId: 'base'
    }),
    { code: 'EMBEDDING_REUSE_MISMATCH' }
  );
  assert.deepEqual(events, []);
});
test('unknown parent and cancelled query do not authorize replacement or replay', async (t) => {
  const { config, events } = await setup(t);
  await mkdir(join(config.projectDir, 'knowledge-acquisitions', 'unknown'));
  await assert.rejects(
    acquireKnowledgeVectors({ ...config, acquisitionId: 'invalid', reuseAcquisitionId: 'unknown' }),
    { code: 'EMBEDDING_REUSE_MISMATCH' }
  );
  assert.deepEqual(events, []);
  const controller = new AbortController(),
    backend = {
      ...config.backend,
      tokenize: async () => {
        controller.abort();
        return { tokenIds: [1], truncated: false };
      }
    };
  await assert.rejects(
    acquireKnowledgeVectors({
      ...config,
      backend,
      signal: controller.signal,
      acquisitionId: 'cancelled',
      reuseAcquisitionId: 'base'
    }),
    { code: 'EMBEDDING_ACQUISITION_INCOMPLETE' }
  );
  assert.notEqual(
    (await inspectKnowledgeAcquisition({ ...config, acquisitionId: 'cancelled' })).status,
    'succeeded'
  );
  await assert.rejects(
    acquireKnowledgeVectors({ ...config, acquisitionId: 'cancelled', reuseAcquisitionId: 'base' }),
    { code: 'EEXIST' }
  );
  assert.deepEqual(events, []);
});

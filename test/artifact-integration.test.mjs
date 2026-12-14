import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { run } from '../src/composition/runtime.mts';
import { createFixtureGateway } from '../src/providers/fixture.mts';
import { startReader } from '../src/reader/server.mts';
import { readTimeline } from '../src/runtime/observe.mts';
async function root() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/artifact-integration-'));
}
test('6.3 original save_report is the single Artifact owner and HTTP bytes equal legacy report receipt', async () => {
  const r = await run({
    question: 'synthetic T1',
    gateway: createFixtureGateway('T1'),
    outputRoot: await root()
  });
  assert.equal(r.status, 'completed');
  assert.match(r.receipt.artifactId, /^artifact:sha256:/);
  assert.match(r.receipt.revisionId, /^revision:sha256:/);
  const reader = await startReader({ directory: r.directory });
  try {
    const response = await fetch(reader.origin + '/artifacts/' + r.receipt.artifactId);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      await readFile(join(r.directory, 'report.md'))
    );
    const manifest = JSON.parse(await readFile(join(r.directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.receipt.revisionId, r.receipt.revisionId);
  } finally {
    await reader.close();
  }
});
test('6.3 structured CSV generator runs through Host and its actual artifact is attached to the report', async () => {
  let step = 0;
  const gateway = {
    async next({ messages }) {
      step++;
      const call = (name, args) => ({
        kind: 'calls',
        calls: [{ id: 's' + step, name, arguments: args }]
      });
      if (step === 1) return call('read_page', { documentId: 'atlas-a', page: 1 });
      if (step === 2)
        return call('create_csv', {
          rows: [
            ['feature', 'old', 'new'],
            ['format', 'CSV', 'CSV, Markdown'],
            ['formula', '=1+1', 'plain']
          ]
        });
      if (step === 3) {
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        return call('save_report', {
          text: '# Change table',
          sourceIds: [values[0].sourceId],
          attachmentIds: [values[1].artifactId]
        });
      }
      return { kind: 'final', text: 'Saved actual artifacts.' };
    }
  };
  const r = await run({ question: 'create synthetic CSV', gateway, outputRoot: await root() });
  assert.equal(r.status, 'completed');
  assert.equal(r.receipt.attachmentIds.length, 1);
  const reader = await startReader({ directory: r.directory });
  try {
    const csv = await fetch(reader.origin + '/artifacts/' + r.receipt.attachmentIds[0]);
    assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.match(await csv.text(), /"CSV, Markdown"/);
    const revision = await (
      await fetch(reader.origin + '/revisions/' + r.receipt.revisionId)
    ).json();
    assert.deepEqual(revision.attachmentIds, r.receipt.attachmentIds);
  } finally {
    await reader.close();
  }
});
test('6.3 report manifest failure retains typed Artifact effects through Runtime and observe', async () => {
  const outputRoot = await root();
  let step = 0;
  const gateway = {
    async next({ messages }) {
      if (step++ === 0) {
        const [d] = await readdir(outputRoot);
        await writeFile(join(outputRoot, d, 'manifest.json'), 'occupied');
        return {
          kind: 'calls',
          calls: [{ id: 'read', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } }]
        };
      }
      return {
        kind: 'calls',
        calls: [
          {
            id: 'save',
            name: 'save_report',
            arguments: { text: 'actual body', sourceIds: [messages.at(-1).result.value.sourceId] }
          }
        ]
      };
    }
  };
  const r = await run({ question: 'partial effect fixture', gateway, outputRoot });
  assert.equal(r.status, 'failed');
  assert.equal(r.receipt, null);
  const effect = r.partialEffects.find((x) => x.artifactEffects);
  assert.ok(effect?.artifactEffects.some((x) => x.kind === 'revision'));
  const timeline = await readTimeline(r.directory);
  assert.ok(timeline.entries.some((e) => e.artifactEffects?.some((x) => x.kind === 'artifact')));
  assert.equal(await readFile(join(r.directory, 'manifest.json'), 'utf8'), 'occupied');
});
test('6.3 unregistered attachment is refused before saving or fabricating a report receipt', async () => {
  let step = 0;
  const r = await run({
    question: 'unknown attachment',
    outputRoot: await root(),
    gateway: {
      async next({ messages }) {
        if (step++ === 0)
          return {
            kind: 'calls',
            calls: [
              { id: 'read', name: 'read_page', arguments: { documentId: 'atlas-a', page: 1 } }
            ]
          };
        return {
          kind: 'calls',
          calls: [
            {
              id: 'save',
              name: 'save_report',
              arguments: {
                text: 'body',
                sourceIds: [messages.at(-1).result.value.sourceId],
                attachmentIds: ['artifact:sha256:' + '0'.repeat(64)]
              }
            }
          ]
        };
      }
    }
  });
  assert.equal(r.code, 'TOOL_REJECTED');
  assert.equal(r.receipt, null);
  assert.equal(r.toolsDispatched, 1);
});

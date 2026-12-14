import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { run } from '../src/composition/runtime.mts';
import { createFixtureGateway } from '../src/providers/fixture.mts';
import { evaluateRuns } from '../src/evaluation/evaluate.mts';
async function root() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/http-evaluate-'));
}
async function execute(caseId, outputRoot) {
  return {
    caseId,
    ...(await run({
      question: 'Synthetic ' + caseId,
      gateway: createFixtureGateway(caseId),
      outputRoot
    }))
  };
}
test('6.4 actual HTTP evaluation checks all four original cases without another model request', async () => {
  const outputRoot = await root();
  const cases = [];
  for (const id of ['T1', 'T2', 'T3', 'T4']) cases.push(await execute(id, outputRoot));
  const result = await evaluateRuns({ cases });
  assert.equal(result.denominator, 4);
  assert.equal(result.modelCalls, 0);
  assert.equal(result.transport, 'actual-loopback-http');
  assert.deepEqual(
    result.cases.map((c) => c.caseId),
    ['T1', 'T2', 'T3', 'T4']
  );
  assert.ok(
    result.cases.every(
      (c) => c.status === 'passed' && c.reportBytesVerified && c.sourceWindowsVerified === 2
    )
  );
  assert.ok(result.cases.every((c) => c.semanticStatus === 'unreviewed'));
});
test('6.4 selection retains all four rows with not-run rather than shrinking denominator', async () => {
  const result = await evaluateRuns({ cases: [await execute('T4', await root())] });
  assert.equal(result.denominator, 4);
  assert.deepEqual(
    result.cases.map((c) => c.status),
    ['not-run', 'not-run', 'not-run', 'passed']
  );
});
test('6.4 corrupted artifact bytes fail HTTP evaluation, not silently fall back to legacy report', async () => {
  const c = await execute('T1', await root());
  const sha = c.receipt.sha256;
  await writeFile(join(c.directory, 'artifacts/objects', sha + '.md'), 'corrupt');
  const result = await evaluateRuns({ cases: [c] });
  assert.equal(result.cases.find((x) => x.caseId === 'T1').status, 'failed');
  assert.equal(result.denominator, 4);
});
test('6.4 same source text/hash with changed manifest identity cannot pass HTTP evidence checks', async () => {
  const c = await execute('T1', await root());
  const file = join(c.directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.sources[0].page = 2;
  manifest.sources[0].version = 'invented-version';
  await writeFile(file, JSON.stringify(manifest));
  const evaluated = await evaluateRuns({ cases: [c] });
  assert.equal(evaluated.cases[0].status, 'failed');
});
test('6.4 duplicate attachment manifest entries cannot count one artifact as two verified downloads', async () => {
  let step = 0;
  const gateway = {
    async next({ messages }) {
      step++;
      const call = (name, args) => ({
        kind: 'calls',
        calls: [{ id: 'a' + step, name, arguments: args }]
      });
      if (step === 1) return call('read_page', { documentId: 'atlas-a', page: 1 });
      if (step === 2 || step === 3)
        return call('create_csv', { rows: [['label'], ['synthetic-' + step]] });
      if (step === 4) {
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        return call('save_report', {
          text: 'attachment pair',
          sourceIds: [values[0].sourceId],
          attachmentIds: [values[1].artifactId, values[2].artifactId]
        });
      }
      return { kind: 'final', text: 'done' };
    }
  };
  const c = {
    caseId: 'T1',
    ...(await run({ question: 'synthetic attachment identity', gateway, outputRoot: await root() }))
  };
  assert.equal(c.status, 'completed');
  const file = join(c.directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  manifest.artifacts.attachments[1] = manifest.artifacts.attachments[0];
  await writeFile(file, JSON.stringify(manifest));
  const evaluated = await evaluateRuns({ cases: [c] });
  assert.equal(evaluated.cases[0].status, 'failed');
});

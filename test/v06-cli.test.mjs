import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { run } from '../src/composition/runtime.mts';
import { createFixtureGateway } from '../src/providers/fixture.mts';
async function root() {
  await mkdir('test-output', { recursive: true });
  return mkdtemp(resolve('test-output/v06-cli-'));
}
const cli = (path, args) =>
  spawnSync(process.execPath, [path, ...args], {
    encoding: 'utf8',
    timeout: 15000,
    maxBuffer: 2097152
  });
test('6.3 artifact-table CLI dispatches CSV then saves linked actual report', async () => {
  const r = cli('src/cli.mjs', ['--case', 'artifact-table', '--output', await root()]);
  assert.equal(r.status, 0, r.stderr);
  const result = JSON.parse(r.stdout);
  assert.equal(result.status, 'completed');
  assert.equal(result.receipt.attachmentIds.length, 1);
});
test('6.4 separate evaluate command reopens a stored case and preserves four-case denominator', async () => {
  const outputRoot = await root();
  const r = await run({ question: 'T4', gateway: createFixtureGateway('T4'), outputRoot });
  const input = join(outputRoot, 'cases.json');
  await writeFile(input, JSON.stringify({ cases: [{ caseId: 'T4', ...r }] }));
  const child = cli('src/evaluate-cli.mjs', ['--input', input]);
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.equal(result.denominator, 4);
  assert.deepEqual(
    result.cases.map((c) => c.status),
    ['not-run', 'not-run', 'not-run', 'passed']
  );
});
test('6.2 explicit reader command serves existing bytes and exits on owned termination', async () => {
  const r = await run({
    question: 'T1',
    gateway: createFixtureGateway('T1'),
    outputRoot: await root()
  });
  const child = spawn(process.execPath, ['src/reader-cli.mjs', '--run', r.directory], {
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  child.stderr.on('data', (b) => (stderr += b));
  const exit = once(child, 'exit');
  let timer;
  try {
    const line = await new Promise((ok, fail) => {
      let text = '';
      timer = setTimeout(() => fail(new Error('reader startup deadline')), 5000);
      child.stdout.on('data', (b) => {
        text += b;
        if (text.includes('\n')) ok(text.split('\n')[0]);
      });
      child.once('exit', () => {
        if (!text.includes('\n')) fail(new Error('reader exited before ready ' + stderr));
      });
    });
    const ready = JSON.parse(line);
    assert.match(ready.origin, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
    const response = await fetch(ready.origin + '/artifacts/' + r.receipt.artifactId);
    assert.equal(response.status, 200);
    assert.equal((await response.arrayBuffer()).byteLength, r.receipt.bytes);
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null) child.kill('SIGTERM');
    await exit;
  }
});

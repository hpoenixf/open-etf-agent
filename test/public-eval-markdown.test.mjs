import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../src/public-eval-cli.mjs', import.meta.url));
const evaluate = fileURLToPath(new URL('../src/evaluate-cli.mjs', import.meta.url));
const run = (entry, ...args) => execute(process.execPath, [entry, ...args]);

test('compare Markdown preserves comparison coverage, regression exits and the default JSON', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'eval-markdown-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  async function fixture(caseId) {
    const parent = join(root, caseId);
    await run(cli, 'run', '--case', caseId, '--output', parent);
    const [name] = await readdir(parent);
    return join(parent, name);
  }

  const a = await fixture('T1');
  const b = await fixture('T4');
  const baseline = join(a, 'http-evaluation.json');
  const disjoint = join(b, 'http-evaluation.json');
  const compare = (left, right) => run(cli, 'compare', left, right, '--format', 'markdown');
  const output = (await compare(baseline, baseline)).stdout;
  assert.match(output, /Comparable cases: 1\/4/);
  assert.match(output, /^\| Case \| Before \| After \| Change \|$/m);
  assert.match(output, /^\| T1 \| passed \| passed \| unchanged \|$/m);
  assert.equal(output.match(/^\| T[1-4] \|/gm).length, 4);
  assert.ok(!output.includes(root));

  const json = JSON.parse((await run(cli, 'compare', baseline, baseline)).stdout);
  assert.equal(json.comparable, 1);
  assert.equal(json.cases[0].change, 'unchanged');
  const none = (await compare(baseline, disjoint)).stdout;
  assert.match(none, /Comparable cases: 0\/4/);
  assert.match(none, /No cases can be compared/);
  assert.equal(none.match(/not-comparable/g).length, 4);
  assert.equal(JSON.parse((await run(cli, 'compare', baseline, disjoint)).stdout).comparable, 0);

  const fixtureRun = JSON.parse(await readFile(join(a, 'fixture-run.json'), 'utf8'));
  fixtureRun.cases.find((row) => row.caseId === 'T1').receipt.sha256 = '0'.repeat(64);
  const badReceipt = join(root, 'bad-receipt.json');
  const failed = join(root, 'failed-evaluation.json');
  await writeFile(badReceipt, JSON.stringify(fixtureRun));
  let result;
  await assert.rejects(run(evaluate, '--input', badReceipt), (error) => {
    assert.equal(error.code, 1);
    result = JSON.parse(error.stdout);
    const failedCase = result.cases.find((row) => row.caseId === 'T1');
    assert.equal(failedCase.code, 'HTTP_ARTIFACT_CHECK_FAILED');
    return true;
  });
  await writeFile(
    failed,
    JSON.stringify({ ...result, reportText: 'NOT_IN_MARKDOWN', directory: root })
  );
  await assert.rejects(compare(baseline, failed), (error) => {
    assert.equal(error.code, 1);
    assert.match(error.stdout, /^\| T1 \| passed \| failed \| regression \|$/m);
    assert.doesNotMatch(error.stdout, /NOT_IN_MARKDOWN|HTTP_ARTIFACT_CHECK_FAILED/);
    assert.ok(!error.stdout.includes(root));
    return true;
  });
  await assert.rejects(
    run(cli, 'compare', baseline, baseline, '--format', 'html'),
    (error) => error.code === 2 && error.stdout === ''
  );
});

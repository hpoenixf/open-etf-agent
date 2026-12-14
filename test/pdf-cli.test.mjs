import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { sha256 } from '../src/artifacts/source.mts';
import { openArtifactStore } from '../src/artifacts/store.mts';
const child = (args) =>
  spawnSync(process.execPath, args, {
    encoding: 'utf8',
    timeout: 10000,
    env: {
      PATH: process.env.PATH,
      NODE_OPTIONS: '--max-old-space-size=512',
      TMPDIR: tmpdir(),
      LANG: 'C.UTF-8',
      TZ: 'UTC'
    }
  });
test('11.3 PDF CLI exits then a fresh process verifies page report and original binary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'open-pdf-cli-'));
  const f = JSON.parse(await readFile('fixtures/local-pdf.json', 'utf8')).documents.text;
  const selected = join(root, 'selected.pdf');
  await writeFile(selected, Buffer.from(f.base64, 'base64'));
  const result = child([
    'src/cli.mjs',
    '--case',
    'local-pdf',
    '--pdf',
    selected,
    '--pdf-page',
    '3',
    '--output',
    root
  ]);
  assert.equal(result.status, 0, result.stderr);
  const outcome = JSON.parse(result.stdout);
  assert.equal(outcome.status, 'completed');
  assert.equal(outcome.mode, 'fixture');
  assert.equal(outcome.caseId, 'local-pdf');
  const read = child([
    '--input-type=module',
    '--eval',
    `import{readFile}from'node:fs/promises';import{openArtifactStore}from${JSON.stringify(pathToFileURL(resolve('src/artifacts/store.mts')).href)};const d=process.argv[1],m=JSON.parse(await readFile(d+'/manifest.json','utf8'));const s=await openArtifactStore({directory:d,readOnly:true}),r=await s.readRevision(m.receipt.revisionId),pdf=await s.read(r.sources[0].pdf.originalArtifactId),report=await s.read(r.reportId);console.log(JSON.stringify({synthetic:m.synthetic,source:r.sources[0],pdfHash:pdf.sha256,pdfBase64:pdf.bytes.toString('base64'),reportHash:report.sha256,report:report.bytes.toString()}));`,
    outcome.directory
  ]);
  assert.equal(read.status, 0, read.stderr);
  const seen = JSON.parse(read.stdout);
  assert.equal(seen.synthetic, false);
  assert.equal(seen.source.pdf.synthetic, false);
  assert.equal(seen.source.page, 3);
  assert.equal(seen.source.sha256, sha256(seen.source.text));
  assert.equal(seen.pdfHash, f.sha256);
  assert.equal(seen.pdfBase64, f.base64);
  assert.equal(seen.reportHash, outcome.receipt.sha256);
  assert.ok(seen.report.includes(f.sha256));
  assert.ok(!read.stdout.includes(selected));
});
test('11.3 PDF CLI option and file failures do not silently run another demo', async () => {
  for (const args of [
    ['--case', 'document-compare', '--pdf', 'unused.pdf'],
    ['--case', 'local-pdf', '--pdf-page', '0'],
    ['--observe', 'unused', '--pdf', 'unused.pdf']
  ]) {
    const r = child(['src/cli.mjs', ...args]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /INVALID_ARGUMENT/);
  }
  const root = await mkdtemp(join(tmpdir(), 'open-pdf-missing-'));
  const r = child([
    'src/cli.mjs',
    '--case',
    'local-pdf',
    '--pdf',
    join(root, 'missing.pdf'),
    '--output',
    root
  ]);
  assert.equal(r.status, 1, r.stderr);
  assert.equal(JSON.parse(r.stdout).status, 'failed');
});
test('11.3 original PDF bracket markers stay source data rather than forged report citations', async () => {
  const root = await mkdtemp(join(tmpdir(), 'open-pdf-markers-'));
  const f = JSON.parse(await readFile('fixtures/local-pdf.json', 'utf8')).documents.text;
  const original = Buffer.from(f.base64, 'base64'),
    old = Buffer.from('Edition A: 120 exported rows.'),
    replacement = Buffer.from('[2] [C1] are source text.'.padEnd(old.length));
  const offset = original.indexOf(old);
  assert.ok(offset > 0);
  assert.equal(replacement.length, old.length);
  replacement.copy(original, offset);
  const selected = join(root, 'brackets.pdf');
  await writeFile(selected, original);
  const result = child(['src/cli.mjs', '--case', 'local-pdf', '--pdf', selected, '--output', root]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const outcome = JSON.parse(result.stdout),
    store = await openArtifactStore({ directory: outcome.directory, readOnly: true }),
    revision = await store.readRevision(outcome.receipt.revisionId);
  assert.ok(revision.sources[0].text.includes('[2] [C1] are source text.'));
  assert.equal(revision.sources[0].sha256, sha256(revision.sources[0].text));
  assert.deepEqual((await store.read(revision.sources[0].pdf.originalArtifactId)).bytes, original);
  const report = (await store.read(revision.reportId)).bytes.toString();
  assert.ok(report.includes('［2］ ［C1］ are source text.'));
  assert.ok(report.includes('[1]'));
});

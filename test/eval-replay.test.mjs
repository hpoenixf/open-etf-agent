import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { run } from '../src/composition/runtime.mts';
import { sha256 } from '../src/artifacts/source.mts';

const exec = promisify(execFile);
const path = (name) => fileURLToPath(new URL('../src/' + name, import.meta.url));
const replay = (...args) =>
  exec(process.execPath, [path('public-eval-cli.mjs'), 'replay', ...args]);
const compare = (...args) =>
  exec(process.execPath, [path('public-eval-cli.mjs'), 'compare-replay', ...args]);
const json = (output) => JSON.parse(output.stdout);

async function recordFixture(t) {
  const directory = await mkdtemp(join(await realpath(tmpdir()), 'open-etf-eval-replay-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifacts = join(directory, 'artifacts');
  const fixture = await exec(process.execPath, [
    path('cli.mjs'),
    '--case',
    'document-compare',
    '--output',
    artifacts
  ]);
  const input = join(directory, 'fixture-run.json');
  await writeFile(input, fixture.stdout);
  return { directory, artifacts, input, fixture: json(fixture) };
}

async function storeRevision(row, change) {
  const store = await openArtifactStore({ directory: row.directory });
  const prior = await store.readRevision(row.receipt.revisionId);
  const revision = await store.revise(await change(prior, store));
  row.receipt = {
    ...row.receipt,
    revisionId: revision.revisionId,
    attachmentIds: revision.attachmentIds
  };
}

async function attachChart(row) {
  let contentPath;
  await storeRevision(row, async (prior, store) => {
    const chart = await store.put({
      format: 'svg',
      content:
        '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="4" height="8"/></svg>'
    });
    contentPath = chart.contentPath;
    return { ...prior, attachmentIds: [chart.artifactId] };
  });
  return join(row.directory, contentPath);
}

const writeJson = (path, value) => writeFile(path, JSON.stringify(value));
const revisionPath = (row) =>
  join(row.directory, 'artifacts', 'revisions', row.receipt.revisionId.split(':').at(-1) + '.json');

test('real CLI replay is deterministic and exports allowlisted observations from existing Run artifacts', async (t) => {
  const { input, fixture, directory } = await recordFixture(t);
  const rawSentinel = 'SYNTHETIC_RAW_MARKER_ONLY_IN_LOCAL_INPUT';
  fixture.cases[0] = { ...fixture.cases[0], question: rawSentinel, answer: rawSentinel };
  await writeJson(input, fixture);
  const first = await replay(input);
  const second = await replay(input);
  assert.equal(first.stdout, second.stdout);
  const bundle = json(first);
  assert.equal(bundle.schemaVersion, 'open-etf-eval-replay@1');
  assert.equal(bundle.denominator, 4);
  assert.equal(bundle.modelCalls, 0);
  assert.equal(bundle.semanticStatus, 'unreviewed');
  assert.deepEqual(
    bundle.cases.map((row) => row.outcome),
    Array(4).fill('success')
  );
  assert.deepEqual(bundle.cases[0].citations, {
    status: 'verified',
    verified: 2,
    expected: 2,
    bodyBinding: 'verified'
  });
  assert.equal(bundle.cases[2].toolResults.counts.dispatched, 4);
  assert.equal(bundle.cases[0].timing.wallMs, fixture.cases[0].elapsedMs);
  assert.equal(bundle.cases[0].timing.stepCoverage, 'complete');
  for (const raw of [
    directory,
    rawSentinel,
    fixture.cases[0].runId,
    fixture.cases[0].receipt.sha256,
    'Atlas Notes',
    'save_report'
  ]) {
    assert.ok(!first.stdout.includes(raw), 'private local value leaked from replay projection');
  }
  assert.deepEqual(JSON.parse(await readFile(input, 'utf8')), fixture);
});

test('fixed mixed cohort retains body and per-dimension evidence, then compares saved candidates offline', async (t) => {
  const { input, fixture, directory, artifacts } = await recordFixture(t);
  const [success, partial, missing, failed] = fixture.cases;
  await attachChart(success);
  const corruptChart = await attachChart(partial);
  await writeJson(input, fixture);
  const baseline = join(directory, 'baseline.json');
  const before = await replay(input);
  await writeFile(baseline, before.stdout);
  assert.equal(json(before).cases[0].charts.status, 'verified');

  await writeFile(corruptChart, 'corrupt recorded chart bytes');
  await unlink(revisionPath(missing));
  const failure = await run({
    question: 'Fixed synthetic timeout before report delivery.',
    gateway: {
      mode: 'fixture',
      async next() {
        throw Object.assign(new Error('injected fixture timeout'), { code: 'TIMEOUT' });
      }
    },
    outputRoot: artifacts,
    requireReport: true
  });
  fixture.cases[3] = { ...failure, caseId: failed.caseId };
  await writeJson(input, fixture);
  const candidate = join(directory, 'candidate.json');
  const after = await replay(input);
  await writeFile(candidate, after.stdout);
  const bundle = json(after);

  assert.equal(bundle.denominator, 4);
  assert.deepEqual(
    bundle.cases.map((row) => row.outcome),
    ['success', 'partial', 'missing-evidence', 'failed']
  );
  assert.deepEqual(bundle.cases[1].failure, { runtime: 'none', replay: 'chart' });
  assert.equal(bundle.cases[1].body.status, 'verified');
  assert.equal(bundle.cases[1].citations.status, 'verified');
  assert.equal(bundle.cases[1].charts.status, 'invalid');
  assert.equal(bundle.cases[2].body.status, 'verified');
  assert.equal(bundle.cases[2].citations.status, 'missing');
  assert.equal(bundle.cases[2].toolResults.status, 'verified');
  assert.equal(bundle.cases[3].failure.runtime, 'timeout');
  assert.equal(bundle.cases[3].body.status, 'missing');
  assert.equal(bundle.cases[3].timing.status, 'unavailable');

  await rename(artifacts, join(directory, 'archived-artifacts'));
  await assert.rejects(compare(baseline, candidate), (error) => {
    assert.equal(error.code, 1);
    const delta = json(error);
    assert.equal(delta.coverage, 'complete');
    assert.equal(delta.comparable, 4);
    assert.equal(delta.modelCalls, 0);
    assert.deepEqual(
      delta.cases.map((row) => row.change),
      ['unchanged', 'regression', 'regression', 'regression']
    );
    assert.equal(delta.cases[1].dimensions.body.change, 'unchanged');
    assert.equal(delta.cases[1].dimensions.charts.change, 'regression');
    assert.equal(delta.cases[2].dimensions.citations.change, 'regression');
    assert.equal(delta.cases[3].dimensions.failure.candidate.runtime, 'timeout');
    return true;
  });
});

test('legacy receipts keep observed timing, missing body keeps verified source counts and incomplete logs remain partial', async (t) => {
  const { fixture, input } = await recordFixture(t);
  const row = fixture.cases[0];
  delete row.elapsedMs;
  await unlink(join(row.directory, 'report.md'));
  const timeline = join(row.directory, 'run.jsonl');
  const lines = (await readFile(timeline, 'utf8')).trimEnd().split('\n');
  await writeFile(timeline, lines.slice(0, -1).join('\n') + '\n');
  await writeJson(input, fixture);
  const first = json(await replay(input)).cases[0];
  assert.equal(first.body.status, 'missing');
  assert.deepEqual(first.citations, {
    status: 'unavailable',
    verified: 2,
    expected: 2,
    bodyBinding: 'unavailable'
  });
  assert.equal(first.timing.wallMs, null);
  assert.equal(first.timing.status, 'recorded-steps');
  assert.equal(first.timing.stepCoverage, 'partial');
  assert.equal(first.toolResults.status, 'partial');
});

test('citation snapshots must match public original pages even with a self-consistent revision hash', async (t) => {
  const { fixture, input } = await recordFixture(t);
  const row = fixture.cases[0];
  await storeRevision(row, (prior) => {
    const text = 'Unverified alternate excerpt for the synthetic citation test.';
    return {
      ...prior,
      sources: [{ ...prior.sources[0], text, sha256: sha256(text) }, prior.sources[1]]
    };
  });
  await writeJson(input, fixture);
  const first = json(await replay(input)).cases[0];
  assert.equal(first.body.status, 'verified');
  assert.equal(first.charts.status, 'not-requested');
  assert.equal(first.citations.status, 'invalid');
  assert.equal(first.citations.verified, 1);
});

test('relocated artifact root, zero overlap, malformed and privacy-unsafe imports stay explicit', async (t) => {
  const { fixture, input, directory, artifacts } = await recordFixture(t);
  const renamed = join(directory, 'relocated-artifacts');
  const baseline = join(directory, 'baseline.json');
  const candidate = join(directory, 'candidate.json');
  await rename(artifacts, renamed);
  for (const [index, path] of [baseline, candidate].entries()) {
    await writeJson(input, { cases: [fixture.cases[index]] });
    const exported = await replay(input, '--artifact-root', renamed);
    assert.equal(json(exported).cases[index].outcome, 'success');
    await writeFile(path, exported.stdout);
  }
  assert.equal(json(await compare(baseline, baseline)).coverage, 'partial');
  await assert.rejects(compare(baseline, candidate), (error) => {
    assert.equal(error.code, 1);
    assert.equal(json(error).coverage, 'none');
    assert.equal(json(error).comparable, 0);
    assert.equal(json(error).denominator, 4);
    return true;
  });
  const invalid = join(directory, 'invalid.json');
  const out = JSON.parse(await readFile(baseline, 'utf8'));
  out.cases[0].body.text = 'private content injected into a normalized replay bundle';
  await writeJson(invalid, out);
  await assert.rejects(
    compare(invalid, baseline),
    (error) => error.code === 2 && !error.stdout && /INVALID_REPLAY_INPUT/.test(error.stderr)
  );

  await writeJson(input, { cases: [fixture.cases[0], { ...fixture.cases[0], caseId: 'T2' }] });
  await assert.rejects(
    replay(input, '--artifact-root', renamed),
    (error) => error.code === 2 && !error.stdout
  );
  await writeJson(input, { cases: [fixture.cases[0]] });
  await symlink(renamed, artifacts);
  const first = json(await replay(input)).cases[0];
  assert.equal(first.body.status, 'unavailable');
  assert.equal(first.outcome, 'failed');
});

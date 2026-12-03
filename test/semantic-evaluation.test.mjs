import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sha256 } from '../src/source.mjs';
import { approveSemanticSamples, loadSemanticSamples, saveSemanticSamples } from '../src/semantic-evaluation-samples.mjs';
import { evaluateSemanticSamples } from '../src/semantic-evaluation.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-core-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const text = 'Synthetic Orion revenue is 120 million USD.';
  const citation = { sourceId: 'orion:p1', documentId: 'orion', name: 'Synthetic Orion', version: '1', page: 1, sha256: sha256(text), text };
  const ready = (caseId, citations = [citation]) => ({ caseId, input: 'What is synthetic Orion revenue?',
    actualOutput: text, answerSha256: sha256(text), citations, status: 'ready', reasonCode: null });
  const cases = [ready('C1'), ready('C2', []), { caseId: 'C3', input: 'Missing sample?', actualOutput: null,
    answerSha256: null, citations: [], status: 'skipped', reasonCode: 'NOT_RECORDED' }];
  const samples = approveSemanticSamples({ cases, source: { kind: 'host-frozen-samples', sha256: sha256('fixture'),
    synthetic: true, caseSetSha256: sha256('C1,C2,C3') }, approveSamples: true });
  const file = await saveSemanticSamples(join(directory, 'samples.json'), samples);
  return { directory, samples, file, options: { samplesPath: file.path, expectedSha256: file.sha256, judge: { kind: 'fixture' } } };
}

test('approved samples bind exact bytes, preserve missing denominator and reject unauthorized external judge', async t => {
  const f = await fixture(t);
  assert.throws(() => approveSemanticSamples({ cases: f.samples.cases, source: f.samples.source }), /SEMANTIC_APPROVAL_REQUIRED/);
  assert.equal((await loadSemanticSamples(f.file.path, f.file.sha256)).samples.denominator, 3);
  await assert.rejects(() => evaluateSemanticSamples({ ...f.options, adapter: { name: 'another-evaluator', executable: process.execPath, args: [] } }), /EVALUATOR_APPROVAL_MISMATCH/);
  await assert.rejects(() => evaluateSemanticSamples({ ...f.options, judge: { kind: 'openai-compatible', model: 'test-judge', baseUrl: 'https://example.com/v1', keyEnv: 'ETF_EVAL_API_KEY' } }), /EXTERNAL_JUDGE_APPROVAL_REQUIRED/);
  await assert.rejects(() => saveSemanticSamples(f.file.path, f.samples), { code: 'EEXIST' });
  await writeFile(f.file.path, (await readFile(f.file.path, 'utf8')).replace('120 million', '999 million'));
  await assert.rejects(() => evaluateSemanticSamples(f.options), /SEMANTIC_APPROVED_DIGEST_MISMATCH/);
});

test('missing evaluator is unavailable, skipped cases and missing citation retain distinct denominators', async t => {
  const f = await fixture(t), before = await readFile(f.file.path);
  const report = await evaluateSemanticSamples({ ...f.options, python: join(f.directory, 'missing-python') });
  assert.deepEqual(report.dimensions.answer_relevancy, { denominator: 3, eligible: 2, scored: 0, passed: 0, failed: 0, errors: 0, skipped: 1, unavailable: 2, mean: null });
  assert.deepEqual(report.dimensions.citation_faithfulness, { denominator: 3, eligible: 1, scored: 0, passed: 0, failed: 0, errors: 0, skipped: 2, unavailable: 1, mean: null });
  assert.equal(report.cases[1].metrics[1].reasonCode, 'MISSING_CITED_EVIDENCE');
  assert.equal(report.agentReruns, 0); assert.equal(report.agentModelCalls, 0);
  assert.deepEqual(await readFile(f.file.path), before);
});

test('crashed, malformed and timed out child processes produce per-question errors without raw diagnostics', async t => {
  const f = await fixture(t);
  for (const [code, source, timeoutMs] of [
    ['EVALUATOR_CRASHED', 'process.stderr.write("secret raw prompt");process.exit(7)', 2000],
    ['EVALUATOR_PROTOCOL_INVALID', 'process.stdout.write("not-json")', 2000],
    ['EVALUATOR_TIMEOUT', 'setInterval(()=>{},10000)', 150],
  ]) {
    const report = await evaluateSemanticSamples({ ...f.options, adapter: { executable: process.execPath, args: ['-e', source] }, timeoutMs });
    assert.equal(report.cases[0].metrics[0].reasonCode, code);
    assert.equal(report.dimensions.answer_relevancy.errors, 2);
    assert.equal(report.dimensions.answer_relevancy.scored, 0);
    assert.equal(report.cases[2].status, 'skipped');
    assert.doesNotMatch(JSON.stringify(report), /secret raw prompt/);
  }
});

test('malformed adapter scores cannot turn evaluator failures into passing quality', async t => {
  const f = await fixture(t);
  const program = `let b='';process.stdin.on('data',x=>b+=x);process.stdin.on('end',()=>{const r=JSON.parse(b);console.log(JSON.stringify({schemaVersion:'semantic-evaluator-response@1',caseId:r.case.caseId,evaluator:{name:'deepeval',version:'4.3.7'},judgeKind:'fixture',metrics:['answer_relevancy','citation_faithfulness'].map(metric=>({metric,status:'passed',score:null,threshold:r.threshold,reasonCode:'OK'}))}));});`;
  const report = await evaluateSemanticSamples({ ...f.options, adapter: { executable: process.execPath, args: ['-e', program] } });
  assert.equal(report.cases[0].metrics[0].reasonCode, 'EVALUATOR_PROTOCOL_INVALID');
  assert.equal(report.dimensions.answer_relevancy.passed, 0);
  assert.equal(report.semanticQualityVerified, false);
});

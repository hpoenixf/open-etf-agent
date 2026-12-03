import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { sha256 } from '../src/source.mjs';
import { approveSemanticSamples, saveSemanticSamples } from '../src/semantic-evaluation-samples.mjs';
import { replayEvaluation } from '../src/eval-replay.mjs';
import { evaluateSemanticSamples } from '../src/semantic-evaluation.mjs';

const run = promisify(execFile), root = fileURLToPath(new URL('..', import.meta.url));
const python = process.env.SEMANTIC_TEST_PYTHON;
test('real DeepEval process over frozen native replay, followed by crash/missing recovery and a fresh Agent run', { skip: !python, timeout: 180000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-e2e-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const cli = async (script, args, timeout = 120000) => run(process.execPath, [join(root, 'src', script), ...args], { cwd: root, timeout, maxBuffer: 2 * 1024 * 1024 });
  const fixture = JSON.parse((await cli('cli.mjs', ['--case', 'document-compare', '--output', join(directory, 'artifacts')])).stdout);
  const recording = join(directory, 'fixture-run.json');
  await writeFile(recording, JSON.stringify(fixture));
  const before = await replayEvaluation(recording);
  assert.equal(before.cases.filter(row => row.outcome === 'success').length, 4);
  const frozen = JSON.parse((await cli('public-eval-cli.mjs', ['freeze-samples', '--recording', recording, '--output', join(directory, 'samples.json'), '--approve-samples'])).stdout);
  assert.equal(frozen.ready, 4); assert.equal(frozen.denominator, 4);
  const approvedBytes = await readFile(frozen.path);
  const evaluated = JSON.parse((await cli('public-eval-cli.mjs', ['semantic', '--samples', frozen.path, '--sha256', frozen.sha256,
    '--judge', 'fixture', '--python', python, '--output', join(directory, 'evaluation.json')])).stdout);
  assert.equal(evaluated.evaluator.version, '4.3.7');
  assert.equal(evaluated.purpose, 'adapter-contract-only');
  assert.equal(evaluated.semanticQualityVerified, false);
  for (const metrics of Object.values(evaluated.dimensions)) { assert.equal(metrics.scored, 4); assert.equal(metrics.passed, 4); assert.equal(metrics.denominator, 4); }
  const options = { samplesPath: frozen.path, expectedSha256: frozen.sha256, judge: { kind: 'fixture' } };
  const absent = await evaluateSemanticSamples({ ...options, python: join(directory, 'missing') });
  assert.equal(absent.dimensions.answer_relevancy.unavailable, 4);
  const crashed = await evaluateSemanticSamples({ ...options, adapter: { executable: process.execPath, args: ['-e', 'process.exit(9)'] } });
  assert.equal(crashed.dimensions.answer_relevancy.errors, 4);
  assert.deepEqual(await replayEvaluation(recording), before);
  assert.deepEqual(await readFile(frozen.path), approvedBytes);
  const fresh = JSON.parse((await cli('cli.mjs', ['--case', 'T1', '--output', join(directory, 'fresh-agent')])).stdout);
  assert.equal(fresh.cases.find(row => row.caseId === 'T1').status, 'completed');
});

test('real adapter HTTP judge path preserves below-threshold failures and uses only explicit evaluator credentials', { skip: !python, timeout: 30000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'semantic-http-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let requests = 0;
  const server = createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk;
    assert.equal(req.url, '/v1/chat/completions');
    assert.equal(req.headers.authorization, 'Bearer synthetic-evaluator-key');
    const input = JSON.parse(body), fields = input.response_format.json_schema.schema.properties;
    requests++;
    let answer;
    if (fields.statements) answer = { statements: ['Unsupported claim'] };
    else if (fields.claims) answer = { claims: ['Unsupported claim'] };
    else if (fields.truths) answer = { truths: ['Supported fact'] };
    else if (fields.verdicts) answer = { verdicts: [{ verdict: 'no', reason: 'Controlled failure case.' }] };
    else throw Error('Unexpected schema');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  });
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const prior = process.env.ETF_SEMANTIC_LOOPBACK_KEY;
  process.env.ETF_SEMANTIC_LOOPBACK_KEY = 'synthetic-evaluator-key';
  t.after(() => { if (prior === undefined) delete process.env.ETF_SEMANTIC_LOOPBACK_KEY; else process.env.ETF_SEMANTIC_LOOPBACK_KEY = prior; });
  const samples = approveSemanticSamples({ approveSamples: true, externalJudgeAllowed: true,
    source: { kind: 'host-frozen-samples', sha256: sha256('test'), synthetic: true, caseSetSha256: sha256('HTTP1') },
    cases: [{ caseId: 'HTTP1', input: 'What is the supported fact?', actualOutput: 'Unsupported claim', answerSha256: sha256('Unsupported claim'),
      status: 'ready', reasonCode: null, citations: [{ sourceId: 's:p1', documentId: 's', name: 'Synthetic page', version: '1', page: 1, text: 'Supported fact', sha256: sha256('Supported fact') }] }] });
  const saved = await saveSemanticSamples(join(directory, 'samples.json'), samples);
  const report = await evaluateSemanticSamples({ samplesPath: saved.path, expectedSha256: saved.sha256, python, approveExternalJudge: true,
    judge: { kind: 'openai-compatible', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, model: 'controlled-http-judge', keyEnv: 'ETF_SEMANTIC_LOOPBACK_KEY' } });
  assert.equal(requests, 5);
  assert.equal(report.cases[0].status, 'failed');
  for (const metric of report.cases[0].metrics) { assert.equal(metric.reasonCode, 'BELOW_THRESHOLD'); assert.equal(metric.score, 0); }
  assert.equal(report.dimensions.answer_relevancy.failed, 1);
  assert.equal(report.dimensions.answer_relevancy.errors, 0);
  assert.doesNotMatch(JSON.stringify(report), /synthetic-evaluator-key/);
});

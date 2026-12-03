import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadSemanticSamples } from './semantic-evaluation-samples.mjs';

export const semanticMetrics = ['answer_relevancy', 'citation_faithfulness'];
const fail = code => { throw Object.assign(new Error(code), { code }); };
const result = (metric, status, reasonCode, score = null, threshold = 0.5) => ({ metric, status, score, threshold, reasonCode });

function environment(judge) {
  const env = { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', DEEPEVAL_TELEMETRY_OPT_OUT: 'YES',
    DEEPEVAL_DISABLE_PROGRESS_BAR: 'YES', PYTHONNOUSERSITE: '1', TOKENIZERS_PARALLELISM: 'false' };
  if (judge.kind === 'openai-compatible') {
    if (!/^[A-Z][A-Z0-9_]{1,79}$/.test(judge.keyEnv)) fail('INVALID_EVALUATOR_KEY_ENV');
    if (process.env[judge.keyEnv]) env.ETF_SEMANTIC_JUDGE_KEY = process.env[judge.keyEnv];
  }
  return env;
}

async function runEvaluator({ executable, args, cwd, env, payload, timeoutMs, signal }) {
  return new Promise(resolve => {
    let stdout = '', bytes = 0, ended = false, reason = null;
    const child = spawn(executable, args, { cwd, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    const kill = () => {
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
    };
    const finish = value => { if (ended) return; ended = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); resolve(value); };
    const abort = () => { reason = 'EVALUATOR_CANCELLED'; kill(); };
    const timer = setTimeout(() => { reason = 'EVALUATOR_TIMEOUT'; kill(); }, timeoutMs);
    child.stdout.on('data', data => { bytes += data.length; if (bytes > 256 * 1024) { reason = 'EVALUATOR_OUTPUT_LIMIT'; kill(); } else stdout += data.toString('utf8'); });
    // Never copy package diagnostics, prompts, source bodies or provider errors into a receipt.
    child.stderr.on('data', () => {});
    child.on('error', error => finish({ failure: ['ENOENT','EACCES'].includes(error.code) ? 'EVALUATOR_UNAVAILABLE' : 'EVALUATOR_START_FAILED' }));
    child.on('close', code => {
      if (reason) return finish({ failure: reason });
      if (code !== 0) return finish({ failure: 'EVALUATOR_CRASHED' });
      try { finish({ value: JSON.parse(stdout) }); } catch { finish({ failure: 'EVALUATOR_PROTOCOL_INVALID' }); }
    });
    child.stdin.on('error', () => {});
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    else child.stdin.end(JSON.stringify(payload));
  });
}

function normalizeWorker(value, caseId, threshold, expectedJudge, expectedEvaluator) {
  if (!value || value.schemaVersion !== 'semantic-evaluator-response@1' || value.caseId !== caseId
      || value.evaluator?.name !== expectedEvaluator || value.judgeKind !== expectedJudge
      || typeof value.evaluator.version !== 'string' || value.evaluator.version.length > 40
      || !Array.isArray(value.metrics) || value.metrics.length !== semanticMetrics.length) fail('EVALUATOR_PROTOCOL_INVALID');
  const seen = new Set();
  const metrics = value.metrics.map(row => {
    if (!semanticMetrics.includes(row?.metric) || seen.has(row.metric)
        || !['passed','failed','skipped','unavailable'].includes(row.status)
        || row.threshold !== threshold || !/^[A-Z_]{1,80}$/.test(row.reasonCode)) fail('EVALUATOR_PROTOCOL_INVALID');
    seen.add(row.metric);
    if (row.score !== null && (!Number.isFinite(row.score) || row.score < 0 || row.score > 1)) fail('EVALUATOR_PROTOCOL_INVALID');
    if (['passed','failed'].includes(row.status) && row.score !== null && row.status !== (row.score >= threshold ? 'passed' : 'failed')) fail('EVALUATOR_PROTOCOL_INVALID');
    if (row.status === 'passed' && row.score === null || ['skipped','unavailable'].includes(row.status) && row.score !== null) fail('EVALUATOR_PROTOCOL_INVALID');
    return result(row.metric, row.status, row.reasonCode, row.score, threshold);
  });
  return { metrics, evaluator: { name: expectedEvaluator, version: value.evaluator.version } };
}

const caseStatus = metrics => metrics.some(row => row.status === 'failed') ? 'failed'
  : metrics.every(row => row.status === 'passed') ? 'passed'
  : metrics.every(row => row.status === 'skipped') ? 'skipped'
  : metrics.some(row => row.status === 'passed') ? 'partial' : 'unavailable';

export async function evaluateSemanticSamples({ samplesPath, expectedSha256, python = 'python3',
  judge = { kind: 'openai-compatible', model: '', baseUrl: '', keyEnv: 'ETF_EVAL_API_KEY' },
  approveExternalJudge = false, threshold = 0.5, timeoutMs = 60000, signal, adapter } = {}) {
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 300000) fail('INVALID_SEMANTIC_OPTIONS');
  const loaded = await loadSemanticSamples(samplesPath, expectedSha256);
  const { samples } = loaded;
  const evaluatorName = adapter?.name ?? 'deepeval';
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(evaluatorName) || samples.approval.evaluator !== evaluatorName) fail('EVALUATOR_APPROVAL_MISMATCH');
  if (!['fixture', 'openai-compatible'].includes(judge?.kind)) fail('INVALID_EVALUATOR_JUDGE');
  if (judge.kind === 'openai-compatible' && (typeof judge.model !== 'string' || judge.model.length > 200 || typeof judge.baseUrl !== 'string' || judge.baseUrl.length > 2048)) fail('INVALID_EVALUATOR_JUDGE');
  if (judge.kind === 'fixture' && !samples.source.synthetic) fail('FIXTURE_JUDGE_REQUIRES_SYNTHETIC_SAMPLES');
  if (judge.kind === 'openai-compatible' && (approveExternalJudge !== true || !samples.approval.externalJudgeAllowed)) fail('EXTERNAL_JUDGE_APPROVAL_REQUIRED');
  const env = environment(judge);
  const executable = adapter?.executable ?? python;
  const args = adapter?.args ?? ['-I', fileURLToPath(new URL('./semantic-evaluation-worker.py', import.meta.url))];
  if (typeof executable !== 'string' || !executable || !Array.isArray(args) || args.some(arg => typeof arg !== 'string')) fail('INVALID_EVALUATOR_ADAPTER');
  const cwd = await mkdtemp(join(tmpdir(), 'open-etf-evaluator-'));
  const cases = []; let evaluator = { name: evaluatorName, version: 'unavailable' }, permanentlyUnavailable = null;
  try {
    for (const sample of samples.cases) {
      let metrics;
      if (sample.status === 'skipped') metrics = semanticMetrics.map(metric => result(metric, 'skipped', sample.reasonCode, null, threshold));
      else {
        const applicable = semanticMetrics.filter(metric => metric !== 'citation_faithfulness' || sample.citations.length);
        const unavailable = code => semanticMetrics.map(metric => !applicable.includes(metric)
          ? result(metric, 'skipped', 'MISSING_CITED_EVIDENCE', null, threshold)
          : result(metric, code === 'EVALUATOR_UNAVAILABLE' || code === 'EVALUATOR_DEPENDENCY_MISSING' ? 'unavailable' : 'failed', code, null, threshold));
        if (permanentlyUnavailable) metrics = unavailable(permanentlyUnavailable);
        else if (signal?.aborted) metrics = unavailable('EVALUATOR_CANCELLED');
        else {
          const response = await runEvaluator({ executable, args, cwd, env, timeoutMs, signal,
            payload: { schemaVersion: 'semantic-evaluator-request@1', case: sample, judge, threshold } });
          if (response.failure) {
            if (response.failure === 'EVALUATOR_UNAVAILABLE') permanentlyUnavailable = response.failure;
            metrics = unavailable(response.failure);
          } else {
            try {
              const normalized = normalizeWorker(response.value, sample.caseId, threshold, judge.kind, evaluatorName);
              metrics = normalized.metrics.map(row => applicable.includes(row.metric) ? row : result(row.metric, 'skipped', 'MISSING_CITED_EVIDENCE', null, threshold));
              evaluator = normalized.evaluator;
            }
            catch { metrics = unavailable('EVALUATOR_PROTOCOL_INVALID'); }
          }
        }
      }
      cases.push({ caseId: sample.caseId, answerSha256: sample.answerSha256,
        sourceIds: sample.citations.map(row => row.sourceId), status: caseStatus(metrics), metrics });
    }
  } finally { await rm(cwd, { recursive: true, force: true }); }
  const dimensions = Object.fromEntries(semanticMetrics.map(metric => {
    const rows = cases.map(row => row.metrics.find(item => item.metric === metric));
    const scored = rows.filter(row => row.score !== null);
    return [metric, { denominator: samples.denominator, eligible: rows.filter(row => row.status !== 'skipped').length,
      scored: scored.length, passed: rows.filter(row => row.status === 'passed').length,
      failed: rows.filter(row => row.status === 'failed' && row.score !== null).length,
      errors: rows.filter(row => row.status === 'failed' && row.score === null).length,
      skipped: rows.filter(row => row.status === 'skipped').length,
      unavailable: rows.filter(row => row.status === 'unavailable').length,
      mean: scored.length ? scored.reduce((sum, row) => sum + row.score, 0) / scored.length : null }];
  }));
  return { schemaVersion: 'open-etf-semantic-evaluation@1', samplesSha256: loaded.sha256,
    caseSetSha256: samples.source.caseSetSha256, denominator: samples.denominator,
    agentModelCalls: 0, agentReruns: 0, evaluator, judgeKind: judge.kind,
    judgeModel: judge.kind === 'fixture' ? 'scripted-synthetic-adapter-contract' : judge.model,
    metricImplementations: evaluatorName === 'deepeval'
      ? { answer_relevancy: 'deepeval.AnswerRelevancyMetric', citation_faithfulness: 'deepeval.FaithfulnessMetric/cited-passages-only' }
      : { answer_relevancy: evaluatorName + '/answer_relevancy', citation_faithfulness: evaluatorName + '/citation_faithfulness' },
    purpose: judge.kind === 'fixture' ? 'adapter-contract-only' : 'semantic-evaluation',
    semanticStatus: judge.kind === 'fixture' ? 'unreviewed'
      : Object.values(dimensions).every(row => row.scored === row.denominator) ? 'evaluated' : 'partially-evaluated',
    semanticQualityVerified: false,
    dimensions, cases };
}

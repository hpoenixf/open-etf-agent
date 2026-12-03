import { constants, open } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import definitions from '../fixtures/cases.json' with { type: 'json' };
import { replayEvaluation } from './eval-replay.mjs';
import { sha256, validateSource } from './source.mjs';
import { ensureSafeDirectory, publishImmutable, safeDirectory } from './storage-files.mjs';

export const sampleSchemaVersion = 'open-etf-semantic-samples@1';
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:@/-]{0,199}$/);
const citationSchema = z.strictObject({
  sourceId: id, documentId: id, name: z.string().min(1).max(200),
  version: z.string().min(1).max(200), page: z.number().int().min(1),
  sha256: digest, text: z.string().min(1).max(64000),
});
const caseSchema = z.strictObject({
  caseId: id, input: z.string().min(1).max(32000),
  actualOutput: z.string().max(1024 * 1024).nullable(),
  answerSha256: digest.nullable(), citations: z.array(citationSchema).max(64),
  status: z.enum(['ready', 'skipped']), reasonCode: z.string().regex(/^[A-Z_]{1,80}$/).nullable(),
});
const datasetSchema = z.strictObject({
  schemaVersion: z.literal(sampleSchemaVersion),
  source: z.strictObject({ kind: z.enum(['offline-replay', 'host-frozen-samples']),
    sha256: digest, synthetic: z.boolean(), caseSetSha256: digest }),
  approval: z.strictObject({ scope: z.literal('semantic-evaluation'),
    evaluator: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), approved: z.literal(true), externalJudgeAllowed: z.boolean() }),
  denominator: z.number().int().min(1).max(128), cases: z.array(caseSchema).min(1).max(128),
});
const invalid = code => Object.assign(new Error(code), { code });

export async function readSemanticBytes(path, max = 16 * 1024 * 1024) {
  path = resolve(path);
  await safeDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max) throw invalid('INVALID_SEMANTIC_INPUT');
    const bytes = Buffer.alloc(stat.size + 1); let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at !== stat.size) throw invalid('SEMANTIC_INPUT_CHANGED');
    return bytes.subarray(0, at);
  } finally { await file.close(); }
}

export function validateSemanticSamples(value) {
  const parsed = datasetSchema.safeParse(value);
  if (!parsed.success) throw invalid('INVALID_SEMANTIC_SAMPLES');
  const data = parsed.data, ids = new Set();
  if (data.denominator !== data.cases.length) throw invalid('INVALID_SEMANTIC_DENOMINATOR');
  for (const row of data.cases) {
    if (Buffer.byteLength(JSON.stringify(row)) > 1536 * 1024) throw invalid('SEMANTIC_SAMPLE_TOO_LARGE');
    if (ids.has(row.caseId)) throw invalid('DUPLICATE_SEMANTIC_CASE');
    ids.add(row.caseId);
    if (row.status === 'ready' && (!row.actualOutput?.trim() || row.answerSha256 !== sha256(row.actualOutput) || row.reasonCode !== null)) throw invalid('INVALID_SEMANTIC_ANSWER');
    if (row.status === 'skipped' && (row.actualOutput !== null || row.answerSha256 !== null || row.citations.length || !row.reasonCode)) throw invalid('INVALID_SEMANTIC_SKIP');
    const sources = new Set();
    for (const citation of row.citations) {
      if (citation.sha256 !== sha256(citation.text) || sources.has(citation.sourceId)) throw invalid('INVALID_SEMANTIC_CITATION');
      sources.add(citation.sourceId);
    }
  }
  if (Buffer.byteLength(JSON.stringify(data, null, 2) + '\n') > 16 * 1024 * 1024) throw invalid('SEMANTIC_DATASET_TOO_LARGE');
  return data;
}

// The calling host owns sample authorization. This function does not create approval
// from a model response, an evaluation result, or a boolean inside an untrusted sample.
export function approveSemanticSamples({ cases, source, approveSamples, externalJudgeAllowed = false, evaluator = 'deepeval' } = {}) {
  if (approveSamples !== true || typeof externalJudgeAllowed !== 'boolean') throw invalid('SEMANTIC_APPROVAL_REQUIRED');
  return validateSemanticSamples({ schemaVersion: sampleSchemaVersion, source,
    approval: { scope: 'semantic-evaluation', evaluator, approved: true, externalJudgeAllowed },
    denominator: cases?.length, cases });
}

export async function saveSemanticSamples(path, samples) {
  const validated = validateSemanticSamples(samples);
  const bytes = Buffer.from(JSON.stringify(validated, null, 2) + '\n');
  path = resolve(path);
  await ensureSafeDirectory(dirname(path));
  await publishImmutable(dirname(path), basename(path), bytes);
  return { path, sha256: sha256(bytes), denominator: validated.denominator,
    ready: validated.cases.filter(row => row.status === 'ready').length };
}

export async function loadSemanticSamples(path, expectedSha256) {
  if (!digest.safeParse(expectedSha256).success) throw invalid('SEMANTIC_APPROVED_DIGEST_REQUIRED');
  const bytes = await readSemanticBytes(path);
  if (sha256(bytes) !== expectedSha256) throw invalid('SEMANTIC_APPROVED_DIGEST_MISMATCH');
  return { samples: validateSemanticSamples(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))), sha256: expectedSha256 };
}

// Freeze only the existing public replay's already-saved bytes; never start a Run.
export async function freezeReplaySamples({ recording, artifactRoot, output, approveSamples, externalJudgeAllowed = false } = {}) {
  if (approveSamples !== true) throw invalid('SEMANTIC_APPROVAL_REQUIRED');
  const original = await readSemanticBytes(recording, 2 * 1024 * 1024);
  const fixture = JSON.parse(original.toString('utf8'));
  const replay = await replayEvaluation(recording, artifactRoot);
  const root = artifactRoot === undefined ? join(dirname(resolve(recording)), 'artifacts') : resolve(artifactRoot);
  const cases = [];
  for (const result of replay.cases) {
    const definition = definitions.cases.find(item => item.id === result.caseId);
    const row = fixture.cases.find(item => item.caseId === result.caseId);
    const skip = reasonCode => ({ caseId: result.caseId, input: definition.question, actualOutput: null,
      answerSha256: null, citations: [], status: 'skipped', reasonCode });
    if (result.body.status !== 'verified') { cases.push(skip(result.outcome === 'not-run' ? 'NOT_RECORDED' : 'ANSWER_UNAVAILABLE')); continue; }
    try {
      if (!/^run-[A-Za-z0-9]{1,124}$/.test(row.runId)) throw invalid('INVALID_SEMANTIC_RUN');
      const directory = join(root, row.runId);
      const body = await readSemanticBytes(join(directory, 'report.md'), 1024 * 1024);
      if (sha256(body) !== row.receipt.sha256 || body.length !== row.receipt.bytes) throw invalid('SEMANTIC_INPUT_CHANGED');
      const actualOutput = new TextDecoder('utf-8', { fatal: true }).decode(body);
      const citations = [];
      if (result.citations.status === 'verified') {
        const revisionHash = /^revision:sha256:([a-f0-9]{64})$/.exec(row.receipt.revisionId)?.[1];
        if (!revisionHash) throw invalid('INVALID_SEMANTIC_REVISION');
        const revision = JSON.parse((await readSemanticBytes(join(directory, 'artifacts', 'revisions', revisionHash + '.json'))).toString('utf8'));
        const binding = { schemaVersion: revision.schemaVersion, reportId: revision.reportId, attachmentIds: revision.attachmentIds, sources: revision.sources };
        if (sha256(JSON.stringify(binding)) !== revisionHash || binding.reportId !== row.receipt.artifactId) throw invalid('SEMANTIC_INPUT_CHANGED');
        for (const raw of revision.sources) {
          const source = validateSource(raw);
          citations.push(Object.fromEntries(['sourceId','documentId','name','version','page','sha256','text'].map(key => [key, source[key]])));
        }
      }
      cases.push({ caseId: result.caseId, input: definition.question, actualOutput,
        answerSha256: sha256(actualOutput), citations, status: 'ready', reasonCode: null });
    } catch { cases.push(skip('FROZEN_READBACK_FAILED')); }
  }
  if (sha256(await readSemanticBytes(recording)) !== sha256(original)) throw invalid('SEMANTIC_INPUT_CHANGED');
  const samples = approveSemanticSamples({ cases, source: { kind: 'offline-replay', sha256: sha256(original),
    synthetic: true, caseSetSha256: replay.caseSetSha256 }, approveSamples, externalJudgeAllowed });
  return saveSemanticSamples(output, samples);
}

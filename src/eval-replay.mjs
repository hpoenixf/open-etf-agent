import { constants, lstat, open } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { z } from 'zod';
import definitions from '../fixtures/cases.json' with { type: 'json' };
import documents from '../fixtures/documents.json' with { type: 'json' };
import { readEvalTimeline } from './eval-observation.mjs';
import { readTimeline } from './runtime/observe.mts';
import { readFixturePage, sha256, validateSource } from './artifacts/source.mts';
import { safeDirectory } from './storage/files.mts';

const schemaVersion = 'open-etf-eval-replay@1';
const caseIds = definitions.cases.map((row) => row.id);
const denominator = definitions.denominator;
const caseSetSha256 = sha256(JSON.stringify({ definitions, documents }));
const outcomes = ['success', 'partial', 'missing-evidence', 'failed', 'not-run'];
const runStatuses = ['completed', 'failed', 'cancelled', 'not-run'];
const artifactId = /^artifact:sha256:([a-f0-9]{64})$/;
const revisionId = /^revision:sha256:([a-f0-9]{64})$/;
const hash = /^[a-f0-9]{64}$/;
const kib = 1024;
const maxElapsedMs = 24 * 60 * 60 * 1000;
const semanticStatus = 'unreviewed';
const uint = (max) => z.number().int().min(0).max(max);
const status = (...values) => z.enum([...values, 'not-run']);
const toolCounts = z.strictObject({
  succeeded: uint(10000),
  rejected: uint(10000),
  failed: uint(10000),
  unknown: uint(10000),
  dispatched: uint(10000)
});
const rowSchema = z.strictObject({
  caseId: z.enum(caseIds),
  outcome: z.enum(outcomes),
  body: z.strictObject({
    status: status('verified', 'missing', 'invalid', 'unavailable'),
    bytes: uint(1024 * kib).nullable()
  }),
  charts: z.strictObject({
    status: status('verified', 'not-requested', 'invalid', 'unavailable'),
    verified: uint(16).nullable()
  }),
  citations: z.strictObject({
    status: status('verified', 'missing', 'invalid', 'unavailable'),
    verified: uint(64).nullable(),
    expected: uint(64),
    bodyBinding: status('verified', 'missing', 'invalid', 'unavailable')
  }),
  toolResults: z.strictObject({
    status: status('verified', 'issues', 'partial', 'unavailable'),
    counts: toolCounts.nullable()
  }),
  timing: z.strictObject({
    status: status('wall-clock', 'recorded-steps', 'unavailable'),
    wallMs: uint(maxElapsedMs).nullable(),
    modelMs: uint(maxElapsedMs).nullable(),
    toolMs: uint(maxElapsedMs).nullable(),
    stepCoverage: status('complete', 'partial', 'unavailable')
  }),
  failure: z.strictObject({
    runtime: status(
      'none',
      'cancelled',
      'timeout',
      'model',
      'tool',
      'delivery',
      'setup',
      'unknown',
      'execution'
    ),
    replay: status('none', 'body', 'evidence', 'chart', 'tool-results')
  })
});
const bundleSchema = z.strictObject({
  schemaVersion: z.literal(schemaVersion),
  caseSetSha256: z.literal(caseSetSha256),
  denominator: z.literal(denominator),
  modelCalls: z.literal(0),
  semanticStatus: z.literal(semanticStatus),
  cases: z.array(rowSchema).length(caseIds.length)
});
const invalid = () => new Error('INVALID_REPLAY_INPUT');
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);
const toolStatuses = ['succeeded', 'rejected', 'failed', 'unknown'];
const decoder = new TextDecoder('utf-8', { fatal: true });
const count = (value, max) =>
  Number.isSafeInteger(value) && value >= 0 && value <= max ? value : null;

async function readBytes(path, max) {
  await safeDirectory(dirname(path));
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > max) throw invalid();
    const bytes = Buffer.alloc(stat.size + 1);
    let at = 0;
    while (at < bytes.length) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at);
      if (!bytesRead) break;
      at += bytesRead;
    }
    if (at !== stat.size) throw invalid();
    return bytes.subarray(0, at);
  } finally {
    await file.close();
  }
}
const readJson = async (path, max) => JSON.parse(decoder.decode(await readBytes(path, max)));

function expectedSources(definition) {
  // T4 also requires a saved snapshot from both Atlas documents, without
  // specifying physical pages in the fixture's expected result.
  return definition.expected.sources ?? ['atlas-a', 'atlas-b'];
}

function recordedRunDirectory(run, artifactRoot) {
  return typeof run.runId === 'string' &&
    /^run-[A-Za-z0-9]{1,124}$/.test(run.runId) &&
    typeof run.directory === 'string' &&
    basename(run.directory) === run.runId
    ? join(artifactRoot, run.runId)
    : null;
}

async function usableRunDirectory(directory) {
  if (!directory) return false;
  try {
    await safeDirectory(directory);
    const artifacts = join(directory, 'artifacts');
    try {
      await safeDirectory(artifacts);
    } catch (error) {
      return error.code === 'ENOENT';
    }
    try {
      await lstat(join(artifacts, 'protection.json'));
    } catch (error) {
      return error.code === 'ENOENT';
    }
  } catch {
    return false;
  }
  return false;
}

async function inspectBody(directory, receipt) {
  if (!receipt) return { body: { status: 'missing', bytes: null }, text: null };
  if (
    !matches(hash, receipt.sha256) ||
    !matches(artifactId, receipt.artifactId) ||
    !count(receipt.bytes, 1024 * kib) ||
    receipt.path !== 'report.md' ||
    receipt.mediaType !== 'text/markdown; charset=utf-8'
  ) {
    return { body: { status: 'invalid', bytes: null }, text: null };
  }
  try {
    const bytes = await readBytes(join(directory, 'report.md'), 1024 * kib);
    const text = decoder.decode(bytes);
    const checksum = sha256(bytes);
    const reportId =
      'artifact:sha256:' +
      sha256(
        JSON.stringify({ sha256: checksum, format: 'markdown', mediaType: receipt.mediaType })
      );
    if (
      checksum !== receipt.sha256 ||
      bytes.length !== receipt.bytes ||
      reportId !== receipt.artifactId ||
      !text.trim()
    )
      throw invalid();
    return { body: { status: 'verified', bytes: bytes.length }, text };
  } catch (error) {
    return {
      body: { status: error.code === 'ENOENT' ? 'missing' : 'invalid', bytes: null },
      text: null
    };
  }
}

async function readRevision(directory, receipt) {
  if (
    !receipt ||
    !matches(revisionId, receipt.revisionId) ||
    !matches(artifactId, receipt.artifactId)
  )
    return { status: receipt ? 'invalid' : 'missing' };
  try {
    const file = receipt.revisionId.match(revisionId)[1] + '.json';
    const revision = await readJson(
      join(directory, 'artifacts', 'revisions', file),
      5 * 1024 * kib
    );
    const body = {
      schemaVersion: revision.schemaVersion,
      reportId: revision.reportId,
      attachmentIds: revision.attachmentIds,
      sources: revision.sources
    };
    if (
      body.schemaVersion !== 'open-etf-artifact-revision@1' ||
      revision.revisionId !== receipt.revisionId ||
      body.reportId !== receipt.artifactId ||
      Object.keys(revision).length !== 5 ||
      'revision:sha256:' + sha256(JSON.stringify(body)) !== revision.revisionId
    )
      throw invalid();
    return { status: 'verified', body };
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'invalid' };
  }
}

async function inspectCitations(revision, text, expected) {
  const unknown = { verified: null, expected: expected.length, bodyBinding: 'unavailable' };
  if (revision.status !== 'verified') return { status: revision.status, ...unknown };
  const { sources } = revision.body;
  if (!Array.isArray(sources) || sources.length > 64) return { status: 'invalid', ...unknown };
  const sectionAt = text?.lastIndexOf('\n\n## Acquired sources\n\n') ?? -1;
  const lines = sectionAt >= 0 ? text.slice(sectionAt).split('\n') : null;
  const matched = new Set();
  let invalidSource = false;
  let invalidBinding = false;
  for (const [index, raw] of sources.entries()) {
    try {
      const source = validateSource(raw);
      const key = expected.find(
        (value) => value === source.documentId || value === source.documentId + ':' + source.page
      );
      if (!key || matched.has(key)) throw invalid();
      const original = await readFixturePage({ documentId: source.documentId, page: source.page });
      if (
        source.sourceId !== original.sourceId ||
        source.sha256 !== original.sha256 ||
        source.name !== original.name ||
        source.version !== original.version
      )
        throw invalid();
      matched.add(key);
      const prefix = `- [${index + 1}] ${source.sourceId}: ${source.name}, version ${source.version}, physical page ${source.page}; SHA-256 ${source.sha256}; ResultRef `;
      if (lines && !lines.some((line) => line.startsWith(prefix))) invalidBinding = true;
    } catch {
      invalidSource = true;
    }
  }
  const bodyBinding = !text
    ? 'unavailable'
    : !lines
      ? 'missing'
      : invalidBinding
        ? 'invalid'
        : 'verified';
  const status = invalidSource
    ? 'invalid'
    : matched.size < expected.length
      ? 'missing'
      : bodyBinding;
  return { status, verified: matched.size, expected: expected.length, bodyBinding };
}

async function inspectCharts(directory, revision, receipt) {
  if (revision.status !== 'verified') return { status: 'unavailable', verified: null };
  const { attachmentIds } = revision.body;
  if (
    !Array.isArray(attachmentIds) ||
    attachmentIds.length > 16 ||
    new Set(attachmentIds).size !== attachmentIds.length ||
    attachmentIds.some((id) => !matches(artifactId, id) || id === receipt.artifactId) ||
    JSON.stringify(attachmentIds) !== JSON.stringify(receipt.attachmentIds)
  )
    return { status: 'invalid', verified: null };
  let verified = 0;
  let invalidChart = false;
  for (const id of attachmentIds) {
    try {
      const name = id.match(artifactId)[1] + '.json';
      const record = await readJson(join(directory, 'artifacts', 'records', name), 4 * kib);
      const { sha256: checksum, format, mediaType } = record;
      if (
        record.artifactId !== id ||
        !matches(hash, checksum) ||
        id !== 'artifact:sha256:' + sha256(JSON.stringify({ sha256: checksum, format, mediaType }))
      )
        throw invalid();
      if (format !== 'svg') continue;
      const bytes = await readBytes(
        join(directory, 'artifacts', 'objects', checksum + '.svg'),
        1024 * kib
      );
      const svg = decoder.decode(bytes);
      if (
        mediaType !== 'image/svg+xml; charset=utf-8' ||
        record.bytes !== bytes.length ||
        sha256(bytes) !== checksum ||
        !/^\s*<svg\s[^>]*xmlns=["']http:\/\/www\.w3\.org\/2000\/svg["'][^>]*>/i.test(svg) ||
        !/<\/svg>\s*$/i.test(svg) ||
        /<!DOCTYPE|<!ENTITY/i.test(svg)
      )
        throw invalid();
      verified++;
    } catch {
      invalidChart = true;
    }
  }
  return { status: invalidChart ? 'invalid' : verified ? 'verified' : 'not-requested', verified };
}

async function inspectTimeline(run, directory) {
  if (!(await lstat(join(directory, 'run.jsonl')).catch(() => null))?.isFile()) return {};
  return readEvalTimeline({ ...run, directory }, readTimeline);
}

function inspectToolResults(timeline) {
  if (!timeline.events) return { status: 'unavailable', counts: null };
  const counts = { succeeded: 0, rejected: 0, failed: 0, unknown: 0, dispatched: 0 };
  const seen = new Set();
  let incomplete = timeline.status !== 'available';
  for (const event of timeline.events) {
    if (event.type !== 'tool_result') continue;
    if (
      typeof event.dispatched !== 'boolean' ||
      !toolStatuses.includes(event.status) ||
      typeof event.callId !== 'string' ||
      seen.has(event.callId)
    ) {
      incomplete = true;
      continue;
    }
    seen.add(event.callId);
    counts[event.status]++;
    if (event.dispatched) counts.dispatched++;
  }
  const totalDispatched = timeline.events.at(-1)?.toolsDispatched;
  if (totalDispatched !== counts.dispatched) incomplete = true;
  return {
    status: incomplete
      ? 'partial'
      : counts.rejected || counts.failed || counts.unknown
        ? 'issues'
        : 'verified',
    counts
  };
}

function stepTime(events, types) {
  if (!events) return null;
  const selected = events.filter((event) => types.includes(event.type));
  if (!selected.length || selected.some((event) => event.durationMs === undefined)) return null;
  return count(
    Math.round(selected.reduce((sum, event) => sum + event.durationMs, 0)),
    maxElapsedMs
  );
}

function inspectTiming(run, timeline) {
  const wallMs = count(run.elapsedMs, maxElapsedMs);
  const modelMs = stepTime(timeline.events, ['model_proposal', 'summary_proposal']);
  const toolMs = stepTime(timeline.events, ['tool_result']);
  const status =
    wallMs !== null
      ? 'wall-clock'
      : modelMs !== null || toolMs !== null
        ? 'recorded-steps'
        : 'unavailable';
  const stepCoverage =
    modelMs === null && toolMs === null
      ? 'unavailable'
      : timeline.status === 'available'
        ? 'complete'
        : 'partial';
  return { status, wallMs, modelMs, toolMs, stepCoverage };
}

function runtimeFailure(run) {
  if (run.status === 'cancelled') return 'cancelled';
  if (run.code === 'RUN_SETUP_FAILED') return 'setup';
  if (run.code === 'TIMEOUT') return 'timeout';
  if (
    run.gatewayOutcome === 'unknown' ||
    ['OUTCOME_UNKNOWN', 'MODEL_OUTCOME_UNKNOWN', 'TOOL_OUTCOME_UNKNOWN'].includes(run.code)
  )
    return 'unknown';
  if (run.status === 'completed') return 'none';
  if (
    [
      'MODEL_FAILED',
      'MODEL_PROTOCOL_INVALID',
      'MODEL_REQUEST_FAILED',
      'MODEL_REQUEST_LIMIT',
      'MODEL_BUDGET_EXCEEDED',
      'ROUND_LIMIT'
    ].includes(run.code)
  )
    return 'model';
  if (['TOOL_FAILED', 'TOOL_REJECTED', 'TOOL_LIMIT', 'CORRECTION_LIMIT'].includes(run.code))
    return 'tool';
  if (['REPORT_REQUIRED', 'REPORT_ARTIFACT_REQUIRED', 'RESULT_READBACK_FAILED'].includes(run.code))
    return 'delivery';
  return 'execution';
}

function replayFailure({ body, charts, citations, toolResults }) {
  if (body.status === 'not-run') return 'not-run';
  if (body.status !== 'verified') return 'body';
  if (citations.status !== 'verified') return 'evidence';
  if (!['verified', 'not-requested'].includes(charts.status)) return 'chart';
  if (toolResults.status !== 'verified') return 'tool-results';
  return 'none';
}

function replayOutcome(runtime, replay) {
  if (replay === 'not-run') return 'not-run';
  if (replay === 'body') return 'failed';
  if (runtime !== 'none') return 'partial';
  if (replay === 'evidence') return 'missing-evidence';
  return replay === 'none' ? 'success' : 'partial';
}

async function replayCase(definition, run, artifactRoot) {
  const { id: caseId } = definition;
  const expected = expectedSources(definition);
  if (!run || run.status === 'not-run') {
    return {
      caseId,
      outcome: 'not-run',
      body: { status: 'not-run', bytes: null },
      charts: { status: 'not-run', verified: null },
      citations: {
        status: 'not-run',
        verified: null,
        expected: expected.length,
        bodyBinding: 'not-run'
      },
      toolResults: { status: 'not-run', counts: null },
      timing: {
        status: 'not-run',
        wallMs: null,
        modelMs: null,
        toolMs: null,
        stepCoverage: 'not-run'
      },
      failure: { runtime: 'not-run', replay: 'not-run' }
    };
  }
  const directory = recordedRunDirectory(run, artifactRoot);
  const readable = await usableRunDirectory(directory);
  const receipt = run.receipt;
  const [bodyRead, revision, timeline] = readable
    ? await Promise.all([
        inspectBody(directory, receipt),
        readRevision(directory, receipt),
        inspectTimeline(run, directory)
      ])
    : [{ body: { status: 'unavailable', bytes: null }, text: null }, { status: 'unavailable' }, {}];
  const { body, text } = bodyRead;
  const charts = await inspectCharts(directory, revision, receipt);
  const citations = await inspectCitations(revision, text, expected);
  const toolResults = inspectToolResults(timeline);
  const timing = inspectTiming(run, timeline);
  const replay = replayFailure({ body, charts, citations, toolResults });
  const runtime = runtimeFailure(run);
  const outcome = replayOutcome(runtime, replay);
  return {
    caseId,
    outcome,
    body,
    charts,
    citations,
    toolResults,
    timing,
    failure: { runtime, replay }
  };
}

function freezeBundle(cases) {
  return { schemaVersion, caseSetSha256, denominator, modelCalls: 0, semanticStatus, cases };
}

export async function replayEvaluation(input, artifactRoot) {
  const path = resolve(input);
  const fixture = await readJson(path, 2 * 1024 * kib);
  if (
    !Array.isArray(fixture?.cases) ||
    fixture.cases.length > denominator ||
    (fixture.mode !== undefined && fixture.mode !== 'fixture') ||
    (fixture.denominator !== undefined && fixture.denominator !== denominator)
  )
    throw invalid();
  const rows = new Map();
  const runIds = new Set();
  for (const row of fixture.cases) {
    if (!caseIds.includes(row?.caseId) || !runStatuses.includes(row.status) || rows.has(row.caseId))
      throw invalid();
    if (row.status !== 'not-run' && recordedRunDirectory(row, '.')) {
      if (runIds.has(row.runId)) throw invalid();
      runIds.add(row.runId);
    }
    rows.set(row.caseId, row);
  }
  const root =
    artifactRoot === undefined ? join(dirname(path), 'artifacts') : resolve(artifactRoot);
  const cases = [];
  for (const definition of definitions.cases)
    cases.push(await replayCase(definition, rows.get(definition.id), root));
  return freezeBundle(cases);
}

async function readBundle(path) {
  const result = bundleSchema.safeParse(await readJson(resolve(path), 128 * kib));
  if (
    !result.success ||
    result.data.cases.some((row, index) => {
      const { runtime, replay } = row.failure;
      if (
        row.caseId !== caseIds[index] ||
        replay !== replayFailure(row) ||
        row.outcome !== replayOutcome(runtime, replay)
      )
        return true;
      const notRun = row.outcome === 'not-run';
      return (
        (runtime === 'not-run') !== notRun ||
        [row.body, row.charts, row.citations, row.toolResults, row.timing].some(
          (metric) => (metric.status === 'not-run') !== notRun
        ) ||
        (row.body.status === 'verified') !== row.body.bytes > 0 ||
        (row.citations.status === 'verified' &&
          (row.citations.bodyBinding !== 'verified' ||
            row.citations.verified !== row.citations.expected)) ||
        (row.charts.status === 'verified' && !(row.charts.verified > 0)) ||
        (row.toolResults.status === 'verified' && row.toolResults.counts === null) ||
        (row.timing.status === 'wall-clock') !== (row.timing.wallMs !== null)
      );
    })
  )
    throw invalid();
  return result.data;
}

const dimensions = ['body', 'charts', 'citations', 'toolResults', 'timing', 'failure'];
function compareDimension(name, baseline, candidate, comparable) {
  if (!comparable) return { baseline, candidate, change: 'not-comparable' };
  let change = JSON.stringify(baseline) === JSON.stringify(candidate) ? 'unchanged' : 'changed';
  if (baseline.status === 'verified' && candidate.status !== 'verified') change = 'regression';
  if (name === 'charts' && baseline.status === 'verified' && candidate.verified < baseline.verified)
    change = 'regression';
  return { baseline, candidate, change };
}

export async function compareEvaluationReplays(baselinePath, candidatePath) {
  const [baseline, candidate] = await Promise.all([
    readBundle(baselinePath),
    readBundle(candidatePath)
  ]);
  const cases = baseline.cases.map((before, index) => {
    const after = candidate.cases[index];
    const comparable = before.outcome !== 'not-run' && after.outcome !== 'not-run';
    const movement = outcomes.indexOf(after.outcome) - outcomes.indexOf(before.outcome);
    const compared = Object.fromEntries(
      dimensions.map((name) => [
        name,
        compareDimension(name, before[name], after[name], comparable)
      ])
    );
    const regressed =
      movement > 0 || Object.values(compared).some((value) => value.change === 'regression');
    const change = !comparable
      ? 'not-comparable'
      : regressed
        ? 'regression'
        : movement < 0
          ? 'improvement'
          : 'unchanged';
    return {
      caseId: before.caseId,
      baseline: before.outcome,
      candidate: after.outcome,
      change,
      dimensions: compared
    };
  });
  const comparable = cases.filter((row) => row.change !== 'not-comparable').length;
  const coverage = comparable === denominator ? 'complete' : comparable > 0 ? 'partial' : 'none';
  return {
    schemaVersion: 'open-etf-eval-replay-comparison@1',
    caseSetSha256,
    denominator,
    modelCalls: 0,
    semanticStatus,
    comparable,
    coverage,
    cases
  };
}

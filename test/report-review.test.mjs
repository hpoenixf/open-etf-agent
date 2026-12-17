import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve } from 'node:path';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { runSpecialistDemo } from '../src/specialist-demo.mjs';
import {
  prepareReportReview,
  submitReportReview,
  executeReportReview,
  readReportReview,
  cancelReportReview
} from '../src/artifacts/review.mts';
async function setup() {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/report-review-'));
  const original = await runSpecialistDemo({ directory: directory + '/source' });
  const request = await prepareReportReview({
    sourceDirectory: original.directory,
    revisionId: original.receipt.revisionId,
    requestId: 'test-review'
  });
  return { directory, original, request };
}
const gateway = (text) => ({
  mode: 'fixture',
  next: async () => ({ kind: 'final', text: JSON.stringify(text) })
});
const advice = {
  findings: [],
  unchecked: ['No semantic claim checking in this synthetic fixture.']
};
test('review submits without dispatch, executes once, reads immutable original and never republishes', async () => {
  const { directory, original, request } = await setup();
  let calls = 0;
  const g = {
    mode: 'fixture',
    next: async () => {
      calls++;
      return { kind: 'final', text: JSON.stringify(advice) };
    }
  };
  const artifacts = await openArtifactStore({ directory: original.directory, readOnly: true });
  const beforeRevisions = await artifacts.listRevisions();
  const beforeReport = await artifacts.read(request.packet.report.artifactId);
  const receipt = await submitReportReview({ directory: directory + '/review', request });
  assert.equal(calls, 0);
  const result = await executeReportReview({
    directory: directory + '/review',
    runId: receipt.runId,
    gateway: g
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.authority, 'advisory-only');
  assert.equal(result.originalResult, JSON.stringify(advice));
  assert.equal(result.rootUsage.model, 1);
  assert.deepEqual(
    await readReportReview({ directory: directory + '/review', runId: receipt.runId }),
    result
  );
  await executeReportReview({ directory: directory + '/review', runId: receipt.runId, gateway: g });
  assert.equal(calls, 1);
  assert.deepEqual(await artifacts.listRevisions(), beforeRevisions);
  assert.deepEqual(
    (await artifacts.read(request.packet.report.artifactId)).bytes,
    beforeReport.bytes
  );
});
test('invalid output is retained but not accepted as findings', async () => {
  const { directory, request } = await setup();
  const { runId } = await submitReportReview({ directory, request });
  const r = await executeReportReview({
    directory,
    runId,
    gateway: gateway({ findings: [{ quote: 'invented' }], unchecked: [] })
  });
  assert.equal(r.status, 'failed');
  assert.equal(r.code, 'INVALID_REVIEW_RESPONSE');
  assert.match(r.originalResult, /invented/);
  assert.equal(r.runtimeStatus, 'completed');
});
test('request identity collision cannot change frozen revision or request scope', async () => {
  const { directory, request } = await setup();
  await submitReportReview({ directory, request });
  const changed = structuredClone(request);
  changed.packet.report.text += ' changed';
  await assert.rejects(submitReportReview({ directory, request: changed }));
});
test('cancel before execution has no gateway request and remains cancelled', async () => {
  const { directory, request } = await setup();
  const { runId } = await submitReportReview({ directory, request });
  await cancelReportReview({ directory, runId });
  let calls = 0;
  const r = await executeReportReview({
    directory,
    runId,
    gateway: {
      mode: 'fixture',
      next: async () => {
        calls++;
        throw Error('unexpected');
      }
    }
  });
  assert.equal(calls, 0);
  assert.equal(r.status, 'cancelled');
});
test('tool proposals have no execution capability', async () => {
  const { directory, request } = await setup();
  const { runId } = await submitReportReview({ directory, request });
  const r = await executeReportReview({
    directory,
    runId,
    gateway: {
      mode: 'fixture',
      next: async () => ({
        kind: 'calls',
        calls: [
          { id: 'evil', name: 'save_report', arguments: { text: 'overwrite', sourceIds: [] } }
        ]
      })
    }
  });
  assert.equal(r.status, 'failed');
  assert.equal(r.originalOutcome.receipt, null);
});

test('unknown gateway settlement survives reread and does not replay', async () => {
  const { directory, request } = await setup();
  const { runId } = await submitReportReview({ directory, request });
  let calls = 0;
  const g = {
    mode: 'fixture',
    next: async () => {
      calls++;
      throw Error('provider disconnected after dispatch');
    }
  };
  const r = await executeReportReview({ directory, runId, gateway: g });
  assert.equal(r.status, 'unknown');
  assert.equal(r.settlementUnknown, true);
  await executeReportReview({ directory, runId, gateway: g });
  assert.equal(calls, 1);
  assert.equal((await readReportReview({ directory, runId })).status, 'unknown');
});
test('response quote uses UTF16 coordinates and must resolve evidence to this revision', async () => {
  const { request } = await setup();
  const { validateReportReviewResponse } = await import('../src/artifacts/review.mts');
  const source = request.packet.revision.sources[0];
  const quote = request.packet.report.text.slice(0, 10);
  const good = {
    findings: [
      {
        quote,
        start: 0,
        end: quote.length,
        kind: 'fact',
        materialSupport: 'unknown',
        citationCorrespondence: 'unknown',
        reason: 'synthetic',
        evidence: [{ sourceId: source.sourceId, quote: source.text.slice(0, 10) }],
        uncertainty: 'unchecked'
      }
    ],
    unchecked: []
  };
  assert.equal(validateReportReviewResponse(JSON.stringify(good), request).findings.length, 1);
  good.findings[0].start = 1;
  assert.throws(() => validateReportReviewResponse(JSON.stringify(good), request));
  good.findings[0].start = 0;
  good.findings[0].evidence[0].sourceId = 'invented';
  assert.throws(() => validateReportReviewResponse(JSON.stringify(good), request));
  const unicode = structuredClone(request);
  unicode.packet.report.text = '😀中文 report';
  good.findings[0] = { ...good.findings[0], quote: '中文', start: 2, end: 4, evidence: [] };
  assert.equal(validateReportReviewResponse(JSON.stringify(good), unicode).findings.length, 1);
  good.findings[0].start = 1;
  assert.throws(() => validateReportReviewResponse(JSON.stringify(good), unicode));

  const windowsNewline = structuredClone(request);
  windowsNewline.packet.report.text = '首行\r\n😀第二行';
  good.findings[0] = { ...good.findings[0], quote: '第二行', start: 6, end: 9 };
  const [finding] = validateReportReviewResponse(JSON.stringify(good), windowsNewline).findings;
  assert.deepEqual([finding.quote, finding.start, finding.end], ['第二行', 6, 9]);

  // Counting CRLF as one UTF-16 code unit shifts the quote one position left.
  good.findings[0] = { ...good.findings[0], start: 5, end: 8 };
  assert.throws(() => validateReportReviewResponse(JSON.stringify(good), windowsNewline));
});
test('bounded input rejects instead of silently trimming', async () => {
  const { request } = await setup();
  const { validateReportReviewRequest } = await import('../src/artifacts/review.mts');
  request.packet.report.text = 'x'.repeat(49000);
  assert.throws(() => validateReportReviewRequest(request), /REVIEW_INPUT_TOO_LARGE/);
});
test('protected artifact root cannot be read as an ordinary review source', async () => {
  const { directory } = await setup();
  const target = directory + '/protected';
  await mkdir(target);
  await openArtifactStore({
    directory: target,
    protection: {
      profile: 'document-revocation@1',
      authorityId: 'a',
      libraryId: 'b',
      rootId: 'r',
      runId: 'r'
    }
  });
  await assert.rejects(
    prepareReportReview({
      sourceDirectory: target,
      revisionId: 'revision:sha256:' + '0'.repeat(64),
      requestId: 'protected'
    }),
    /INVALID_PROTECTED_OUTPUT/
  );
});
test('ten semantic seeds fit artifact requests and preserve scripted findings without proving efficacy', async () => {
  const { readFile } = await import('node:fs/promises');
  const { readCatalogPage } = await import('../src/artifacts/source.mts');
  const cases = JSON.parse(
    await readFile(new URL('../fixtures/report-review-cases.json', import.meta.url), 'utf8')
  ).cases;
  assert.equal(cases.length, 10);
  for (const c of cases) {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/review-cohort-'));
    const source = readCatalogPage(
      {
        schemaVersion: 'document-catalog@1',
        id: c.id,
        documents: [
          { id: 'synthetic', name: 'Synthetic original', version: 'v1', pages: [c.source] }
        ]
      },
      { documentId: 'synthetic', page: 1 }
    );
    const store = await openArtifactStore({ directory });
    const report = await store.put({ format: 'markdown', content: c.report });
    const revision = await store.revise({ reportId: report.artifactId, sources: [source] });
    const request = await prepareReportReview({
      sourceDirectory: directory,
      revisionId: revision.revisionId,
      requestId: c.id
    });
    const receipt = await submitReportReview({ directory: directory + '/review', request });
    const synthetic = {
      findings: [
        {
          quote: c.report,
          start: 0,
          end: c.report.length,
          kind: 'fact',
          materialSupport: c.expected,
          citationCorrespondence: 'unknown',
          reason: c.check,
          evidence: [{ sourceId: source.sourceId, quote: c.source }],
          uncertainty: 'Synthetic scripted output; not a model efficacy result.'
        }
      ],
      unchecked: ['All semantic quality requires a real independent review.']
    };
    const result = await executeReportReview({
      directory: directory + '/review',
      runId: receipt.runId,
      gateway: gateway(synthetic)
    });
    assert.equal(result.status, 'completed', c.id);
    assert.equal(result.findings[0].materialSupport, c.expected);
    assert.equal(result.semanticStatus, 'unreviewed');
  }
});
test('same request ID refuses a different fully valid artifact revision', async () => {
  const { directory, request, original } = await setup();
  await submitReportReview({ directory, request });
  const artifacts = await openArtifactStore({ directory: original.directory });
  const report = await artifacts.put({
    format: 'markdown',
    content: '# Changed revision\nA new claim.'
  });
  const revision = await artifacts.revise({
    reportId: report.artifactId,
    sources: request.packet.revision.sources
  });
  const second = await prepareReportReview({
    sourceDirectory: original.directory,
    revisionId: revision.revisionId,
    requestId: request.requestId
  });
  await assert.rejects(submitReportReview({ directory, request: second }), /RUN_BINDINGS_MISMATCH/);
});
test('real Gateway protocol and shared Admission owner execute with offline transport, never a private review budget', async () => {
  const { directory, request } = await setup();
  const { openSession } = await import('../src/session/owner.mts');
  const { createSharedAdmission } = await import('../src/admission/owner.mts');
  const { createChatGateway } = await import('../src/providers/chat.mts');
  const binding = {
    mode: 'live',
    provider: 'offline',
    protocol: 'chat-completions',
    model: 'synthetic',
    version: '1'
  };
  const { runId } = await submitReportReview({ directory, request, gatewayBinding: binding });
  const session = await openSession({ directory }),
    admission = await createSharedAdmission({
      directory: directory + '/admission',
      routeId: 'synthetic'
    });
  let calls = 0;
  try {
    const native = createChatGateway({
      endpoint: 'https://synthetic.invalid/chat/completions',
      model: 'synthetic',
      apiKey: 'synthetic-not-secret',
      authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
      fetchImpl: async (_url, options) => {
        calls++;
        const body = JSON.parse(options.body);
        assert.ok(!body.tools || body.tools.length === 0);
        return new Response(
          JSON.stringify({
            choices: [
              {
                finish_reason: 'stop',
                message: { role: 'assistant', content: JSON.stringify(advice) }
              }
            ]
          }),
          { status: 200 }
        );
      }
    });
    const g = admission.wrap(native, { session, runId });
    const result = await executeReportReview({
      directory,
      runId,
      gatewayFactory: ({ session }) => ({ gateway: admission.wrap(native, { session, runId }) }),
      gatewayBinding: binding
    });
    assert.equal(result.status, 'completed');
    assert.equal(result.rootUsage.model, 1);
    assert.equal(calls, 1);
    assert.equal(admission.snapshot().requests[0].state, 'completed');
    await executeReportReview({
      directory,
      runId,
      gatewayFactory: ({ session }) => ({ gateway: admission.wrap(native, { session, runId }) }),
      gatewayBinding: binding
    });
    assert.equal(calls, 1);
  } finally {
    admission.close();
    session.close();
  }
});
test('host-results@3 retains a complete report larger than legacy question bound; encoded capacity refuses before dispatch', async () => {
  const { directory, request, original } = await setup();
  const artifacts = await openArtifactStore({ directory: original.directory });
  const text = '# Long original\n' + 'Precise claim with source conditions. '.repeat(600);
  const report = await artifacts.put({ format: 'markdown', content: text });
  const revision = await artifacts.revise({
    reportId: report.artifactId,
    sources: request.packet.revision.sources
  });
  const large = await prepareReportReview({
    sourceDirectory: original.directory,
    revisionId: revision.revisionId,
    requestId: 'large'
  });
  const receipt = await submitReportReview({ directory, request: large });
  let calls = 0;
  const success = await executeReportReview({
    directory,
    runId: receipt.runId,
    gateway: {
      mode: 'fixture',
      next: async ({ messages }) => {
        calls++;
        assert.ok(messages[0].content.includes(text.replaceAll('\n', '\\n')));
        return { kind: 'final', text: JSON.stringify(advice) };
      }
    }
  });
  assert.equal(success.status, 'completed');
  assert.equal(calls, 1);
  const small = await submitReportReview({
    directory,
    request: { ...large, requestId: 'small-budget' }
  });
  const failure = await executeReportReview({
    directory,
    runId: small.runId,
    gateway: {
      mode: 'fixture',
      inputBudget: { maxBytes: 1000, measure: (v) => Buffer.byteLength(JSON.stringify(v)) },
      next: async () => {
        calls++;
        throw Error('should not dispatch');
      }
    }
  });
  assert.equal(failure.code, 'CONTEXT_CAPACITY_EXCEEDED');
  assert.equal(calls, 1);
  assert.equal(failure.rootUsage.model, 0);
});
test('v026 Web original identity and static-text gaps survive review and cannot be stripped', async () => {
  const { sha256, readCatalogPage } = await import('../src/artifacts/source.mts');
  const { normalizeWebProvenance, webDocumentIdentity } =
    await import('../src/artifacts/web-source.mts');
  const { validateReportReviewRequest } = await import('../src/artifacts/review.mts');
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/review-web-'));
  const text = 'The annual fee is 0.20%.',
    raw = Buffer.from('<html><body>' + text + '</body></html>');
  const web = normalizeWebProvenance({
    schemaVersion: 'web-source@1',
    acquisitionId: 'synthetic-review-acquisition',
    projectId: 'synthetic-review-project',
    baseManifestSha256: null,
    admissionSha256: '1'.repeat(64),
    transportSha256: '2'.repeat(64),
    requestedUrl: 'https://example.org/fund',
    finalUrl: 'https://example.org/fund',
    retrievedAt: '2026-11-10T00:00:00.000Z',
    originalSha256: sha256(raw),
    originalBytes: raw.length,
    originalMediaType: 'text/html',
    extraction: {
      profile: 'static-html-parse5@8.1.0',
      coverage: 'static-text-only',
      visualInspection: 'not-performed'
    },
    pageMap: [{ page: 1, sha256: sha256(text), bytes: Buffer.byteLength(text) }]
  });
  const doc = {
    ...webDocumentIdentity(web),
    name: 'Synthetic Web source',
    pages: [text],
    web,
    originalBase64: raw.toString('base64')
  };
  const source = readCatalogPage(
    { schemaVersion: 'document-catalog@2', id: 'web-review', documents: [doc] },
    { documentId: doc.id, page: 1 }
  );
  const artifacts = await openArtifactStore({ directory }),
    attachment = await artifacts.put({ format: 'web-original', content: raw }),
    report = await artifacts.put({ format: 'markdown', content: text });
  const revision = await artifacts.revise({
    reportId: report.artifactId,
    attachmentIds: [attachment.artifactId],
    sources: [source]
  });
  const request = await prepareReportReview({
    sourceDirectory: directory,
    revisionId: revision.revisionId,
    requestId: 'web'
  });
  assert.equal(request.packet.revision.sources[0].web.transportSha256, web.transportSha256);
  assert.equal(request.packet.gaps.length, 2);
  const stripped = structuredClone(request);
  stripped.packet.gaps = [];
  stripped.packetHash = sha256(JSON.stringify(stripped.packet));
  assert.throws(() => validateReportReviewRequest(stripped), /REVIEW_COVERAGE_MISMATCH/);
  const { runId } = await submitReportReview({ directory: directory + '/review', request });
  const result = await executeReportReview({
    directory: directory + '/review',
    runId,
    gateway: gateway(advice)
  });
  assert.deepEqual(result.gaps, request.packet.gaps);
  assert.equal(result.status, 'completed');
});

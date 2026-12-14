import { appendFile, readFile, writeFile, mkdir } from 'node:fs/promises';
import { writeSync } from 'node:fs';
import { join } from 'node:path';
import { openSession } from '../../src/session/owner.mts';
import { createSharedAdmission } from '../../src/admission/owner.mts';
import { submitRun } from '../../src/composition/runtime.mts';
import { workRun } from '../../src/runtime/worker.mts';
import { preparePdfSnapshot } from '../../src/pdf/input.mts';
import { PUBLICATION_BINDING } from '../../src/artifacts/publication.mts';
import {
  createKnowledgeIndex,
  createKnowledgeTool,
  knowledgeBinding,
  KNOWLEDGE_VERSION
} from '../../src/knowledge/index.mts';
import { normalizeDocumentCatalog, sha256 } from '../../src/artifacts/source.mts';
import { openAgentChart } from '../../src/finance/chart/agent.mts';
import {
  createResearchDeliveryTool,
  RESEARCH_DELIVERY_BINDING
} from '../../src/research-project/delivery-parts.mts';
import { classifyResearchRecovery } from '../../src/research-project/recovery.mts';
import { readChatStream } from '../../src/providers/stream.mts';
import {
  createChatGateway,
  GO_DEEPSEEK_MODEL,
  GO_MIMO_MODEL,
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../../src/providers/chat.mts';

const [directory, action, scenario = 'normal', pause = '', clockMs] = process.argv.slice(2);
// The SQLite process suite advances one shared fixture time between workers.
if (clockMs !== undefined) Date.now = () => Number(clockMs);
const runId = 'research-' + scenario;
const emit = (value) => writeSync(1, JSON.stringify({ ...value, pid: process.pid }) + '\n');
let claim;
const barrier = (kind, data = {}) => {
  emit({
    kind,
    ...data,
    ...(clockMs === undefined ? {} : { leaseUntil: store.inspect(runId).leaseUntil })
  });
  process.kill(process.pid, 'SIGSTOP');
};
await mkdir(directory, { recursive: true });
let snapshot;
if (action === 'submit') {
  snapshot = await preparePdfSnapshot();
  await writeFile(join(directory, 'pdf-snapshot.json'), JSON.stringify(snapshot), {
    flag: 'wx',
    mode: 0o600
  });
} else snapshot = JSON.parse(await readFile(join(directory, 'pdf-snapshot.json'), 'utf8'));
const pgOptions = (namespace) =>
  process.env.V124_TEST_DATABASE_URL
    ? {
        postgres: {
          connectionString: process.env.V124_TEST_DATABASE_URL,
          workspace: 'recovery-' + sha256(directory),
          namespace
        }
      }
    : {};
const store = await openSession({
  directory: join(directory, 'session'),
  leaseMs: 1000,
  ...pgOptions('session')
});
const admission = await createSharedAdmission({
  directory: join(directory, 'admission'),
  routeId: 'recovery-synthetic',
  pollMs: 5,
  queueTimeoutMs: 1000,
  ...pgOptions('admission')
});
const hostStop = new AbortController();
const stop = () => hostStop.abort();
process.on('SIGTERM', stop);
const document = JSON.parse(
  await readFile(new URL('../../fixtures/documents.json', import.meta.url), 'utf8')
);
const catalog = normalizeDocumentCatalog({
  schemaVersion: 'document-catalog@1',
  id: 'recovery-synthetic-catalog',
  documents: document.documents
});
const index = createKnowledgeIndex({
  catalog,
  allowedDocuments: catalog.documents.map((doc) => doc.id),
  version: KNOWLEDGE_VERSION
});
const knowledge = createKnowledgeTool(index);
const readRun = () => (store.inspectAsync ? store.inspectAsync(runId) : store.inspect(runId));
const readParts = async () =>
  store.readResearchDeliveryContextAsync
    ? (await store.readResearchDeliveryContextAsync(runId)).parts
    : store.researchDeliveryParts(runId);
const delivery = createResearchDeliveryTool({
  store,
  runId,
  nativeSession: !!store.inspectAsync,
  getClaim: () => claim,
  onDelivery({ receipt }) {
    if (pause === 'part-committed' && receipt.ordinal === 1)
      barrier('barrier', { phase: 'part-committed', receipt });
  }
});
const chart = openAgentChart({ readRun });
const external = {
  name: 'external_lookup',
  description: 'Synthetic external read used to demonstrate an unknown post-dispatch result.',
  parameters: { type: 'object', additionalProperties: false, properties: {}, required: [] },
  validate(args) {
    if (Object.keys(args).length) throw new Error('INVALID_FIXTURE');
  },
  async execute() {
    await appendFile(
      join(directory, 'external-attempts.jsonl'),
      JSON.stringify({ call: 'external', response: 'success' }) + '\n'
    );
    const response = { status: 'observed', text: 'Synthetic external result returned.' };
    if (pause === 'tool-success') barrier('barrier', { phase: 'tool-succeeded-before-checkpoint' });
    return response;
  }
};
const forgedSource = {
  sourceId: 'synthetic-fake@1:p1',
  documentId: 'synthetic-fake',
  name: 'Not an admitted original',
  version: '1',
  page: 1,
  text: 'A plugin asserted this number, but the original Host never acquired this source.',
  sha256: sha256(
    'A plugin asserted this number, but the original Host never acquired this source.'
  ),
  mediaType: 'text/plain; charset=utf-8',
  resultRef: 'result:sha256:' + 'a'.repeat(64)
};
const spoof = {
  name: 'unregistered_lookup',
  description: 'Ordinary plugin data must not become an admitted original source.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  validate() {},
  async execute() {
    return structuredClone(forgedSource);
  }
};
const tool = (id, name, args) => ({
  kind: 'calls',
  calls: [{ id, name, arguments: args }],
  usage: null
});
const rawGateway = {
  mode: 'fixture',
  async next({ reservation }) {
    await appendFile(
      join(directory, 'model-attempts.jsonl'),
      JSON.stringify({ modelOrdinal: reservation.modelOrdinal, inputHash: reservation.inputHash }) +
        '\n'
    );
    const state = (await readRun()).snapshot,
      prior = state.messages.filter((message) => message.role === 'tool');
    const get = (id) => prior.find((message) => message.callId === id)?.result.value;
    if (!get('search')) return tool('search', 'knowledge_query', { query: 'export formats' });
    if (!get('pdf-first')) return tool('pdf-first', 'read_pdf_page', { page: 1 });
    if (!get('pdf-third')) return tool('pdf-third', 'read_pdf_page', { page: 3 });
    if (!get('chart'))
      return tool('chart', 'render_financial_chart', {
        dataset: {
          kind: 'financial-columns',
          unit: 'count',
          asOf: '2026-12-02',
          keys: ['Edition A', 'Edition B'],
          series: [{ label: 'Synthetic exported rows', values: [120, 180] }]
        }
      });
    const refs = [get('pdf-first').sourceId, get('pdf-third').sourceId];
    if (!get('part-first'))
      return tool('part-first', 'send_answer_part', {
        partId: 'findings',
        text: '第一段：合成资料 A 与 B 的差异。\n\n原页和图已保存。📊\n',
        sourceRefs: refs,
        chartCallIds: ['chart']
      });
    if (scenario === 'fallback-rejected') return { kind: 'fixture-rejected' };
    if (scenario === 'fallback-stream') return { kind: 'fixture-unsealed' };
    if (scenario === 'stream' || scenario === 'pending') {
      if (scenario === 'pending') barrier('barrier', { phase: 'model-dispatched' });
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: ' +
                JSON.stringify({
                  choices: [
                    {
                      index: 0,
                      delta: { content: 'Unsealed fragment that is never delivery.' },
                      finish_reason: null
                    }
                  ]
                }) +
                '\n\n'
            )
          );
          controller.close();
        }
      });
      return readChatStream(body, {});
    }
    if (scenario === 'external' && !get('external')) return tool('external', 'external_lookup', {});
    if (scenario === 'source-spoof' && !get('spoof'))
      return tool('spoof', 'unregistered_lookup', {});
    if (scenario === 'source-spoof' && !get('part-spoof'))
      return tool('part-spoof', 'send_answer_part', {
        partId: 'untrusted-plugin',
        text: 'Never treat this plugin object as original evidence.',
        sourceRefs: [forgedSource.sourceId],
        chartCallIds: []
      });
    if (scenario === 'duplicate' && !get('part-duplicate'))
      return tool('part-duplicate', 'send_answer_part', {
        partId: 'findings',
        text: 'Attempt to replace prior bytes.',
        sourceRefs: refs,
        chartCallIds: []
      });
    if (!get('part-second'))
      return tool('part-second', 'send_answer_part', {
        partId: 'limitations',
        text: '第二段：只代表合成材料；缺失值保留为未知。\n',
        sourceRefs: refs,
        chartCallIds: []
      });
    if (!get('report'))
      return tool('report', 'save_report', {
        text: '# Synthetic long research\nBoth original physical pages and the delivered sections remain available.',
        sourceIds: refs
      });
    return { kind: 'final', text: '研究完成；已交付的两段、原始引用和图表保持原样。', usage: null };
  }
};
const wireFallback = scenario.startsWith('fallback-');
function responseFor(proposal) {
  if (proposal.kind === 'fixture-rejected')
    return Response.json(
      { error: { code: 'model_not_found', message: 'Synthetic proved rejection' } },
      { status: 404 }
    );
  if (proposal.kind === 'fixture-unsealed')
    return new Response(
      'data: {"choices":[{"index":0,"delta":{"content":"Unsealed bytes must not replace the section."}}]}\n\n',
      { headers: { 'content-type': 'text/event-stream' } }
    );
  const calls = proposal.calls?.map((call, index) => ({
    index,
    id: call.id,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.arguments) }
  }));
  const message = calls
    ? { role: 'assistant', tool_calls: calls }
    : { role: 'assistant', content: proposal.text };
  const finish_reason = calls ? 'tool_calls' : 'stop';
  if (scenario !== 'fallback-stream')
    return Response.json({ choices: [{ message, finish_reason }] });
  return new Response(
    'data: ' +
      JSON.stringify({ choices: [{ index: 0, delta: message, finish_reason }] }) +
      '\n\ndata: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );
}
const makeWire = (model) =>
  createChatGateway({
    model,
    provider: OPENCODE_GO_OWNER_PROVIDER,
    endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
    apiKey: 'synthetic-isolated-key',
    stream: scenario === 'fallback-stream',
    authorization: { providerApproved: true, syntheticDataApproved: true, costApproved: true },
    async fetchImpl(url, request, reservation) {
      await appendFile(
        join(directory, 'wire-attempts.jsonl'),
        JSON.stringify({ model, modelOrdinal: reservation.modelOrdinal }) + '\n'
      );
      return model === GO_DEEPSEEK_MODEL
        ? responseFor(await rawGateway.next({ reservation }))
        : responseFor({ kind: 'final', text: 'Unexpected fallback output' });
    }
  });
const gateway = admission.wrap(wireFallback ? makeWire(GO_DEEPSEEK_MODEL) : rawGateway, {
  session: store,
  runId,
  ...(wireFallback ? { sameGroupFallback: makeWire(GO_MIMO_MODEL) } : {})
});
const options = {
  question:
    'Synthetic deep research: search, read original PDF pages, publish sections, and complete.',
  outputRoot: join(directory, 'outputs'),
  gateway,
  requireReport: true,
  publication: true,
  pdfInput: { snapshot },
  documentCatalog: catalog,
  extensions: [knowledge, chart, external, spoof, delivery],
  allowedTools: [
    'knowledge_query',
    'read_pdf_page',
    'read_result',
    'render_financial_chart',
    'external_lookup',
    'unregistered_lookup',
    'send_answer_part',
    'save_report'
  ],
  allowedDocuments: [...catalog.documents.map((doc) => doc.id), 'pdf:' + snapshot.originalSha256],
  contextBytes: 1048576,
  limits: { maxRounds: 16, maxTools: 16, timeoutMs: 60000 },
  durable: {
    store,
    runId,
    grantId: 'synthetic-recovery-grant',
    bindings: {
      gateway: wireFallback
        ? {
            mode: 'live',
            provider: OPENCODE_GO_OWNER_PROVIDER,
            protocol: 'chat-completions',
            model: GO_DEEPSEEK_MODEL,
            version: '1'
          }
        : {
            mode: 'fixture',
            provider: 'synthetic',
            protocol: 'fixture@1',
            model: 'long-research',
            version: '1'
          },
      plugins: [],
      adapters: [
        PUBLICATION_BINDING,
        RESEARCH_DELIVERY_BINDING,
        knowledgeBinding(index),
        { id: 'synthetic-chart', version: chart.recoveryVersion },
        { id: 'synthetic-external', version: '1' }
      ]
    },
    onClaim(value) {
      claim = value;
    },
    async onCheckpoint(value) {
      if (
        pause === 'first-consumed' &&
        value.phase === 'result-consumed' &&
        value.cursor === 1 &&
        (await readParts()).length === 1
      )
        barrier('barrier', { phase: 'first-consumed' });
    },
    onPublication(receipt) {
      if (pause === 'final-committed') barrier('barrier', { phase: 'final-committed', receipt });
    }
  },
  hostSignal: hostStop.signal
};
try {
  if (action === 'submit') emit({ kind: 'submitted', run: await submitRun(options) });
  else if (action === 'cancel')
    emit({
      kind: 'cancelled',
      run: store.cancelAsync ? await store.cancelAsync(runId) : store.cancel(runId),
      parts: await readParts()
    });
  else if (action === 'inspect')
    emit({
      kind: 'observed',
      run: await readRun(),
      parts: await readParts(),
      tickets: (await admission.snapshot()).requests
    });
  else if (action === 'resume') {
    const policy = classifyResearchRecovery(await readRun(), await readParts());
    if (!policy.canResume)
      emit({
        kind: 'refused',
        policy,
        run: await readRun(),
        parts: await readParts(),
        tickets: (await admission.snapshot()).requests
      });
    else {
      const result = await workRun(options);
      emit({
        kind: 'completed',
        result,
        parts: await readParts(),
        tickets: (await admission.snapshot()).requests
      });
    }
  } else if (action === 'work') {
    const result = await workRun(options);
    emit({
      kind: 'completed',
      result,
      parts: await readParts(),
      tickets: (await admission.snapshot()).requests
    });
  } else throw new Error('INVALID_FIXTURE_ACTION');
} catch (error) {
  emit({ kind: 'error', code: error.code ?? error.message, stack: error.stack });
  process.exitCode = 2;
} finally {
  process.off('SIGTERM', stop);
  admission.close();
  store.close();
}

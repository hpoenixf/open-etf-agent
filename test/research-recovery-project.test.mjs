import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareGuiLiveConfig } from '../src/gui-host/live-config.mts';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  readResearchDelivery,
  readResearchOutput,
  inspectResearchTask,
  validateResearchConfig
} from '../src/research-project/project.mts';
import {
  inspectResearchRecovery,
  resumeResearchDelivery
} from '../src/research-project/recovery.mts';
import { RESEARCH_DELIVERY, deliveryCanonical } from '../src/research-project/delivery-parts.mts';
import { OWNER_LINKED_PDF_LOCAL_MISS } from '../src/gui-host/owner-web.mts';
import { AGENT_CHART_SKILL } from '../src/finance/chart/agent.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';
import { multiPagePdf } from './fixtures/native-table-pdf.mjs';

const execute = promisify(execFile);
const cli = new URL('../src/research-recovery-cli.mjs', import.meta.url).pathname;
async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), 'recovery-project-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function command(...args) {
  const result = await execute(process.execPath, [cli, ...args], {
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, ETF_GUI_PROVIDER_KEY: '' }
  });
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

test('public CLI cold start searches mixed text/PDF sources, preserves a stopped part and finishes with the same Admission history', async (t) => {
  const projectDir = join(await temporary(t), 'project');
  const initialized = await command('demo', 'init', '--project', projectDir);
  assert.equal(initialized.network, 'none');
  const first = await command('demo', 'work', '--project', projectDir, '--stop-after-part', '1');
  assert.equal(first.workerStatus, 'interrupted');
  assert.equal(first.run.status, 'active');
  const partial = await command('output', '--project', projectDir, '--run', initialized.runId);
  assert.equal(partial.delivery.parts.length, 1);
  assert.equal(partial.output.kind, 'partial-answer');
  assert.deepEqual(
    partial.delivery.parts[0].content.citations.map((item) => item.source.page),
    [1, 3]
  );
  const before = Buffer.from(deliveryCanonical(partial.delivery.parts[0]));
  const second = await command('demo', 'resume', '--project', projectDir);
  assert.equal(second.resumed, true);
  assert.equal(second.recovery.status, 'completed');
  assert.equal(second.delivery.parts.length, 2);
  assert.ok(before.equals(Buffer.from(deliveryCanonical(second.delivery.parts[0]))));
  const output = await command('output', '--project', projectDir, '--run', initialized.runId);
  assert.equal(output.output.kind, 'report');
  assert.equal(output.output.publicationStatus, 'published');
  assert.deepEqual(output.delivery.parts, second.delivery.parts);
  assert.deepEqual(output.recovery.usage, { model: 7, tool: 6 });
  assert.equal(output.capacity.requests.length, 7);
  assert.ok(output.capacity.requests.every((ticket) => ticket.state === 'completed'));
  const dispatched = await readFile(join(projectDir, 'synthetic-model-attempts.jsonl'));
  const repeated = await command('demo', 'resume', '--project', projectDir);
  assert.equal(repeated.resumed, false);
  assert.equal(repeated.recovery.reason, 'already-terminal');
  assert.ok(dispatched.equals(await readFile(join(projectDir, 'synthetic-model-attempts.jsonl'))));
  assert.deepEqual(repeated.delivery, output.delivery);
});

test('public CLI cancel retains delivered content and permits key-free readback without a new model request', async (t) => {
  const projectDir = join(await temporary(t), 'project');
  const { runId } = await command('demo', 'init', '--project', projectDir);
  await command('demo', 'work', '--project', projectDir, '--stop-after-part', '1');
  const before = await command('output', '--project', projectDir, '--run', runId);
  const calls = await readFile(join(projectDir, 'synthetic-model-attempts.jsonl'));
  const cancelled = await command('cancel', '--project', projectDir, '--run', runId);
  assert.equal(cancelled.recovery.reason, 'user-cancelled');
  const after = await command('resume', '--project', projectDir, '--run', runId);
  assert.equal(after.resumed, false);
  assert.deepEqual(after.delivery.parts, before.delivery.parts);
  assert.deepEqual(after.recovery.usage, before.recovery.usage);
  assert.ok(calls.equals(await readFile(join(projectDir, 'synthetic-model-attempts.jsonl'))));
  const request = join(projectDir, 'invalid-request.json');
  await writeFile(request, JSON.stringify({ runId: 'overridden', question: 'must not dispatch' }));
  await assert.rejects(
    execute(process.execPath, [
      cli,
      'submit',
      '--project',
      projectDir,
      '--run',
      'new',
      '--request',
      request
    ]),
    (error) => error.code === 1 && /RECOVERY_CLI_REQUEST/.test(error.stderr)
  );
});

test('Deep Project follows the real search/read-PDF/chart/part/final path and preserves its committed content across assembly restart', async (t) => {
  const projectDir = join(await temporary(t), 'project');
  const page = 'https://issuer.example/recovery/results';
  const filing = 'https://issuer.example/recovery/report.pdf';
  const quotes = ['Revenue 2025Q2 CNY million 18450', 'Revenue 2025Q3 CNY million 19287'];
  const network = mockWebNetwork(t, {
    routes: {
      'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [page]: {
        body: '<main><h1>Synthetic filing</h1><a href="./report.pdf">Original PDF</a></main>',
        headers: { 'content-type': 'text/html' }
      },
      [filing]: {
        body: multiPagePdf([
          [[740, [26, quotes[0]]]],
          [],
          [
            [740, [26, quotes[1]]],
            [720, [26, 'Reporting cutoff: 2025-09-30']]
          ]
        ]),
        headers: { 'content-type': 'application/pdf' }
      }
    }
  });
  const config = {
    ...prepareGuiLiveConfig(
      {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'synthetic-model',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 16, tool: 16, maxRounds: 16, maxTools: 16, timeoutMs: 60000 },
        connectivity: { web: true, linkedPdf: true, search: 'exa-public-preview' }
      },
      { ETF_GUI_PROVIDER_KEY: 'synthetic-only' }
    ).config,
    researchDelivery: RESEARCH_DELIVERY,
    toolMenu: 'on-demand@1'
  };
  await createResearchProject({ directory: projectDir, config });
  const runId = 'deep-original-path';
  await submitResearchTask({
    projectDir,
    runId,
    sourceManifestSha256: null,
    question:
      'Read the two synthetic physical PDF pages and publish a comparison chart with exact page references and limitations.',
    authorization: { providerApproved: true, dataApproved: true, costApproved: true },
    researchDepth: 'deep',
    chartSkill: AGENT_CHART_SKILL,
    ownerLinkedPdfRevision: OWNER_LINKED_PDF_LOCAL_MISS
  });
  let modelRequests = 0,
    searchRequests = 0;
  const response = (id, name, args) =>
    Response.json({
      choices: [
        {
          message: {
            role: 'assistant',
            tool_calls: [
              { type: 'function', id, function: { name, arguments: JSON.stringify(args) } }
            ]
          },
          finish_reason: 'tool_calls'
        }
      ]
    });
  const transport = {
    searchFetch: async (_url, { body }) => {
      searchRequests++;
      const request = JSON.parse(body);
      return Response.json({
        jsonrpc: '2.0',
        id: request.id,
        result: { content: [{ type: 'text', text: 'Title: Synthetic filing\nURL: ' + page }] }
      });
    }
  };
  const fetchImpl = async (_url, { body }) => {
    modelRequests++;
    const request = JSON.parse(body),
      entries = request.messages.filter((message) => message.role === 'tool');
    const values = new Map(
      entries.map((message) => [message.tool_call_id, JSON.parse(message.content).value])
    );
    assert.ok(
      request.messages.some(
        (message) => message.role === 'system' && /research|evidence/i.test(message.content)
      )
    );
    if (!values.has('search'))
      return response('search', 'public_web_search', { query: 'Synthetic filing original PDF' });
    if (!values.has('page')) return response('page', 'public_web_read', { url: page });
    const linkId = values.get('page').pdfLinks.links[0].id;
    if (!values.has('pdf1'))
      return response('pdf1', 'public_web_linked_pdf_page', { linkId, page: 1 });
    if (!values.has('pdf3'))
      return response('pdf3', 'public_web_linked_pdf_page', { linkId, page: 3 });
    const refs = ['PDF:' + values.get('pdf1').sourceRef, 'PDF:' + values.get('pdf3').sourceRef];
    if (!values.has('chart'))
      return response('chart', 'render_financial_chart', {
        dataset: {
          kind: 'financial-columns',
          asOf: '2025-09-30',
          unit: 'CNY million',
          keys: ['2025Q2', '2025Q3'],
          series: [{ label: 'Revenue', values: [18450, 19287] }]
        },
        evidence: quotes.map((quote, key) => ({ quote, key, ref: refs[key], series: 0 }))
      });
    assert.ok(
      request.tools.some((tool) => tool.function.name === 'send_answer_part'),
      'the opted-in tool menu still exposes answer delivery'
    );
    if (!values.has('part1'))
      return response('part1', 'send_answer_part', {
        partId: 'comparison',
        text: 'Synthetic comparison: 18450 → 19287.\n\nThis is preserved exactly. 📊\n',
        sourceRefs: refs,
        chartCallIds: ['chart']
      });
    if (!values.has('part2'))
      return response('part2', 'send_answer_part', {
        partId: 'limitations',
        text: 'No other periods were disclosed in this synthetic fixture.\n',
        sourceRefs: refs,
        chartCallIds: []
      });
    return Response.json({
      choices: [
        {
          message: {
            role: 'assistant',
            content:
              'The synthetic comparison and limitations are complete. [[' +
              refs[0] +
              ']] [[' +
              refs[1] +
              ']]'
          },
          finish_reason: 'stop'
        }
      ]
    });
  };
  const stopped = new AbortController();
  const first = await workResearchTask({
    projectDir,
    runId,
    apiKey: 'synthetic-only',
    fetchImpl,
    ownerWebTransport: transport,
    hostSignal: stopped.signal,
    onDelivery({ receipt }) {
      if (receipt.ordinal === 1) stopped.abort();
    }
  });
  assert.equal(first.workerStatus, 'interrupted', JSON.stringify(first));
  const before = await readResearchDelivery({ projectDir, runId });
  assert.equal(before.parts.length, 1);
  assert.deepEqual(
    before.parts[0].content.citations.map((item) => item.source.page),
    [1, 3]
  );
  assert.equal(before.parts[0].content.charts[0].value.view.provenance, 'document-reported');
  assert.equal(before.parts[0].content.charts[0].value.view.series[0].values[1], 19287);
  const frozen = Buffer.from(deliveryCanonical(before.parts));
  const completed = await resumeResearchDelivery({
    projectDir,
    runId,
    apiKey: 'synthetic-only',
    fetchImpl,
    ownerWebTransport: transport,
    onDelivery() {
      throw new Error('Lost notification; committed readback must still complete.');
    }
  });
  assert.equal(completed.recovery.status, 'completed', JSON.stringify(completed));
  assert.equal(completed.delivery.parts.length, 2);
  assert.ok(frozen.equals(Buffer.from(deliveryCanonical(completed.delivery.parts.slice(0, 1)))));
  assert.equal(searchRequests, 1);
  assert.equal(network.calls.filter((call) => call.url === filing).length, 1);
  assert.equal(modelRequests, 8);
  const task = await inspectResearchTask({ projectDir, runId });
  assert.equal(task.definition.researchDepth, 'deep');
  assert.equal(task.run.definition.config.researchProfile, 'deep-evidence@4');
  assert.equal(task.run.definition.config.researchControl, 'research-control@1');
  assert.deepEqual(
    task.run.rootUsage,
    { model: 8, tool: 4 },
    'only the four original evidence tools debit the controlled research tool allowance'
  );
  const output = await readResearchOutput({ projectDir, runId });
  assert.equal(output.publicationStatus, 'published');
  assert.deepEqual(output.delivery.parts, completed.delivery.parts);
  const cold = await inspectResearchRecovery({ projectDir, runId });
  assert.equal(cold.recovery.reason, 'already-terminal');
  assert.equal(modelRequests, 8);
});

test('delivery configuration rejects unimplemented protected or child/scheduled lifecycle combinations', () => {
  const config = {
    schemaVersion: 'research-project@1',
    gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'synthetic' },
    capabilities: ['report'],
    researchDelivery: RESEARCH_DELIVERY,
    limits: { model: 8, tool: 8 }
  };
  assert.throws(() => validateResearchConfig({ ...config, researchDelivery: 'future-unknown@1' }), {
    code: 'PROJECT_RESEARCH_DELIVERY_SCOPE'
  });
  for (const capability of ['child', 'schedule'])
    assert.throws(
      () => validateResearchConfig({ ...config, capabilities: ['report', capability] }),
      { code: 'PROJECT_RESEARCH_DELIVERY_SCOPE' }
    );
  assert.throws(() => validateResearchConfig({ ...config, knowledgeQuery: {} }), {
    code: 'PROJECT_RESEARCH_DELIVERY_SCOPE'
  });
});

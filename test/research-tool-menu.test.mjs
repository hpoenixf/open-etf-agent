import assert from 'node:assert/strict';
import { readFile, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  createResearchProject,
  inspectResearchTask,
  readResearchOutput,
  submitResearchTask,
  workResearchTask
} from '../src/research-project/project.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
import { importUploadedPdf } from '../src/research-project/sources.mts';
import {
  OPENCODE_GO_CURRENT_ENDPOINT,
  OPENCODE_GO_OWNER_PROVIDER
} from '../src/providers/chat.mts';
import { OWNER_LINKED_PDF_REVISION } from '../src/gui-host/owner-web.mts';
import {
  isResearchToolMenu,
  planResearchToolMenu,
  projectResearchToolMenu
} from '../src/tools/research-tool-menu.mts';
import { run } from '../src/composition/runtime.mts';
import { readTimeline } from '../src/runtime/observe.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const approvals = { providerApproved: true, dataApproved: true, costApproved: true };
const approvalFlags = ['--approve-provider', '--approve-data', '--approve-cost'];
const apiKeyEnv = 'ETF_TOOL_MENU_FIXTURE_KEY';
const key = 'synthetic-fixture-value';
const article = 'https://example.com/release';
const discovery = 'https://example.com/index';
const pdfUrl = 'https://example.com/public-study.pdf';
const original = 'Synthetic original. The public sample opened in 2019.';
const localPdf = JSON.parse(await readFile(new URL('../fixtures/local-pdf.json', import.meta.url)))
  .documents.text;
const fixturePdf = Buffer.from(localPdf.base64, 'base64');
const config = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'live',
    provider: OPENCODE_GO_OWNER_PROVIDER,
    endpoint: OPENCODE_GO_CURRENT_ENDPOINT,
    protocol: 'chat-completions',
    model: 'synthetic-tool-menu',
    apiKeyEnv
  },
  capabilities: ['report'],
  ownerConnectivity: { web: true, linkedPdf: true, search: 'exa-public-preview' }
};

const call = (name, args, id) => ({
  type: 'function',
  id,
  function: { name, arguments: JSON.stringify(args) }
});
const proposal = (...tool_calls) => ({ role: 'assistant', tool_calls });
const final = (content) => ({ role: 'assistant', content });
const jsonBytes = (value) => Buffer.byteLength(JSON.stringify(value));
const syntheticTokens = (value) => Math.ceil(jsonBytes(value) / 4);
const credential = () => {
  const prior = process.env[apiKeyEnv];
  process.env[apiKeyEnv] = key;
  return () => {
    if (prior === undefined) delete process.env[apiKeyEnv];
    else process.env[apiKeyEnv] = prior;
  };
};

async function temp(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'open-etf-tool-menu-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function cli(args, expectedStatus = 0) {
  let stdout = '',
    stderr = '';
  const status = await runResearchCli(args, {
    stdout: {
      write: (text) => {
        stdout += text;
      }
    },
    stderr: {
      write: (text) => {
        stderr += text;
      }
    }
  });
  assert.equal(status, expectedStatus, stdout + stderr);
  return JSON.parse(expectedStatus ? stderr : stdout);
}

function model(script, rows) {
  let index = 0;
  return async (url, { body }) => {
    assert.equal(
      String(url),
      OPENCODE_GO_CURRENT_ENDPOINT,
      'the model fixture owns its only dispatch'
    );
    const input = JSON.parse(body);
    const tools = input.tools ?? [];
    const calls = input.messages
      .filter((message) => message.role === 'tool')
      .map((message) => JSON.parse(message.content).value);
    const names = tools.map((tool) => tool.function.name);
    const message = script({ names, calls, index: index++ });
    const finish_reason = message.content === undefined ? 'tool_calls' : 'stop';
    const prompt_tokens = syntheticTokens(input.messages) + syntheticTokens(tools);
    const completion_tokens = syntheticTokens(message);
    const usage = {
      prompt_tokens,
      completion_tokens,
      total_tokens: prompt_tokens + completion_tokens
    };
    rows.push({
      names,
      schemaBytes: jsonBytes(tools),
      tokens: usage.total_tokens,
      firstEvidenceBody:
        finish_reason === 'stop'
          ? /\[\[(?:WEB|PDF):/.test(message.content)
          : message.tool_calls.some((item) => item.function.name === 'save_report')
    });
    return Response.json({ choices: [{ message, finish_reason }], usage });
  };
}

async function readMetrics(projectDir, runId, rows) {
  const { run } = await inspectResearchTask({ projectDir, runId });
  const { entries: log } = await readTimeline(run.directory);
  const recorded = log
    .filter((row) => row.type === 'model_proposal')
    .map((row) => row.usage.total_tokens);
  assert.deepEqual(
    recorded,
    rows.map((row) => row.tokens),
    'Runtime records all reported fixture usage'
  );
  const summaries = log.filter((row) => row.type === 'model_tool_menu');
  if (run.definition.config.toolMenu)
    assert.deepEqual(
      summaries.map((row) => row.toolCount),
      rows.map((row) => row.names.length)
    );
  assert.equal(run.rootUsage.model, rows.length);
  return {
    schemaBytesByRound: rows.map((row) => row.schemaBytes),
    syntheticTokens: recorded.reduce((total, count) => total + count, 0),
    modelRounds: rows.length,
    firstEvidenceBodyRound: rows.findIndex((row) => row.firstEvidenceBody) + 1 || null
  };
}

test('CLI uses a small menu after opt-in and rolls back for newly admitted runs only', async (t) => {
  const projectDir = await temp(t);
  const basePath = join(
    projectDir,
    '..',
    'tool-menu-base-' + projectDir.split('/').at(-1) + '.json'
  );
  const menuPath = basePath + '.on.json';
  const questionPath = basePath + '.txt';
  t.after(() =>
    Promise.all([basePath, menuPath, questionPath].map((path) => rm(path, { force: true })))
  );
  const base = await writeFile(basePath, JSON.stringify(config)).then(() =>
    cli(['project', 'init', '--project', projectDir, '--config', basePath])
  );
  assert.equal(base.config.toolMenu, undefined);
  await writeFile(menuPath, JSON.stringify({ ...config, toolMenu: 'on-demand@1' }));
  await writeFile(questionPath, 'Explain what expense ratios mean in simple terms.');
  const submit = (runId, flags = approvalFlags, expected = 0) =>
    cli(
      [
        'run',
        'submit',
        '--project',
        projectDir,
        '--run',
        runId,
        '--question',
        questionPath,
        '--manifest',
        'none',
        ...flags
      ],
      expected
    );
  assert.equal((await submit('unapproved', [], 1)).error, 'PROJECT_LIVE_APPROVAL_REQUIRED');
  await submit('legacy');
  const on = await cli([
    'project',
    'update',
    '--project',
    projectDir,
    '--config',
    menuPath,
    '--expected-config',
    base.configSha256
  ]);
  await submit('compact');
  await cli([
    'project',
    'update',
    '--project',
    projectDir,
    '--config',
    basePath,
    '--expected-config',
    on.configSha256
  ]);
  await submit('rolled-back');
  const rows = [];
  t.after(credential());
  for (const runId of ['legacy', 'compact', 'rolled-back']) {
    const fetch = t.mock.method(
      globalThis,
      'fetch',
      model(() => final('Expense ratios are annual fund running costs.'), rows)
    );
    const result = await cli(['run', 'work', '--project', projectDir, '--run', runId]);
    fetch.mock.restore();
    assert.equal(result.run.status, 'completed');
    assert.equal(result.output.answer.text, 'Expense ratios are annual fund running costs.');
  }
  assert.deepEqual(
    rows.map((row) => row.names),
    [
      ['public_web_read', 'public_web_continue', 'public_web_search'],
      [],
      ['public_web_read', 'public_web_continue', 'public_web_search']
    ]
  );
  const summary = await Promise.all(
    ['legacy', 'compact', 'rolled-back'].map((id, i) => readMetrics(projectDir, id, [rows[i]]))
  );
  assert.ok(summary[1].syntheticTokens < summary[0].syntheticTokens);
  assert.equal(summary[1].modelRounds - summary[0].modelRounds, 0);
  assert.equal(
    (await inspectResearchTask({ projectDir, runId: 'compact' })).run.definition.config.toolMenu
      .schemaVersion,
    'on-demand@1'
  );
  if (process.env.PRINT_RESEARCH_TOOL_MENU_RECEIPT === '1')
    t.diagnostic(
      JSON.stringify({
        sample: 'ordinary-cli',
        legacy: summary[0],
        onDemand: summary[1],
        afterRollback: summary[2]
      })
    );

  const nonOwnerDir = await temp(t);
  await createResearchProject({
    directory: nonOwnerDir,
    config: {
      ...config,
      ownerConnectivity: undefined,
      gateway: {
        ...config.gateway,
        provider: 'fixture-non-owner',
        endpoint: 'https://example.invalid/chat'
      }
    }
  });
  const blocked = await cli(
    [
      'run',
      'submit',
      '--project',
      nonOwnerDir,
      '--run',
      'blocked',
      '--question',
      questionPath,
      '--manifest',
      'none',
      ...approvalFlags
    ],
    1
  );
  assert.equal(blocked.error, 'PROJECT_NO_SOURCES');
});

test('explicit web, explicit local PDF, and discovery-driven linked PDF use the real readers and saved body', async (t) => {
  const network = mockWebNetwork(t, {
    routes: {
      'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [article]: {
        body: '<article>' + original + '</article>',
        headers: { 'content-type': 'text/html' }
      },
      [discovery]: {
        body: '<article>Release index <a href="/public-study.pdf">Original study</a></article>',
        headers: { 'content-type': 'text/html' }
      },
      [pdfUrl]: { body: fixturePdf, headers: { 'content-type': 'application/pdf' } }
    }
  });
  const tasks = [
    {
      id: 'explicit-web',
      url: article,
      question: '请读这个网页并原文引用 ' + article,
      handle({ names, calls }) {
        if (!calls.length) {
          assert.ok(
            names.includes('public_web_read'),
            'explicit webpage reader is available on the first proposal'
          );
          return proposal(call('public_web_read', { url: article }, 'read-html'));
        }
        assert.match(calls[0].text, /public sample opened/);
        return final(original + ' [[WEB:' + calls[0].manifestSha256 + ':1]]');
      },
      body: /opened in 2019.*\[\[WEB:/
    },
    {
      id: 'explicit-local-pdf',
      local: true,
      question: 'Read page 1 of the attached PDF and cite it.',
      handle({ names, calls }) {
        if (!calls.length) {
          assert.ok(
            names.includes('read_pdf_page'),
            'attached PDF reader is available on the first proposal'
          );
          return proposal(call('read_pdf_page', { page: 1 }, 'read-local'));
        }
        assert.equal(calls[0].page, 1);
        if (calls.length === 1) {
          return proposal(
            call(
              'save_report',
              {
                sourceIds: [calls[0].sourceId],
                text: '# Evidence\nA quotation from physical PDF page 1. [1]'
              },
              'save'
            )
          );
        }
        return final('The original physical page was cited in the saved report.');
      },
      body: /physical PDF page 1/
    },
    {
      id: 'midrun-pdf',
      url: discovery,
      question: '请从这个网页核对合成公告的依据 ' + discovery,
      handle({ names, calls, compact }) {
        if (!calls.length) {
          assert.ok(names.includes('public_web_read'));
          assert.equal(names.includes('public_web_linked_pdf_page'), !compact);
          return proposal(call('public_web_read', { url: discovery }, 'read-index'));
        }
        const link = calls[0].pdfLinks.links[0];
        assert.equal(link.url, pdfUrl);
        assert.ok(names.includes('public_web_linked_pdf_page'));
        if (calls.length === 1)
          return proposal(
            call('public_web_linked_pdf_page', { linkId: link.id, page: 1 }, 'read-discovered-pdf')
          );
        assert.equal(calls[1].kind, 'web-pdf-original-page');
        return final('已核对公告原文第 1 页 [[PDF:' + calls[1].sourceRef + ']]');
      },
      body: /公告原文第 1 页.*\[\[PDF:/
    }
  ];

  for (const task of tasks) {
    const summaries = [];
    for (const compact of [false, true]) {
      const projectDir = await temp(t);
      await createResearchProject({
        directory: projectDir,
        config: { ...config, ...(compact ? { toolMenu: 'on-demand@1' } : {}) }
      });
      const sourceManifestSha256 = task.local
        ? (await importUploadedPdf({ projectDir, bytes: fixturePdf, name: 'public-study.pdf' })).id
        : null;
      const input = {
        projectDir,
        runId: task.id,
        question: task.question,
        sourceManifestSha256,
        authorization: approvals,
        ...(!task.local ? { ownerLinkedPdfRevision: OWNER_LINKED_PDF_REVISION } : {})
      };
      await submitResearchTask(input);
      const rows = [];
      const fetchImpl = model((facts) => task.handle({ ...facts, compact }), rows);
      if (compact && task.id === 'midrun-pdf') {
        const stopped = new AbortController();
        const interrupted = await workResearchTask({
          projectDir,
          runId: task.id,
          apiKey: key,
          fetchImpl,
          hostSignal: stopped.signal,
          onCheckpoint({ phase, cursor }) {
            if (phase === 'result-consumed' && cursor === 1) stopped.abort();
          }
        });
        assert.equal(interrupted.workerStatus, 'interrupted');
        assert.equal(rows.length, 1, 'the worker stops after consuming verified HTML');
      }
      const completed = await workResearchTask({
        projectDir,
        runId: task.id,
        apiKey: key,
        fetchImpl
      });
      assert.equal(completed.run.status, 'completed', JSON.stringify(completed.run.snapshot));
      const output = await readResearchOutput({ projectDir, runId: task.id });
      assert.match(task.local ? output.report.text : output.answer.text, task.body);
      if (task.local) assert.equal(output.revision.sources[0].page, 1);
      summaries.push(await readMetrics(projectDir, task.id, rows));
    }
    const [legacy, onDemand] = summaries;
    assert.ok(onDemand.schemaBytesByRound[0] < legacy.schemaBytesByRound[0]);
    assert.ok(onDemand.syntheticTokens < legacy.syntheticTokens);
    assert.equal(onDemand.modelRounds - legacy.modelRounds, 0);
    assert.equal(onDemand.firstEvidenceBodyRound, legacy.firstEvidenceBodyRound);
    if (process.env.PRINT_RESEARCH_TOOL_MENU_RECEIPT === '1')
      t.diagnostic(JSON.stringify({ sample: task.id, legacy, onDemand }));
  }
  assert.equal(
    network.calls.filter((row) => row.url === discovery).length,
    2,
    'same-Run reopen does not reread the original HTML'
  );
  assert.equal(
    network.calls.filter((row) => row.url === pdfUrl).length,
    2,
    'each admitted Run reads its discovered PDF once'
  );
});

test('an explicit remote PDF URL leaves an authorized search path to its HTML publisher page', async (t) => {
  const projectDir = await temp(t);
  await createResearchProject({
    directory: projectDir,
    config: { ...config, toolMenu: 'on-demand@1' }
  });
  const network = mockWebNetwork(t, {
    routes: {
      'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [discovery]: {
        body: '<a href="/public-study.pdf">Original study</a>',
        headers: { 'content-type': 'text/html' }
      },
      [pdfUrl]: { body: fixturePdf, headers: { 'content-type': 'application/pdf' } }
    }
  });
  let searches = 0;
  const ownerWebTransport = {
    async searchFetch(url, { body }) {
      assert.equal(String(url), 'https://mcp.exa.ai/mcp');
      const request = JSON.parse(body);
      assert.equal(request.params.arguments.query, 'synthetic issuer disclosure index');
      searches++;
      return Response.json({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          content: [{ type: 'text', text: 'Synthetic issuer disclosure index ' + discovery }]
        }
      });
    }
  };
  const runId = 'explicit-remote-pdf';
  await submitResearchTask({
    projectDir,
    runId,
    question: 'Verify and cite the original PDF at ' + pdfUrl,
    sourceManifestSha256: null,
    authorization: approvals,
    ownerLinkedPdfRevision: OWNER_LINKED_PDF_REVISION
  });
  const requests = [];
  const fetchImpl = model(({ names, calls }) => {
    if (!calls.length) {
      assert.deepEqual(names, [
        'public_web_read',
        'public_web_linked_pdf_page',
        'public_web_search'
      ]);
      return proposal(
        call(
          'public_web_search',
          { query: 'synthetic issuer disclosure index' },
          'publisher-search'
        )
      );
    }
    if (calls.length === 1) {
      assert.equal(calls[0].kind, 'public-web-search@1');
      return proposal(call('public_web_read', { url: discovery }, 'publisher-html'));
    }
    if (calls.length === 2) {
      assert.equal(calls[1].pdfLinks.links[0].url, pdfUrl);
      return proposal(
        call(
          'public_web_linked_pdf_page',
          { linkId: calls[1].pdfLinks.links[0].id, page: 1 },
          'known-pdf'
        )
      );
    }
    assert.equal(calls[2].kind, 'web-pdf-original-page');
    return final('Original study, physical page 1. [[PDF:' + calls[2].sourceRef + ']]');
  }, requests);
  const completed = await workResearchTask({
    projectDir,
    runId,
    apiKey: key,
    ownerWebTransport,
    fetchImpl
  });
  assert.equal(completed.run.status, 'completed', completed.run.snapshot.code);
  assert.equal(searches, 1);
  assert.equal(network.calls.filter((request) => request.url === pdfUrl).length, 1);
  assert.ok(
    network.calls.findIndex((request) => request.url === discovery) <
      network.calls.findIndex((request) => request.url === pdfUrl)
  );
  assert.match(
    (await readResearchOutput({ projectDir, runId })).answer.text,
    /Original study.*\[\[PDF:/
  );
});

test('the settled proposal cannot dispatch hidden or ungranted tools, including mixed proposals', async (t) => {
  const network = mockWebNetwork(t);
  const projectDir = await temp(t);
  await createResearchProject({
    directory: projectDir,
    config: { ...config, toolMenu: 'on-demand@1' }
  });
  const options = { projectDir, sourceManifestSha256: null, authorization: approvals };
  const cases = [
    {
      runId: 'off-menu-web',
      question: 'Explain fees.',
      calls: [call('public_web_read', { url: article }, 'not-offered')]
    },
    {
      runId: 'mixed-denied',
      question: 'Read the webpage ' + article,
      calls: [
        call('public_web_read', { url: article }, 'allowed'),
        call('read_portfolio', {}, 'unauthorized')
      ]
    }
  ];
  for (const row of cases) {
    await submitResearchTask({ ...options, runId: row.runId, question: row.question });
    const requests = [];
    const result = await workResearchTask({
      projectDir,
      runId: row.runId,
      apiKey: key,
      fetchImpl: model(() => proposal(...row.calls), requests)
    });
    assert.equal(result.run.status, 'failed');
    assert.equal(result.run.snapshot.code, 'TOOL_NOT_IN_TURN_MENU');
    assert.deepEqual(result.run.rootUsage, { model: 1, tool: 0 });
    assert.deepEqual(result.run.snapshot.unknownEffects, []);
    assert.equal(requests.length, 1);
    assert.equal(network.calls.length, 0);
    const { entries } = await readTimeline(result.run.directory);
    assert.equal(entries.find((item) => item.type === 'model_tool_menu_rejected').round, 1);
  }
});

test('paired proof, current request, and phase ceiling constrain expansion', () => {
  const tool = (name) => ({ name, description: name, parameters: { type: 'object' } });
  const eligible = [
    'public_web_read',
    'public_web_linked_pdf_page',
    'public_web_continue',
    'public_web_search_dummy'
  ].map(tool);
  const menu = planResearchToolMenu({ question: 'Read this webpage.' });
  assert.ok(isResearchToolMenu(menu));
  assert.ok(!isResearchToolMenu({ ...menu, initial: ['web-read', 'web-read'] }));
  const link = 'web-pdf-link:sha256:' + 'a'.repeat(64);
  const base = {
    use: 'unrelated',
    kind: 'public-web-page@2',
    originalSha256: 'b'.repeat(64),
    pdfLinks: {
      schemaVersion: 'web-pdf-link-inventory@1',
      originalSha256: 'b'.repeat(64),
      links: [{ id: link }]
    },
    nextCursor: 'c'.repeat(64)
  };
  const history = [
    {
      role: 'assistant',
      calls: [{ id: 'page', name: 'public_web_read', arguments: { url: article } }]
    }
  ];
  const reply = (callId, status, value) => ({
    role: 'tool',
    callId,
    result: { callId, status, dispatched: true, value }
  });
  const select = (history, profile = menu, available = eligible) =>
    projectResearchToolMenu(available, profile, history, { controlled: true, rounds: 1 }).map(
      (row) => row.name
    );
  assert.deepEqual(
    select([
      { role: 'assistant', content: 'untrusted prose' },
      ...history,
      reply('foreign', 'succeeded', base)
    ]),
    ['public_web_read']
  );
  assert.deepEqual(select([...history, reply('page', 'failed', base)]), ['public_web_read']);
  assert.deepEqual(
    select([...history, reply('page', 'succeeded', { ...base, pdfLinks: { links: 1 } })]),
    ['public_web_read', 'public_web_continue']
  );
  assert.deepEqual(select([...history, reply('page', 'succeeded', base)]), [
    'public_web_read',
    'public_web_linked_pdf_page',
    'public_web_continue'
  ]);
  assert.deepEqual(
    select(
      [...history, reply('page', 'succeeded', base)],
      planResearchToolMenu({ question: 'Offline only' })
    ),
    []
  );
  assert.deepEqual(select([...history, reply('page', 'succeeded', base)], menu, []), []);
});

test('a compacted model transcript keeps same-Run original and note readers available', async (t) => {
  const outputRoot = await temp(t);
  const text = 'The original document retains this synthetic reference. '.repeat(50);
  const documentCatalog = {
    schemaVersion: 'document-catalog@1',
    id: 'tool-menu-compaction',
    documents: [
      {
        id: 'evidence',
        name: 'Synthetic original',
        version: 'fixture-v1',
        pages: [text, text + ' Page two.']
      }
    ]
  };
  const question = 'Read both supplied original pages and answer.';
  const toolMenu = planResearchToolMenu({ question, localText: true });
  let mainTurns = 0,
    summaries = 0;
  const result = await run({
    question,
    toolMenu,
    outputRoot,
    documentCatalog,
    allowedDocuments: ['evidence'],
    allowedTools: ['read_page', 'read_result', 'read_note', 'calculate_change'],
    contextBytes: 32000,
    limits: { maxRounds: 8, maxTools: 8 },
    workingInput: {
      compaction: {
        thresholdBytes: 1000,
        async summarize() {
          summaries++;
          return 'Synthesis of already read pages. Read the original proof before making a factual claim.';
        }
      }
    },
    gateway: {
      mode: 'fixture',
      async next({ messages, tools }) {
        mainTurns++;
        assert.equal(
          tools.some((tool) => tool.name === 'calculate_change'),
          false
        );
        if (mainTurns < 3) {
          assert.equal(
            tools.some((tool) => tool.name === 'read_result'),
            mainTurns > 1
          );
          return {
            kind: 'calls',
            calls: [
              {
                id: 'original-' + mainTurns,
                name: 'read_page',
                arguments: { documentId: 'evidence', page: mainTurns }
              }
            ]
          };
        }
        if (mainTurns === 3) {
          assert.ok(
            messages.some((message) => message.result?.value?.kind === 'derived-working-note')
          );
          const note = messages.find(
            (message) => message.result?.value?.kind === 'derived-working-note'
          ).result.value;
          assert.deepEqual(tools.map((tool) => tool.name).sort(), [
            'read_note',
            'read_page',
            'read_result'
          ]);
          return {
            kind: 'calls',
            calls: [
              {
                id: 'reread',
                name: 'read_result',
                arguments: { resultRef: note.sourceRefs[0].resultRef }
              }
            ]
          };
        }
        assert.equal(
          messages.find((message) => message.callId === 'reread').result.value.text,
          text
        );
        return { kind: 'final', text: 'Both original pages checked.' };
      }
    }
  });
  assert.equal(result.status, 'completed', result.code);
  assert.equal(result.answer, 'Both original pages checked.');
  assert.equal(mainTurns, 4);
  assert.ok(summaries > 0);
  const timeline = await readTimeline(result.directory);
  assert.ok(
    timeline.entries.some((row) => row.type === 'working_note' && row.status === 'applied')
  );
});

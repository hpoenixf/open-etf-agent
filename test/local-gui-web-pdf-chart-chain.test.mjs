import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  chartComputeAvailable,
  CHART_PDF_COMPUTE_CANONICAL
} from '../src/finance/chart/compute.mts';
import { OWNER_LINKED_PDF_INDEXED_CELLS } from '../src/gui-host/owner-web.mts';
import { inspectResearchRequests, inspectResearchTask } from '../src/research-project/project.mts';
import { GO_DEEPSEEK_MODEL, GO_MIMO_MODEL } from '../src/providers/chat.mts';
import { startLocalGui } from '../src/gui-host/server.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';
import { multiPagePdf, pdf } from './fixtures/native-table-pdf.mjs';

const page = 'https://issuer.example/reports/latest';
const filing = 'https://issuer.example/reports/data.pdf';
const rows = [
  [740, [26, 'PERFORMANCE (%)']],
  [722, [142, '2025'], [232, '2026']],
  [706, [28, 'NAV'], [142, '0.32'], [232, '0.40']],
  [690, [28, 'Benchmark'], [142, '1.10'], [232, '1.20']]
];
const result = (msg, finish_reason = 'stop') =>
  Response.json({ choices: [{ message: { role: 'assistant', ...msg }, finish_reason }] });
const call = (id, name, args) => ({
  type: 'function',
  id,
  function: { name, arguments: JSON.stringify(args) }
});
const proposal = (...calls) => result({ tool_calls: calls }, 'tool_calls');

for (const modelBudget of [8, 9])
  test(
    'filing Auto preserves final capacity with ' + modelBudget + ' physical requests',
    { skip: !chartComputeAvailable() },
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const projectDir = await mkdtemp(resolve('test-output/web-pdf-chain-'));
      const physicalPage = 28;
      const original = multiPagePdf(
        Array.from({ length: 50 }, (_, i) => (i === physicalPage - 1 ? rows : [])),
        { padding: 1048576 }
      );
      assert.ok(original.length > 1048576);
      let gui,
        modelCalls = 0,
        linkId,
        refs,
        answer,
        early = false,
        rejected = false;
      t.after(async () => {
        await gui?.close();
        await rm(projectDir, { recursive: true, force: true });
      });
      const network = mockWebNetwork(t, {
        passthroughLoopback: true,
        routes: {
          'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
          [page]: {
            body: '<main><h1>Public report</h1><a href="./data.pdf">Original filing PDF</a></main>',
            headers: { 'content-type': 'text/html' }
          },
          [filing]: { body: original, headers: { 'content-type': 'application/pdf' } }
        }
      });
      const options = {
        projectDir,
        env: {
          ETF_GUI_PROVIDER_KEY: 'test-only',
          ETF_GUI_AGENT_FINANCIAL_CHART: '1',
          ETF_GUI_CHART_COMPUTE: '1',
          ETF_GUI_PDF_CHART_CHAIN: '1'
        },
        liveConfig: {
          gateway: {
            provider: 'opencode-go-owner',
            endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
            model: GO_DEEPSEEK_MODEL,
            apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
          },
          limits: { model: modelBudget },
          goMimoFallback: 'exact-go-model-not-found@1',
          connectivity: { web: true, linkedPdf: true }
        },
        async fetchImpl(_url, { body }) {
          modelCalls++;
          try {
            const req = JSON.parse(body),
              p = req.messages
                .filter((m) => m.role === 'tool')
                .map((m) => JSON.parse(m.content).value);
            const parameters = (name) =>
              req.tools?.find((tool) => tool.function.name === name)?.function.parameters
                .properties;
            if (p.length === 0) {
              assert.ok(parameters('public_web_linked_pdf_page').tables);
              assert.ok(parameters('compute_chart_formula').cells);
              assert.ok(parameters('render_financial_chart').dataset.properties.series.items.anyOf);
            }
            if (p.length === 0) return proposal(call('html', 'public_web_read', { url: page }));
            if (p.length === 1) {
              linkId = p[0].pdfLinks.links[0].id;
              return proposal(
                call('tables', 'public_web_linked_pdf_page', {
                  linkId,
                  page: physicalPage,
                  tables: true
                })
              );
            }
            if (p.length === 2) {
              assert.equal(p[1].kind, 'web-pdf-original-tables@1');
              assert.deepEqual(p[1].tables, [
                {
                  table: 1,
                  caption: 'PERFORMANCE (%)',
                  columns: [
                    { column: 1, label: '2025' },
                    { column: 2, label: '2026' }
                  ],
                  rows: [
                    { row: 1, label: 'NAV' },
                    { row: 2, label: 'Benchmark' }
                  ],
                  unit: '%'
                }
              ]);
              const cell = (column) => ({ linkId, page: physicalPage, table: 1, row: 1, column });
              return proposal(
                call('cell-first', 'public_web_linked_pdf_page', cell(1)),
                call('cell-second', 'public_web_linked_pdf_page', cell(2)),
                call('invalid-selector', 'public_web_linked_pdf_page', { ...cell(1), tables: true })
              );
            }
            if (p.length === 5) {
              assert.equal(p[4].code, 'WEB_PDF_SELECTOR_INVALID');
              assert.equal(p[4].networkAttempted, false);
              assert.deepEqual(
                p.slice(2, 4).map((x) => [x.text, x.cell.header]),
                [
                  ['0.32', '2025'],
                  ['0.40', '2026']
                ]
              );
              refs = p.slice(2, 4).map((x) => 'PDF:' + x.sourceRef);
              return proposal(
                call('bad', 'compute_chart_formula', {
                  script: 'growth(nav)',
                  cells: { nav: ['PDF:web-pdf-cell:sha256:' + '0'.repeat(64)] }
                })
              );
            }
            if (p.length === 6) {
              assert.equal(p[5].reason, 'FORMULA_SOURCE_UNAVAILABLE');
              return proposal(
                call('calc', 'compute_chart_formula', {
                  script: 'growth(nav)',
                  cells: { nav: [refs[0].slice(4), '[[' + refs[1] + ']]'] }
                })
              );
            }
            if (p.length === 7) {
              assert.equal(p[6].value[0], null);
              assert.ok(Math.abs(p[6].value[1] - 25) < 1e-12);
              assert.deepEqual(p[6].sourceRefs, refs);
              assert.equal(p[6].formulaCallId, 'calc');
              if (!early) {
                early = true;
                answer = '基期 0.32 [[' + refs[0] + ']]，次期 0.40 [[' + refs[1] + ']]。';
                return result({ content: answer });
              }
              assert.deepEqual(
                req.tools.map((t) => t.function.name),
                ['render_financial_chart']
              );
              return proposal(
                call('chart', 'render_financial_chart', {
                  dataset: {
                    kind: 'financial-columns',
                    asOf: null,
                    unit: '%',
                    keys: ['2025', '2026'],
                    series: [{ label: 'NAV growth', formulaCallId: 'calc' }]
                  }
                })
              );
            }
            assert.equal(Object.hasOwn(req, 'tools'), false);
            assert.match(
              req.messages
                .filter((m) => m.role === 'system')
                .map((m) => m.content)
                .join(' '),
              /Copy full exact/
            );
            assert.equal(p[7].view.series[0].values[0], null);
            assert.ok(Math.abs(p[7].view.series[0].values[1] - 25) < 1e-12);
            assert.equal(p[7].view.provenance, 'agent-supplied');
            if (!rejected) {
              assert.equal(req.model, GO_DEEPSEEK_MODEL);
              rejected = true;
              return proposal(
                call('never-dispatch', 'public_web_read', { url: 'https://issuer.example/never' })
              );
            }
            assert.equal(req.model, GO_MIMO_MODEL);
            assert.ok(
              !req.messages.some((m) => m.tool_calls?.some((c) => c.id === 'never-dispatch'))
            );
            answer =
              '基期 0.32 [[' +
              refs[0] +
              ']]，次期 0.40 [[' +
              refs[1] +
              ']]，按这两个原值算得相对变化 25%。';
            return result({ content: answer });
          } catch (e) {
            console.error(e);
            throw e;
          }
        }
      };
      gui = await startLocalGui(options);
      const get = (p) => fetch(gui.origin + p).then((r) => r.json());
      const post = (p, v) =>
        fetch(gui.origin + p, {
          method: 'POST',
          headers: { origin: gui.origin, 'content-type': 'application/json' },
          body: JSON.stringify(v)
        });
      const conv =
        '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
      const response = await post(conv + '/messages', {
        messageId: 'report',
        question: '分析发行人最新财报并绘制图表，读取原版 PDF 表格，计算 NAV 变化。',
        skillId: 'auto',
        researchDepth: 'auto'
      });
      assert.equal(response.status, 202, await response.text());
      let m;
      for (let i = 0; i < 150; i++) {
        m = (await get(conv)).messages[0];
        if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
        await delay(35);
      }
      assert.equal(m?.status, 'completed', JSON.stringify(m));
      assert.equal(m.output.answer, answer);
      const task = await inspectResearchTask({ projectDir, runId: m.runId });
      assert.equal(task.definition.ownerLinkedPdfRevision, OWNER_LINKED_PDF_INDEXED_CELLS);
      assert.equal(task.definition.chartSkill, CHART_PDF_COMPUTE_CANONICAL);
      if (modelBudget === 8) {
        assert.equal(task.run.snapshot.filingCompositionRound, undefined);
        assert.equal(modelCalls, 6);
        assert.equal(rejected, false);
        return;
      }
      assert.equal(task.run.snapshot.filingCompositionRound, 6);
      assert.equal(modelCalls, 9);
      const finals = await inspectResearchRequests({
        projectDir,
        runId: m.runId,
        reservations: [8, 9].map((modelOrdinal) => ({ rootId: m.runId, modelOrdinal }))
      });
      assert.deepEqual(
        finals.map((r) => r.state),
        ['completed', 'completed']
      );
      assert.equal(finals[0].inputHash, finals[1].inputHash);
      assert.equal(finals[1].fallbackModel, GO_MIMO_MODEL);
      assert.ok(!network.calls.some((x) => x.url === 'https://issuer.example/never'));
      const base = conv + '/messages/report',
        sources = await get(base + '/sources'),
        body = await get(base + '/body');
      const cells = sources.readSources.filter((x) => x.kind === 'web-pdf-original-cell@1');
      assert.deepEqual(
        cells.map((x) => [x.cited, x.page, x.cell.header, x.cell.unit]),
        [
          [true, physicalPage, '2025', '%'],
          [true, physicalPage, '2026', '%']
        ]
      );
      assert.deepEqual(
        m.chartViews[0].sources.map((x) => [x.ref, x.url]),
        refs.map((ref) => [ref, filing + '#page=' + physicalPage])
      );
      const before = [modelCalls, network.calls.length];
      assert.equal(network.calls.filter((x) => x.url === filing).length, 1);
      // Disable the opt-in admissions on the same runtime binary. History must use
      // the Run's pinned adapters, not current discovery/activation flags.
      await gui.close();
      gui = await startLocalGui({ ...options, env: { ETF_GUI_PROVIDER_KEY: 'test-only' } });
      assert.deepEqual(await get(base + '/sources'), sources);
      assert.deepEqual(await get(base + '/body'), body);
      assert.deepEqual((await get(conv)).messages[0].chartViews, m.chartViews);
      assert.deepEqual([modelCalls, network.calls.length], before);
    }
  );

test(
  'PDF without a structured table still publishes cited text and cold History',
  { skip: !chartComputeAvailable() },
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/web-pdf-no-table-'));
    const prose = 'The fund changed its benchmark in July.';
    let gui,
      modelCalls = 0,
      answer;
    t.after(async () => {
      await gui?.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    const network = mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
        [page]: {
          body: '<main><a href="./data.pdf">Original filing PDF</a></main>',
          headers: { 'content-type': 'text/html' }
        },
        [filing]: {
          body: pdf([[740, [26, prose]]]),
          headers: { 'content-type': 'application/pdf' }
        }
      }
    });
    const options = {
      projectDir,
      env: {
        ETF_GUI_PROVIDER_KEY: 'test-only',
        ETF_GUI_AGENT_FINANCIAL_CHART: '1',
        ETF_GUI_CHART_COMPUTE: '1',
        ETF_GUI_PDF_CHART_CHAIN: '1'
      },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'synthetic',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 8 },
        connectivity: { web: true, linkedPdf: true }
      },
      async fetchImpl(_url, { body }) {
        modelCalls++;
        const p = JSON.parse(body)
          .messages.filter((m) => m.role === 'tool')
          .map((m) => JSON.parse(m.content).value);
        if (p.length === 0) return proposal(call('html', 'public_web_read', { url: page }));
        const linkId = p[0].pdfLinks.links[0].id;
        if (p.length === 1)
          return proposal(
            call('tables', 'public_web_linked_pdf_page', { linkId, page: 1, tables: true })
          );
        assert.equal(p[1].kind, 'web-pdf-tables-unavailable@1');
        assert.equal(p[1].code, 'WEB_PDF_NO_STRUCTURED_TABLE');
        if (p.length === 2)
          return proposal(call('text', 'public_web_linked_pdf_page', { linkId, page: 1 }));
        assert.equal(p[2].kind, 'web-pdf-original-page');
        assert.ok(p[2].text.includes(prose));
        answer =
          prose + ' [[PDF:' + p[2].sourceRef + ']] No table was available for a computed chart.';
        return result({ content: answer });
      }
    };
    gui = await startLocalGui(options);
    const get = (p) => fetch(gui.origin + p).then((r) => r.json());
    const post = (p, v) =>
      fetch(gui.origin + p, {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify(v)
      });
    const conv =
      '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
    const response = await post(conv + '/messages', {
      messageId: 'report',
      question: 'Read the original filing and chart it only if a numeric table is available.'
    });
    assert.equal(response.status, 202, await response.text());
    let m;
    for (let i = 0; i < 150; i++) {
      m = (await get(conv)).messages[0];
      if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
      await delay(35);
    }
    assert.equal(m?.status, 'completed', JSON.stringify(m));
    assert.equal(m.output.answer, answer);
    assert.deepEqual(m.chartViews ?? [], []);
    const base = conv + '/messages/report',
      body = await get(base + '/body'),
      sources = await get(base + '/sources');
    const pages = sources.readSources.filter((x) => x.kind === 'web-pdf-original-page');
    assert.deepEqual(
      pages.map((x) => [x.cited, x.page]),
      [[true, 1]]
    );
    assert.equal(
      sources.readSources.some((x) => x.kind === 'web-pdf-original-cell@1'),
      false
    );
    assert.equal(network.calls.filter((x) => x.url === filing).length, 1);
    const before = [modelCalls, network.calls.length];
    assert.equal(modelCalls, 4);
    await gui.close();
    gui = await startLocalGui(options);
    assert.deepEqual(await get(base + '/sources'), sources);
    assert.deepEqual(await get(base + '/body'), body);
    assert.deepEqual([modelCalls, network.calls.length], before);
  }
);

test('non-filing Auto emits the real mid-run intent schema only after original evidence and switches to Deep', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/auto-midrun-'));
  let gui,
    calls = 0;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  mockWebNetwork(t, {
    passthroughLoopback: true,
    routes: {
      'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [page]: {
        body: '<main><h1>Original benchmark notice</h1><p>Local synthetic evidence.</p></main>',
        headers: { 'content-type': 'text/html' }
      }
    }
  });
  gui = await startLocalGui({
    projectDir,
    env: { ETF_GUI_PROVIDER_KEY: 'test-only', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
    liveConfig: {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: GO_DEEPSEEK_MODEL,
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 12 },
      connectivity: { web: true }
    },
    async fetchImpl(_, { body }) {
      const req = JSON.parse(body),
        names = req.tools?.map((x) => x.function.name) ?? [];
      const values = req.messages
        .filter((x) => x.role === 'tool')
        .map((x) => JSON.parse(x.content).value);
      calls++;
      if (calls === 1) {
        assert.ok(names.includes('select_research_intent'));
        return proposal(call('intent', 'select_research_intent', { intent: 'research' }));
      }
      if (calls === 2) {
        assert.ok(!names.includes('select_research_intent'));
        return proposal(call('original', 'public_web_read', { url: page }));
      }
      if (calls === 3) {
        assert.ok(names.includes('select_research_intent'));
        assert.match(values[1].kind, /public-web-page@/);
        return proposal(call('upgrade', 'select_research_intent', { intent: 'deep' }));
      }
      assert.equal(calls, 4);
      assert.ok(!names.includes('select_research_intent'));
      assert.equal(values[2].kind, 'auto-midrun-intent@1');
      assert.match(req.messages.find((x) => x.role === 'system').content, /deep-evidence/);
      return result({ content: '已读取原始基准变更通知。' });
    }
  });
  const post = (p, v) =>
    fetch(gui.origin + p, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(v)
    });
  const conv =
    '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
  const response = await post(conv + '/messages', {
    messageId: 'upgrade',
    question: '查询并比较这个指数近期的基准变更。',
    skillId: 'auto',
    researchDepth: 'auto'
  });
  assert.equal(response.status, 202, await response.text());
  let m;
  for (let i = 0; i < 140; i++) {
    m = (await fetch(gui.origin + conv).then((r) => r.json())).messages[0];
    if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
    await delay(35);
  }
  assert.equal(m?.status, 'completed', JSON.stringify(m));
  assert.equal(m.effectiveResearchIntent, 'deep');
  assert.equal(calls, 4);
});

for (const [cite, offMenu] of [
  [false, false],
  [true, false],
  [true, true],
  [true, 'mixed']
])
  test(`intensive PDF filing protects ${cite ? 'cited alternate after an empty final' : 'ordinary'} delivery (off-menu composition: ${offMenu})`, async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/web-pdf-protected-compose-'));
    const original = multiPagePdf(Array.from({ length: 12 }, () => rows));
    let gui,
      count = 0,
      citation;
    t.after(async () => {
      await gui?.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://issuer.example/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
        [page]: {
          body: '<main><a href="./data.pdf">Original filing</a></main>',
          headers: { 'content-type': 'text/html' }
        },
        [filing]: { body: original, headers: { 'content-type': 'application/pdf' } }
      }
    });
    const opts = {
      projectDir,
      env: {
        ETF_GUI_PROVIDER_KEY: 'test-only',
        ETF_GUI_AGENT_FINANCIAL_CHART: '1',
        ...(cite ? { ETF_OPENAI_API_KEY: 'synthetic-existing-openai-route' } : {})
      },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: cite ? 'glm-5.3-flash' : GO_DEEPSEEK_MODEL,
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 18, tool: 25, maxTools: 25 },
        connectivity: { web: true, linkedPdf: true },
        ...(cite
          ? {
              openAIBackup: {
                profile: 'owner-gpt-6-1-terra@1',
                maxOutputTokens: 4096,
                maxAttempts: 5
              }
            }
          : {})
      },
      async fetchImpl(_url, { body, method }) {
        if (method === 'HEAD') return new Response(null, { status: 405 });
        if (cite && count === 12) {
          const { OPENAI_RESPONSES_ENDPOINT, OPENAI_RESPONSES_MODEL } =
            await import('../src/providers/openai-responses.mts');
          assert.equal(_url.href, OPENAI_RESPONSES_ENDPOINT);
          const w = JSON.parse(body);
          assert.deepEqual(w.tools, []);
          assert.equal(w.tool_choice, 'none');
          count++;
          assert.ok(w.input.some((m) => m.role === 'system' && m.content?.includes(citation)));
          return Response.json({
            object: 'response',
            model: OPENAI_RESPONSES_MODEL,
            status: 'completed',
            output: [
              {
                type: 'message',
                role: 'assistant',
                status: 'completed',
                content: [
                  { type: 'output_text', text: 'Fabricated fixture NAV 0.32 [[' + citation + ']].' }
                ]
              }
            ]
          });
        }
        const req = JSON.parse(body),
          seen = req.messages
            .filter((m) => m.role === 'tool')
            .map((m) => JSON.parse(m.content).value);
        count++;
        if (count === 1) return proposal(call('html', 'public_web_read', { url: page }));
        const linkId = seen[0].pdfLinks.links[0].id;
        if (count <= 10)
          return proposal(
            call('pdf-' + count, 'public_web_linked_pdf_page', { linkId, page: count - 1 })
          );
        if (count === 11) {
          assert.deepEqual(
            req.tools.map((t) => t.function.name),
            ['render_financial_chart']
          );
          const source = seen.find((v) => v?.kind === 'web-pdf-original-page');
          assert.ok(source?.sourceRef);
          citation = 'PDF:' + source.sourceRef;
          assert.ok(
            !req.messages.some((m) => m.role === 'system' && m.content.includes('deep-evidence@'))
          );
          const off = call('off-menu', 'public_web_linked_pdf_page', { linkId, page: 10 });
          const chart = call('proactive-chart', 'render_financial_chart', {
            dataset: {
              kind: 'financial-columns',
              asOf: '2026-11-18',
              unit: '%',
              keys: ['2025', '2026'],
              series: [{ label: 'NAV', values: [0.32, 0.4] }]
            },
            evidence: [citation]
          });
          return offMenu === 'mixed'
            ? proposal(off, chart)
            : offMenu
              ? proposal(off)
              : proposal(chart);
        }
        assert.equal(count, 12);
        assert.equal(Object.hasOwn(req, 'tools'), false);
        // A complete answer with missing citations now goes directly to Finalization.
        // An empty provider final still exercises the separately authorized alternate.
        if (cite) return result({ content: null });
        return result({ content: 'Fabricated fixture NAV 0.32 [[' + citation + ']].' });
      }
    };
    gui = await startLocalGui(opts);
    const get = (p) => fetch(gui.origin + p).then((r) => r.json());
    const post = (p, v) =>
      fetch(gui.origin + p, {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify(v)
      });
    const conv =
      '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
    const response = await post(conv + '/messages', {
      messageId: 'intensive',
      question: '分析发行人财报，绘制图表，尽可能多。' + (cite ? '请用可点击的原文页引用。' : ''),
      researchDepth: 'auto',
      skillId: 'auto'
    });
    assert.equal(response.status, 202);
    let m;
    for (let i = 0; i < 180; i++) {
      m = (await get(conv)).messages[0];
      if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
      await delay(30);
    }
    assert.equal(m?.status, 'completed', JSON.stringify({ m, count }));
    assert.equal(count, cite ? 13 : 12);
    assert.match(m.output.answer, /Fabricated fixture NAV/);
    assert.equal(m.chartViews?.length ?? 0, offMenu === true ? 0 : 1);
    if (offMenu !== true)
      assert.ok(m.chartViews[0].sources.some((s) => s.url === filing + '#page=1'));
    if (cite) {
      const funding = await inspectResearchRequests({
        projectDir,
        runId: m.runId,
        reservations: [12, 13].map((modelOrdinal) => ({ rootId: m.runId, modelOrdinal }))
      });
      assert.equal(funding[0].inputHash, funding[1].inputHash);
      assert.deepEqual(
        funding.map((x) => x.state),
        ['completed', 'completed']
      );
      const body = conv + '/messages/intensive/body',
        sources = conv + '/messages/intensive/sources';
      const readback = await get(body),
        proof = await get(sources);
      assert.ok(
        proof.readSources.some((r) => r.kind === 'web-pdf-original-page' && r.page === 1 && r.cited)
      );
      await gui.close();
      gui = await startLocalGui(opts);
      assert.deepEqual(await get(body), readback);
      assert.deepEqual((await get(conv)).messages[0].chartViews, m.chartViews);
      assert.equal(count, 13);
    }
  });

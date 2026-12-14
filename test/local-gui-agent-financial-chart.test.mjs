import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { startLocalGui } from '../src/gui-host/server.mts';
import { openAgentChart, readAgentChartViews } from '../src/finance/chart/agent.mts';
import { GO_DEEPSEEK_MODEL, GO_MIMO_MODEL } from '../src/providers/chat.mts';
import { mockWebNetwork } from './fixtures/web-network.mjs';

const url = 'https://example.com/results';
const quotes = ['Revenue 2025Q2 CNY million 18,450', 'Revenue 2025Q3 CNY million 19,287'];
const dataset = {
  kind: 'financial-columns',
  keys: ['2025Q2', '2025Q3'],
  series: [{ label: 'Revenue', values: [18450, 19287] }],
  asOf: '2025-09-30',
  unit: 'CNY million'
};
const proposal = (id, name, args) =>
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
const final = () =>
  Response.json({
    choices: [
      {
        message: {
          role: 'assistant',
          content:
            'The comparison and its limitations are noted. The document values are synthetic.'
        },
        finish_reason: 'stop'
      }
    ]
  });

test('owner Auto accepts structured values from a committed report and reopens the rendered view from History', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/agent-chart-'));
  mockWebNetwork(t, {
    passthroughLoopback: true,
    routes: {
      'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [url]: { body: quotes.join('\n') }
    }
  });
  let gui,
    requests = 0;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const opts = {
    projectDir,
    env: { ETF_GUI_PROVIDER_KEY: 'test-only', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
    liveConfig: {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: 'synthetic',
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 6 },
      connectivity: { web: true }
    },
    async fetchImpl(_url, { body }) {
      requests++;
      const r = JSON.parse(body),
        prior = r.messages.filter((x) => x.role === 'tool');
      assert.ok(r.tools.some((t) => t.function.name === 'render_financial_chart'));
      if (!prior.length) return proposal('report', 'public_web_read', { url });
      if (prior.length === 1) {
        const source = JSON.parse(prior[0].content).value;
        const ref = 'WEB:' + source.manifestSha256 + ':' + source.page;
        return proposal('chart', 'render_financial_chart', {
          dataset,
          evidence: quotes.map((quote, key) => ({ quote, key, ref, series: 0 }))
        });
      }
      assert.equal(JSON.parse(prior.at(-1).content).value.view.provenance, 'document-reported');
      return final();
    }
  };
  gui = await startLocalGui(opts);
  const post = (p, v) =>
    fetch(gui.origin + p, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(v)
    });
  const get = (p) => fetch(gui.origin + p).then((r) => r.json());
  const conv =
    '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
  const response = await post(conv + '/messages', {
    messageId: 'report-chart',
    question: 'Show a chart from the publisher’s latest quarterly results.',
    skillId: 'auto'
  });
  assert.equal(response.status, 202, await response.text());
  let m;
  for (let i = 0; i < 100; i++) {
    m = (await get(conv)).messages[0];
    if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
    await delay(30);
  }
  assert.equal(m?.status, 'completed', JSON.stringify(m));
  assert.deepEqual(m.chartViews[0].series[0].values, [18450, 19287]);
  assert.equal(m.chartViews[0].sources[0].url, url);
  assert.equal(m.chartViews[0].provenance, 'document-reported');
  await gui.close();
  gui = await startLocalGui(opts);
  const cold = (await get(conv)).messages[0];
  assert.deepEqual(cold.chartViews, m.chartViews);
  assert.equal(cold.output.answer, m.output.answer);
  assert.equal(requests, 3);
});

test('cross-run or altered evidence cannot gain source-checked attribution; script-equivalent payload is accepted', async () => {
  const r = { runId: 'fixture', snapshot: { messages: [] } };
  const t = openAgentChart({ readRun: () => r });
  const c = {
    id: 'chart1',
    name: t.name,
    arguments: {
      dataset,
      evidence: [{ key: 0, series: 0, ref: 'WEB:' + 'e'.repeat(64) + ':1', quote: quotes[0] }]
    }
  };
  r.snapshot.messages.push({ role: 'assistant', calls: [c] });
  const v = await t.execute(c.arguments, { callId: c.id });
  assert.equal(v.status, 'saved');
  assert.equal(v.view.provenance, 'agent-supplied');
  assert.deepEqual(v.view.sources, []);
  r.snapshot.messages.push({
    role: 'tool',
    callId: c.id,
    result: { callId: c.id, status: 'succeeded', dispatched: true, value: v }
  });
  assert.equal((await readAgentChartViews(r)).length, 1);
  assert.equal(
    (
      await t.execute(
        { dataset: { ...dataset, series: [{ label: 'invalid', values: [1, Infinity] }] } },
        { callId: 'bad' }
      )
    ).reason,
    'CHART_DATA_INVALID'
  );
  await assert.rejects(
    t.verifyResult({ ...v, view: { ...v.view, provenance: 'document-reported' } }, { call: c }),
    { code: 'CHART_RESULT_CHANGED' }
  );
});

test('PDF page citations are from accepted original reads, not invented URLs', async () => {
  const r = { runId: 'pdf-proof', snapshot: { messages: [] } };
  const sourceRef = 'web-pdf-page:sha256:' + 'd'.repeat(64),
    body = ['Reporting cutoff: September 30, 2025.', ...quotes].join('\n');
  const pdf = { id: 'pdf1', name: 'public_web_linked_pdf_page', arguments: { page: 2 } };
  const result = {
    kind: 'web-pdf-original-page',
    url: 'https://example.com/quarter.pdf',
    page: 2,
    sourceRef,
    text: body,
    sha256: createHash('sha256').update(body).digest('hex')
  };
  r.snapshot.messages.push(
    { role: 'assistant', calls: [pdf] },
    {
      role: 'tool',
      callId: pdf.id,
      result: { callId: pdf.id, status: 'succeeded', dispatched: true, value: result }
    }
  );
  const arguments_ = {
    dataset,
    evidence: quotes.map((quote, key) => ({ quote, key, ref: 'PDF:' + sourceRef, series: 0 }))
  };
  r.snapshot.messages.push({
    role: 'assistant',
    calls: [{ id: 'chart', name: 'render_financial_chart', arguments: arguments_ }]
  });
  const v = await openAgentChart({ readRun: () => r }).execute(arguments_, { callId: 'chart' });
  assert.equal(v.view.provenance, 'document-reported');
  assert.equal(v.view.sources[0].url, 'https://example.com/quarter.pdf#page=2');
  const simple = await openAgentChart({ readRun: () => r }).execute(
    { dataset, evidence: ['PDF:' + sourceRef] },
    { callId: 'chart' }
  );
  assert.equal(simple.view.sources[0].url, v.view.sources[0].url);
  assert.equal(simple.view.provenance, 'agent-supplied', 'a source link is not point-level proof');
  const dateSafe = openAgentChart({ readRun: () => r, dateSafe: true });
  assert.equal((await dateSafe.execute(arguments_, { callId: 'chart' })).view.asOf, '2025-09-30');
  assert.equal((await dateSafe.execute({ dataset }, { callId: 'chart' })).view.asOf, null);
  const tampered = {
    ...arguments_,
    dataset: { ...dataset, series: [{ label: 'Revenue', values: [19287, 18450] }] }
  };
  const disputed = await openAgentChart({ readRun: () => r }).execute(tampered, {
    callId: 'chart'
  });
  assert.equal(disputed.view.provenance, 'agent-supplied');
});

test('accepts names and units actually proposed by the live model; mixed units get specific guidance', async () => {
  const t = openAgentChart({ readRun: () => ({ runId: 'aliases', snapshot: { messages: [] } }) });
  const call = (kind, unit, keys, series) =>
    t.execute({ dataset: { ...dataset, kind, unit, keys, series } }, { callId: 'chart' });
  const bar = await call('bar', '亿元人民币', dataset.keys, [
    { label: '营业收入', values: [1845.04, 1928.69] }
  ]);
  assert.equal(bar.view.kind, 'financial-columns');
  assert.equal(bar.view.unit, 'CNY 100 million');
  assert.equal(bar.view.series[0].values[1], 1928.69);
  const advertised = await call(
    'bar',
    'CNY 100 million（亿元人民币）',
    dataset.keys,
    dataset.series
  );
  assert.equal(advertised.view.unit, 'CNY 100 million');
  assert.deepEqual(advertised.view.series[0].values, dataset.series[0].values);
  const counted = await call('bar', '项', ['A', 'B'], [{ label: '数量', values: [2, 3] }]);
  assert.equal(counted.view.unit, 'count');
  const pie = await call('donut', '%', ['A', 'B'], [{ label: '结构', values: [60, 40] }]);
  assert.equal(pie.view.chart, 'pie');
  const line = await call('line', 'RMB million', dataset.keys, dataset.series);
  assert.deepEqual(line.view.keys, dataset.keys);
  assert.equal(line.view.chart, 'bar');
  const mix = await call('combo-bar-line', '亿元人民币 / %', dataset.keys, dataset.series);
  assert.equal(mix.reason, 'CHART_UNIT_UNSUPPORTED');
  assert.match(mix.hint, /percentages/);
});

test('date-safe agent chart accepts null and drops a cutoff absent from the current question and retained sources', async () => {
  const dataset = {
    kind: 'financial-columns',
    asOf: null,
    unit: '%',
    keys: ['Q1', 'Q2', 'Q3'],
    series: [{ label: 'Growth', values: [null, 10, 10] }]
  };
  const readRun = () => ({ runId: 'date-safe', snapshot: { messages: [] } });
  const render = (d, operatorText) =>
    openAgentChart({ readRun, dateSafe: true, operatorText }).execute(
      { dataset: d },
      { callId: 'chart' }
    );
  for (const asOf of [null, '2025-09-30']) {
    const v = await render({ ...dataset, asOf }, 'Synthetic Q1 Q2 Q3 only');
    assert.equal(v.status, 'saved');
    assert.equal(v.view.asOf, null);
    assert.deepEqual(v.view.series[0].values, [null, 10, 10]);
  }
  const known = await render({ ...dataset, asOf: '2026-09-30' }, 'Cutoff: September 30, 2026.');
  assert.equal(known.view.asOf, '2026-09-30');
  const bad = await render(
    { ...dataset, kind: 'financial-trend', keys: ['2026-07-31', '2026-08-31', '2026-09-30'] },
    'Synthetic Q1 Q2 Q3 only'
  );
  assert.equal(bad.status, 'unavailable');
  const legacy = await openAgentChart({ readRun }).execute(
    { dataset: { ...dataset, asOf: '2025-09-30' } },
    { callId: 'chart' }
  );
  assert.equal(legacy.view.asOf, '2025-09-30');
});

for (const group of ['before', 'mixed', 'acquisition-only'])
  test('acquisition exhaustion ' + group + ' allows chart and publication', async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/research-control-'));
    mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
        [url]: { body: quotes.join('\n') },
        [url + '-second']: { body: quotes.join('\n') }
      }
    });
    const hasSecondSource = group !== 'before',
      acquisitionOnly = group === 'acquisition-only',
      turns = acquisitionOnly ? 4 : 3;
    let gui;
    const wire = [];
    t.after(async () => {
      await gui?.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    const opts = {
      projectDir,
      env: { ETF_GUI_PROVIDER_KEY: 'test-only', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: 'synthetic',
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: {
          model: turns,
          maxRounds: 6,
          maxTools: hasSecondSource ? 2 : 1,
          tool: hasSecondSource ? 2 : 1
        },
        connectivity: { web: true }
      },
      async fetchImpl(_url, { body }) {
        const r = JSON.parse(body),
          prior = r.messages.filter((x) => x.role === 'tool');
        wire.push(r);
        if (wire.length === 1) return proposal('source', 'public_web_read', { url });
        if (wire.length === 2 || (acquisitionOnly && wire.length === 3)) {
          assert.equal(
            r.tools.some((t) => t.function.name === 'public_web_read'),
            hasSecondSource && wire.length === 2
          );
          assert.ok(r.tools.some((t) => t.function.name === 'render_financial_chart'));
          const source = JSON.parse(prior[0].content).value,
            ref = 'WEB:' + source.manifestSha256 + ':' + source.page;
          const chart = {
            dataset,
            evidence: quotes.map((quote, key) => ({ quote, key, ref, series: 0 }))
          };
          if (!hasSecondSource || wire.length === 3)
            return proposal('chart', 'render_financial_chart', chart);
          const calls = [
            ['second-source', 'public_web_read', { url: url + '-second' }],
            ['extra-source', 'public_web_read', { url: url + '-unregistered-on-fixture' }],
            ...(acquisitionOnly ? [] : [['chart', 'render_financial_chart', chart]])
          ];
          return Response.json({
            choices: [
              {
                message: {
                  role: 'assistant',
                  tool_calls: calls.map(([id, name, args]) => ({
                    id,
                    type: 'function',
                    function: { name, arguments: JSON.stringify(args) }
                  }))
                },
                finish_reason: 'tool_calls'
              }
            ]
          });
        }
        return final();
      }
    };
    gui = await startLocalGui(opts);
    const post = (p, v) =>
      fetch(gui.origin + p, {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify(v)
      });
    const get = (p) => fetch(gui.origin + p).then((r) => r.json());
    const conv =
      '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
    const response = await post(conv + '/messages', {
      messageId: 'research-control',
      question: '根据腾讯财报绘制相关解读的图表，要尽可能多',
      skillId: 'auto',
      researchDepth: 'auto'
    });
    assert.equal(response.status, 202, await response.text());
    let m;
    for (let i = 0; i < 120; i++) {
      m = (await get(conv)).messages[0];
      if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
      await delay(30);
    }
    assert.equal(m.status, 'completed', JSON.stringify(m));
    assert.equal(wire.length, turns);
    assert.match(wire[0].messages[0].content, /deep-evidence@4/);
    assert.equal(
      wire
        .flatMap((r) => r.messages)
        .filter(
          (m) => m.role === 'system' && m.content.includes('Evidence acquisition advisory: 80%')
        ).length,
      1
    );
    assert.equal(Object.hasOwn(wire.at(-1), 'tools'), false);
    assert.equal(Object.hasOwn(wire.at(-1), 'tool_choice'), false);
    assert.equal(m.chartViews.length, 1);
    if (hasSecondSource) {
      const refused = wire
        .at(-1)
        .messages.find((m) => m.role === 'tool' && m.tool_call_id === 'extra-source');
      assert.ok(refused);
      assert.match(refused.content, /TOOL_LIMIT/);
      const second = wire
        .at(-1)
        .messages.find((m) => m.role === 'tool' && m.tool_call_id === 'second-source');
      assert.match(second?.content ?? '', /public-web-page@/);
    }
    await gui.close();
    gui = await startLocalGui(opts);
    const cold = (await get(conv)).messages[0];
    assert.deepEqual(cold.chartViews, m.chartViews);
    assert.equal(cold.output.answer, m.output.answer);
    assert.equal(wire.length, turns);
  });

for (const provider of ['deepseek', 'glm'])
  test(`a filing with eight distinct backed charts survives an empty ${provider} final and cold History retains them`, async (t) => {
    await mkdir('test-output', { recursive: true });
    const projectDir = await mkdtemp(resolve('test-output/filing-chart-cap-'));
    const cases = Array.from({ length: 8 }, (_, i) => ({
      label: 'Metric ' + (i + 1),
      values: [100 + i, 200 + i]
    }));
    const lines = cases.flatMap(({ label, values }) =>
      values.map((v, i) => label + ' 2025Q' + (i + 2) + ' CNY million ' + v)
    );
    mockWebNetwork(t, {
      passthroughLoopback: true,
      routes: {
        'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
        [url]: { body: lines.join('\n') }
      }
    });
    let gui;
    const wire = [];
    t.after(async () => {
      await gui?.close();
      await rm(projectDir, { recursive: true, force: true });
    });
    const glm = provider === 'glm';
    const opts = {
      projectDir,
      env: {
        ETF_GUI_PROVIDER_KEY: 'test-only',
        ETF_GUI_AGENT_FINANCIAL_CHART: '1',
        ...(glm ? { ETF_OPENAI_API_KEY: 'synthetic-existing-openai-route' } : {})
      },
      liveConfig: {
        gateway: {
          provider: 'opencode-go-owner',
          endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
          model: glm ? 'glm-5.3-flash' : GO_DEEPSEEK_MODEL,
          apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
        },
        limits: { model: 12, maxRounds: 12, maxTools: 12, tool: 12 },
        ...(glm
          ? {
              openAIBackup: {
                profile: 'owner-gpt-6-1-terra@1',
                maxOutputTokens: 4096,
                maxAttempts: 5
              }
            }
          : { goMimoFallback: 'exact-go-model-not-found@1' }),
        connectivity: { web: true }
      },
      async fetchImpl(_url, { body, method }) {
        if (method === 'HEAD') return new Response(null, { status: 405 });
        const request = JSON.parse(body);
        wire.push(request);
        if (glm && wire.length === 11) {
          const { OPENAI_RESPONSES_ENDPOINT, OPENAI_RESPONSES_MODEL } =
            await import('../src/providers/openai-responses.mts');
          assert.equal(_url.href, OPENAI_RESPONSES_ENDPOINT);
          assert.equal(request.model, OPENAI_RESPONSES_MODEL);
          assert.equal(request.tools?.length ?? 0, 0);
          assert.ok(request.input.some((x) => x.type === 'function_call_output'));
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
                  { type: 'output_text', text: 'Synthetic filing analysis from saved evidence.' }
                ]
              }
            ]
          });
        }
        if (wire.length === 1) return proposal('source-eight', 'public_web_read', { url });
        const prior = request.messages.filter((m) => m.role === 'tool');
        if (wire.length <= 9) {
          const i = wire.length - 2,
            source = JSON.parse(prior[0].content).value,
            ref = 'WEB:' + source.manifestSha256 + ':' + source.page;
          return proposal('chart-eight-' + i, 'render_financial_chart', {
            dataset: { ...dataset, series: [cases[i]] },
            evidence: lines
              .slice(i * 2, i * 2 + 2)
              .map((quote, key) => ({ quote, key, ref, series: 0 }))
          });
        }
        assert.equal(Object.hasOwn(request, 'tools'), false);
        assert.match(request.messages.map((m) => m.content).join('\n'), /protected delivery turn/);
        if (wire.length === 10) {
          assert.equal(request.model, glm ? 'glm-5.3-flash' : GO_DEEPSEEK_MODEL);
          return Response.json({
            choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'stop' }]
          });
        }
        assert.equal(wire.length, 11);
        assert.equal(request.model, GO_MIMO_MODEL);
        assert.deepEqual(wire[9].messages, request.messages);
        return final();
      }
    };
    gui = await startLocalGui(opts);
    const post = (p, v) =>
      fetch(gui.origin + p, {
        method: 'POST',
        headers: { origin: gui.origin, 'content-type': 'application/json' },
        body: JSON.stringify(v)
      });
    const get = (p) => fetch(gui.origin + p).then((r) => r.json());
    const conv =
      '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
    const accepted = await post(conv + '/messages', {
      messageId: 'eight-charts',
      question: '根据腾讯财报绘制相关解读的图表，要尽可能多',
      skillId: 'auto',
      researchDepth: 'auto'
    });
    assert.equal(accepted.status, 202);
    let m;
    for (let i = 0; i < 120; i++) {
      m = (await get(conv)).messages[0];
      if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
      await delay(30);
    }
    assert.equal(m?.status, 'completed', JSON.stringify(m));
    assert.equal(wire.length, 11);
    assert.equal(m.chartViews.length, 8);
    assert.equal(
      m.chartViews.every((v) => v.sources[0]?.url === url),
      true
    );
    await gui.close();
    gui = await startLocalGui(opts);
    const cold = (await get(conv)).messages[0];
    assert.deepEqual(cold.chartViews, m.chartViews);
    assert.equal(cold.output.answer, m.output.answer);
  });

test('event annotations preserve exact in-range dates with original or operator wording; unsupported markers do not suppress the chart', async () => {
  const asOf = '2026-01-07',
    keys = ['2026-01-02', '2026-01-05', asOf];
  const time = {
    kind: 'financial-trend',
    unit: 'HKD',
    asOf,
    keys,
    series: [{ label: 'Close', values: [400, 382.4, null] }]
  };
  const body = 'January 5, 2026: Released a new filing. Prospectus published.';
  const sourceRef = 'web-pdf-page:sha256:' + 'a'.repeat(64),
    ref = 'PDF:' + sourceRef;
  const pdf = { id: 'pdf-event', name: 'public_web_linked_pdf_page', arguments: { page: 2 } };
  const value = {
    kind: 'web-pdf-original-page',
    url: 'https://example.com/events.pdf',
    page: 2,
    sourceRef,
    text: body,
    sha256: createHash('sha256').update(body).digest('hex')
  };
  const run = {
    runId: 'time-fixture',
    snapshot: {
      messages: [
        { role: 'assistant', calls: [pdf] },
        {
          role: 'tool',
          callId: pdf.id,
          result: { callId: pdf.id, status: 'succeeded', dispatched: true, value }
        }
      ]
    }
  };
  const events = [
    {
      date: keys[1],
      label: 'Released a new filing',
      details: 'Prospectus published',
      ref,
      quote: body
    },
    { date: keys[0], label: 'User supplied opening', series: 0 },
    { date: keys[1], label: 'Invented event', ref, quote: body },
    { date: keys[1], label: 'User supplied opening' },
    { date: '2026-01-03', label: 'User supplied opening' },
    { date: '2026-01-03', label: 'Synthetic policy starts' },
    { date: '2026-01-08', label: 'Outside selected window' },
    { date: asOf, label: 'User supplied opening' }
  ];
  const arguments_ = { dataset: time, events };
  const call = { id: 'event-chart', name: 'render_financial_chart', arguments: arguments_ };
  run.snapshot.messages.push({ role: 'assistant', calls: [call] });
  const options = {
    operatorText:
      '2026-01-02 User supplied opening; 2026-01-05 Different event; 2026-01-03 Synthetic policy starts; 2026-01-07; 2026-01-08 Outside selected window'
  };
  const skill = openAgentChart({ readRun: () => run, ...options });
  const result = await skill.execute(arguments_, { callId: call.id });
  assert.equal(result.status, 'saved');
  assert.deepEqual(result.view.events, [
    { date: keys[0], series: 0, label: 'User supplied opening' },
    { date: '2026-01-03', series: 0, label: 'Synthetic policy starts' },
    {
      date: keys[1],
      series: 0,
      label: 'Released a new filing',
      details: 'Prospectus published',
      ref
    }
  ]);
  assert.equal(result.view.sources[0].url, 'https://example.com/events.pdf#page=2');
  assert.equal(
    result.view.provenance,
    'agent-supplied',
    'event evidence alone does not prove the numeric series'
  );
  assert.deepEqual(result.view.series[0].values, [400, 382.4, null]);
  run.snapshot.messages.push({
    role: 'tool',
    callId: call.id,
    result: { callId: call.id, status: 'succeeded', dispatched: true, value: result }
  });
  assert.deepEqual(await readAgentChartViews(run, options), [result.view]);
  await assert.rejects(
    skill.verifyResult({ ...result, view: { ...result.view, events: [] } }, { call }),
    { code: 'CHART_RESULT_CHANGED' }
  );
  const bad = await skill.execute(
    { dataset: time, events: [{ date: asOf, label: 'User supplied opening' }] },
    { callId: call.id }
  );
  assert.equal(bad.status, 'saved');
  assert.equal(bad.view.events, undefined);
});

for (const variant of [
  'empty-with-evidence',
  'empty-without-evidence',
  'malformed-with-evidence'
]) {
  test(
    'protected owner final ' +
      variant +
      ' never redispatches research and only publishes paired originals',
    async (t) => {
      await mkdir('test-output', { recursive: true });
      const projectDir = await mkdtemp(resolve('test-output/empty-protected-final-'));
      mockWebNetwork(t, {
        passthroughLoopback: true,
        routes: {
          'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
          [url]: { body: quotes.join('\n') + '\n[ignored](https://example.com/fake)' }
        }
      });
      let gui,
        requests = 0;
      const hasEvidence = variant !== 'empty-without-evidence';
      t.after(async () => {
        await gui?.close();
        await rm(projectDir, { recursive: true, force: true });
      });
      const opts = {
        projectDir,
        env: { ETF_GUI_PROVIDER_KEY: 'synthetic-test-key', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
        liveConfig: {
          gateway: {
            provider: 'opencode-go-owner',
            endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
            model: GO_DEEPSEEK_MODEL,
            apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
          },
          limits: { model: hasEvidence ? 3 : 1 },
          connectivity: { web: true }
        },
        async fetchImpl(_url, { body }) {
          const rq = JSON.parse(body);
          requests++;
          if (hasEvidence && requests === 1)
            return proposal('recovery-original', 'public_web_read', { url });
          if (hasEvidence && requests === 2) {
            const source = JSON.parse(rq.messages.find((x) => x.role === 'tool').content).value;
            const ref = 'WEB:' + source.manifestSha256 + ':' + source.page;
            return proposal('recovery-saved-chart', 'render_financial_chart', {
              dataset,
              evidence: quotes.map((quote, key) => ({ quote, key, ref, series: 0 }))
            });
          }
          assert.equal(requests, hasEvidence ? 3 : 1);
          assert.equal(Object.hasOwn(rq, 'tools'), false);
          if (variant === 'malformed-with-evidence') return Response.json({ choices: [] });
          return Response.json({
            choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'stop' }]
          });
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
      const accepted = await post(conv + '/messages', {
        messageId: 'empty-final',
        question: '根据刚读到的公开原文，做一份有图表的早报，我要汇报用。',
        skillId: 'auto',
        researchDepth: 'auto'
      });
      assert.equal(accepted.status, 202, await accepted.text());
      let m;
      for (let i = 0; i < 100; i++) {
        m = (await get(conv)).messages[0];
        if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
        await delay(30);
      }
      if (variant !== 'empty-with-evidence') {
        assert.equal(m?.status, 'failed', JSON.stringify(m));
        assert.equal(m.code, 'PROVIDER_PROTOCOL_INVALID');
        assert.equal(m.output, null);
      } else {
        assert.equal(m?.status, 'completed', JSON.stringify(m));
        assert.match(m.output.answer, /部分交付|Partial answer/);
        assert.match(m.output.answer, /Revenue 2025Q2 CNY million 18,450/);
        assert.match(m.output.answer, /\[\[WEB:[a-f0-9]{64}:1\]\]/);
        assert.match(m.output.answer, /\\\[ignored\\\]/);
        assert.equal(m.chartViews.length, 1);
        assert.deepEqual(m.chartViews[0].series[0].values, [18450, 19287]);
        await gui.close();
        gui = await startLocalGui(opts);
        const cold = (await get(conv)).messages[0];
        assert.equal(cold.output.answer, m.output.answer);
        assert.deepEqual(cold.chartViews, m.chartViews);
      }
      assert.equal(requests, hasEvidence ? 3 : 1);
    }
  );
}

test('repeated identical invalid chart arguments yield a protected final without exhausting research capacity', async (t) => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/stalled-chart-delivery-'));
  mockWebNetwork(t, {
    passthroughLoopback: true,
    routes: {
      'https://example.com/robots.txt': { body: 'User-agent: *\nAllow: /\n' },
      [url]: { body: quotes.join('\n') }
    }
  });
  let gui,
    turns = 0;
  t.after(async () => {
    await gui?.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  gui = await startLocalGui({
    projectDir,
    env: { ETF_GUI_PROVIDER_KEY: 'synthetic-test-key', ETF_GUI_AGENT_FINANCIAL_CHART: '1' },
    liveConfig: {
      gateway: {
        provider: 'opencode-go-owner',
        endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions',
        model: GO_DEEPSEEK_MODEL,
        apiKeyEnv: 'ETF_GUI_PROVIDER_KEY'
      },
      limits: { model: 12, maxRounds: 12 },
      connectivity: { web: true }
    },
    async fetchImpl(_url, { body }) {
      const rq = JSON.parse(body);
      turns++;
      if (turns === 1) return proposal('stalled-original', 'public_web_read', { url });
      if (turns <= 4)
        return proposal('invalid-' + turns, 'render_financial_chart', {
          dataset: { ...dataset, keys: ['bad'], series: dataset.series }
        });
      assert.equal(turns, 5);
      assert.equal(Object.hasOwn(rq, 'tools'), false);
      assert.match(rq.messages.map((x) => x.content).join('\n'), /Chart retries were rejected/);
      return Response.json({
        choices: [{ message: { role: 'assistant', content: null }, finish_reason: 'stop' }]
      });
    }
  });
  const post = (p, v) =>
    fetch(gui.origin + p, {
      method: 'POST',
      headers: { origin: gui.origin, 'content-type': 'application/json' },
      body: JSON.stringify(v)
    });
  const get = (p) => fetch(gui.origin + p).then((r) => r.json());
  const conv =
    '/api/conversations/' + (await post('/api/conversations', {}).then((r) => r.json())).id;
  const accepted = await post(conv + '/messages', {
    messageId: 'stalled-charts',
    question: '做一份有图表的深度早报',
    skillId: 'auto',
    researchDepth: 'deep'
  });
  assert.equal(accepted.status, 202, await accepted.text());
  let m;
  for (let i = 0; i < 120; i++) {
    m = (await get(conv)).messages[0];
    if (m && !m.working && ['completed', 'failed'].includes(m.status)) break;
    await delay(30);
  }
  assert.equal(m?.status, 'completed', JSON.stringify(m));
  assert.match(m.output.answer, /部分交付/);
  assert.match(m.output.answer, /\[\[WEB:[a-f0-9]{64}:1\]\]/);
  assert.equal(turns, 5);
  assert.equal(m.chartViews?.length ?? 0, 0);
});

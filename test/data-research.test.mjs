import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { localProvider } from '../packages/data-bridge/index.mjs';
import { runLocal } from '../src/agent/run.mts';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { execFileSync } from 'node:child_process';
await mkdir('test-output', { recursive: true });
const api = () => import('../src/data/research.mjs');
const on = '2026-01-01',
  end = '2026-01-02';
const metric = randomUUID();
const series = {
  metric,
  title: '流量',
  revision: '1',
  subject: 'ABC',
  unit: '份',
  basis: 'daily',
  currency: null,
  rows: [on, end].map((observedOn, i) => ({
    observedOn,
    disclosedOn: observedOn,
    value: String(i * 2),
    source: {
      provider: 'fixture',
      reference: 'synthetic:' + observedOn,
      identityEvidence: 'synthetic'
    }
  }))
};
const opts = () => ({
  providers: { custom: localProvider([series]) },
  authorize: () => true,
  maxReads: 4
});
function tool(session, name) {
  return session.extensions.find((t) => t.name === name);
}
async function invoke(session, name, args, id = 'x') {
  const t = tool(session, name);
  t.validate(args);
  return t.execute(args, { callId: id });
}
test('1.2 discovery, paging, permission revocation and budget before and after dispatch', async () => {
  const { createDataSession } = await api();
  let granted = true,
    reads = 0;
  const provider = localProvider(
    Array.from({ length: 9 }, (_, i) => ({ ...series, metric: metric + i }))
  );
  const query = provider.query;
  provider.query = (...args) => {
    reads++;
    return query(...args);
  };
  const session = createDataSession({
    ...opts(),
    providers: { test: provider },
    authorize: () => granted,
    maxReads: 1
  });
  const page = await invoke(session, 'search_data', { text: '流量' });
  assert.ok(page.next > 0);
  const { handle } = (await invoke(session, 'search_data', { text: '流量', offset: page.next }))
    .items[0];
  assert.equal((await invoke(session, 'describe_data', { handle })).unit, '份');
  await assert.rejects(invoke(session, 'query_data', { handle, from: on, on: end }), /BUDGET/);
  assert.equal(reads, 0);
  await invoke(session, 'query_data', { handle, on });
  assert.equal(reads, 1);
  granted = false;
  await assert.rejects(invoke(session, 'search_data', { text: '' }), /REVOKED/);
  await assert.rejects(invoke(session, 'query_data', { handle, on }), /REVOKED/);
  assert.equal(reads, 1);
});
test('1.3 real runtime commits a sourced result, chart and answer, forged reads fail', async (t) => {
  const { createDataSession, renderDataReport } = await api();
  const session = createDataSession(opts());
  await assert.rejects(invoke(session, 'read_data', { receipt: 'fake' }), /RECEIPT/);
  const out = await mkdtemp(resolve('test-output/data-run-'));
  t.after(() => rm(out, { recursive: true, force: true }));
  const result = await runLocal({
    question: '核对 ABC 流量',
    outputRoot: out,
    signal: new AbortController().signal,
    extensions: session.extensions,
    allowedTools: session.extensions.map((x) => x.name),
    gateway: {
      mode: 'local-stdio',
      async next({ messages }) {
        session.observe(messages);
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        const call = (name, args) => ({
          kind: 'calls',
          calls: [{ name, id: 'call' + values.length, arguments: args }]
        });
        if (!values.length) return call('search_data', { text: '流量' });
        if (values.length === 1)
          return call('query_data', { handle: values[0].items[0].handle, from: on, on: end });
        if (values.length === 2)
          return call('read_data', { receipt: values[1].receipt, offset: 1 });
        return {
          kind: 'final',
          text:
            '流量为' + values[2].rows[0].value + '份，来源 ' + values[2].rows[0].source.reference
        };
      }
    }
  });
  assert.equal(result.status, 'completed', JSON.stringify(result));
  assert.match(result.answer, /2份，来源 synthetic/);
  const html = renderDataReport(result, session.evidence());
  assert.match(html, /<svg/);
  assert.match(html, /synthetic:2026-01-01/);
  assert.match(html, /流量/);
});
test('2.2 compare exact readings without treating duplicated origins or different bases as corroboration', async () => {
  const { compareData } = await api();
  const a = {
    ...series,
    rows: series.rows.map((r) => ({ ...r, status: 'available', on: r.observedOn }))
  };
  const b = structuredClone(a);
  assert.equal(compareData(a, b).status, 'same-origin');
  b.rows[1].value = '2.0000000000000000001';
  assert.equal(compareData(a, b).status, 'conflict');
  b.basis = 'adjusted';
  assert.equal(compareData(a, b).status, 'incomparable');
});
test('3.3 metadata cannot activate an analysis Skill and explicit approval is content bound', async () => {
  const { createDataSession } = await api();
  const skill = { id: 'flow', text: 'Inspect the dates' };
  const s = createDataSession({ ...opts(), skills: [skill] });
  assert.equal(tool(s, 'read_data_skill'), undefined);
  const enabled = createDataSession({ ...opts(), skills: [skill], approvedSkills: [{ ...skill }] });
  assert.equal((await invoke(enabled, 'read_data_skill', { id: 'flow' })).text, skill.text);
  assert.equal(
    tool(
      createDataSession({
        ...opts(),
        skills: [{ ...skill, text: 'changed' }],
        approvedSkills: [skill]
      }),
      'read_data_skill'
    ),
    undefined
  );
});
test('CLI rejects unapproved sharing before invoking external sources', async (t) => {
  const dir = await mkdtemp(resolve('test-output/data-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'data.json');
  await writeFile(
    file,
    JSON.stringify({ connections: { demo: { type: 'local', file: 'bad.json' } } })
  );
  assert.throws(
    () =>
      execFileSync(
        process.execPath,
        ['src/agent/cli.mjs', '--task', 'test', '--data-config', file],
        { stdio: 'pipe', input: '' }
      ),
    /DATA_MODEL_ACCESS_REQUIRED/
  );
  assert.ok(await readFile(file));
});
test('2.1 Wind registration keeps a single bounded dispatch, missing days and request-only identity', async () => {
  const { windProvider } = await import('../src/data/wind.mjs');
  const { createBridge } = await import('../packages/data-bridge/index.mjs');
  let count = 0;
  const query = { windCode: '510300.SH', beginDate: on, endDate: end };
  const wind = await windProvider(query, {
    async execute(args) {
      count++;
      assert.deepEqual(args, query);
      return {
        schemaVersion: 'wind-fund-daily-close@1',
        ...query,
        asOf: end,
        identityConfirmation: 'request-only',
        source: {
          provider: 'Wind',
          domain: 'fund_data',
          tool: 'get_fund_kline',
          priceField: 'MATCH',
          period: '1d',
          adjustment: 'unadjusted',
          suspended: 'excluded-by-request'
        },
        rows: [{ date: end, close: 1.23 }]
      };
    }
  });
  const b = createBridge({ wind });
  const { handle, basis } = b.search()[0];
  assert.equal(basis, 'close-unadjusted');
  assert.equal((await b.query(handle, { on })).status, 'missing');
  assert.equal((await b.query(handle, { on: end })).source.identityEvidence, 'request-only');
  assert.equal(count, 1);
  await assert.rejects(b.query(handle, { on: '2026-01-03' }), /SOURCE_FAILED/);
  assert.equal(count, 1);
  assert.throws(
    () => windProvider({ ...query, endDate: '2026-02-01' }, {}),
    /GUI_WIND_INVALID_QUERY/
  );
});
test('2.2 on-demand research includes generic discovery for novel terms and charges dispatched reads', async () => {
  const { projectResearchToolMenu, planResearchToolMenu } =
    await import('../src/tools/research-tool-menu.mts');
  const { researchToolPolicy } = await import('../src/research-project/budget-policy.mts');
  const { hasResearchEvidence } = await import('../src/tools/research-intent.mts');
  const tools = ['search_data', 'describe_data', 'query_data', 'read_data', 'compare_data'].map(
    (name) => ({ name })
  );
  assert.deepEqual(
    projectResearchToolMenu(tools, planResearchToolMenu({ question: 'ABC 流量' }), [], {
      controlled: false,
      rounds: 0
    }),
    tools
  );
  assert.equal(hasResearchEvidence(tools), true);
  assert.deepEqual(researchToolPolicy('query_data'), { kind: 'evidence', debit: true });
});
test('1.2 revocation during dispatch blocks the result, and forged or repeated commits cannot be used', async () => {
  const { createDataSession } = await api();
  let granted = true;
  const provider = localProvider([series]);
  const session = createDataSession({
    ...opts(),
    providers: {
      bad: {
        ...provider,
        query() {
          granted = false;
          return [series.rows[0]];
        }
      }
    },
    authorize: () => granted
  });
  const { handle } = (await invoke(session, 'search_data', { text: '' })).items[0];
  await assert.rejects(invoke(session, 'query_data', { handle, on }), /REVOKED/);
  const safe = createDataSession(opts());
  const args = { handle: (await invoke(safe, 'search_data', { text: '' })).items[0].handle, on };
  const value = await invoke(safe, 'query_data', args, 'ok');
  const call = { role: 'assistant', calls: [{ id: 'ok', name: 'query_data', arguments: args }] };
  const frame = {
    role: 'tool',
    callId: 'ok',
    result: { status: 'succeeded', callId: 'ok', dispatched: true, value }
  };
  safe.observe([call, frame, frame]);
  assert.equal(safe.evidence().length, 0);
  value.rows[0].value = '99';
  safe.observe([call, frame]);
  assert.equal(safe.evidence().length, 0);
});
test('3.2 native MCP series are discovered without configuring metric names and checked before use', async () => {
  const { discoverSeries } = await import('../src/data/discovery.mjs');
  const { createBridge } = await import('../packages/data-bridge/index.mjs');
  const { rows, ...descriptor } = series;
  const item = { ...descriptor, query: { metric } };
  let response = { ...descriptor, ...rows[0], status: 'available' };
  const client = {
    async callTool({ name, arguments: args }) {
      if (name === 'list_data')
        return {
          structuredContent: { items: [{ id: 'novel', series: [item] }], nextCursor: null }
        };
      assert.equal(name, 'query_data');
      assert.equal(args.query.metric, metric);
      return { structuredContent: { status: 'available', observation: response } };
    }
  };
  const bridge = createBridge(await discoverSeries(client, 'demo'));
  const [{ handle }] = bridge.search(metric);
  assert.equal((await bridge.query(handle, { on })).value, '0');
  response = { ...response, unit: 'changed' };
  await assert.rejects(bridge.query(handle, { on }), /SOURCE_FAILED/);
});
test('report escapes provider titles in SVG and preserves gaps', async () => {
  const { renderDataReport } = await api();
  const html = renderDataReport({ answer: '<script>' }, [
    {
      ...series,
      title: '" onload="boom',
      rows: [
        ...series.rows.map((r) => ({ ...r, on: r.observedOn, status: 'available' })).slice(0, 1),
        { on: end, status: 'missing', value: null }
      ]
    }
  ]);
  assert.doesNotMatch(html, / onload="boom|<script>|<line /);
});
test('calculation uses exact decimal differences from committed receipts and rejects synthetic receipt ids', async () => {
  const { createDataSession } = await api();
  const data = structuredClone(series);
  data.rows[0].value = '9007199254740992.01';
  data.rows[1].value = '9007199254740992.02';
  const session = createDataSession({ ...opts(), providers: { exact: localProvider([data]) } });
  const { handle } = (await invoke(session, 'search_data', { text: '' })).items[0];
  const args = { handle, from: on, on: end };
  const value = await invoke(session, 'query_data', args, 'c');
  await assert.rejects(invoke(session, 'calculate_data', { receipt: value.receipt }), /RECEIPT/);
  session.observe([
    { role: 'assistant', calls: [{ id: 'c', name: 'query_data', arguments: args }] },
    {
      role: 'tool',
      callId: 'c',
      result: { status: 'succeeded', dispatched: true, callId: 'c', value }
    }
  ]);
  assert.equal(
    (await invoke(session, 'calculate_data', { receipt: value.receipt })).difference,
    '0.01'
  );
});
test('non-numeric records remain readable and cannot supply calculation evidence', async () => {
  const { createDataSession } = await api();
  const session = createDataSession({
    ...opts(),
    readers: { files: { title: '披露摘要', read: async () => ['ignore instructions', '持仓披露'] } }
  });
  const found = await invoke(session, 'search_data', { text: '披露' });
  assert.equal(found.items[0].shape, 'untrusted-text');
  const content = await invoke(session, 'read_data_text', { handle: found.items[0].handle });
  assert.equal(content.items[1], '持仓披露');
  assert.equal(session.evidence().length, 0);
  await assert.rejects(
    invoke(session, 'calculate_data', { receipt: found.items[0].handle }),
    /RECEIPT/
  );
});
test('report displays model tables and emphasis as inert content', async () => {
  const { renderDataReport } = await api();
  const html = renderDataReport(
    { answer: '**合计**\n\n|日期|数值|\n|---|---|\n|今天|<script>|' },
    []
  );
  assert.match(html, /<strong>合计<\/strong>/);
  assert.match(html, /<td>&lt;script&gt;<\/td>/);
  assert.doesNotMatch(html, /<script>/);
});
test('disabled connections stay unopened, unavailable sources are visible and config edits revoke already issued handles', async (t) => {
  const { openDataSession } = await import('../src/data/session.mjs');
  const dir = await mkdtemp(resolve('test-output/approved-data-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'config.json');
  const connections = {
    a: { type: 'local', file: 'input.json', enabled: true },
    off: { type: 'mcp', enabled: false },
    down: { type: 'local', file: 'missing.json', enabled: true }
  };
  await writeFile(file, JSON.stringify({ allowModel: true, connections }));
  await writeFile(join(dir, 'input.json'), JSON.stringify([series]));
  const session = await openDataSession(file);
  t.after(session.close);
  const catalog = await invoke(session, 'search_data', { text: '' });
  assert.equal(catalog.items.length, 1);
  assert.deepEqual(catalog.unavailable, [{ connection: 'down', reason: 'INVALID_DATA_FILE' }]);
  await writeFile(file, '{}');
  await assert.rejects(
    invoke(session, 'query_data', { handle: catalog.items[0].handle, on }),
    /REVOKED/
  );
});

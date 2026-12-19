import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  selectFundObservation,
  fundObservation,
  readHiThinkUnitNav,
  createSecEdgarReader
} from '@fundlix/data';

const fixture = () =>
  JSON.parse(
    readFileSync(new URL('../../fixtures/fund-observations.v1.json', import.meta.url), 'utf8')
  );
const cli = fileURLToPath(new URL('../../node_modules/.bin/fundlix-data', import.meta.url));
const run = (args = [], input) =>
  spawnSync(process.execPath, ['--no-experimental-sqlite', cli, ...args], {
    encoding: 'utf8',
    env: { TZ: 'Pacific/Pago_Pago' },
    input: input === undefined ? undefined : JSON.stringify(input)
  });
test('keyless CLI preserves NAV vs unadjusted close, market identity and observed/disclosed dates', () => {
  const original = run();
  assert.equal(original.status, 0, original.stderr);
  const result = JSON.parse(original.stdout);
  assert.equal(result.observation.value, '1.2345');
  assert.equal(result.observation.observedOn, '2028-02-29');
  assert.equal(result.observation.disclosedOn, '2028-03-01');
  assert.equal(result.observation.source.identityEvidence, 'synthetic');
  const x = fixture();
  assert.equal(
    selectFundObservation({ ...x.query, metric: 'close' }, x.observations).observation.value,
    '1.3200'
  );
  assert.equal(
    selectFundObservation({ ...x.query, fund: { ...x.query.fund, market: 'SZSE' } }, x.observations)
      .observation.value,
    '2.4488'
  );
  assert.equal(
    selectFundObservation({ ...x.query, metric: 'adjusted-nav' }, x.observations).status,
    'missing'
  );
  assert.equal(
    selectFundObservation({ ...x.query, metric: 'cumulative-nav' }, x.observations).status,
    'missing'
  );
  assert.equal(
    selectFundObservation({ ...x.query, on: '2028-02-28' }, x.observations).status,
    'missing'
  );
});
test('holdings do not leak future disclosures, and zero is distinct from null, stale or forbidden', () => {
  const x = fixture(),
    args = { ...x.query, metric: 'holding-weight', on: '2027-12-31' };
  assert.equal(
    selectFundObservation({ ...args, knownBy: '2028-02-29' }, x.observations).status,
    'not-yet-disclosed'
  );
  assert.equal(
    selectFundObservation({ ...args, knownBy: '2028-02-29' }, x.observations).observation.value,
    null
  );
  assert.equal(
    selectFundObservation({ ...args, knownBy: '2028-03-01' }, x.observations).observation.value,
    '0'
  );
  x.observations.at(-1).disclosedOn = null;
  assert.equal(
    selectFundObservation({ ...args, knownBy: '2028-03-01' }, x.observations).reason,
    'publication-unknown'
  );
  for (const status of ['missing', 'stale', 'forbidden']) {
    const row = { ...x.observations[0], status, value: null };
    const output = selectFundObservation(x.query, [row]);
    assert.equal(output.status, status);
    assert.equal(output.observation.value, null);
  }
});
test('reject wrong metric basis, duplicate observations and future publication; do not merge share classes', () => {
  const x = fixture(),
    row = x.observations[0];
  assert.throws(() => fundObservation({ ...row, basis: 'adjusted' }), /FUND_DATA_INVALID_CONTRACT/);
  assert.throws(
    () => fundObservation({ ...row, disclosedOn: '2028-03-02' }),
    /FUND_DATA_INVALID_CONTRACT/
  );
  assert.throws(
    () => selectFundObservation(x.query, [row, row]),
    /FUND_DATA_AMBIGUOUS_OBSERVATION/
  );
  const a = { ...row, fund: { market: 'CN-OTC', code: '009999', shareClass: 'A' } };
  const c = { ...a, fund: { ...a.fund, shareClass: 'C' }, value: '1.00001' };
  assert.equal(
    selectFundObservation({ ...x.query, fund: a.fund }, [a, c]).observation.value,
    '1.2345'
  );
  assert.equal(
    selectFundObservation({ ...x.query, fund: c.fund }, [a, c]).observation.value,
    '1.00001'
  );
});
const navInput = {
  fund: { market: 'CN-OTC', code: '009999', shareClass: 'A' },
  thscode: '009999.SYN',
  on: '2028-02-29',
  currency: 'CNY',
  apiKey: 'synthetic-not-a-key',
  now: () => new Date('2028-03-02T00:00:00.000Z')
};
const sample = () => {
  return {
    code: 0,
    data: {
      item: [
        { nav_date: Date.parse('2028-02-28T16:00:00Z'), unit_nav: 1.2345, adj_nav: 9.1 },
        { nav_date: Date.parse('2028-02-29T16:00:00Z'), unit_nav: 1.321 }
      ]
    }
  };
};
const json = (value, status = 200) => Response.json(value, { status });
test('authorized shape uses one allowlisted GET, exact Shanghai day and only unit NAV; never pretends confirmed identity', async () => {
  const hits = [];
  const result = await readHiThinkUnitNav({
    ...navInput,
    fetchImpl: async (url, init) => {
      hits.push([url, init]);
      return json(sample());
    }
  });
  assert.equal(hits.length, 1);
  const [[url, init]] = hits;
  assert.equal(url.origin, 'https://fuyao.aicubes.cn');
  assert.equal(url.pathname, '/api/fund/performance/nav');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    thscode: '009999.SYN',
    range: 'month',
    nav_type: 'unit'
  });
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(init.cache, 'no-store');
  assert.equal(result.observation.value, '1.2345');
  assert.equal(result.observation.observedOn, '2028-02-29');
  assert.equal(result.observation.disclosedOn, null);
  assert.equal(result.observation.source.identityEvidence, 'request-only');
  assert.doesNotMatch(JSON.stringify(result), /synthetic-not-a-key/);
});
test('missing Key, exact-date absent, no data, independent HTTP/business denials and quotas never cause a second request', async () => {
  let hits = 0;
  const fake = (r) => async () => {
    hits++;
    return r;
  };
  assert.equal(
    (await readHiThinkUnitNav({ ...navInput, apiKey: undefined, fetchImpl: fake(json(sample())) }))
      .status,
    'forbidden'
  );
  assert.equal(hits, 0);
  const live = run(['hithink-nav', '--live', '009999.SYN', 'A', '2028-02-29', 'CNY']);
  assert.equal(live.status, 1);
  assert.equal(JSON.parse(live.stdout).status, 'forbidden');
  const sec = run(['sec-edgar', '--issuer', 'AAPL', '--period-end', '2025-09-27']);
  assert.equal(sec.status, 1);
  assert.match(sec.stderr, /SEC_USER_AGENT_REQUIRED/);
  const wrongDate = await readHiThinkUnitNav({
    ...navInput,
    on: '2028-03-03',
    fetchImpl: fake(json(sample()))
  });
  assert.equal(wrongDate.status, 'missing');
  for (const [response, status] of [
    [json({ code: 2004 }), 'forbidden'],
    [json({ code: 0 }, 403), 'forbidden'],
    [json({ code: 4001, message: 'daily_limited' }, 429), 'daily-limited'],
    [json({ code: 4001, message: 'rate_limited' }), 'rate-limited'],
    [json({ code: 3002 }), 'missing'],
    [
      json({
        code: 0,
        data: { item: [{ nav_date: Date.parse('2028-02-28T16:00:00Z'), adj_nav: 11 }] }
      }),
      'missing'
    ],
    [
      json({
        code: 0,
        data: {
          item: [
            { nav_date: Date.parse('2028-02-28T16:00:00Z'), thscode: '009999.XX', unit_nav: 1 }
          ]
        }
      }),
      'invalid-response'
    ],
    [new Response('x'.repeat(131073)), 'invalid-response']
  ]) {
    const previous = hits;
    const out = await readHiThinkUnitNav({ ...navInput, fetchImpl: fake(response) });
    assert.equal(hits, previous + 1);
    assert.equal(out.status, status);
    assert.equal(out.observation?.value ?? null, null);
  }
  let secCalls = 0;
  const reader = createSecEdgarReader({
    userAgent: '',
    fetchImpl: async () => {
      secCalls++;
      throw new Error('unexpected');
    }
  });
  await assert.rejects(reader.annualRevenue({ issuer: 'AAPL', periodEnd: '2025-09-27' }), {
    code: 'SEC_USER_AGENT_REQUIRED'
  });
  assert.equal(secCalls, 0);
});

test('a feeder share, its sibling and the target ETF never substitute for one another', () => {
  const { query, observations } = fixture();
  const target = { market: 'SSE', code: '999991', shareClass: null };
  const a = { market: 'CN-OTC', code: '999992', shareClass: 'A' };
  const c = { ...a, code: '999993', shareClass: 'C' };
  const rows = [target, a, c].map((fund, i) => ({
    ...observations[0],
    fund,
    value: String(i + 1)
  }));
  const select = (fund, data = rows) => selectFundObservation({ ...query, fund }, data);
  assert.equal(select(a).observation.value, '2');
  assert.equal(select(c).observation.value, '3');
  assert.equal(select(target, rows.slice(1)).status, 'missing');
  assert.equal(select(a, [rows[0], rows[2]]).status, 'missing');
  for (const fund of [
    { ...a, shareClass: null },
    { ...a, code: '12X' }
  ])
    assert.throws(() => select(fund), /FUND_DATA_INVALID_CONTRACT/);
});

test('a synthetic offshore holiday leaves a gap even when the local market is open', async () => {
  const read = (on) =>
    readHiThinkUnitNav({
      ...navInput,
      on,
      now: () => new Date('2026-07-06T06:00:00Z'),
      fetchImpl: async () =>
        json({
          code: 0,
          data: { item: [{ nav_date: Date.parse('2026-07-02T00:00:00+08:00'), unit_nav: 1.25 }] }
        })
    });
  const prior = await read('2026-07-02');
  assert.equal(prior.observation.observedOn, '2026-07-02');
  assert.equal(prior.observation.retrievedAt, '2026-07-06T06:00:00.000Z');
  for (const date of ['2026-07-03', '2026-07-06']) {
    const gap = await read(date);
    assert.equal(gap.status, 'missing');
    assert.equal(gap.observation, null);
  }
});

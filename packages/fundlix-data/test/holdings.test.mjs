import assert from 'node:assert/strict';
import test from 'node:test';
import { readHiThinkHoldings } from '../src/index.mts';

const ms = (date) => Date.parse(date + 'T00:00:00+08:00');
const history = { asset: 'stock', end: '2026-06-30', reportType: 'quarter' };
const period = { report_type: 'quarter', end_date_ms: ms(history.end) };
const stock = { ...period, thscode: '999999.SYN', asset_type: 'stock', hold_ratio: 0 };
const published = { ...stock, publish_date_ms: ms('2026-07-21') };
const ok = (item) => ({ code: 0, data: { item } });
function read(responses, extra = {}) {
  const calls = [];
  const result = readHiThinkHoldings({
    apiKey: 'synthetic',
    thscode: '999990.SYN',
    now: () => new Date('2026-12-01T00:00:00Z'),
    fetchImpl: async (url, init) => {
      calls.push([url, init]);
      return Response.json(responses[calls.length - 1]);
    },
    ...extra
  });
  return { calls, result };
}

test('latest preserves top positions, ETF holdings, missing weights and real zero', async () => {
  const { calls, result } = read([
    ok([published, { ...published, thscode: '999991.SYN', asset_type: 'fund', hold_ratio: null }])
  ]);
  const data = await result;
  assert.equal(calls.length, 1);
  const [[url, init]] = calls;
  assert.equal(url.href, 'https://fuyao.aicubes.cn/api/fund/portfolio/holdings?thscode=999990.SYN');
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'error');
  assert.equal(init.credentials, 'omit');
  assert.equal(data.coverage, 'top-holdings');
  assert.equal(data.reportPeriodEnd, history.end);
  assert.equal(data.holdings[0].denominator, 'fund-net-assets');
  assert.equal(data.holdings[0].weightPercent, 0);
  assert.equal(data.holdings[1].weightPercent, null);
  assert.equal(data.holdings[1].asset, 'fund');
  assert.equal(data.holdings[1].security, '999991.SYN');
  assert.equal(data.source.identityEvidence, 'request-only');
});

test('history checks the requested asset, report type and Shanghai date before reading positions', async () => {
  for (const asset of ['stock', 'bond']) {
    const { calls, result } = read(
      [ok([period]), ok([{ ...stock, asset_type: asset, hold_ratio: 4.67 }])],
      { history: { ...history, asset } }
    );
    const data = await result;
    assert.deepEqual(
      calls.map(([url]) => url.pathname),
      ['report-dates', 'history'].map((s) => '/api/fund/portfolio/' + asset + '-' + s)
    );
    assert.deepEqual(Object.fromEntries(calls[1][0].searchParams), {
      thscode: '999990.SYN',
      report_type: 'quarter',
      end_date: history.end
    });
    assert.equal(data.coverage, 'reported-subset');
    assert.equal(data.holdings[0].weightPercent, 4.67);
    assert.equal(data.holdings[0].denominator, null);
    assert.equal(data.holdings[0].disclosedOn, null);
  }
  for (const response of [
    ok([]),
    ok([{ ...period, report_type: 'annual' }]),
    ok([{ ...period, end_date_ms: ms('2026-03-31') }]),
    { code: 4001 },
    { code: 2003 }
  ]) {
    const { calls, result } = read([response], { history });
    assert.equal((await result).holdings, null);
    assert.equal(calls.length, 1);
  }
});

test('unknown or later disclosure and later revisions cannot enter a historical view', async () => {
  const knownBy = '2026-07-21';
  for (const [row, reason] of [
    [stock, 'publication-unknown'],
    [{ ...published, publish_date_ms: ms('2026-07-22') }, 'publication-after-cutoff'],
    [{ ...published, modify_time_ms: ms('2026-07-22') }, 'revision-after-cutoff']
  ]) {
    const result = await read([ok([period]), ok([row])], { history, knownBy }).result;
    assert.equal(result.reason, reason);
    assert.equal(result.holdings, null);
  }
  assert.equal(
    (await read([ok([period]), ok([published])], { history, knownBy }).result).status,
    'available'
  );
});

test('reject missing keys, invalid identifiers, mixed reports and invalid positions', async () => {
  const denied = read([], { apiKey: undefined });
  assert.equal((await denied.result).status, 'forbidden');
  assert.equal(denied.calls.length, 0);
  await assert.rejects(read([], { thscode: '999990' }).result, /INVALID_HOLDINGS_REQUEST/);
  assert.equal((await read([ok([])]).result).status, 'missing');
  for (const rows of [
    [stock, stock],
    [{ ...stock, asset_type: 'bond' }],
    [{ ...stock, hold_ratio: 101 }],
    [{ ...stock, end_date_ms: ms('2026-03-31') }],
    [{ ...stock, report_type: 'annual' }],
    [{ ...stock, thscode: 'bad' }]
  ]) {
    assert.equal(
      (await read([ok([period]), ok(rows)], { history }).result).status,
      'invalid-response'
    );
  }
});

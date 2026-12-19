import test from 'node:test';
import assert from 'node:assert/strict';
import { readBankOfCanadaUsdCad as read } from '../src/index.mts';

const date = '2025-10-01';
const response = (obj) =>
  new Response(JSON.stringify(obj), { headers: { 'content-type': 'application/json' } });
test('single fixed, credential-free read preserves exact date, direction, source and decimal string', async () => {
  const calls = [];
  const result = await read(date, async (url, options) => {
    calls.push({ url, options });
    return response({ observations: [{ d: date, FXUSDCAD: { v: '1.2300' } }] });
  });
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://www.bankofcanada.ca/valet/observations/FXUSDCAD/json?start_date=2025-10-01&end_date=2025-10-01'
  );
  assert.equal(calls[0].options.credentials, 'omit');
  assert.equal(calls[0].options.redirect, 'error');
  assert.deepEqual(calls[0].options.headers, { Accept: 'application/json' });
  assert.equal(result.status, 'available');
  assert.equal(result.value, '1.2300');
  assert.equal(result.unit, 'CAD per 1 USD');
  assert.equal(result.observedOn, date);
  assert.equal(result.source.publisher, 'Bank of Canada');
});
test('never substitutes a previous rate or accepts malformed, duplicate, wrong-series, or truncated inputs', async () => {
  const row = { d: date, FXUSDCAD: { v: '1.2300' } };
  const missing = await read(date, async () => response({ observations: [] }));
  assert.equal(missing.status, 'not-reported');
  assert.equal(missing.observedOn, null);
  assert.equal(missing.value, null);
  for (const x of [
    { observations: [{ ...row, d: '2025-09-30' }] },
    { observations: [row, row] },
    { observations: [{ d: date, FXCADUSD: { v: '1.2300' } }] },
    { observations: [{ ...row, FXUSDCAD: { v: '0' } }] },
    {},
    { observations: [row], padding: 'a'.repeat(40_000) }
  ]) {
    const result = await read(date, async () => response(x));
    assert.equal(result.status, 'unavailable');
    assert.equal(result.value, null);
  }
  let calls = 0;
  const denied = await read(date, async () => {
    calls++;
    return new Response(null, { status: 429 });
  });
  assert.equal(denied.status, 'rate-limited');
  assert.equal(calls, 1);
  await assert.rejects(
    read('2025-02-30', async () => {
      throw Error('unreachable');
    }),
    /FUND_DATA_INVALID_DATE/
  );
});

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { createSecEdgarReader, SecEdgarError } from '../src/finance/sec-edgar-annual-revenue.mts';
import { createSecEdgarReader as packageReader } from '../packages/fundlix-data/src/index.mts';
import { runSecEdgar } from '../src/sec-edgar-cli.mjs';
import {
  period,
  factRecord,
  amendedSubmissions,
  laterAmendment,
  laterAmendedSubmissions,
  companyfacts,
  submissions
} from './fixtures/sec-edgar-annual-revenue.mjs';

const ua = 'Fundlix Test test@example.invalid'; // Fixture transport only; never sent online.
const inputUrls = [
  'https://data.sec.gov/submissions/CIK0000320193.json',
  'https://data.sec.gov/api/xbrl/companyfacts/CIK0000320193.json'
];
const b = (data) => JSON.stringify(data);
const refuse = (promise, code) => assert.rejects(promise, { name: 'Error', message: code });
function setup(
  responses = [submissions(), companyfacts()],
  userAgent = ua,
  createReader = createSecEdgarReader
) {
  const requests = [],
    waits = [];
  let stamp = Date.parse('2026-12-18T00:00:00Z');
  const reader = createReader({
    userAgent,
    now: () => stamp,
    pause: async (ms) => {
      waits.push(ms);
      stamp += ms;
    },
    fetchImpl: async (url, request) => {
      assert.equal(url, inputUrls[requests.length % 2]);
      assert.equal(request.method, 'GET');
      assert.equal(request.redirect, 'error');
      assert.deepEqual(request.headers, { 'User-Agent': ua, Accept: 'application/json' });
      assert.ok(request.signal instanceof AbortSignal);
      const index = requests.length;
      requests.push(url);
      const selected = responses[index];
      assert.notEqual(selected, undefined, 'unplanned request');
      if (selected instanceof Error) throw selected;
      return selected instanceof Response ? selected : Response.json(selected);
    }
  });
  return { reader, requests, waits, advance: (ms) => (stamp += ms) };
}

test('actual CLI entry returns one original annual USD metric and links its source filing', async () => {
  const context = setup();
  let captured = '',
    err = '';
  assert.equal(
    await runSecEdgar(['--issuer', 'AAPL', '--period-end', period.periodEnd], {
      reader: context.reader,
      stdout: { write: (s) => (captured += s) },
      stderr: { write: (s) => (err += s) }
    }),
    0
  );
  assert.equal(err, '');
  const result = JSON.parse(captured);
  assert.equal(result.metric.value, factRecord.val);
  assert.equal(result.metric.currency, 'USD');
  assert.equal(result.metric.unit, 'USD');
  assert.equal(result.metric.line, 'Net sales (total revenue)');
  assert.equal(result.metric.start, factRecord.start);
  assert.equal(result.metric.end, factRecord.end);
  assert.equal(result.metric.durationDays, 364);
  assert.equal(result.filing.form, '10-K');
  assert.equal(result.filing.filed, factRecord.filed);
  assert.equal(
    result.filing.url,
    'https://www.sec.gov/Archives/edgar/data/320193/000032019325000101/aapl-20250927.htm'
  );
  assert.notEqual(result.latestOriginalAnnualFiling.accession, result.filing.accession);
  assert.deepEqual(context.requests, inputUrls);
  assert.deepEqual(context.waits, [1000]);
  assert.equal(
    result.evidence.companyfacts.sha256,
    createHash('sha256').update(b(companyfacts())).digest('hex')
  );
  assert.equal(result.evidence.companyfacts.retrievedAt, '2026-12-18T00:00:01.000Z');
});

test('help and invalid entry need no network, API key, GUI, or model', async () => {
  const env = {};
  const help = spawnSync(process.execPath, ['src/sec-edgar-cli.mjs', '--help'], { env });
  assert.equal(help.status, 0, help.stderr.toString());
  assert.match(help.stdout.toString(), /--issuer AAPL/);
  const missing = spawnSync(
    process.execPath,
    ['src/sec-edgar-cli.mjs', '--issuer', 'AAPL', '--period-end', period.periodEnd],
    { env }
  );
  assert.equal(missing.status, 1);
  assert.equal(missing.stdout.toString(), '');
  assert.equal(missing.stderr.toString(), 'SEC_USER_AGENT_REQUIRED\n');
  const invalid = setup([], 'Wrong');
  for (const query of [
    [{ issuer: 'https://other.invalid', periodEnd: period.periodEnd }, 'SEC_UNSUPPORTED_ISSUER'],
    [{ issuer: 'AAPL', periodEnd: '2025-02-29' }, 'SEC_INVALID_PERIOD_END'],
    [period, 'SEC_USER_AGENT_REQUIRED']
  ]) {
    await refuse(invalid.reader.annualRevenue(query[0]), query[1]);
  }
  assert.deepEqual(invalid.requests, []);
});

test('Q4 and year-to-date facts cannot replace whole year; identical rows deduplicate', async () => {
  const a = setup([
    submissions(),
    companyfacts([
      { ...factRecord, start: '2025-06-28', val: 100, fp: 'Q4' },
      { ...factRecord, start: '2025-01-01', val: 200, fp: 'Q4' },
      { ...factRecord, form: '10-Q', accn: '0000320193-25-000020', val: 300 },
      factRecord,
      factRecord,
      { ...factRecord, accn: '0000320193-26-000102', filed: '2026-10-30' }
    ])
  ]);
  assert.equal(
    (await a.reader.annualRevenue({ issuer: '0000320193', periodEnd: period.periodEnd })).metric
      .value,
    factRecord.val
  );
  const noAnnual = setup([
    submissions(),
    companyfacts([{ ...factRecord, start: '2025-06-28', val: 100, fp: 'Q4' }])
  ]);
  await refuse(noAnnual.reader.annualRevenue(period), 'SEC_ANNUAL_FACT_MISSING');
  const otherYear = setup();
  await refuse(
    otherYear.reader.annualRevenue({ ...period, periodEnd: '2024-09-28' }),
    'SEC_ANNUAL_FILING_MISSING'
  );
});

test('conflicting original facts, amendments, and changed later comparatives are not reported as numbers', async () => {
  for (const [docs, code] of [
    [[amendedSubmissions(), companyfacts()], 'SEC_AMENDED_FILING_REVIEW'],
    [
      [submissions(), companyfacts([factRecord, { ...factRecord, val: 111 }])],
      'SEC_AMBIGUOUS_ANNUAL_FACT'
    ],
    [
      [
        submissions(),
        companyfacts([
          factRecord,
          { ...factRecord, accn: '0000320193-26-000102', filed: '2026-10-30', val: 111 }
        ])
      ],
      'SEC_COMPARATIVE_REVISION_REVIEW'
    ]
  ]) {
    const f = setup(docs);
    await refuse(f.reader.annualRevenue(period), code);
  }
});

test('CLI and package review only conflicting comparisons for the exact annual period', async () => {
  const changed = { ...laterAmendment, val: factRecord.val + 1 };
  const ordinary = { ...changed, form: '10-K', accn: '0000320193-26-000102', filed: '2026-10-30' };
  for (const [filings, rows, code] of [
    [submissions(), [ordinary], 'SEC_COMPARATIVE_REVISION_REVIEW'],
    [laterAmendedSubmissions(), [changed], 'SEC_COMPARATIVE_REVISION_REVIEW'],
    [laterAmendedSubmissions(), [laterAmendment], null],
    [laterAmendedSubmissions(), [{ ...changed, start: '2024-09-28' }], null],
    [submissions(), [{ ...ordinary, start: '2024-09-28' }], null],
    [laterAmendedSubmissions(), [{ ...changed, start: '2025-06-28', fp: 'Q4' }], null],
    [amendedSubmissions(), [], 'SEC_AMENDED_FILING_REVIEW']
  ]) {
    const docs = [filings, companyfacts([...rows, factRecord])];
    let out = '',
      err = '';
    const status = await runSecEdgar(
      ['--issuer', period.issuer, '--period-end', period.periodEnd],
      {
        reader: setup(docs).reader,
        stdout: { write: (s) => (out += s) },
        stderr: { write: (s) => (err += s) }
      }
    );
    const result = setup(docs, ua, packageReader).reader.annualRevenue(period);
    if (code) {
      await assert.rejects(result, { code });
      assert.equal(status, 1);
      assert.equal(out, '');
      assert.equal(err, code + '\n');
    } else {
      assert.equal(status, 0);
      assert.equal(err, '');
      assert.deepEqual(JSON.parse(out), await result);
      assert.equal(JSON.parse(out).metric.value, factRecord.val);
    }
  }
});

test('in-flight lookups coalesce and a rate-limited refresh never returns an expired value', async () => {
  const f = setup([submissions(), companyfacts(), new Response(null, { status: 429 })]);
  const [a, b] = await Promise.all([
    f.reader.annualRevenue(period),
    f.reader.annualRevenue(period)
  ]);
  assert.deepEqual(a, b);
  await f.reader.annualRevenue(period);
  assert.deepEqual(f.requests, inputUrls);
  f.advance(900001);
  await refuse(f.reader.annualRevenue(period), 'SEC_RATE_LIMITED');
  assert.deepEqual(f.requests, [...inputUrls, inputUrls[0]]);
});

test('official denial, missing or invalid response stops without fallback or second request', async () => {
  for (const [response, expected] of [
    [new Response(null, { status: 404 }), 'SEC_NOT_FOUND'],
    [new Response(null, { status: 403 }), 'SEC_ACCESS_DENIED'],
    [new Response(null, { status: 502 }), 'SEC_UNEXPECTED_STATUS'],
    [new Error('do not expose transport details'), 'SEC_UNREACHABLE'],
    [new Response('<html>error</html>'), 'SEC_NOT_JSON'],
    [
      new Response('{ invalid', { headers: { 'Content-Type': 'application/json' } }),
      'SEC_INVALID_JSON'
    ],
    [
      new Response('a'.repeat(2 * 1024 * 1024 + 1), {
        headers: { 'Content-Type': 'application/json' }
      }),
      'SEC_RESPONSE_TOO_LARGE'
    ],
    [{ ...submissions(), cik: '0000000001' }, 'SEC_ISSUER_MISMATCH']
  ]) {
    const f = setup([response]);
    await assert.rejects(f.reader.annualRevenue(period), (error) => {
      assert.ok(error instanceof SecEdgarError);
      assert.equal(error.code, expected);
      return true;
    });
    assert.deepEqual(f.requests, [inputUrls[0]]);
  }
});

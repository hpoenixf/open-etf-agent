import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFundPdf, reviewFundPdf } from '../src/portfolio-ledger/fund-pdf.mts';
import { openFundPdfReview, localBook } from '../src/portfolio-ledger/fund-pdf-host.mts';
import { statement } from './fixtures/fund-statement.mjs';
import { pdf } from './fixtures/native-table-pdf.mjs';

function edits(source) {
  return {
    account: 'demo',
    rows: source.rows.map((r) => ({ fields: { ...r.fields }, exclude: false }))
  };
}
test('40 synthetic funds span two pages with repeated headers, classes, subtotals and a long name', async () => {
  const source = await readFundPdf(statement(40));
  assert.deepEqual([source.asOf, source.issuedOn], ['2026-09-30', '2026-10-03']);
  const result = reviewFundPdf(source, edits(source));
  assert.deepEqual(
    [result.count, result.known, result.audit.complete, result.audit.difference],
    [40, 2380000, true, 0]
  );
  assert.equal(result.checked.input.accounts[0].positions.length, 40);
  assert.ok(source.rows[2].fields.name.length > 50);
  for (const [i, row] of result.audit.evidence.entries()) {
    assert.deepEqual(
      [row.page, row.row, row.fundCode, row.shareClass],
      [1 + Math.floor(i / 20), (i % 20) + 1, String(i + 1).padStart(6, '0'), i % 2 ? 'C' : 'A']
    );
  }
});
test('no silent repair of totals, ambiguous identities or missing values', async () => {
  const source = await readFundPdf(
    statement(2, ([p]) => (p[p.length - 2] = 'Total CNY 20,100.00'))
  );
  const update = edits(source);
  let result = reviewFundPdf(source, update);
  assert.deepEqual(
    [result.known, result.audit.difference, result.revision],
    [2000000, 10000, null]
  );
  update.rows[0].fields.value = '';
  result = reviewFundPdf(source, update);
  assert.equal(result.checked.input.accounts[0].positions[0].valueCents, null);
  assert.equal(result.audit.complete, false);
  assert.deepEqual(result.audit.evidence[0].changed, ['value']);
  assert.equal(source.rows[0].fields.value, '12,345.67');
  for (const patch of [
    { fundCode: '' },
    { fundCode: '000002' },
    { currency: 'USD' },
    { navDate: '2027-01-01' },
    { value: '12,345.678' }
  ]) {
    const change = edits(source);
    Object.assign(change.rows[0].fields, patch);
    assert.ok(reviewFundPdf(source, change).reasons.some((s) => s.includes('-')));
  }
  update.rows[0].exclude = true;
  result = reviewFundPdf(source, update);
  assert.equal(result.audit.excluded, 1);
  assert.equal(result.audit.complete, false);
  assert.equal(result.checked.input.accounts[0].declaredTotalCents, null);
  assert.equal(result.known, 765433);
});
test('fail closed on missing pages, dates, broken columns, unknown, scan and encrypted input', async () => {
  for (const [index, replacement, reason] of [
    [-1, 'Page 1/2', 'PAGE'],
    [1, '', 'DATE'],
    [4, '000001|cut', 'COLUMNS'],
    [0, 'Other', 'LAYOUT']
  ]) {
    await assert.rejects(
      readFundPdf(statement(2, ([page]) => page.splice(index, 1, replacement))),
      new RegExp(reason)
    );
  }
  await assert.rejects(readFundPdf(pdf([])), /SCAN/);
  await assert.rejects(readFundPdf(Buffer.from('%PDF-1.4 /Encrypt')), /PDF_ENCRYPTED/);
});
test('loopback review binds edits, origin, source, explicit consent and immutable versions', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'fund-pdf-'));
  const app = await openFundPdfReview(directory);
  t.after(async () => {
    app.close();
    await rm(directory, { recursive: true, force: true });
  });
  const { origin, key } = app;
  async function post(path, data, status = 200, overrides = {}) {
    const isPdf = Buffer.isBuffer(data);
    const res = await fetch(origin + path, {
      method: 'POST',
      headers: {
        origin,
        authorization: 'Bearer ' + key,
        'Content-Type': isPdf ? 'application/pdf' : 'application/json',
        ...overrides
      },
      body: isPdf ? data : JSON.stringify(data)
    });
    assert.equal(res.status, status);
    return res.json();
  }
  const bytes = statement();
  await post('/pdf', bytes, 403, { origin: 'http://example.invalid' });
  await post('/pdf', bytes, 403, { authorization: '' });
  const update = edits(await post('/pdf', bytes));
  const { revision } = await post('/review', update);
  const accept = { revision, edits: update, acknowledge: true };
  await post('/confirm', { ...accept, acknowledge: false }, 400);
  update.rows[0].fields.units = '10';
  await post('/confirm', accept, 400);
  await post('/cancel', {});
  await post('/review', update, 400);
  assert.deepEqual(await readdir(directory), []);
  async function save(modify = () => {}, input = bytes) {
    const form = edits(await post('/pdf', input));
    modify(form);
    const view = await post('/review', form);
    assert.ok(view.revision);
    return post('/confirm', { revision: view.revision, edits: form, acknowledge: true });
  }
  const first = await save();
  assert.ok(first.retained && !first.duplicate);
  assert.equal((await save()).duplicate, true);
  const same = await save(
    () => {},
    statement(2, ([p]) => (p[2] = 'Issued: 2026-10-04'))
  );
  assert.ok(same.duplicate);
  assert.equal(same.versionId, first.versionId);
  const corrected = await save((form) => (form.rows[0].fields.units = '10'));
  assert.notEqual(first.versionId, corrected.versionId);
  const later = await save(
    () => {},
    statement(2, ([p]) => (p[1] = 'As of: 2026-10-01'))
  );
  const { ledger, context } = localBook(directory);
  assert.equal((await ledger.history(context)).versions.length, 3);
  assert.equal(
    (await ledger.overview(context, { versionId: first.versionId })).rows[0].units,
    '12345.67'
  );
  const change = await ledger.compare(context, {
    before: { versionId: corrected.versionId },
    after: { versionId: later.versionId }
  });
  assert.equal(change.changes[0].cashFlow, 'not-established-by-snapshots');
  for (const file of (await readdir(directory)).filter((name) => name.endsWith('.json'))) {
    const path = join(directory, file);
    assert.equal((await stat(path)).mode & 0o077, 0);
    const record = await readFile(path, 'utf8');
    assert.doesNotMatch(record, /Alipay|12,345|base64|%PDF/);
    assert.equal(JSON.parse(record).evidence[0].page, 1);
  }
});

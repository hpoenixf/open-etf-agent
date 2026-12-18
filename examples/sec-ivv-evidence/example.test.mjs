import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { extractFee, inspectFiling, MAX_BYTES } from './example.mjs';

const runFile = promisify(execFile);
const scriptPath = fileURLToPath(new URL('./example.mjs', import.meta.url));

const heading = '<p>iShares Core S&amp;P 500 ETF</p><p>IVV | NYSE Arca</p>' +
  '<p>Summary Prospectus — July 31, 2026</p>';
const row = '<tr><td>Total Annual Fund Operating Expenses</td><td>0.03</td><td>%</td></tr>';
const html = (markup, prefix = heading) => prefix + '<table>' + markup + '</table>';
const extract = value => extractFee(new TextEncoder().encode(value));

test('extracts the one exact fee row, not the management fee', () => {
  const management = '<tr><td>Management Fee</td><td>0.05%</td></tr>';
  assert.deepEqual(extract(html(management + row)), { displayed: '0.03%', basisPoints: 3 });
});
test('rejects duplicate rows rather than choosing by order', () => {
  assert.throws(() => extract(html(row + row)), /SEC_FEE_AMBIGUOUS/);
});
test('rejects a non-IVV filing', () => {
  assert.throws(() => extract(html(row, heading.replace('IVV', 'VOO'))), /SEC_FILING_IDENTITY/);
});
test('rejects malformed fee instead of returning a number', () => {
  assert.throws(() => extract(html(row.replace('0.03', 'N/A'))), /SEC_FEE_FORMAT/);
});
test('rejects non-filing or unavailable content', () => {
  assert.throws(() => extract('<p>Access denied</p>'), /SEC_FEE_MISSING/);
});
test('rejects oversized bytes and malformed UTF-8', () => {
  assert.throws(() => extractFee(new Uint8Array(MAX_BYTES + 1)), /SEC_INPUT_SIZE/);
  assert.throws(() => extractFee(new Uint8Array([0xc0, 0xc1])), /SEC_INPUT_ENCODING/);
});
test('reads synthetic fee evidence through actual local MCP without live provider use', async () => {
  const value = await inspectFiling();
  assert.equal(value.mode, 'synthetic');
  assert.equal(value.fee.basisPoints, 7);
  assert.equal(value.networkRequests, 0);
  assert.equal(value.evidence.mcp.serverName, 'sec-ivv-local-example');
  assert.match(value.evidence.text, /not SEC data/);
  assert.match(value.originalHtmlSha256, /^[a-f0-9]{64}$/);
});

test('reads only a deliberately selected local filing; input origin remains unverified', async () => {
  const temp = await mkdtemp(resolve('test-sec-ivv-'));
  try {
    const file = join(temp, 'filing.html');
    await writeFile(file, html(row));
    const result = await inspectFiling(file);
    assert.equal(result.mode, 'operator-local-file-unverified-origin');
    assert.equal(result.fee.basisPoints, 3);
    assert.equal(result.currency, null);
    assert.equal(result.networkRequests, 0);
    assert.doesNotMatch(JSON.stringify(result), /filing\.html|test-sec-ivv-/);
    await writeFile(file, new Uint8Array(MAX_BYTES + 1));
    await assert.rejects(inspectFiling(file), /SEC_INPUT_SIZE/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('hashes raw file bytes independently of the extracted evidence', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sec-ivv-digests-'));
  try {
    const sha256 = value => createHash('sha256').update(value).digest('hex');
    const first = html(row);
    const second = first + '\n<!-- No change to the extracted fee row. -->\n';
    const values = [];

    for (const [name, content] of [['first.html', first], ['second.html', second]]) {
      const filename = join(temp, name);
      const bytes = Buffer.from(content, 'utf8');
      await writeFile(filename, bytes);
      const { stdout, stderr } = await runFile(process.execPath, [scriptPath, '--filing', filename]);
      assert.equal(stderr, '');
      assert.ok(!stdout.includes(filename));
      assert.ok(!stdout.includes(JSON.stringify(filename).slice(1, -1)));
      const value = JSON.parse(stdout);
      assert.equal(value.mode, 'operator-local-file-unverified-origin');
      assert.equal(value.networkRequests, 0);
      assert.deepEqual(value.fee, { displayed: '0.03%', basisPoints: 3 });
      assert.equal(value.originalHtmlSha256, sha256(bytes));
      assert.equal(value.evidence.sha256, sha256(value.evidence.text));
      values.push(value);
    }

    const [a, b] = values;
    assert.notEqual(a.originalHtmlSha256, b.originalHtmlSha256);
    assert.equal(a.evidence.text, b.evidence.text);
    assert.equal(a.evidence.sha256, b.evidence.sha256);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test('redacts unreadable local paths and rejects invalid CLI flags', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'sec-ivv-cli-'));
  try {
    const missing = join(temp, 'unreadable-sec-sentinel-9482.html');
    await assert.rejects(
      runFile(process.execPath, [scriptPath, '--filing', missing]),
      (err) => {
        assert.equal(err.code, 1);
        assert.equal(err.stdout, '');
        assert.equal(err.stderr.trim(), 'SEC_INPUT_UNAVAILABLE');
        assert.ok(!err.stderr.includes(missing));
        assert.ok(!err.stderr.includes(temp));
        assert.doesNotMatch(err.stderr, /ENOENT|no such file|unreadable-sec-sentinel/i);
        return true;
      },
    );

    await assert.rejects(
      runFile(process.execPath, [scriptPath, '--unknown']),
      (err) => {
        assert.equal(err.code, 2);
        assert.equal(err.stdout, '');
        assert.match(err.stderr, /^Usage: node examples\/sec-ivv-evidence\/example\.mjs/);
        assert.doesNotMatch(err.stdout + err.stderr, /"evidence"|"fee"|"mode"/);
        return true;
      },
    );
  } finally { await rm(temp, { recursive: true, force: true }); }
});

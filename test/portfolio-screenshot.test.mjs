import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, lstat, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createPortfolioLedger } from '../src/portfolio-ledger/store.mts';
import { readScreenshots, parseScreenshot } from '../src/portfolio-ledger/screenshot-reader.mts';
import {
  previewScreenshots,
  reconcileScreenshots,
  screenshotSession
} from '../src/portfolio-ledger/screenshot-review.mts';
import { reviewInTerminal } from '../src/portfolio-ledger/screenshot-cli.mts';

const header = 'Code Fund Class Amount Units Gain';
const shared = '000002 Atlas C 200.00 185.50 -2.00';
function fixture() {
  return [
    ['000001 Atlas A 100.00 90.00 +3.50', shared],
    [shared, '000003 Delta A 30... 260.00 +4.00', '000004 Solar A **** 370.00 -5.25']
  ].map((rows, i) =>
    parseScreenshot(
      ['As of 2030-01-31', 'Total CNY 1000.00', header, ...rows].map((text, n) => ({
        text,
        box: [0.1, 0.1 + n * 0.13, 0.75, 0.05],
        confidence: 0.8
      })),
      i + 1,
      String(i).repeat(64)
    )
  );
}
const edits = () => ({
  accountId: 'demo',
  scope: 'whole-portfolio',
  asOf: '2030-01-31',
  total: '1000.00',
  rows: fixture()
    .flatMap((p) => p.rows)
    .map((row) =>
      row.id === '2-1'
        ? { id: row.id, decision: 'overlap', duplicateOf: '1-2' }
        : {
            id: row.id,
            decision: 'keep',
            code: row.original.code,
            bucket: 'fund',
            units: row.original.units,
            amount: { '2-2': '300.00', '2-3': '400.00' }[row.id] ?? row.original.amount
          }
    )
});
async function local(t) {
  const root = await mkdtemp(join(tmpdir(), 'holdings-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owner = {},
    ownerId = 'synthetic',
    workspaceId = 'synthetic';
  let clock = Date.parse('2030-02-01T10:00:00Z');
  const directory = join(root, 'private');
  const ledger = createPortfolioLedger({
    directory,
    ownerId,
    workspaceId,
    now: () => clock,
    authorize: (ctx) =>
      ctx === owner ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  const session = screenshotSession(owner, ledger, fixture(), () => clock);
  return {
    owner,
    ledger,
    session,
    directory,
    root,
    expire() {
      clock += 900000;
    }
  };
}

function checkRows(pages) {
  const rows = pages.flatMap((p) => p.rows);
  assert.deepEqual(
    rows.map((r) => r.original.code),
    ['000001', '000002', '000002', '000003', '000004']
  );
  assert.deepEqual(
    rows.slice(0, 2).map((r) => [r.original.name, r.original.shareClass]),
    [
      ['Atlas', 'A'],
      ['Atlas', 'C']
    ]
  );
  assert.deepEqual(previewScreenshots(pages).possibleOverlaps, [['1-2', '2-1']]);
  assert.equal(rows[0].original.gain, '+3.50');
  assert.equal(rows[1].original.units, '185.50');
  assert.equal(rows[1].original.amount, '200.00');
  assert.equal(rows[3].amountState, 'unreadable');
  assert.equal(rows[4].amountState, 'hidden');
  for (const row of rows) {
    assert.ok(row.image === 1 || row.image === 2);
    assert.ok(row.box.every((n) => n >= 0 && n <= 1) && row.box[2] > 0 && row.box[3] > 0);
  }
  for (const p of pages) {
    assert.equal(p.asOf, '2030-01-31');
    assert.equal(p.total, '1000.00');
  }
}

test('structured line parsing and explicit overlap decisions preserve the original observations', () => {
  const pages = fixture();
  checkRows(pages);
  const preview = reconcileScreenshots(pages, edits());
  assert.equal(preview.input.complete, true);
  assert.equal(preview.reconciliation.knownTotalCents, 100000);
  assert.equal(preview.input.accounts[0].positions.length, 4);
  assert.equal(preview.pages[1].rows[1].original.amount, '30...');
  assert.equal(preview.correction.rows[3].amount, '300.00');
  const missing = edits();
  missing.rows.splice(2, 1);
  assert.throws(() => reconcileScreenshots(pages, missing), /ROW_DECISION/);
  const wrong = edits();
  wrong.rows[2].duplicateOf = '1-1';
  assert.throws(() => reconcileScreenshots(pages, wrong), /INVALID_OVERLAP/);
  const duplicate = edits();
  duplicate.rows[2] = { ...duplicate.rows[1], id: '2-1' };
  assert.throws(() => reconcileScreenshots(pages, duplicate), /INVALID_PORTFOLIO_POSITION/);
});

test('incomplete scope, unparsed lines, missing dates, unknown amounts and mismatched totals cannot pass as complete', () => {
  const pages = fixture();
  for (const patch of [
    { asOf: null },
    { asOf: '2030-01-30' },
    { total: null },
    { total: '999.00' },
    { unmatched: 1 }
  ]) {
    assert.equal(
      reconcileScreenshots([{ ...pages[0], ...patch }, pages[1]], edits()).input.complete,
      false
    );
  }
  assert.equal(reconcileScreenshots(pages, { ...edits(), scope: 'unknown' }).input.complete, false);
  assert.throws(() => reconcileScreenshots(pages, { ...edits(), asOf: null }), /REVIEW_REQUIRED/);
  assert.throws(
    () => reconcileScreenshots(pages, { ...edits(), total: '990.00' }),
    /TOTAL_MISMATCH/
  );
  const hidden = edits();
  hidden.rows[4].amount = null;
  const partial = reconcileScreenshots(pages, hidden);
  assert.equal(partial.input.complete, false);
  assert.equal(partial.input.accounts[0].positions[3].valueCents, null);
  assert.equal(partial.reconciliation.knownTotalCents, 60000);
});

async function reviewed(session, owner, ref) {
  const draft = await session.prepare(owner, edits(), ref);
  return session.review(
    owner,
    draft.ref,
    draft.anomalies.map((a) => a.id)
  );
}
test('one owner, one reviewed revision and one confirmed version across repeat clicks', async (t) => {
  const { session, owner, ledger } = await local(t);
  assert.throws(() => session.preview({}), /OWNER_REQUIRED/);
  const first = await reviewed(session, owner);
  await assert.rejects(session.confirm({}, first), /OWNER_REQUIRED/);
  const latest = await reviewed(session, owner, first);
  assert.equal(latest.revision, 2);
  await assert.rejects(session.confirm(owner, first), /STALE/);
  await assert.rejects(ledger.confirm(owner, first), /NOT_REVIEWED/);
  await assert.rejects(session.confirm(owner, { ...latest, version: first.version }), /STALE/);
  await assert.rejects(
    session.confirm(owner, { ...latest, reviewSha256: 'altered' }),
    /REVIEW_REQUIRED/
  );
  assert.deepEqual((await ledger.history(owner)).versions, []);
  const saved = await session.confirm(owner, latest);
  const duplicate = await session.confirm(owner, latest);
  assert.equal(duplicate.duplicate, true);
  assert.equal(saved.version.versionId, duplicate.version.versionId);
  assert.equal((await ledger.history(owner)).versions.length, 1);
  assert.doesNotMatch(
    JSON.stringify(await ledger.auditTrail(owner)),
    /Atlas|Solar|30\.\.\.|"00000[1-4]"/
  );
});
for (const reason of ['cancelled', 'expired'])
  test(reason + ' screenshot session cannot write a version', async (t) => {
    const { session, owner, ledger, expire } = await local(t);
    const ref = await reviewed(session, owner);
    if (reason === 'expired') expire();
    else await session.cancel(owner, ref);
    await assert.rejects(session.confirm(owner, ref), new RegExp(reason.toUpperCase()));
    assert.deepEqual((await ledger.history(owner)).versions, []);
  });

test(
  'unavailable local OCR never tries a network alternative',
  { skip: process.platform === 'darwin' },
  async (t) => {
    const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'));
    await assert.rejects(readScreenshots(['/private/unused.png']), /LOCAL_OCR_UNAVAILABLE/);
    assert.equal(network.mock.callCount(), 0);
  }
);

test(
  'macOS Vision reads two actual synthetic PNGs and the terminal reviews corrections before one import',
  {
    skip: process.platform !== 'darwin' || process.env.FUNDLIX_TEST_VISION !== '1',
    timeout: 120000
  },
  async (t) => {
    const { root, directory } = await local(t);
    const network = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected upload'));
    const paths = [];
    for (const i of [1, 2]) {
      const image = execFileSync(
        '/usr/bin/swift',
        ['test/fixtures/synthetic-holdings.swift', String(i)],
        { timeout: 30000, maxBuffer: 4 * 1024 * 1024 }
      );
      const path = join(root, i + '.png');
      await writeFile(path, image, { mode: 0o600 });
      paths.push(path);
    }
    await chmod(paths[0], 0o644);
    await assert.rejects(readScreenshots(paths), /PRIVATE_FILE_REQUIRED/);
    await chmod(paths[0], 0o600);
    await symlink(paths[0], join(root, 'link.png'));
    await assert.rejects(readScreenshots([join(root, 'link.png')]), /PRIVATE_FILE_REQUIRED/);
    const before = (await readdir(root)).sort();
    const pages = await readScreenshots(paths);
    checkRows(pages);
    assert.notEqual(pages[0].sha256, pages[1].sha256);
    assert.deepEqual((await readdir(root)).sort(), before);
    const answers = [
      'demo',
      '2030-01-31',
      '1000.00',
      'whole-portfolio',
      '000001 100.00 90.00 fund',
      '000002 200.00 185.50 fund',
      'overlap 1-2',
      '000003 300.00 260.00 fund',
      '000004 400.00 370.00 fund',
      'review'
    ];
    const visible = [];
    const result = await reviewInTerminal(
      directory,
      pages,
      async (line) => answers.shift() ?? line.match(/confirm [a-f0-9]{12}/)[0],
      (line) => visible.push(line)
    );
    assert.equal(result.status, 'confirmed');
    assert.equal(result.version.input.accounts[0].positions.length, 4);
    assert.equal(result.version.input.complete, true);
    assert.equal(visible.filter((line) => line.includes('"original"')).length, 5);
    const receipt = (await readdir(directory)).find((name) =>
      name.startsWith('screenshot-review-')
    );
    const path = join(directory, receipt);
    assert.equal((await lstat(path)).mode & 0o777, 0o600);
    const record = JSON.parse(await readFile(path, 'utf8'));
    assert.equal(record.pages[1].rows[1].original.amount, '30...');
    assert.equal(record.correction.rows[3].amount, '300.00');
    assert.equal(network.mock.callCount(), 0);
  }
);

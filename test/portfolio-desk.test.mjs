import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createResearchProject } from '../src/research-project/project.mts';
import { createPortfolioLedger } from '../src/portfolio-ledger/store.mts';
import { workspaceQuery } from '../src/portfolio-ledger/workspace-query.mts';
import { workspacePanel } from '../src/portfolio-ledger/workspace-panel.mts';
import { interests, researchScope } from '../src/portfolio-ledger/interests.mts';
import { checkTargets } from '../src/portfolio-ledger/target-check.mts';
import { funds, scenario, publication } from '../fixtures/portfolio-desk/demo.mjs';

async function temporary(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/portfolio-desk-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const save = (file, data) => writeFile(file, JSON.stringify(data), { mode: 0o600 });
const snapshot = async (month) =>
  JSON.parse(await readFile('fixtures/portfolio-ledger/' + month + '.json', 'utf8'));
async function ledgerFixture(t) {
  const root = await temporary(t),
    directory = join(root, 'ledger'),
    owner = {},
    ownerId = 'local-os:' + process.getuid(),
    workspaceId = 'portfolio-local';
  const ledger = createPortfolioLedger({
    directory,
    ownerId,
    workspaceId,
    authorize: (c) =>
      c === owner ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : null
  });
  async function add(input) {
    const d = await ledger.prepare(owner, input);
    const keys = { draftId: d.draftId, inputSha256: d.inputSha256 };
    const r = await ledger.review(owner, { ...keys, acknowledge: d.anomalies.map((a) => a.id) });
    return (await ledger.confirm(owner, { ...keys, reviewSha256: r.reviewSha256 })).version
      .versionId;
  }
  const cli = (cmd, ...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        ['src/portfolio-ledger/private-cli.mts', cmd, directory, ...args],
        { encoding: 'utf8' }
      )
    );
  return { root, ledger, owner, add, cli };
}
test('restore binds account, reason and same-day head, rejects stale previews and appends once', async (t) => {
  const { root, ledger, owner, add, cli } = await ledgerFixture(t);
  const old = await snapshot('january'),
    now = structuredClone(old);
  old.accounts[0].complete = false;
  old.accounts[0].positions[1].bucket = 'cash';
  old.accounts[0].positions[1].units = null;
  const source = await add(old);
  now.accounts[0].positions[1].fundCode = '000004';
  now.accounts[0].positions[0].units = '1200';
  now.accounts[1].positions[1].units = '101';
  const second = await add(now);
  const req = { source, accountId: 'synthetic-a', reason: '恢复遗漏项' };
  const before = await ledger.history(owner);
  const p = await ledger.previewRestore(owner, req);
  assert.equal(p.replaced, second);
  assert.deepEqual(
    p.rows.map((r) => r.change),
    ['changed', 'added', 'removed']
  );
  assert.equal(p.rows[0].shareDelta, '-200');
  assert.equal(p.rows[2].amountDeltaCents, null);
  assert.equal(p.cashAfterCents, 40000);
  assert.equal(p.cashBeforeCents, null);
  assert.equal(p.completeAfter, false);
  assert.ok(p.unknown.length);
  assert.deepEqual(await ledger.history(owner), before);
  const approval = { ...req, confirm: true, preview: p.preview };
  for (const fn of ['previewRestore', 'confirmRestore', 'confirmedVersions'])
    assert.equal((await ledger[fn](null, approval)).status, 'denied');
  await assert.rejects(ledger.confirmRestore(owner, { ...approval, confirm: false }));
  now.accounts[0].positions[0].units = '1300';
  const replaced = await add(now);
  const latest = await add(await snapshot('february'));
  const stale = await ledger.confirmRestore(owner, approval);
  assert.equal(stale.status, 'stale');
  assert.equal(stale.current.replaced, replaced);
  const file = join(root, 'restore.json');
  await save(file, req);
  const fresh = cli('preview-restore', file);
  assert.equal(fresh.preview, stale.current.preview);
  await save(file, { ...approval, preview: fresh.preview });
  const done = cli('confirm-restore', file);
  assert.equal(done.duplicate, false);
  assert.equal(cli('confirm-restore', file).duplicate, true);
  const { versions } = await ledger.confirmedVersions(owner);
  assert.equal(versions.length, 5);
  assert.equal(versions[0].versionId, latest);
  assert.deepEqual(versions[1].correction, { ...req, replaced });
  assert.deepEqual(versions[1].input.accounts, [old.accounts[0], now.accounts[1]]);
  assert.equal((await ledger.overview(owner, { versionId: second })).versionId, second);
});
test('grant projects confirmed versions only and supports explicit account, dates, comparison and revoke', async (t) => {
  const { root, ledger, owner, add, cli } = await ledgerFixture(t);
  const dir = join(root, 'project');
  const { projectId } = await createResearchProject({
    directory: dir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const query = (q) => workspaceQuery(dir, projectId, q);
  const jan = await snapshot('january');
  await ledger.prepare(owner, jan);
  assert.equal(cli('grant-read', dir, projectId).count, 0);
  assert.equal((await query('持仓')).status, 'empty');
  const source = await add(jan);
  await add(await snapshot('february'));
  const ids = join(root, 'funds.json');
  await save(ids, funds);
  cli('grant-read', dir, projectId, ids);
  assert.equal((await query('上个月末我有哪些基金？')).status, 'needs-clarification');
  for (const q of ['确认刚才那份', '把它换掉', '查看持仓并删除第一项', '我的持仓加仓'])
    assert.equal((await query(q)).status, 'read-only');
  for (const q of ['账户 2030-01-31 持仓', '我的持仓上周变化', '全部账户 2030-02-30 持仓'])
    assert.equal((await query(q)).status, 'needs-clarification');
  assert.equal((await query('账户 other 持仓')).status, 'denied');
  const result = await query('全部账户 2030-01-31 持仓');
  assert.equal(result.versionId, source);
  assert.deepEqual(result.rows, (await ledger.overview(owner, { versionId: source })).rows);
  const compare = await query('账户 synthetic-a 对比 2030-01-31 和 2030-02-28 持仓');
  assert.equal(compare.snapshots.length, 2);
  assert.ok(compare.changes.every((c) => c.rowId.startsWith('synthetic-a/')));
  assert.equal((await query('全部账户 2000-01-01 持仓')).status, 'empty');
  assert.equal(
    (await workspaceQuery(dir, projectId, '全部账户持仓', Date.now() + 90000000)).status,
    'denied'
  );
  cli('revoke-read', dir, projectId);
  assert.equal((await query('持仓')).status, 'denied');
});
test('interests reopen independently of positions, owner and share class', async (t) => {
  const dir = await temporary(t),
    id = randomUUID(),
    open = () => interests(dir, id);
  const [a, b, c] = funds;
  for (const fund of [b, c]) assert.equal(open().change({ action: 'add', fund }), true);
  assert.equal(open().change({ action: 'add', fund: b }), false);
  assert.deepEqual(interests(dir, randomUUID()).list(), []);
  const scope = researchScope([a, b], open().list());
  assert.equal(scope.items.length, 3);
  assert.deepEqual(scope.items[1].origins, ['holding', 'manual']);
  assert.deepEqual(scope.allocationFunds, [a, b]);
  open().change({ action: 'remove', fund: b });
  open().change({ action: 'add', fund: { ...c, share: 'C' } });
  assert.deepEqual(researchScope([a, b], open().list()).allocationFunds, [a, b]);
  assert.equal(researchScope([], open().list()).items.length, 2);
});
test('dated board counts unique funds, keeps reasons and checks evidence permission on every open', async (t) => {
  const root = await temporary(t),
    id = randomUUID(),
    file = join(root, 'review-' + id + '.json'),
    data = publication(id);
  const view = (version) => workspacePanel(join(root, 'project'), id, { action: 'view', version });
  data.boards[1].entries.push(data.boards[1].entries[0]);
  await save(file, data);
  const { board } = await view();
  assert.deepEqual(board.counts, { review: 1, changed: 1, unchanged: 1, insufficient: 1 });
  assert.equal(board.covered, 3);
  assert.equal(board.total, 4);
  assert.deepEqual(board.items[0].reasons, ['changed', 'breach']);
  assert.equal(board.pending.length, 1);
  const old = (await view('board-1')).board;
  assert.equal(old.pending.length, 0);
  assert.equal(old.counts.unchanged, 4);
  data.allowed = data.allowed.filter((x) => x !== 'report-0-2' && x !== 'late');
  await save(file, data);
  assert.equal((await view()).board.total, 3);
  assert.equal((await view()).board.pending.length, 0);
  assert.deepEqual((await view('board-1')).board, old);
  data.allowed = [];
  await save(file, data);
  assert.equal((await view()).board, undefined);
});
test('target check preserves assumptions, exact excess, cash, purpose and rounding without normalization', async () => {
  const raw = scenario(),
    check = () => checkTargets(raw, Date.parse('2026-04-01'));
  const r = await check();
  assert.equal(r.status, 'infeasible');
  const [stock, cash] = r.rows;
  assert.deepEqual(
    [stock.deltaBps, stock.deltaCents, stock.excessBps, stock.excessCents, cash.shortfallCents],
    [500, 500000, 300, 300000, 500000]
  );
  raw.rules.earmarked[0].minimumCents = 2500000;
  assert.equal((await check()).rows[1].shortfallCents, 1000000);
  for (const bond of [6100, 6300]) {
    raw.targets.bond = bond;
    assert.equal((await check()).targetSumBps, 3800 + bond);
  }
  assert.deepEqual(r.input, scenario());
  raw.targets = { stock: 0, cash: 5000, bond: 5000 };
  raw.rules.cashFloorCents = 0;
  raw.rules.earmarked = [];
  raw.snapshot.totalCents = 101;
  assert.equal((await check()).roundingCents, 1);
});
test('uncertain valuations suppress all calculated amounts', async () => {
  for (const mutate of [
    (s) => (s.stale = true),
    (s) => (s.complete = false),
    (s) => (s.totalCents = null),
    (s) => (s.buckets[1].classified = false),
    (s) => (s.buckets[0].currency = 'USD'),
    (s) => (s.asOf = '2025-01-01')
  ]) {
    const raw = scenario();
    mutate(raw.snapshot);
    const r = await checkTargets(raw, Date.parse('2026-04-01'));
    assert.equal(r.status, 'incomplete');
    assert.ok(r.gaps.length);
    assert.ok(
      r.rows.every(
        (x) => x.deltaCents === null && x.excessCents === null && x.shortfallCents === null
      )
    );
  }
});

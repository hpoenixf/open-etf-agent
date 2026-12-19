import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  rm,
  lstat,
  chmod,
  symlink,
  writeFile,
  mkdir,
  rename,
  readdir
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { portfolioPostgresFixture } from './fixtures/portfolio-postgres.mjs';
const admin = portfolioPostgresFixture();
import { createPortfolioLedger } from '../src/portfolio-ledger/store.mjs';
import { createPortfolioConversationTool } from '../src/portfolio-ledger/query.mjs';

const owner = Object.freeze({}),
  ownerId = 'synthetic-owner',
  workspaceId = 'synthetic-workspace';
const fixture = async (name) =>
  JSON.parse(
    await readFile(
      new URL('../fixtures/portfolio-ledger/' + name + '.json', import.meta.url),
      'utf8'
    )
  );
async function local(t, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'portfolio-lifecycle-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const directory = join(dir, 'private');
  const create = () =>
    createPortfolioLedger({
      directory,
      ownerId,
      workspaceId,
      authorize: (ctx) =>
        ctx === owner ? { kind: 'owner', ownerId, workspaceId, portfolioAccess: true } : ctx,
      now: () => Date.parse('2030-04-01T00:00:00Z'),
      ...extra
    });
  return { dir, directory, ledger: create(), reopen: create };
}
async function importSnapshot(ledger, input) {
  const draft = await ledger.prepare(owner, input);
  if (draft.status === 'already-imported') return draft;
  const reviewed = await ledger.review(owner, {
    draftId: draft.draftId,
    inputSha256: draft.inputSha256,
    acknowledge: draft.anomalies.map((x) => x.id)
  });
  return ledger.confirm(owner, {
    draftId: draft.draftId,
    inputSha256: draft.inputSha256,
    reviewSha256: reviewed.reviewSha256
  });
}

test('cold owner lifecycle preserves complete versions, exact totals and source citations across disordered dates', async (t) => {
  const { ledger, reopen } = await local(t);
  assert.deepEqual(await ledger.overview(owner), { status: 'empty' });
  const feb = await importSnapshot(ledger, await fixture('february'));
  const jan = await importSnapshot(reopen(), await fixture('january'));
  assert.notEqual(feb.version.versionId, jan.version.versionId);
  const current = await reopen().overview(owner);
  assert.equal(current.asOf, '2030-02-28');
  assert.equal(current.reconciliation.knownTotalCents, 251000);
  const old = await reopen().overview(owner, { asOf: '2030-01-31' });
  assert.equal(old.reconciliation.knownTotalCents, 220000);
  assert.equal(old.reconciliation.status, 'reconciled');
  assert.equal(old.rows.length, 4);
  assert.ok(old.rows.every((r) => r.citation.versionId === jan.version.versionId));
  const duplicate = await importSnapshot(reopen(), await fixture('january'));
  assert.equal(duplicate.status, 'already-imported');
  assert.equal((await ledger.history(owner)).versions.length, 2);
  const diff = await reopen().compare(owner, {
    before: { asOf: '2030-01-31' },
    after: { asOf: '2030-02-28' }
  });
  assert.equal(diff.totalDeltaCents, 31000);
  assert.equal(diff.shareChangeCents, 14000);
  assert.equal(diff.valuationChangeCents, 17000);
  assert.equal(diff.residualChangeCents, 0);
  assert.equal(diff.fullyAttributed, true);
  assert.ok(
    diff.changes.every(
      (r) =>
        r.totalDeltaCents === r.shareChangeCents + r.valuationChangeCents + r.residualChangeCents
    )
  );
  assert.ok(diff.changes.every((r) => r.cashFlow === 'not-established-by-snapshots'));
});

test('preflight and anomaly review are separate from confirmation and bind immutable input', async (t) => {
  const { ledger } = await local(t);
  const input = await fixture('missing-nav'),
    draft = await ledger.prepare(owner, input);
  assert.ok(draft.anomalies.some((a) => a.code === 'MISSING_NAV'));
  assert.deepEqual(await ledger.overview(owner), { status: 'empty' });
  await assert.rejects(
    ledger.review(owner, {
      draftId: draft.draftId,
      inputSha256: draft.inputSha256,
      acknowledge: []
    }),
    /ANOMALIES_NOT_REVIEWED/
  );
  await assert.rejects(
    ledger.confirm(owner, {
      draftId: draft.draftId,
      inputSha256: draft.inputSha256,
      reviewSha256: 'edited'
    }),
    /CONFIRMATION_STALE/
  );
  const reviewed = await ledger.review(owner, {
    draftId: draft.draftId,
    inputSha256: draft.inputSha256,
    acknowledge: draft.anomalies.map((a) => a.id)
  });
  input.accounts[0].positions[0].valueCents = 1;
  const params = {
    draftId: draft.draftId,
    inputSha256: draft.inputSha256,
    reviewSha256: reviewed.reviewSha256
  };
  const confirmed = await ledger.confirm(owner, params),
    again = await ledger.confirm(owner, params);
  assert.equal(again.duplicate, true);
  assert.equal(again.version.versionId, confirmed.version.versionId);
  assert.equal(
    (await ledger.overview(owner)).rows.find(
      (r) => r.accountId === 'synthetic-a' && r.fundCode === '000001'
    ).valueCents,
    132000
  );
  assert.equal(
    (await ledger.auditTrail(owner)).events.filter((e) => e.kind === 'confirm').length,
    1
  );
});

test('same-date correction has a new revision; both originals survive and residual attribution reconciles', async (t) => {
  const { ledger } = await local(t);
  const input = await fixture('january'),
    original = await importSnapshot(ledger, input);
  const updated = structuredClone(input);
  updated.accounts[0].positions[0].valueCents += 1;
  updated.accounts[0].declaredTotalCents += 1;
  const revised = await importSnapshot(ledger, updated);
  assert.equal(revised.version.revision, 2);
  assert.equal(
    (await ledger.overview(owner, { versionId: original.version.versionId })).reconciliation
      .knownTotalCents,
    220000
  );
  assert.equal(
    (await ledger.overview(owner, { asOf: input.asOf })).reconciliation.knownTotalCents,
    220001
  );
  const diff = await ledger.compare(owner, {
    before: { versionId: original.version.versionId },
    after: { versionId: revised.version.versionId }
  });
  assert.equal(diff.totalDeltaCents, 1);
  assert.equal(diff.residualChangeCents, 1);
});

test('missing NAV retains values but does not invent attribution; incomplete account absence is never liquidation', async (t) => {
  const { ledger } = await local(t);
  await importSnapshot(ledger, await fixture('february'));
  await importSnapshot(ledger, await fixture('missing-nav'));
  const diff = await ledger.compare(owner, {
    before: { asOf: '2030-02-28' },
    after: { asOf: '2030-03-31' }
  });
  assert.equal(diff.totalDeltaCents, 1000);
  assert.equal(diff.fullyAttributed, false);
  assert.equal(diff.valuationChangeCents, null);
  const item = diff.changes.find((r) => r.rowId === 'synthetic-b/000003');
  assert.equal(item.attribution, 'unavailable');
  assert.equal(item.shareDelta, '0');
  const partial = await fixture('missing-nav');
  partial.asOf = '2030-04-01';
  partial.complete = false;
  partial.accounts = partial.accounts.slice(0, 1);
  await importSnapshot(ledger, partial);
  const compared = await ledger.compare(owner, {
    before: { asOf: '2030-03-31' },
    after: { asOf: '2030-04-01' }
  });
  assert.equal(compared.totalDeltaCents, null);
  assert.equal(
    compared.changes.find((r) => r.rowId === 'synthetic-b/000001').reason,
    'incomplete-snapshot'
  );
});

test('overlapping funds compose original v1.0.14 look-through; unknown disclosure stays in denominator', async (t) => {
  const { ledger } = await local(t);
  await importSnapshot(ledger, await fixture('january'));
  const compositions = await fixture('compositions');
  const x = await ledger.lookThrough(owner, {}, () => compositions);
  assert.deepEqual(x.coverage, {
    mappedBps: 7682,
    unmappedFundBps: 0,
    undisclosedWithinMappedFundsBps: 2318
  });
  assert.equal(x.exposures.find((e) => e.assetId === 'TECH-A').weightBps, 3955);
  assert.equal(
    x.exposures.reduce((n, r) => n + r.weightBps, 0) + x.coverage.undisclosedWithinMappedFundsBps,
    10000
  );
  const industries = await ledger.lookThrough(owner, {}, () => compositions, 'industry');
  assert.equal(industries.exposures.find((e) => e.assetId === 'TECHNOLOGY').weightBps, 4500);
  const future = { ...compositions[0], asOf: '2030-03-01', disclosedOn: '2030-03-15' };
  const historic = await ledger.lookThrough(owner, { asOf: '2030-01-31' }, () => [
    ...compositions,
    future
  ]);
  assert.deepEqual(historic.exposures, x.exposures);
  assert.equal(historic.evidence.find((e) => e.fundCode === '000001').asOf, '2030-01-01');
  const uncovered = await ledger.lookThrough(owner, {}, () => compositions.slice(1));
  assert.equal(uncovered.coverage.unmappedFundBps, 6818);
});

test('visitor, spoofed owner and wrong workspace are denied before any store or composition read', async (t) => {
  const { ledger, directory } = await local(t);
  let touched = false;
  for (const ctx of [
    null,
    {},
    { role: 'owner' },
    { kind: 'visitor', ownerId, workspaceId, portfolioAccess: true },
    { kind: 'owner', ownerId: 'other', workspaceId, portfolioAccess: true },
    { kind: 'owner', ownerId, workspaceId: 'other', portfolioAccess: true }
  ]) {
    assert.deepEqual(await ledger.overview(ctx), { status: 'denied' });
    assert.deepEqual(await ledger.prepareFile(ctx, '/does/not/exist'), { status: 'denied' });
    assert.deepEqual(
      await ledger.lookThrough(ctx, {}, () => {
        touched = true;
        return [];
      }),
      { status: 'denied' }
    );
    assert.deepEqual(
      await createPortfolioConversationTool({ ledger }).execute(ctx, { question: '持仓总额' }),
      { status: 'denied' }
    );
  }
  assert.equal(touched, false);
  await assert.rejects(lstat(directory), { code: 'ENOENT' });
});

test('cancelled and expired review never imports, and confirmation digest cannot be substituted', async (t) => {
  let time = 1;
  const { ledger } = await local(t, { now: () => time, draftTtlMs: 10 });
  const input = await fixture('january');
  const a = await ledger.prepare(owner, input);
  await ledger.cancel(owner, { draftId: a.draftId, inputSha256: a.inputSha256 });
  await assert.rejects(
    ledger.review(owner, { draftId: a.draftId, inputSha256: a.inputSha256, acknowledge: [] }),
    /NOT_REVIEWABLE/
  );
  const b = await ledger.prepare(owner, input);
  const r = await ledger.review(owner, {
    draftId: b.draftId,
    inputSha256: b.inputSha256,
    acknowledge: []
  });
  time = 11;
  await assert.rejects(
    ledger.confirm(owner, {
      draftId: b.draftId,
      inputSha256: b.inputSha256,
      reviewSha256: r.reviewSha256
    }),
    /EXPIRED/
  );
  assert.deepEqual(await ledger.overview(owner), { status: 'empty' });
});

test('conversational queries return historical facts and immutable evidence, never execute an import', async (t) => {
  const { ledger } = await local(t);
  await importSnapshot(ledger, await fixture('january'));
  await importSnapshot(ledger, await fixture('february'));
  const tool = createPortfolioConversationTool({
    ledger,
    readCompositions: () => fixture('compositions')
  });
  const q = await tool.execute(owner, { question: '2030-01-31 的 000001 持仓份额是多少？' });
  assert.equal(q.rows.length, 2);
  assert.equal(q.rows[0].units, '1000');
  assert.match(q.answer, /2 个账户/);
  const diff = await tool.execute(owner, { question: '2030-01-31 到 2030-02-28 持仓变化' });
  assert.equal(diff.totalDeltaCents, 31000);
  assert.equal(diff.modelCalls, 0);
  assert.match(diff.answer, /140.00/);
  assert.equal((await tool.execute(owner, { question: '帮我买入基金' })).status, 'read-only');
  assert.equal(
    (await tool.execute(owner, { question: '随便说点什么' })).status,
    'needs-clarification'
  );
});

test('private storage refuses symlinks, permissive mode and corrupted confirmed data without resetting history', async (t) => {
  const { ledger, dir, directory } = await local(t);
  const imported = await importSnapshot(ledger, await fixture('january'));
  const synthetic = await admin().query(
    "UPDATE open_etf_local_portfolio.versions SET input_json='{}' WHERE id=$1 AND draft_id=$2",
    [imported.version.versionId, imported.version.draftId]
  );
  assert.equal(synthetic.rowCount, 1);
  await assert.rejects(ledger.overview(owner), /STORE_CORRUPT/);
  assert.equal((await ledger.history(owner)).versions.length, 1);
  await chmod(directory, 0o755);
  await assert.rejects(ledger.overview(owner), /UNSAFE_PORTFOLIO_DIRECTORY/);
  await chmod(directory, 0o700);
  const linked = join(dir, 'linked');
  await symlink(directory, linked);
  const alias = createPortfolioLedger({
    directory: linked,
    ownerId,
    workspaceId,
    authorize: () => ({ kind: 'owner', ownerId, workspaceId, portfolioAccess: true })
  });
  await assert.rejects(alias.overview(owner), /Unsafe directory/);
});

test('existing SQLite database or sidecar is never opened, changed, or converted', async (t) => {
  const { ledger, directory } = await local(t);
  await mkdir(directory, { mode: 0o700 });
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const sentinel = join(directory, 'portfolio.sqlite' + suffix);
    await writeFile(sentinel, 'synthetic sentinel', { mode: 0o600 });
    await assert.rejects(ledger.history(owner), /PORTFOLIO_LEGACY_STORE_UNSUPPORTED/);
    assert.deepEqual(await readdir(directory), ['portfolio.sqlite' + suffix]);
    assert.equal(await readFile(sentinel, 'utf8'), 'synthetic sentinel');
    await rm(sentinel);
  }
});
test('a fresh private directory at the old pathname cannot inherit an existing portfolio', async (t) => {
  const { ledger, directory, reopen } = await local(t);
  await importSnapshot(ledger, await fixture('january'));
  await rename(directory, directory + '.saved');
  assert.deepEqual(await reopen().overview(owner), { status: 'empty' });
  await rename(directory, directory + '.new');
  await rename(directory + '.saved', directory);
  assert.equal((await reopen().history(owner)).versions.length, 1);
});

test('one runtime role keeps two distinct private stores separate and cannot reopen either as a different owner', async (t) => {
  const first = await local(t);
  const second = await local(t);
  const added = await importSnapshot(first.ledger, await fixture('january'));
  assert.equal((await first.reopen().history(owner)).versions.length, 1);
  assert.deepEqual(await second.ledger.overview(owner, { versionId: added.version.versionId }), {
    status: 'empty'
  });
  const foreign = createPortfolioLedger({
    directory: first.directory,
    ownerId: 'other',
    workspaceId,
    authorize: () => ({ kind: 'owner', ownerId: 'other', workspaceId, portfolioAccess: true })
  });
  await assert.rejects(foreign.history(owner), /PORTFOLIO_SCOPE_MISMATCH/);
});

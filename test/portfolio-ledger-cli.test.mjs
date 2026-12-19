import { portfolioPostgresFixture } from './fixtures/portfolio-postgres.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const exec = promisify(execFile),
  cli = fileURLToPath(new URL('../src/portfolio-ledger/cli.mjs', import.meta.url));
const fixture = (name) =>
  readFile(new URL('../fixtures/portfolio-ledger/' + name + '.json', import.meta.url), 'utf8');
portfolioPostgresFixture();
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'portfolio-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = join(root, 'ledger');
  const invoke = async (command, ...args) =>
    JSON.parse((await exec(process.execPath, [cli, command, '--store', store, ...args])).stdout);
  return { root, store, invoke };
}
test('fresh CLI preflight → explicit review → eight competing confirms → dated queries and exact history', async (t) => {
  const { root, invoke } = await setup(t);
  const file = join(root, 'statement.json'),
    ack = join(root, 'ack.json');
  await writeFile(file, await fixture('january'), { mode: 0o600 });
  const pre = await invoke('preflight', '--input', file);
  const empty = await exec(process.execPath, [cli, 'history', '--store', join(root, 'ledger')]);
  assert.equal(JSON.parse(empty.stdout).versions.length, 0);
  await writeFile(ack, JSON.stringify({ acknowledge: pre.anomalies.map((a) => a.id) }), {
    mode: 0o600
  });
  const reviewed = await invoke(
    'review',
    '--draft',
    pre.draftId,
    '--hash',
    pre.inputSha256,
    '--ack',
    ack
  );
  const args = [
    '--draft',
    pre.draftId,
    '--hash',
    pre.inputSha256,
    '--review',
    reviewed.reviewSha256
  ];
  const confirmations = await Promise.all(
    Array.from({ length: 8 }, () => invoke('confirm', ...args))
  );
  assert.equal(confirmations.filter((x) => !x.duplicate).length, 1);
  assert.equal(new Set(confirmations.map((x) => x.version.versionId)).size, 1);
  const duplicate = await invoke('preflight', '--input', file);
  assert.equal(duplicate.status, 'already-imported');
  assert.equal((await invoke('history')).versions.length, 1);
  const q = await invoke('query', '--question', '2030-01-31 持仓总额');
  assert.equal(q.reconciliation.knownTotalCents, 220000);
  assert.match(q.answer, /2200.00/);
  assert.equal((await invoke('audit')).events.filter((e) => e.kind === 'confirm').length, 1);
});
test('eight cold preflights and different drafts racing to import reviewed content create one immutable version', async (t) => {
  const { root, invoke } = await setup(t);
  const file = join(root, 'input.json'),
    ack = join(root, 'ack.json');
  await writeFile(file, await fixture('january'), { mode: 0o600 });
  await writeFile(ack, '{"acknowledge":[]}', { mode: 0o600 });
  const drafts = await Promise.all(
    Array.from({ length: 8 }, () => invoke('preflight', '--input', file))
  );
  const reviewed = await Promise.all(
    drafts.map((d) => invoke('review', '--draft', d.draftId, '--hash', d.inputSha256, '--ack', ack))
  );
  const results = await Promise.all(
    reviewed.map((d) =>
      invoke('confirm', '--draft', d.draftId, '--hash', d.inputSha256, '--review', d.reviewSha256)
    )
  );
  assert.equal(results.filter((x) => x.duplicate).length, 7);
  assert.equal((await invoke('history')).versions.length, 1);
});
test('CLI preserves incomplete NAV and private input failures; no user-supplied role can grant access', async (t) => {
  const { root, invoke, store } = await setup(t);
  const file = join(root, 'input.json');
  await writeFile(file, await fixture('missing-nav'), { mode: 0o600 });
  const d = await invoke('preflight', '--input', file);
  assert.ok(d.anomalies.some((a) => a.code === 'MISSING_NAV'));
  await chmod(file, 0o644);
  await assert.rejects(
    invoke('preflight', '--input', file),
    (e) => e.code === 2 && /UNSAFE_PRIVATE_FILE/.test(e.stderr)
  );
  await assert.rejects(
    exec(process.execPath, [cli, 'overview', '--store', store, '--role', 'owner']),
    (e) => e.code === 2 && /INVALID_PORTFOLIO_OPTIONS/.test(e.stderr)
  );
  assert.equal((await invoke('history')).versions.length, 0);
});

test('missing PostgreSQL configuration rejects without creating the store', async (t) => {
  const { store } = await setup(t);
  const env = { ...process.env };
  delete env.OPEN_ETF_AGENT_PORTFOLIO_DATABASE_URL;
  await assert.rejects(
    exec(process.execPath, [cli, 'history', '--store', store], { env }),
    (e) => e.code === 2 && JSON.parse(e.stderr).code === 'PORTFOLIO_POSTGRES_REQUIRED'
  );
  await assert.rejects((await import('node:fs/promises')).lstat(store), { code: 'ENOENT' });
});

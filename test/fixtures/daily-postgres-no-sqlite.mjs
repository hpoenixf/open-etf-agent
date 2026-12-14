// Standalone PostgreSQL Daily store qualification: no SQLite module is available
// in this process, and no Project gateway or mail code is loaded or configured.
import assert from 'node:assert/strict';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';

await assert.rejects(import('node:sqlite'), { code: 'ERR_UNKNOWN_BUILTIN_MODULE' });
const { openPostgresDailyWatch } = await import('../../src/gui-host/daily-postgres.mts');
const [mode, projectDir, workspace] = process.argv.slice(2);
const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
assert.ok(connectionString && projectDir && workspace);
const db = { connectionString, workspace };
const before = Date.parse('2027-02-04T08:50:00+08:00');
let now = mode === 'seed' ? before : before + 10 * 60_000;
const open = (created) => openPostgresDailyWatch(projectDir, db, created, () => now);
const configVersion = 'synthetic-profile';
const emailVersion = 'synthetic-mail';
const digestVersion = 'synthetic-digest';
const options = { configVersion, emailVersion, digestVersion, fullWatchEmail: true };
if (mode === 'seed') {
  await assert.rejects(open(false), { code: 'GUI_DAILY_BINDING_REQUIRED' });
  const store = await open(true);
  const input = { enabled: true, localTime: '09:00' };
  const first = await store.save(
    { ...input, question: 'Original synthetic briefing', emailEnabled: true },
    undefined,
    options
  );
  // A separate membership-only watch exercises digest consent independently.
  const second = await store.save(
    { ...input, question: 'Digest member; unresolved', digestEnabled: true },
    undefined,
    options
  );
  await store.digest.save({ ...input }, digestVersion);
  assert.equal(await store.claim(configVersion, options), null);
  assert.equal(await store.digest.claim(digestVersion, configVersion, true), null);
  now += 10 * 60_000;
  const claimed = await store.claim(configVersion, options);
  assert.equal(claimed.watchId, first.id);
  await store.freezeBaseline(claimed, null);
  await store.settlement(claimed, 'completed', 'original-synthetic-run');
  assert.equal(await store.emailConfirmed(first.id, claimed.date, emailVersion, options), true);
  assert.equal(await store.emailConfirmed(first.id, claimed.date, 'old-recipient', options), false);
  const pending = await store.pendingEmail();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].holdDelivery, false);
  await store.emailSettlement(claimed, 'unknown');
  assert.equal((await store.claim(configVersion, options)).watchId, second.id);
  assert.equal(await store.digest.claim('old-digest', configVersion, true), null);
  const digest = await store.digest.claim(digestVersion, configVersion, true);
  assert.deepEqual(digest.rows, [{ watchId: second.id, localTime: '09:00', status: 'unknown' }]);
  await store.digest.settle(digest.date, 'unknown');
  store.close();
} else assert.equal(mode, 'cold');

const ledger = await open(false);
assert.equal(await ledger.claim(configVersion, options), null);
assert.equal(await ledger.digest.claim(digestVersion, configVersion, true), null);
assert.deepEqual(await ledger.pendingEmail(), []);
assert.deepEqual(await ledger.digest.pending(), []);
const history = await ledger.list(options);
assert.equal(history[0].history[0].runId, 'original-synthetic-run');
assert.equal(history[0].history[0].emailStatus, 'unknown');
assert.equal(history[1].history[0].status, 'unknown');
assert.equal(
  await ledger.emailConfirmed(history[0].id, history[0].history[0].date, emailVersion, options),
  false
);
const digest = await ledger.digest.describe(digestVersion);
assert.equal(digest.history[0].status, 'unknown');
assert.equal((await ledger.digest.describe('other-recipient')).requiresConfirmation, true);
assert.equal(await ledger.digest.confirmed(digest.history[0].date, digestVersion), false);
await assert.rejects(lstat(join(projectDir, 'gui-daily-watch')), { code: 'ENOENT' });
ledger.close();
console.log(JSON.stringify({ pid: process.pid, history, digest }));

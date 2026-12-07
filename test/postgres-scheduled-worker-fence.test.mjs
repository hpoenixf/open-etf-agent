import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { acquirePostgresScheduledWorker } from '../src/postgres-scheduled-worker.mjs';

function fixture(t) {
  let client,
    available = true,
    closes = 0;
  t.mock.method(pg.Client.prototype, 'connect', async function () {
    client = this;
  });
  t.mock.method(pg.Client.prototype, 'query', async (text) =>
    text.includes('pg_try_advisory_lock')
      ? { rows: [{ backend: 11, acquired: true }] }
      : { rows: [{ held: available }] }
  );
  t.mock.method(pg.Client.prototype, 'end', async function () {
    closes++;
    this.emit('end');
  });
  return {
    connect: async () => acquirePostgresScheduledWorker({ workspace: 'synthetic-workspace' }),
    disconnect: () => client.emit('error', Error('fixture connection lost')),
    removeLock: () => {
      available = false;
    },
    closes: () => closes
  };
}

test('a lost session notifies its supervisor and never claims again', async (t) => {
  const pgFixture = fixture(t);
  const fence = await pgFixture.connect();
  assert.equal(await fence.held(), true);
  pgFixture.disconnect();
  await fence.leadershipLost;
  assert.equal(await fence.held(), false);
  await fence.close();
  assert.equal(pgFixture.closes(), 1);
});

test('an advisory lock missing from a live connection is a leadership loss', async (t) => {
  const pgFixture = fixture(t);
  const fence = await pgFixture.connect();
  pgFixture.removeLock();
  assert.equal(await fence.held(), false);
  await fence.leadershipLost;
  assert.equal(pgFixture.closes(), 1);
});

test('ordered shutdown closes the connection without signaling worker failure', async (t) => {
  const pgFixture = fixture(t);
  const fence = await pgFixture.connect();
  let lost = false;
  void fence.leadershipLost.then(() => {
    lost = true;
  });
  await fence.close();
  assert.equal(lost, false);
  assert.equal(await fence.held(), false);
  assert.equal(pgFixture.closes(), 1);
});

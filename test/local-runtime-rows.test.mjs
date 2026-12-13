import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { localRows } from '../src/local-runtime-rows.mjs';

test('local SQLite distinguishes a missing row from NULL and preserves numbered bindings', (t) => {
  const db = localRows(new DatabaseSync(':memory:'));
  t.after(() => db.close());
  db.exec(
    'PRAGMA user_version=7; CREATE TABLE local_releases(ticket_id TEXT PRIMARY KEY, event TEXT); CREATE TABLE expiry_stops(ticket_id TEXT PRIMARY KEY, event TEXT)'
  );
  assert.equal(db.profileVersion, 7);
  assert.equal(db.row('SELECT * FROM local_releases WHERE ticket_id=$1', 'absent'), undefined);
  assert.equal(db.row('SELECT * FROM expiry_stops WHERE ticket_id=$1', 'absent'), undefined);
  assert.equal(db.change('INSERT INTO local_releases VALUES ($2, $1)', null, 'pending'), 1);
  assert.equal(
    db.row('SELECT event FROM local_releases WHERE ticket_id=$1', 'pending').event,
    null
  );
  assert.deepEqual(
    [...db.scan('SELECT * FROM local_releases WHERE ticket_id=$1', 'pending')],
    db.rows('SELECT * FROM local_releases')
  );
});

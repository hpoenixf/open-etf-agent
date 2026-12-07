import assert from 'node:assert/strict';
import test from 'node:test';
import { readSessionRowViewAsync, readSessionRowViewSync } from '../src/session-row-view.mjs';

const row = {
  run_id: 'fixture',
  root_id: 'fixture',
  parent_run_id: null,
  directory: 'fixture',
  definition: '{}',
  snapshot: '{"phase":"ready"}',
  status: 'active',
  owner: 'worker',
  fence: 2,
  lease_until: 100
};
const root = { status: 'active', model_used: 1, tool_used: 2 };
const validators = { definition: JSON.parse, snapshot: JSON.parse, correspondence: () => {} };

test('paired row readers use the same SQL, validated projection and usage values', async () => {
  let syncQuery, asyncQuery;
  const sync = readSessionRowViewSync(
    {
      row(sql, ...args) {
        syncQuery = [sql, args];
        return root;
      }
    },
    row,
    validators,
    (_row, state) => assert.equal(state.rootStatus, 'active')
  );
  const async = await readSessionRowViewAsync(
    {
      async query(sql, args) {
        asyncQuery = [sql, args];
        return { rows: [root] };
      }
    },
    row,
    validators,
    async (_tx, _row, state) => assert.equal(state.rootStatus, 'active')
  );
  assert.deepEqual(asyncQuery, syncQuery);
  assert.deepEqual(async, sync);
  assert.deepEqual(sync.rootUsage, { model: 1, tool: 2 });
});

test('a missing root fails before parsing; a failing profile check never returns a view', async () => {
  const absent = {
    async query() {
      return { rows: [] };
    }
  };
  const present = {
    async query() {
      return { rows: [root] };
    }
  };
  const profile = async () => {
    throw new Error('PROFILE_REFUSED');
  };
  await assert.rejects(
    readSessionRowViewAsync(absent, { ...row, definition: 'bad' }, validators, profile),
    { code: 'CORRUPT_ROOT' }
  );
  await assert.rejects(readSessionRowViewAsync(present, row, validators, profile), {
    message: 'PROFILE_REFUSED'
  });
  assert.throws(
    () =>
      readSessionRowViewSync({ row: () => root }, row, validators, () => {
        throw new Error('PROFILE_REFUSED');
      }),
    { message: 'PROFILE_REFUSED' }
  );
});

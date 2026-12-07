import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createScheduleManagementReader } from '../src/schedule-management-read.mjs';

const url = 'https://example.test/api/schedule-management';
const call = (f, init, urlOverride) => f(new Request(urlOverride ?? url, init));
test('unauthenticated and guest requests never reach either store', async () => {
  for (const principal of [null, { role: 'guest', workspaceId: 'other' }, { role: 'owner' }]) {
    const f = createScheduleManagementReader({
      resolveSession: () => principal,
      listOnce: () => assert.fail('read CLI tasks'),
      listWatch: () => assert.fail('read Watch')
    });
    assert.equal(
      (await call(f, { headers: { 'x-role': 'owner', 'x-workspace': 'spoofed' } })).status,
      404
    );
  }
});
test('read scope is set only by the authenticated owner session, with no caching', async () => {
  const read = [];
  const f = createScheduleManagementReader({
    resolveSession: () => ({ role: 'owner', workspaceId: 'verified' }),
    listOnce: (id) => {
      read.push(id);
      return { items: [] };
    },
    listWatch: (id) => {
      read.push(id);
      return null;
    }
  });
  const result = await call(f, { headers: { 'x-workspace': 'spoofed' } });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await result.json(), { schemaVersion: 'schedule-management-view@1', items: [] });
  assert.deepEqual(read, ['verified', 'verified']);
});
test('cannot write or override scope through the management reader', async () => {
  const f = createScheduleManagementReader({
    resolveSession: () => ({ role: 'owner', workspaceId: 'verified' }),
    listOnce: () => assert.fail(),
    listWatch: () => assert.fail()
  });
  assert.equal((await call(f, { method: 'POST', body: '{}' })).status, 405);
  assert.equal((await call(f, {}, url + '?workspace=other')).status, 400);
  assert.equal(await call(f, {}, 'https://example.test/elsewhere'), null);
});
test('a source error is unavailable, not a valid empty result or internal error body', async () => {
  const f = createScheduleManagementReader({
    resolveSession: () => ({ role: 'owner', workspaceId: 'verified' }),
    listOnce: () => ({ items: [] }),
    listWatch: async () => {
      throw new Error('private storage detail');
    }
  });
  const response = await call(f);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: 'SCHEDULE_MANAGEMENT_UNAVAILABLE' });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduleConfirmHandler } from '../src/schedule-confirm-http.mjs';
import { createOnceScheduleConfirmer } from '../src/schedule-draft-confirm.mjs';
const origin = 'https://fixture.example',
  path = '/api/schedule-management/confirm-once';
const payload = { conversationId: 'c1', draftId: 'd1', revision: 3, confirm: true };
const session = { role: 'owner', workspaceId: 'owner-ws' };
const draft = {
  workspaceId: 'owner-ws',
  conversationId: 'c1',
  draftId: 'd1',
  revision: 3,
  kind: 'once',
  state: 'draft',
  emailEnabled: false,
  question: 'Synthetic fixture',
  timeZone: 'UTC',
  scheduledAt: '2026-12-01T09:00:00.000Z'
};
const good = { runId: 'synthetic', state: 'confirmed', scheduledAt: draft.scheduledAt };

function setup({
  principal = session,
  native = async () => ({ ...good, privateConfig: 'not-for-http' })
} = {}) {
  let reads = 0,
    writes = 0;
  const h = createScheduleConfirmHandler({
    trustedOrigin: origin,
    resolveSession: async () => principal,
    confirm: createOnceScheduleConfirmer({
      maxLatenessMs: 60_000,
      readDraft: async () => {
        reads++;
        return draft;
      },
      confirmOnce: async (args) => {
        writes++;
        return native(args);
      }
    })
  });
  const send = (options = {}) =>
    h(
      new Request(options.url ?? origin + path, {
        method: options.method ?? 'POST',
        headers: options.headers ?? { origin, 'content-type': 'application/json' },
        ...(options.method === 'GET' ? {} : { body: options.body ?? JSON.stringify(payload) })
      })
    );
  return { send, counts: () => [reads, writes] };
}
test('writes only the explicitly confirmed trusted draft and sends a minimal no-store receipt', async () => {
  const f = setup();
  const r = await f.send();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await r.json(), good);
  assert.deepEqual(f.counts(), [1, 1]);
});
test('guest/unauthenticated, absent/wrong origin and non-POST cannot reach stores', async () => {
  for (const principal of [{ role: 'guest', workspaceId: 'owner-ws' }, null]) {
    const f = setup({ principal });
    assert.equal((await f.send()).status, 404);
    assert.deepEqual(f.counts(), [0, 0]);
  }
  const f = setup();
  for (const headers of [
    { 'content-type': 'application/json' },
    { origin: 'https://other.example', 'content-type': 'application/json' }
  ])
    assert.equal((await f.send({ headers })).status, 403);
  assert.equal((await f.send({ url: origin + path + '?workspace=other' })).status, 403);
  assert.equal((await f.send({ method: 'GET' })).status, 405);
  assert.equal(await f.send({ url: origin + '/unrelated' }), null);
  assert.deepEqual(f.counts(), [0, 0]);
});
test('format, body size, unconfirmed and stale requests do not write', async () => {
  const f = setup();
  assert.equal((await f.send({ headers: { origin, 'content-type': 'text/plain' } })).status, 415);
  for (const body of ['{', ' '.repeat(3000), JSON.stringify({ ...payload, confirm: false })])
    assert.equal((await f.send({ body })).status, 400);
  const r = await f.send({ body: JSON.stringify({ ...payload, revision: 2 }) });
  assert.equal(r.status, 409);
  assert.deepEqual(await r.json(), { error: 'SCHEDULE_CONFIRM_STALE_DRAFT' });
  assert.deepEqual(f.counts(), [1, 0]);
});
test('backend failures never display private details', async () => {
  const f = setup({
    native: async () => {
      throw new Error('private detail');
    }
  });
  const r = await f.send();
  assert.equal(r.status, 503);
  assert.deepEqual(await r.json(), { error: 'SCHEDULE_CONFIRM_UNAVAILABLE' });
});

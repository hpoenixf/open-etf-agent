import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { openSession } from '../src/session/owner.mts';
const canonical = (v) =>
  v === null || typeof v !== 'object'
    ? JSON.stringify(v)
    : Array.isArray(v)
      ? '[' + v.map(canonical).join(',') + ']'
      : '{' +
        Object.keys(v)
          .sort()
          .map((k) => JSON.stringify(k) + ':' + canonical(v[k]))
          .join(',') +
        '}';
const hash = (v) => createHash('sha256').update(canonical(v)).digest('hex');
const snap = (phase = 'ready', extra = {}) => ({
  schemaVersion: 'runtime-checkpoint@1',
  phase,
  ...extra
});
async function setup() {
  await mkdir(resolve('test-output'), { recursive: true });
  const dir = await mkdtemp(resolve('test-output/control-'));
  let now = 100;
  const store = await openSession({ directory: dir, clock: () => now, leaseMs: 100 });
  const definition = {
    question: 'Synthetic question',
    grantId: 'grant',
    bindings: {
      gateway: {
        mode: 'fixture',
        provider: 'local',
        protocol: 'fixture@1',
        model: 'synthetic',
        version: '1'
      },
      plugins: [],
      adapters: []
    },
    limits: { maxRounds: 4, maxTools: 4, timeoutMs: 10000 },
    rootLimits: { model: 5, tool: 5 },
    deadlineAt: 10000,
    config: {}
  };
  const run = store.create({ directory: dir, definition, snapshot: snap() });
  return { dir, store, run, setNow: (n) => (now = n) };
}
const request = (s, id = 'control') => ({
  controlId: id,
  expectedDefinitionHash: hash(s.definition),
  expectedCheckpointHash: hash(s.snapshot)
});
test('explicit handoff freezes root, binds target, survives readonly reopen, is idempotent', async () => {
  const { dir, store, run } = await setup();
  const opts = { ...request(run), targetRunId: 'next' };
  assert.equal(store.controlFact(run.runId), null);
  const fact = store.prepareContinuation(run.runId, opts);
  assert.equal(fact.kind, 'continuation-handoff');
  assert.equal(store.inspect(run.runId).status, 'cancelled');
  assert.deepEqual(store.prepareContinuation(run.runId, opts), fact);
  assert.throws(
    () => store.prepareContinuation(run.runId, { ...opts, targetRunId: 'different' }),
    /CONTROL_CONFLICT/
  );
  store.close();
  const ro = await openSession({ directory: dir, readOnly: true });
  assert.deepEqual(ro.controlFact(run.runId), fact);
  assert.equal(ro.prepareContinuation, undefined);
  ro.close();
});
test('live lease rejected without installing table; expired owner fenced', async () => {
  const { dir, store, run, setNow } = await setup();
  const claim = store.claim(run.runId, 'writer');
  assert.throws(
    () => store.prepareContinuation(run.runId, { ...request(run), targetRunId: 'next' }),
    /CONTROL_LEASE_BUSY/
  );
  const db = new DatabaseSync(join(dir, 'session.sqlite'), { readOnly: true });
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='session_control_facts'").get()
      .n,
    0
  );
  db.close();
  setNow(201);
  store.prepareContinuation(run.runId, { ...request(run), targetRunId: 'next' });
  assert.throws(() => claim.reserve('model', snap('model-reserved')), /RUN_CANCELLED/);
  store.close();
});
test('revoke keeps model uncertainty and usage, ordinary cancel cannot become handoff', async () => {
  const { store, run } = await setup();
  const claim = store.claim(run.runId, 'writer');
  claim.reserve('model', snap('model-reserved'));
  const before = store.inspect(run.runId);
  const fact = store.revoke(run.runId, request(before));
  assert.equal(fact.kind, 'revoke');
  assert.equal(store.inspect(run.runId).snapshot.gatewayOutcome, 'unknown');
  assert.deepEqual(fact.rootUsage, { model: 1, tool: 0 });
  assert.throws(() => claim.checkpoint(snap()), /RUN_CANCELLED/);
  assert.throws(
    () => store.prepareContinuation(run.runId, { ...request(before), targetRunId: 'next' }),
    /CONTROL_CONFLICT/
  );
  store.close();
  const other = await setup();
  other.store.cancel(other.run.runId);
  assert.throws(
    () =>
      other.store.prepareContinuation(other.run.runId, {
        ...request(other.run),
        targetRunId: 'next'
      }),
    /RUN_CANCELLED/
  );
  other.store.close();
});
test('unknown/reserved/checkpoint mismatch fail without freezing parent', async () => {
  for (const snapshot of [
    snap('model-reserved'),
    snap('tool-dispatched', { inFlight: { callId: 'x' } }),
    snap('ready', { gatewayOutcome: 'unknown' }),
    snap('ready', { partialEffects: [{}] })
  ]) {
    const { store, run } = await setup();
    const claim = store.claim(run.runId, 'writer');
    claim.checkpoint(snapshot);
    claim.release();
    const before = store.inspect(run.runId);
    assert.throws(
      () => store.prepareContinuation(run.runId, { ...request(before), targetRunId: 'next' }),
      /CONTINUATION_UNSAFE/
    );
    assert.equal(store.inspect(run.runId).status, 'active');
    store.close();
  }
  const { store, run } = await setup();
  assert.throws(
    () =>
      store.prepareContinuation(run.runId, {
        ...request(run),
        expectedCheckpointHash: '0'.repeat(64),
        targetRunId: 'next'
      }),
    /CONTROL_STATE_CHANGED/
  );
  assert.equal(store.inspect(run.runId).status, 'active');
  store.close();
});
test('cold reopen rejects altered owner control fact', async () => {
  const { dir, store, run } = await setup();
  store.prepareContinuation(run.runId, { ...request(run), targetRunId: 'next' });
  store.close();
  const db = new DatabaseSync(join(dir, 'session.sqlite'));
  db.prepare(
    "UPDATE session_control_facts SET fact=json_set(fact,'$.terminalCheckpointHash',?)"
  ).run('0'.repeat(64));
  db.close();
  await assert.rejects(openSession({ directory: dir, readOnly: true }), /INVALID_CONTROL_FACT/);
});
test('revoke terminal keeps original completed answer and state', async () => {
  const { store, run } = await setup();
  const claim = store.claim(run.runId, 'writer');
  claim.finish(snap('terminal', { status: 'completed', answer: 'Visible answer' }));
  const before = store.inspect(run.runId);
  const fact = store.revoke(run.runId, request(before));
  assert.equal(fact.terminalStatus, 'completed');
  assert.deepEqual(store.inspect(run.runId).snapshot, before.snapshot);
  assert.equal(store.inspect(run.runId).status, 'completed');
  assert.deepEqual(store.controlFact(run.runId), fact);
  store.close();
});
test('active child blocks handoff; duplicate target rejected without mutating second root', async () => {
  const { store, run, dir } = await setup();
  const parent = store.claim(run.runId, 'parent');
  store.create({
    directory: dir,
    parentRunId: run.runId,
    rootId: run.runId,
    parentClaim: { owner: parent.owner, fence: parent.fence },
    definition: { ...run.definition, config: { taskId: 'child' } },
    snapshot: snap()
  });
  parent.release();
  assert.throws(
    () => store.prepareContinuation(run.runId, { ...request(run), targetRunId: 'next' }),
    /CONTINUATION_CHILD_UNSAFE/
  );
  store.close();
  const s = await setup();
  s.store.prepareContinuation(s.run.runId, { ...request(s.run), targetRunId: 'next' });
  const second = s.store.create({
    directory: s.dir,
    definition: s.run.definition,
    snapshot: snap()
  });
  assert.throws(
    () =>
      s.store.prepareContinuation(second.runId, {
        ...request(second, 'other'),
        targetRunId: 'next'
      }),
    /CONTROL_CONFLICT/
  );
  assert.equal(s.store.inspect(second.runId).status, 'active');
  assert.equal(s.store.controlFact(second.runId), null);
  s.store.close();
});

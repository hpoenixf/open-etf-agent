import assert from 'node:assert/strict';
import test from 'node:test';
import { run } from '../src/composition/runtime.mts';
import { randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { accountProjectBasename, startAccountSite } from '../src/account/site.mts';
import { createFamilyReview } from '../src/household/family-review.mts';
import { openMemoryLibrary } from '../src/memory/library.mts';
import { freezeMemorySelection } from '../src/memory/selected.mts';
import { digest } from '../src/portfolio-ledger/model.mts';
import * as demo from '../fixtures/family-review/demo.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const pgTest = (name, fn) => test(name, { skip: !connectionString }, fn);
const origin = 'https://family-review.example.test';
const subjects = [
  'example-a',
  'example-b',
  'example-adviser',
  'example-lawyer',
  'example-relative'
];
const keys = subjects.map(accountProjectBasename);
const save = (file, body) => writeFile(file, JSON.stringify(body), { mode: 0o600 });
async function fixture(t) {
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname));
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/family-review-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  let clock = demo.clock;
  const hosts = keys.map((k) => ({
    projectDir: join(root, k),
    projectId: randomUUID(),
    connectionString
  }));
  const bindings = hosts.map((h, i) => ({
    owner: keys[i],
    projectId: h.projectId,
    householdId: randomUUID(),
    expiresAt: clock + 10 * 86400000,
    operations: ['read', 'confirm'],
    revoked: [],
    reviewAccounts: ['synthetic-a']
  }));
  const update = (i) => save(join(root, 'household-' + hosts[i].projectId + '.json'), bindings[i]);
  for (const [i, h] of hosts.entries()) {
    await mkdir(h.projectDir, { mode: 0o700 });
    await update(i);
  }
  const handle = () => createFamilyReview(hosts, () => clock);
  const call = (actor, house, req) =>
    handle()(keys[actor], { projectId: hosts[house].projectId, request: req });
  const own = (req, i = 0) => call(i, i, req);
  async function review(value, parent = null, i = 0) {
    const { draft } = await own({ action: 'preview', value, parent }, i);
    assert.equal((await own({ action: 'review', version: draft.version }, i)).state, 'reviewed');
    return draft.version;
  }
  const confirm = (version, i = 0) => own({ action: 'confirm', version, confirm: true }, i);
  async function record(value, parent = null, i = 0) {
    const v = await review(value, parent, i);
    assert.equal((await confirm(v, i)).version, v);
    return v;
  }
  return {
    root,
    hosts,
    bindings,
    update,
    handle,
    call,
    own,
    review,
    confirm,
    record,
    tick: (ms) => (clock += ms)
  };
}

async function listener(t, f) {
  const token = '__Secure-open-etf-account.session_token=';
  const app = await startAccountSite({
    origin,
    auth: {
      handler: async () => {
        throw Error('No external session calls');
      },
      async getSession(headers) {
        const id = subjects.find((s) => headers.get('cookie') === token + s);
        return id ? { user: { id } } : null;
      }
    },
    preparedWorkspaces: new Map(
      keys.map((k) => [
        k,
        {
          async handle() {
            throw Error('Unexpected route');
          },
          async close() {}
        }
      ])
    ),
    familyReview: f.handle()
  });
  t.after(() => app.close());
  return (actor, house, payload, headers = {}) =>
    new Promise((resolve, reject) => {
      const body = JSON.stringify({ projectId: f.hosts[house].projectId, request: payload });
      const req = request(
        {
          hostname: '127.0.0.1',
          port: app.port,
          method: 'POST',
          path: '/api/account/family-review',
          headers: {
            Host: new URL(origin).host,
            Origin: origin,
            'content-type': 'application/json',
            Cookie: token + subjects[actor],
            ...headers
          }
        },
        (res) => {
          let data = '';
          res.on('data', (bytes) => (data += bytes));
          res.on('end', () =>
            resolve({
              status: res.statusCode,
              data: JSON.parse(data),
              cache: res.headers['cache-control']
            })
          );
        }
      );
      req.on('error', reject);
      req.end(body);
    });
}
const read = (version) => ({ action: 'read', version });
const shared = (grant, purpose = 'asset-review') => ({
  action: 'shared',
  purpose,
  operation: 'read',
  grant
});
pgTest(
  'family review checks account sessions and exact grants for two families sharing one adviser',
  async (t) => {
    const f = await fixture(t),
      send = await listener(t, f);
    const a = await f.record(demo.ledger());
    const second = demo.ledger();
    second.accounts[0].openingCents = 85000000;
    const b = await f.record(second, null, 1);
    const g = await f.review(demo.grant(a)),
      h = await f.record(demo.grant(b), null, 1);
    const req = shared(g);
    assert.equal((await send(2, 0, req)).status, 403);
    await f.confirm(g);
    assert.deepEqual(await send(2, 0, req), {
      status: 200,
      data: { operation: 'read', summary: [{ id: 'treasury', cents: 100000000 }] },
      cache: 'no-store'
    });
    assert.equal((await send(2, 1, shared(h))).data.summary[0].cents, 85000000);
    assert.equal((await send(0, 0, read(a))).data.view.indirectCashCents, 60000000);
    for (const [actor, house, r] of [
      [2, 1, req],
      [2, 0, shared(h)],
      [1, 0, req],
      [2, 0, read(a)],
      [2, 0, { ...req, actor: keys[0] }],
      [2, 0, { ...req, purpose: 'meeting-review' }],
      [2, 0, { ...req, operation: 'export' }],
      [2, 0, { ...req, operation: 'original' }],
      [2, 0, { action: 'preview', value: demo.grant(a), parent: null }]
    ]) {
      const response = await send(actor, house, r);
      assert.deepEqual(response, {
        status: 403,
        data: { error: 'FAMILY_REVIEW_UNAVAILABLE' },
        cache: 'no-store'
      });
    }
    assert.equal((await send(8, 0, req)).status, 401);
    assert.equal((await send(2, 0, req, { Origin: 'https://other.example.test' })).status, 403);
    assert.equal((await send(2, 0, req, { 'x-user-id': subjects[0] })).status, 400);
    await f.own({ action: 'revoke', version: g, confirm: true });
    for (const channel of ['history', 'cache', 'scheduled', 'model', 'screen'])
      assert.equal((await send(2, 0, { ...req, channel })).status, 403);
    assert.equal((await send(2, 1, shared(h))).status, 200);
    f.tick(3600000);
    assert.equal((await send(2, 1, shared(h))).status, 403);
    const { audit } = await f.own({ action: 'index' });
    assert.ok(audit.some((a) => a.allowed));
    assert.ok(audit.some((a) => !a.allowed && a.channel === 'history'));
    assert.doesNotMatch(JSON.stringify(audit), /treasury|private|100000000/);
    delete f.bindings[0].reviewAccounts;
    await f.update(0);
    assert.equal((await send(0, 0, read(a))).status, 403);
  }
);
pgTest(
  'entity snapshots retain historic ownership and book an actual payment only after confirmation',
  async (t) => {
    const f = await fixture(t),
      v = demo.ledger(),
      first = await f.record(v);
    const g = await f.record(demo.grant(first));
    v.asOf = '2030-02-01';
    v.interests[0].bps = 5000;
    Object.assign(v.distributions[0], { confirmed: true, receipt: 'pay-1' });
    const next = await f.review(v, first);
    await assert.rejects(f.own(read(next)));
    assert.equal((await f.own(read(first))).view.householdAvailableCents, 0);
    await f.confirm(next);
    assert.equal((await f.own(read(next))).view.indirectCashCents, 49500000);
    assert.equal((await f.own(read(next))).view.householdAvailableCents, 1000000);
    assert.equal((await f.own(read(first))).view.indirectCashCents, 60000000);
    await assert.rejects(f.call(2, 0, shared(g)));
    await assert.rejects(f.own(read(first), 1));
  }
);
pgTest(
  'meeting review binds delivery, role-based export, carryover and task receipts to the current decision',
  async (t) => {
    const f = await fixture(t),
      m = demo.meeting();
    const { draft } = await f.own({ action: 'preview', value: m, parent: null });
    const v = draft.version;
    const deliver = (version) =>
      f.own({ action: 'deliver', version, receipt: 'manual-1', confirm: true });
    await assert.rejects(f.confirm(v));
    await assert.rejects(deliver(v));
    await f.own({ action: 'review', version: v });
    await f.confirm(v);
    const g = {
      ...demo.grant(v),
      fields: ['topic', 'attachments', 'task'],
      objects: ['liquidity'],
      purpose: 'meeting-review',
      operations: ['read', 'complete']
    };
    const a = await f.record(g);
    const p = await f.record({
      ...g,
      id: 'advice',
      recipient: keys[3],
      role: 'professional',
      operations: ['read', 'complete', 'export']
    });
    const relative = await f.record({
      ...g,
      id: 'family',
      recipient: keys[4],
      role: 'family',
      member: 'sibling',
      objects: ['private'],
      operations: ['read']
    });
    const req = shared(a, 'meeting-review');
    await assert.rejects(f.call(2, 0, req));
    assert.deepEqual(await deliver(v), { state: 'delivered', sent: 0 });
    assert.deepEqual(
      (await f.call(2, 0, req)).summary[0].attachments.map((a) => a.id),
      ['public-note']
    );
    await assert.rejects(f.call(2, 0, { ...req, operation: 'export' }));
    const exported = await f.call(3, 0, { ...req, grant: p, operation: 'export' });
    assert.deepEqual(
      exported.summary[0].attachments.map((a) => a.id),
      ['legal-note']
    );
    assert.doesNotMatch(JSON.stringify(exported), /家庭内部安排|public-note/);
    assert.equal(
      (await f.call(4, 0, { ...req, grant: relative })).summary[0].topic,
      '家庭内部安排'
    );
    const carry = async () =>
      (
        await f.own({
          action: 'preview',
          value: { ...m, id: 'feb', date: '2030-02-05' },
          parent: null
        })
      ).view.carry;
    assert.equal((await carry()).length, 1);
    const dropped = structuredClone(m);
    dropped.items[0].task = null;
    await assert.rejects(f.review(dropped, v));
    const complete = { ...req, operation: 'complete', item: 'liquidity', confirm: true };
    await assert.rejects(f.call(3, 0, { ...complete, grant: p }));
    await assert.rejects(
      f.own({ action: 'complete', version: v, item: 'liquidity', confirm: true })
    );
    await f.call(2, 0, complete);
    assert.deepEqual(await carry(), []);
    m.items[0].resolution = '再次核对限制';
    const next = await f.record(m, v);
    await assert.rejects(deliver(v));
    await assert.rejects(f.call(2, 0, req));
    assert.equal((await f.own(read(next))).view.delivered, false);
    assert.equal((await carry()).length, 1);
    await deliver(next);
    await f.own({
      action: 'complete',
      version: next,
      item: 'liquidity',
      evidence: 'signed-receipt',
      confirm: true
    });
    assert.deepEqual(await carry(), []);
  }
);
pgTest(
  'milestone revision requires confirmation and reads only selected current memory',
  async (t) => {
    const f = await fixture(t),
      m = demo.milestone(),
      directory = join(f.hosts[0].projectDir, 'memory');
    const library = await openMemoryLibrary({ directory, writable: true });
    try {
      const text = 'SYNTHETIC prefer written evidence';
      const intent = {
        libraryId: library.libraryId,
        operation: 'save',
        intentId: 'save-demo',
        explicit: true,
        origin: 'synthetic',
        approvedTextHash: digest(text)
      };
      const saved = await library.save({ text }, { intent });
      m.selection = await freezeMemorySelection({ directory, ids: [saved.id] });
      const v = await f.record(m);
      assert.deepEqual((await f.own(read(v))).preferences, []);
      assert.equal((await f.own({ ...read(v), preferences: true })).preferences[0].text, text);
      m.availableHours = 1;
      const next = await f.review(m, v);
      assert.equal((await f.own(read(v))).view.weekly.excess, 0);
      await assert.rejects(f.own(read(next)));
      await f.confirm(next);
      assert.equal((await f.own(read(next))).view.weekly.excess, 3);
      assert.deepEqual((await f.own({ ...read(v), preferences: true })).preferences, []);
      const dialogue = { action: 'dialogue', version: next, preferences: true };
      await assert.rejects(f.own({ ...dialogue, version: v }));
      const handoff = await f.own(dialogue);
      assert.equal(handoff.skillId, 'long-horizon-analysis');
      assert.ok(handoff.question.includes(text));
      const outcome = await run({
        question: handoff.question,
        outputRoot: join(f.root, 'runs'),
        allowedTools: [],
        limits: { maxRounds: 1 },
        gateway: {
          mode: 'fixture',
          next({ messages, tools }) {
            assert.deepEqual(tools, []);
            assert.ok(
              messages.some((m) => m.role === 'user' && m.content.includes('整理一套公开课'))
            );
            return { kind: 'final', text: '合成样例。每周时间差 3 小时，邀请待核。' };
          }
        }
      });
      assert.equal(outcome.status, 'completed');
      await library.forget(saved.id, 1, {
        intent: {
          explicit: true,
          libraryId: library.libraryId,
          operation: 'forget',
          intentId: 'forget-demo',
          origin: 'synthetic',
          entryId: saved.id,
          expectedRevision: 1
        }
      });
      const reopened = await f.own({ ...read(next), preferences: true });
      assert.deepEqual(reopened.preferences, []);
      assert.ok(!JSON.stringify(reopened).includes(text));
      assert.ok(!(await f.own(dialogue)).question.includes(text));
    } finally {
      await library.close();
    }
  }
);
pgTest(
  'discipline uses current confirmed versions, isolates accounts and rechecks both grants at replay',
  async (t) => {
    const f = await fixture(t),
      h = f.hosts[0],
      file = join(f.root, 'portfolio-' + h.projectId + '.json');
    const original = demo.rule(),
      v = await f.record(original);
    const input = { action: 'evaluate', plan: await demo.plan() };
    await assert.rejects(f.own(input));
    await save(file, {
      schemaVersion: 'confirmed-portfolio-read@1',
      projectId: h.projectId,
      versions: [await demo.snapshot()],
      expiresAt: demo.clock + 86400000
    });
    const before = await f.own(input);
    assert.equal(before.decision.decisions[0].differencePoints, 1);
    assert.equal(before.decision.decisions[0].version, v);
    const candidates = await Promise.all(
      [2200, 2300].map((limit) => f.review({ ...original, limit }, v))
    );
    const commits = await Promise.allSettled(candidates.map((id) => f.confirm(id)));
    assert.equal(commits.filter((c) => c.status === 'fulfilled').length, 1);
    const current = candidates[commits.findIndex((c) => c.status === 'fulfilled')];
    const after = await f.own(input);
    assert.equal(after.decision.decisions[0].status, 'within');
    const replay = { action: 'replay', report: before.report };
    assert.deepEqual(await f.own(replay), before);
    const off = await f.record({ ...original, active: false }, current);
    assert.deepEqual((await f.own(input)).decision.decisions, []);
    const restore = await f.own({ action: 'rollback', original: v, parent: off });
    await f.own({ action: 'review', version: restore.draft.version });
    await f.confirm(restore.draft.version);
    assert.equal((await f.own(input)).decision.decisions[0].status, 'breach');
    await assert.rejects(f.own({ ...input, plan: { ...input.plan, account: 'synthetic-b' } }));
    await assert.rejects(f.own(replay, 1));
    assert.deepEqual(await f.own({ action: 'interpret', text: 'buy now' }), {
      status: 'not-automatically-verified'
    });
    f.bindings[0].reviewAccounts = [];
    await f.update(0);
    await assert.rejects(f.own(replay));
    await assert.rejects(f.own(read(v)));
    f.bindings[0].reviewAccounts = ['synthetic-a'];
    await f.update(0);
    await rm(file);
    await assert.rejects(f.own(replay));
  }
);

pgTest(
  'draft expiry, stale parents, migration candidates and revoked rules fail closed',
  async (t) => {
    const f = await fixture(t);
    const value = { ...demo.rule(), origin: 'migration', strength: 'preference' };
    const first = await f.review(value);
    assert.deepEqual((await f.own({ action: 'index' })).versions, []);
    f.tick(900000);
    await assert.rejects(f.confirm(first));
    const v = await f.record(value);
    await assert.rejects(f.review({ ...value, strength: 'hard' }, v));
    await assert.rejects(f.review({ ...value, limit: 2100 }, null));
    const draft = await f.review({ ...value, limit: 2100 }, v);
    f.bindings[0].revoked = [v];
    await f.update(0);
    await assert.rejects(f.confirm(draft));
    await assert.rejects(f.own(read(v)));
  }
);

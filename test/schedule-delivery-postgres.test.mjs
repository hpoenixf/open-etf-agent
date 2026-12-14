import test from 'node:test';
import assert from 'node:assert/strict';
import { createActionConfirmations } from '../src/actions/confirmation.mts';
import { ownerScheduleConversation } from '../src/schedule-delivery/conversation-source.mjs';
import { createScheduledDelivery } from '../src/schedule-delivery/service.mjs';
import { createScheduledDeliveryHandler } from '../src/schedule-delivery/http.mjs';
import {
  databaseReady,
  fixture,
  create,
  confirm,
  definition
} from './fixtures/schedule-delivery-harness.mjs';
const pgTest = (name, fn) => test(name, { skip: !databaseReady }, fn);
const change = (service, id, operation, taskId, revision, more = {}) =>
  confirm(service, id, { operation, taskId, expectedRevision: revision, ...more });

pgTest(
  'owner confirms once, six workers contend, report bytes survive reopen, relay acceptance is not delivery',
  async (t) => {
    const f = await fixture(t),
      s = f.service();
    const draft = await s.propose({
      id: 'create-one',
      intent: { operation: 'create', taskId: 'one', definition: definition({ emailEnabled: true }) }
    });
    assert.equal((await s.list()).length, 0);
    const replies = await Promise.all(
      Array.from({ length: 6 }, () =>
        s.decide({ id: draft.id, revision: draft.revision, choice: 'confirm' })
      )
    );
    assert.equal(replies.filter((x) => x.state === 'executed').length, 6);
    assert.equal((await s.list()).length, 1);
    assert.deepEqual(await f.service().inspectDraft(draft.id), replies[0]);
    f.advance(60_000);
    await Promise.all(Array.from({ length: 6 }, () => f.service().tick()));
    assert.equal(f.generated.length, 1);
    assert.equal(f.mail.length, 1);
    const [saved] = (await s.history('one')).occurrences;
    assert.equal(saved.status, 'generated');
    assert.equal(saved.delivery.status, 'relay_accepted');
    assert.equal(saved.delivery.delivered, false);
    assert.equal(saved.report.text, f.mail[0].text);
    assert.equal(saved.report.sha256, f.mail[0].reportSha256);
    const cold = await f.service().occurrence(saved.occurrenceId);
    assert.deepEqual(cold.report, saved.report);
    const event = {
      eventId: 'delivered-1',
      occurrenceId: saved.occurrenceId,
      attemptToken: saved.delivery.attemptToken,
      idempotencyKey: saved.delivery.idempotencyKey,
      reportSha256: saved.report.sha256,
      status: 'delivered',
      receiptId: saved.delivery.receiptId
    };
    await Promise.all(Array.from({ length: 8 }, () => s.receipt(event)));
    assert.equal((await s.occurrence(saved.occurrenceId)).delivery.delivered, true);
    assert.equal(
      (await f.pool.query('SELECT count(*) FROM "' + f.namespace + '".events')).rows[0].count,
      '1'
    );
    await s.tick();
    assert.equal(f.mail.length, 1);
  }
);
pgTest(
  'periodic missed slots remain in the denominator; cold sweep catches only a slot inside grace',
  async (t) => {
    const f = await fixture(t),
      s = f.service();
    await create(s, 'periodic', {
      timing: { kind: 'interval', everyMinutes: 1 },
      maxLatenessMs: 20_000,
      emailEnabled: true
    });
    f.advance(180_000);
    const swept = await f.service().tick();
    assert.deepEqual(
      swept.materialized.items.map((x) => x.status),
      ['missed', 'missed', 'queued']
    );
    assert.equal(f.generated.length, 1);
    assert.equal(f.mail.length, 1);
    const history = await s.history('periodic');
    assert.equal(history.occurrences.length, 3);
    assert.deepEqual(
      history.occurrences.map((x) => x.status),
      ['missed', 'missed', 'generated']
    );
    f.advance(86_400_000);
    const bounded = await s.tick({ limit: 1 });
    assert.equal(bounded.materialized.items.length, 4);
    assert.equal(bounded.materialized.moreDue, true);
    assert.equal(f.generated.length, 1);
  }
);
pgTest(
  'early and late briefings share definitions; pause, resume, reschedule and cancel preserve historical output',
  async (t) => {
    const f = await fixture(t),
      s = f.service();
    await create(s, 'morning', { briefing: 'morning', timing: undefined });
    await create(s, 'evening', { briefing: 'evening', timing: undefined, emailEnabled: true });
    assert.equal((await s.inspect('morning')).definition.timing.localTime, '09:00');
    assert.equal((await s.inspect('evening')).definition.timing.localTime, '20:00');
    await change(s, 'pause', 'pause', 'morning', 1);
    f.advance(3_600_000);
    await s.tick();
    assert.equal(f.generated.length, 0);
    await change(s, 'resume', 'resume', 'morning', 2);
    assert.equal(
      new Date((await s.inspect('morning')).nextDue).toISOString(),
      '2026-12-03T01:00:00.000Z'
    );
    await change(s, 'move', 'reschedule', 'morning', 3, {
      definition: definition({ emailEnabled: false })
    });
    f.advance(60_000);
    await s.tick();
    assert.equal(f.generated.length, 1);
    const original = (await s.history('morning')).occurrences[0].report;
    await change(s, 'cancel', 'cancel', 'morning', 4);
    assert.deepEqual((await s.history('morning')).occurrences[0].report, original);
    assert.equal((await s.history('morning')).revisions.length, 5);
    assert.equal((await s.inspect('morning')).state, 'cancelled');
    await assert.rejects(change(s, 'illegal-resume', 'resume', 'morning', 5), {
      code: 'SCHEDULE_DELIVERY_TASK_CANCELLED'
    });
  }
);
pgTest(
  'stale management cards conflict, expired and cancelled draft decisions never produce a task',
  async (t) => {
    const f = await fixture(t),
      s = f.service();
    await create(s, 'subject');
    const a = await s.propose({
      id: 'a',
      intent: { operation: 'pause', taskId: 'subject', expectedRevision: 1 }
    });
    const b = await s.propose({
      id: 'b',
      intent: { operation: 'cancel', taskId: 'subject', expectedRevision: 1 }
    });
    const results = await Promise.all([
      s.decide({ id: 'a', revision: a.revision, choice: 'confirm' }),
      s.decide({ id: 'b', revision: b.revision, choice: 'confirm' })
    ]);
    assert.deepEqual(results.map((x) => x.state).sort(), ['executed', 'failed']);
    assert.equal(
      results.find((x) => x.state === 'failed').code,
      'SCHEDULE_DELIVERY_STALE_REVISION'
    );
    const exp = await s.propose({
      id: 'exp',
      ttlMs: 5,
      intent: { operation: 'create', taskId: 'expired', definition: definition() }
    });
    f.advance(5);
    assert.equal(
      (await s.decide({ id: 'exp', revision: exp.revision, choice: 'confirm' })).state,
      'expired'
    );
    const cancelled = await s.propose({
      id: 'cancelled',
      intent: { operation: 'create', taskId: 'never', definition: definition() }
    });
    await s.decide({ id: cancelled.id, revision: cancelled.revision, choice: 'cancel' });
    assert.equal(
      (await s.decide({ id: cancelled.id, revision: cancelled.revision, choice: 'confirm' })).state,
      'cancelled'
    );
    assert.equal((await s.list()).length, 1);
  }
);
pgTest(
  'lost action commit acknowledgement adopts the same PostgreSQL receipt without a second mutation',
  async (t) => {
    const f = await fixture(t),
      real = f.store.applyAction;
    let calls = 0;
    const s = f.service({
      store: {
        ...f.store,
        async applyAction(draft) {
          calls++;
          await real(draft);
          throw new Error('simulated lost acknowledgement');
        }
      }
    });
    const { result } = await create(s, 'one');
    assert.equal(result.state, 'executed');
    assert.equal(calls, 1);
    assert.deepEqual((await f.service().inspectDraft('create-one')).result, result.result);
    assert.equal((await f.store.history(f.workspaceId, 'one')).revisions.length, 1);
  }
);
pgTest(
  'cancelling during destination resolution prevents mail and retains generated bytes',
  async (t) => {
    const f = await fixture(t);
    let s;
    s = f.service({
      resolveDestination: async (request) => {
        if (request.stage === 'dispatch') await change(s, 'cancel-before-mail', 'cancel', 'one', 1);
        return f.destination;
      }
    });
    await create(s, 'one', { emailEnabled: true });
    f.advance(60_000);
    await s.tick();
    const [row] = (await s.history('one')).occurrences;
    assert.equal(row.status, 'generated');
    assert.equal(row.cancelRequested, true);
    assert.equal(row.delivery.status, 'cancelled');
    assert.ok(row.report.text.length);
    assert.equal(f.mail.length, 0);
  }
);
pgTest(
  'generation result unknown is not redispatched; a matching native read-only receipt can resolve it',
  async (t) => {
    const f = await fixture(t);
    let calls = 0,
      known = false;
    const generator = {
      async generate(item) {
        calls++;
        await f.generator.generate(item);
        throw new Error('reply disappeared');
      },
      async inspect(item) {
        return known ? f.generator.inspect(item) : { status: 'unknown' };
      }
    };
    const s = f.service({ generator });
    await create(s, 'one', { emailEnabled: true });
    f.advance(60_000);
    await s.tick();
    let [row] = (await s.history('one')).occurrences;
    assert.equal(row.status, 'generation_unknown');
    assert.equal(row.delivery.status, 'blocked');
    await f.service({ generator }).tick();
    assert.equal(calls, 1);
    assert.equal(f.mail.length, 0);
    known = true;
    await f.service({ generator }).tick();
    [row] = (await s.history('one')).occurrences;
    assert.equal(row.status, 'generated');
    assert.equal(f.mail.length, 1);
    assert.equal(calls, 1);
  }
);
pgTest(
  'email timeout stays unknown across sweeps; late trusted receipt resolves it without a resend',
  async (t) => {
    const f = await fixture(t);
    let calls = 0;
    const s = f.service({
      mailTransport: async (payload) => {
        calls++;
        f.mail.push(payload);
        throw new Error('lost response');
      }
    });
    await create(s, 'one', { emailEnabled: true });
    f.advance(60_000);
    await s.tick();
    await s.tick();
    const [row] = (await s.history('one')).occurrences;
    assert.equal(row.delivery.status, 'delivery_unknown');
    assert.equal(calls, 1);
    const event = {
      eventId: 'receipt-1',
      occurrenceId: row.occurrenceId,
      attemptToken: row.delivery.attemptToken,
      idempotencyKey: row.delivery.idempotencyKey,
      reportSha256: row.report.sha256,
      status: 'accepted',
      receiptId: 'fake-accepted'
    };
    await s.receipt(event);
    assert.equal((await s.occurrence(row.occurrenceId)).delivery.delivered, false);
    await s.receipt({ ...event, eventId: 'receipt-2', status: 'delivered' });
    await assert.rejects(s.receipt({ ...event, eventId: 'receipt-3', status: 'failed' }), {
      code: 'SCHEDULE_DELIVERY_RECEIPT_CONFLICT'
    });
    await assert.rejects(s.receipt({ ...event, eventId: 'receipt-1', status: 'unknown' }), {
      code: 'SCHEDULE_DELIVERY_RECEIPT_CONFLICT'
    });
    await assert.rejects(
      s.receipt({ ...event, eventId: 'receipt-4', reportSha256: '0'.repeat(64) }),
      { code: 'SCHEDULE_DELIVERY_RECEIPT_BINDING' }
    );
    await s.tick();
    assert.equal(calls, 1);
  }
);
pgTest(
  'a delayed transport return cannot downgrade an already authenticated delivery event',
  async (t) => {
    const f = await fixture(t);
    let s;
    s = f.service({
      mailTransport: async (payload) => {
        await s.receipt({
          eventId: 'fast-webhook',
          occurrenceId: payload.occurrenceId,
          attemptToken: payload.attemptToken,
          idempotencyKey: payload.idempotencyKey,
          reportSha256: payload.reportSha256,
          status: 'delivered',
          receiptId: 'fast-receipt'
        });
        return { status: 'unknown' };
      }
    });
    await create(s, 'one', { emailEnabled: true });
    f.advance(60_000);
    await s.tick();
    assert.equal((await s.history('one')).occurrences[0].delivery.delivered, true);
  }
);
pgTest(
  'destination consent revision changes fail before dispatch; generation failure is distinct from unknown',
  async (t) => {
    const f = await fixture(t),
      s = f.service();
    await create(s, 'old-consent', { emailEnabled: true });
    f.destination.revision = 'verified-v2';
    f.advance(60_000);
    await s.tick();
    const [row] = (await s.history('old-consent')).occurrences;
    assert.equal(row.delivery.status, 'failed');
    assert.equal(row.delivery.dispatched, false);
    assert.equal(f.mail.length, 0);
    const failures = f.service({
      generator: {
        generate: async () => ({ status: 'failed', definite: true, code: 'SOURCE_UNAVAILABLE' })
      }
    });
    await create(failures, 'failed');
    f.advance(60_000);
    await failures.tick();
    assert.equal((await failures.history('failed')).occurrences[0].status, 'generation_failed');
  }
);
pgTest(
  'owner/guest and workspace boundaries hold through HTTP; decision bodies cannot select operations',
  async (t) => {
    const f = await fixture(t),
      s = f.service(),
      origin = 'https://synthetic.example.invalid';
    const handler = (role) =>
      createScheduledDeliveryHandler({
        trustedOrigin: origin,
        resolveSession: async () => ({ ...f.session, role }),
        resolveService: async () => s
      });
    const request = (path, body, headers = {}) =>
      new Request(origin + '/api/scheduled-delivery' + path, {
        method: body ? 'POST' : 'GET',
        headers: { origin, 'content-type': 'application/json', ...headers },
        ...(body ? { body: JSON.stringify(body) } : {})
      });
    const intent = {
      id: 'http',
      intent: { operation: 'create', taskId: 'http', definition: definition() }
    };
    assert.equal((await handler('guest')(request('/draft', intent))).status, 404);
    assert.equal(
      (
        await handler('owner')(
          request('/draft', intent, { origin: 'https://foreign.example.invalid' })
        )
      ).status,
      403
    );
    const drafted = await handler('owner')(request('/draft', intent));
    assert.equal(drafted.status, 200);
    const draft = await drafted.json();
    assert.equal(
      (
        await handler('owner')(
          request('/decision', {
            id: draft.id,
            revision: draft.revision,
            choice: 'confirm',
            definition: { question: 'injected' }
          })
        )
      ).status,
      400
    );
    assert.equal(
      (
        await handler('owner')(
          request('/decision', { id: draft.id, revision: draft.revision, choice: 'confirm' })
        )
      ).status,
      200
    );
    assert.equal((await handler('owner')(request('/receipt'))).status, 404);
    const other = f.service({ session: { role: 'owner', workspaceId: 'different-owner' } });
    await assert.rejects(other.inspect('http'), { code: 'SCHEDULE_DELIVERY_NOT_FOUND' });
    assert.equal((await other.list()).length, 0);
    assert.throws(
      () =>
        createScheduledDelivery({
          ...f.defaults,
          session: { role: 'guest', workspaceId: f.workspaceId }
        }),
      { code: 'SCHEDULE_DELIVERY_NOT_FOUND' }
    );
  }
);

pgTest(
  'a due slot without provable native preparation is recorded and never re-dated or dispatched',
  async (t) => {
    const f = await fixture(t);
    let preparations = 0,
      generations = 0;
    const generator = {
      async prepare() {
        preparations++;
        throw new Error('lost prepare acknowledgement');
      },
      async inspectPreparation() {
        return { status: 'unknown' };
      },
      async generate() {
        generations++;
        assert.fail('Unprepared slot dispatched');
      }
    };
    const s = f.service({ generator });
    await create(s, 'unprepared', { emailEnabled: true });
    assert.equal((await s.history('unprepared')).occurrences[0].preparation.status, 'unknown');
    f.advance(60_000);
    await f.service({ generator }).tick();
    const [occurrence] = (await s.history('unprepared')).occurrences;
    assert.equal(occurrence.status, 'generation_failed');
    assert.equal(occurrence.generationCode, 'NATIVE_SCHEDULE_NOT_PREPARED');
    assert.equal(occurrence.preparation.status, 'unknown');
    assert.equal(preparations, 1);
    assert.equal(generations, 0);
    assert.equal(f.mail.length, 0);
    await s.tick();
    assert.equal((await s.history('unprepared')).occurrences.length, 1);
  }
);

pgTest(
  'bounded native sweeps prepare all 17 same-time recurring schedules for the next occurrence',
  async (t) => {
    const f = await fixture(t),
      prepared = [];
    const generator = {
      ...f.generator,
      async prepare(item) {
        prepared.push(item.occurrenceId);
        return {
          status: 'prepared',
          receipt: { runId: item.runId, scheduledAt: new Date(item.due).toISOString() }
        };
      }
    };
    const s = f.service({ generator });
    const tasks = Array.from({ length: 17 }, (_, i) => 'crowded-' + String(i).padStart(2, '0'));
    for (const taskId of tasks) {
      const { result } = await create(s, taskId, {
        timing: { kind: 'interval', everyMinutes: 1 },
        maxLatenessMs: 20_000
      });
      assert.equal(result.state, 'executed');
      assert.equal(result.nativePreparation[0].status, 'prepared');
    }
    f.advance(60_000);
    const first = await s.tick();
    assert.equal(first.preparations.length, 16);
    assert.equal(
      (await s.prepare()).length,
      1,
      'another early sweep must reach the seventeenth task'
    );
    assert.equal((await s.prepare()).length, 0);
    await s.tick();
    assert.equal(f.generated.length, 17);
    assert.equal(new Set(prepared).size, 34);
    assert.equal(prepared.length, 34);
    f.advance(60_000);
    await s.tick();
    await s.tick();
    assert.equal(f.generated.length, 34);
    for (const taskId of tasks) {
      const runs = (await s.history(taskId)).occurrences.filter((x) => x.due <= f.clock());
      assert.deepEqual(
        runs.map((x) => x.status),
        ['generated', 'generated']
      );
    }
    assert.equal(f.mail.length, 0);
  }
);

pgTest('scheduled report retains a verified Owner Conversation source on cold read', async (t) => {
  const f = await fixture(t),
    s = f.service();
  await create(s, 'owner-conversation');
  f.advance(60_000);
  await f.store.materialize(s.workspaceId);
  const claimed = await f.store.claimGeneration(s.workspaceId);
  assert.ok(claimed);
  const { createHash } = await import('node:crypto');
  const text = 'Synthetic original research.',
    intentSha256 = 'f'.repeat(64);
  const sha256 = createHash('sha256').update(text).digest('hex');
  const source = {
    schemaVersion: 'schedule-owner-conversation-source@1',
    ...ownerScheduleConversation(s.workspaceId, claimed.occurrenceId),
    intentSha256,
    kind: 'published-answer',
    revisionId: null
  };
  const report = {
    runId: claimed.runId,
    text,
    sha256,
    revisionId: 'conversation-answer-' + intentSha256,
    source
  };
  const settle = (outcome) =>
    f.store.settleGeneration(s.workspaceId, claimed.occurrenceId, claimed.claimToken, outcome);
  await assert.rejects(
    settle({
      status: 'generated',
      report: { ...report, source: { ...source, runId: claimed.runId } }
    }),
    { code: 'SCHEDULE_DELIVERY_REPORT_INVALID' }
  );
  await settle({ status: 'generated', report });
  assert.deepEqual((await f.service().occurrence(claimed.occurrenceId)).report, report);
  assert.deepEqual((await settle({ status: 'generated', report })).report, report);
});

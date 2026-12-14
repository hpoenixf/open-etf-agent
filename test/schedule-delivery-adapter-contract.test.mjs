import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduledDeliveryHandler } from '../src/schedule-delivery/http.mjs';
import { createNativeScheduledGenerator } from '../src/schedule-delivery/native.mjs';

test('HTTP adapter reads owner scope before handing the draft to the service', async () => {
  const origin = 'https://schedule.example.invalid';
  const observed = [];
  const host = createScheduledDeliveryHandler({
    trustedOrigin: origin,
    resolveSession: () => ({ role: 'owner', workspaceId: 'owner-fixture' }),
    resolveService(scope) {
      assert.equal(scope.workspaceId, 'owner-fixture');
      return {
        workspaceId: 'owner-fixture',
        async propose(input) {
          observed.push(input);
          return { state: 'proposed', id: input.id };
        }
      };
    }
  });
  const draft = { id: 'fixture-draft', intent: { operation: 'pause', taskId: 'fixture-task' } };
  const request = (requestOrigin) =>
    new Request(origin + '/api/scheduled-delivery/draft', {
      method: 'POST',
      headers: { origin: requestOrigin, 'content-type': 'application/json' },
      body: JSON.stringify(draft)
    });
  assert.equal((await host(request('https://other.example.invalid'))).status, 403);
  assert.deepEqual(observed, []);
  const reply = await host(request(origin));
  assert.equal(reply.status, 200);
  assert.deepEqual(await reply.json(), { state: 'proposed', id: 'fixture-draft' });
  assert.deepEqual(observed, [draft]);
});

test('native adapter does not approve or re-date an unavailable Project binding', async () => {
  const probes = [];
  const generator = createNativeScheduledGenerator({
    project: {
      workspaceId: 'owner-fixture',
      projectDir: '/synthetic-project-not-read',
      projectId: '00000000-0000-4000-8000-000000000000'
    },
    resolveProject(selection) {
      probes.push(selection);
      return null;
    }
  });
  const original = {
    workspaceId: 'owner-fixture',
    taskId: 'synthetic-task',
    occurrenceId: 'synthetic-occurrence',
    runId: 'synthetic-run',
    revision: 4,
    due: Date.parse('2030-06-01T10:00:00.000Z'),
    definition: { question: 'synthetic question', timeZone: 'UTC', maxLatenessMs: 1000 }
  };
  assert.deepEqual(await generator.prepare(original), {
    status: 'failed',
    definite: true,
    code: 'SCHEDULE_PROJECT_UNAVAILABLE'
  });
  assert.equal(probes.length, 1);
  assert.equal(probes[0].schedule.definitionRevision, 4);
  assert.equal(probes[0].schedule.scheduledInstant, '2030-06-01T10:00:00.000Z');
  assert.equal(probes[0].question, original.definition.question);
});

test('service retains the original generation and records an unconfirmed transport as unknown', async () => {
  const { createScheduledDelivery } = await import('../src/schedule-delivery/service.mjs');
  const { hash } = await import('../src/schedule-delivery/model.mjs');
  const report = {
    runId: 'fixture-run',
    revisionId: 'fixture-revision',
    text: 'Original synthetic report',
    sha256: hash('Original synthetic report')
  };
  const due = Date.parse('2030-06-01T10:00:00.000Z');
  const original = {
    occurrenceId: 'fixture-occurrence',
    taskId: 'fixture-task',
    revision: 1,
    due,
    runId: report.runId,
    definition: { title: 'Fixture', question: 'Fixture', timeZone: 'UTC', maxLatenessMs: 1000 },
    claimToken: 'fixture-generation-lease',
    cancelRequested: false
  };
  const attempt = 'fixture-transport-lease';
  const key = hash({ reportSha256: report.sha256, due });
  let queued = true,
    reported,
    mailUnknown = false,
    transportCalls = 0;
  const service = createScheduledDelivery({
    directory: process.cwd(),
    session: { role: 'owner', workspaceId: 'fixture-owner' },
    conversationId: 'fixture-thread',
    clock: () => due,
    store: {
      recover: async () => [],
      materialize: async () => ({ items: [], moreDue: false }),
      claimGeneration: async () => {
        if (!queued) return null;
        queued = false;
        return original;
      },
      occurrence: async () => original,
      settleGeneration: async (workspace, id, token, outcome) => {
        assert.equal(workspace, 'fixture-owner');
        assert.equal(id, original.occurrenceId);
        assert.equal(token, original.claimToken);
        assert.deepEqual(outcome, { status: 'generated', report });
        reported = { ...original, report, status: 'generated' };
        return reported;
      },
      pendingMail: async () => (reported && !mailUnknown ? [reported] : []),
      claimMail: async (workspace, id, destination) => {
        assert.equal(workspace, 'fixture-owner');
        assert.equal(id, original.occurrenceId);
        assert.equal(destination.address, 'owner@example.invalid');
        return { ...reported, delivery: { idempotencyKey: key, attemptToken: attempt } };
      },
      settleMail: async (workspace, id, token, outcome) => {
        assert.equal(workspace, 'fixture-owner');
        assert.equal(id, original.occurrenceId);
        assert.equal(token, attempt);
        assert.deepEqual(outcome, { status: 'unknown' });
        mailUnknown = true;
        return {
          ...reported,
          delivery: { status: 'delivery_unknown', delivered: false }
        };
      }
    },
    generator: {
      async generate(input) {
        assert.equal(input.runId, original.runId);
        assert.equal(input.schedule.scheduledInstant, '2030-06-01T10:00:00.000Z');
        return { status: 'generated', report };
      }
    },
    resolveDestination: () => ({
      address: 'owner@example.invalid',
      enabled: true,
      verified: true,
      recipientRef: 'fixture-dest',
      revision: 'fixture-revision'
    }),
    async mailTransport(payload) {
      transportCalls++;
      assert.equal(payload.idempotencyKey, key);
      assert.equal(payload.reportSha256, report.sha256);
      // Relay status without receipt is not sufficient to claim acceptance.
      return { status: 'accepted' };
    }
  });
  const first = await service.tick();
  assert.deepEqual(first.deliveries, [
    { occurrenceId: original.occurrenceId, status: 'delivery_unknown', delivered: false }
  ]);
  assert.deepEqual((await service.tick()).deliveries, []);
  assert.equal(transportCalls, 1);
});

test('service refuses a corrupt generation claim before invoking the generator', async () => {
  const { createScheduledDelivery } = await import('../src/schedule-delivery/service.mjs');
  let calls = 0;
  const service = createScheduledDelivery({
    directory: process.cwd(),
    session: { role: 'owner', workspaceId: 'fixture-owner' },
    conversationId: 'fixture-thread',
    store: {
      recover: async () => [],
      materialize: async () => ({ items: [], moreDue: false }),
      claimGeneration: async () => ({ occurrenceId: 'fixture-occurrence', claimToken: null })
    },
    generator: {
      async generate() {
        calls++;
        return { status: 'unknown' };
      }
    }
  });
  await assert.rejects(service.tick(), { code: 'SCHEDULE_DELIVERY_CLAIM_CONFLICT' });
  assert.equal(calls, 0);
});

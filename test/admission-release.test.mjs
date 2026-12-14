import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createSharedAdmission } from '../src/admission/owner.mts';
import { openSession } from '../src/session/owner.mts';
import { submitRun, run } from '../src/composition/runtime.mts';
const bindings = {
  gateway: {
    mode: 'fixture',
    provider: 'local',
    protocol: 'fixture@1',
    model: 'synthetic',
    version: '1'
  },
  plugins: [],
  adapters: []
};
// Release tests need a dispatched unknown result, not an incidental 100 ms queue expiry.
async function fixture(t) {
  const directory = await mkdtemp(join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'release-'));
  const session = await openSession({ directory: join(directory, 'session') });
  const admission = await createSharedAdmission({
    directory: join(directory, 'capacity'),
    routeId: 'test-route',
    queueTimeoutMs: 5000,
    pollMs: 5
  });
  t.after(async () => {
    admission.close();
    session.close();
    await rm(directory, { recursive: true, force: true });
  });
  return { directory, session, admission };
}
async function execute(f, runId, throws = true) {
  const gateway = f.admission.wrap(
    {
      mode: 'fixture',
      async next() {
        if (throws) throw new Error('Synthetic lost response');
        return { kind: 'final', text: 'Synthetic done.', usage: null };
      }
    },
    { session: f.session, runId }
  );
  const options = {
    question: 'Synthetic task',
    gateway,
    bindings,
    outputRoot: join(f.directory, 'outputs'),
    requireReport: false,
    durable: { store: f.session, runId, grantId: runId, bindings },
    limits: { maxRounds: 2, maxTools: 2, timeoutMs: 5000 },
    rootLimits: { model: 2, tool: 2 }
  };
  await submitRun(options);
  return run(options);
}
function request(snapshot) {
  const ticket = snapshot.requests[0];
  assert.equal(
    ticket.state,
    'unknown',
    'release fixture must reach the original unknown result before testing release'
  );
  return {
    operationId: 'manual-one',
    identity: {
      routeId: snapshot.routeId,
      ...Object.fromEntries(
        [
          'ticketId',
          'reservationId',
          'rootId',
          'runId',
          'modelOrdinal',
          'inputHash',
          'owner',
          'fence'
        ].map((k) => [k, ticket[k]])
      )
    },
    expectedTicketSha256: ticket.ticketSha256,
    reason: 'Operator authorizes only local capacity release after local owner stop.',
    acknowledgements: { preserveUnknown: true, noReplay: true, noRefund: true }
  };
}
test('manual local release leaves original unknown/debit, is idempotent, and permits only a new reservation', async (t) => {
  const f = await fixture(t);
  const failed = await execute(f, 'first');
  assert.equal(failed.status, 'failed');
  const before = f.session.inspect('first'),
    snapshot = f.admission.snapshot(),
    r = request(snapshot);
  assert.equal(snapshot.requests[0].state, 'unknown');
  const release = f.admission.releaseUnknown({ ...r, session: f.session });
  assert.equal(release.policy, 'manual-local-release');
  assert.deepEqual(f.admission.releaseUnknown({ ...r, session: f.session }), release);
  assert.throws(() =>
    f.admission.releaseUnknown({ ...r, operationId: 'other', session: f.session })
  );
  assert.equal(f.admission.inspect(r.identity.ticketId).state, 'unknown');
  assert.deepEqual(f.session.inspect('first'), before);
  const completed = await execute(f, 'second', false);
  assert.equal(completed.status, 'completed');
  assert.equal(f.session.inspect('first').rootUsage.model, 1);
});
test('plain JSON cannot attest terminal Session; wrong identity/hash/acknowledgement refuse', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  assert.throws(
    () =>
      f.admission.releaseUnknown({ ...r, session: { inspect: () => f.session.inspect('first') } }),
    (e) => e.code === 'ADMISSION_SESSION_AUTHORITY_REQUIRED'
  );
  assert.throws(
    () =>
      f.admission.releaseUnknown({
        ...r,
        expectedTicketSha256: '0'.repeat(64),
        session: f.session
      }),
    (e) => e.code === 'ADMISSION_RELEASE_CAS'
  );
  assert.throws(
    () =>
      f.admission.releaseUnknown({
        ...r,
        identity: { ...r.identity, routeId: 'other' },
        session: f.session
      }),
    (e) => e.code === 'ADMISSION_RELEASE_CAS'
  );
  assert.throws(
    () =>
      f.admission.releaseUnknown({
        ...r,
        acknowledgements: { ...r.acknowledgements, noRefund: false },
        session: f.session
      }),
    (e) => e.code === 'ADMISSION_RELEASE_CONFIRMATION_REQUIRED'
  );
});

test('original Project CLI releases only its exact terminal ticket and displays retained unknown', async (t) => {
  const project = await import('../src/research-project/project.mts'),
    { importProjectSources } = await import('../src/research-project/sources.mts'),
    { runResearchCli } = await import('../src/research-project/cli.mts'),
    { writeFile, readFile } = await import('node:fs/promises');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'project-release-')
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await project.createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const source = join(directory, 'source.md');
  await writeFile(source, 'SYNTHETIC source.');
  const bundle = await importProjectSources({ projectDir: directory, files: [source] });
  await project.submitResearchTask({
    projectDir: directory,
    runId: 'root',
    question: 'Read source.',
    sourceManifestSha256: bundle.manifestSha256
  });
  await project.workResearchTask({
    projectDir: directory,
    runId: 'root',
    gateway: {
      mode: 'fixture',
      async next() {
        throw new Error('Synthetic missing response');
      }
    }
  });
  const before = await project.inspectResearchTask({ projectDir: directory, runId: 'root' }),
    capacity = await project.inspectResearchCapacity({ projectDir: directory, runId: 'root' }),
    intent = request({ routeId: capacity.groupId, requests: capacity.requests });
  delete intent.acknowledgements;
  const file = join(directory, 'release.json');
  await writeFile(file, JSON.stringify(intent));
  let stdout = '',
    stderr = '';
  const args = [
    'capacity',
    'release-unknown',
    '--project',
    directory,
    '--run',
    'root',
    '--release',
    file,
    '--preserve-unknown',
    '--no-replay',
    '--no-refund'
  ];
  assert.equal(
    await runResearchCli(args, {
      stdout: { write: (v) => (stdout += v) },
      stderr: { write: (v) => (stderr += v) }
    }),
    0,
    stderr
  );
  assert.equal(JSON.parse(stdout).policy, 'manual-local-release');
  const after = await project.inspectResearchCapacity({ projectDir: directory, runId: 'root' });
  assert.equal(after.requests[0].state, 'unknown');
  assert.equal(after.requests[0].localRelease.billingOutcome, 'unknown');
  assert.deepEqual(
    (await project.inspectResearchTask({ projectDir: directory, runId: 'root' })).run,
    before.run
  );
});

test('read-only owner cannot release; original rows remain visible to pre-release SQL and reopen', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  const reader = await createSharedAdmission({
    directory: join(f.directory, 'capacity'),
    routeId: 'test-route',
    readOnly: true,
    queueTimeoutMs: 100
  });
  try {
    assert.throws(
      () => reader.releaseUnknown({ ...r, session: f.session }),
      (e) => e.code === 'ADMISSION_READ_ONLY'
    );
  } finally {
    reader.close();
  }
  f.admission.releaseUnknown({ ...r, session: f.session });
  const reopened = await createSharedAdmission({
    directory: join(f.directory, 'capacity'),
    routeId: 'test-route',
    existingOnly: true
  });
  try {
    assert.equal(reopened.snapshot().occupied, 0);
    assert.equal(reopened.inspect(r.identity.ticketId).ticketSha256, r.expectedTicketSha256);
    assert.deepEqual(
      reopened.releaseUnknown({ ...r, session: f.session }),
      f.admission.inspect(r.identity.ticketId).localRelease
    );
  } finally {
    reopened.close();
  }
  const db = new DatabaseSync(join(f.directory, 'capacity', 'admission.sqlite'), {
    readOnly: true
  });
  try {
    assert.equal(
      db
        .prepare(
          "SELECT count(*) n FROM requests WHERE state IN ('admitted','dispatched','unknown')"
        )
        .get().n,
      1
    );
  } finally {
    db.close();
  }
});

test('failed Root with original active Child refuses release until all Runs are terminal', async (t) => {
  const f = await fixture(t);
  const runId = 'parent';
  const gateway = f.admission.wrap(
    {
      mode: 'fixture',
      async next() {
        throw new Error('Synthetic loss');
      }
    },
    { session: f.session, runId }
  );
  const options = {
    question: 'Synthetic parent',
    gateway,
    requireReport: false,
    outputRoot: join(f.directory, 'outputs'),
    durable: {
      store: f.session,
      runId,
      grantId: runId,
      bindings,
      rootLimits: { model: 3, tool: 3 },
      onCheckpoint({ phase }) {
        if (phase !== 'model-reserved') return;
        const p = f.session.inspect(runId);
        f.session.create({
          runId: 'active-child',
          rootId: runId,
          parentRunId: runId,
          parentClaim: { owner: p.owner, fence: p.fence },
          directory: f.directory,
          definition: { ...p.definition, config: { ...p.definition.config, taskId: 'idle-child' } },
          snapshot: { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' }
        });
      }
    }
  };
  await submitRun(options);
  const result = await run(options);
  assert.equal(result.status, 'failed');
  assert.equal(f.session.inspect('active-child').status, 'active');
  assert.throws(
    () => f.admission.releaseUnknown({ ...request(f.admission.snapshot()), session: f.session }),
    (e) => e.code === 'ADMISSION_RUN_NOT_TERMINAL'
  );
  assert.equal(f.admission.snapshot().occupied, 1);
  const ticket = f.admission.snapshot().requests[0];
  t.mock.timers.enable({ apis: ['Date'], now: ticket.createdAt + 7200001 });
  const maintenance = f.admission.maintainUnknown({ session: f.session, rootId: runId });
  assert.equal(maintenance.items[0].state, 'blocked');
  assert.equal(maintenance.items[0].code, 'ADMISSION_RUN_NOT_TERMINAL');
  assert.equal(f.admission.snapshot().occupied, 1);
});

test('every full original ticket identity field is compared, with no partial release', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  for (const key of Object.keys(r.identity)) {
    const value = r.identity[key];
    assert.throws(
      () =>
        f.admission.releaseUnknown({
          ...r,
          identity: { ...r.identity, [key]: typeof value === 'number' ? value + 1 : value + 'x' },
          session: f.session
        }),
      (e) => ['ADMISSION_RELEASE_CAS', 'ADMISSION_TICKET_MISSING'].includes(e.code)
    );
  }
  assert.equal(f.admission.snapshot().occupied, 1);
  assert.equal(f.admission.inspect(r.identity.ticketId).localRelease, undefined);
});

async function releaseProcessPair(f, intents, { maintenanceNow } = {}) {
  const { spawn } = await import('node:child_process');
  const { pathToFileURL } = await import('node:url');
  const admissionUrl = pathToFileURL(join(process.cwd(), 'src/admission/owner.mts')).href,
    sessionUrl = pathToFileURL(join(process.cwd(), 'src/session/owner.mts')).href;
  const children = intents.map((intent) =>
    spawn(
      process.execPath,
      [
        '--input-type=module',
        '--eval',
        `import {createSharedAdmission} from ${JSON.stringify(admissionUrl)};import {openSession} from ${JSON.stringify(sessionUrl)};const session=await openSession({directory:${JSON.stringify(join(f.directory, 'session'))}}),admission=await createSharedAdmission({directory:${JSON.stringify(join(f.directory, 'capacity'))},routeId:'test-route',existingOnly:true});process.send({ready:true,pid:process.pid});process.once('message',()=>{try{${maintenanceNow === undefined ? 'process.send({event:admission.releaseUnknown({...' + JSON.stringify(intent) + ',session})});' : 'Date.now=()=>' + maintenanceNow + ';process.send({maintenance:admission.maintainUnknown({session,rootId:' + JSON.stringify(intent.identity.rootId) + '})});'}}catch(e){process.send({error:e.code});}finally{admission.close();session.close();process.disconnect();}});`
      ],
      { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] }
    )
  );
  const ready = [],
    results = [];
  for (const child of children) {
    let error = '';
    child.stderr.on('data', (b) => (error += b));
    ready.push(
      new Promise((resolve) =>
        child.on('message', (m) => {
          if (m.ready) resolve(m.pid);
        })
      )
    );
    results.push(
      new Promise((resolve, reject) => {
        let result;
        child.on('message', (m) => {
          if (!m.ready) result = m;
        });
        child.on('error', reject);
        child.on('exit', (code) =>
          code === 0 && result
            ? resolve(result)
            : reject(new Error('Child exit ' + code + ' ' + error))
        );
      })
    );
  }
  const pids = await Promise.all(ready);
  assert.equal(new Set(pids).size, 2);
  assert.ok(pids.every((p) => p !== process.pid));
  children.forEach((c) => c.send('release'));
  return Promise.all(results);
}

test('two processes replay one operation after lost ACK without another event', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  const outcomes = await releaseProcessPair(f, [r, r]);
  assert.ok(
    outcomes.every((x) => x.event),
    JSON.stringify(outcomes)
  );
  assert.deepEqual(outcomes[0].event, outcomes[1].event);
  assert.equal(f.admission.snapshot().occupied, 0);
  assert.equal(f.admission.inspect(r.identity.ticketId).state, 'unknown');
});
test('two processes with distinct operations cannot both release one original ticket', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  const outcomes = await releaseProcessPair(f, [r, { ...r, operationId: 'second-intent' }]);
  assert.equal(outcomes.filter((x) => x.event).length, 1);
  assert.equal(outcomes.filter((x) => x.error === 'ADMISSION_RELEASE_CONFLICT').length, 1);
  assert.equal(f.admission.snapshot().occupied, 0);
});
test('queued new reservation starts only after local release; late response cannot settle old unknown', async (t) => {
  const f = await fixture(t);
  let late;
  const runId = 'first';
  const gateway = f.admission.wrap(
    {
      mode: 'fixture',
      next() {
        return new Promise((resolve, reject) => {
          late = resolve;
          reject(new Error('Synthetic missing response'));
        });
      }
    },
    { session: f.session, runId }
  );
  const options = {
    question: 'Synthetic',
    gateway,
    outputRoot: join(f.directory, 'outputs'),
    requireReport: false,
    durable: { store: f.session, runId, grantId: runId, bindings }
  };
  await submitRun(options);
  await run(options);
  const r = request(f.admission.snapshot());
  let dispatched = false;
  const runId2 = 'waiting',
    waiting = f.admission.wrap(
      {
        mode: 'fixture',
        async next() {
          dispatched = true;
          return { kind: 'final', text: 'Only new reservation.', usage: null };
        }
      },
      { session: f.session, runId: runId2 }
    );
  const next = {
    ...options,
    gateway: waiting,
    durable: { store: f.session, runId: runId2, grantId: runId2, bindings }
  };
  await submitRun(next);
  const pending = run(next);
  for (
    let i = 0;
    i < 100 &&
    !f.admission.snapshot().requests.some((t) => t.runId === runId2 && t.state === 'queued');
    i++
  )
    await new Promise((resolve) => setTimeout(resolve, 1));
  assert.equal(dispatched, false);
  assert.ok(
    f.admission.snapshot().requests.some((t) => t.runId === runId2 && t.state === 'queued')
  );
  f.admission.releaseUnknown({ ...r, session: f.session });
  late({ kind: 'final', text: 'Late original body.', usage: null });
  const result = await pending;
  assert.equal(result.status, 'completed');
  assert.equal(dispatched, true);
  assert.equal(f.admission.inspect(r.identity.ticketId).state, 'unknown');
  assert.equal(f.session.inspect('first').snapshot.gatewayOutcome, 'unknown');
});

test('corrupt release appendix cannot free capacity or expose an accepted projection', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  f.admission.releaseUnknown({ ...r, session: f.session });
  const db = new DatabaseSync(join(f.directory, 'capacity', 'admission.sqlite'));
  try {
    db.prepare('UPDATE local_releases SET event=?').run('{}');
  } finally {
    db.close();
  }
  assert.throws(() => f.admission.snapshot());
  assert.throws(() => f.admission.inspect(r.identity.ticketId));
});

test('release appendix wrong identity, intent or original digest blocks acquire before dispatch', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t);
  await execute(f, 'first');
  const r = request(f.admission.snapshot());
  f.admission.releaseUnknown({ ...r, session: f.session });
  const db = new DatabaseSync(join(f.directory, 'capacity', 'admission.sqlite'));
  const original = db.prepare('SELECT * FROM local_releases').get();
  t.after(() => db.close());
  const variants = [
    { ...original, event: '{}' },
    { ...original, intent_hash: '0'.repeat(64) },
    {
      ...original,
      event: JSON.stringify({
        ...JSON.parse(original.event),
        identity: { ...r.identity, owner: 'foreign' }
      })
    },
    {
      ...original,
      event: JSON.stringify({ ...JSON.parse(original.event), expectedTicketSha256: '0'.repeat(64) })
    }
  ];
  for (const [i, v] of variants.entries()) {
    db.prepare('UPDATE local_releases SET event=?,intent_hash=?').run(v.event, v.intent_hash);
    assert.throws(
      () => f.admission.inspect(r.identity.ticketId),
      (e) => e.code === 'ADMISSION_RELEASE_CORRUPT'
    );
    let calls = 0;
    const runId = 'blocked-' + i,
      gateway = f.admission.wrap(
        {
          mode: 'fixture',
          async next() {
            calls++;
            return { kind: 'final', text: 'Must not dispatch.', usage: null };
          }
        },
        { session: f.session, runId }
      );
    const options = {
      question: 'Synthetic blocked',
      gateway,
      requireReport: false,
      outputRoot: join(f.directory, 'outputs'),
      durable: { store: f.session, runId, grantId: runId, bindings }
    };
    await submitRun(options);
    assert.equal((await run(options)).status, 'failed');
    assert.equal(calls, 0);
  }
  db.prepare('UPDATE local_releases SET event=?,intent_hash=?').run(
    original.event,
    original.intent_hash
  );
});

test('two-hour terminal maintenance uses immutable enqueue time and strict greater-than boundary', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const original = f.admission.snapshot().requests[0],
    before = f.session.inspect('first');
  t.mock.timers.enable({ apis: ['Date'], now: original.createdAt + 7199999 });
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first' }).items[0].state,
    'not-due'
  );
  t.mock.timers.setTime(original.createdAt + 7200000);
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first' }).items[0].state,
    'not-due'
  );
  t.mock.timers.setTime(original.createdAt + 7200001);
  const result = f.admission.maintainUnknown({ session: f.session, rootId: 'first' });
  assert.equal(result.items[0].state, 'released');
  assert.equal(result.items[0].event.policy, 'two-hour-local-release@1');
  assert.equal(result.items[0].event.expiry.createdAt, original.createdAt);
  assert.equal(result.items[0].event.expiry.observedAt, original.createdAt + 7200001);
  assert.equal(f.admission.snapshot().occupied, 0);
  assert.equal(f.admission.inspect(original.ticketId).state, 'unknown');
  assert.deepEqual(f.session.inspect('first'), before);
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first' }).items[0].state,
    'already-released'
  );
});

test('maintenance preserves manual events and rejects clock rollback', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const ticket = f.admission.snapshot().requests[0];
  t.mock.timers.enable({ apis: ['Date'], now: ticket.createdAt - 1 });
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first' }).items[0].code,
    'ADMISSION_POLICY_CLOCK_INVALID'
  );
  t.mock.timers.setTime(ticket.createdAt + 1);
  const event = f.admission.releaseUnknown({
    ...request(f.admission.snapshot()),
    session: f.session
  });
  t.mock.timers.setTime(ticket.createdAt + 7200001);
  const result = f.admission.maintainUnknown({ session: f.session, rootId: 'first' });
  assert.deepEqual(result.items[0].event, event);
  assert.equal(result.items[0].event.policy, 'manual-local-release');
});

test('Project maintenance CLI applies standing policy on next invocation, not a scheduled daemon', async (t) => {
  const project = await import('../src/research-project/project.mts'),
    { importProjectSources } = await import('../src/research-project/sources.mts'),
    { runResearchCli } = await import('../src/research-project/cli.mts'),
    { writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'expiry-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await project.createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const source = join(directory, 'source.md');
  await writeFile(source, 'SYNTHETIC source.');
  const bundle = await importProjectSources({ projectDir: directory, files: [source] });
  await project.submitResearchTask({
    projectDir: directory,
    runId: 'root',
    question: 'Read.',
    sourceManifestSha256: bundle.manifestSha256
  });
  await project.workResearchTask({
    projectDir: directory,
    runId: 'root',
    gateway: {
      mode: 'fixture',
      async next() {
        throw new Error('Synthetic loss');
      }
    }
  });
  const before = await project.inspectResearchTask({ projectDir: directory, runId: 'root' }),
    ticket = (await project.inspectResearchCapacity({ projectDir: directory, runId: 'root' }))
      .requests[0];
  t.mock.timers.enable({ apis: ['Date'], now: ticket.createdAt + 7200123 });
  let stdout = '',
    stderr = '';
  const code = await runResearchCli(
    ['capacity', 'maintain', '--project', directory, '--run', 'root'],
    { stdout: { write: (v) => (stdout += v) }, stderr: { write: (v) => (stderr += v) } }
  );
  assert.equal(code, 0, stderr);
  const result = JSON.parse(stdout);
  assert.equal(result.items[0].event.policy, 'two-hour-local-release@1');
  assert.equal(result.items[0].event.expiry.observedAt, ticket.createdAt + 7200123);
  assert.deepEqual(
    (await project.inspectResearchTask({ projectDir: directory, runId: 'root' })).run,
    before.run
  );
});

test('two independent maintenance processes converge on one standing-policy event', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const snapshot = f.admission.snapshot(),
    r = request(snapshot),
    now = snapshot.requests[0].createdAt + 7200001;
  const outcomes = await releaseProcessPair(f, [r, r], { maintenanceNow: now });
  assert.ok(
    outcomes.every((x) => x.maintenance),
    JSON.stringify(outcomes)
  );
  const entries = outcomes.map((x) => x.maintenance.items[0]);
  assert.ok(
    entries.every((x) => ['released', 'already-released'].includes(x.state)),
    JSON.stringify(entries)
  );
  assert.deepEqual(entries[0].event, entries[1].event);
  assert.equal(entries[0].event.policy, 'two-hour-local-release@1');
  assert.equal(f.admission.snapshot().occupied, 0);
});
test('malformed and overflowing expiry facts fail closed; overflow origin is not due', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const f = await fixture(t);
  await execute(f, 'first');
  const ticket = f.admission.snapshot().requests[0];
  t.mock.timers.enable({ apis: ['Date'], now: ticket.createdAt + 7200001 });
  f.admission.maintainUnknown({ session: f.session, rootId: 'first' });
  const db = new DatabaseSync(join(f.directory, 'capacity', 'admission.sqlite'));
  t.after(() => db.close());
  const original = db.prepare('SELECT * FROM local_releases').get(),
    event = JSON.parse(original.event);
  for (const expiry of [
    { ...event.expiry, createdAt: 0 },
    { ...event.expiry, createdAt: 1.5 },
    { ...event.expiry, dueAt: Number.MAX_SAFE_INTEGER + 1 },
    { ...event.expiry, observedAt: Number.MAX_SAFE_INTEGER + 1 }
  ]) {
    db.prepare('UPDATE local_releases SET event=?').run(JSON.stringify({ ...event, expiry }));
    assert.throws(
      () => f.admission.snapshot(),
      (e) => e.code === 'ADMISSION_RELEASE_CORRUPT'
    );
  }
  db.prepare('UPDATE local_releases SET event=?').run(original.event);
  // Separate synthetic old-format request, no released appendix: overflow cannot
  // mint an automatic release even under a trusted injected test clock.
  db.prepare('DELETE FROM local_releases').run();
  db.prepare('UPDATE requests SET created_at=?').run(Number.MAX_SAFE_INTEGER - 1000);
  t.mock.timers.setTime(Number.MAX_SAFE_INTEGER);
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first' }).items[0].code,
    'ADMISSION_POLICY_CLOCK_INVALID'
  );
  assert.equal(f.admission.snapshot().occupied, 1);
});

// Phase 2 synthetic local-owner boundaries; no real provider termination claim.
test('active owner timer logically revokes an abort-ignoring Gateway and rejects true late fulfillment', async (t) => {
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'active-expiry-')
  );
  const originalClock = Date.now(),
    session = await openSession({
      directory: join(directory, 'session'),
      clock: () => originalClock,
      leaseMs: 30000
    });
  const admission = await createSharedAdmission({
    directory: join(directory, 'capacity'),
    routeId: 'test-route'
  });
  t.after(async () => {
    admission.close();
    session.close();
    await rm(directory, { recursive: true, force: true });
  });
  let resolveGateway, started;
  const ready = new Promise((r) => (started = r));
  let calls = 0,
    aborted = false;
  const gateway = admission.wrap(
    {
      mode: 'fixture',
      next({ signal }) {
        calls++;
        signal.addEventListener(
          'abort',
          () => {
            aborted = true;
          },
          { once: true }
        );
        return new Promise((resolve) => {
          resolveGateway = resolve;
          started();
        });
      }
    },
    { session, runId: 'active' }
  );
  const options = {
    question: 'Synthetic active request',
    gateway,
    requireReport: false,
    outputRoot: join(directory, 'outputs'),
    limits: { maxRounds: 2, maxTools: 2, timeoutMs: 10000 },
    durable: { store: session, runId: 'active', grantId: 'active', bindings }
  };
  await submitRun(options);
  const running = run(options);
  await ready;
  const ticket = admission.snapshot().requests[0];
  t.mock.timers.enable({ apis: ['Date'], now: ticket.createdAt + 7200001 });
  const result = await running;
  assert.equal(result.status, 'cancelled');
  assert.equal(aborted, true);
  assert.equal(calls, 1);
  const original = admission.inspect(ticket.ticketId);
  assert.equal(original.state, 'unknown');
  assert.equal(original.expiryStop.localEffect, 'logical-adoption-revocation');
  assert.equal(session.inspect('active').owner, null);
  assert.equal(session.inspect('active').leaseUntil, 0);
  assert.equal(session.inspect('active').snapshot.gatewayOutcome, 'unknown');
  const maintenance = admission.maintainUnknown({ session, rootId: 'active' });
  assert.equal(maintenance.items[0].state, 'released');
  const frozen = JSON.stringify({
    ticket: admission.inspect(ticket.ticketId),
    run: session.inspect('active')
  });
  // This is an actually pending Gateway fulfillment after cancellation/release,
  // unlike resolving an already-rejected Promise in the older manual smoke test.
  resolveGateway({
    kind: 'final',
    text: 'Late real fulfillment must not be adopted.',
    usage: null
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    JSON.stringify({ ticket: admission.inspect(ticket.ticketId), run: session.inspect('active') }),
    frozen
  );
  assert.equal(admission.snapshot().occupied, 0);
  assert.equal(calls, 1);
});

test('first timer arm already overdue consumes rejection before skipping Gateway dispatch', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'immediate-expiry-')
  );
  const now = Date.now(),
    session = await openSession({
      directory: join(directory, 'session'),
      clock: () => now,
      leaseMs: 30000
    });
  const admission = await createSharedAdmission({
    directory: join(directory, 'capacity'),
    routeId: 'test-route'
  });
  const observer = new DatabaseSync(join(directory, 'capacity', 'admission.sqlite'), {
    readOnly: true
  });
  const originalNow = Date.now;
  let calls = 0;
  t.after(async () => {
    Date.now = originalNow;
    observer.close();
    admission.close();
    session.close();
    await rm(directory, { recursive: true, force: true });
  });
  const gateway = admission.wrap(
    {
      mode: 'fixture',
      async next() {
        calls++;
        return { kind: 'final', text: 'Must never dispatch.', usage: null };
      }
    },
    { session, runId: 'immediate' }
  );
  const options = {
    question: 'Synthetic immediate expiry',
    gateway,
    requireReport: false,
    outputRoot: join(directory, 'outputs'),
    durable: { store: session, runId: 'immediate', grantId: 'immediate', bindings }
  };
  await submitRun(options);
  Date.now = () => {
    const row = observer
      .prepare("SELECT created_at FROM requests WHERE state IN ('dispatched','unknown') LIMIT 1")
      .get();
    return row ? row.created_at + 7200001 : originalNow();
  };
  const result = await run(options);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(result.status, 'cancelled');
  assert.equal(calls, 0);
  assert.equal(admission.snapshot().requests[0].state, 'unknown');
  assert.equal(admission.snapshot().requests[0].expiryStop.policy, 'two-hour-local-revocation@1');
});

async function activeFixture(t, kind) {
  const { DatabaseSync } = await import('node:sqlite');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'active-boundary-')
  );
  let clock = Date.now();
  const session = await openSession({
      directory: join(directory, 'session'),
      clock: () => clock,
      leaseMs: 30000
    }),
    admission = await createSharedAdmission({
      directory: join(directory, 'capacity'),
      routeId: 'test-route'
    }),
    db = new DatabaseSync(join(directory, 'session', 'session.sqlite'));
  let resolveGateway, started;
  const ready = new Promise((r) => (started = r));
  let calls = 0,
    aborted = false;
  t.after(async () => {
    db.close();
    admission.close();
    session.close();
    await rm(directory, { recursive: true, force: true });
  });
  const gateway = admission.wrap(
    {
      mode: 'fixture',
      next({ signal }) {
        calls++;
        signal.addEventListener('abort', () => (aborted = true), { once: true });
        return new Promise((resolve) => {
          resolveGateway = resolve;
          started();
        });
      }
    },
    { session, runId: 'active' }
  );
  const options = {
    question: 'Synthetic owner boundary',
    gateway,
    requireReport: false,
    outputRoot: join(directory, 'outputs'),
    durable: {
      store: session,
      runId: 'active',
      grantId: 'active',
      bindings,
      rootLimits: { model: 3, tool: 3 },
      onCheckpoint({ phase }) {
        if (kind !== 'child' || phase !== 'model-reserved') return;
        const p = session.inspect('active');
        session.create({
          runId: 'child',
          rootId: 'active',
          parentRunId: 'active',
          parentClaim: { owner: p.owner, fence: p.fence },
          directory,
          definition: { ...p.definition, config: { ...p.definition.config, taskId: 'child' } },
          snapshot: { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' }
        });
      }
    }
  };
  await submitRun(options);
  const running = run(options);
  const settled = running.then(
    (result) => ({ result }),
    (error) => ({ error })
  );
  await ready;
  const ticket = admission.snapshot().requests[0];
  return {
    directory,
    session,
    admission,
    db,
    ticket,
    settled,
    resolve: resolveGateway,
    setClock: (v) => (clock = v),
    calls: () => calls,
    aborted: () => aborted
  };
}
for (const kind of ['child', 'lease'])
  test('active expiry refuses unsupported ' + kind + ' authority without a release', async (t) => {
    const f = await activeFixture(t, kind);
    if (kind === 'lease') f.setClock(f.session.inspect('active').leaseUntil + 1);
    t.mock.timers.enable({ apis: ['Date'], now: f.ticket.createdAt + 7200001 });
    await new Promise((r) => setTimeout(r, 1100));
    const current = f.admission.inspect(f.ticket.ticketId);
    assert.equal(current.state, 'dispatched');
    assert.equal(current.expiryStop, undefined);
    assert.equal(f.admission.snapshot().occupied, 1);
    assert.equal(f.aborted(), false);
    assert.equal(f.calls(), 1);
    // Test cleanup only: settle the original still-pending synthetic request.
    f.resolve({ kind: 'final', text: 'Original synthetic completion.', usage: null });
    await f.settled;
  });
test('Admission stop survives a Session cancellation transaction failure and stays held', async (t) => {
  const f = await activeFixture(t, 'failure');
  f.db.exec(
    "CREATE TRIGGER synthetic_stop_failure BEFORE UPDATE ON runs BEGIN SELECT RAISE(ABORT,'synthetic session commit failure'); END"
  );
  t.mock.timers.enable({ apis: ['Date'], now: f.ticket.createdAt + 7200001 });
  const result = await f.settled;
  assert.ok(result.error || result.result);
  const ticket = f.admission.inspect(f.ticket.ticketId);
  assert.equal(ticket.state, 'unknown');
  assert.ok(ticket.expiryStop);
  assert.equal(ticket.localRelease, undefined);
  assert.equal(f.session.inspect('active').status, 'active');
  assert.equal(f.admission.snapshot().occupied, 1);
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'active' }).items[0].state,
    'blocked'
  );
  const frozen = JSON.stringify({ ticket, run: f.session.inspect('active') });
  f.resolve({ kind: 'final', text: 'Late completion after durable stop.', usage: null });
  await new Promise((r) => setImmediate(r));
  assert.equal(
    JSON.stringify({
      ticket: f.admission.inspect(f.ticket.ticketId),
      run: f.session.inspect('active')
    }),
    frozen
  );
  assert.equal(f.calls(), 1);
  f.db.exec('DROP TRIGGER synthetic_stop_failure');
});

test('Project work entry and exit lazily release only original terminal unknowns', async (t) => {
  const project = await import('../src/research-project/project.mts'),
    { importProjectSources } = await import('../src/research-project/sources.mts'),
    { writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'project-work-maintenance-')
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await project.createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const source = join(directory, 'source.md');
  await writeFile(source, 'SYNTHETIC source.');
  const bundle = await importProjectSources({ projectDir: directory, files: [source] });
  for (const runId of ['old'])
    await project.submitResearchTask({
      projectDir: directory,
      runId,
      question: 'Read.',
      sourceManifestSha256: bundle.manifestSha256
    });
  await project.workResearchTask({
    projectDir: directory,
    runId: 'old',
    gateway: {
      mode: 'fixture',
      async next() {
        throw new Error('Synthetic unknown');
      }
    }
  });
  const old = (await project.inspectResearchCapacity({ projectDir: directory, runId: 'old' }))
      .requests[0],
    oldRun = (await project.inspectResearchTask({ projectDir: directory, runId: 'old' })).run;
  t.mock.timers.enable({ apis: ['Date'], now: old.createdAt + 7200001 });
  await project.submitResearchTask({
    projectDir: directory,
    runId: 'new',
    question: 'Read.',
    sourceManifestSha256: bundle.manifestSha256
  });
  let calls = 0;
  await project.workResearchTask({
    projectDir: directory,
    runId: 'new',
    gateway: {
      mode: 'fixture',
      async next() {
        calls++;
        const ticket = (
          await project.inspectResearchCapacity({ projectDir: directory, runId: 'new' })
        ).requests.find((r) => r.runId === 'new');
        const { DatabaseSync } = await import('node:sqlite'),
          capacity = await project.inspectResearchCapacity({ projectDir: directory, runId: 'new' }),
          clockFixture = new DatabaseSync(
            join(directory, 'admission', capacity.groupId, 'admission.sqlite')
          );
        try {
          clockFixture
            .prepare('UPDATE requests SET created_at=? WHERE request_id=?')
            .run(Date.now() - 7200001, ticket.ticketId);
        } finally {
          clockFixture.close();
        }
        throw new Error('Synthetic exit unknown');
      }
    }
  });
  const after = await project.inspectResearchCapacity({ projectDir: directory, runId: 'new' });
  assert.equal(calls, 1);
  assert.equal(after.requests.length, 1);
  assert.equal(
    (await project.inspectResearchCapacity({ projectDir: directory, runId: 'old' })).requests[0]
      .localRelease.policy,
    'two-hour-local-release@1'
  );
  assert.ok(
    after.requests.every(
      (r) => r.state === 'unknown' && r.localRelease?.policy === 'two-hour-local-release@1'
    ),
    JSON.stringify({
      requests: after.requests,
      run: (await project.inspectResearchTask({ projectDir: directory, runId: 'new' })).run
    })
  );
  assert.deepEqual(
    (await project.inspectResearchTask({ projectDir: directory, runId: 'old' })).run,
    oldRun
  );
});

test('Project exit maintenance still runs when an original database close throws', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const realClose = DatabaseSync.prototype.close;
  let closeFault = true;
  const project = await import('../src/research-project/project.mts'),
    { importProjectSources } = await import('../src/research-project/sources.mts'),
    { writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'project-work-maintenance-')
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await project.createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report']
    }
  });
  const source = join(directory, 'source.md');
  await writeFile(source, 'SYNTHETIC source.');
  const bundle = await importProjectSources({ projectDir: directory, files: [source] });
  for (const runId of ['old'])
    await project.submitResearchTask({
      projectDir: directory,
      runId,
      question: 'Read.',
      sourceManifestSha256: bundle.manifestSha256
    });
  await project.workResearchTask({
    projectDir: directory,
    runId: 'old',
    gateway: {
      mode: 'fixture',
      async next() {
        throw new Error('Synthetic unknown');
      }
    }
  });
  const old = (await project.inspectResearchCapacity({ projectDir: directory, runId: 'old' }))
      .requests[0],
    oldRun = (await project.inspectResearchTask({ projectDir: directory, runId: 'old' })).run;
  t.mock.timers.enable({ apis: ['Date'], now: old.createdAt + 7200001 });
  await project.submitResearchTask({
    projectDir: directory,
    runId: 'new',
    question: 'Read.',
    sourceManifestSha256: bundle.manifestSha256
  });
  let calls = 0;
  await assert.rejects(
    project.workResearchTask({
      projectDir: directory,
      runId: 'new',
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          const ticket = (
            await project.inspectResearchCapacity({ projectDir: directory, runId: 'new' })
          ).requests.find((r) => r.runId === 'new');
          const capacity = await project.inspectResearchCapacity({
              projectDir: directory,
              runId: 'new'
            }),
            clockFixture = new DatabaseSync(
              join(directory, 'admission', capacity.groupId, 'admission.sqlite')
            );
          try {
            clockFixture
              .prepare('UPDATE requests SET created_at=? WHERE request_id=?')
              .run(Date.now() - 7200001, ticket.ticketId);
          } finally {
            clockFixture.close();
          }
          t.mock.method(DatabaseSync.prototype, 'close', function () {
            realClose.call(this);
            if (closeFault) {
              closeFault = false;
              throw new Error('synthetic close failure');
            }
          });
          throw new Error('Synthetic exit unknown');
        }
      }
    }),
    /synthetic close failure/
  );
  const after = await project.inspectResearchCapacity({ projectDir: directory, runId: 'new' });
  assert.equal(calls, 1);
  assert.equal(after.requests.length, 1);
  assert.equal(
    (await project.inspectResearchCapacity({ projectDir: directory, runId: 'old' })).requests[0]
      .localRelease.policy,
    'two-hour-local-release@1'
  );
  assert.ok(
    after.requests.every(
      (r) => r.state === 'unknown' && r.localRelease?.policy === 'two-hour-local-release@1'
    ),
    JSON.stringify({
      requests: after.requests,
      run: (await project.inspectResearchTask({ projectDir: directory, runId: 'new' })).run
    })
  );
  assert.deepEqual(
    (await project.inspectResearchTask({ projectDir: directory, runId: 'old' })).run,
    oldRun
  );
});

test('scheduled occurrence is lazily reclaimed through confirmed original task mapping without replay', async (t) => {
  const project = await import('../src/research-project/project.mts'),
    { importProjectSources } = await import('../src/research-project/sources.mts'),
    { writeFile } = await import('node:fs/promises');
  const directory = await mkdtemp(
    join(process.env.RELEASE_TEST_ROOT ?? tmpdir(), 'scheduled-maintenance-')
  );
  t.after(() => rm(directory, { recursive: true, force: true }));
  await project.createResearchProject({
    directory,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'local', protocol: 'fixture@1', model: 'synthetic' },
      capabilities: ['report', 'schedule']
    }
  });
  const source = join(directory, 'source.md');
  await writeFile(source, 'SYNTHETIC source.');
  const bundle = await importProjectSources({ projectDir: directory, files: [source] });
  const scheduledAt = Date.now() + 1000,
    schedule = {
      scheduleId: 'original-once',
      definitionRevision: 1,
      scheduledInstant: new Date(scheduledAt).toISOString(),
      timeZone: 'UTC',
      maxLatenessMs: 10000
    };
  await project.submitResearchTask({
    projectDir: directory,
    runId: 'once',
    question: 'Read.',
    sourceManifestSha256: bundle.manifestSha256,
    schedule
  });
  t.mock.timers.enable({ apis: ['Date'], now: scheduledAt + 1 });
  let calls = 0;
  const gateway = {
    mode: 'fixture',
    async next() {
      calls++;
      throw new Error('Synthetic scheduled unknown');
    }
  };
  await project.workResearchTask({ projectDir: directory, runId: 'once', gateway });
  const ticket = (await project.inspectResearchCapacity({ projectDir: directory, runId: 'once' }))
      .requests[0],
    before = await project.inspectResearchTask({ projectDir: directory, runId: 'once' });
  assert.ok(ticket);
  assert.notEqual(ticket.runId, 'once');
  t.mock.timers.setTime(ticket.createdAt + 7200001);
  const { readFile } = await import('node:fs/promises'),
    referencePath = join(directory, 'tasks', 'once.schedule.json'),
    referenceBytes = await readFile(referencePath);
  await writeFile(
    referencePath,
    JSON.stringify({ ...JSON.parse(referenceBytes), confirmationHash: '0'.repeat(64) })
  );
  await assert.rejects(
    project.workResearchTask({ projectDir: directory, runId: 'once', gateway }),
    { code: 'SCHEDULE_BINDING_MISMATCH' }
  );
  await writeFile(referencePath, referenceBytes);
  assert.equal(
    (await project.inspectResearchCapacity({ projectDir: directory, runId: 'once' })).requests[0]
      .localRelease,
    undefined
  );
  assert.equal(calls, 1);
  await project.workResearchTask({ projectDir: directory, runId: 'once', gateway });
  const after = await project.inspectResearchCapacity({ projectDir: directory, runId: 'once' });
  assert.equal(after.requests[0].state, 'unknown');
  assert.equal(after.requests[0].localRelease?.policy, 'two-hour-local-release@1');
  assert.equal(calls, 1);
  assert.deepEqual(
    (await project.inspectResearchTask({ projectDir: directory, runId: 'once' })).run,
    before.run
  );
});

test('three minutes from terminal unknown frees only local capacity and remains old-reader compatible', async (t) => {
  const f = await fixture(t);
  await execute(f, 'first');
  const original = f.admission.snapshot().requests[0],
    before = f.session.inspect('first');
  t.mock.timers.enable({ apis: ['Date'], now: original.updatedAt + 179999 });
  assert.equal(
    f.admission.maintainUnknown({ session: f.session, rootId: 'first', shortUnknown: true })
      .items[0].state,
    'not-due'
  );
  t.mock.timers.setTime(original.updatedAt + 180000);
  const {
    items: [item]
  } = f.admission.maintainUnknown({ session: f.session, rootId: 'first', shortUnknown: true });
  assert.equal(item.state, 'released');
  assert.deepEqual(
    [
      item.event.policy,
      item.event.remoteOutcome,
      item.event.billingOutcome,
      item.event.replay,
      item.event.refund
    ],
    ['manual-local-release', 'unknown', 'unknown', false, false]
  );
  assert.equal(f.admission.snapshot().occupied, 0);
  assert.equal(f.admission.inspect(original.ticketId).state, 'unknown');
  assert.deepEqual(f.session.inspect('first'), before);
  const reader = await createSharedAdmission({
    directory: join(f.directory, 'capacity'),
    routeId: 'test-route',
    readOnly: true,
    existingOnly: true
  });
  try {
    assert.deepEqual(reader.inspect(original.ticketId).localRelease, item.event);
  } finally {
    reader.close();
  }
});

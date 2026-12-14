import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { openSession } from '../src/session/owner.mts';
import {
  DOCUMENT_REVOCATION_PROFILE as profile,
  sha256,
  readFixturePage
} from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import {
  openArtifactStore,
  encodeCsv,
  validateProtectedOutputProof,
  validateProtectedOutputFact,
  PROTECTED_OUTPUT_BYTES
} from '../src/artifacts/store.mts';
import { saveReport } from '../src/artifacts/report.mts';
import { createResultStore } from '../src/artifacts/result-store.mts';
import { initialize, options, bindings } from './protected-runtime-fixture.mjs';
import { csvGateway, rows } from './protected-csv-fixture.mjs';
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-csv-')),
    store = await openSession({ directory, profile, leaseMs: 1000 });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const a = await initialize(store);
  return { directory, store, a, outputRoot: join(directory, 'runs') };
}
const revoke = (f, id = 'atlas-a') =>
  f.store.revokeDocument({
    authorityId: f.a.authorityId,
    libraryId: f.a.libraryId,
    documentId: id,
    expectedRevision: 1
  });
async function reader(t, f, outcome) {
  const child = fork(
      new URL('./protected-reader-child.mjs', import.meta.url),
      [f.directory, outcome.directory, outcome.runId],
      { execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
    ),
    ended = once(child, 'exit');
  let ready;
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  try {
    [ready] = await Promise.race([
      once(child, 'message'),
      ended.then(() => {
        throw Error('Reader exited');
      })
    ]);
    assert.equal(ready.readOnly, true);
    assert.equal(ready.hasClaim, false);
  } catch (error) {
    if (child.exitCode === null && !child.signalCode) {
      child.kill('SIGKILL');
      await ended;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
  let closing;
  const server = {
    origin: ready.origin,
    close() {
      if (!closing)
        closing = (async () => {
          const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
          try {
            if (child.connected) child.send('close');
            const [code, signal] = await ended;
            assert.equal(code, 0);
            assert.equal(signal, null);
          } finally {
            clearTimeout(timer);
          }
        })();
      return closing;
    }
  };
  t.after(() => server.close());
  return server;
}
async function proofFor(f, outcome) {
  const output = f.store.protectedOutput(outcome.runId),
    store = await openArtifactStore({
      directory: outcome.directory,
      readOnly: true,
      protection: output.protection
    });
  return { output, proof: await store.protectedOutputProof(output.reportReceipt) };
}
test('16.5 actual CSV uses original encoder, exact attachment registration and independent Reader GET HEAD', async (t) => {
  const f = await fixture(t),
    model = csvGateway(),
    outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(outcome.status, 'completed');
  assert.equal(model.calls, 4);
  const { output, proof } = await proofFor(f, outcome);
  assert.equal(output.schemaVersion, 'protected-output@2');
  assert.equal(output.attachmentDescriptors.length, 1);
  assert.deepEqual(proof.attachmentBytes, [Buffer.from(encodeCsv(rows))]);
  assert.ok(proof.attachmentBytes[0].toString().includes("'=1+1"));
  assert.deepEqual(
    output.reportReceipt.attachmentIds,
    output.attachmentDescriptors.map((x) => x.artifactId)
  );
  const server = await reader(t, f, outcome);
  for (const descriptor of [output.reportDescriptor, ...output.attachmentDescriptors])
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(server.origin + '/artifacts/' + descriptor.artifactId, {
        method
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-length'), String(descriptor.bytes));
      assert.equal(response.headers.get('content-type'), descriptor.mediaType);
      assert.equal(response.headers.get('etag'), '"' + descriptor.sha256 + '"');
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.deepEqual(
        bytes,
        method === 'HEAD'
          ? Buffer.alloc(0)
          : descriptor.format === 'csv'
            ? proof.attachmentBytes[0]
            : proof.reportBytes
      );
      const metadata = await fetch(server.origin + '/metadata/' + descriptor.artifactId, {
        method
      });
      assert.equal(metadata.status, 200);
      if (method === 'GET') assert.deepEqual(await metadata.json(), descriptor);
    }
  const revision = await (await fetch(server.origin + '/revisions/' + output.revisionId)).json();
  assert.deepEqual(revision.attachmentIds, output.reportReceipt.attachmentIds);
  await server.close();
});
test('16.5 revoked source or late hint denies every CSV/report route without changing immutable bytes', async (t) => {
  const f = await fixture(t),
    base = csvGateway();
  let calls = 0;
  const model = {
    mode: 'fixture',
    async next(request) {
      calls++;
      if (calls === 4)
        return {
          kind: 'calls',
          calls: [{ id: 'csv-hint-b', name: 'search_pages', arguments: { query: '300' } }]
        };
      return base.next(request);
    }
  };
  const outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(outcome.status, 'completed');
  assert.deepEqual(
    outcome.sources.map((x) => x.documentId),
    ['atlas-a']
  );
  const { output, proof } = await proofFor(f, outcome),
    server = await reader(t, f, outcome);
  revoke(f, 'atlas-b');
  for (const path of [
    '/',
    ...output.attachmentDescriptors.flatMap((d) => [
      '/artifacts/' + d.artifactId,
      '/metadata/' + d.artifactId
    ]),
    '/artifacts/' + output.reportDescriptor.artifactId,
    '/metadata/' + output.reportDescriptor.artifactId,
    '/revisions/' + output.revisionId,
    '/sources/' + output.revisionId + '/0'
  ])
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(server.origin + path, { method });
      assert.equal(response.status, 404);
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
  assert.deepEqual(await readFile(join(outcome.directory, 'report.md')), proof.reportBytes);
  assert.deepEqual(
    await readFile(join(outcome.directory, output.attachmentDescriptors[0].contentPath)),
    proof.attachmentBytes[0]
  );
  await server.close();
});
test('16.5 standalone CSV is not readable and CSV without acquired Source spends no tool claim', async (t) => {
  const f = await fixture(t);
  let step = 0,
    orphan;
  const model = csvGateway({
    before: (n, request) => {
      if (n === 3) {
        orphan = request.messages.find((m) => m.role === 'tool' && m.result.callId === 'csv-create')
          .result.value;
        throw Object.assign(Error('stop'), { code: 'SYNTHETIC_STOP' });
      }
    }
  });
  const outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(outcome.status, 'failed');
  assert.ok(orphan);
  assert.equal(f.store.protectedOutput(outcome.runId), null);
  const server = await reader(t, f, outcome);
  for (const path of ['/artifacts/' + orphan.artifactId, '/metadata/' + orphan.artifactId])
    for (const method of ['GET', 'HEAD'])
      assert.equal((await fetch(server.origin + path, { method })).status, 404);
  await server.close();
  const empty = await fixture(t);
  const noSource = {
    mode: 'fixture',
    async next() {
      step++;
      return {
        kind: 'calls',
        calls: [{ id: 'no-source-csv', name: 'create_csv', arguments: { rows } }]
      };
    }
  };
  let checked = false,
    currentClaim;
  const original = empty.store.claim.bind(empty.store),
    facade = {
      ...empty.store,
      claim(...args) {
        currentClaim = original(...args);
        return currentClaim;
      }
    };
  const opts = options(facade, empty.outputRoot, noSource);
  opts.durable = {
    ...opts.durable,
    onCheckpoint: ({ phase }) => {
      if (phase === 'proposal-sealed') {
        const state = currentClaim.read(),
          snapshot = {
            ...state.snapshot,
            phase: 'tool-dispatched',
            usedIds: ['no-source-csv'],
            toolsDispatched: 1
          };
        assert.throws(
          () => currentClaim.reserve('tool', snapshot),
          /PROTECTED_DEPENDENCY_REQUIRED/
        );
        assert.equal(currentClaim.read().rootUsage.tool, 0);
        checked = true;
      }
    }
  };
  const denied = await run(opts);
  assert.equal(checked, true);
  assert.equal(denied.status, 'failed');
  assert.equal(denied.rootUsage.tool, 0);
  assert.equal(step, 1);
});
test('16.5 proof rejects foreign missing attachment payloads and closed checkpoint downgrade', async (t) => {
  const f = await fixture(t);
  let claim,
    checks = 0,
    workingChecks = 0;
  const original = f.store.claim.bind(f.store),
    facade = {
      ...f.store,
      claim(...args) {
        claim = original(...args);
        return claim;
      }
    };
  const opts = options(facade, f.outputRoot, csvGateway());
  opts.durable = {
    ...opts.durable,
    onCheckpoint: ({ phase }) => {
      const snapshot = claim.read().snapshot;
      if (phase === 'result-committed' && snapshot.result?.value?.format === 'csv') {
        const changes = [
          (s) => {
            s.messages[0].extra = s.result.value;
          },
          (s) => {
            s.messages.find((m) => m.role === 'assistant').extra = s.result.value;
          },
          (s) => {
            s.proposal.calls[s.cursor].name = 'read_page';
            s.messages.findLast((m) => m.role === 'assistant').calls[s.cursor].name = 'read_page';
          },
          (s) => {
            s.result.value.protection.rootId = 'foreign';
          },
          (s) => {
            delete s.result.value.contentPath;
          },
          (s) => {
            s.result.extra = s.result.value;
          },
          (s) => {
            s.phase = 'terminal';
            s.status = 'completed';
          }
        ];
        for (const change of changes) {
          const bad = structuredClone(snapshot);
          change(bad);
          assert.throws(() =>
            bad.phase === 'terminal' ? claim.finish(bad) : claim.checkpoint(bad)
          );
          assert.deepEqual(claim.read().snapshot, snapshot);
          checks++;
        }
      }
      if (
        phase === 'working-input' &&
        snapshot.working?.messages.some((m) => m.result?.value?.format === 'csv')
      ) {
        const changes = [
          (s) => {
            s.working.hash = '0'.repeat(64);
          },
          (s) => {
            s.working.messages.find((m) => m.result?.value?.format === 'csv').result.durationMs +=
              1;
          },
          (s) => {
            const m = s.working.messages.find((m) => m.result?.value?.format === 'csv');
            m.callId = 'foreign';
            m.result.callId = 'foreign';
          },
          (s) => {
            s.working.messages[0].extra = s.working.messages.find(
              (m) => m.result?.value?.format === 'csv'
            ).result.value;
          },
          (s) => {
            s.working.extra = true;
          }
        ];
        for (let i = 0; i < changes.length; i++) {
          const bad = structuredClone(snapshot);
          changes[i](bad);
          if (i !== 0) bad.working.hash = sha256(JSON.stringify(bad.working.messages));
          assert.throws(() => claim.checkpoint(bad));
          assert.deepEqual(claim.read().snapshot, snapshot);
        }
        workingChecks++;
      }
    }
  };
  const outcome = await run(opts);
  assert.equal(outcome.status, 'completed', outcome.code);
  assert.equal(checks, 7);
  assert.ok(workingChecks >= 1);
  const { output, proof } = await proofFor(f, outcome),
    deps = f.store.protectedDependencies(outcome.runId);
  for (const changed of [
    { ...proof, attachmentBytes: [] },
    { ...proof, attachmentBytes: [Buffer.from('forged')] },
    { ...proof, extra: true },
    {
      ...proof,
      output: {
        ...output,
        attachmentDescriptors: [
          {
            ...output.attachmentDescriptors[0],
            protection: { ...output.protection, runId: 'foreign' }
          }
        ]
      }
    },
    {
      ...proof,
      output: {
        ...output,
        attachmentDescriptors: [...output.attachmentDescriptors, ...output.attachmentDescriptors]
      }
    },
    {
      ...proof,
      output: {
        ...output,
        attachmentDescriptors: output.attachmentDescriptors.map((d) => ({ ...d, extra: true }))
      }
    }
  ])
    assert.throws(() => validateProtectedOutputProof(changed, output.protection, deps));
  const holeBytes = new Array(1);
  holeBytes.extra = proof.attachmentBytes[0];
  const holeDescriptors = new Array(1);
  holeDescriptors.extra = output.attachmentDescriptors[0];
  const holeIds = new Array(1);
  holeIds.extra = output.reportReceipt.attachmentIds[0];
  for (const bad of [
    { ...proof, attachmentBytes: holeBytes },
    { ...proof, output: { ...output, attachmentDescriptors: holeDescriptors } },
    {
      ...proof,
      output: { ...output, reportReceipt: { ...output.reportReceipt, attachmentIds: holeIds } }
    }
  ])
    assert.throws(() => validateProtectedOutputProof(bad, output.protection, deps));
  const csv = output.attachmentDescriptors[0];
  assert.throws(() =>
    f.store.readProtectedOutput(
      outcome.runId,
      { kind: 'report', artifactId: csv.artifactId },
      proof
    )
  );
  assert.throws(() =>
    f.store.readProtectedOutput(
      outcome.runId,
      { kind: 'attachment', artifactId: output.reportDescriptor.artifactId },
      proof
    )
  );
  await assert.rejects(openArtifactStore({ directory: outcome.directory, readOnly: true }));
  const server = await reader(t, f, outcome);
  await unlink(join(outcome.directory, 'artifacts/protection.json'));
  for (const method of ['GET', 'HEAD']) {
    assert.equal(
      (await fetch(server.origin + '/artifacts/' + csv.artifactId, { method })).status,
      404
    );
    assert.equal(
      (await fetch(server.origin + '/metadata/' + csv.artifactId, { method })).status,
      404
    );
  }
  await server.close();
});
test('16.5 real CSV partial content effect and denied Report registration remain non-replayable', async (t) => {
  for (const point of ['csv-record', 'report-registration']) {
    const f = await fixture(t);
    let runId;
    const original = f.store.claim.bind(f.store),
      facade = {
        ...f.store,
        claim(...args) {
          const claim = original(...args);
          return {
            ...claim,
            registerProtectedOutput(proof) {
              if (point === 'report-registration') revoke(f);
              return claim.registerProtectedOutput(proof);
            }
          };
        }
      };
    const model = csvGateway({
      before: async (n) => {
        if (point === 'csv-record' && n === 2) {
          const state = f.store.inspect(runId),
            protection = {
              profile,
              ...state.definition.config.documentProtection,
              rootId: state.rootId,
              runId
            };
          const bytes = Buffer.from(encodeCsv(rows)),
            id = sha256(
              JSON.stringify({
                schemaVersion: 'protected-artifact@1',
                protection,
                sha256: sha256(bytes),
                format: 'csv',
                mediaType: 'text/csv; charset=utf-8'
              })
            );
          await mkdir(join(state.directory, 'artifacts/records', id + '.json'));
        }
      }
    });
    const opts = options(facade, f.outputRoot, model);
    opts.durable = {
      ...opts.durable,
      onCheckpoint: (x) => {
        runId = x.runId;
      }
    };
    const outcome = await run(opts);
    assert.equal(outcome.status, 'failed');
    assert.ok(outcome.partialEffects.length);
    assert.equal(model.calls, point === 'csv-record' ? 2 : 3);
    if (point === 'csv-record') {
      assert.ok(
        outcome.partialEffects.some((x) =>
          x.artifactEffects?.some((effect) => effect.kind === 'artifact-content')
        )
      );
      assert.equal(outcome.toolsDispatched, 2);
    } else {
      assert.equal(f.store.inspect(outcome.runId).snapshot.host.saveAttempted, true);
      assert.ok(outcome.partialEffects.some((x) => x.partialPaths?.includes('report.md')));
      const db = new DatabaseSync(join(f.directory, 'session.sqlite'), { readOnly: true });
      try {
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM protected_outputs').get().n, 0);
      } finally {
        db.close();
      }
    }
  }
  const f = await fixture(t),
    model = csvGateway();
  const opts = options(f.store, f.outputRoot, model);
  let raised = false;
  opts.durable = {
    ...opts.durable,
    onCheckpoint: ({ phase, runId }) => {
      if (
        phase === 'result-committed' &&
        f.store.inspect(runId).snapshot.result?.value?.format === 'csv'
      ) {
        raised = true;
        throw Object.assign(Error('synthetic checkpoint callback failure'), {
          code: 'SYNTHETIC_POST_CSV_COMMIT'
        });
      }
    }
  };
  const outcome = await run(opts);
  assert.equal(raised, true);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.code, 'SYNTHETIC_POST_CSV_COMMIT');
  assert.deepEqual(outcome.rootUsage, { model: 2, tool: 2 });
  const state = f.store.inspect(outcome.runId);
  assert.equal(state.status, 'failed');
  assert.equal(state.snapshot.phase, 'terminal');
  assert.equal(state.snapshot.result.value.format, 'csv');
  assert.equal(
    state.snapshot.messages.filter((m) => m.role === 'tool' && m.result.callId === 'csv-create')
      .length,
    0
  );
  const resumed = csvGateway();
  const again = await run({
    ...options(f.store, f.outputRoot, resumed),
    durable: { store: f.store, runId: outcome.runId, bindings, grantId: 'protected-local-fixture' }
  });
  assert.equal(resumed.calls, 0);
  assert.equal(again.status, 'failed');
  assert.equal(again.code, 'SYNTHETIC_POST_CSV_COMMIT');
  assert.deepEqual(again.rootUsage, outcome.rootUsage);
});
test('16.5 paired CSV cold recovery and register-before-paired unknown use original Runtime without replay', async (t) => {
  for (const point of ['paired-csv', 'registered']) {
    const f = await fixture(t);
    f.store.close();
    const child = fork(
        new URL('./protected-csv-child.mjs', import.meta.url),
        [f.directory, f.outputRoot, point],
        { execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
      ),
      ended = once(child, 'exit');
    let marker;
    try {
      const until = Date.now() + 3000;
      while (Date.now() < until) {
        try {
          marker = JSON.parse(await readFile(join(f.directory, 'csv-kill.safe.json')));
          break;
        } catch {
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      assert.ok(marker);
      child.kill('SIGKILL');
      const [, signal] = await ended;
      assert.equal(signal, 'SIGKILL');
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill('SIGKILL');
        await ended;
      }
    }
    const prior = await openSession({ directory: f.directory, profile, readOnly: true });
    const state = prior.inspect(marker.runId),
      registered = prior.protectedOutput(marker.runId);
    prior.close();
    const resumed = await openSession({
      directory: f.directory,
      profile,
      clock: () => Math.max(Date.now(), state.leaseUntil + 1),
      leaseMs: 1000
    });
    t.after(() => resumed.close());
    const model = csvGateway(),
      outcome = await run({
        ...options(resumed, f.outputRoot, model),
        durable: {
          store: resumed,
          runId: marker.runId,
          bindings,
          grantId: 'protected-local-fixture'
        }
      });
    if (point === 'paired-csv') {
      assert.equal(outcome.status, 'completed');
      assert.equal(model.calls, 2);
      assert.equal(outcome.toolsDispatched, 3);
      assert.equal(outcome.unknownEffects.length, 0);
      assert.equal(outcome.rootUsage.tool, state.rootUsage.tool + 1);
    } else {
      assert.equal(outcome.status, 'failed');
      assert.equal(model.calls, 0);
      assert.equal(outcome.unknownEffects.length, 1);
      assert.deepEqual(outcome.rootUsage, state.rootUsage);
      assert.deepEqual(resumed.protectedOutput(marker.runId), registered);
    }
    const output = resumed.protectedOutput(marker.runId),
      artifacts = await openArtifactStore({
        directory: marker.directory,
        readOnly: true,
        protection: output.protection
      });
    assert.deepEqual(
      (await artifacts.read(output.attachmentDescriptors[0].artifactId)).bytes,
      Buffer.from(encodeCsv(rows))
    );
  }
});
test('16.5 sixteen attachments with maximum identities use consistent bounded Session metadata not proof blobs', async (t) => {
  const f = await fixture(t);
  f.store.close();
  const authority = {
    schemaVersion: 'document-authority@1',
    authorityId: 'a'.repeat(200),
    libraryId: 'l'.repeat(200)
  };
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'));
  db.prepare('UPDATE document_authority SET fact=?').run(JSON.stringify(authority));
  db.close();
  const store = await openSession({
    directory: f.directory,
    profile,
    clock: () => 100,
    leaseMs: 1000
  });
  t.after(() => store.close());
  const question = 'Bounded metadata fixture.',
    cp = (phase = 'ready', extra = {}) => ({
      schemaVersion: 'runtime-checkpoint@1',
      phase,
      messages: [{ role: 'user', content: question }],
      usedIds: [],
      rounds: 0,
      toolsDispatched: 0,
      proposal: null,
      cursor: 0,
      result: null,
      host: null,
      working: null,
      answer: '',
      status: 'failed',
      code: null,
      unknownEffects: [],
      partialEffects: [],
      hookErrors: [],
      ...extra
    });
  const definition = {
    question,
    grantId: 'fixture',
    bindings,
    limits: { maxRounds: 20, maxTools: 20, timeoutMs: 10000 },
    rootLimits: { model: 20, tool: 20 },
    deadlineAt: 10000,
    config: {
      requireReport: true,
      allowedTools: ['search_pages', 'read_page', 'read_result', 'create_csv', 'save_report'],
      allowedDocuments: ['atlas-a', 'atlas-b'],
      documentProtection: { authorityId: authority.authorityId, libraryId: authority.libraryId },
      publication: 'publication@1'
    }
  };
  const root = store.create({
      runId: 'r'.repeat(200),
      directory: f.directory,
      definition,
      snapshot: cp()
    }),
    claim = store.claim(root.runId, 'writer'),
    results = await createResultStore({
      directory: f.directory,
      allowedDocuments: ['atlas-a', 'atlas-b']
    }),
    source = await readFixturePage({ documentId: 'atlas-a', page: 1 }),
    ref = await results.add(source),
    dep = claim.bindProtectedSource(source, ref.resultRef),
    protection = { profile, ...authority, rootId: root.rootId, runId: root.runId };
  delete protection.schemaVersion;
  const artifacts = await openArtifactStore({ directory: f.directory, protection }),
    ids = [];
  for (let i = 0; i < 16; i++)
    ids.push((await artifacts.put({ format: 'csv', content: [['id'], [String(i)]] })).artifactId);
  const call = {
      id: 'c'.repeat(200),
      name: 'save_report',
      arguments: { text: 'Metadata bounds [1].', sourceIds: [source.sourceId], attachmentIds: ids }
    },
    messages = [
      { role: 'user', content: question },
      { role: 'assistant', calls: [call] }
    ],
    proposal = { kind: 'calls', calls: [call] };
  claim.checkpoint(cp('proposal-sealed', { messages, proposal }));
  claim.reserve(
    'tool',
    cp('tool-dispatched', { messages, proposal, usedIds: [call.id], toolsDispatched: 1 })
  );
  const receipt = await saveReport({
    directory: f.directory,
    store: artifacts,
    text: call.arguments.text,
    selected: [source],
    resultRefs: [ref],
    calculations: [],
    methods: [],
    attachmentIds: ids,
    callId: call.id,
    protectedOutput: {
      dependencies: [dep],
      register: (proof) => claim.registerProtectedOutput(proof)
    }
  });
  const output = store.protectedOutput(root.runId),
    size = Buffer.byteLength(JSON.stringify(output));
  assert.ok(size > 16384);
  assert.ok(size <= PROTECTED_OUTPUT_BYTES);
  assert.deepEqual(output.reportReceipt, receipt);
  const proof = await artifacts.protectedOutputProof(receipt);
  assert.equal(proof.attachmentBytes.length, 16);
  assert.deepEqual(validateProtectedOutputProof(proof, protection, [dep]), output);
  assert.throws(() =>
    validateProtectedOutputProof(
      { ...proof, attachmentBytes: [...proof.attachmentBytes].reverse() },
      protection,
      [dep]
    )
  );
  assert.throws(() =>
    validateProtectedOutputFact(
      {
        ...output,
        attachmentDescriptors: [...output.attachmentDescriptors, output.attachmentDescriptors[0]]
      },
      protection
    )
  );
  const reader = new DatabaseSync(join(f.directory, 'session.sqlite'), { readOnly: true });
  try {
    const fact = reader.prepare('SELECT fact FROM protected_outputs').get().fact;
    assert.equal(Buffer.byteLength(fact), size);
    assert.equal(fact.includes('attachmentBytes'), false);
  } finally {
    reader.close();
  }
});
test('16.5 previous empty protected layout rejects before writable or readonly admission', async (t) => {
  const f = await fixture(t);
  f.store.close();
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'));
  db.exec(
    'DROP TABLE protected_outputs; CREATE TABLE protected_outputs (run_id TEXT PRIMARY KEY REFERENCES runs(run_id), fact TEXT NOT NULL) STRICT'
  );
  db.close();
  const before = sha256(await readFile(join(f.directory, 'session.sqlite')));
  await assert.rejects(openSession({ directory: f.directory, profile, readOnly: true }), /SCHEMA/);
  await assert.rejects(openSession({ directory: f.directory, profile }), /SCHEMA/);
  assert.equal(sha256(await readFile(join(f.directory, 'session.sqlite'))), before);
});

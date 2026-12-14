import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { openSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import { searchPages } from '../src/memory/retrieval.mts';
import { prepareRetrieval } from '../src/retrieval-demo.mjs';
import { initialize, options, bindings } from './protected-runtime-fixture.mjs';
import { queryGateway } from './protected-query-fixture.mjs';
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-query-'));
  const store = await openSession({ directory, profile, leaseMs: 1000 });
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
function facts(f) {
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'), { readOnly: true });
  try {
    return {
      queries: db
        .prepare('SELECT * FROM protected_query_facts')
        .all()
        .map((x) => JSON.parse(x.fact)),
      sources: db.prepare('SELECT COUNT(*) AS n FROM protected_dependencies').get().n
    };
  } finally {
    db.close();
  }
}
const queryResult = (state) =>
  state.snapshot.messages.find((m) => m.role === 'tool' && m.result.callId === 'query-a')?.result
    .value;
test('16.4 original lexical query reaches actual Source reread Report and Publication without treating hints as Source', async (t) => {
  const f = await fixture(t),
    model = queryGateway();
  const outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(outcome.status, 'completed');
  assert.equal(model.calls, 5);
  assert.equal(outcome.toolsDispatched, 4);
  assert.equal(outcome.sources.length, 1);
  assert.equal(outcome.resultRefs.length, 1);
  const state = f.store.inspect(outcome.runId),
    value = queryResult(state),
    documents = JSON.parse(
      await readFile(new URL('../fixtures/documents.json', import.meta.url))
    ).documents;
  assert.deepEqual(value, {
    candidates: searchPages({
      query: '120',
      documents,
      allowedDocuments: ['atlas-a', 'atlas-b'],
      limit: 2
    }),
    acquired: false
  });
  assert.deepEqual(Object.keys(value.candidates[0]).sort(), ['documentId', 'page', 'score']);
  assert.equal(facts(f).queries.length, 1);
  assert.equal(facts(f).sources, 1);
  assert.ok(f.store.publication(outcome.runId));
});
test('16.4 current grant filtering precedes ranking and all revoked returns no hints', async (t) => {
  for (const all of [false, true]) {
    const f = await fixture(t);
    revoke(f);
    if (all) revoke(f, 'atlas-b');
    let observed;
    const model = queryGateway({
      query: '120 exports offline',
      before: (n, request) => {
        if (n === 2) {
          observed = request.messages.find((m) => m.role === 'tool').result.value;
          throw Object.assign(Error('stop after observed'), { code: 'SYNTHETIC_STOP' });
        }
      }
    });
    const outcome = await run(options(f.store, f.outputRoot, model));
    assert.equal(outcome.status, 'failed');
    assert.equal(model.calls, 2);
    assert.equal(outcome.toolsDispatched, 1);
    assert.equal(observed.acquired, false);
    const documents = JSON.parse(
      await readFile(new URL('../fixtures/documents.json', import.meta.url))
    ).documents;
    assert.deepEqual(
      searchPages({
        query: '120 exports offline',
        documents,
        allowedDocuments: ['atlas-a', 'atlas-b'],
        limit: 2
      }).map((hit) => hit.documentId),
      ['atlas-a', 'atlas-a']
    );
    assert.deepEqual(
      observed.candidates,
      all
        ? []
        : searchPages({
            query: '120 exports offline',
            documents,
            allowedDocuments: ['atlas-b'],
            limit: 2
          })
    );
    assert.ok(observed.candidates.every((x) => x.documentId === 'atlas-b'));
    assert.equal(facts(f).sources, 0);
    assert.equal(facts(f).queries.length, 1);
  }
});
test('16.4 search-only hint revoked before next Main denies model admission with no acquired Source', async (t) => {
  const f = await fixture(t),
    model = queryGateway();
  let revoked = false;
  let currentClaim;
  const original = f.store.claim.bind(f.store),
    facade = {
      ...f.store,
      claim(...args) {
        currentClaim = original(...args);
        return currentClaim;
      }
    };
  const opts = options(facade, f.outputRoot, model);
  opts.durable = {
    ...opts.durable,
    onCheckpoint: ({ phase }) => {
      if (phase === 'result-consumed' && !revoked) {
        const snapshot = currentClaim.read().snapshot;
        snapshot.messages = snapshot.messages.filter((m) => m.role === 'user');
        snapshot.phase = 'ready';
        snapshot.proposal = null;
        snapshot.result = null;
        snapshot.cursor = 0;
        snapshot.usedIds = [];
        currentClaim.checkpoint(snapshot);
        assert.equal(currentClaim.read().snapshot.messages.length, 1);
        assert.equal(currentClaim.read().snapshot.messages[0].role, 'user');
        revoke(f);
        revoked = true;
        const before = currentClaim.read().rootUsage;
        assert.throws(
          () => currentClaim.reserve('model', { ...snapshot, phase: 'model-reserved' }),
          /DOCUMENT_REVOKED/
        );
        assert.deepEqual(currentClaim.read().rootUsage, before);
      }
    }
  };
  const outcome = await run(opts);
  assert.equal(revoked, true);
  assert.equal(outcome.status, 'failed');
  assert.equal(model.calls, 1);
  assert.deepEqual(outcome.rootUsage, { model: 1, tool: 1 });
  assert.equal(facts(f).sources, 0);
  assert.equal(facts(f).queries.length, 1);
  assert.equal(outcome.unknownEffects.length, 0);
});
test('16.4 hint is not read permission when revoke follows next admitted model before page dispatch', async (t) => {
  const f = await fixture(t),
    model = queryGateway({
      before: (n) => {
        if (n === 2) revoke(f);
      }
    });
  const outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(outcome.status, 'failed');
  assert.equal(model.calls, 2);
  assert.equal(outcome.toolsDispatched, 1);
  assert.deepEqual(outcome.rootUsage, { model: 2, tool: 1 });
  assert.equal(facts(f).sources, 0);
});
test('16.4 exact corpus call query result and durable hint identity cannot be forged or erased', async (t) => {
  const f = await fixture(t),
    original = f.store.claim.bind(f.store);
  let checked = 0;
  const facade = {
    ...f.store,
    claim(...args) {
      const claim = original(...args);
      return {
        ...claim,
        queryProtectedPages(callId, query, documents) {
          const before = claim.read().rootUsage;
          for (const bad of [
            documents.slice(0, 1),
            documents.map((d, i) => (i ? d : { ...d, name: 'foreign' })),
            documents.map((d, i) => (i ? d : { ...d, pages: [d.pages[0] + 'x', d.pages[1]] })),
            documents.map((d, i) => (i ? d : { ...d, extra: true }))
          ])
            assert.throws(() => claim.queryProtectedPages(callId, query, bad));
          assert.throws(() => claim.queryProtectedPages('foreign', query, documents), /DISPATCH/);
          assert.throws(
            () => claim.queryProtectedPages(callId, query + 'x', documents),
            /MISMATCH/
          );
          assert.equal(facts(f).queries.length, 0);
          const value = claim.queryProtectedPages(callId, query, documents);
          assert.deepEqual(claim.queryProtectedPages(callId, query, documents), value);
          assert.deepEqual(claim.read().rootUsage, before);
          const call = { id: callId, name: 'search_pages', arguments: { query } };
          for (const forged of [
            { ...value, extra: true },
            { ...value, candidates: value.candidates.map((x) => ({ ...x, score: x.score + 1 })) },
            { ...value, candidates: value.candidates.map((x) => ({ ...x, documentId: 'atlas-b' })) }
          ])
            assert.throws(
              () => f.store.verifyProtectedQueryResult(claim.runId, call, forged),
              /MISMATCH/
            );
          checked++;
          return value;
        }
      };
    }
  };
  const outcome = await run(options(facade, f.outputRoot, queryGateway()));
  assert.equal(outcome.status, 'completed');
  assert.equal(checked, 1);
  revoke(f);
  assert.throws(() => f.store.protectedOutput(outcome.runId), /REVOKED/);
  assert.throws(
    () =>
      f.store.verifyProtectedQueryResult(
        outcome.runId,
        { id: 'query-a', name: 'search_pages', arguments: { query: '120' } },
        queryResult(f.store.inspect(outcome.runId))
      ),
    /REVOKED/
  );
  assert.equal(facts(f).queries.length, 1);
  const late = await fixture(t),
    base = queryGateway();
  let calls = 0,
    savedBefore,
    bytesBefore;
  const model = {
    mode: 'fixture',
    async next(request) {
      calls++;
      if (calls === 5)
        return {
          kind: 'calls',
          calls: [{ id: 'query-b-late', name: 'search_pages', arguments: { query: '300' } }]
        };
      return base.next(request);
    }
  };
  const opts = options(late.store, late.outputRoot, model);
  opts.durable = {
    ...opts.durable,
    onCheckpoint: async ({ phase, runId }) => {
      if (phase === 'result-consumed') {
        const current = late.store.inspect(runId);
        if (
          current.snapshot.messages.some(
            (m) => m.role === 'tool' && m.result.callId === 'save-a'
          ) &&
          !savedBefore
        ) {
          savedBefore = late.store.protectedOutput(runId);
          bytesBefore = await readFile(join(current.directory, 'report.md'));
        }
      }
    }
  };
  const completed = await run(opts);
  assert.equal(completed.status, 'completed');
  assert.equal(calls, 6);
  assert.deepEqual(
    completed.sources.map((source) => source.documentId),
    ['atlas-a']
  );
  assert.equal(facts(late).queries.length, 2);
  const output = late.store.protectedOutput(completed.runId);
  assert.equal(output.dependenciesHash, savedBefore.dependenciesHash);
  assert.deepEqual(await readFile(join(completed.directory, 'report.md')), bytesBefore);
  revoke(late, 'atlas-b');
  assert.throws(() => late.store.protectedOutput(completed.runId), /DOCUMENT_REVOKED/);
  assert.throws(() => late.store.listProtectedOutputs(completed.runId), /DOCUMENT_REVOKED/);
  assert.deepEqual(await readFile(join(completed.directory, 'report.md')), bytesBefore);
});
test('16.4 legacy retrieval timing remains unchanged and query metadata is not a Source reference', async (t) => {
  const f = await fixture(t),
    prepared = prepareRetrieval();
  assert.doesNotThrow(() => prepared.extensions[0].validate({ query: '   ' }));
  await assert.rejects(
    prepared.extensions[0].execute({ query: '   ' }),
    /Invalid scoped lexical query/
  );
  const outcome = await run(options(f.store, f.outputRoot, queryGateway()));
  assert.equal(outcome.status, 'completed');
  const value = queryResult(f.store.inspect(outcome.runId));
  assert.equal(value.candidates[0].resultRef, undefined);
  assert.equal(f.store.protectedDependencies(outcome.runId).length, 1);
  const before = f.store.inspect(outcome.runId).rootUsage;
  await assert.rejects(
    run({
      ...options(f.store, f.outputRoot, queryGateway()),
      durable: {
        store: f.store,
        runId: outcome.runId,
        bindings,
        grantId: 'protected-local-fixture'
      },
      allowedTools: ['read_page', 'read_result', 'save_report']
    }),
    /PROTECTED_TOOL_SCOPE/
  );
  assert.deepEqual(f.store.inspect(outcome.runId).rootUsage, before);
  f.store.close();
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'));
  db.exec('DROP TABLE protected_query_facts');
  db.close();
  await assert.rejects(openSession({ directory: f.directory, profile, readOnly: true }), /SCHEMA/);
});
test('16.4 query fact committed before paired checkpoint survives true kill without replay or fabricated success', async (t) => {
  const f = await fixture(t);
  f.store.close();
  const child = fork(
    new URL('./protected-query-child.mjs', import.meta.url),
    [f.directory, f.outputRoot],
    { execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
  );
  const ended = once(child, 'exit');
  let marker;
  try {
    const until = Date.now() + 3000;
    while (Date.now() < until) {
      try {
        marker = JSON.parse(await readFile(join(f.directory, 'query-kill.safe.json')));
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
  const old = await openSession({ directory: f.directory, profile, readOnly: true });
  const state = old.inspect(marker.runId);
  old.close();
  assert.equal(state.snapshot.phase, 'tool-dispatched');
  assert.equal(state.snapshot.messages.filter((m) => m.role === 'tool').length, 0);
  const restored = await openSession({
    directory: f.directory,
    profile,
    clock: () => Math.max(Date.now(), state.leaseUntil + 1),
    leaseMs: 1000
  });
  t.after(() => restored.close());
  const model = queryGateway();
  const outcome = await run({
    ...options(restored, f.outputRoot, model),
    durable: { store: restored, runId: marker.runId, bindings, grantId: 'protected-local-fixture' }
  });
  assert.equal(model.calls, 0);
  assert.equal(outcome.status, 'failed');
  assert.equal(outcome.unknownEffects.length, 1);
  assert.deepEqual(outcome.rootUsage, state.rootUsage);
  assert.equal(facts(f).queries.length, 1);
  assert.equal(facts(f).sources, 0);
});

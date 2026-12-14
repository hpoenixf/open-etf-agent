import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { openSession } from '../src/session/owner.mts';
import {
  DOCUMENT_REVOCATION_PROFILE as profile,
  readFixturePage,
  sha256,
  bindProtectedSource,
  validateProtectedSourceBinding
} from '../src/artifacts/source.mts';
import { createResultStore } from '../src/artifacts/result-store.mts';
import { preparePublication } from '../src/artifacts/publication.mts';
import { run } from '../src/composition/runtime.mts';
const cp = (phase = 'ready', extra = {}) => ({
  schemaVersion: 'runtime-checkpoint@1',
  phase,
  messages: [{ role: 'user', content: 'Synthetic protected source question.' }],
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
const manifests = async () =>
  JSON.parse(
    await readFile(new URL('../fixtures/documents.json', import.meta.url), 'utf8')
  ).documents.map((d) => ({
    schemaVersion: 'protected-document@1',
    documentId: d.id,
    name: d.name,
    version: d.version,
    mediaType: 'text/plain; charset=utf-8',
    pages: d.pages.map((text, i) => ({ page: i + 1, sha256: sha256(text) }))
  }));
async function dir(t) {
  const root = resolve('test-output');
  await mkdir(root, { recursive: true });
  const d = await mkdtemp(join(root, 'document-profile-'));
  t.after(() => rm(d, { recursive: true, force: true }));
  return d;
}
function definition(a) {
  return {
    question: 'Synthetic protected source question.',
    grantId: 'synthetic-local-owner',
    bindings: {
      gateway: {
        mode: 'fixture',
        provider: 'local',
        protocol: 'fixture@1',
        model: 'synthetic',
        version: '1'
      },
      plugins: [],
      adapters: [
        { id: 'document-revocation', version: profile },
        { id: 'publication', version: 'publication@1' }
      ]
    },
    limits: { maxRounds: 4, maxTools: 4, timeoutMs: 10000 },
    rootLimits: { model: 4, tool: 4 },
    deadlineAt: 10000,
    config: {
      allowedDocuments: ['atlas-a', 'atlas-b'],
      documentProtection: { authorityId: a.authorityId, libraryId: a.libraryId },
      publication: 'publication@1'
    }
  };
}
async function fixture(t) {
  const d = await dir(t),
    store = await openSession({ directory: d, profile, clock: () => 100, leaseMs: 1000 });
  t.after(() => store.close());
  const ms = await manifests(),
    a = store.initializeDocumentLibrary(ms),
    def = definition(a);
  const root = store.create({ directory: d, definition: def, snapshot: cp() });
  const claim = store.claim(root.runId, 'fixture-owner');
  const results = await createResultStore({
    directory: d,
    allowedDocuments: ['atlas-a', 'atlas-b']
  });
  const source = await readFixturePage({ documentId: 'atlas-a', page: 1 }),
    ref = await results.add(source);
  return { d, store, ms, a, def, root, claim, source, ref, results };
}
const revoke = (f, id = 'atlas-a') =>
  f.store.revokeDocument({
    authorityId: f.a.authorityId,
    libraryId: f.a.libraryId,
    documentId: id,
    expectedRevision: 1
  });
test('16.1 explicit fresh profile and old schema isolation; Runtime remains disabled', async (t) => {
  const f = await fixture(t);
  assert.equal(f.store.schemaVersion, 4);
  await assert.rejects(openSession({ directory: f.d }), /SCHEMA/);
  await assert.rejects(
    openSession({ directory: f.d, profile: 'ordinary-response@1' }),
    /SCHEMA|PROFILE/
  );
  for (const oldProfile of [undefined, 'ordinary-response@1']) {
    const d = await dir(t);
    const s = await openSession({ directory: d, profile: oldProfile, clock: () => 100 });
    s.close();
    await assert.rejects(openSession({ directory: d, profile }), /SCHEMA/);
  }
  let calls = 0;
  await assert.rejects(
    run({
      question: f.def.question,
      gateway: {
        mode: 'fixture',
        async next() {
          calls++;
          return { kind: 'final', text: 'not permitted' };
        }
      },
      outputRoot: f.d,
      durable: {
        store: f.store,
        runId: f.root.runId,
        bindings: f.def.bindings,
        grantId: f.def.grantId
      },
      limits: f.def.limits,
      allowedDocuments: f.def.config.allowedDocuments,
      publication: true,
      requireReport: false
    }),
    { code: 'DOCUMENT_PROFILE_REQUIRED' }
  );
  assert.equal(calls, 0);
});
test('16.1 exact page manifest and actual ResultStore descriptor agree; foreign/tampered bindings fail', async (t) => {
  const f = await fixture(t);
  const actual = await f.results.resolve(f.source.sourceId);
  assert.equal(actual.resultRef, f.ref.resultRef);
  const bind = bindProtectedSource({
    authority: f.a,
    manifest: f.ms[0],
    source: f.source,
    resultRef: actual.resultRef
  });
  assert.deepEqual(f.claim.bindProtectedSource(f.source, actual.resultRef), bind);
  assert.deepEqual(validateProtectedSourceBinding(bind, f.a, f.ms[0]), bind);
  for (const change of [
    { sourceSha256: '0'.repeat(64) },
    { documentVersion: 'other' },
    { documentManifestHash: '0'.repeat(64) },
    { authorityId: 'foreign' },
    { libraryId: 'foreign' },
    { resultRef: 'result:sha256:' + '0'.repeat(64) }
  ])
    assert.throws(() => validateProtectedSourceBinding({ ...bind, ...change }, f.a, f.ms[0]));
  assert.throws(() =>
    f.claim.bindProtectedSource({ ...f.source, text: f.source.text + 'x' }, actual.resultRef)
  );
  assert.throws(() =>
    f.store.initializeDocumentLibrary(
      [...f.ms].map((m, i) => (i ? m : { ...m, pages: [...m.pages].reverse() }))
    )
  );
});
test('16.1 monotonic CAS revoke survives completion and exact init cannot regrant', async (t) => {
  const f = await fixture(t);
  f.claim.bindProtectedSource(f.source, f.ref.resultRef);
  f.claim.finish(cp('terminal', { status: 'completed' }));
  assert.throws(
    () =>
      f.store.revokeDocument({
        authorityId: f.a.authorityId,
        libraryId: f.a.libraryId,
        documentId: 'atlas-a',
        expectedRevision: 9
      }),
    /REVISION/
  );
  assert.equal(revoke(f).authRevision, 2);
  assert.equal(revoke(f).idempotent, true);
  assert.deepEqual(f.store.initializeDocumentLibrary(f.ms), f.a);
  assert.equal(f.store.inspect(f.root.runId).status, 'completed');
  assert.throws(() => f.store.publication(f.root.runId), /DOCUMENT_REVOKED/);
});
test('16.1 acquired dependencies only grow and revoke blocks original model reservation without spending', async (t) => {
  const f = await fixture(t);
  f.claim.bindProtectedSource(f.source, f.ref.resultRef);
  const other = await readFixturePage({ documentId: 'atlas-b', page: 1 }),
    ref = await f.results.add(other);
  f.claim.bindProtectedSource(other, ref.resultRef);
  f.claim.checkpoint(cp('ready', { host: null }));
  revoke(f);
  const before = f.store.inspect(f.root.runId);
  assert.throws(() => f.claim.reserve('model', cp('model-reserved')), /DOCUMENT_REVOKED/);
  assert.deepEqual(f.store.inspect(f.root.runId).rootUsage, before.rootUsage);
  assert.equal(f.store.inspect(f.root.runId).snapshot.phase, 'ready');
  assert.throws(
    () =>
      f.claim.checkpoint(cp('ready', { fake: { schemaVersion: 'protected-source-binding@1' } })),
    /PROTECTED/
  );
});
test('16.2 protected final Publication requires registered original report, never unchecked text', async (t) => {
  const f = await fixture(t);
  f.claim.bindProtectedSource(f.source, f.ref.resultRef);
  const p = preparePublication({
    runId: f.root.runId,
    rootId: f.root.rootId,
    text: 'Synthetic protected answer.'
  });
  assert.throws(() => f.claim.publish(p), /PROTECTED_REPORT_REQUIRED/);
  assert.equal(f.store.publication(f.root.runId), null);
  revoke(f);
  assert.throws(() => f.claim.publish(p), /DOCUMENT_REVOKED/);
  const db = new DatabaseSync(join(f.d, 'session.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM publication_versions').get().n, 0);
  } finally {
    db.close();
  }
});
test('16.1 separate process commits revoke versus original reserve in both orders', async (t) => {
  for (const first of ['revoke', 'reserve']) {
    const f = await fixture(t);
    f.claim.bindProtectedSource(f.source, f.ref.resultRef);
    if (first === 'reserve') f.claim.reserve('model', cp('model-reserved'));
    const out = execFileSync(
      process.execPath,
      [new URL('./document-revocation-child.mjs', import.meta.url).pathname, f.d, 'atlas-a'],
      { encoding: 'utf8', timeout: 3000 }
    );
    assert.equal(JSON.parse(out).status, 'revoked');
    assert.throws(() => f.claim.reserve('model', cp('model-reserved')), /DOCUMENT_REVOKED/);
    assert.equal(f.store.inspect(f.root.runId).rootUsage.model, first === 'reserve' ? 1 : 0);
  }
});
test('16.1 corrupt or absent policy fails closed on fresh process admission', async (t) => {
  const f = await fixture(t);
  f.store.close();
  const db = new DatabaseSync(join(f.d, 'session.sqlite'));
  db.exec("DELETE FROM document_grants WHERE document_id='atlas-a'");
  db.close();
  await assert.rejects(
    openSession({ directory: f.d, profile, readOnly: true }),
    /CORRUPT_DOCUMENT_GRANT/
  );
});

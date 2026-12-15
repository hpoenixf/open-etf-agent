import { DatabaseSync } from 'node:sqlite';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, readdir, writeFile, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { openSession } from '../src/session/owner.mts';
import {
  DOCUMENT_REVOCATION_PROFILE as profile,
  readFixturePage,
  sha256
} from '../src/artifacts/source.mts';
import { createResultStore } from '../src/artifacts/result-store.mts';
import { openArtifactStore, validateProtectedOutputProof } from '../src/artifacts/store.mts';
import { saveReport } from '../src/artifacts/report.mts';
import { createToolHost } from '../src/tools/host.mts';
import { preparePublication } from '../src/artifacts/publication.mts';
const question = 'Synthetic protected saved Report effect.';
const cp = (phase = 'ready', extra = {}) => ({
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
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-output-'));
  const store = await openSession({ directory, profile, clock: () => 100 });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const docs = JSON.parse(
    await readFile(new URL('../fixtures/documents.json', import.meta.url))
  ).documents;
  const authority = store.initializeDocumentLibrary(
    docs.map((d) => ({
      schemaVersion: 'protected-document@1',
      documentId: d.id,
      name: d.name,
      version: d.version,
      mediaType: 'text/plain; charset=utf-8',
      pages: d.pages.map((s, i) => ({ page: i + 1, sha256: sha256(s) }))
    }))
  );
  const definition = {
    question,
    grantId: 'local-fixture',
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
      requireReport: true,
      allowedDocuments: ['atlas-a', 'atlas-b'],
      documentProtection: { authorityId: authority.authorityId, libraryId: authority.libraryId },
      publication: 'publication@1'
    }
  };
  const root = store.create({ directory, definition, snapshot: cp() }),
    claim = store.claim(root.runId, 'writer');
  const results = await createResultStore({ directory, allowedDocuments: ['atlas-a', 'atlas-b'] }),
    source = await readFixturePage({ documentId: 'atlas-a', page: 1 }),
    ref = await results.add(source),
    dependency = claim.bindProtectedSource(source, ref.resultRef);
  const protection = {
    profile,
    authorityId: authority.authorityId,
    libraryId: authority.libraryId,
    rootId: root.rootId,
    runId: root.runId
  };
  const artifacts = await openArtifactStore({ directory, protection });
  const call = {
    id: 'save-1',
    name: 'save_report',
    arguments: { text: 'A synthetic answer [1].', sourceIds: [source.sourceId] }
  };
  return {
    directory,
    store,
    authority,
    definition,
    root,
    claim,
    source,
    ref,
    dependency,
    protection,
    artifacts,
    call
  };
}
function dispatch(f) {
  f.claim.checkpoint(
    cp('proposal-sealed', {
      messages: [
        { role: 'user', content: question },
        { role: 'assistant', calls: [f.call] }
      ],
      proposal: { kind: 'calls', calls: [f.call] }
    })
  );
  f.claim.reserve(
    'tool',
    cp('tool-dispatched', {
      messages: [
        { role: 'user', content: question },
        { role: 'assistant', calls: [f.call] }
      ],
      usedIds: [f.call.id],
      proposal: { kind: 'calls', calls: [f.call] },
      toolsDispatched: 1
    })
  );
}
const revoke = (f) =>
  f.store.revokeDocument({
    authorityId: f.authority.authorityId,
    libraryId: f.authority.libraryId,
    documentId: 'atlas-a',
    expectedRevision: 1
  });
const save = (f, register = (proof) => f.claim.registerProtectedOutput(proof)) =>
  saveReport({
    directory: f.directory,
    store: f.artifacts,
    text: f.call.arguments.text,
    selected: [f.source],
    resultRefs: [f.ref],
    calculations: [],
    methods: [],
    callId: f.call.id,
    protectedOutput: { dependencies: [f.dependency], register }
  });
function consumed(f, receipt) {
  const result = {
    callId: f.call.id,
    status: 'succeeded',
    dispatched: true,
    value: receipt,
    durationMs: 0
  };
  return cp('result-consumed', {
    messages: [
      { role: 'user', content: question },
      { role: 'assistant', calls: [f.call] },
      { role: 'tool', callId: f.call.id, result }
    ],
    usedIds: [f.call.id],
    proposal: { kind: 'calls', calls: [f.call] },
    cursor: 1,
    toolsDispatched: 1,
    host: {
      schemaVersion: 'tool-host-protected@1',
      protection: f.protection,
      definitionsHash: '0'.repeat(64),
      results: [f.ref],
      methods: [],
      receipt,
      saveAttempted: true
    }
  });
}
test('16.2 protected source payload rejects extra data and full current dependencies remain authoritative', async (t) => {
  const f = await fixture(t);
  assert.deepEqual(
    f.store.consumeProtectedSource(f.root.runId, f.source, f.ref.resultRef),
    f.source
  );
  assert.throws(
    () =>
      f.store.consumeProtectedSource(
        f.root.runId,
        { ...f.source, instruction: 'not hash-bound' },
        f.ref.resultRef
      ),
    /PROTECTED/
  );
  assert.throws(
    () => f.store.consumeProtectedSource(f.root.runId, f.source, 'result:sha256:' + '0'.repeat(64)),
    /UNBOUND/
  );
  revoke(f);
  assert.throws(
    () => f.store.consumeProtectedSource(f.root.runId, f.source, f.ref.resultRef),
    /DOCUMENT_REVOKED/
  );
});
test('protected Host vetoes an unregistered receipt before artifact readback and respects revocation', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  const receipt = await save(f);
  const { runId } = f.root;
  const options = {
    directory: f.directory,
    readOnly: true,
    allowedTools: ['search_pages', 'read_page', 'read_result', 'create_csv', 'save_report'],
    documentAccess: {
      protection: f.protection,
      consume: (source, ref) => f.store.consumeProtectedSource(runId, source, ref),
      dependencies: () => f.store.protectedDependencies(runId),
      output: () => f.store.protectedOutput(runId),
      verifyQuery: (call, value) => f.store.verifyProtectedQueryResult(runId, call, value)
    }
  };
  const restore = { ...(await createToolHost(options)).snapshot(), receipt, saveAttempted: true };
  const cold = await createToolHost({ ...options, restore });
  assert.deepEqual(cold.receipt, receipt);
  const foreign = { ...receipt, artifactId: 'artifact:sha256:' + '0'.repeat(64) };
  await assert.rejects(createToolHost({ ...options, restore: { ...restore, receipt: foreign } }), {
    code: 'RECOVERY_CHECKPOINT_MISMATCH',
    message: 'Protected report registration mismatch'
  });
  revoke(f);
  await assert.rejects(createToolHost({ ...options, restore }), /DOCUMENT_REVOKED/);
});
test('16.2 registered Report is an independent effect; final Publication requires durable paired receipt and rechecks revoke', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  const receipt = await save(f),
    output = f.store.protectedOutput(f.root.runId);
  assert.deepEqual(output.reportReceipt, receipt);
  const p = preparePublication({ runId: f.root.runId, rootId: f.root.rootId, text: 'Final text.' });
  assert.throws(() => f.claim.publish(p), /REPORT_REQUIRED/);
  const proof = await f.artifacts.protectedOutputProof(receipt);
  assert.deepEqual(f.claim.registerProtectedOutput(proof), receipt);
  f.claim.checkpoint({
    ...f.store.inspect(f.root.runId).snapshot,
    host: {
      schemaVersion: 'tool-host-protected@1',
      protection: f.protection,
      definitionsHash: '0'.repeat(64),
      results: [f.ref],
      methods: [],
      receipt,
      saveAttempted: true
    }
  });
  assert.throws(() => f.claim.publish(p), /REPORT_REQUIRED/);
  const wrong = consumed(f, receipt);
  wrong.host.receipt = { ...receipt, sha256: '0'.repeat(64), fileId: 'sha256:' + '0'.repeat(64) };
  f.claim.checkpoint(wrong);
  assert.throws(() => f.claim.publish(p), /REPORT_REQUIRED/);
  f.claim.checkpoint(consumed(f, receipt));
  const publication = f.claim.publish(p);
  assert.equal(f.claim.publish(p).idempotent, true);
  assert.equal(
    f.store.publication(f.root.runId).receipt.bindingHash,
    publication.receipt.bindingHash
  );
  revoke(f);
  assert.throws(() => f.claim.publish(p), /DOCUMENT_REVOKED/);
  assert.throws(() => f.store.protectedOutput(f.root.runId), /DOCUMENT_REVOKED/);
  assert.throws(() => f.store.confirmPublication(publication.receipt), /DOCUMENT_REVOKED/);
});
test('16.2 files succeeded then registration denied retains both file and artifact effects, no registered output', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  let error;
  try {
    await save(f, (proof) => {
      revoke(f);
      return f.claim.registerProtectedOutput(proof);
    });
  } catch (e) {
    error = e;
  }
  assert.equal(error?.code, 'DOCUMENT_REVOKED');
  assert.deepEqual(error.partialPaths, ['report.md', 'manifest.json']);
  assert.deepEqual(
    error.artifactEffects.map((x) => x.kind),
    ['artifact', 'revision']
  );
  const db = new DatabaseSync(join(f.directory, 'session.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM protected_outputs').get().n, 0);
  } finally {
    db.close();
  }
  assert.ok((await readFile(join(f.directory, 'report.md'))).length);
  assert.equal(f.store.inspect(f.root.runId).snapshot.phase, 'tool-dispatched');
  assert.throws(() => f.store.protectedOutput(f.root.runId), /DOCUMENT_REVOKED/);
  for (const name of ['report.md', 'manifest.json']) {
    const f = await fixture(t);
    dispatch(f);
    let registered = 0;
    const proof = f.artifacts.protectedOutputProof;
    f.artifacts.protectedOutputProof = async (receipt) => {
      const value = await proof(receipt);
      await writeFile(join(f.directory, name), 'tampered');
      return value;
    };
    let error;
    try {
      await save(f, (p) => {
        registered++;
        return f.claim.registerProtectedOutput(p);
      });
    } catch (e) {
      error = e;
    }
    assert.equal(error?.code, 'PROTECTED_REPORT_FILE_MISMATCH');
    assert.equal(registered, 0);
    assert.deepEqual(error.partialPaths, ['report.md', 'manifest.json']);
    assert.equal(error.artifactEffects.length, 2);
    assert.equal(f.store.protectedOutput(f.root.runId), null);
  }
});

test('16.2 killed registering process preserves report but no paired success or automatic save replay', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  f.claim.release();
  f.store.close();
  const child = fork(
    new URL('./protected-output-child.mjs', import.meta.url),
    [f.directory, f.root.runId],
    { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
  );
  const ended = once(child, 'exit');
  const watchdog = setTimeout(() => child.kill('SIGKILL'), 3000);
  let receipt;
  try {
    const [message] = await Promise.race([
      once(child, 'message'),
      ended.then(() => {
        throw Error('child exited before registered checkpoint');
      })
    ]);
    assert.equal(message.phase, 'registered-before-paired');
    receipt = message.receipt;
    child.kill('SIGKILL');
    await ended;
    assert.equal(child.signalCode, 'SIGKILL');
  } finally {
    clearTimeout(watchdog);
    if (child.exitCode === null && !child.signalCode) {
      child.kill('SIGKILL');
      await ended;
    }
  }
  const bytes = await readFile(join(f.directory, 'report.md'));
  const reopened = await openSession({ directory: f.directory, profile, clock: () => 2000 });
  try {
    const state = reopened.inspect(f.root.runId);
    assert.equal(state.status, 'active');
    assert.equal(state.snapshot.phase, 'tool-dispatched');
    assert.equal(state.snapshot.messages.filter((m) => m.role === 'tool').length, 0);
    assert.deepEqual(reopened.protectedOutput(f.root.runId).reportReceipt, receipt);
    assert.deepEqual(await readFile(join(f.directory, 'report.md')), bytes);
    const next = reopened.claim(f.root.runId, 'new-writer');
    assert.throws(
      () =>
        next.publish(
          preparePublication({
            runId: f.root.runId,
            rootId: f.root.rootId,
            text: 'Cannot invent completion'
          })
        ),
      /REPORT_REQUIRED/
    );
    next.finish({
      ...state.snapshot,
      phase: 'terminal',
      status: 'failed',
      code: 'RECOVERY_EFFECT_UNKNOWN',
      unknownEffects: [
        { callId: f.call.id, name: 'save_report', status: 'unknown', dispatched: true }
      ]
    });
    assert.equal(reopened.inspect(f.root.runId).status, 'failed');
    assert.deepEqual(reopened.protectedOutput(f.root.runId).reportReceipt, receipt);
    assert.deepEqual(await readFile(join(f.directory, 'report.md')), bytes);
  } finally {
    reopened.close();
  }
});
test('16.2 missing marker and wrong root cannot downgrade protected records to legacy', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  const receipt = await save(f);
  await assert.rejects(openArtifactStore({ directory: f.directory, readOnly: true }), /PROTECTED/);
  await assert.rejects(
    openArtifactStore({
      directory: f.directory,
      readOnly: true,
      protection: { ...f.protection, authorityId: 'foreign' }
    }),
    /PROTECTED/
  );
  await unlink(join(f.directory, 'artifacts/protection.json'));
  await assert.rejects(f.artifacts.read(receipt.artifactId));
  const legacy = await openArtifactStore({ directory: f.directory, readOnly: true });
  await assert.rejects(legacy.read(receipt.artifactId), /mismatch/);
  await assert.rejects(legacy.readRevision(receipt.revisionId), /revision record/);
  await assert.rejects(
    openArtifactStore({ directory: f.directory, readOnly: true, protection: f.protection })
  );
});
test('16.2 marker-only interrupted root remains explicit and no old root can be adopted', async (t) => {
  const f = await fixture(t);
  const d = join(f.directory, 'marker-only');
  await mkdir(d);
  await mkdir(join(d, 'artifacts'));
  await writeFile(
    join(d, 'artifacts/protection.json'),
    JSON.stringify({ schemaVersion: 'protected-artifact-root@1', protection: f.protection }) + '\n'
  );
  await assert.rejects(
    openArtifactStore({ directory: d, readOnly: true, protection: f.protection })
  );
  assert.deepEqual(await readdir(join(d, 'artifacts')), ['protection.json']);
  const old = join(f.directory, 'old');
  await mkdir(old);
  await openArtifactStore({ directory: old });
  await assert.rejects(openArtifactStore({ directory: old, protection: f.protection }));
});
test('16.2 registration validates actual bytes, newline, call identity and full dependency set', async (t) => {
  const f = await fixture(t);
  dispatch(f);
  let original;
  await save(f, (proof) => {
    original = proof;
    return f.claim.registerProtectedOutput(proof);
  });
  assert.deepEqual(
    validateProtectedOutputProof(original, f.protection, [f.dependency]),
    original.output
  );
  for (const bytes of [Buffer.from([255]), Buffer.from([0])]) {
    const hash = sha256(bytes),
      d = {
        ...original.output.reportDescriptor,
        sha256: hash,
        bytes: bytes.length,
        contentPath: 'artifacts/objects/' + hash + '.md'
      };
    d.artifactId =
      'artifact:sha256:' +
      sha256(
        JSON.stringify({
          schemaVersion: d.schemaVersion,
          protection: d.protection,
          sha256: hash,
          format: d.format,
          mediaType: d.mediaType
        })
      );
    const record = JSON.parse(original.revisionBytes);
    delete record.revisionId;
    record.reportId = d.artifactId;
    record.revisionId = 'revision:sha256:' + sha256(JSON.stringify(record));
    const revisionBytes = Buffer.from(JSON.stringify(record) + '\n'),
      receipt = {
        ...original.output.reportReceipt,
        fileId: 'sha256:' + hash,
        sha256: hash,
        bytes: bytes.length,
        artifactId: d.artifactId,
        revisionId: record.revisionId
      };
    const output = {
      ...original.output,
      reportDescriptor: d,
      revisionId: record.revisionId,
      revisionSha256: sha256(revisionBytes),
      reportReceipt: receipt
    };
    assert.throws(() =>
      validateProtectedOutputProof({ output, reportBytes: bytes, revisionBytes }, f.protection, [
        f.dependency
      ])
    );
  }
  for (const wrong of [
    { ...original, reportBytes: Buffer.from('wrong') },
    { ...original, revisionBytes: original.revisionBytes.subarray(0, -1) },
    { ...original, output: { ...original.output, dependenciesHash: '0'.repeat(64) } }
  ])
    assert.throws(() => f.claim.registerProtectedOutput(wrong));
  assert.throws(
    () =>
      f.claim.registerProtectedOutput({
        ...original,
        output: {
          ...original.output,
          reportReceipt: { ...original.output.reportReceipt, operationId: 'different' }
        }
      }),
    /CALL_MISMATCH/
  );
  const b = await readFixturePage({ documentId: 'atlas-b', page: 1 }),
    refs = await createResultStore({ directory: f.directory }),
    ref = await refs.add(b);
  f.claim.bindProtectedSource(b, ref.resultRef);
  assert.throws(() => f.claim.registerProtectedOutput(original), /PROTECTED/);
  assert.deepEqual(f.store.protectedOutput(f.root.runId), original.output);
  f.store.revokeDocument({
    authorityId: f.authority.authorityId,
    libraryId: f.authority.libraryId,
    documentId: 'atlas-b',
    expectedRevision: 1
  });
  assert.throws(() => f.store.protectedOutput(f.root.runId), /DOCUMENT_REVOKED/);
});

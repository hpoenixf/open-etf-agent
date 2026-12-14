import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { openSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import { startReader } from '../src/reader/server.mts';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { assertHostSnapshotVersion, validateProtectedHostSnapshot } from '../src/tools/host.mts';
import { initialize, gateway, options, bindings } from './protected-runtime-fixture.mjs';
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-runtime-'));
  const store = await openSession({ directory, profile, leaseMs: 1000 });
  t.after(async () => {
    store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const a = await initialize(store);
  return { directory, store, a, outputRoot: join(directory, 'runs') };
}
const revoke = (f) =>
  f.store.revokeDocument({
    authorityId: f.a.authorityId,
    libraryId: f.a.libraryId,
    documentId: 'atlas-a',
    expectedRevision: 1
  });
const saved = (f) => f.store.protectedOutput(f.outcome.runId);
async function reader(t, f) {
  const child = fork(
    new URL('./protected-reader-child.mjs', import.meta.url),
    [f.directory, f.outcome.directory, f.outcome.runId],
    { execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
  );
  const ended = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  let message;
  try {
    [message] = await Promise.race([
      once(child, 'message'),
      ended.then(() => {
        throw Error('Reader exited before ready');
      })
    ]);
    assert.equal(message.readOnly, true);
    assert.equal(message.hasClaim, false);
    assert.equal(message.hasRegister, false);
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
    origin: message.origin,
    close() {
      if (!closing)
        closing = (async () => {
          const timeout = setTimeout(() => child.kill('SIGKILL'), 2000);
          try {
            if (child.connected) child.send('close');
            const [code, signal] = await ended;
            assert.equal(code, 0);
            assert.equal(signal, null);
          } finally {
            clearTimeout(timeout);
          }
        })();
      return closing;
    }
  };
  t.after(() => server.close());
  return server;
}
test('16.3 actual protected Runtime consumes read and reread, saves and publishes; Reader GET HEAD uses current proofs', async (t) => {
  const f = await fixture(t),
    model = gateway();
  f.outcome = await run(options(f.store, f.outputRoot, model));
  assert.equal(f.outcome.status, 'completed');
  assert.equal(model.calls, 4);
  assert.equal(f.outcome.toolsDispatched, 3);
  assert.equal(f.outcome.sources.length, 1);
  assert.equal(
    f.store.inspect(f.outcome.runId).snapshot.host.schemaVersion,
    'tool-host-protected@1'
  );
  const output = saved(f);
  assert.deepEqual(output.reportReceipt, f.outcome.receipt);
  const server = await reader(t, f);
  for (const path of [
    '/',
    `/artifacts/${output.reportDescriptor.artifactId}`,
    `/metadata/${output.reportDescriptor.artifactId}`,
    `/revisions/${output.revisionId}`,
    `/sources/${output.revisionId}/0`
  ]) {
    const get = await fetch(server.origin + path);
    assert.equal(get.status, 200);
    const bytes = Buffer.from(await get.arrayBuffer()),
      head = await fetch(server.origin + path, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(bytes.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    if (path.startsWith('/artifacts/'))
      assert.deepEqual(bytes, await readFile(join(f.outcome.directory, 'report.md')));
    if (path.startsWith('/sources/')) assert.equal(bytes.toString(), f.outcome.sources[0].text);
  }
  await server.close();
});
test('16.3 revocation denies first read dispatch and next Main admission without refund or new dispatch', async (t) => {
  for (const point of ['before-read', 'after-result']) {
    const f = await fixture(t);
    let revoked = false;
    const model = gateway({
      before: async (n) => {
        if (point === 'before-read' && n === 1) {
          revoke(f);
          revoked = true;
        }
      }
    });
    let mismatchChecks = 0;
    const original = f.store.claim.bind(f.store);
    const facade = {
      ...f.store,
      claim(...args) {
        const claim = original(...args);
        return {
          ...claim,
          reserve(kind, snapshot) {
            if (
              kind === 'tool' &&
              snapshot.proposal?.calls?.[snapshot.cursor]?.name === 'read_page'
            ) {
              const changed = structuredClone(snapshot);
              changed.proposal.calls[changed.cursor].arguments.documentId = 'atlas-b';
              const before = f.store.inspect(claim.runId).rootUsage;
              assert.throws(() => claim.reserve(kind, changed), /PROTECTED_DISPATCH_MISMATCH/);
              assert.deepEqual(f.store.inspect(claim.runId).rootUsage, before);
              mismatchChecks++;
            }
            return claim.reserve(kind, snapshot);
          }
        };
      }
    };
    const opts = options(facade, f.outputRoot, model);
    if (point === 'after-result')
      opts.durable = {
        ...opts.durable,
        onCheckpoint: ({ phase }) => {
          if (phase === 'result-consumed' && !revoked) {
            revoke(f);
            revoked = true;
          }
        }
      };
    const outcome = await run(opts);
    assert.equal(revoked, true);
    assert.equal(outcome.status, 'failed');
    assert.equal(model.calls, 1);
    assert.equal(outcome.toolsDispatched, point === 'before-read' ? 0 : 1);
    assert.equal(outcome.rootUsage.model, 1);
    assert.equal(outcome.rootUsage.tool, point === 'before-read' ? 0 : 1);
    assert.equal(outcome.answer, '');
    assert.equal(outcome.unknownEffects.length, 0);
    assert.equal(mismatchChecks, 1);
  }
});
test('16.3 completed revocation denies all Reader routes and terminal resumption', async (t) => {
  const f = await fixture(t);
  f.outcome = await run(options(f.store, f.outputRoot, gateway()));
  assert.equal(f.outcome.status, 'completed');
  const output = saved(f),
    server = await reader(t, f);
  revoke(f);
  for (const path of [
    '/',
    `/artifacts/${output.reportDescriptor.artifactId}`,
    `/metadata/${output.reportDescriptor.artifactId}`,
    `/revisions/${output.revisionId}`,
    `/sources/${output.revisionId}/0`
  ])
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(server.origin + path, { method });
      assert.equal(response.status, 404);
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
  const model = gateway();
  await assert.rejects(
    run(
      options(f.store, f.outputRoot, model, {
        durable: {
          store: f.store,
          bindings,
          grantId: 'protected-local-fixture',
          runId: f.outcome.runId
        }
      })
    ),
    /DOCUMENT_REVOKED/
  );
  assert.equal(model.calls, 0);
  await server.close();
});
test('16.3 failed final model does not erase independently registered Report or become success', async (t) => {
  const f = await fixture(t);
  f.outcome = await run(options(f.store, f.outputRoot, gateway({ failFinal: true })));
  assert.equal(f.outcome.status, 'failed');
  assert.equal(f.outcome.code, 'SYNTHETIC_MODEL_FAILURE');
  assert.equal(f.store.publication(f.outcome.runId), null);
  const output = saved(f),
    server = await reader(t, f);
  assert.equal(
    (await fetch(server.origin + `/artifacts/${output.reportDescriptor.artifactId}`)).status,
    200
  );
  revoke(f);
  assert.equal((await fetch(server.origin + '/')).status, 404);
  await server.close();
});
test('16.3 actual Runtime after two kill slots retains unknown and durable facts without tool model or save replay', async (t) => {
  for (const point of ['acquired', 'registered']) {
    const f = await fixture(t);
    f.store.close();
    const child = fork(
      new URL('./protected-runtime-child.mjs', import.meta.url),
      [f.directory, f.outputRoot, point],
      { execArgv: [], stdio: 'ignore' }
    );
    const ended = once(child, 'exit');
    let mark;
    const limit = Date.now() + 3000;
    try {
      while (Date.now() < limit && !mark) {
        try {
          mark = JSON.parse(await readFile(join(f.directory, 'kill-point.safe.json')));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (!mark) {
          if (child.exitCode !== null) throw Error('Child exited before kill slot');
          await new Promise((r) => setTimeout(r, 10));
        }
      }
      assert.equal(mark?.phase, point);
      child.kill('SIGKILL');
      await ended;
      assert.equal(child.signalCode, 'SIGKILL');
    } finally {
      if (child.exitCode === null && !child.signalCode) {
        child.kill('SIGKILL');
        await ended;
      }
    }
    const observer = await openSession({ directory: f.directory, profile });
    const old = observer.inspect(mark.runId);
    observer.close();
    const store = await openSession({
      directory: f.directory,
      profile,
      clock: () => Math.max(Date.now(), old.leaseUntil + 1)
    });
    t.after(() => store.close());
    assert.equal(old.snapshot.phase, 'tool-dispatched');
    assert.equal(store.protectedDependencies(mark.runId).length, 1);
    const before =
      point === 'registered' ? await readFile(join(mark.directory, 'report.md')) : null;
    const model = gateway();
    const outcome = await run(
      options(store, f.outputRoot, model, {
        durable: { store, bindings, grantId: 'protected-local-fixture', runId: mark.runId }
      })
    );
    assert.equal(outcome.status, 'failed');
    assert.equal(model.calls, 0);
    assert.equal(outcome.unknownEffects.length, 1);
    assert.equal(outcome.unknownEffects[0].dispatched, true);
    assert.equal(outcome.rootUsage.model, old.rootUsage.model);
    assert.equal(outcome.rootUsage.tool, old.rootUsage.tool);
    assert.equal(store.protectedDependencies(mark.runId).length, 1);
    if (before) {
      assert.deepEqual(await readFile(join(mark.directory, 'report.md')), before);
      assert.ok(store.protectedOutput(mark.runId));
      assert.equal(store.inspect(mark.runId).snapshot.host.saveAttempted, true);
    }
    store.close();
  }
});
test('16.3 protected snapshot and every Reader route refuse downgrade marker removal and forged payload', async (t) => {
  const f = await fixture(t);
  f.outcome = await run(options(f.store, f.outputRoot, gateway()));
  assert.equal(f.outcome.status, 'completed');
  const state = f.store.inspect(f.outcome.runId),
    host = state.snapshot.host,
    output = saved(f);
  assert.throws(() => assertHostSnapshotVersion(host));
  assert.throws(() =>
    validateProtectedHostSnapshot({ ...host, schemaVersion: 'tool-host@2' }, host.protection)
  );
  assert.throws(() =>
    validateProtectedHostSnapshot(
      {
        ...host,
        results: host.results.map((ref) => ({
          ...ref,
          extra: { schemaVersion: 'document-authority@1' }
        }))
      },
      host.protection
    )
  );
  assert.throws(() =>
    validateProtectedHostSnapshot(
      { ...host, receipt: { ...host.receipt, extra: { schemaVersion: 'document-authority@1' } } },
      host.protection
    )
  );
  assert.throws(() =>
    validateProtectedHostSnapshot(
      { ...host, receipt: { ...host.receipt, artifactId: [host.receipt.artifactId] } },
      host.protection
    )
  );
  assert.throws(() =>
    validateProtectedHostSnapshot(
      {
        ...host,
        results: host.results.map((ref) => ({ ...ref, recordSha256: [ref.recordSha256] }))
      },
      host.protection
    )
  );
  assert.throws(() =>
    validateProtectedHostSnapshot(
      { ...host, protection: { ...host.protection, libraryId: 'foreign' } },
      host.protection
    )
  );
  const artifacts = await openArtifactStore({
      directory: f.outcome.directory,
      readOnly: true,
      protection: host.protection
    }),
    proof = await artifacts.protectedOutputProof(output.reportReceipt);
  assert.throws(() =>
    f.store.readProtectedOutput(
      f.outcome.runId,
      { kind: 'metadata', artifactId: output.reportDescriptor.artifactId, extra: 'body' },
      proof
    )
  );
  assert.throws(() =>
    f.store.readProtectedOutput(
      f.outcome.runId,
      { kind: 'report', artifactId: output.reportDescriptor.artifactId },
      { ...proof, reportBytes: Buffer.from('forged') }
    )
  );
  await assert.rejects(startReader({ directory: f.outcome.directory }));
  const server = await reader(t, f);
  await unlink(join(f.outcome.directory, 'artifacts/protection.json'));
  for (const path of [
    '/',
    `/artifacts/${output.reportDescriptor.artifactId}`,
    `/metadata/${output.reportDescriptor.artifactId}`,
    `/revisions/${output.revisionId}`,
    `/sources/${output.revisionId}/0`
  ])
    for (const method of ['GET', 'HEAD']) {
      const response = await fetch(server.origin + path, { method });
      assert.equal(response.status, 404);
      assert.equal((await response.arrayBuffer()).byteLength, 0);
    }
  await server.close();
});

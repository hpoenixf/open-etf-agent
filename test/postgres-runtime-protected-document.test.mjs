import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import workers from 'node:worker_threads';
import pg from 'pg';
import { openNativePostgresSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile, sha256 } from '../src/artifacts/source.mts';
import { run } from '../src/composition/runtime.mts';
import { startReader } from '../src/reader/server.mts';
import { encodeCsv, openArtifactStore } from '../src/artifacts/store.mts';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import { options } from './protected-runtime-fixture.mjs';
import { queryGateway } from './protected-query-fixture.mjs';
import { csvGateway, rows } from './protected-csv-fixture.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const enabled = { skip: !connectionString && 'requires isolated PostgreSQL', timeout: 35000 };

async function fixture(t) {
  const worker = workers.Worker;
  t.mock.method(
    workers,
    'Worker',
    class extends worker {
      constructor(source, ...rest) {
        assert.notEqual(
          String(source).endsWith('/postgres-client-worker.mjs'),
          true,
          'legacy PG Worker'
        );
        super(source, ...rest);
      }
    }
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  t.mock.method(Atomics, 'wait', () => assert.fail('protected path used synchronous PG'));
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/pg-protected-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const postgres = {
    connectionString,
    workspace: 'protected-' + randomUUID(),
    namespace: 'session'
  };
  const open = ({ readOnly = false } = {}) =>
    openNativePostgresSession({ directory, profile, postgres, readOnly, leaseMs: 15000 });
  const store = await open();
  t.after(() => store.close());
  const docs = JSON.parse(
    await readFile(new URL('../fixtures/documents.json', import.meta.url))
  ).documents;
  const manifests = docs.map((doc) => ({
    schemaVersion: 'protected-document@1',
    documentId: doc.id,
    name: doc.name,
    version: doc.version,
    mediaType: 'text/plain; charset=utf-8',
    pages: doc.pages.map((text, i) => ({ page: i + 1, sha256: sha256(text) }))
  }));
  const authority = await store.initializeDocumentLibraryAsync(manifests);
  assert.deepEqual(await store.initializeDocumentLibraryAsync(manifests), authority);
  const revoke = (expectedRevision = 1) =>
    store.revokeDocumentAsync({
      authorityId: authority.authorityId,
      libraryId: authority.libraryId,
      documentId: 'atlas-a',
      expectedRevision
    });
  const opts = (model, durable = {}) => {
    const original = options(store, join(directory, 'runs'), model);
    return {
      ...original,
      durable: { ...original.durable, checkpointAccess: 'postgres-async@1', ...durable }
    };
  };
  const reader = async (outcome, readStore) => {
    const server = await startReader({
      directory: outcome.directory,
      protectedContext: { store: readStore, runId: outcome.runId }
    });
    t.after(() => server.close());
    return server;
  };
  return { directory, postgres, store, authority, revoke, opts, open, reader };
}

function resourcePaths(output) {
  return [
    '/',
    '/artifacts/' + output.reportDescriptor.artifactId,
    '/metadata/' + output.reportDescriptor.artifactId,
    '/revisions/' + output.revisionId,
    '/sources/' + output.revisionId + '/0'
  ];
}

test(
  'native v4 Runtime writes exact proof; same-scope Reader stays responsive while writer waits; cold reads never dispatch',
  enabled,
  async (t) => {
    const f = await fixture(t);
    const model = queryGateway();
    const out = await run(f.opts(model));
    assert.equal(out.status, 'completed', out.code);
    assert.equal(model.calls, 5);
    assert.equal(out.toolsDispatched, 4);
    assert.equal(out.sources.length, 1);
    const saved = await f.store.inspectAsync(out.runId);
    const search = saved.snapshot.messages.find((m) => m.callId === 'query-a').result.value;
    assert.equal(search.acquired, false);
    assert.ok(search.candidates.length);
    assert.ok(
      search.candidates.every(
        (hint) => Object.keys(hint).sort().join(',') === 'documentId,page,score'
      )
    );
    const output = await f.store.protectedOutputAsync(out.runId);
    assert.deepEqual(output.reportReceipt, out.receipt);
    assert.deepEqual(
      await f.store
        .protectedDependenciesAsync(out.runId)
        .then((deps) => deps.map((d) => d.resultRef)),
      out.resultRefs.map((r) => r.resultRef)
    );
    const artifacts = await openArtifactStore({
      directory: out.directory,
      readOnly: true,
      protection: {
        profile,
        ...saved.definition.config.documentProtection,
        runId: out.runId,
        rootId: out.rootId
      }
    });
    const proof = await artifacts.protectedOutputProof(output.reportReceipt);
    await assert.rejects(
      f.store.readProtectedOutputAsync(
        out.runId,
        {
          kind: 'report',
          artifactId: output.reportDescriptor.artifactId
        },
        { ...proof, reportBytes: Buffer.from('different synthetic bytes') }
      ),
      { code: 'INVALID_PROTECTED_OUTPUT' }
    );
    const other = await openNativePostgresSession({
      directory: f.directory,
      profile,
      postgres: { ...f.postgres, workspace: f.postgres.workspace + '-other' }
    });
    t.after(() => other.close());
    await assert.rejects(other.protectedOutputAsync(out.runId), { code: 'UNKNOWN_RUN' });
    f.store.close();
    const cold = await f.open();
    t.after(() => cold.close());
    const idle = { mode: 'fixture', next: () => assert.fail('terminal reopen must not dispatch') };
    const reopened = await run(f.opts(idle, { store: cold, runId: out.runId }));
    assert.deepEqual(reopened.receipt, out.receipt);
    assert.deepEqual(reopened.rootUsage, out.rootUsage);
    const readStore = await f.open({ readOnly: true });
    t.after(() => readStore.close());
    assert.equal(readStore.revokeDocumentAsync, undefined);
    assert.equal(readStore.documentAuthorityAsync, undefined);
    assert.equal(readStore.claimAsync, undefined);
    const server = await f.reader(out, readStore);
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    let writer;
    t.after(async () => {
      await blocker.end();
      await writer?.catch(() => {});
    });
    const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
    await blocker.query('BEGIN');
    await blocker.query(POSTGRES_SCOPE_LOCK, [
      postgresScopeLockKey(postgresOwnerScope(f.postgres, 'session'))
    ]);
    let settled = false;
    writer = cold
      .revokeDocumentAsync({
        authorityId: f.authority.authorityId,
        libraryId: f.authority.libraryId,
        documentId: 'atlas-a',
        expectedRevision: 1
      })
      .finally(() => {
        settled = true;
      });
    // Prove that the other request actually reached the advisory-lock wait.
    for (let i = 0; i < 100; i++) {
      await blocker.query('SELECT pg_stat_clear_snapshot()');
      if (
        (
          await blocker.query(
            "SELECT 1 FROM pg_stat_activity WHERE usename=current_user AND wait_event='advisory' AND $1=ANY(pg_blocking_pids(pid))",
            [pid]
          )
        ).rowCount
      )
        break;
      await delay(15);
      if (i === 99) assert.fail('writer did not contend for PostgreSQL lock');
    }
    const paths = resourcePaths(output);
    for (const path of paths) {
      const response = await fetch(server.origin + path, { signal: AbortSignal.timeout(1500) });
      assert.equal(response.status, 200, path);
      if (path === paths[1])
        assert.deepEqual(
          Buffer.from(await response.arrayBuffer()),
          await readFile(join(out.directory, 'report.md'))
        );
      else if (path === paths[4]) assert.equal(await response.text(), out.sources[0].text);
      else await response.arrayBuffer();
      const head = await fetch(server.origin + path, {
        method: 'HEAD',
        signal: AbortSignal.timeout(1500)
      });
      assert.equal(head.status, 200, path);
      assert.equal((await head.arrayBuffer()).byteLength, 0);
    }
    assert.equal(settled, false, 'read must finish before blocked writer releases');
    await blocker.query('COMMIT');
    assert.deepEqual(await writer, {
      documentId: 'atlas-a',
      status: 'revoked',
      authRevision: 2,
      idempotent: false
    });
    for (const path of paths)
      for (const method of ['GET', 'HEAD']) {
        const response = await fetch(server.origin + path, { method });
        assert.equal(response.status, 404, method + ' ' + path);
        assert.equal((await response.arrayBuffer()).byteLength, 0);
      }
    await assert.rejects(run(f.opts(idle, { store: cold, runId: out.runId })), {
      code: 'DOCUMENT_REVOKED'
    });
    assert.ok((await readdir(f.directory)).every((name) => !name.includes('sqlite')));
  }
);

test(
  'revocation wins before protected tool dispatch and at Reader final proof check',
  enabled,
  async (t) => {
    const f = await fixture(t);
    await assert.rejects(f.revoke(9), { code: 'DOCUMENT_REVISION_MISMATCH' });
    const out = await run(f.opts(queryGateway()));
    assert.equal(out.status, 'completed', out.code);
    const output = await f.store.protectedOutputAsync(out.runId);
    let revocations = 0;
    const realRead = f.store.readProtectedOutputAsync.bind(f.store);
    const duringProof = {
      ...f.store,
      async readProtectedOutputAsync(runId, req, proof) {
        assert.deepEqual(proof.output.reportReceipt, output.reportReceipt);
        assert.ok(Buffer.isBuffer(proof.reportBytes));
        const receipt = await f.revoke();
        assert.equal(receipt.idempotent, revocations++ > 0);
        return realRead(runId, req, proof);
      }
    };
    const server = await f.reader(out, duringProof);
    const response = await fetch(server.origin + resourcePaths(output)[1]);
    assert.equal(response.status, 404);
    assert.equal((await response.arrayBuffer()).byteLength, 0);
    assert.equal(revocations, 1);
    let hints;
    const model = queryGateway({
      query: '120 exports offline',
      before(n, request) {
        if (n === 2) hints = request.messages.find((m) => m.role === 'tool').result.value;
      }
    });
    const stopped = await run(f.opts(model));
    assert.equal(stopped.status, 'failed');
    assert.equal(stopped.code, 'TOOL_REJECTED');
    const stoppedRun = await f.store.inspectAsync(stopped.runId);
    const denial =
      stoppedRun.snapshot.messages.find((m) => m.callId === 'read-a')?.result ??
      stoppedRun.snapshot.result;
    assert.equal(denial?.error, 'DOCUMENT_REVOKED');
    assert.equal(denial?.dispatched, false);
    assert.equal(stopped.answer, '');
    assert.equal(model.calls, 2);
    assert.equal(stopped.rootUsage.model, 2);
    assert.equal(stopped.rootUsage.tool, 1, 'revoked read was not charged');
    assert.equal(stopped.toolsDispatched, 1);
    assert.deepEqual(stopped.unknownEffects, []);
    assert.equal(hints.acquired, false);
    assert.ok(hints.candidates.every((c) => c.documentId !== 'atlas-a'));
    assert.equal(await f.store.protectedOutputAsync(stopped.runId), null);
  }
);

test(
  'a cancelled v4 fence cannot write a protected query, source, or report through a cached claim',
  enabled,
  async (t) => {
    const f = await fixture(t);
    let revokedClaimChecks = 0;
    const nativeClaim = f.store.claimAsync.bind(f.store);
    const facade = {
      ...f.store,
      async claimAsync(id, owner) {
        const claim = await nativeClaim(id, owner);
        return Object.create(claim, {
          queryProtectedPagesAsync: {
            async value(...args) {
              const state = await f.store.cancelAsync(id);
              assert.equal(state.status, 'cancelled');
              assert.equal(state.fence, claim.fence);
              await assert.rejects(claim.bindProtectedSourceAsync({}, 'ignored'), {
                code: 'RUN_CANCELLED'
              });
              await assert.rejects(claim.registerProtectedOutputAsync({}), {
                code: 'RUN_CANCELLED'
              });
              revokedClaimChecks++;
              return claim.queryProtectedPagesAsync(...args);
            }
          }
        });
      }
    };
    const model = queryGateway();
    const out = await run(f.opts(model, { store: facade }));
    assert.equal(revokedClaimChecks, 1);
    assert.equal(out.status, 'cancelled');
    assert.equal(out.answer, '');
    assert.equal(model.calls, 1);
    const state = await f.store.inspectAsync(out.runId);
    assert.equal(state.rootUsage.tool, 1, 'acknowledged reservation is retained');
    await assert.rejects(
      f.store.verifyProtectedQueryResultAsync(
        out.runId,
        {
          id: 'query-a',
          name: 'search_pages',
          arguments: { query: '120' }
        },
        { candidates: [], acquired: false }
      ),
      { code: 'PROTECTED_QUERY_UNBOUND' }
    );
    assert.deepEqual(await f.store.protectedDependenciesAsync(out.runId), []);
    assert.equal(await f.store.protectedOutputAsync(out.runId), null);
  }
);

test(
  'native v4 CSV attachment retains exact bytes and shares the parent report revocation gate',
  enabled,
  async (t) => {
    const f = await fixture(t);
    const out = await run(f.opts(csvGateway()));
    assert.equal(out.status, 'completed', out.code);
    const output = await f.store.protectedOutputAsync(out.runId);
    assert.equal(output.attachmentDescriptors.length, 1);
    const descriptor = output.attachmentDescriptors[0];
    const server = await f.reader(out, f.store);
    const resource = '/artifacts/' + descriptor.artifactId;
    const metadata = '/metadata/' + descriptor.artifactId;
    const response = await fetch(server.origin + resource);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('etag'), '"' + descriptor.sha256 + '"');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), Buffer.from(encodeCsv(rows)));
    assert.equal((await fetch(server.origin + metadata, { method: 'HEAD' })).status, 200);
    await f.revoke();
    for (const path of [resource, metadata])
      for (const method of ['GET', 'HEAD']) {
        const denied = await fetch(server.origin + path, { method });
        assert.equal(denied.status, 404);
        assert.equal((await denied.arrayBuffer()).byteLength, 0);
      }
  }
);

test(
  'protected reads and writes keep their original authorities without caching revocation results',
  enabled,
  async (t) => {
    const f = await fixture(t);
    const reads = [
      'documentAuthorityAsync',
      'consumeProtectedSourceAsync',
      'protectedDependenciesAsync',
      'protectedOutputAsync',
      'verifyProtectedQueryResultAsync'
    ];
    const writes = [
      'bindProtectedSourceAsync',
      'registerProtectedOutputAsync',
      'queryProtectedPagesAsync'
    ];
    const model = queryGateway();
    let redirected = 0;
    const forbidden = () => {
      redirected++;
      assert.fail('a protected operation changed authority or used a synchronous method');
    };
    function attempt(missing) {
      let writer;
      const store = {
        ...f.store,
        async claimAsync(...args) {
          const original = await f.store.claimAsync(...args);
          writer = { ...original };
          for (const name of writes) {
            writer[name.slice(0, -5)] = forbidden;
            if (name === missing) writer[name] = undefined;
          }
          return writer;
        }
      };
      for (const name of reads) {
        store[name.slice(0, -5)] = forbidden;
        if (name === missing) store[name] = undefined;
      }
      return run(
        f.opts(model, {
          store,
          onClaim() {
            for (const name of reads) store[name] = forbidden;
            for (const name of writes) writer[name] = forbidden;
          }
        })
      );
    }
    for (const missing of [...reads, ...writes]) {
      await assert.rejects(attempt(missing), { code: 'ASYNC_CHECKPOINT_UNAVAILABLE' });
    }
    assert.equal(model.calls, 0);
    const out = await attempt();
    assert.equal(redirected, 0);
    assert.equal(out.status, 'completed', out.code);
    assert.deepEqual(out.rootUsage, { model: 5, tool: 4 });
    assert.deepEqual((await f.store.protectedOutputAsync(out.runId)).reportReceipt, out.receipt);
    await f.revoke();
    const cold = await f.open();
    t.after(() => cold.close());
    await assert.rejects(run(f.opts(model, { store: cold, runId: out.runId })), {
      code: 'DOCUMENT_REVOKED'
    });
    assert.equal(model.calls, 5);
  }
);

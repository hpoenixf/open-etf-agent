import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import { preparePublication, PUBLICATION_BINDING } from '../src/artifacts/publication.mts';
import { readAdmissionReservation } from '../src/admission/reservation.mts';
import { cancelSessionRunAsync } from '../src/session/cancellation.mts';
import { admissionTransitionStatement } from '../src/admission/transition.mts';
import {
  runPostgresDispatchProof,
  runPostgresScopeTransaction,
  withExistingPostgresSession,
  withPostgresDispatchProof,
  withPostgresRuntimeScope
} from '../src/postgres/async-transaction.mts';

import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { resolve } from 'node:path';
import { cancelExistingPostgresSession, openSession } from '../src/session/owner.mts';
import { createSharedAdmission } from '../src/admission/owner.mts';
import {
  postgresOwnerScope,
  postgresScopeLockKey,
  POSTGRES_SCOPE_LOCK
} from '../src/postgres/owner-scope.mts';
import { run, validateRuntimeCheckpoint } from '../src/composition/runtime.mts';
import { DOCUMENT_REVOCATION_PROFILE } from '../src/artifacts/source.mts';
import { readProtectedSessionViewAsync } from '../src/session/protected-view.mts';
import { gateway, initialize, options as protectedOptions } from './protected-runtime-fixture.mjs';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const realDatabase = {
  skip: !connectionString && 'requires a disposable PostgreSQL runtime role',
  timeout: 20000
};
const scopeId = () => randomBytes(32).toString('hex');
const insert = (tx, profile) =>
  tx.query("INSERT INTO owner_bindings(kind, profile_version) VALUES ('session', $1)", [profile]);
const rows = async (tx) =>
  (await tx.query('SELECT scope, profile_version FROM owner_bindings ORDER BY scope')).rows;

test(
  'generic PostgreSQL owner opening waits for a fresh Session lock without blocking Admission',
  realDatabase,
  async (t) => {
    const postgres = { connectionString, workspace: scopeId(), namespace: 'session-a' };
    const key = postgresScopeLockKey(postgresOwnerScope(postgres, 'session'));
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    let pending, owner, admission;
    try {
      await blocker.query('BEGIN');
      await blocker.query(POSTGRES_SCOPE_LOCK, [key]);
      const {
        rows: [{ pid }]
      } = await blocker.query('SELECT pg_backend_pid() AS pid');
      const guard = t.mock.method(Atomics, 'wait', () => {
        throw new Error('synchronous owner opening');
      });
      // Releasing the lock requires progress on this very event loop.
      pending = openSession({ directory: 'unused-postgres-directory', postgres });
      pending.catch(() => {});
      const until = Date.now() + 3000;
      let waiting = false;
      do {
        // pg_blocking_pids reads lock manager state even across transactions.
        waiting = (
          await blocker.query(
            'SELECT EXISTS (SELECT FROM pg_locks WHERE NOT granted AND $1 = ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
        if (!waiting) await delay(10);
      } while (!waiting && Date.now() < until);
      assert.equal(waiting, true);
      admission = await createSharedAdmission({
        directory: 'unused-postgres-directory',
        routeId: 'route-b',
        postgres: { ...postgres, namespace: 'route-b' }
      });
      await blocker.query('ROLLBACK');
      owner = await pending;
      assert.equal(guard.mock.callCount(), 0);
      guard.mock.restore();
      assert.equal(owner.schemaVersion, 2);
      assert.deepEqual((await admission.snapshot()).requests, []);
      const closing = t.mock.method(Atomics, 'wait', () => {
        throw new Error('synchronous owner close');
      });
      owner.close();
      admission.close();
      assert.equal(closing.mock.callCount(), 0);
    } finally {
      await blocker.end();
      (owner ?? (await pending?.catch(() => undefined)))?.close();
      admission?.close();
    }
  }
);

test(
  'PostgreSQL scope B commits while scope A is waiting on a real lock in the same Node process',
  realDatabase,
  async () => {
    const a = scopeId();
    const b = scopeId();
    const blocker = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    const observer = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    await blocker.connect();
    let waitingWrite;
    try {
      await observer.connect();
      const [{ pid: blockerPid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
      await blocker.query('BEGIN');
      const aKey = Buffer.from(a.slice(0, 16), 'hex').readBigInt64BE().toString();
      await blocker.query('SELECT pg_advisory_xact_lock($1::bigint)', [aKey]);
      waitingWrite = withPostgresRuntimeScope(connectionString, { scope: a }, (tx) =>
        insert(tx, 2)
      ).then(
        () => ({}),
        (error) => ({ error })
      );
      async function separateScopeIsBlocked() {
        const waiting = await observer.query(
          `SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity w
        WHERE $1::integer = ANY(pg_blocking_pids(w.pid))
      ) AS value`,
          [blockerPid]
        );
        return waiting.rows[0].value;
      }
      const until = Date.now() + 3000;
      let observed = await separateScopeIsBlocked();
      while (!observed && Date.now() < until) {
        await delay(15);
        observed = await separateScopeIsBlocked();
      }
      assert.equal(
        observed,
        true,
        'the first connection is blocked in PostgreSQL, not merely queued in JavaScript'
      );
      const second = await withPostgresRuntimeScope(connectionString, { scope: b }, async (tx) => {
        await insert(tx, 3);
        return rows(tx);
      });
      assert.deepEqual(second, [{ scope: b, profile_version: 3 }]);
      assert.equal(await separateScopeIsBlocked(), true, 'B committed before A was released');
      assert.deepEqual(
        await withPostgresRuntimeScope(connectionString, { scope: b, readOnly: true }, rows),
        second
      );
    } finally {
      try {
        await blocker.query('ROLLBACK');
      } finally {
        await Promise.all([blocker.end(), observer.end()]);
      }
    }
    assert.deepEqual(await waitingWrite, {});
    assert.deepEqual(
      await withPostgresRuntimeScope(connectionString, { scope: a, readOnly: true }, rows),
      [{ scope: a, profile_version: 2 }]
    );
  }
);

test(
  'an aborted async scope leaves no committed binding on a fresh connection',
  realDatabase,
  async () => {
    const scope = scopeId();
    await assert.rejects(
      withPostgresRuntimeScope(connectionString, { scope }, async (tx) => {
        await insert(tx, 2);
        throw new Error('fixture rollback');
      }),
      { message: 'fixture rollback' }
    );
    assert.deepEqual(
      await withPostgresRuntimeScope(connectionString, { scope, readOnly: true }, rows),
      []
    );
  }
);

test(
  'paired async proof uses the existing ticket update; rollback and a stale fence leave the admitted ticket unchanged',
  realDatabase,
  async () => {
    const session = { workspace: scopeId(), namespace: 'runs', connectionString };
    const admission = { ...session, namespace: 'route' };
    const scopeFor = (binding, kind) =>
      createHash('sha256')
        .update(JSON.stringify([binding.workspace, kind, binding.namespace]))
        .digest('hex');
    const sessionScope = scopeFor(session, 'session');
    const routeScope = scopeFor(admission, 'admission');
    const ticket = scopeId();
    const now = Date.now();

    await withPostgresRuntimeScope(connectionString, { scope: sessionScope }, (tx) =>
      insert(tx, 2)
    );
    await withPostgresRuntimeScope(connectionString, { scope: routeScope }, async (tx) => {
      await tx.query("INSERT INTO owner_bindings(kind, profile_version) VALUES ('admission', 1)");
      await tx.query(
        `INSERT INTO requests
        (request_id, reservation_id, root_id, run_id, model_ordinal, round, input_hash, owner, fence,
          deadline_at, state, created_at, updated_at)
        VALUES ($1, $2, 'synthetic-root', 'synthetic-run', 1, 1, $3, 'fixture-owner', 7, $4, 'admitted', $5, $5)`,
        [ticket, 'fixture-reservation', 'b'.repeat(64), now + 30000, now]
      );
    });

    const read = async (tx, tables) => {
      assert.ok(tables.includes('runs') && tables.includes('requests'));
      assert.deepEqual(await rows(tx), [{ scope: sessionScope, profile_version: 2 }]);
      assert.equal((await tx.query('SELECT request_id FROM requests')).rowCount, 0);
      return { owner: 'fixture-owner', fence: 7, reservationId: 'fixture-reservation' };
    };
    const apply = async (tx, proof, patch = {}) => {
      const at = Date.now();
      const { sql, params } = admissionTransitionStatement({
        requestId: ticket,
        from: 'admitted',
        to: 'dispatched',
        updatedAt: at,
        deadlineCutoff: at,
        ...proof,
        ...patch
      });
      return (await tx.query(sql, params)).rowCount;
    };
    const state = () =>
      withPostgresRuntimeScope(
        connectionString,
        { scope: routeScope, readOnly: true },
        async (tx) =>
          (await tx.query('SELECT state FROM requests WHERE request_id=$1', [ticket])).rows[0]
            ?.state
      );

    await assert.rejects(
      withPostgresDispatchProof(session, admission, read, async (tx, proof) => {
        assert.equal(await apply(tx, proof), 1);
        throw new Error('fixture interrupted before commit');
      }),
      { message: 'fixture interrupted before commit' }
    );
    assert.equal(await state(), 'admitted');
    assert.equal(
      await withPostgresDispatchProof(session, admission, read, (tx, proof) =>
        apply(tx, proof, { fence: 6 })
      ),
      0
    );
    assert.equal(await state(), 'admitted');
    assert.equal(
      await withPostgresDispatchProof(session, admission, read, (tx, proof) => apply(tx, proof)),
      1
    );
    assert.equal(await state(), 'dispatched');
    assert.equal(
      await withPostgresDispatchProof(session, admission, read, (tx, proof) => apply(tx, proof)),
      0,
      'the same admitted ticket cannot transition twice'
    );
  }
);

test(
  'paired dispatch waits for async root cancellation and refuses the now-stale reservation',
  realDatabase,
  async () => {
    const session = { workspace: scopeId(), namespace: 'runs', connectionString };
    const admission = { ...session, namespace: 'route' };
    const scopeFor = (binding, kind) =>
      createHash('sha256')
        .update(JSON.stringify([binding.workspace, kind, binding.namespace]))
        .digest('hex');
    const sessionScope = scopeFor(session, 'session');
    const routeScope = scopeFor(admission, 'admission');
    const root = 'fixture-cancel-root';
    const ticket = scopeId();
    const hash = 'c'.repeat(64);
    const deadline = Date.now() + 30000;

    await withPostgresRuntimeScope(connectionString, { scope: sessionScope }, async (tx) => {
      await insert(tx, 2);
      await tx.query(
        `INSERT INTO roots (root_id, grant_id, model_limit, tool_limit, model_used, deadline_at)
      VALUES ($1, 'fixture-grant', 2, 2, 1, $2)`,
        [root, deadline]
      );
      const snapshot = JSON.stringify({ phase: 'model-reserved', rounds: 1, working: { hash } });
      await tx.query(
        `INSERT INTO runs (run_id, root_id, directory, definition, snapshot, owner, fence, lease_until, created_at)
      VALUES ($1, $1, 'fixture-directory', '{}', $2, 'fixture-owner', 7, $3, $4)`,
        [root, snapshot, deadline, Date.now()]
      );
    });
    await withPostgresRuntimeScope(connectionString, { scope: routeScope }, async (tx) => {
      await tx.query("INSERT INTO owner_bindings(kind, profile_version) VALUES ('admission', 1)");
      await tx.query(
        `INSERT INTO requests
      (request_id, reservation_id, root_id, run_id, model_ordinal, round, input_hash, owner, fence,
        deadline_at, state, created_at, updated_at)
      VALUES ($1,'fixture-reservation',$2,$2,1,1,$3,'fixture-owner',7,$4,'admitted',$5,$5)`,
        [ticket, root, hash, deadline, Date.now()]
      );
    });

    const dispatch = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    const cancel = new pg.Client({ connectionString, connectionTimeoutMillis: 5000 });
    const read = async (tx) => {
      const {
        rows: [state]
      } = await tx.query(
        `SELECT r.run_id, r.root_id, r.status, r.owner, r.fence, r.snapshot,
      r.lease_until, q.status AS root_status, q.model_used FROM runs r
      JOIN roots q ON q.root_id=r.root_id WHERE r.run_id=$1`,
        [root]
      );
      // Fixture projection only; enabling the real path requires the full Session view validation.
      return {
        runId: state.run_id,
        rootId: state.root_id,
        status: state.status,
        rootStatus: state.root_status,
        owner: state.owner,
        fence: state.fence,
        leaseUntil: Number(state.lease_until),
        snapshot: JSON.parse(state.snapshot),
        rootUsage: { model: state.model_used }
      };
    };
    let transitioned = false;
    let outcome;
    try {
      await Promise.all([dispatch.connect(), cancel.connect()]);
      await Promise.all(
        [dispatch, cancel].map((c) => c.query('SET search_path TO pg_catalog, open_etf_runtime'))
      );
      const dispatchPid = (await dispatch.query('SELECT pg_backend_pid() AS pid')).rows[0].pid;
      const before = await withPostgresRuntimeScope(
        connectionString,
        { scope: sessionScope, readOnly: true },
        read
      );
      assert.equal(readAdmissionReservation(root, true, before).fence, 7);
      await runPostgresScopeTransaction(cancel, { scope: sessionScope }, async (tx) => {
        const settled = await cancelSessionRunAsync(
          tx,
          root,
          (snapshot) => JSON.stringify({ ...JSON.parse(snapshot), phase: 'terminal' }),
          (id) => id === root
        );
        assert.equal(settled.status, 'cancelled');
        assert.equal(settled.run_id, root);
        outcome = runPostgresDispatchProof(
          dispatch,
          session,
          admission,
          read,
          async (owner, state) => {
            const reservation = readAdmissionReservation(root, true, state);
            transitioned = true;
            const at = Date.now();
            const { sql, params } = admissionTransitionStatement({
              requestId: ticket,
              reservationId: 'fixture-reservation',
              owner: reservation.owner,
              fence: reservation.fence,
              from: 'admitted',
              to: 'dispatched',
              updatedAt: at,
              deadlineCutoff: at
            });
            return owner.query(sql, params);
          }
        ).then(
          () => null,
          (error) => error.code
        );
        let blocked = false;
        const until = Date.now() + 3000;
        do {
          blocked = (
            await tx.query('SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS value', [
              dispatchPid
            ])
          ).rows[0].value;
          if (!blocked) await delay(15);
        } while (!blocked && Date.now() < until);
        assert.equal(blocked, true, 'dispatch must wait for cancellation to commit');
      });
      assert.equal(await outcome, 'ADMISSION_RESERVATION_REQUIRED');
      assert.equal(transitioned, false);
      assert.equal(
        (
          await withPostgresRuntimeScope(
            connectionString,
            { scope: sessionScope, readOnly: true },
            read
          )
        ).status,
        'cancelled'
      );
      await withPostgresRuntimeScope(
        connectionString,
        { scope: routeScope, readOnly: true },
        async (tx) => {
          const {
            rows: [receipt]
          } = await tx.query('SELECT state FROM requests WHERE request_id=$1', [ticket]);
          assert.equal(receipt.state, 'admitted', 'no SQL dispatch transition was attempted');
        }
      );
    } finally {
      await outcome;
      await Promise.all([dispatch.end(), cancel.end()]);
    }
  }
);

test(
  'protected PostgreSQL view reads an actual Session checkpoint from its original authority, never another workspace',
  realDatabase,
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/pg-protected-view-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const workspace = scopeId(),
      namespace = 'protected-checkpoint';
    const scopeFor = (workspaceId) =>
      createHash('sha256')
        .update(JSON.stringify([workspaceId, 'session', namespace]))
        .digest('hex');
    const store = await openSession({
      directory,
      leaseMs: 30000,
      profile: DOCUMENT_REVOCATION_PROFILE,
      postgres: { connectionString, workspace, namespace }
    });
    let original, runId;
    try {
      await initialize(store);
      const result = await run(protectedOptions(store, resolve(directory, 'runs'), gateway()));
      assert.equal(result.status, 'completed');
      runId = result.runId;
      original = await store.inspectAsync(runId);
    } finally {
      store.close();
    }

    const readRun = async (tx, id) =>
      (await tx.query('SELECT * FROM runs WHERE run_id=$1', [id])).rows[0];
    const reader = {
      validators: {
        definition: JSON.parse,
        snapshot: JSON.parse,
        correspondence(row, root, definition, snapshot) {
          assert.equal(row.root_id, root.root_id);
          assert.equal(definition.grantId, root.grant_id);
          assert.equal(snapshot.status, row.status);
        }
      },
      parse: JSON.parse,
      validateCheckpoint: validateRuntimeCheckpoint
    };
    const scope = scopeFor(workspace);
    const cold = await withPostgresRuntimeScope(
      connectionString,
      { scope, readOnly: true },
      async (tx) => readProtectedSessionViewAsync(tx, await readRun(tx, runId), reader)
    );
    assert.deepEqual(cold, original);
    const foreign = scopeFor(scopeId());
    await withPostgresRuntimeScope(
      connectionString,
      { scope: foreign, readOnly: true },
      async (tx) => {
        assert.equal(await readRun(tx, runId), undefined);
        assert.deepEqual((await tx.query('SELECT * FROM document_authority')).rows, []);
      }
    );
    await assert.rejects(
      withPostgresRuntimeScope(connectionString, { scope, readOnly: true }, async (tx) => {
        const row = await readRun(tx, runId);
        const definition = JSON.parse(row.definition);
        definition.config.documentProtection.libraryId = 'synthetic-mismatched-library';
        return readProtectedSessionViewAsync(
          tx,
          { ...row, definition: JSON.stringify(definition) },
          reader
        );
      }),
      { code: 'PROTECTED_SCOPE_MISMATCH' }
    );
  }
);

test(
  'async existing Session scope validates the exact profile and never creates a binding',
  realDatabase,
  async () => {
    const session = { workspace: scopeId(), namespace: 'real-owner', connectionString };
    const scope = createHash('sha256')
      .update(JSON.stringify([session.workspace, 'session', session.namespace]))
      .digest('hex');
    const mustNotRun = () => assert.fail('owner callback was admitted');
    await assert.rejects(withExistingPostgresSession(session, { profileVersion: 2 }, mustNotRun), {
      code: 'SESSION_NOT_FOUND'
    });
    assert.deepEqual(
      await withPostgresRuntimeScope(connectionString, { scope, readOnly: true }, rows),
      []
    );
    await withPostgresRuntimeScope(connectionString, { scope }, (tx) => insert(tx, 2));
    await assert.rejects(
      withExistingPostgresSession(session, { profileVersion: 3, readOnly: false }, mustNotRun),
      { code: 'POSTGRES_PROFILE_MISMATCH' }
    );
    assert.deepEqual(await withExistingPostgresSession(session, { profileVersion: 2 }, rows), [
      { scope, profile_version: 2 }
    ]);
    await assert.rejects(
      withExistingPostgresSession(session, { profileVersion: 2 }, (tx) =>
        tx.query('DELETE FROM owner_bindings')
      ),
      { code: 'POSTGRES_SQL_25006' }
    );
    assert.equal(
      (await withExistingPostgresSession(session, { profileVersion: 2 }, rows)).length,
      1
    );
  }
);

test(
  'async cancellation of a stored child matches the real Session owner after cold reopen',
  realDatabase,
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/pg-stored-cancellation-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const asyncBinding = {
      connectionString,
      workspace: scopeId(),
      namespace: 'cancellation-parity'
    };
    const directBinding = { ...asyncBinding, workspace: scopeId() };
    const definition = {
      question: 'Synthetic cancellation parity.',
      grantId: 'cancel-parity-grant',
      bindings: {
        gateway: {
          mode: 'fixture',
          provider: 'local',
          protocol: 'fixture@1',
          model: 'synthetic',
          version: '1'
        },
        plugins: [],
        adapters: []
      },
      limits: { maxRounds: 4, maxTools: 4, timeoutMs: 30000 },
      rootLimits: { model: 3, tool: 3 },
      deadlineAt: 60000,
      config: {}
    };
    const opts = { directory, clock: () => 100, leaseMs: 30000 };
    const ready = { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' };
    for (const postgres of [asyncBinding, directBinding]) {
      const owner = await openSession({ ...opts, postgres });
      try {
        const create = owner.createAsync.bind(owner);
        await create({ runId: 'parent', directory, definition, snapshot: ready });
        const parent = await owner.claimAsync('parent', 'setup-parent');
        await create({
          runId: 'child',
          parentRunId: 'parent',
          parentClaim: { owner: parent.owner, fence: parent.fence },
          directory,
          definition: { ...definition, config: { taskId: 'child' } },
          snapshot: ready
        });
        if (postgres === asyncBinding) {
          const admission = await createSharedAdmission({
            directory,
            routeId: 'parity-route',
            postgres: { ...postgres, namespace: 'parity-route' }
          });
          try {
            const gateway = admission.wrap(
              {
                next() {
                  assert.fail('binding cannot dispatch');
                }
              },
              { session: owner, runId: 'parent' }
            );
            const waits = t.mock.method(Atomics, 'wait', () => {
              throw Error('unexpected bridge during parent/child proof');
            });
            try {
              const child = await gateway.bindRunAsync({ session: owner, runId: 'child' });
              await assert.rejects(child.bindRunAsync({ session: owner, runId: 'parent' }), {
                code: 'ADMISSION_BINDING_MISMATCH'
              });
              assert.equal(waits.mock.callCount(), 0);
            } finally {
              waits.mock.restore();
            }
          } finally {
            admission.close();
          }
        }
        await parent.releaseAsync();
        const childClaim = await owner.claimAsync('child', 'fixture-worker');
        await childClaim.reserveAsync('model', { ...ready, phase: 'model-reserved' });
        if (postgres === directBinding) await owner.cancelAsync('child');
      } finally {
        owner.close();
      }
    }
    const cancel = (postgres) =>
      cancelExistingPostgresSession({ directory, postgres, runId: 'child' });
    await assert.rejects(cancel({ ...asyncBinding, workspace: scopeId() }), {
      code: 'SESSION_NOT_FOUND'
    });
    const settled = await cancel(asyncBinding);
    const again = await cancel(asyncBinding);
    assert.deepEqual(again, settled);
    assert.equal(settled.owner, null);

    const read = async (postgres) => {
      const owner = await openSession({ ...opts, postgres, readOnly: true });
      try {
        return await Promise.all(['parent', 'child'].map((id) => owner.inspectAsync(id)));
      } finally {
        owner.close();
      }
    };
    const actual = await read(asyncBinding);
    assert.deepEqual(actual, await read(directBinding));
    assert.deepEqual(actual[1], settled);
    assert.equal(actual[1].snapshot.gatewayOutcome, 'unknown');
    assert.deepEqual(actual[1].rootUsage, { model: 1, tool: 0 });
  }
);

test(
  'a claimed async checkpoint waits without blocking another Session and cannot overwrite cancellation',
  realDatabase,
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/pg-claimed-checkpoint-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const postgres = { connectionString, workspace: scopeId(), namespace: 'claimed-checkpoint' };
    const independent = { ...postgres, workspace: scopeId() };
    let clock = 100;
    const options = { directory, clock: () => clock, leaseMs: 30000 };
    const store = await openSession({ ...options, postgres });
    const other = await openSession({ ...options, postgres: independent });
    const locker = new pg.Client({ connectionString });
    const observer = new pg.Client({ connectionString });
    let pending;
    try {
      const definition = {
        question: 'Synthetic checkpoint.',
        grantId: 'checkpoint-grant',
        bindings: {
          gateway: {
            mode: 'fixture',
            provider: 'local',
            protocol: 'fixture@1',
            model: 'synthetic',
            version: '1'
          },
          plugins: [],
          adapters: [PUBLICATION_BINDING]
        },
        limits: { maxRounds: 4, maxTools: 4, timeoutMs: 30000 },
        rootLimits: { model: 3, tool: 3 },
        deadlineAt: 60000,
        config: {}
      };
      const snapshot = { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' };
      for (const owner of [store, other])
        await owner.createAsync({ runId: 'root', directory, definition, snapshot });
      const prepared = preparePublication({
        runId: 'root',
        rootId: 'root',
        text: '  Synthetic body.\n'
      });
      const nextSnapshot = { ...snapshot, logSequence: 1 };
      const readPersisted = () =>
        withExistingPostgresSession(postgres, { profileVersion: 2 }, async (tx) => {
          const [row] = (
            await tx.query('SELECT snapshot, lease_until FROM runs WHERE run_id=$1', ['root'])
          ).rows;
          return { snapshot: JSON.parse(row.snapshot), leaseUntil: row.lease_until };
        });
      await Promise.all([locker.connect(), observer.connect()]);
      const [{ pid }] = (await locker.query('SELECT pg_backend_pid() AS pid')).rows;
      const scope = createHash('sha256')
        .update(JSON.stringify([postgres.workspace, 'session', postgres.namespace]))
        .digest();
      const lock = async () => {
        await locker.query('BEGIN');
        await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
          scope.readBigInt64BE().toString()
        ]);
      };
      const blocked = async () =>
        (
          await observer.query(
            'SELECT EXISTS (SELECT 1 FROM pg_stat_activity w WHERE $1::integer = ANY(pg_blocking_pids(w.pid))) AS result',
            [pid]
          )
        ).rows[0].result;
      const observeBlock = async () => {
        const until = Date.now() + 3000;
        while (!(await blocked()) && Date.now() < until) await delay(15);
        return await blocked();
      };
      await lock();
      pending = store.claimAsync('root', 'worker');
      void pending.catch(() => {});
      assert.equal(await observeBlock(), true, 'async claim must wait inside PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal(await blocked(), true, 'independent Session can read before claim is granted');
      assert.deepEqual(await readPersisted(), { snapshot, leaseUntil: 0 });
      await locker.query('ROLLBACK');
      const claim = await pending;
      const claimed = await claim.readAsync();
      assert.equal(claimed.owner, 'worker');
      assert.equal(claimed.fence, 1);
      assert.deepEqual(await readPersisted(), { snapshot, leaseUntil: 30100 });
      await assert.rejects(store.claimAsync('root', 'other-worker'), { code: 'LEASE_BUSY' });
      assert.deepEqual(await claim.readAsync(), claimed);
      await lock();
      pending = claim.checkpointAsync(nextSnapshot);
      void pending.catch(() => {});
      await observeBlock();
      assert.equal(await blocked(), true, 'async checkpoint must wait inside PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal(await blocked(), true, 'independent history read finished before release');
      assert.deepEqual(await readPersisted(), { snapshot, leaseUntil: 30100 });
      await locker.query('ROLLBACK');
      assert.deepEqual((await pending).snapshot, nextSnapshot);
      assert.deepEqual(await readPersisted(), { snapshot: nextSnapshot, leaseUntil: 30100 });
      assert.deepEqual(await claim.readAsync(), await store.inspectAsync('root'));

      await lock();
      pending = claim.publishAsync(prepared);
      void pending.catch(() => {});
      assert.equal(await observeBlock(), true, 'fenced publication waits in PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal(
        await blocked(),
        true,
        'independent Session can read before publication commits'
      );
      assert.equal(
        await withExistingPostgresSession(
          postgres,
          { profileVersion: 2 },
          async (tx) =>
            (await tx.query('SELECT COUNT(*) AS count FROM publication_versions')).rows[0].count
        ),
        0
      );
      await locker.query('ROLLBACK');
      const published = await pending;
      assert.equal(published.idempotent, false);
      const saved = await store.confirmPublicationAsync(published.receipt);
      assert.deepEqual(saved, await store.publicationAsync('root', 1));
      assert.equal(saved.content.text, prepared.content.text);
      assert.deepEqual(await claim.publishAsync(prepared), { ...published, idempotent: true });
      const altered = { ...published.receipt, bindingHash: '0'.repeat(64) };
      await assert.rejects(store.confirmPublicationAsync(altered), {
        code: 'PUBLICATION_IDENTITY_UNAVAILABLE'
      });
      assert.equal((await store.publicationRevisionsAsync('root')).length, 1);
      const correction = preparePublication({
        runId: 'root',
        rootId: 'root',
        text: 'Corrected synthetic body.'
      });
      const replaced = await claim.replacePublicationAsync(correction, 1);
      assert.equal(replaced.receipt.revision, 2);
      await assert.rejects(claim.replacePublicationAsync(prepared, 1), {
        code: 'PUBLICATION_REVISION_MISMATCH'
      });
      assert.deepEqual((await store.publicationAsync('root')).receipt, replaced.receipt);
      assert.deepEqual(await store.publicationAsync('root', 1), saved);
      assert.equal((await store.publicationRevisionsAsync('root')).length, 2);
      assert.equal(await claim.confirmInitialPublicationAsync(prepared), null);

      // The same claim renews under a real lock without stopping another Session.
      clock = 210;
      await locker.query('BEGIN');
      await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
        scope.readBigInt64BE().toString()
      ]);
      pending = claim.renewAsync();
      void pending.catch(() => {});
      const renewalLimit = Date.now() + 3000;
      while (!(await blocked()) && Date.now() < renewalLimit) await delay(15);
      assert.equal(await blocked(), true, 'async renewal must wait inside PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal(await blocked(), true, 'independent history is readable during renewal');
      await locker.query('ROLLBACK');
      assert.equal(await pending, 30210);
      assert.deepEqual(await readPersisted(), { snapshot: nextSnapshot, leaseUntil: 30210 });
      clock = 30150;
      await assert.rejects(store.claimAsync('root', 'contender'), { code: 'LEASE_BUSY' });
      assert.deepEqual(await claim.readAsync(), await store.inspectAsync('root'));
      clock = 30210;
      const successor = await store.claimAsync('root', 'successor');
      await assert.rejects(claim.readAsync(), { code: 'STALE_WRITER' });
      await assert.rejects(claim.renewAsync(), { code: 'STALE_WRITER' });
      await assert.rejects(claim.releaseAsync(), { code: 'STALE_WRITER' });
      assert.deepEqual(await successor.readAsync(), await store.inspectAsync('root'));
      const cancelled = await cancelExistingPostgresSession({ directory, postgres, runId: 'root' });
      await assert.rejects(claim.publishAsync(prepared), { code: 'RUN_CANCELLED' });
      assert.deepEqual(await store.confirmPublicationAsync(published.receipt), saved);
      await assert.rejects(claim.checkpointAsync(snapshot), { code: 'RUN_CANCELLED' });
      await assert.rejects(claim.readAsync(), { code: 'RUN_CANCELLED' });
      await assert.rejects(claim.renewAsync(), { code: 'RUN_CANCELLED' });
      assert.deepEqual(await store.inspectAsync('root'), cancelled);
      assert.deepEqual(cancelled.rootUsage, { model: 0, tool: 0 });
      const terminal = { ...snapshot, phase: 'terminal', status: 'failed', code: 'TEST_FAILURE' };
      await assert.rejects(successor.finishAsync(terminal), { code: 'RUN_CANCELLED' });
      const finishRun = 'finish-root';
      await store.createAsync({ runId: finishRun, directory, definition, snapshot });
      const finishing = await store.claimAsync(finishRun, 'finisher');
      await locker.query('BEGIN');
      await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
        scope.readBigInt64BE().toString()
      ]);
      pending = finishing.finishAsync(terminal);
      void pending.catch(() => {});
      const finishLimit = Date.now() + 3000;
      while (!(await blocked()) && Date.now() < finishLimit) await delay(15);
      assert.equal(await blocked(), true, 'async terminal write must wait inside PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal(await blocked(), true, 'independent read completed before terminal write');
      await locker.query('ROLLBACK');
      const result = await pending;
      assert.equal(result.status, 'failed');
      assert.equal(result.rootStatus, 'failed');
      assert.equal(result.owner, null);
      assert.equal(result.leaseUntil, 0);
      assert.deepEqual(await store.inspectAsync(finishRun), result);
      await assert.rejects(finishing.finishAsync(terminal), { code: 'RUN_TERMINAL' });
      assert.equal(await finishing.releaseAsync(), false);
      const reserveRun = 'reserve-root';
      await store.createAsync({ runId: reserveRun, directory, definition, snapshot });
      const reserving = await store.claimAsync(reserveRun, 'reserver');
      const reserved = { ...snapshot, phase: 'model-reserved', rounds: 1 };
      await locker.query('BEGIN');
      await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
        scope.readBigInt64BE().toString()
      ]);
      pending = reserving.reserveAsync('model', reserved);
      void pending.catch(() => {});
      const reserveLimit = Date.now() + 3000;
      while (!(await blocked()) && Date.now() < reserveLimit) await delay(15);
      assert.equal(await blocked(), true, 'reservation must wait inside PostgreSQL');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      assert.equal((await store.inspectAsync(reserveRun)).snapshot.phase, 'ready');
      assert.equal(await blocked(), true, 'the independent read completed before reservation');
      await locker.query('ROLLBACK');
      const reservedView = await pending;
      assert.deepEqual(reservedView.snapshot, reserved);
      assert.deepEqual(reservedView.rootUsage, { model: 1, tool: 0 });
      assert.deepEqual(await store.inspectAsync(reserveRun), reservedView);
      const full = await reserving.reserveAsync('model');
      assert.deepEqual(full.rootUsage, { model: 2, tool: 0 });
      const exhausted = await reserving.reserveAsync('model');
      await assert.rejects(reserving.reserveAsync('model', snapshot), {
        code: 'ROOT_BUDGET_EXHAUSTED'
      });
      assert.deepEqual(await store.inspectAsync(reserveRun), exhausted);
      await reserving.releaseAsync();

      const releaseRun = 'release-root';
      await store.createAsync({ runId: releaseRun, directory, definition, snapshot });
      const releasing = await store.claimAsync(releaseRun, 'releaser');
      await locker.query('BEGIN');
      await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
        scope.readBigInt64BE().toString()
      ]);
      pending = releasing.releaseAsync();
      void pending.catch(() => {});
      const releaseLimit = Date.now() + 3000;
      while (!(await blocked()) && Date.now() < releaseLimit) await delay(15);
      assert.equal(await blocked(), true, 'async release waits without blocking independent reads');
      assert.equal((await other.inspectAsync('root')).status, 'active');
      await locker.query('ROLLBACK');
      assert.equal(await pending, true);
      assert.equal(await releasing.releaseAsync(), false);
      const released = await store.inspectAsync(releaseRun);
      assert.equal(released.owner, null);
      assert.equal(released.leaseUntil, 0);
      assert.deepEqual(released.snapshot, snapshot);
    } finally {
      await locker.query('ROLLBACK').catch(() => {});
      await pending?.catch(() => {});
      await Promise.all([locker.end(), observer.end()]);
      store.close();
      other.close();
    }
  }
);

test(
  'a selected PostgreSQL Runtime renews and checkpoints without stopping the event loop',
  realDatabase,
  async (t) => {
    await mkdir('test-output', { recursive: true });
    const directory = await mkdtemp(resolve('test-output/pg-runtime-checkpoint-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const postgres = { connectionString, workspace: scopeId(), namespace: 'runtime-checkpoint' };
    const store = await openSession({
      directory,
      leaseMs: 6000,
      profile: DOCUMENT_REVOCATION_PROFILE,
      postgres
    });
    const locker = new pg.Client({ connectionString });
    const observer = new pg.Client({ connectionString });
    const atModel = Promise.withResolvers();
    const modelMayReturn = Promise.withResolvers();
    let pending;
    try {
      await initialize(store);
      await Promise.all([locker.connect(), observer.connect()]);
      const [{ pid }] = (await locker.query('SELECT pg_backend_pid() AS pid')).rows;
      const scope = createHash('sha256')
        .update(JSON.stringify([postgres.workspace, 'session', postgres.namespace]))
        .digest();
      const model = gateway({
        async before(calls) {
          if (calls !== 1) return;
          atModel.resolve();
          await modelMayReturn.promise;
        }
      });
      const options = protectedOptions(store, resolve(directory, 'runs'), model);
      options.durable.checkpointAccess = 'postgres-async@1';
      let initialAsyncRead = false;
      options.durable.store = {
        ...store,
        claim() {
          assert.fail('Runtime used the synchronous lease acquisition bridge');
        },
        async claimAsync(...args) {
          const owner = await store.claimAsync(...args);
          return {
            ...owner,
            read() {
              assert.ok(initialAsyncRead, 'the initial owner snapshot must not use a sync bridge');
              return owner.read();
            },
            async readAsync() {
              const snapshot = await owner.readAsync();
              initialAsyncRead = true;
              return snapshot;
            }
          };
        }
      };
      pending = run(options);
      void pending.then(() => atModel.reject(new Error('run quit before model')), atModel.reject);
      await atModel.promise;
      const lock = async () => {
        await locker.query('BEGIN');
        await locker.query('SELECT pg_advisory_xact_lock($1::bigint)', [
          scope.readBigInt64BE().toString()
        ]);
      };
      const blocked = async () =>
        Number(
          (
            await observer.query(
              'SELECT count(*) FROM pg_stat_activity w WHERE $1::integer = ANY(pg_blocking_pids(w.pid))',
              [pid]
            )
          ).rows[0].count
        );
      const waitBlocked = async (message) => {
        const until = Date.now() + 3500;
        while (!(await blocked()) && Date.now() < until) await delay(15);
        assert.equal(await blocked(), 1, message);
      };
      const readLease = async () =>
        await withExistingPostgresSession(postgres, { profileVersion: 4 }, async (tx) => {
          const [row] = (await tx.query('SELECT lease_until FROM runs')).rows;
          return row.lease_until;
        });

      const originalLease = await readLease();
      await lock();
      await waitBlocked('the Runtime heartbeat waits in PostgreSQL while the model is paused');
      assert.equal(await readLease(), originalLease, 'the blocked renewal has not committed');
      assert.equal(await blocked(), 1, 'an independent read completed before unlock');
      await locker.query('ROLLBACK');
      const renewalLimit = Date.now() + 1000;
      while ((await readLease()) === originalLease && Date.now() < renewalLimit) await delay(15);
      assert.ok((await readLease()) > originalLease, 'the Runtime actually renewed its lease');

      await lock();
      modelMayReturn.resolve();
      await waitBlocked('the proposal checkpoint waits on a real lock');
      assert.equal(model.calls, 1, 'the next model dispatch must not overtake the checkpoint');
      await locker.query('ROLLBACK');
      const result = await pending;
      assert.equal(result.status, 'completed', result.code);
      assert.equal(result.answer, 'Report saved.');
      assert.deepEqual((await store.inspectAsync(result.runId)).rootUsage, { model: 4, tool: 3 });
    } finally {
      await locker.query('ROLLBACK').catch(() => {});
      modelMayReturn.resolve();
      await pending?.catch(() => {});
      await Promise.all([locker.end(), observer.end()]);
      store.close();
    }
  }
);

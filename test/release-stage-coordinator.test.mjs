import assert from 'node:assert/strict';
import test from 'node:test';
import { createReleaseStageCoordinator } from '../scripts/release-stage-coordinator.mjs';

const database = 'fundlix_stage_test';
const role = 'fundlix_stage_test';
const pin = 'a'.repeat(64);
const newPin = 'b'.repeat(64);
const binding = {
  schema: 'fundlix-release-preflight-plan@2',
  version: '1.9.1',
  candidateSha: '1'.repeat(40),
  candidateTree: '2'.repeat(40),
  profile: { model: 'gpt-6.3-astra', maxRequestsPerVersion: 100, maxRequestsPerCase: 1 },
  cases: Array.from({ length: 10 }, (_, i) => ({
    caseId: 'fake-' + i,
    group: i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change',
    promptSha256: pin,
    rubricVersion: '2',
    rubricSha256: pin
  }))
};
const bytes = (plan = binding) => Buffer.from(JSON.stringify(plan));
const runs = (cohort) => binding.cases.map((_, i) => cohort + '-run-' + i);

function workers(pool) {
  return createReleaseStageCoordinator({ pool, database, role });
}

function queryRef(binding, i, promptSha256 = pin) {
  return {
    ...binding,
    caseId: 'fake-' + i,
    runId: binding.cohort + '-run-' + i,
    promptSha256,
    rubricVersion: '2',
    rubricSha256: pin
  };
}

// Models a serialized writable transaction and a read-only snapshot, not SQL or
// server row-lock behavior. Assert required SQL markers and rollback scenarios.
function fakePool() {
  let current = { versions: {}, cohorts: {}, runs: {} };
  let queue = Promise.resolve();
  let failCommit = false;
  const logs = [];
  return {
    logs,
    loseCommitResponse() {
      failCommit = true;
    },
    async connect() {
      let db;
      let unlock;
      let readOnly;
      return {
        async query(sql, values = []) {
          logs.push(sql);
          const [v, c, i, j, k, l] = values;
          const key = (a, b, d = '') => [a, b, d].join('/');
          const rows = (items = []) => ({ rows: items });
          if (sql.startsWith('BEGIN')) {
            readOnly = sql.endsWith('READ ONLY');
            if (!readOnly) {
              const previous = queue;
              queue = new Promise((resolve) => {
                unlock = resolve;
              });
              await previous;
            }
            db = structuredClone(current);
          } else if (sql === 'COMMIT') {
            if (!readOnly) current = db;
            unlock?.();
            if (failCommit) {
              failCommit = false;
              throw new Error('simulated disconnect');
            }
          } else if (sql === 'ROLLBACK') {
            unlock?.();
          } else if (sql.startsWith('SET LOCAL ')) {
            return rows();
          } else if (sql.includes('current_database()')) {
            return rows([{ db: database, role, login: role }]);
          } else if (sql.startsWith('INSERT INTO fundlix_release_stage.versions')) {
            assert.equal(readOnly, false);
            db.versions[v] ??= { budget: c, parallel: i, used: 0 };
          } else if (sql.startsWith('SELECT budget, parallel')) {
            assert.match(sql, /FOR UPDATE$/);
            assert.equal(readOnly, false);
            return rows(db.versions[v] ? [db.versions[v]] : []);
          } else if (sql.startsWith('INSERT INTO fundlix_release_stage.cohorts')) {
            assert.equal(readOnly, false);
            const cohorts = Object.entries(db.cohorts).filter(([key]) => key.startsWith(v + '/'));
            if (!cohorts.some(([, row]) => row.candidate_sha === i && row.plan_digest === k)) {
              db.cohorts[key(v, c)] ??= {
                candidate_sha: i,
                candidate_tree: j,
                plan_digest: k,
                cases: JSON.parse(l)
              };
            }
          } else if (sql.startsWith('SELECT candidate_sha,')) {
            const row = db.cohorts[key(v, c)];
            return rows(row ? [row] : []);
          } else if (sql.startsWith('SELECT run_id, state')) {
            const row = db.runs[key(v, c, i)];
            return rows(row ? [row] : []);
          } else if (sql.startsWith('SELECT (count(*)')) {
            const items = Object.entries(db.runs)
              .filter(([key]) => key.startsWith(v + '/'))
              .map(([, row]) => row);
            const active = (row) => ['intent', 'unknown'].includes(row.state);
            return rows([
              {
                active: items.filter(active).length,
                ambiguous: items.filter((row) => active(row) && row.case_id === c).length,
                reused: items.filter((row) => row.run_id === i).length
              }
            ]);
          } else if (sql.startsWith('INSERT INTO fundlix_release_stage.runs')) {
            assert.equal(readOnly, false);
            assert.equal(db.runs[key(v, c, i)], undefined);
            db.runs[key(v, c, i)] = {
              case_id: i,
              run_id: j,
              state: 'intent',
              original_digest: null,
              verdict: null
            };
          } else if (sql.startsWith('UPDATE fundlix_release_stage.versions SET used')) {
            assert.equal(readOnly, false);
            db.versions[v].used++;
          } else if (sql.startsWith('UPDATE fundlix_release_stage.runs')) {
            assert.equal(readOnly, false);
            Object.assign(db.runs[key(v, c, i)], { state: j, original_digest: k, verdict: l });
          } else if (sql.startsWith('SELECT case_id, run_id')) {
            assert.equal(readOnly, true);
            return rows(
              Object.entries(db.runs)
                .filter(([key]) => key.startsWith(v + '/' + c + '/'))
                .map(([, row]) => row)
                .reverse()
            );
          } else {
            assert.fail('Unexpected statement: ' + sql);
          }
          return rows();
        },
        release() {}
      };
    }
  };
}

async function freeze(stage, cohort = 'cohort-a', plan = binding, budget = 3) {
  return stage.freezeCohort({
    cohort,
    planBytes: bytes(plan),
    runIds: runs(cohort),
    parallel: 2,
    budget
  });
}

test('duplicate claims, bounded capacity, reconnect and out-of-order results', async () => {
  const pool = fakePool();
  const a = workers(pool);
  const b = workers(pool);
  const ref = await freeze(a);
  const one = queryRef(ref, 0);
  const two = queryRef(ref, 1);
  const three = queryRef(ref, 2);
  assert.deepEqual(
    (await Promise.all([a.claim(one), b.claim(one)])).map((x) => x.dispatch).sort(),
    [false, true]
  );
  assert.equal((await b.claim(two)).dispatch, true);
  await assert.rejects(a.claim(three), { code: 'VERSION_CONCURRENCY_EXHAUSTED' });
  await b.settle(two, { state: 'sent', originalDigest: newPin, verdict: 'pass' });
  assert.equal((await a.claim(three)).dispatch, true);
  await a.settle(one, { state: 'sent', originalDigest: pin, verdict: 'fail' });
  await b.settle(three, { state: 'not-sent' });
  const before = pool.logs.length;
  const report = await a.report(ref);
  assert.equal(report.denominator, 10);
  assert.deepEqual([report.sent, report.originals, report.qualified], [2, 2, 1]);
  assert.deepEqual(
    report.cases.map((row) => row.caseId),
    binding.cases.map((row) => row.caseId)
  );
  assert.equal(report.cases[2].state, 'not-sent');
  assert.equal(report.cases[3].state, 'unclaimed');
  assert.equal(
    pool.logs.slice(before).some((sql) => /^(INSERT|UPDATE)/u.test(sql)),
    false
  );
  assert.equal((await b.claim(one)).dispatch, false);
  await assert.rejects(b.claim(queryRef(ref, 3)), { code: 'VERSION_BUDGET_EXHAUSTED' });
  await assert.rejects(a.settle(one, { state: 'sent', originalDigest: newPin, verdict: 'pass' }), {
    code: 'ORIGINAL_OR_VERDICT_IMMUTABLE'
  });
});

test('lost COMMIT response preserves intent and forbids redispatch across cohorts', async () => {
  const pool = fakePool();
  const original = workers(pool);
  const ref = await freeze(original);
  const one = queryRef(ref, 0);
  pool.loseCommitResponse();
  await assert.rejects(original.claim(one), { code: 'STAGE_DB_UNAVAILABLE' });
  const recovered = workers(pool);
  const before = await recovered.report(ref);
  assert.equal(before.cases[0].state, 'intent');
  assert.equal((await recovered.claim(one)).dispatch, false);
  await recovered.settle(one, { state: 'unknown' });
  await assert.rejects(recovered.settle(one, { state: 'not-sent' }), { code: 'OUTCOME_IMMUTABLE' });
  const changed = structuredClone(binding);
  changed.cases[0].promptSha256 = newPin;
  const fix = await freeze(recovered, 'cohort-b', changed);
  await assert.rejects(recovered.claim(queryRef(fix, 0, newPin)), {
    code: 'CASE_HAS_UNRESOLVED_DISPATCH'
  });
  await assert.rejects(recovered.claim(queryRef(fix, 1, newPin)), {
    code: 'CASE_BINDING_MISMATCH'
  });
  await assert.rejects(recovered.claim({ ...queryRef(fix, 1), runId: 'unfrozen' }), {
    code: 'CASE_BINDING_MISMATCH'
  });
  assert.equal((await recovered.claim(queryRef(fix, 1))).dispatch, true);
  await assert.rejects(recovered.claim(queryRef(fix, 2)), {
    code: 'VERSION_CONCURRENCY_EXHAUSTED'
  });
  const newVersion = await freeze(recovered, 'cohort-c', { ...binding, version: '1.9.2' });
  assert.equal((await recovered.claim(queryRef(newVersion, 0))).dispatch, true);
  assert.equal((await recovered.report(ref)).cases[0].state, 'unknown');
  assert.equal((await recovered.report(fix)).cases[0].state, 'unclaimed');
  await assert.rejects(freeze(recovered, 'cohort-b', binding), { code: 'COHORT_BINDING_MISMATCH' });
  await assert.rejects(freeze(recovered, 'cohort-d', binding, 4), {
    code: 'VERSION_LIMITS_CHANGED'
  });
});

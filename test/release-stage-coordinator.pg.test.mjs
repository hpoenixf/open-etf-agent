import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createReleaseStageCoordinator,
  releaseStageSchema
} from '../scripts/release-stage-coordinator.mjs';

const url = process.env.FUNDLIX_STAGE_COORDINATOR_TEST_URL;
test(
  'isolated PostgreSQL: concurrent claims, restart and read-only result order',
  { skip: !url },
  async () => {
    // Deliberately accept only a local, separately named, disposable test DB.
    const config = new URL(url);
    const database = config.pathname.slice(1);
    const role = config.username;
    assert.equal(config.protocol, 'postgresql:');
    assert.equal(config.hostname, '127.0.0.1');
    assert.equal(config.search, '');
    assert.equal(config.hash, '');
    assert.match(database, /^fundlix_stage_coord_test(?:_[a-z0-9_]{1,12})?$/u);
    assert.equal(role, database);
    const { default: pg } = await import('pg');
    const opts = { connectionString: url, max: 4, connectionTimeoutMillis: 5000 };
    const poolA = new pg.Pool(opts);
    const poolB = new pg.Pool(opts);
    let aClosed = false;
    try {
      const provision = await poolA.connect();
      try {
        await provision.query('BEGIN');
        const {
          rows: [identity]
        } = await provision.query(
          'SELECT current_database() AS db, current_user AS role, session_user AS login'
        );
        assert.deepEqual(identity, { db: database, role, login: role });
        for (const query of releaseStageSchema) await provision.query(query);
        await provision.query('COMMIT');
      } catch (error) {
        await provision.query('ROLLBACK');
        throw error;
      } finally {
        provision.release();
      }
      const a = createReleaseStageCoordinator({ pool: poolA, database, role });
      const b = createReleaseStageCoordinator({ pool: poolB, database, role });
      const digest = 'a'.repeat(64);
      const plan = {
        schema: 'fundlix-release-preflight-plan@2',
        version: '0.0.91',
        candidateSha: '1'.repeat(40),
        candidateTree: '2'.repeat(40),
        profile: { model: 'gpt-6.3-astra', maxRequestsPerVersion: 100, maxRequestsPerCase: 1 },
        cases: Array.from({ length: 10 }, (_, i) => ({
          caseId: 'test-' + i,
          group: i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change',
          promptSha256: digest,
          rubricSha256: digest,
          rubricVersion: '2'
        }))
      };
      const runIds = plan.cases.map((_, i) => 'test-run-' + i);
      const cohort = await a.freezeCohort({
        cohort: 'local-test',
        parallel: 2,
        budget: 2,
        runIds,
        planBytes: Buffer.from(JSON.stringify(plan))
      });
      const ref = (i) => ({ ...cohort, ...plan.cases[i], runId: runIds[i] });
      const dispatches = await Promise.all(
        Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b).claim(ref(0)))
      );
      assert.equal(dispatches.filter((row) => row.dispatch).length, 1);
      await poolA.end();
      aClosed = true; // observe from a separate pool after the claimant disappears
      assert.equal((await b.report(cohort)).cases[0].state, 'intent');
      assert.equal((await b.claim(ref(0))).dispatch, false);
      assert.equal((await b.claim(ref(1))).dispatch, true);
      await b.settle(ref(0), { state: 'unknown' });
      await b.settle(ref(1), { state: 'sent', originalDigest: digest, verdict: 'pass' });
      await assert.rejects(b.claim(ref(2)), { code: 'VERSION_BUDGET_EXHAUSTED' });
      await b.settle(ref(0), { state: 'sent', originalDigest: digest, verdict: 'fail' });
      const report = await b.report(cohort);
      assert.deepEqual(
        report.cases.map((row) => row.caseId),
        plan.cases.map((row) => row.caseId)
      );
      assert.deepEqual(
        [report.denominator, report.sent, report.originals, report.qualified],
        [10, 2, 2, 1]
      );
    } finally {
      if (!aClosed) await poolA.end();
      await poolB.end();
    }
  }
);

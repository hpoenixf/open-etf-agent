import { createHash } from 'node:crypto';

const ns = 'fundlix_release_stage';
const sha = /^[a-f0-9]{40}$/u;
const hash = /^[a-f0-9]{64}$/u;
const id = /^[a-z0-9][a-z0-9._:-]{0,127}$/u;
const storeName = /^fundlix_stage_[a-z0-9_]{1,40}$/u;
const versionId = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/u;
const valid = (condition, code) => {
  if (!condition) {
    const error = Object.assign(new Error(code), { code });
    coordinatorErrors.add(error);
    throw error;
  }
};
const jsonEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const coordinatorErrors = new WeakSet();
const matches = (pattern, value) => typeof value === 'string' && pattern.test(value);

// Explicit provisioning only. No coordinator method executes this DDL.
// Use a dedicated Stage database and role; grant runtime SELECT/INSERT and only
// used/state/original_digest/verdict column UPDATE, never DELETE or DDL.
export const releaseStageSchema = [
  'CREATE SCHEMA ' + ns,
  'CREATE TABLE ' + ns + ".versions (version text PRIMARY KEY, budget integer NOT NULL CHECK (budget BETWEEN 1 AND 100), parallel integer NOT NULL CHECK (parallel BETWEEN 1 AND 10 AND parallel <= budget), used integer NOT NULL DEFAULT 0 CHECK (used BETWEEN 0 AND budget))",
  'CREATE TABLE ' + ns + '.cohorts (version text REFERENCES ' + ns + '.versions(version) NOT NULL, cohort text NOT NULL, candidate_sha text NOT NULL, candidate_tree text NOT NULL, plan_digest text NOT NULL, cases jsonb NOT NULL, PRIMARY KEY (version, cohort), UNIQUE (version, candidate_sha, plan_digest))',
  'CREATE TABLE ' + ns + '.runs (version text NOT NULL, cohort text NOT NULL, case_id text NOT NULL, run_id text NOT NULL, state text NOT NULL CHECK (state IN (\'intent\', \'unknown\', \'sent\', \'not-sent\')), original_digest text, verdict text CHECK (verdict IN (\'pass\', \'fail\')), PRIMARY KEY (version, cohort, case_id), UNIQUE (version, run_id), FOREIGN KEY (version, cohort) REFERENCES ' + ns + ".cohorts, CHECK (original_digest IS NULL OR state = 'sent'), CHECK (verdict IS NULL OR original_digest IS NOT NULL))",
];

function boundPlan(bytes) {
  valid(Buffer.isBuffer(bytes) && bytes.length <= 1024 * 1024, 'INVALID_PLAN_BYTES');
  let plan;
  try { plan = JSON.parse(bytes.toString('utf8')); } catch { valid(false, 'INVALID_PLAN'); }
  valid(plan?.schema === 'fundlix-release-preflight-plan@2' &&
    matches(versionId, plan.version) && matches(sha, plan.candidateSha) &&
    matches(sha, plan.candidateTree) && plan.profile?.model === 'gpt-6.3-astra' && plan.profile?.maxRequestsPerVersion === 100 &&
    plan.profile?.maxRequestsPerCase === 1 && Array.isArray(plan.cases) &&
    plan.cases.length === 10, 'INVALID_PLAN');
  const cases = plan.cases.map((x, i) => {
    valid(matches(id, x?.caseId) && x.group === (i < 3 ? 'fixed' : i < 6 ? 'seeded' : 'change') &&
      x.rubricVersion === '2' && matches(hash, x.promptSha256) &&
      matches(hash, x.rubricSha256), 'INVALID_PLAN_CASE');
    return [x.caseId, x.promptSha256, x.rubricSha256, x.rubricVersion];
  });
  valid(new Set(cases.map((c) => c[0])).size === cases.length, 'DUPLICATE_CASE');
  return {
    version: plan.version, candidateSha: plan.candidateSha, candidateTree: plan.candidateTree,
    planDigest: createHash('sha256').update(bytes).digest('hex'), cases,
  };
}

// The caller supplies an already authorized pg.Pool (or compatible fake).
// No credentials, file access, provider calls, releases or database provisioning.
export function createReleaseStageCoordinator({ pool, database, role }) {
  valid(typeof pool?.connect === 'function' && matches(storeName, database) &&
    matches(storeName, role), 'STAGE_BINDING_REQUIRED');

  async function tx(readOnly, callback) {
    let client;
    let discard;
    try {
      client = await pool.connect();
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' :
        'BEGIN ISOLATION LEVEL READ COMMITTED');
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '8s'");
      const { rows: [identity] } = await client.query(
        'SELECT current_database() AS db, current_user AS role, session_user AS login');
      valid(identity?.db === database && identity.role === role &&
        identity.login === role, 'STAGE_BINDING_MISMATCH');
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      if (client) {
        try { await client.query('ROLLBACK'); } catch (rollbackError) { discard = rollbackError; }
      }
      if (coordinatorErrors.has(error)) throw error;
      valid(false, 'STAGE_DB_UNAVAILABLE');
    } finally {
      client?.release(discard);
    }
  }

  async function lockedVersion(client, version) {
    const { rows: [row] } = await client.query('SELECT budget, parallel, used FROM ' +
      ns + '.versions WHERE version = $1 FOR UPDATE', [version]);
    valid(row, 'VERSION_NOT_FROZEN');
    return row;
  }

  async function readCohort(client, ref) {
    valid(matches(versionId, ref?.version) && matches(id, ref.cohort) &&
      matches(sha, ref.candidateSha) && matches(sha, ref.candidateTree) &&
      matches(hash, ref.planDigest), 'INVALID_COHORT_BINDING');
    const { rows: [row] } = await client.query(
      'SELECT candidate_sha, candidate_tree, plan_digest, cases FROM ' + ns +
      '.cohorts WHERE version = $1 AND cohort = $2', [ref.version, ref.cohort]);
    valid(row?.candidate_sha === ref.candidateSha && row.candidate_tree === ref.candidateTree &&
      row.plan_digest === ref.planDigest, 'COHORT_BINDING_MISMATCH');
    return row;
  }

  async function readCase(client, ref) {
    const cohort = await readCohort(client, ref);
    valid(matches(id, ref.caseId) && matches(id, ref.runId) &&
      matches(hash, ref.promptSha256) && matches(hash, ref.rubricSha256), 'INVALID_RUN_TUPLE');
    const pinned = cohort.cases.find(([caseId]) => caseId === ref.caseId);
    valid(pinned?.[1] === ref.promptSha256 && pinned?.[2] === ref.rubricSha256 &&
      pinned?.[3] === ref.rubricVersion && pinned?.[4] === ref.runId, 'CASE_BINDING_MISMATCH');
    const { rows: [run] } = await client.query(
      'SELECT run_id, state, original_digest, verdict FROM ' + ns +
      '.runs WHERE version = $1 AND cohort = $2 AND case_id = $3',
      [ref.version, ref.cohort, ref.caseId]);
    valid(!run || run.run_id === ref.runId, 'RUN_ID_MISMATCH');
    return run;
  }

  function project(run) {
    return { state: run?.state ?? 'unclaimed', original: !!run?.original_digest,
      verdict: run?.verdict ?? null };
  }

  async function freezeCohort({ planBytes, cohort, runIds, parallel, budget = 100 }) {
    const { cases: pinnedCases, ...binding } = boundPlan(planBytes);
    valid(Array.isArray(runIds) && runIds.length === pinnedCases.length &&
      Array.from(runIds).every((runId) => matches(id, runId)) &&
      new Set(runIds).size === pinnedCases.length, 'INVALID_RUN_SET');
    const cases = pinnedCases.map((row, index) => [...row, runIds[index]]);
    const ref = { ...binding, cohort };
    valid(matches(id, cohort) && Number.isSafeInteger(budget) && budget >= 1 && budget <= 100 &&
      Number.isSafeInteger(parallel) && parallel >= 1 && parallel <= 10 &&
      parallel <= budget, 'INVALID_VERSION_LIMITS');
    return tx(false, async (db) => {
      await db.query('INSERT INTO ' + ns +
        '.versions (version, budget, parallel) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [ref.version, budget, parallel]);
      const row = await lockedVersion(db, ref.version);
      valid(row.budget === budget && row.parallel === parallel, 'VERSION_LIMITS_CHANGED');
      await db.query('INSERT INTO ' + ns +
        '.cohorts (version, cohort, candidate_sha, candidate_tree, plan_digest, cases)' +
        ' VALUES ($1, $2, $3, $4, $5, $6::jsonb) ON CONFLICT DO NOTHING',
      [ref.version, cohort, ref.candidateSha, ref.candidateTree, ref.planDigest, JSON.stringify(cases)]);
      valid(jsonEqual((await readCohort(db, ref)).cases, cases), 'COHORT_CASES_CHANGED');
      return ref;
    });
  }

  // Only a newly committed intent authorizes the owning caller's sole dispatch.
  // A lost response, crash or ambiguous COMMIT result does not mint another grant.
  async function claim(ref) {
    valid(matches(versionId, ref?.version), 'INVALID_VERSION');
    return tx(false, async (db) => {
      const version = await lockedVersion(db, ref.version);
      const run = await readCase(db, ref);
      if (run) return { dispatch: false, ...project(run) };
      const { rows: [counts] } = await db.query(
        'SELECT (count(*) FILTER (WHERE state IN (\'intent\', \'unknown\')))::integer AS active,' +
        " (count(*) FILTER (WHERE case_id = $2 AND state IN ('intent', 'unknown')))::integer AS ambiguous," +
        ' (count(*) FILTER (WHERE run_id = $3))::integer AS reused FROM ' + ns +
        '.runs WHERE version = $1', [ref.version, ref.caseId, ref.runId]);
      valid(counts.reused === 0, 'RUN_ID_REUSED');
      valid(counts.ambiguous === 0, 'CASE_HAS_UNRESOLVED_DISPATCH');
      valid(version.used < version.budget, 'VERSION_BUDGET_EXHAUSTED');
      valid(counts.active < version.parallel, 'VERSION_CONCURRENCY_EXHAUSTED');
      await db.query('INSERT INTO ' + ns +
        ".runs (version, cohort, case_id, run_id, state) VALUES ($1, $2, $3, $4, 'intent')",
      [ref.version, ref.cohort, ref.caseId, ref.runId]);
      await db.query('UPDATE ' + ns + '.versions SET used = used + 1 WHERE version = $1',
        [ref.version]);
      return { dispatch: true, ...project({ state: 'intent' }) };
    });
  }

  // Only the authorized Stage worker/reconciler may attest outcomes. Never call
  // settle('sent') while the provider request is still in flight. A missing
  // receipt, timeout, or disconnect alone is 'unknown', not 'not-sent'.
  async function settle(ref, { state, originalDigest = null, verdict = null }) {
    valid(matches(versionId, ref?.version) && ['sent', 'not-sent', 'unknown'].includes(state) &&
      (originalDigest === null || (state === 'sent' && matches(hash, originalDigest))) &&
      (verdict === null || (originalDigest !== null && ['pass', 'fail'].includes(verdict))),
    'INVALID_RESULT');
    return tx(false, async (db) => {
      await lockedVersion(db, ref.version);
      const row = await readCase(db, ref);
      valid(row, 'RUN_NOT_CLAIMED');
      valid(row.state === 'intent' || (row.state === 'unknown' && state === 'sent') || row.state === state,
        'OUTCOME_IMMUTABLE');
      valid((!row.original_digest || row.original_digest === originalDigest) &&
        (!row.verdict || row.verdict === verdict), 'ORIGINAL_OR_VERDICT_IMMUTABLE');
      if (row.state !== state || row.original_digest !== originalDigest || row.verdict !== verdict) {
        await db.query('UPDATE ' + ns +
          '.runs SET state = $4, original_digest = $5, verdict = $6' +
          ' WHERE version = $1 AND cohort = $2 AND case_id = $3',
        [ref.version, ref.cohort, ref.caseId, state, originalDigest, verdict]);
      }
      return project({ state, original_digest: originalDigest, verdict });
    });
  }

  // Reconnect starts here, not with a fresh launch. One MVCC snapshot; no claims,
  // releases, time-based state changes or report-time writes.
  async function report(ref) {
    return tx(true, async (db) => {
      const cohort = await readCohort(db, ref);
      const { rows } = await db.query('SELECT case_id, run_id, state, original_digest, verdict FROM ' +
        ns + '.runs WHERE version = $1 AND cohort = $2', [ref.version, ref.cohort]);
      const byCase = new Map(rows.map((row) => [row.case_id, row]));
      const cases = cohort.cases.map(([caseId, , , , runId]) => {
        const row = byCase.get(caseId);
        return { caseId, runId, ...project(row) };
      });
      return {
        denominator: cases.length,
        sent: cases.filter((x) => x.state === 'sent').length,
        originals: cases.filter((x) => x.original).length,
        qualified: cases.filter((x) => x.verdict === 'pass').length,
        cases,
      };
    });
  }
  return { freezeCohort, claim, settle, report };
}

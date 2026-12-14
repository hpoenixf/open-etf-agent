// Run through the disposable v118 PostgreSQL fixture with --admission-history.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from 'pg';

const source = resolve(process.argv[2] ?? '.');
const moduleAt = name => import(pathToFileURL(join(source, 'src', name)).href);
// A separately archived historical checkout uses its own original module names.
const pinnedArchive = process.argv[3] === '--pinned-archive';
const {createSharedAdmission} = await moduleAt(pinnedArchive ? 'admission.mjs' : 'admission/owner.mts');
const {openSession} = await moduleAt(pinnedArchive ? 'session.mjs' : 'session/owner.mts');
const {submitRun, run} = await moduleAt(pinnedArchive ? 'runtime.mjs' : 'composition/runtime.mts');

const sqlCount = `SELECT COALESCE(sum(calls), 0)::text AS calls
  FROM public.pg_stat_statements
  WHERE userid = (SELECT oid FROM pg_roles WHERE rolname = current_user)
    AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
    AND query NOT LIKE '%pg_stat_statements%'`;

async function measure() {
  const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
  const url = new URL(connectionString);
  assert.equal(url.hostname, '127.0.0.1');
  const suffix = /^runtime_([0-9a-f]{12})$/.exec(url.username)?.[1];
  assert.ok(suffix && url.pathname === '/qualification_' + suffix);
  const observer = new Client({connectionString});
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'admission-history-')));
  let session, admission;
  try {
    await observer.connect();
    assert.ok((await observer.query("SELECT to_regclass('fixture_probe.admission_clock') AS t")).rows[0].t);
    const workspace = randomUUID();
    const postgres = namespace => ({connectionString, workspace, namespace});
    session = await openSession({directory, postgres:postgres('runs'), clock:() => Date.now(), leaseMs:30000});
    admission = await createSharedAdmission({directory, postgres:postgres('route'), routeId:'history-fixture', capacity:1});
    const options = (runId, gateway) => ({
      question:'Synthetic admission history.', gateway, requireReport:false, outputRoot:join(directory, 'outputs'),
      durable:{store:session, runId, grantId:runId, rootLimits:{model:1, tool:1}, bindings:{
        gateway:{mode:'fixture', provider:'local', protocol:'fixture@1', model:'synthetic', version:'1'},
        plugins:[], adapters:[]
      }}
    });
    const reply = {kind:'final', text:'Synthetic completion.', usage:null};
    async function historicalTicket(index) {
      const runId = 'historical-' + index;
      const dispatched = Promise.withResolvers(), late = Promise.withResolvers();
      let identity;
      const gateway = admission.wrap({mode:'fixture', next() { dispatched.resolve(); return late.promise; }},
        {session, runId, beforeDispatch(_input, ticket) { identity = ticket.ticketId; }});
      const task = options(runId, gateway);
      await submitRun(task);
      const running = run(task);
      try {
        await Promise.race([dispatched.promise, running.then(() => { throw new Error('EARLY_HISTORY_EXIT'); })]);
        const ticket = admission.inspect(identity);
        const realNow = Date.now;
        try {
          Date.now = () => ticket.createdAt + 7200001;
          const recovery = admission.recoverExpiredOwner({session, ticketId:identity, expectedTicketSha256:ticket.ticketSha256});
          assert.equal(recovery.release.refund, false);
          assert.equal(recovery.release.replay, false);
        } finally { Date.now = realNow; }
      } finally {
        late.resolve(reply);
        await running;
      }
    }
    async function probe(history) {
      const runId = 'sample-history-' + history;
      const admitted = Promise.withResolvers(), resume = Promise.withResolvers();
      const gateway = admission.wrap({mode:'fixture', async next() { return reply; }}, {
        session, runId, beforeDispatch(_input, ticket) {
          admitted.resolve({id:ticket.ticketId, time:performance.now()});
          return resume.promise;
        }
      });
      const task = options(runId, gateway);
      await submitRun(task);
      const baseline = Number((await observer.query(sqlCount)).rows[0].calls);
      let last = performance.now(), worst = 0;
      const timer = setInterval(() => {
        const now = performance.now();
        worst = Math.max(worst, now - last - 1);
        last = now;
      }, 1);
      await delay(3);
      const start = performance.now();
      const running = run(task);
      try {
        const mark = await Promise.race([admitted.promise, running.then(() => { throw new Error('EARLY_PROBE_EXIT'); })]);
        await delay(3);
        clearInterval(timer);
        const final = Number((await observer.query(sqlCount)).rows[0].calls);
        const timing = await observer.query('SELECT elapsed_ms FROM fixture_probe.admission_clock WHERE ticket_id = $1', [mark.id]);
        assert.equal(timing.rowCount, 1);
        const rounded = n => Number(n.toFixed(2));
        return {history, sqlCalls:final-baseline, admissionTxnMs:rounded(timing.rows[0].elapsed_ms),
          runToBeforeDispatchMs:rounded(mark.time-start), maxTimerDelayMs:rounded(worst)};
      } finally {
        clearInterval(timer);
        resume.resolve();
        assert.equal((await running).status, 'completed');
      }
    }
    const measurements = [];
    let current = 0;
    for (const count of [0, 20, 100]) {
      while (current < count) await historicalTicket(++current);
      const items = admission.snapshot().requests;
      assert.equal(items.filter(t => t.expiryStop && t.localRelease && t.state === 'unknown').length, count);
      measurements.push(await probe(count));
    }
    // Corruption in a historical receipt must still refuse a new synthetic dispatch.
    const oldTicket = admission.snapshot().requests.find(ticket => ticket.runId === 'historical-1');
    const scope = createHash('sha256').update(JSON.stringify([workspace, 'admission', 'route'])).digest('hex');
    await observer.query("SELECT set_config('open_etf_runtime.scope', $1, false)", [scope]);
    const privileges = await observer.query(`SELECT
      has_column_privilege(current_user, 'open_etf_runtime.expiry_stops', 'event_hash', 'UPDATE') AS stop_writer,
      has_column_privilege(current_user, 'open_etf_runtime.local_releases', 'intent_hash', 'UPDATE') AS release_writer`);
    assert.deepEqual(privileges.rows, [{stop_writer:false, release_writer:false}]);
    const applyFault = (kind, enabled) => observer.query(
      'SELECT fixture_probe.set_receipt_fault($1, $2, $3, $4)', [scope, oldTicket.ticketId, kind, enabled]
    );
    for (const [kind, refusal] of [['stop','ADMISSION_STOP_CORRUPT'], ['release','ADMISSION_RELEASE_CORRUPT']]) {
      await applyFault(kind, true);
      try {
        assert.throws(() => admission.snapshot(), {code:refusal});
        let calls = 0;
        const runId = 'blocked-' + kind;
        const gateway = admission.wrap({mode:'fixture', async next() { ++calls; return reply; }}, {session, runId});
        const task = options(runId, gateway);
        await submitRun(task);
        assert.equal((await run(task)).status, 'failed');
        assert.equal(calls, 0);
      } finally { await applyFault(kind, false); }
    }
    assert.equal(admission.snapshot().occupied, 0);
    console.log('Corrupt stop and release each refused a new dispatch; restored receipts kept zero occupied slots.');
    return measurements;
  } finally {
    admission?.close();
    session?.close();
    await observer.end().catch(() => {});
    await rm(directory, {recursive:true, force:true});
  }
}
try { for (const row of await measure()) console.log(JSON.stringify(row)); }
catch (error) {
  const diagnostic = String(error?.code ?? error?.message);
  console.error(/^[A-Z][A-Z0-9_]{0,79}$/.test(diagnostic) ? diagnostic : 'HISTORY_SAMPLE_FAILED');
  process.exitCode = 1;
}

// Bounded PostgreSQL snapshot/maintenance sample. Called only by the disposable cold-snapshot runner.
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {DatabaseSync} from 'node:sqlite';
import {Client} from 'pg';
import {createSharedAdmission} from '../../src/admission/owner.mts';
import {createResearchProject, submitResearchTask, cancelResearchTask, inspectResearchCapacity, workResearchTask} from '../../src/research-project/project.mts';
import {importProjectSources} from '../../src/research-project/sources.mts';

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const url = new URL(connectionString);
const suffix = /^runtime_([0-9a-f]{12})$/.exec(url.username)?.[1];
assert.ok(url.hostname === '127.0.0.1' && suffix && url.pathname === '/qualification_' + suffix);
process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = connectionString;
const hash = input => createHash('sha256').update(input).digest('hex');
const ms = n => Number(n.toFixed(2));
const taskId = 'cancelled-sample';
const counts = async monitor => {
  const row = (await monitor.query(`SELECT COALESCE(sum(calls),0)::text AS calls,
      COALESCE(sum(calls) FILTER (WHERE query ~* '^(INSERT|UPDATE|DELETE|MERGE)[[:space:]]'),0)::text AS writes
    FROM public.pg_stat_statements
    WHERE userid = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND query NOT LIKE '%pg_stat_statements%'`)).rows[0];
  return {calls:Number(row.calls), writes:Number(row.writes)};
};
async function observe(monitor, project, workspace, route, count) {
  const owner = await createSharedAdmission({directory:project, routeId:route, readOnly:true, existingOnly:true,
    postgres:{connectionString, workspace, namespace:route}});
  let snapshot, elapsed, timerDelay, queryCount;
  try {
    const before = await counts(monitor);
    const start = performance.now();
    const tick = new Promise(resolve => setTimeout(() => resolve(ms(Math.max(0, performance.now()-start-1))), 1));
    snapshot = owner.snapshot();
    elapsed = ms(performance.now()-start);
    timerDelay = await tick;
    const after = await counts(monitor);
    assert.equal(after.writes, before.writes);
    queryCount = after.calls-before.calls;
    assert.equal(snapshot.occupied, 0);
    assert.equal(snapshot.requests.length, count);
    for (const [i, ticket] of snapshot.requests.entries()) {
      assert.equal(ticket.runId, 'synthetic-' + (i+1));
      assert.equal(ticket.state, 'completed');
      assert.equal(ticket.fallbackModel, (i+1)%4 === 0 ? 'mimo-v2.6-flash' : undefined);
      if (i > 0) assert.ok(snapshot.requests[i-1].sequence < ticket.sequence);
    }
    for (const index of new Set([0, Math.floor(count/2), count-1])) {
      const ticket = snapshot.requests[index];
      if (ticket) assert.deepEqual(owner.inspect(ticket.ticketId), ticket);
    }
  } finally { owner.close(); }
  // A terminal Project reaches both real maintenance sweeps without any provider dispatch.
  const before = await counts(monitor);
  const start = performance.now();
  let gatewayCalls = 0;
  const outcome = await workResearchTask({projectDir:project, runId:taskId,
    gateway:{mode:'fixture', async next() { ++gatewayCalls; throw new Error('UNEXPECTED_DISPATCH'); }}});
  const workElapsed = ms(performance.now()-start);
  const after = await counts(monitor);
  assert.equal(gatewayCalls, 0);
  assert.equal(outcome.run.status, 'cancelled');
  assert.equal(outcome.run.rootUsage.model, 0);
  return {history:count, snapshotSql:queryCount, snapshotWrites:0, snapshotMs:elapsed, timerMs:timerDelay,
    projectWorkSql:after.calls-before.calls, projectWorkMs:workElapsed, gatewayCalls};
}
async function seed(monitor) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cold-admission-')));
  try {
    // Preserve the existing offline reader on a database predating optional ticket appendices.
    const offline = join(root, 'offline');
    await mkdir(offline);
    const local = await createSharedAdmission({directory:offline, routeId:'synthetic-local'});
    local.close();
    const filename = join(offline, 'admission.sqlite');
    const originalBytes = hash(await readFile(filename));
    const readonly = await createSharedAdmission({directory:offline, routeId:'synthetic-local', readOnly:true});
    try {
      assert.deepEqual(readonly.snapshot(), {routeId:'synthetic-local', capacity:1, maxQueue:8, occupied:0, requests:[]});
    } finally { readonly.close(); }
    const disk = new DatabaseSync(filename, {readOnly:true});
    try {
      const tables = disk.prepare("SELECT name FROM sqlite_master WHERE name IN ('expiry_stops','local_releases','fallback_routes')").all();
      assert.deepEqual(tables, []);
    } finally { disk.close(); }
    assert.equal(hash(await readFile(filename)), originalBytes);
    assert.deepEqual(await readdir(offline), ['admission.sqlite']);
    const project = join(root, 'project');
    await mkdir(project);
    const config = {schemaVersion:'research-project@1', gateway:{mode:'fixture',provider:'local',protocol:'fixture@1',model:'synthetic'}, capabilities:['report']};
    const created = await createResearchProject({directory:project, config});
    const file = join(root, 'source.md');
    await writeFile(file, 'Synthetic source for a cancelled Project.');
    const manifest = await importProjectSources({projectDir:project, files:[file]});
    await submitResearchTask({projectDir:project, runId:taskId, question:'Synthetic cold maintenance.', sourceManifestSha256:manifest.manifestSha256});
    await cancelResearchTask({projectDir:project, runId:taskId});
    const route = (await inspectResearchCapacity({projectDir:project,runId:taskId})).groupId;
    const workspace = created.projectId;
    const owner = await createSharedAdmission({directory:project, routeId:route, capacity:1, existingOnly:true,
      postgres:{connectionString, workspace, namespace:route}});
    owner.close();
    const scope = hash(JSON.stringify([workspace, 'admission', route]));
    await monitor.query("SELECT set_config('open_etf_runtime.scope', $1, false)", [scope]);
    const runner = promisify(execFile);
    let size = 0;
    for (const count of [0,20,100]) {
      const ids=[], reservations=[], runs=[], routed=[];
      while (size < count) {
        const runId = 'synthetic-' + ++size, ticket = randomUUID();
        ids.push(ticket); runs.push(runId); reservations.push(hash(JSON.stringify([runId, 'model', 1])));
        if (size%4 === 0) routed.push(ticket);
      }
      if (ids.length) {
        await monitor.query(`INSERT INTO open_etf_runtime.requests
          (request_id,reservation_id,root_id,run_id,model_ordinal,round,input_hash,owner,fence,deadline_at,state,created_at,updated_at)
          SELECT ticket,reservation,run_id,run_id,1,1,$4,'synthetic-owner',1,1800000000000,'completed',1700000000000,1700000000001
          FROM unnest($1::text[],$2::text[],$3::text[]) WITH ORDINALITY AS input(ticket,reservation,run_id,ordinal)
          ORDER BY ordinal`, [ids,reservations,runs,hash('synthetic-input')]);
        if (routed.length) await monitor.query(`INSERT INTO open_etf_runtime.fallback_routes(request_id,model)
          SELECT ticket,'mimo-v2.6-flash' FROM unnest($1::text[]) AS input(ticket)`, [routed]);
      }
      const result = await runner(process.execPath, [fileURLToPath(import.meta.url),'observe',project,workspace,route,String(count)],
        {env:process.env, timeout:60000, maxBuffer:65536});
      const row = JSON.parse(result.stdout);
      assert.equal(row.history, count);
      console.log(JSON.stringify(row));
    }
  } finally { await rm(root, {recursive:true,force:true}); }
}
const monitor = new Client({connectionString});
try {
  await monitor.connect();
  if (process.argv[2] === 'observe') {
    console.log(JSON.stringify(await observe(monitor, process.argv[3], process.argv[4], process.argv[5], Number(process.argv[6]))));
  } else await seed(monitor);
} catch (error) {
  const nested = String(error?.stderr ?? '').trim();
  const code = /^[A-Z][A-Z0-9_]{0,79}$/.test(nested) ? nested : String(error?.code ?? '');
  console.error(/^[A-Z][A-Z0-9_]{0,79}$/.test(code) ? code : 'COLD_SNAPSHOT_SAMPLE_FAILED');
  process.exitCode = 1;
} finally { await monitor.end().catch(() => {}); }

import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {appendFile, readFile, rename, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import pg from 'pg';
import {createSharedAdmission} from '../../src/admission/owner.mts';
import {PUBLICATION_BINDING} from '../../src/artifacts/publication.mts';
import {run, submitRun} from '../../src/composition/runtime.mts';
import {openSession} from '../../src/session/owner.mts';

const [phase, directory, workspace] = process.argv.slice(2);
const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const finishedId = 'published-before-restart', pendingId = 'dispatched-before-restart';
const answer = 'This original synthetic answer is durable.';
const receiptFile = join(directory, 'frozen.json'), callsFile = join(directory, 'fixture-calls');
const binding = namespace => ({connectionString, workspace, namespace});
const digest = value => createHash('sha256').update(value).digest('hex');

function options(session, admission, runId, next, publication) {
  return {question:'Synthetic database restart fixture.', outputRoot:join(directory,'outputs'),
    requireReport:false, publication,
    limits:{maxRounds:3, maxTools:2, timeoutMs:120000},
    gateway:admission.wrap({mode:'fixture',next},{session,runId}),
    durable:{store:session, runId, grantId:runId,
      bindings:{gateway:{mode:'fixture',provider:'local',protocol:'fixture@1',model:'pg-restart',version:'1'},
        plugins:[],adapters:publication ? [PUBLICATION_BINDING] : []}}
  };
}

async function waitFor(path) {
  const deadline=Date.now()+90000;
  while (Date.now()<deadline) {
    try { await stat(path); return; }
    catch (error) { if (error.code!=='ENOENT') throw error; }
    await delay(25);
  }
  throw Object.assign(new Error('Fixture barrier timed out'),{code:'FIXTURE_TIMEOUT'});
}

async function open(existingOnly) {
  const session=await openSession({directory, postgres:binding('runs'), existingOnly, leaseMs:30000, clock:()=>Date.now()});
  try {
    const admission=await createSharedAdmission({directory, routeId:'restart-route', postgres:binding('restart-route'),
      existingOnly, capacity:1, queueTimeoutMs:30000});
    return {session, admission};
  } catch (error) { session.close(); throw error; }
}

async function hold() {
  const {session,admission}=await open(false);
  const idle=new pg.Client({connectionString,application_name:'restart-fixture-idle'});
  let idleDisconnected=false;
  idle.on('error',()=>{idleDisconnected=true;});
  idle.on('end',()=>{idleDisconnected=true;});
  await idle.connect();
  const {rows:[server]}=await idle.query('SELECT pg_postmaster_start_time()::text AS started');
  const publish=options(session,admission,finishedId,async()=>{
    await appendFile(callsFile,finishedId+'\n');
    return {kind:'final',text:answer,usage:null};
  },true);
  await submitRun(publish);
  const completed=await run(publish);
  assert.equal(completed.status,'completed');
  const original=session.publication(finishedId);
  assert.equal(original.content.text,answer);
  assert.deepEqual(original.receipt,completed.publication);

  let dispatched;
  const entered=new Promise(resolve=>{dispatched=resolve;});
  const pending=options(session,admission,pendingId,async()=>{
    await appendFile(callsFile,pendingId+'\n');
    dispatched();
    // Keep the original synthetic remote attempt outstanding until the cold
    // reader has observed it and the operator has recorded a local release.
    return new Promise(()=>{});
  },false);
  await submitRun(pending);
  const live=run(pending);
  await Promise.race([entered, live.then(()=>{throw new Error('Expected an in-flight ticket');})]);
  // A later driver disconnect is expected when the server is restarted.
  void live.catch(()=>{});
  const state=admission.snapshot();
  assert.equal(state.occupied,1);
  assert.deepEqual(state.requests.map(ticket=>ticket.state),['completed','dispatched']);
  const usage={finished:session.inspect(finishedId).rootUsage,pending:session.inspect(pendingId).rootUsage};
  assert.deepEqual(usage,{finished:{model:1,tool:0},pending:{model:1,tool:0}});
  const before={receipt:original.receipt,digest:digest(original.content.text),state,usage,started:server.started};
  const tmp=receiptFile+'.tmp';
  await writeFile(tmp,JSON.stringify(before));
  await rename(tmp,receiptFile);
  await waitFor(join(directory,'cold-finished'));
  assert.equal(idleDisconnected,true);
  assert.equal(await readFile(callsFile,'utf8'),finishedId+'\n'+pendingId+'\n');
  console.log('Original process stayed alive through restart and observed its idle connection close');
  // The synthetic remote attempt intentionally has no terminal response.
  // Exiting this fixture after cold recovery cannot add a provider outcome.
  process.exit(0);
}

async function cold() {
  const before=JSON.parse(await readFile(receiptFile,'utf8'));
  const raw=new pg.Client({connectionString});
  await raw.connect();
  try {
    const {rows:[server]}=await raw.query('SELECT pg_postmaster_start_time()::text AS started');
    assert.notEqual(server.started,before.started);
  } finally { await raw.end(); }
  const {session,admission}=await open(true);
  try {
    const saved=session.publication(finishedId);
    assert.deepEqual(saved.receipt,before.receipt);
    assert.equal(saved.content.text,answer);
    assert.equal(digest(saved.content.text),before.digest);
    assert.deepEqual(session.publicationRevisions(finishedId).map(entry=>entry.receipt),[before.receipt]);
    assert.deepEqual(session.inspect(finishedId).rootUsage,before.usage.finished);
    assert.deepEqual(session.inspect(pendingId).rootUsage,before.usage.pending);
    const observed=admission.snapshot();
    assert.equal(observed.occupied,1);
    assert.deepEqual(observed.requests,before.state.requests);
    const ticket=observed.requests.find(row=>row.runId===pendingId);
    assert.equal(ticket.state,'dispatched');
    assert.deepEqual(admission.inspectReservation(ticket),ticket);

    const realClock=Date.now;
    let release;
    try {
      Date.now=()=>ticket.createdAt+7200001;
      release=admission.recoverExpiredOwner({session,ticketId:ticket.ticketId,expectedTicketSha256:ticket.ticketSha256}).release;
    } finally { Date.now=realClock; }
    assert.equal(release.remoteOutcome,'unknown');
    assert.equal(release.billingOutcome,'unknown');
    assert.equal(release.refund,false);
    assert.equal(release.replay,false);
    const after=admission.snapshot();
    assert.equal(after.occupied,0);
    assert.equal(after.requests.length,2);
    assert.deepEqual(after.requests[0],before.state.requests[0]);
    const retained=admission.inspect(ticket.ticketId);
    assert.equal(retained.state,'unknown');
    assert.equal(retained.expiryStop.originalTicketSha256,ticket.ticketSha256);
    assert.deepEqual(retained.localRelease,release);
    assert.equal(session.inspect(pendingId).status,'cancelled');
    assert.deepEqual(session.inspect(pendingId).rootUsage,before.usage.pending);
    assert.deepEqual(session.confirmPublication(before.receipt).receipt,before.receipt);
    assert.equal(await readFile(callsFile,'utf8'),finishedId+'\n'+pendingId+'\n');
    console.log('Cold server returned the original answer SHA-256',before.digest,'and both original tickets');
    console.log('Manual recovery changed occupied slots from 1 to 0; remote and billing remained unknown; 0 replays or refunds');
  } finally {admission.close();session.close();}
}

try {
  if(phase==='hold') await hold();
  else if(phase==='cold') await cold();
  else throw new Error('Invalid fixture phase');
} catch(error) {
  const code=/^[A-Z0-9_]{1,80}$/.test(error?.code)?error.code:'RESTART_FIXTURE_ERROR';
  const frame=String(error.stack).match(/v118-server-restart\.mjs:(\d+)/);
  console.error('Restart fixture',phase,code,frame?'line '+frame[1]:'');
  process.exit(1);
}

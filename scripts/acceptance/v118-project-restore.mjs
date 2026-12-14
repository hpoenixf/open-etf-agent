import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {
  createResearchProject, inspectResearchCapacity, inspectResearchProject, inspectResearchTask,
  readResearchOutput, readResearchReport, submitResearchTask, workResearchTask
} from '../../src/research-project/project.mts';
import {importProjectSources} from '../../src/research-project/sources.mts';

const [operation, projectDir] = process.argv.slice(2);
const runId = 'paired-fixture-run';
const answer = 'The paired restore fixture completed.';
const reportText = '# Restore fixture\nCSV and Markdown are available.';
const hash = input => createHash('sha256').update(input).digest('hex');
const call = (id, name, args) => ({kind:'calls', calls:[{id, name, arguments:args}], usage:null});
const options = {projectDir, runId};

async function seed() {
  await createResearchProject({directory:projectDir, config:{
    schemaVersion:'research-project@1', capabilities:['report'],
    gateway:{mode:'fixture', provider:'test', protocol:'fixture@1', model:'paired-restore'}
  }});
  const sourcePath = join(projectDir, 'selected.md');
  await writeFile(sourcePath, 'The synthetic service exports CSV and Markdown.\n');
  const source = await importProjectSources({projectDir, files:[sourcePath]});
  await submitResearchTask({...options, question:'Which formats does the fixture support?',
    sourceManifestSha256:source.manifestSha256});
  let calls = 0;
  const gateway = {mode:'fixture', async next({messages}) {
    calls++;
    const results = messages.filter(message => message.role === 'tool').map(message => message.result);
    assert.ok(results.every(result => result.status === 'succeeded'));
    const page = results.find(result => result.value?.sourceId);
    if (!page) return call('read', 'read_page', {documentId:source.catalog.documents[0].id, page:1});
    if (!results.some(result => result.value?.path === 'report.md'))
      return call('report', 'save_report', {text:reportText, sourceIds:[page.value.sourceId]});
    return {kind:'final', text:answer, usage:null};
  }};
  const finished = await workResearchTask({...options, gateway});
  assert.equal(finished.run.status, 'completed');
  assert.equal(calls, 3);
  console.log('New synthetic Project finished with three fixture calls and a saved report');
}

async function snapshot() {
  const {run} = await inspectResearchTask(options);
  const report = await readResearchReport(options);
  const output = await readResearchOutput(options);
  const capacity = await inspectResearchCapacity(options);
  assert.equal(run.status, 'completed');
  assert.equal(run.snapshot.answer, answer);
  assert.equal(report.report.sha256, hash(report.report.text));
  assert.ok(report.report.text.includes(reportText));
  if (output.report) assert.equal(output.report.sha256, report.report.sha256);
  if (output.answer) assert.equal(output.answer.sha256, hash(output.answer.text));
  assert.equal(run.rootUsage.model, 3);
  assert.ok(Number.isSafeInteger(run.rootUsage.tool) && run.rootUsage.tool >= 1);
  assert.deepEqual(capacity.requests.map(ticket => ticket.state), ['completed', 'completed', 'completed']);
  assert.deepEqual(capacity.requests.map(ticket => ticket.modelOrdinal), [1,2,3]);
  assert.equal(new Set(capacity.requests.map(ticket => ticket.ticketId)).size, 3);
  const files = await readdir(projectDir, {recursive:true});
  assert.ok(!files.some(name => /\.sqlite(?:$|-)/.test(name)));
  const project = JSON.parse(await readFile(join(projectDir,'project.json'),'utf8'));
  assert.equal(project.persistence,'postgres@1');
  assert.equal(project.projectId,capacity.projectId);
  // This local comparison includes full original ticket objects, receipts,
  // report revision and counters. Only hashes and counts go into job output.
  console.log(JSON.stringify({
    projectId:project.projectId, runId:run.runId, directory:run.directory,
    answer:hash(run.snapshot.answer), report:report.report.sha256,
    revision:report.revision, reportReceipt:report.receipt,
    publication:output.publication?.receipt ?? null,
    usage:run.rootUsage, tickets:capacity.requests
  }));
}

async function rejectEmptyDatabase() {
  await assert.rejects(() => inspectResearchProject({projectDir}), error => error.code === 'PROJECT_CAPACITY_OWNER_MISSING');
  await assert.rejects(() => inspectResearchTask(options), error => error.code === 'SESSION_NOT_FOUND');
  await assert.rejects(() => readResearchReport(options), error => error.code === 'SESSION_NOT_FOUND');
  console.log('The mounted Project refused its original Run and report against an empty migrated database');
}

try {
  const fixture = new URL(process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL);
  assert.equal(process.env.OPEN_ETF_AGENT_RUNTIME_STORE,'postgres');
  assert.equal(fixture.hostname,'127.0.0.1');
  assert.match(fixture.username,/^runtime_[0-9a-f]{12}$/);
  assert.match(fixture.pathname,/^\/(qualification|empty|restored)_[0-9a-f]{12}$/);
  globalThis.fetch = () => { throw new Error('External transport is disabled in this fixture'); };
  if (operation === 'seed') await seed();
  else if (operation === 'snapshot') await snapshot();
  else if (operation === 'empty') await rejectEmptyDatabase();
  else throw new Error('Unknown fixture operation');
} catch (error) {
  const code = /^[A-Z0-9_]+$/.test(error?.code) ? error.code : 'RESTORE_FIXTURE_FAILED';
  const frame = String(error.stack).match(/v118-project-restore\.mjs:(\d+)(?::\d+)?/);
  console.error('Project restore fixture', operation, code, frame ? 'line '+frame[1] : '');
  process.exitCode = 1;
}

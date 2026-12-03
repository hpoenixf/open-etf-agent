import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openMcpConnections } from './mcp-connections.mjs';
import { connectionFixture } from '../fixtures/mcp-connections/harness.mjs';
import { openSession } from './session.mjs';
import { submitRun, run } from './runtime.mjs';

/** Provider-free acceptance through the ordinary Runtime, Tool Host and report
 * store. All services are local SDK stdio children; all inputs are synthetic. */
export async function runMcpConnectionReplay(outputDirectory) {
  const directory = resolve(outputDirectory), projectDir = join(directory, 'project');
  await mkdir(projectDir, { recursive: true });
  const good = await connectionFixture(join(directory, 'fixtures'), 'healthy');
  const broken = await connectionFixture(join(directory, 'fixtures'), 'broken');
  const connections = [good.config, broken.config];
  const openOwner = () => openMcpConnections({ projectDir, projectId: 'synthetic-research', connections, timeoutMs: 2000 });
  let owner = await openOwner(), session;
  const runId = 'connection-research', question = 'Compare the two synthetic pages and save a cited report while an optional source is unavailable.';
  let modelCalls = 0;
  const gateway = { mode: 'fixture', async next({ messages }) {
    modelCalls++;
    const results = messages.filter(message => message.role === 'tool').map(message => message.result);
    if (results.length && (results[0].status !== 'failed' || results[0].connectionFailure?.outcome !== 'unknown' || results.slice(1).some(result => result.status !== 'succeeded'))) throw Error('synthetic MCP failure isolation mismatch');
    const proposal = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }], usage: null });
    if (!results.length) return proposal('broken-read', 'mcp_broken__read_page', { documentId: 'atlas-a', page: 1 });
    if (results.length === 1) return proposal('source-a', 'mcp_healthy__read_page', { documentId: 'atlas-a', page: 1 });
    if (results.length === 2) return proposal('source-b', 'mcp_healthy__read_page', { documentId: 'atlas-b', page: 1 });
    if (results.length === 3) return proposal('save', 'save_report', {
      text: '# Connection recovery fixture\n\nThis provider-free synthetic report uses the existing Runtime and persisted source identities. The unavailable optional MCP connection did not block the healthy source or report delivery.',
      sourceIds: results.slice(1).map(result => result.value.sourceId)
    });
    return { kind: 'final', text: 'The synthetic research report was saved using two original source pages.', usage: null };
  } };
  async function options() {
    const extensions = await owner.extensions(runId), binding = await owner.binding(runId);
    return { question, gateway, outputRoot: join(directory, 'runs'), extensions, requireReport: true,
      allowedTools: ['mcp_healthy__read_page', 'mcp_broken__read_page', 'save_report'], allowedDocuments: ['atlas-a', 'atlas-b'],
      limits: { maxRounds: 8, maxTools: 8, timeoutMs: 30000 },
      durable: { store: session, runId, grantId: 'synthetic-mcp-research', bindings: {
        gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'connection-replay', version: '1' }, plugins: [], adapters: [binding]
      } } };
  }
  try {
    const checked = await owner.checkAll();
    assert.equal(checked[0].status, 'ready'); assert.equal(checked[1].status, 'ready');
    await owner.enable('healthy', { inventoryHash: checked[0].inventoryHash, tools: ['read_page', 'record_marker'] });
    await owner.enable('broken', { inventoryHash: checked[1].inventoryHash, tools: ['read_page'] });
    await owner.beginRun(runId);
    await broken.mode('disconnect-read');
    session = await openSession({ directory: join(directory, 'session') });
    await submitRun(await options()); const completed = await run(await options());
    assert.equal(completed.status, 'completed', completed.code); assert.ok(completed.receipt);
    const reportPath = join(completed.directory, 'report.md'), report = await readFile(reportPath);
    const oldSnapshot = await owner.readRun(runId), oldHistory = await owner.history(runId), callCount = modelCalls;
    await owner.close(); session.close(); session = null;
    owner = await openOwner(); session = await openSession({ directory: join(directory, 'session') });
    const cold = await run(await options());
    assert.equal(cold.status, 'completed'); assert.equal(modelCalls, callCount); assert.deepEqual(await readFile(reportPath), report);
    assert.deepEqual(await owner.readRun(runId), oldSnapshot); assert.deepEqual(await owner.history(runId), oldHistory);

    await owner.check('healthy'); await owner.beginRun('schema-before'); await good.mode('drift');
    await assert.rejects(owner.invoke('schema-before', 'mcp_healthy__read_page', { documentId: 'atlas-a', page: 1 }, { callId: 'blocked' }), /MCP_SCHEMA_CHANGED/);
    const changed = await owner.inspect('healthy');
    await owner.enable('healthy', { inventoryHash: changed.inventoryHash, tools: ['read_page', 'record_marker'] });
    await owner.beginRun('schema-after');
    await owner.invoke('schema-after', 'mcp_healthy__read_page', { documentId: 'atlas-a', page: 1 }, { callId: 'accepted-new-contract' });

    await owner.beginRun('unknown-effect'); await good.mode('lost-response');
    await assert.rejects(owner.invoke('unknown-effect', 'mcp_healthy__record_marker', { marker: 'synthetic-once' }, { callId: 'once' }), /MCP_CALL_OUTCOME_UNKNOWN/);
    const unknownHistory = await owner.history('unknown-effect');
    assert.equal(unknownHistory.invocations[0].status, 'unknown');
    await owner.close(); owner = await openOwner(); await good.mode('healthy');
    const recovered = await owner.check('healthy');
    await owner.enable('healthy', { inventoryHash: recovered.inventoryHash, tools: ['read_page', 'record_marker'] });
    await assert.rejects(owner.invoke('unknown-effect', 'mcp_healthy__record_marker', { marker: 'synthetic-once' }, { callId: 'once' }), /MCP_CALL_OUTCOME_UNKNOWN/);
    assert.deepEqual(await owner.history('unknown-effect'), unknownHistory);
    await owner.beginRun('recovered-new-run');
    await owner.invoke('recovered-new-run', 'mcp_healthy__read_page', { documentId: 'atlas-b', page: 1 }, { callId: 'new-read' });
    const effectCalls = (await good.calls()).filter(call => call.name === 'record_marker').length; assert.equal(effectCalls, 1);
    return { schemaVersion: 'mcp-connections-replay@1', mode: 'provider-free', node: process.version,
      runtime: { runId, status: completed.status, reportPath, coldRead: true, modelCalls },
      optionalFailureIsolated: true, schemaDriftBlocked: true, oldRunPreserved: true,
      unknownSideEffectCalls: effectCalls, recoveryNewRun: true,
      notVerified: ['remote credentials or OAuth', 'real providers or paid models', 'deployment', 'semantic research quality'] };
  } finally { await owner.close(); session?.close(); }
}

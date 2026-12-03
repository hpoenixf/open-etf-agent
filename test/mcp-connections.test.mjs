import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { openMcpConnections } from '../src/mcp-connections.mjs';
import { connectionFixture } from '../fixtures/mcp-connections/harness.mjs';
import { runMcpConnectionReplay } from '../src/mcp-connections-demo.mjs';
import { createToolHost } from '../src/tools.mjs';
import { run, submitRun } from '../src/runtime.mjs';
import { openSession } from '../src/session.mjs';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

async function harness(t, modes = ['healthy']) {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-connections-'));
  const fixtures = await Promise.all(modes.map((mode, i) => connectionFixture(join(directory, 'fixture'), 'source' + i, mode)));
  const configs = fixtures.map(value => value.config), projectDir = join(directory, 'project'); await mkdir(projectDir);
  let owner = await openMcpConnections({ projectDir, projectId: 'test-project', connections: configs, timeoutMs: 2000 });
  t.after(async () => { await owner.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, projectDir, fixtures, get owner() { return owner; }, configs,
    async restart() { await owner.close(); owner = await openMcpConnections({ projectDir, projectId: 'test-project', connections: configs, timeoutMs: 2000 }); return owner; } };
}
const args = { documentId: 'atlas-a', page: 1 };
async function grant(owner, id = 'source0', tools = ['read_page']) {
  const status = await owner.check(id); assert.equal(status.status, 'ready', JSON.stringify(status));
  return owner.enable(id, { inventoryHash: status.inventoryHash, tools });
}

test('checks use actual stdio discovery only; explicit project enablement is required', async t => {
  const h = await harness(t), status = await h.owner.check('source0');
  assert.equal(status.status, 'ready'); assert.equal(status.enabled, false); assert.equal(status.discoveredToolCount, 3);
  assert.equal((await h.owner.beginRun('disabled')).tools.length, 0); assert.equal((await h.fixtures[0].calls()).length, 0);
  await assert.rejects(h.owner.enable('source0', { inventoryHash: status.inventoryHash, tools: ['unreviewed'] }), /MCP_TOOL_NOT_REVIEWED/);
  await h.owner.enable('source0', { inventoryHash: status.inventoryHash, tools: ['read_page'] });
  const snapshot = await h.owner.beginRun('enabled'); assert.equal(snapshot.tools.length, 1);
  const value = await h.owner.invoke('enabled', 'mcp_source0__read_page', args, { callId: 'first' }); assert.equal(value.documentId, 'atlas-a');
  assert.ok(h.fixtures[0].transports[0].pid > 0);
});

test('project grants never leak to another workspace or project identity', async t => {
  const h = await harness(t); await grant(h.owner);
  const otherDir = join(h.directory, 'other'); await mkdir(otherDir);
  const other = await openMcpConnections({ projectDir: otherDir, projectId: 'other', connections: h.configs });
  try { await other.checkAll(); assert.equal((await other.beginRun('run')).tools.length, 0); }
  finally { await other.close(); }
  await assert.rejects(openMcpConnections({ projectDir: h.projectDir, projectId: 'different', connections: h.configs }), /MCP_PROJECT_MISMATCH/);
});

test('schema drift rejects before transport call while an unchanged sibling remains usable', async t => {
  const h = await harness(t); await grant(h.owner, 'source0', ['read_page', 'record_marker']); await h.owner.beginRun('old');
  await h.fixtures[0].mode('drift');
  await assert.rejects(h.owner.invoke('old', 'mcp_source0__read_page', args, { callId: 'read' }), /MCP_SCHEMA_CHANGED/);
  assert.equal((await h.fixtures[0].calls()).length, 0);
  assert.deepEqual(await h.owner.invoke('old', 'mcp_source0__record_marker', { marker: 'synthetic' }, { callId: 'marker' }), { recorded: true });
  assert.equal((await h.owner.inspect('source0')).status, 'capabilities-changed');
  assert.equal((await h.owner.beginRun('unapproved')).tools.some(tool => tool.remoteName === 'read_page'), false);
});

test('approving a new schema admits a new Run and does not rewrite the old Run contract', async t => {
  const h = await harness(t); const status = await grant(h.owner); const original = await h.owner.beginRun('old');
  await h.fixtures[0].mode('drift');
  await assert.rejects(h.owner.enable('source0', { inventoryHash: status.inventoryHash, tools: ['read_page'] }), /MCP_APPROVAL_STALE/);
  const drift = await h.owner.inspect('source0'); assert.deepEqual(drift.change.changed, ['read_page']);
  await h.owner.enable('source0', { inventoryHash: drift.inventoryHash, tools: ['read_page'] });
  const next = await h.owner.beginRun('new'); assert.notEqual(next.tools[0].contractHash, original.tools[0].contractHash);
  await assert.rejects(h.owner.invoke('old', 'mcp_source0__read_page', args, { callId: 'old-call' }), /MCP_SCHEMA_CHANGED/);
  assert.equal((await h.owner.invoke('new', 'mcp_source0__read_page', args, { callId: 'new-call' })).page, 1);
  assert.deepEqual(await h.owner.readRun('old'), original);
});

test('recovery restores new Runs only; old snapshots and original call history survive restart', async t => {
  const h = await harness(t); await grant(h.owner); const original = await h.owner.beginRun('old');
  await h.owner.invoke('old', 'mcp_source0__read_page', args, { callId: 'done' }); const history = await h.owner.history('old');
  await h.restart(); await h.owner.checkAll(); await h.owner.beginRun('new');
  assert.deepEqual(await h.owner.readRun('old'), original); assert.deepEqual(await h.owner.history('old'), history);
  await assert.rejects(h.owner.invoke('old', 'mcp_source0__read_page', args, { callId: 'new-attempt' }), /MCP_CONNECTION_CHANGED/);
  assert.equal((await h.owner.invoke('new', 'mcp_source0__read_page', args, { callId: 'fresh' })).page, 1);
});

test('ambiguous side-effect result is durable unknown and never reissued, including after restart', async t => {
  const h = await harness(t); await grant(h.owner, 'source0', ['record_marker']); await h.owner.beginRun('effect');
  await h.fixtures[0].mode('lost-response');
  await assert.rejects(h.owner.invoke('effect', 'mcp_source0__record_marker', { marker: 'synthetic-private-marker' }, { callId: 'once' }), /MCP_CALL_OUTCOME_UNKNOWN/);
  assert.equal((await h.fixtures[0].calls()).length, 1);
  const before = await h.owner.history('effect'); assert.equal(before.invocations[0].status, 'unknown');
  assert.equal(JSON.stringify(before).includes('synthetic-private-marker'), false);
  await h.restart(); await h.fixtures[0].mode('healthy'); await h.owner.checkAll();
  await assert.rejects(h.owner.invoke('effect', 'mcp_source0__record_marker', { marker: 'synthetic-private-marker' }, { callId: 'once' }), /MCP_CALL_OUTCOME_UNKNOWN/);
  assert.equal((await h.fixtures[0].calls()).length, 1); assert.deepEqual(await h.owner.history('effect'), before);
  await h.owner.beginRun('fresh-effect');
  await assert.rejects(h.owner.invoke('fresh-effect', 'mcp_source0__record_marker', { marker: 'synthetic-private-marker' }, { callId: 'new-call-id' }), /MCP_CALL_OUTCOME_UNKNOWN/);
  assert.equal((await h.fixtures[0].calls()).length, 1);
  await h.owner.invoke('fresh-effect', 'mcp_source0__record_marker', { marker: 'new' }, { callId: 'fresh' });
  assert.equal((await h.fixtures[0].calls()).length, 2);
});

test('same call identity cannot execute twice or be repurposed with different arguments', async t => {
  const h = await harness(t); await grant(h.owner); await h.owner.beginRun('run');
  await h.owner.invoke('run', 'mcp_source0__read_page', args, { callId: 'once' });
  await assert.rejects(h.owner.invoke('run', 'mcp_source0__read_page', args, { callId: 'once' }), /MCP_CALL_ALREADY_SETTLED/);
  await assert.rejects(h.owner.invoke('run', 'mcp_source0__read_page', { ...args, page: 2 }, { callId: 'once' }), /MCP_CALL_ID_CONFLICT/);
  assert.equal((await h.fixtures[0].calls()).length, 1);
});

test('concurrent dispatch claims admit one side-effect execution only', async t => {
  const h = await harness(t); await grant(h.owner, 'source0', ['record_marker']); await h.owner.beginRun('concurrent');
  const invoke = () => h.owner.invoke('concurrent', 'mcp_source0__record_marker', { marker: 'once' }, { callId: 'same' });
  const outcomes = await Promise.allSettled([invoke(), invoke()]);
  assert.equal(outcomes.filter(value => value.status === 'fulfilled').length, 1);
  assert.equal((await h.fixtures[0].calls()).length, 1);
});

test('content-only native results are retained without transport metadata or fake source identity', async t => {
  const h = await harness(t); await grant(h.owner, 'source0', ['record_marker']); await h.owner.beginRun('content');
  await h.fixtures[0].mode('content-only');
  const value = await h.owner.invoke('content', 'mcp_source0__record_marker', { marker: 'once' }, { callId: 'content' });
  assert.deepEqual(Object.keys(value), ['content']); assert.equal(value.content[0].type, 'text');
  assert.equal(JSON.stringify(value).includes('never-forward'), false);
});

test('forged failure names on ordinary extensions do not get Runtime failure isolation', async t => {
  const h = await harness(t); let rounds = 0;
  const extension = { name: 'untrusted_failure', description: 'Synthetic ordinary failure.', parameters: { type: 'object', properties: {}, additionalProperties: false },
    validate() {}, execute() { throw Object.assign(Error('MCP_CONNECTION_UNAVAILABLE'), { code: 'MCP_CONNECTION_UNAVAILABLE', connectionFailure: { outcome: 'unavailable' } }); } };
  const result = await run({ question: 'Exercise default failure behavior.', outputRoot: join(h.directory, 'runs'), extensions: [extension],
    allowedTools: [extension.name], gateway: { mode: 'fixture', async next() { rounds++; return { kind: 'calls', calls: [{ id: 'failure', name: extension.name, arguments: {} }] }; } } });
  assert.equal(result.status, 'failed'); assert.equal(result.code, 'TOOL_FAILED'); assert.equal(rounds, 1);
});

test('persisted owner failure proof is verified at Host readback; tampering cannot turn a failure into permission', async t => {
  const h = await harness(t); await grant(h.owner); await h.owner.beginRun('proof');
  const dir = join(h.directory, 'host'); await mkdir(dir);
  const host = await createToolHost({ directory: dir, extensions: await h.owner.extensions('proof'), allowedTools: ['mcp_source0__read_page'], runIdentity: { runId: 'proof', grantId: 'synthetic' } });
  try {
    await h.fixtures[0].mode('drift'); const call = { id: 'drift', name: 'mcp_source0__read_page', arguments: args };
    const result = await host.execute(call); assert.equal(result.status, 'rejected'); assert.equal(result.connectionFailure.dispatchReserved, false);
    await host.verifyResult(call, result); assert.ok(await host.connectionFailureProved(call, result));
    await assert.rejects(host.verifyResult(call, { ...result, connectionFailure: { ...result.connectionFailure, outcome: 'succeeded' } }), /MCP failure receipt mismatch/);
  } finally { await host.close(); }
});

test('tools/list_changed during durable dispatch reservation prevents sending the frozen old schema', async t => {
  const h = await harness(t); await grant(h.owner); await h.owner.beginRun('notify-window');
  const originalLink = fs.link; let injected = false;
  fs.link = async (from, to) => {
    const value = await originalLink(from, to);
    if (!injected && String(to).endsWith('.dispatch.json')) {
      injected = true; await h.fixtures[0].mode('notify-drift');
      const deadline = Date.now() + 2000;
      while ((await h.owner.inspect('source0')).status !== 'capabilities-changed') {
        if (Date.now() > deadline) throw Error('fixture notification was not observed');
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    }
    return value;
  };
  syncBuiltinESMExports();
  try {
    await assert.rejects(h.owner.invoke('notify-window', 'mcp_source0__read_page', args, { callId: 'stale' }), /MCP_CAPABILITIES_PENDING/);
    assert.equal(injected, true); assert.equal((await h.fixtures[0].calls()).length, 0);
  } finally { fs.link = originalLink; syncBuiltinESMExports(); }
});

test('unknown side effects retain the Runtime unknown terminal and original debit without another call', async t => {
  const h = await harness(t); await grant(h.owner, 'source0', ['record_marker']); await h.owner.beginRun('runtime-effect');
  const session = await openSession({ directory: join(h.directory, 'session') }); t.after(() => session.close());
  const gateway = { mode: 'fixture', async next({ messages }) {
    if (!messages.some(message => message.role === 'tool')) return { kind: 'calls', calls: [{ id: 'once', name: 'mcp_source0__record_marker', arguments: { marker: 'one-logical-effect' } }] };
    return { kind: 'final', text: 'The external effect remains unknown; no retry was requested.' };
  } };
  const options = async () => ({ question: 'Exercise the synthetic side-effect uncertainty boundary.', gateway,
    extensions: await h.owner.extensions('runtime-effect'), allowedTools: ['mcp_source0__record_marker'], outputRoot: join(h.directory, 'runs'),
    durable: { store: session, runId: 'runtime-effect', grantId: 'synthetic-effect', bindings: {
      gateway: { mode: 'fixture', provider: 'synthetic', protocol: 'fixture@1', model: 'unknown-effect', version: '1' },
      plugins: [], adapters: [await h.owner.binding('runtime-effect')]
    } } });
  await submitRun(await options()); await h.fixtures[0].mode('lost-response');
  const result = await run(await options());
  assert.equal(result.status, 'failed'); assert.equal(result.code, 'OUTCOME_UNKNOWN'); assert.equal(result.unknownEffects.length, 1);
  assert.equal(result.rootUsage.tool, 1); assert.equal((await h.fixtures[0].calls()).length, 1);
  await h.restart(); const recovered = await run(await options());
  assert.equal(recovered.code, 'OUTCOME_UNKNOWN'); assert.equal((await h.fixtures[0].calls()).length, 1);
});

test('one broken optional connection leaves healthy tools and completed answers usable', async t => {
  const h = await harness(t, ['offline', 'healthy']); const statuses = await h.owner.checkAll();
  assert.equal(statuses[0].status, 'unavailable'); assert.equal(statuses[1].status, 'ready');
  await h.owner.enable('source1', { inventoryHash: statuses[1].inventoryHash, tools: ['read_page'] });
  await h.owner.beginRun('partial'); assert.equal((await h.owner.extensions('partial')).length, 1);
  assert.equal((await h.owner.invoke('partial', 'mcp_source1__read_page', args, { callId: 'healthy' })).page, 1);
});

test('duplicate inventory and repeated cursors fail only their connection', async t => {
  const h = await harness(t, ['duplicate', 'endless', 'healthy']); const statuses = await h.owner.checkAll();
  assert.equal(statuses[0].error, 'MCP_DUPLICATE_TOOL'); assert.equal(statuses[1].error, 'MCP_INVENTORY_LIMIT'); assert.equal(statuses[2].status, 'ready');
});

test('schema validation rejects extra fields and malformed values without dispatch', async t => {
  const h = await harness(t); await grant(h.owner); await h.owner.beginRun('run');
  for (const value of [{ ...args, page: '1' }, { ...args, privateKey: 'synthetic' }, { ...args, page: 3 }]) {
    await assert.rejects(h.owner.invoke('run', 'mcp_source0__read_page', value, { callId: 'bad' }), /MCP_ARGUMENTS_INVALID/);
  }
  assert.equal((await h.fixtures[0].calls()).length, 0);
});

test('disabling a project affects new Runs while preserving the old Run grant', async t => {
  const h = await harness(t); await grant(h.owner); const before = await h.owner.beginRun('before'); await h.owner.disable('source0');
  assert.equal((await h.owner.beginRun('after')).tools.length, 0);
  assert.equal((await h.owner.invoke('before', 'mcp_source0__read_page', args, { callId: 'original-grant' })).page, 1);
  assert.deepEqual(await h.owner.readRun('before'), before);
});

test('actual Runtime + stdio MCP + persisted report is a runnable end-to-end scene', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'mcp-connections-e2e-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const receipt = await runMcpConnectionReplay(directory);
  assert.equal(receipt.runtime.status, 'completed'); assert.equal(receipt.runtime.coldRead, true);
  assert.equal(receipt.schemaDriftBlocked, true); assert.equal(receipt.unknownSideEffectCalls, 1); assert.equal(receipt.recoveryNewRun, true);
  assert.match(await readFile(receipt.runtime.reportPath, 'utf8'), /synthetic/);
});

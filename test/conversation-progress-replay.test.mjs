import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import {
  cancelConversationMessage,
  createConversation,
  inspectConversation,
  readConversationMessage,
  resumeConversationMessage,
  submitConversationMessage,
  workConversationMessage
} from '../src/conversation/service.mts';
import { startLocalGui } from '../src/gui-host/server.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { inspectResearchTask } from '../src/research-project/project.mts';

const exec = promisify(execFile);

async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/turn-progress-'));
  const ref = { projectDir, conversationId: 'private', messageId: 'turn' };
  const base = '/api/conversations/private/messages/turn';
  const endpoint = base + '/progress/events';
  let gui = await startLocalGui({ projectDir });
  t.after(async () => {
    await gui.close();
    await rm(projectDir, { recursive: true, force: true });
  });
  const get = (path, init) => fetch(gui.origin + path, init);
  const read = async (after) => {
    const reply = await get(endpoint + (after === undefined ? '' : '?after=' + after));
    assert.equal(reply.status, 200);
    return reply.json();
  };
  const cli = async (after, conversation = 'private') =>
    JSON.parse(
      (
        await exec(process.execPath, [
          'src/conversation-cli.mjs',
          'progress',
          '--project',
          projectDir,
          '--conversation',
          conversation,
          '--message',
          'turn',
          ...(after ? ['--after', after] : [])
        ])
      ).stdout
    );
  const { manifestSha256, catalog } = await importProjectSources({
    projectDir,
    files: [resolve('src/gui/etf-fees.md')]
  });
  const admit = async (conversationId) => {
    await createConversation({ projectDir, conversationId });
    return submitConversationMessage({
      ...ref,
      conversationId,
      text: 'PRIVATE-PROMPT',
      sourceManifestSha256: manifestSha256
    });
  };
  const { runId } = await admit(ref.conversationId);
  let calls = 0;
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      calls++;
      const results = messages.filter((x) => x.role === 'tool').map((x) => x.result.value);
      const call = (name, args) => ({
        kind: 'calls',
        calls: [{ id: name, name, arguments: args }]
      });
      if (!results.length)
        return call('read_page', { documentId: catalog.documents[0].id, page: 1 });
      if (results.length === 1)
        return call('save_report', {
          text: '# PRIVATE-REPORT\nSaved.',
          sourceIds: [results[0].sourceId]
        });
      return { kind: 'final', text: 'PRIVATE-ANSWER' };
    }
  };
  const reopen = async () => {
    await gui.close();
    gui = await startLocalGui({ projectDir });
  };
  const inspect = async () => (await inspectResearchTask({ projectDir, runId })).run;
  return {
    ref,
    base,
    endpoint,
    get,
    read,
    cli,
    reopen,
    runId,
    inspect,
    admit,
    gateway,
    calls: () => calls
  };
}

test('progress: real worker interruption and restart replay ordered same-sequence milestones without executing a second turn', async (t) => {
  const f = await setup(t);
  const stop = new AbortController();
  const paused = await workConversationMessage({
    ...f.ref,
    gateway: f.gateway,
    hostSignal: stop.signal,
    onCheckpoint(s) {
      if (s.phase === 'proposal-sealed') stop.abort();
    }
  });
  assert.equal(paused.workerStatus, 'interrupted');
  const before = await f.read();
  assert.equal(before.schemaVersion, 'run-progress@1');
  assert.equal(before.mode, 'snapshot');
  assert.equal(before.snapshot.execution, 'recoverable');
  assert.equal(before.snapshot.publication.status, 'not-published');
  assert.equal(before.events.at(-1).code, 'interrupted');
  assert.equal(f.calls(), 1);
  const run = await f.inspect();
  const file = join(run.directory, 'run.jsonl');
  const envelope = { runId: f.runId, rootId: f.runId, sequence: 1 };
  await appendFile(
    file,
    JSON.stringify({
      ...envelope,
      type: 'run_finished',
      status: 'completed',
      settlementPhase: 'pre-settlement'
    }) + '\n'
  );
  await f.reopen();
  const disconnected = await f.read(before.cursor);
  assert.equal(disconnected.mode, 'delta');
  assert.deepEqual(disconnected.events, []);
  assert.deepEqual(disconnected.snapshot, before.snapshot);
  assert.equal((await f.get(f.base + '/body')).status, 409);
  assert.equal((await f.inspect()).status, 'active');
  assert.equal(f.calls(), 1);
  const done = await resumeConversationMessage({ ...f.ref, gateway: f.gateway });
  assert.equal(done.run.status, 'completed');
  assert.equal(done.run.runId, f.runId);
  const native = (await readFile(file, 'utf8'))
    .trim()
    .split('\n')
    .map(JSON.parse)
    .filter((e) => ['worker_interrupted', 'run_resumed'].includes(e.type))
    .slice(-2);
  assert.equal(native.length, 2);
  assert.deepEqual(
    native.map((e) => e.type),
    ['worker_interrupted', 'run_resumed']
  );
  assert.equal(native[0].sequence, native[1].sequence);
  const pair = await f.read(before.events.at(-2).cursor);
  assert.deepEqual(
    pair.events.slice(0, 2).map((e) => e.code),
    ['interrupted', 'resumed']
  );
  const delta = await f.read(before.cursor);
  assert.equal(delta.mode, 'delta');
  assert.equal(delta.events[0].code, 'resumed');
  assert.equal(delta.events.at(-1).code, 'completed');
  const full = await f.read();
  assert.deepEqual(full.events, [...before.events, ...delta.events]);
  assert.deepEqual(
    full.events.map((e) => e.position),
    full.events.map((_, i) => i + 1)
  );
  assert.equal(new Set(full.events.map((e) => e.cursor)).size, full.events.length);
  assert.equal(full.snapshot.execution, 'completed');
  const body = await f.get(f.base + '/body').then((r) => r.json());
  const { output } = await readConversationMessage(f.ref);
  assert.deepEqual(full.snapshot.publication, {
    status: 'published',
    revision: body.body.revision,
    sha256: body.body.sha256,
    reportSha256: output.report.sha256
  });
  assert.equal(await f.get(f.base + '/report.md').then((r) => r.text()), output.report.text);
  const original = await f.inspect();
  await f.reopen();
  assert.deepEqual(await f.cli(before.cursor), delta);
  assert.deepEqual(await f.read(delta.cursor), { ...delta, events: [] });
  assert.equal(f.calls(), 3);
  assert.equal((await inspectConversation(f.ref)).messages.length, 1);
  assert.deepEqual(await f.inspect(), original);
  assert.doesNotMatch(
    JSON.stringify(full),
    /PRIVATE-|runId|rootId|sequence|argument|sourceId|lease|run_finished/u
  );
});

test('progress: cross-Run and expired cursors reset subject to current authorization; cancellation is explicit', async (t) => {
  const f = await setup(t);
  await workConversationMessage({ ...f.ref, gateway: f.gateway });
  const original = await f.read();
  const other = '/api/conversations/other/messages/turn/progress/events';
  await createConversation({ projectDir: f.ref.projectDir, conversationId: 'missing' });
  assert.equal((await f.get(other + '?after=' + original.cursor)).status, 404);
  assert.equal(
    (await f.get(other.replace('other', 'missing') + '?after=' + original.cursor)).status,
    404
  );
  await assert.rejects(
    f.cli(original.cursor, 'missing'),
    (error) => error.code === 2 && !error.stdout
  );
  assert.equal(
    (await f.get(f.endpoint, { headers: { origin: 'https://untrusted.example' } })).status,
    403
  );
  const otherRef = { ...f.ref, conversationId: 'other' };
  await f.admit('other');
  await workConversationMessage({ ...otherRef, gateway: f.gateway });
  const foreign = await f.get(other + '?after=' + original.cursor).then((r) => r.json());
  assert.equal(foreign.mode, 'reset');
  assert.notEqual(foreign.cursor, original.cursor);
  const run = await f.inspect();
  const entry = {
    runId: f.runId,
    rootId: f.runId,
    sequence: 2,
    type: 'tool_proposal',
    name: 'read_page',
    arguments: 'PRIVATE-TOOL'
  };
  await appendFile(join(run.directory, 'run.jsonl'), (JSON.stringify(entry) + '\n').repeat(90));
  const reset = await f.read(original.events[0].cursor);
  assert.equal(reset.mode, 'reset');
  assert.equal(reset.events.length, 80);
  assert.equal(reset.events[0].position, reset.snapshot.omitted + 1);
  assert.deepEqual(reset.snapshot.publication, original.snapshot.publication);
  assert.doesNotMatch(JSON.stringify(reset), /PRIVATE-|arguments|sourceId/u);
  assert.deepEqual(await f.read('invalid'), reset);
  assert.deepEqual(await f.cli(original.events[0].cursor), reset);
  assert.deepEqual((await f.read(reset.events.at(-2).cursor)).events, [reset.events.at(-1)]);
  const cancelled = { ...f.ref, conversationId: 'stop' };
  await f.admit('stop');
  await cancelConversationMessage(cancelled);
  const result = await f.cli(undefined, 'stop');
  assert.equal(result.snapshot.execution, 'cancelled');
  assert.equal(result.snapshot.publication.status, 'not-published');
  assert.deepEqual(await f.get(other.replace('other', 'stop')).then((r) => r.json()), result);
  assert.equal(f.calls(), 6);
});

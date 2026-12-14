import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { openSession } from '../src/session/owner.mts';
import { run } from '../src/composition/runtime.mts';
import { responseHash } from '../src/human/response.mts';
const base = resolve('test-output');
async function fresh() {
  await mkdir(base, { recursive: true });
  return mkdtemp(join(base, 'ordinary-schema-'));
}
function opts(store, directory, ordinary = true) {
  return {
    question: 'Synthetic schema task.',
    ordinaryResponse: ordinary,
    requireReport: false,
    outputRoot: join(directory, 'runs'),
    limits: { maxRounds: 4, maxTools: 4, timeoutMs: 30000 },
    gateway: {
      mode: 'fixture',
      async next({ tools, messages }) {
        if (!ordinary) {
          assert.ok(!tools.some((t) => t.name === 'ask_response'));
          return { kind: 'final', text: 'legacy' };
        }
        return messages.some((m) => m.role === 'tool')
          ? { kind: 'final', text: 'done' }
          : {
              kind: 'calls',
              calls: [
                {
                  id: 'ask',
                  name: 'ask_response',
                  arguments: { question: 'Synthetic schema question?' }
                }
              ]
            };
      }
    },
    durable: {
      store,
      bindings: {
        gateway: {
          mode: 'fixture',
          provider: 'local',
          protocol: 'fixture@1',
          model: 'schema',
          version: '1'
        },
        plugins: [],
        adapters: ordinary ? [{ id: 'ordinary-response', version: '1' }] : []
      },
      grantId: 'schema'
    }
  };
}
async function prepared(ordinary = true, adopted = false) {
  const directory = await fresh();
  const store = await openSession({
    directory,
    ...(ordinary ? { profile: 'ordinary-response@1' } : {})
  });
  const out = await run(opts(store, directory, ordinary));
  if (adopted) {
    store.receiveResponse({
      runId: out.runId,
      questionId: out.questionId,
      responseId: 'r',
      text: 'original'
    });
    const options = opts(store, directory);
    options.durable.runId = out.runId;
    await run(options);
  }
  store.close();
  return { directory, out, filename: join(directory, 'session.sqlite') };
}
async function unchangedRejection(f, pattern = /ORDINARY|DEFINITION|CHECKPOINT|SCHEMA/) {
  const before = await readFile(f.filename);
  await assert.rejects(openSession({ directory: f.directory }), pattern);
  assert.deepEqual(await readFile(f.filename), before);
}
function mutate(f, fn) {
  const db = new DatabaseSync(f.filename);
  try {
    fn(db);
  } finally {
    db.close();
  }
}
test('OR-02/18 default Session stays exact v2 with no ordinary tool and readonly terminal replay', async () => {
  const f = await prepared(false);
  mutate(f, (db) => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 2);
    assert.equal(
      db.prepare("SELECT 1 FROM sqlite_master WHERE name='ordinary_responses'").get(),
      undefined
    );
  });
  const store = await openSession({ directory: f.directory });
  try {
    const options = opts(store, f.directory, false);
    options.durable.runId = f.out.runId;
    options.gateway.next = () => {
      throw Error('no replay');
    };
    assert.equal((await run(options)).status, 'completed');
  } finally {
    store.close();
  }
  const before = await readFile(f.filename);
  await assert.rejects(
    openSession({ directory: f.directory, profile: 'ordinary-response@1' }),
    /UNSUPPORTED_SESSION_SCHEMA/
  );
  assert.deepEqual(await readFile(f.filename), before);
});
for (const kind of ['config', 'allowlist', 'binding', 'phase', 'result', 'facts'])
  test('OR-18 v2 rejects ordinary ' + kind + ' semantics without changing bytes', async () => {
    const f = await prepared(false);
    mutate(f, (db) => {
      const row = db.prepare('SELECT definition,snapshot FROM runs').get(),
        d = JSON.parse(row.definition),
        s = JSON.parse(row.snapshot);
      if (kind === 'config') d.config.ordinaryResponse = 'ordinary-response@1';
      if (kind === 'allowlist') d.config.allowedTools = ['ask_response'];
      if (kind === 'binding') d.bindings.adapters.push({ id: 'ordinary-response', version: '1' });
      if (kind === 'phase') s.phase = 'awaiting-response';
      if (kind === 'result') s.result = { value: { kind: 'ordinary-response@1' } };
      if (kind === 'facts') s.responseQuestion = 'forged';
      db.prepare('UPDATE runs SET definition=?,snapshot=?').run(
        JSON.stringify(d),
        JSON.stringify(s)
      );
    });
    await unchangedRejection(f);
  });
for (const kind of [
  'no-profile',
  'question-hash',
  'response-hash',
  'adoption-hash',
  'marker',
  'foreign-result',
  'call',
  'unknown-table'
])
  test('OR-18 v3 refuses tampered ' + kind, async () => {
    const f = await prepared(true, true);
    mutate(f, (db) => {
      const row = db.prepare('SELECT definition,snapshot FROM runs').get(),
        d = JSON.parse(row.definition),
        s = JSON.parse(row.snapshot),
        fact = JSON.parse(db.prepare('SELECT fact FROM ordinary_responses').get().fact);
      if (kind === 'no-profile') delete d.config.ordinaryResponse;
      if (kind === 'question-hash') fact.questionHash = '0'.repeat(64);
      if (kind === 'response-hash') fact.receipt.text = 'changed';
      if (kind === 'adoption-hash') fact.adoption.checkpointHash = '0'.repeat(64);
      if (kind === 'marker') s.responseQuestion = 'wrong';
      if (kind === 'foreign-result')
        s.messages.find((m) => m.role === 'tool').result.value.responseId = 'wrong';
      if (kind === 'call')
        s.messages.find((m) => m.role === 'assistant').calls[0].arguments.question = 'changed';
      if (kind === 'unknown-table') db.exec('CREATE TABLE unrelated (value TEXT)');
      db.prepare('UPDATE runs SET definition=?,snapshot=?').run(
        JSON.stringify(d),
        JSON.stringify(s)
      );
      db.prepare('UPDATE ordinary_responses SET fact=?').run(JSON.stringify(fact));
    });
    await unchangedRejection(f);
  });
test('OR-18 working-input reply tampering with recomputed hash is rejected before Gateway dispatch', async () => {
  const f = await prepared();
  let store = await openSession({ directory: f.directory });
  store.receiveResponse({
    runId: f.out.runId,
    questionId: f.out.questionId,
    responseId: 'r',
    text: 'original'
  });
  const claim = store.claim(f.out.runId, 'manual');
  const state = claim.adoptResponse(claim.read().snapshot).snapshot;
  state.messages.push({ role: 'tool', callId: 'ask', result: state.result });
  state.cursor = 1;
  state.result = null;
  state.phase = 'result-consumed';
  claim.checkpoint(state);
  state.proposal = null;
  state.cursor = 0;
  state.phase = 'working-input';
  state.working = {
    schemaVersion: 'working-input@1',
    messages: structuredClone(state.messages),
    hash: responseHash(JSON.stringify(state.messages))
  };
  claim.checkpoint(state);
  claim.release();
  store.close();
  mutate(f, (db) => {
    const s = JSON.parse(db.prepare('SELECT snapshot FROM runs').get().snapshot);
    s.working.messages.find((m) => m.role === 'tool').result.value.text = 'forged';
    s.working.hash = responseHash(JSON.stringify(s.working.messages));
    db.prepare('UPDATE runs SET snapshot=?').run(JSON.stringify(s));
  });
  await unchangedRejection(f);
});
for (const phase of ['ready', 'tool-dispatched'])
  test('OR-18 no fact cannot masquerade as ' + phase + ' ordinary execution', async () => {
    const f = await prepared(true, true);
    mutate(f, (db) => {
      db.exec('DELETE FROM ordinary_responses');
      const s = JSON.parse(db.prepare('SELECT snapshot FROM runs').get().snapshot);
      delete s.responseQuestion;
      delete s.outcome;
      s.phase = phase;
      s.status = 'failed';
      const tool = s.messages.find((m) => m.role === 'tool');
      delete tool.result.value.kind;
      if (phase === 'tool-dispatched') {
        s.messages.pop();
        s.proposal = { kind: 'calls', calls: s.messages.find((m) => m.role === 'assistant').calls };
        s.cursor = 0;
      }
      db.prepare("UPDATE runs SET snapshot=?,status='active'").run(JSON.stringify(s));
      db.exec("UPDATE roots SET status='active'");
    });
    await unchangedRejection(f);
  });
async function spill(f) {
  const child = fork(
    new URL('./fixtures/session-recovery-process.mjs', import.meta.url),
    ['spill', f.directory],
    { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] }
  );
  const ended = once(child, 'exit');
  const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    const [event] = await Promise.race([
      once(child, 'message'),
      ended.then(() => {
        throw Error('spill child ended');
      })
    ]);
    assert.equal(event.kind, 'spilled');
    child.kill('SIGKILL');
    await ended;
  } finally {
    clearTimeout(timer);
    if (!child.signalCode && child.exitCode === null) {
      child.kill('SIGKILL');
      await ended;
    }
  }
}
test('OR-18 exact v3 hot-journal recovery preserves question/receipt and original checkpoint', async () => {
  const f = await prepared();
  const store = await openSession({ directory: f.directory });
  store.receiveResponse({
    runId: f.out.runId,
    questionId: f.out.questionId,
    responseId: 'r',
    text: 'hot-original'
  });
  const state = store.inspect(f.out.runId),
    fact = store.response(f.out.runId, f.out.questionId);
  store.close();
  await spill(f);
  const reopened = await openSession({ directory: f.directory });
  try {
    assert.deepEqual(reopened.inspect(f.out.runId), state);
    assert.deepEqual(reopened.response(f.out.runId, f.out.questionId), fact);
  } finally {
    reopened.close();
  }
});
test('OR-18 hot-journal semantic rejection validates the isolated copy before changing original bytes', async () => {
  const f = await prepared();
  mutate(f, (db) => {
    const d = JSON.parse(db.prepare('SELECT definition FROM runs').get().definition);
    delete d.config.ordinaryResponse;
    db.prepare('UPDATE runs SET definition=?').run(JSON.stringify(d));
  });
  await spill(f);
  const before = await Promise.all(['', '-journal'].map((s) => readFile(f.filename + s)));
  await assert.rejects(openSession({ directory: f.directory }), /ORDINARY/);
  assert.deepEqual(
    await Promise.all(['', '-journal'].map((s) => readFile(f.filename + s))),
    before
  );
});

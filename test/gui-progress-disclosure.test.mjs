import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';

const gui = await readFile(new URL('../dist/browser/gui.mjs', import.meta.url), 'utf8');
function node(tag, text) {
  return {
    tag,
    text,
    open: false,
    children: [],
    isConnected: true,
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    addEventListener() {}
  };
}
const steps = (label) => ({ status: 'available', steps: [{ label }] });
const first = (target, tag) => target.children.find((el) => el.tag === tag);

test('technical steps preserve explicit expansion and collapse across poll, missing data and transcript rebuild', () => {
  const context = { make: node, state: { conversation: 'c1', progress: new Map() } };
  runInNewContext(
    gui.slice(gui.indexOf('function progressContent('), gui.indexOf('function originalWebLink(')),
    context
  );
  const m = { id: 'a' };
  const outer = context.progressDetails(m, node('context'));
  outer.open = true;
  const entry = context.state.progress.get(m.id);
  const content = entry.content;
  context.progressContent(content, steps('start'), entry);
  const before = first(content, 'details');
  assert.equal(before.open, false);
  before.open = true; // Native toggle may not have emitted its event before a poll.
  context.progressContent(content, steps('updated'), entry);
  assert.equal(first(content, 'details').open, true);
  assert.equal(first(first(content, 'details'), 'ol').children[0].text, 'updated');
  context.progressContent(content, { status: 'unavailable' }, entry);
  assert.equal(first(content, 'details'), undefined);
  context.progressContent(content, steps('restored'), entry);
  assert.equal(first(content, 'details').open, true);
  entry.data = steps('settled');
  entry.cachedTerminal = true;
  const replacement = context.progressDetails(m, node('context'));
  assert.equal(replacement.open, true);
  assert.equal(first(entry.content, 'details').open, true);
  const other = context.progressDetails({ id: 'b' }, node('context'));
  assert.equal(other.open, false);
  const independent = context.state.progress.get('b');
  context.progressContent(independent.content, steps('other'), independent);
  assert.equal(first(independent.content, 'details').open, false);
  first(entry.content, 'details').open = false;
  context.progressDetails(m, node('context'));
  assert.equal(first(entry.content, 'details').open, false);
  context.state.progress.clear();
  assert.equal(context.progressDetails(m, node('context')).open, false);
});

test('a disconnected disclosure keeps its cursor, applies one delta, replaces on reset and falls back to polling an older host', async () => {
  const paths = [];
  const page = (mode, cursor, execution, label) => ({
    schemaVersion: 'run-progress@1',
    mode,
    cursor,
    snapshot: { status: 'available', execution, omitted: 0 },
    events: [{ label, cursor }]
  });
  const replies = [
    page('snapshot', 'a', 'active', 'A'),
    null,
    page('delta', 'b', 'recoverable', 'B'),
    { ...page('delta', 'b', 'recoverable', 'B'), events: [] },
    page('reset', 'c', 'cancelled', 'C'),
    steps('legacy')
  ];
  const state = {
    conversation: 'c1',
    progress: new Map(),
    workspace: { capabilities: ['run-progress@1'] }
  };
  const context = {
    make: node,
    state,
    async api(path) {
      paths.push(path);
      const reply = replies.shift();
      if (!reply) throw new Error('connection lost');
      return reply;
    }
  };
  runInNewContext(
    gui.slice(gui.indexOf('function progressContent('), gui.indexOf('function originalWebLink(')),
    context
  );
  const turn = { id: 'turn', status: 'active', working: true };
  context.progressDetails(turn, node('context'));
  const entry = state.progress.get(turn.id);
  const poll = () => context.loadProgress('c1', entry, turn);
  const labels = () => first(first(entry.content, 'details'), 'ol').children.map((x) => x.text);
  await poll();
  assert.deepEqual(labels(), ['A']);
  await poll();
  assert.match(first(entry.content, 'p').text, /连接已断开/);
  assert.equal(first(entry.content, 'details'), undefined);
  await poll();
  assert.deepEqual(labels(), ['A', 'B']);
  assert.match(first(entry.content, 'p').text, /请先核对原任务状态/);
  turn.working = false;
  turn.recoveryAction = 'resume';
  await poll();
  assert.match(first(entry.content, 'p').text, /可继续原任务/);
  await poll();
  assert.deepEqual(labels(), ['C']);
  assert.match(first(entry.content, 'p').text, /已取消/);
  state.workspace.capabilities = [];
  await poll();
  assert.deepEqual(labels(), ['legacy']);
  turn.status = 'cancelled';
  await poll();
  assert.match(first(entry.content, 'p').text, /已取消/);
  const path = '/api/conversations/c1/messages/turn/progress';
  assert.deepEqual(paths, [
    path + '/events',
    path + '/events?after=a',
    path + '/events?after=a',
    path + '/events?after=b',
    path + '/events?after=b',
    path,
    path
  ]);
});

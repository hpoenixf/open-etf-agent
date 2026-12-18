import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const past = '2000-11-25T09:00:00+08:00';
const future = '2099-11-26T09:00:00+08:00';
const postgres = process.env.OPEN_ETF_TEST_REMINDERS_POSTGRES_URL;
const pgTest = (name, run) =>
  test(name, { skip: !postgres && 'requires a disposable PostgreSQL reminder schema' }, run);
const cliArgs = (store, command, args) => [
  '--no-experimental-sqlite',
  'src/research-cli.mjs',
  'reminder',
  command,
  '--store',
  store,
  ...args
];
const options = {
  encoding: 'utf8',
  timeout: 15000,
  env: postgres ? { OPEN_ETF_AGENT_REMINDERS_DATABASE_URL: postgres } : {}
};

async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/a15-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function local(store) {
  const run = (command, ...args) =>
    spawnSync(process.execPath, cliArgs(store, command, args), options);
  const json = (command, ...args) => {
    const result = run(command, ...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const reject = (code, command, ...args) => {
    const result = run(command, ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.equal(JSON.parse(result.stderr.trim().split('\n').at(-1)).error, code);
  };
  return { json, reject };
}

test('unrelated research CLI commands parse with the local reminder database disabled', async (t) => {
  const root = await fixture(t);
  const project = join(root, 'untouched-project');
  const command = (...args) =>
    spawnSync(process.execPath, ['--no-experimental-sqlite', 'src/research-cli.mjs', ...args], {
      ...options,
      env: {}
    });

  const help = command('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /schedule run-due --project DIR --project-id UUID/);

  const missing = command('schedule', 'run-due', '--project', project);
  assert.equal(missing.status, 1, missing.stderr);
  assert.equal(missing.stdout, '');
  assert.equal(JSON.parse(missing.stderr).error, 'CLI_REQUIRED_OPTION');

  const pinned = command(
    'schedule',
    'run-due',
    '--project',
    project,
    '--project-id',
    '123e4567-e89b-42d3-a456-426614174000'
  );
  assert.equal(pinned.status, 1, pinned.stderr);
  assert.equal(pinned.stdout, '');
  assert.equal(JSON.parse(pinned.stderr).error, 'PROJECT_POSTGRES_REQUIRED');
  assert.deepEqual(await readdir(root), []);
});

pgTest('A15 adds, lists, displays, defers and acknowledges across new CLI processes', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'reminders');
  const progress = join(root, 'daily-progress.json');
  await writeFile(progress, '{"state":"unchanged"}');
  const { json, reject } = local(store);
  assert.deepEqual(json('due'), { items: [] });
  await assert.rejects(lstat(store), { code: 'ENOENT' });

  const first = json(
    'add',
    '--text',
    'Recheck the synthetic disclosure',
    '--due',
    past,
    '--reference',
    'fixture:report-1'
  );
  assert.equal(first.due, '2000-11-25T01:00:00.000Z');
  assert.equal(first.reference, 'fixture:report-1');
  assert.equal(first.state, 'pending');
  assert.deepEqual(json('due'), { items: [first] });
  assert.deepEqual(json('due'), { items: [first] }, 'repeated reads do not record display');
  assert.deepEqual(json('list'), { items: [first] });

  const identity = ['--id', first.id, '--occurrence', String(first.occurrence)];
  const displayed = json('mark-shown', ...identity);
  assert.equal(displayed.state, 'displayed');
  assert.deepEqual(json('mark-shown', ...identity), displayed);
  assert.deepEqual(json('due'), { items: [displayed] });

  const pending = json('defer', ...identity, '--due', future);
  assert.equal(pending.occurrence, first.occurrence + 1);
  assert.equal(pending.state, 'pending');
  assert.deepEqual(json('due'), { items: [] });
  reject('REMINDER_STALE_OCCURRENCE', 'mark-shown', ...identity);
  reject('REMINDER_STALE_OCCURRENCE', 'acknowledge', ...identity);
  const deferred = ['--id', first.id, '--occurrence', String(pending.occurrence)];
  reject('REMINDER_NOT_DUE', 'mark-shown', ...deferred);
  reject('REMINDER_DUE_NOT_LATER', 'defer', ...deferred, '--due', past);

  const acknowledged = json('acknowledge', ...deferred);
  assert.equal(acknowledged.state, 'acknowledged');
  assert.deepEqual(json('acknowledge', ...deferred), acknowledged);
  reject('REMINDER_ALREADY_ACKNOWLEDGED', 'defer', ...deferred, '--due', '2099-12-01T09:00:00Z');
  assert.deepEqual(json('list'), { items: [acknowledged] });
  assert.deepEqual(json('due'), { items: [] });
  assert.equal(await readFile(progress, 'utf8'), '{"state":"unchanged"}');
  assert.deepEqual((await readdir(root)).sort(), ['daily-progress.json', 'reminders']);
});

test('A15 rejects invalid and ambiguous inputs without creating local state', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'reminders');
  const { reject } = local(store);
  for (const due of [
    '2026-02-30T09:00:00Z',
    '2026-01-01T09:00:00',
    '2026-01-01T24:00:00Z',
    '2026-01-01T09:00:00-00:00'
  ]) {
    reject('REMINDER_INVALID_INSTANT', 'add', '--text', 'Synthetic follow-up', '--due', due);
  }
  reject('CLI_UNKNOWN_OPTION', 'due', '--unexpected', 'input');
  await assert.rejects(lstat(store), { code: 'ENOENT' });
});

pgTest('A15 concurrent CLI additions survive and linked storage is refused', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'reminders');
  const created = await Promise.all(
    ['One', 'Two', 'Three'].map(async (text) => {
      const { stdout } = await exec(
        process.execPath,
        cliArgs(store, 'add', ['--text', text, '--due', past]),
        options
      );
      return JSON.parse(stdout);
    })
  );
  const ids = local(store)
    .json('list')
    .items.map((item) => item.id)
    .sort();
  assert.deepEqual(ids, created.map((item) => item.id).sort());

  const linkedStore = join(root, 'linked');
  await mkdir(linkedStore, { mode: 0o700 });
  await symlink(
    join(store, 'action-reminders.sqlite'),
    join(linkedStore, 'action-reminders.sqlite')
  );
  local(linkedStore).reject('REMINDER_UNSAFE_STORE', 'list');
});

test('valid reminder fails without PostgreSQL and never creates a local database', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'unconfigured');
  for (const args of [
    cliArgs(store, 'list', []),
    cliArgs(store, 'add', ['--text', 'Synthetic example', '--due', future])
  ]) {
    const result = spawnSync(process.execPath, args, { ...options, env: {} });
    assert.equal(result.status, 1, result.stderr);
    assert.equal(JSON.parse(result.stderr).error, 'REMINDER_POSTGRES_REQUIRED');
    assert.equal(result.stdout, '');
  }
  assert.deepEqual(await readdir(root), []);
});

pgTest(
  'existing reminder bytes are preserved, never migrated or mistaken for an empty store',
  async (t) => {
    const root = await fixture(t);
    const store = join(root, 'legacy');
    await mkdir(store, { mode: 0o700 });
    const path = join(store, 'action-reminders.sqlite');
    const sentinel = 'Synthetic presence-only legacy sentinel (not a database)';
    await writeFile(path, sentinel, { mode: 0o600 });
    const { reject } = local(store);
    reject('REMINDER_LEGACY_STORE_UNSUPPORTED', 'list');
    reject(
      'REMINDER_LEGACY_STORE_UNSUPPORTED',
      'add',
      '--text',
      'Synthetic example',
      '--due',
      future
    );
    assert.equal(await readFile(path, 'utf8'), sentinel);
    const clean = local(join(root, 'new-scope'));
    assert.deepEqual(clean.json('list'), { items: [] });
    const reminder = clean.json('add', '--text', 'Synthetic example', '--due', future);
    assert.deepEqual(clean.json('list'), { items: [reminder] });
    assert.deepEqual(local(join(root, 'other-scope')).json('list'), { items: [] });
    const identityPath = join(root, 'new-scope', 'reminder-store.id');
    assert.deepEqual(await readdir(join(root, 'new-scope')), ['reminder-store.id']);
    assert.match(await readFile(identityPath, 'utf8'), /^[a-f0-9]{64}\n$/);
    assert.equal((await lstat(identityPath)).mode & 0o077, 0);
  }
);

pgTest('recreating a reminder directory never resurrects the old records', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'private-target');
  const target = local(store);
  const old = target.json('add', '--text', 'Synthetic old reminder', '--due', future);
  assert.deepEqual(target.json('list'), { items: [old] });
  await rename(store, join(root, 'retained-original'));
  await mkdir(store, { mode: 0o700 });
  assert.deepEqual(target.json('list'), { items: [] });
  const fresh = target.json('add', '--text', 'Synthetic fresh reminder', '--due', future);
  assert.deepEqual(target.json('list'), { items: [fresh] });
});

pgTest('a malformed or linked reminder namespace never creates or repairs a store', async (t) => {
  const root = await fixture(t);
  const store = join(root, 'malformed-scope');
  const identity = join(store, 'reminder-store.id');
  await mkdir(store, { mode: 0o700 });
  const stale = 'synthetic malformed binding';
  await writeFile(identity, stale, { mode: 0o600 });
  const target = local(store);
  target.reject('REMINDER_UNSAFE_STORE', 'list');
  target.reject('REMINDER_UNSAFE_STORE', 'add', '--text', 'Must not save', '--due', future);
  assert.equal(await readFile(identity, 'utf8'), stale);
  const distinct = join(root, 'linked-scope');
  await mkdir(distinct, { mode: 0o700 });
  await symlink(identity, join(distinct, 'reminder-store.id'));
  local(distinct).reject('REMINDER_UNSAFE_STORE', 'list');
});

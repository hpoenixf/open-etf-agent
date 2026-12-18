import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import nodeTest from 'node:test';
import { promisify } from 'node:util';
import { actionReminder, inspectReminderExecution } from '../src/actions/reminders.mts';

const exec = promisify(execFile);
const due = '2099-11-01T08:00:00Z';
const later = '2099-12-01T08:00:00Z';
const cli = resolve('src/research-cli.mjs');
const postgres = process.env.OPEN_ETF_TEST_REMINDERS_POSTGRES_URL;
const test = (name, run) =>
  nodeTest(name, { skip: !postgres && 'requires a disposable PostgreSQL reminder schema' }, run);
if (postgres) process.env.OPEN_ETF_AGENT_REMINDERS_DATABASE_URL = postgres;

async function setup(t) {
  const store = await realpath(await mkdtemp(join(tmpdir(), 'native-action-')));
  t.after(() => rm(store, { recursive: true, force: true }));
  async function run(...args) {
    const flags =
      args[0] === 'action' || args[0] === 'reminder' ? ['--no-experimental-sqlite'] : [];
    const { stdout } = await exec(process.execPath, [...flags, cli, ...args], {
      timeout: 30000,
      env: postgres ? { OPEN_ETF_AGENT_REMINDERS_DATABASE_URL: postgres } : {}
    });
    return JSON.parse(stdout);
  }
  async function action(which, id, ...args) {
    return run(
      'action',
      which,
      '--store',
      store,
      '--conversation',
      'synthetic',
      '--id',
      id,
      ...args
    );
  }
  const draft = (id, ...args) => action('draft', id, '--', 'reminder', ...args);
  const decide = (choice, d) => action(choice, d.id, '--revision', d.revision);
  return { store, run, action, draft, decide };
}

test('CLI persists the exact card and returns one real reminder from competing fresh processes', async (t) => {
  const f = await setup(t);
  const d = await f.draft('add-1', 'add', '--text', 'Synthetic callback', '--due', due);
  assert.equal(d.state, 'draft');
  assert.deepEqual(await f.run('reminder', 'list', '--store', f.store), { items: [] });
  assert.deepEqual(await f.action('inspect', d.id), d);
  const confirmations = await Promise.all(Array.from({ length: 6 }, () => f.decide('confirm', d)));
  const final = await f.action('inspect', d.id);
  assert.equal(final.state, 'executed');
  assert.ok(confirmations.every((v) => ['executed', 'execution-unconfirmed'].includes(v.state)));
  assert.deepEqual(await f.decide('confirm', d), final);
  assert.deepEqual(await f.run('reminder', 'list', '--store', f.store), { items: [final.result] });
  const receipt = await inspectReminderExecution({
    store: f.store,
    revision: d.revision,
    command: 'add',
    options: d.card.parameters
  });
  assert.deepEqual(receipt, { revision: d.revision, result: final.result });
  await assert.rejects(
    inspectReminderExecution({
      store: f.store,
      revision: d.revision,
      command: 'add',
      options: { ...d.card.parameters, text: 'Different callback' }
    }),
    { code: 'REMINDER_CONFIRMATION_CONFLICT' }
  );
  assert.equal(
    await inspectReminderExecution({
      store: f.store,
      revision: '0'.repeat(64),
      command: 'add',
      options: d.card.parameters
    }),
    null
  );
});

test('CLI cold-reads cancellation, expiry, and a definite native refusal on an obsolete occurrence', async (t) => {
  const f = await setup(t);
  const cancelled = await f.draft('cancel-me', 'add', '--text', 'Cancelled example', '--due', due);
  assert.equal((await f.decide('cancel', cancelled)).state, 'cancelled');
  assert.equal((await f.decide('confirm', cancelled)).state, 'cancelled');
  const expiring = await f.action(
    'draft',
    'expire-me',
    '--ttl-seconds',
    '1',
    '--',
    'reminder',
    'add',
    '--text',
    'Expired example',
    '--due',
    due
  );
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, expiring.expiresAt - Date.now() + 5))
  );
  assert.equal((await f.decide('confirm', expiring)).state, 'expired');
  assert.equal((await f.action('inspect', expiring.id)).state, 'expired');
  assert.deepEqual(await f.run('reminder', 'list', '--store', f.store), { items: [] });

  const reminder = await f.run(
    'reminder',
    'add',
    '--store',
    f.store,
    '--text',
    'Synthetic review',
    '--due',
    due
  );
  const stale = await f.draft(
    'acknowledge-old',
    'acknowledge',
    '--id',
    reminder.id,
    '--occurrence',
    '1'
  );
  await f.run(
    'reminder',
    'defer',
    '--store',
    f.store,
    '--id',
    reminder.id,
    '--occurrence',
    '1',
    '--due',
    later
  );
  const failed = await f.decide('confirm', stale);
  assert.equal(failed.state, 'failed');
  assert.equal(failed.code, 'REMINDER_STALE_OCCURRENCE');
  assert.deepEqual(await f.action('inspect', stale.id), failed);
  assert.deepEqual(await f.decide('confirm', stale), failed);
  const {
    items: [current]
  } = await f.run('reminder', 'list', '--store', f.store);
  assert.equal(current.occurrence, 2);
  assert.equal(current.state, 'pending');
});

test('a native replay reads its original result even after the reminder changed', async (t) => {
  const { store } = await setup(t);
  const revision = '1'.repeat(64);
  const options = { text: 'Synthetic replay', due };
  const added = await actionReminder({
    store,
    command: 'add',
    options,
    confirmationRevision: revision
  });
  await actionReminder({
    store,
    command: 'defer',
    options: { id: added.id, occurrence: 1, due: later }
  });
  assert.deepEqual(
    await actionReminder({ store, command: 'add', options, confirmationRevision: revision }),
    added
  );
  assert.equal((await actionReminder({ store, command: 'list', options: {} })).items.length, 1);
});

test('CLI accepts an explicit longer TTL and rejects malformed or retargeted writes before creating a card', async (t) => {
  const f = await setup(t);
  const d = await f.action(
    'draft',
    'longer-ttl',
    '--ttl-seconds',
    '90001',
    '--',
    'reminder',
    'add',
    '--text',
    'Synthetic window',
    '--due',
    due
  );
  assert.equal(d.expiresAt - d.createdAt, 90_001_000);
  for (const argv of [
    ['--ttl-seconds', '0', '--', 'reminder', 'add', '--text', 'Example', '--due', due],
    ['--', 'reminder', 'list'],
    ['--', 'reminder', 'add', '--store', f.store, '--text', 'Example', '--due', due],
    ['--', 'memory', 'save']
  ])
    await assert.rejects(f.action('draft', 'refused', ...argv));
  await assert.rejects(f.action('inspect', 'refused'));
  assert.deepEqual(await f.run('reminder', 'list', '--store', f.store), { items: [] });
});

test('an ordinary research reply leaves the separate action card pending', async (t) => {
  const { store, run, action, draft } = await setup(t);
  const { createResearchProject, workResearchTask } =
    await import('../src/research-project/project.mts');
  const { importProjectSources } = await import('../src/research-project/sources.mts');
  const project = join(store, 'project');
  await createResearchProject({
    directory: project,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'fixture', model: 'fixture', protocol: 'fixture@1' },
      capabilities: ['report', 'response']
    }
  });
  const input = join(store, 'question.txt');
  const reply = join(store, 'reply.txt');
  await writeFile(input, 'Summarize the synthetic disclosure.');
  const { manifestSha256 } = await importProjectSources({ projectDir: project, files: [input] });
  const d = await draft('pending-card', 'add', '--text', 'Synthetic reminder', '--due', due);
  await run(
    'run',
    'submit',
    '--project',
    project,
    '--run',
    'ordinary-reply',
    '--question',
    input,
    '--manifest',
    manifestSha256
  );
  await workResearchTask({
    projectDir: project,
    runId: 'ordinary-reply',
    gateway: {
      mode: 'fixture',
      async next() {
        return {
          kind: 'calls',
          calls: [
            { id: 'ask-user', name: 'ask_response', arguments: { question: 'Which units?' } }
          ],
          usage: null
        };
      }
    }
  });
  const inspection = await run('run', 'inspect', '--project', project, '--run', 'ordinary-reply');
  await writeFile(reply, JSON.stringify({ id: d.id, revision: d.revision, choice: 'confirm' }));
  await run(
    'run',
    'respond',
    '--project',
    project,
    '--run',
    'ordinary-reply',
    '--question-id',
    inspection.response.questionId,
    '--response-id',
    'ordinary-reply-1',
    '--text',
    reply
  );
  assert.deepEqual(await action('inspect', d.id), d);
  assert.deepEqual(await run('reminder', 'list', '--store', store), { items: [] });
});

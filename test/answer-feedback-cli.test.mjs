import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const cli = (...args) =>
  spawnSync(
    process.execPath,
    ['--no-experimental-sqlite', 'src/answer-feedback-cli.mjs', ...args],
    {
      encoding: 'utf8',
      timeout: 15000,
      env: {}
    }
  );
function reject(result, code) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, code + '\n');
}
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/answer-feedback-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
const target = (directory) => [
  '--project',
  directory,
  '--project-id',
  '00000000-0000-0000-0000-000000000001',
  '--conversation',
  'fixture',
  '--message',
  'answer'
];
const version = ['--revision', '1', '--answer-sha256', '0'.repeat(64), '--version', '0'];

test('native feedback help documents the exact rating contract without loading SQLite', () => {
  const result = cli('--help');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1\|3\|5/);
  assert.match(result.stdout, /2 and 4 are not accepted/);
});

test('retired feedback refuses old Session and sidecars without opening or changing them', async (t) => {
  const root = await fixture(t);
  const file = join(root, 'session.sqlite');
  const sidecar = join(root, 'answer-feedback.sqlite');
  await writeFile(file, 'synthetic original bytes', { mode: 0o600 });
  await writeFile(sidecar, 'synthetic feedback bytes', { mode: 0o600 });
  for (const action of ['identity', 'submit', 'read', 'withdraw', 'get', 'set'])
    reject(cli(action, '--session', root), 'ANSWER_FEEDBACK_LEGACY_STORE_RETIRED');
  assert.equal(await readFile(file, 'utf8'), 'synthetic original bytes');
  assert.equal(await readFile(sidecar, 'utf8'), 'synthetic feedback bytes');
  assert.deepEqual((await readdir(root)).sort(), ['answer-feedback.sqlite', 'session.sqlite']);
});

test('CLI rejects ratings 2 and 4, an unexpected reason and bad revision before reading a project', async (t) => {
  const root = await fixture(t);
  const absent = join(root, 'not-created');
  for (const rating of ['2', '4']) {
    reject(
      cli('set', ...target(absent), ...version, '--rating', rating),
      'ANSWER_FEEDBACK_RATING_MUST_BE_1_3_5'
    );
  }
  reject(
    cli('set', ...target(absent), ...version, '--rating', '5', '--reason', 'text'),
    'INVALID_ARGUMENT'
  );
  reject(cli('withdraw', ...target(absent), ...version, '--revision', '2'), 'INVALID_ARGUMENT');
  assert.deepEqual(await readdir(root), []);
});

test('CLI refuses a shared or symlinked project directory before inspecting it', async (t) => {
  const root = await fixture(t);
  const shared = join(root, 'shared');
  const alias = join(root, 'alias');
  await mkdir(shared, { mode: 0o755 });
  await symlink(root, alias);
  reject(cli('get', ...target(shared)), 'ANSWER_FEEDBACK_PRIVATE_PROJECT_REQUIRED');
  reject(cli('get', ...target(alias)), 'ANSWER_FEEDBACK_PRIVATE_PROJECT_REQUIRED');
  assert.deepEqual(await readdir(shared), []);
});

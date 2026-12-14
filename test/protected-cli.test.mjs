import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { openSession } from '../src/session/owner.mts';
import { DOCUMENT_REVOCATION_PROFILE as profile, sha256 } from '../src/artifacts/source.mts';
const entry = resolve('src/session-cli.mjs'),
  readerEntry = resolve('src/reader-cli.mjs');
function cli(...args) {
  return spawnSync(process.execPath, [entry, ...args], {
    encoding: 'utf8',
    timeout: 4000,
    maxBuffer: 1048576
  });
}
function ok(result) {
  assert.equal(result.error, undefined);
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-cli-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const flags = ['--session', directory, '--profile', profile];
  ok(cli('init-documents', ...flags));
  const outcome = ok(cli('start', ...flags, '--case', 'revocable-rag'));
  assert.equal(outcome.status, 'completed');
  const store = await openSession({ directory, profile, readOnly: true });
  let state, output;
  try {
    for (const method of [
      'claim',
      'cancel',
      'revokeDocument',
      'registerProtectedOutput',
      'create',
      'publish'
    ])
      assert.equal(typeof store[method], 'undefined');
    for (const method of ['publication', 'publicationRevisions', 'publicationEvent'])
      assert.equal(typeof store[method], 'function');
    state = store.inspect(outcome.runId);
    output = store.protectedOutput(outcome.runId);
  } finally {
    store.close();
  }
  return { directory, flags, outcome, state, output };
}
async function reader(t, f) {
  const child = spawn(
      process.execPath,
      [
        readerEntry,
        '--run',
        f.state.directory,
        '--session',
        f.directory,
        '--run-id',
        f.outcome.runId,
        '--profile',
        profile
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    ),
    ended = once(child, 'exit');
  let line = '',
    error = '';
  child.stderr.on('data', (b) => {
    error += b;
  });
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (b) => {
      line += b;
      if (line.includes('\n')) {
        try {
          resolve(JSON.parse(line.split('\n')[0]));
        } catch (e) {
          reject(e);
        }
      }
    });
    child.once('exit', () => reject(Error('Reader exited ' + error)));
  });
  const timer = setTimeout(() => child.kill('SIGKILL'), 3000);
  let value;
  try {
    value = await ready;
  } catch (error) {
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL');
    await ended;
    throw error;
  } finally {
    clearTimeout(timer);
  }
  let closing;
  const close = () =>
    (closing ??= (async () => {
      const timeout = setTimeout(() => child.kill('SIGKILL'), 2000);
      try {
        child.kill('SIGTERM');
        const [code, signal] = await ended;
        assert.equal(code, 0, error);
        assert.equal(signal, null);
      } finally {
        clearTimeout(timeout);
      }
    })());
  t.after(close);
  return { ...value, close };
}
const urls = (f) => [
  '/',
  '/artifacts/' + f.output.reportDescriptor.artifactId,
  '/metadata/' + f.output.reportDescriptor.artifactId,
  '/artifacts/' + f.output.attachmentDescriptors[0].artifactId,
  '/metadata/' + f.output.attachmentDescriptors[0].artifactId,
  '/revisions/' + f.output.revisionId,
  '/sources/' + f.output.revisionId + '/0'
];
test('16.6 original CLI initializes and executes all protected tools with readonly Publication and Reader', async (t) => {
  const f = await setup(t);
  assert.deepEqual(f.outcome.rootUsage, { model: 6, tool: 5 });
  assert.deepEqual(
    f.state.snapshot.messages
      .filter((m) => m.role === 'assistant')
      .flatMap((m) => m.calls.map((c) => c.name)),
    ['search_pages', 'read_page', 'read_result', 'create_csv', 'save_report']
  );
  assert.equal(f.outcome.receipt, undefined);
  assert.equal(f.outcome.answer, undefined);
  for (const [runId, directory] of [
    ['foreign', f.state.directory],
    [f.outcome.runId, f.directory]
  ]) {
    const result = spawnSync(
      process.execPath,
      [
        readerEntry,
        '--run',
        directory,
        '--session',
        f.directory,
        '--run-id',
        runId,
        '--profile',
        profile
      ],
      { encoding: 'utf8', timeout: 2000 }
    );
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /READER_START_FAILED/);
  }
  assert.ok(ok(cli('publication', ...f.flags, '--run', f.outcome.runId)));
  assert.ok(ok(cli('publication-revisions', ...f.flags, '--run', f.outcome.runId)));
  assert.ok(ok(cli('publication-event', ...f.flags, '--run', f.outcome.runId)));
  const server = await reader(t, f);
  for (const path of urls(f))
    for (const method of ['GET', 'HEAD'])
      assert.equal((await fetch(server.origin + path, { method })).status, 200, path);
  for (const d of [f.output.reportDescriptor, ...f.output.attachmentDescriptors]) {
    const bytes = Buffer.from(
      await (await fetch(server.origin + '/artifacts/' + d.artifactId)).arrayBuffer()
    );
    assert.equal(sha256(bytes), d.sha256);
    assert.equal(bytes.length, d.bytes);
  }
  await server.close();
});
test('16.6 revoke denies subsequent CLI Publication and all Reader paths without regrant or replay', async (t) => {
  const f = await setup(t),
    server = await reader(t, f),
    path = join(f.state.directory, 'report.md'),
    before = await readFile(path),
    info = await stat(path);
  const source = f.state.snapshot.messages.find((m) => m.result?.value?.sourceId).result.value;
  const resumed = ok(cli('resume', ...f.flags, '--run', f.outcome.runId));
  assert.deepEqual(resumed.rootUsage, f.outcome.rootUsage);
  assert.equal((await stat(path)).mtimeMs, info.mtimeMs);
  ok(
    cli('revoke-document', ...f.flags, '--document', source.documentId, '--expected-revision', '1')
  );
  ok(cli('init-documents', ...f.flags));
  for (const action of ['publication', 'publication-revisions', 'publication-event']) {
    const result = cli(action, ...f.flags, '--run', f.outcome.runId);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /DOCUMENT_REVOKED/);
    assert.equal(result.stdout, '');
  }
  for (const url of urls(f))
    for (const method of ['GET', 'HEAD'])
      assert.equal((await fetch(server.origin + url, { method })).status, 404, url);
  const inspected = ok(cli('inspect', ...f.flags, '--run', f.outcome.runId));
  assert.deepEqual(Object.keys(inspected).sort(), [
    'deadlineAt',
    'phase',
    'rootId',
    'rootUsage',
    'runId',
    'status'
  ]);
  assert.equal(inspected.status, 'completed');
  assert.deepEqual(await readFile(path), before);
  await server.close();
});
test('16.6 CLI rejects absent or mixed profiles and unsupported actions before effects', async (t) => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/protected-cli-negative-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const args of [
    ['init-documents', '--session', directory],
    ['init-documents', '--session', directory, '--profile', 'wrong'],
    ['start', '--session', directory, '--case', 'revocable-rag'],
    ['init-documents', '--session', directory, '--profile', profile, '--document', 'atlas-a'],
    [
      'submit',
      '--session',
      directory,
      '--run',
      'x',
      '--case',
      'durable-publication',
      '--profile',
      profile
    ],
    [
      'revoke-document',
      '--session',
      directory,
      '--profile',
      profile,
      '--document',
      'foreign',
      '--expected-revision',
      '1'
    ],
    [
      'revoke-document',
      '--session',
      directory,
      '--profile',
      profile,
      '--document',
      'atlas-a',
      '--expected-revision',
      '2'
    ]
  ]) {
    const result = cli(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, '');
  }
  await assert.rejects(stat(join(directory, 'session.sqlite')), { code: 'ENOENT' });
  const legacy = await openSession({ directory });
  legacy.close();
  assert.equal(cli('init-documents', '--session', directory, '--profile', profile).status, 2);
  for (const args of [
    ['--run', directory, '--session', directory],
    ['--run', directory, '--session', directory, '--run-id', 'x', '--profile', profile]
  ]) {
    const result = spawnSync(process.execPath, [readerEntry, ...args], {
      encoding: 'utf8',
      timeout: 2000
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /READER_START_FAILED/);
  }
});

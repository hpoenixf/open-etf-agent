import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function cli(...args) {
  return spawnSync(process.execPath, ['src/agent/cli.mjs', ...args], { encoding: 'utf8' });
}

function observe(t, rows) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-summary-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'run.jsonl');
  const log = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(file, log);
  const result = cli('--observe', dir, '--summary');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(file, 'utf8'), log);
  assert.deepEqual(readdirSync(dir), ['run.jsonl']);
  return { dir, summary: result.stdout };
}

test('summary counts recorded results without exposing arguments or changing default JSON', (t) => {
  const entries = [
    { type: 'run_started', taskId: null },
    { type: 'tool_proposal', taskId: null },
    { type: 'tool_result', taskId: null, status: 'succeeded' },
    { type: 'file_saved', taskId: null },
    { type: 'run_finished', taskId: null, status: 'completed' }
  ];
  const { dir, summary } = observe(
    t,
    entries.map((row) => ({ ...row, body: 'PRIVATE', arguments: 'SECRET' }))
  );
  assert.equal(
    summary,
    'Recorded root outcome: completed\nVisible result: file saved\nTool records: 1\n'
  );
  const normal = cli('--observe', dir);
  assert.equal(normal.status, 0, normal.stderr);
  assert.deepEqual(JSON.parse(normal.stdout), {
    schemaVersion: 'readonly-metadata@1',
    replayable: false,
    entries
  });
});

test('missing terminal stays unrecorded even with a final proposal', (t) => {
  const { summary } = observe(t, [{ type: 'model_proposal', kind: 'final', taskId: null }]);
  assert.equal(
    summary,
    'Recorded root outcome: unrecorded\nVisible result: no file recorded\nTool records: 0\n'
  );
});

test('a child completion and saved file do not imply root success', (t) => {
  const { summary } = observe(t, [
    { type: 'run_started', taskId: null },
    { type: 'file_saved', taskId: 'child' },
    { type: 'run_finished', taskId: 'child', status: 'completed' }
  ]);
  assert.match(summary, /root outcome: unrecorded\nVisible result: no file recorded/);
});

test('a failed root is distinct from a later completed child', (t) => {
  const { summary } = observe(t, [
    { type: 'run_finished', taskId: null, status: 'failed' },
    { type: 'run_finished', taskId: 'child', status: 'completed' }
  ]);
  assert.match(summary, /root outcome: failed/);
});

test('summary is restricted to read-only observation', () => {
  for (const args of [
    ['--summary'],
    ['--observe', 'unused', '--summary', '--summary'],
    ['--observe', 'unused', '--summary', '--case', 'document-compare']
  ]) {
    const result = cli(...args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /INVALID_ARGUMENT/);
  }
});

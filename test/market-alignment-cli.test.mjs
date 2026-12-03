import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, writeFileSync, symlinkSync, readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crossMarket} from '../fixtures/market-alignment/scenarios.mjs';

const cli = fileURLToPath(new URL('../src/market-alignment-cli.mjs', import.meta.url));
function run(args) {return spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', timeout: 20000, maxBuffer: 4 * 1024 * 1024});}

test('standalone end-to-end runs actual CLI processes, existing chart compiler and persisted output readback', () => {
  const script = fileURLToPath(new URL('../scripts/acceptance/v141-market-alignment.mjs', import.meta.url));
  const child = spawnSync(process.execPath, [script], {encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(child.status, 0, child.stderr);
  const receipt = JSON.parse(child.stdout);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.scenarios, 7);
  const output = JSON.parse(readFileSync(join(receipt.directory, 'comparison.json'), 'utf8'));
  assert.equal(output.inputSha256, receipt.inputSha256);
  assert.equal(output.comparison.returns.difference, -0.005);
});

test('CLI refuses duplicate/unknown options, malformed input and symlinks without echoing input', () => {
  const directory = mkdtempSync(join(tmpdir(), 'market-alignment-cli-'));
  const input = join(directory, 'input.json');
  writeFileSync(input, JSON.stringify(crossMarket()));
  for (const args of [[], ['--input', input, '--input', input], ['--input', input, '--format', 'html'],
    ['--input', input, '--enable-fx'], ['--input', directory]]) {
    const result = run(args); assert.equal(result.status, 1); assert.equal(result.stdout, '');
  }
  const linked = join(directory, 'linked.json'); symlinkSync(input, linked);
  assert.equal(run(['--input', linked]).status, 1);
  const invalid = join(directory, 'invalid.json'); writeFileSync(invalid, '{"secret":"synthetic-do-not-echo",broken');
  const bad = run(['--input', invalid]);
  assert.equal(bad.status, 1); assert.doesNotMatch(bad.stderr, /synthetic-do-not-echo|invalid.json/);
  assert.match(run(['--help']).stdout, /^Usage:/);
});

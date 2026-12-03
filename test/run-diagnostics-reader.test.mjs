import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile, appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {readRunDiagnostics} from '../src/run-diagnostics-reader.mjs';
import {readTimeline} from '../src/observe.mjs';
import {createDiagnosticProject, SYNTHETIC_BODY_MARKER} from '../fixtures/run-diagnostics/project.mjs';
import {fixedReplay} from '../fixtures/run-diagnostics/scenarios.mjs';

const cli = fileURLToPath(new URL('../src/run-diagnostics-cli.mjs', import.meta.url));
const invoke = args => spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024});

test('native Project end-to-end CLI export and restart readback are redacted and dispatch nothing', () => {
  const script = fileURLToPath(new URL('../scripts/acceptance/v144-run-diagnostics.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script], {encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.equal(receipt.passed, true);
  assert.equal(receipt.observed.restartReadbackIdentical, true);
  assert.equal(receipt.observed.noAdditionalModelOrToolDebit, true);
});

test('partial/corrupt timeline observation does not erase committed delivery or mutate the original Run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'diagnostic-native-'));
  const demo = await createDiagnosticProject(join(root, 'project'));
  const path = join(demo.directory, 'run.jsonl');
  const original = await readFile(path, 'utf8');
  const timeline = await readTimeline(demo.directory);
  assert.ok(timeline.entries.some(event => Number.isSafeInteger(event.fence)));
  assert.ok(timeline.entries.some(event => event.type === 'model_proposal' && event.modelOrdinal > 0));
  const raw = original.trim().split('\n').map(line => JSON.parse(line));
  const repeat = raw.find(event => event.type === 'tool_result');
  await appendFile(path, JSON.stringify(repeat) + '\n');
  const repeated = await readRunDiagnostics({projectDir: join(root, 'project'), runId: demo.runId});
  assert.equal(repeated.counts.duplicateEvents, 1);
  assert.equal(repeated.execution.state, 'completed');
  await appendFile(path, '{"incomplete"');
  const before = await readFile(path, 'utf8');
  const result = await readRunDiagnostics({projectDir: join(root, 'project'), runId: demo.runId});
  assert.equal(result.provenance.availability.timeline, 'unavailable');
  assert.equal(result.delivery.state, 'delivered');
  assert.equal(result.delivery.reportReadable, true);
  assert.equal(result.execution.state, 'completed');
  assert.equal(result.slowestRecordedOperation, null);
  assert.equal(await readFile(path, 'utf8'), before);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(SYNTHETIC_BODY_MARKER));
});

test('CLI rejects receipt changes, malformed replay, overwrite and arbitrary query fields with bounded errors', async () => {
  const root = await mkdtemp(join(tmpdir(), 'diagnostic-cli-'));
  const input = join(root, 'input.json'), output = join(root, 'receipt.json');
  await writeFile(input, JSON.stringify(fixedReplay()));
  const first = invoke(['replay', '--input', input, '--output', output]);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(await readFile(output, 'utf8'), first.stdout);
  const overwrite = invoke(['replay', '--input', input, '--output', output]);
  assert.equal(overwrite.status, 1); assert.match(overwrite.stderr, /DIAGNOSTIC_OUTPUT_EXISTS/);
  for (const extra of [['--expected-receipt', 'changed'], ['--stage', 'private-text'], ['--after', '-1'],
    ['--input', input], ['--unknown-option']]) {
    const result = invoke(['replay', '--input', input, ...extra]);
    assert.equal(result.status, 1); assert.equal(result.stdout, ''); assert.doesNotMatch(result.stderr, /private-text|input.json/);
  }
  await writeFile(input, '{"apiKey":"SYNTHETIC_SECRET",broken');
  const invalid = invoke(['replay', '--input', input]);
  assert.equal(invalid.status, 1); assert.doesNotMatch(invalid.stderr, /SYNTHETIC_SECRET|input.json/);
});

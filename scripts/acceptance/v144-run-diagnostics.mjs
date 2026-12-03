import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {inspectResearchTask} from '../../src/research-project.mjs';
import {createDiagnosticProject, SYNTHETIC_BODY_MARKER} from '../../fixtures/run-diagnostics/project.mjs';
import {fixedReplay} from '../../fixtures/run-diagnostics/scenarios.mjs';

const directory = await mkdtemp(join(tmpdir(), 'open-etf-v144-'));
const projectDir = join(directory, 'synthetic-project');
const demo = await createDiagnosticProject(projectDir);
const cli = fileURLToPath(new URL('../../src/run-diagnostics-cli.mjs', import.meta.url));
function invoke(args) {
  const result = spawnSync(process.execPath, [cli, ...args], {encoding: 'utf8', timeout: 30000, maxBuffer: 4 * 1024 * 1024});
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, new RegExp(SYNTHETIC_BODY_MARKER));
  return result.stdout;
}
const output = join(directory, 'native-run-receipt.json');
const bytes = invoke(['inspect', '--project', projectDir, '--run', demo.runId, '--output', output]);
assert.equal(await readFile(output, 'utf8'), bytes);
assert.equal(invoke(['inspect', '--project', projectDir, '--run', demo.runId]), bytes);
const receipt = JSON.parse(bytes);
assert.equal(receipt.provenance.mode, 'existing-project-readonly');
assert.equal(receipt.execution.state, 'completed');
assert.equal(receipt.delivery.state, 'delivered');
assert.equal(receipt.delivery.partCount, 1);
assert.equal(receipt.delivery.finalCommitted, true);
assert.equal(receipt.delivery.reportReadable, true);
assert.equal(receipt.delivery.firstDeliveryObservationLatencyMs, null); // original log has no timestamps
assert.ok(receipt.slowestRecordedOperation.durationMs >= 0);
assert.equal(receipt.counts.modelAttempts, demo.rootUsage.model);
const after = (await inspectResearchTask({projectDir, runId: demo.runId})).run;
assert.deepEqual(after.rootUsage, demo.rootUsage);
const query = JSON.parse(invoke(['inspect', '--project', projectDir, '--run', demo.runId, '--stage', 'evidence',
  '--expected-receipt', receipt.receiptSha256]));
assert.ok(query.entries.length > 0);
assert.ok(query.entries.every(entry => entry.stage === 'evidence'));
const replayInput = join(directory, 'synthetic-replay.json');
await writeFile(replayInput, JSON.stringify(fixedReplay()));
const replay = JSON.parse(invoke(['replay', '--input', replayInput]));
assert.equal(replay.slowestRecordedOperation.durationMs, 9000);
assert.equal(replay.slowestRecordedOperation.stage, 'model');
assert.equal(replay.delivery.firstDeliveryObservationLatencyMs, 14280);
process.stdout.write(JSON.stringify({schemaVersion: 'v144-acceptance@1', passed: true, mode: 'synthetic-provider-free',
  directory, artifactSha256: createHash('sha256').update(bytes).digest('hex'), receiptSha256: receipt.receiptSha256,
  observed: {existingProjectRead: true, committedParts: 1, finalCommitted: true, reportReadable: true,
    oldLogTimeUnknown: true, noAdditionalModelOrToolDebit: true, restartReadbackIdentical: true,
    fixedReplaySlowestStage: 'model', fixedReplaySlowestMs: 9000, syntheticBodyExcluded: true}}, null, 2) + '\n');

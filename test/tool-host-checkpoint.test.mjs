import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { checkpointJsonStable, requestIdentity } from '../src/tools/host-checkpoint.mts';
import {
  assertHostSnapshotVersion,
  createToolHost,
  validateProtectedCsvResult,
  validateProtectedHostSnapshot
} from '../src/tools/host.mts';
import { openArtifactStore } from '../src/artifacts/store.mts';
import { DOCUMENT_REVOCATION_PROFILE } from '../src/artifacts/source.mts';

test('saved tool request fingerprint remains stable across nested key order', () => {
  const first = { id: 'c1', name: 'calculate', arguments: { z: 7, a: { m: 2, b: 0 } } };
  const second = { id: 'c1', name: 'calculate', arguments: { a: { b: 0, m: 2 }, z: 7 } };
  const durable = '70733076b879a8912f148fb81caed501900bcfa149ca0e3ccd47141e132e864f';
  assert.equal(requestIdentity(first, second, false), durable);
  assert.equal(requestIdentity(second, first, false), durable);
  assert.notEqual(requestIdentity(first, second, true), durable);
  assert.notEqual(requestIdentity(first, { ...second, id: 'c2' }, false), durable);
});

test('report recovery reopens original bytes and projection uses only the saved calculation basis', async (t) => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/report-recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const options = {
    directory,
    hostProjection: 'host-results@3',
    projectionOwner: { runId: 'run', rootId: 'run' },
    confirmDerivedConsumption: async () => false
  };
  const host = await createToolHost(options);
  async function execute(id, name, args) {
    const result = await host.execute({ id, name, arguments: args });
    assert.equal(result.status, 'succeeded', result.error);
    return result.value;
  }
  const source = await execute('read', 'read_page', { documentId: 'atlas-a', page: 1 });
  const csv = await execute('csv', 'create_csv', { rows: [['synthetic']] });
  const inputs = { baseline: 2, current: 3, baselineUnit: 'units', currentUnit: 'units' };
  await execute('before', 'calculate_change', inputs);
  const call = {
    id: 'save',
    name: 'save_report',
    arguments: {
      text: '原件 [1] [C1]',
      sourceIds: [source.sourceId],
      attachmentIds: [csv.artifactId]
    }
  };
  const saved = await host.execute(call);
  assert.equal(saved.status, 'succeeded', saved.error);
  await execute('after', 'calculate_change', { ...inputs, current: 5 });
  const restore = host.snapshot();
  const reopen = () => createToolHost({ ...options, readOnly: true, restore });
  const cold = await reopen();
  assert.deepEqual(cold.receipt, saved.value);
  const projection = await cold.projectOwnedCall(call, saved);
  assert.equal(projection.arguments.text.artifactId, saved.value.artifactId);
  assert.equal(projection.arguments.text.sha256, saved.value.sha256);
  const code = 'RECOVERY_CHECKPOINT_MISMATCH';
  const altered = structuredClone(call);
  altered.arguments.text += '!';
  await assert.rejects(cold.projectOwnedCall(altered, saved), {
    code,
    message: 'Report call text identity mismatch'
  });
  const path = resolve(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  assert.equal(manifest.calculations.length, 1);
  manifest.calculations[0].value.difference++;
  await writeFile(path, JSON.stringify(manifest));
  await assert.rejects(cold.projectOwnedCall(call, saved), {
    code,
    message: 'Report projection calculation mismatch'
  });
  manifest.receipt.operationId = 'another-save';
  await writeFile(path, JSON.stringify(manifest));
  await assert.rejects(reopen(), { code, message: 'Recovered manifest receipt mismatch' });
  const report = resolve(directory, 'report.md');
  const bytes = await readFile(report);
  bytes[0] ^= 1;
  await writeFile(report, bytes);
  await assert.rejects(cold.verifyResult(call, saved), {
    code,
    message: 'Recovered report bytes mismatch'
  });
  await assert.rejects(reopen(), { code, message: 'Recovered report bytes mismatch' });
});

test('checkpoint stability refuses values that would change during JSON persistence', () => {
  assert.equal(
    checkpointJsonStable({
      rows: [
        [1, 2],
        [3, 4]
      ],
      ready: true
    }),
    true
  );
  assert.equal(checkpointJsonStable({ value: undefined }), false);
  assert.equal(checkpointJsonStable({ value: Infinity }), false);
  assert.equal(checkpointJsonStable({ value: 1n }), false);
});

const protection = {
  profile: DOCUMENT_REVOCATION_PROFILE,
  authorityId: 'owner-a',
  libraryId: 'library-a',
  rootId: 'run-a',
  runId: 'run-a'
};

test('tool host entry preserves ordinary and protected snapshot version contracts', () => {
  const snapshot = {
    schemaVersion: 'tool-host-protected@1',
    protection,
    definitionsHash: '1'.repeat(64),
    results: [],
    methods: [],
    saveAttempted: false,
    receipt: null
  };
  assert.doesNotThrow(() => assertHostSnapshotVersion({ schemaVersion: 'tool-host@2' }));
  assert.doesNotThrow(() => assertHostSnapshotVersion(snapshot, protection));
  assert.throws(() => assertHostSnapshotVersion(snapshot), {
    code: 'UNSUPPORTED_HOST_SNAPSHOT_VERSION'
  });
  assert.throws(() => assertHostSnapshotVersion({ schemaVersion: 'tool-host@2' }, protection), {
    code: 'RECOVERY_CHECKPOINT_MISMATCH'
  });
  const saved = validateProtectedHostSnapshot(snapshot, protection);
  assert.deepEqual(saved, snapshot);
  assert.notEqual(saved.protection, snapshot.protection);
  assert.throws(
    () => validateProtectedHostSnapshot({ ...snapshot, methods: ['unexpected'] }, protection),
    {
      code: 'RECOVERY_CHECKPOINT_MISMATCH'
    }
  );
});

test('protected CSV readback binds the real stored bytes to the saved tool call', async (t) => {
  await mkdir('test-output', { recursive: true });
  const directory = await mkdtemp(resolve('test-output/tool-host-checkpoint-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const artifacts = await openArtifactStore({ directory, protection });
  const rows = [
      ['Fund', 'Name'],
      ['1001', 'Synthetic']
    ],
    call = { id: 'csv-1', name: 'create_csv', arguments: { rows } };
  const artifact = await artifacts.put({ format: 'csv', content: rows });
  const result = {
    callId: call.id,
    dispatched: true,
    durationMs: 0,
    requestHash: requestIdentity(call, call, false),
    status: 'succeeded',
    value: artifact
  };
  assert.deepEqual(validateProtectedCsvResult(call, result, protection), artifact);
  const differentArtifact = await artifacts.put({
    format: 'csv',
    content: [
      ['Fund', 'Name'],
      ['1002', 'Placeholder']
    ]
  });
  assert.throws(
    () => validateProtectedCsvResult(call, { ...result, value: differentArtifact }, protection),
    {
      code: 'INVALID_PROTECTED_CSV_RESULT'
    }
  );
  assert.throws(
    () => validateProtectedCsvResult(call, { ...result, dispatched: false }, protection),
    {
      code: 'INVALID_PROTECTED_CSV_RESULT'
    }
  );
});

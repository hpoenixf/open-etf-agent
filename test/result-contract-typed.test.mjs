import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import test from 'node:test';
import * as publicApi from '../src/artifacts/result-store.mts';
import * as typed from '../src/artifacts/result-contract.mts';
import { readFixturePage } from '../src/tools/host.mts';

test('existing result descriptor and reference APIs are the typed implementation', () => {
  assert.deepEqual(Object.keys(publicApi), [
    'createResultStore',
    'derivedDescriptor',
    'reportReferenceIssue',
    'validateDerived',
    'validateSourceDescriptor'
  ]);
  for (const name of [
    'derivedDescriptor',
    'reportReferenceIssue',
    'validateDerived',
    'validateSourceDescriptor'
  ])
    assert.equal(publicApi[name], typed[name]);
});

test('immutable archive and mixed result scope survive exact reopen without new records', async (t) => {
  const root = resolve('test-output');
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, 'typed-result-contract-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const derivedOwner = { runId: 'parent-fixture', rootId: 'root-fixture' };
  const store = await publicApi.createResultStore({ directory, derivedOwner });
  const source = await readFixturePage({ documentId: 'atlas-a', page: 1 });
  const original = await store.add(source);
  assert.deepEqual(publicApi.validateSourceDescriptor(original), original);
  assert.throws(
    () => publicApi.validateSourceDescriptor({ ...original, sourceId: 'not-this-original' }),
    /Corrupt source index identity/
  );

  const childInput = {
    ...derivedOwner,
    call: { id: 'choose-child', name: 'delegate_child', arguments: {} },
    value: {
      sources: [{ ...source, resultRef: original.resultRef }],
      child: {
        schemaVersion: 'child-execution-handoff@1',
        derived: true,
        runId: 'child-fixture',
        parentRunId: derivedOwner.runId,
        rootId: derivedOwner.rootId,
        callId: 'choose-child',
        methodDescriptor: { id: 'compare', version: '1' },
        summary: 'A synthetic derived comparison.'
      }
    }
  };
  const derived = await store.addDerived(childInput);
  assert.equal(derived.resultRef, publicApi.derivedDescriptor(childInput).resultRef);
  const basis = await store.referenceBasis();
  assert.equal(
    publicApi.reportReferenceIssue({ sourceIds: [original.sourceId], text: 'Source [1]' }, basis),
    null
  );
  assert.equal(
    publicApi.reportReferenceIssue({ sourceIds: [derived.resultRef], text: 'Source [1]' }, basis),
    'REPORT_TYPED_REFERENCE_NOT_SOURCE'
  );
  assert.equal(
    publicApi.reportReferenceIssue({ sourceIds: [original.sourceId], text: 'Calc [C1]' }, basis),
    'REPORT_CITATION_OUT_OF_RANGE'
  );
  const index = join(directory, 'content-index.json');
  const before = await readFile(index);
  const records = (await readdir(join(directory, 'results'))).sort();
  const after = await publicApi.createResultStore({ directory, derivedOwner, readOnly: true });
  assert.deepEqual(await after.read(original.resultRef), source);
  assert.deepEqual(await after.readDerived(derived.resultRef), childInput);
  assert.equal(await after.verifyReferenceBasis(basis), true);
  assert.deepEqual(await readFile(index), before);
  assert.deepEqual((await readdir(join(directory, 'results'))).sort(), records);
  await assert.rejects(after.read(derived.resultRef), /Unknown or invalid typed result ref/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as project from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { runResearchCli } from '../src/research-project/cli.mts';
const contract = 'artifact-required@1';
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });
async function fixture(t, reportDelivery = contract) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/report-contract-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await project.createResearchProject({
    directory: root,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'contract' },
      capabilities: ['report']
    }
  });
  const file = join(root, 'source.md');
  await writeFile(file, 'Synthetic fact.');
  const bundle = await importProjectSources({ projectDir: root, files: [file] });
  return {
    root,
    doc: bundle.catalog.documents[0].id,
    request: {
      projectDir: root,
      runId: 'contract',
      question: 'Save an original-source-backed report.',
      sourceManifestSha256: bundle.manifestSha256,
      ...(reportDelivery === null ? {} : { reportDelivery })
    }
  };
}
test('explicit artifact contract preserves Publication but cannot complete without report; legacy unchanged', async (t) => {
  for (const policy of [contract, null]) {
    const f = await fixture(t, policy);
    await project.submitResearchTask(f.request);
    let calls = 0;
    const gateway = {
      mode: 'fixture',
      async next() {
        calls++;
        return { kind: 'final', text: 'Persistent answer, but not a report.' };
      }
    };
    const done = await project.workResearchTask({ ...f.request, gateway });
    assert.equal(done.run.status, policy ? 'failed' : 'completed');
    assert.equal(done.run.snapshot.code, policy ? 'REPORT_ARTIFACT_REQUIRED' : null);
    const output = await project.readResearchOutput(f.request);
    assert.equal(output.publication.content.text, 'Persistent answer, but not a report.');
    assert.equal(output.report, null);
    const again = await project.workResearchTask({ ...f.request, gateway });
    assert.equal(again.run.status, done.run.status);
    assert.equal(calls, 1);
  }
});
test('artifact contract freezes into task and Session; successful report and ACK retain exact identity', async (t) => {
  const f = await fixture(t);
  await project.submitResearchTask(f.request);
  const bytes = await readFile(join(f.root, 'tasks/contract.json')),
    before = await project.inspectResearchTask(f.request);
  assert.equal(before.definition.reportDelivery, contract);
  assert.equal(before.run.definition.config.reportDelivery, contract);
  assert.match(before.run.definition.question, /report artifact is required/);
  await project.submitResearchTask(f.request);
  assert.deepEqual(await readFile(join(f.root, 'tasks/contract.json')), bytes);
  await assert.rejects(project.submitResearchTask({ ...f.request, reportDelivery: undefined }), {
    code: 'PROJECT_TASK_ALREADY_DEFINED'
  });
  let calls = 0;
  const result = await project.workResearchTask({
    ...f.request,
    gateway: {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        if (!results.length) return call('read', 'read_page', { documentId: f.doc, page: 1 });
        if (results.length === 1)
          return call('save', 'save_report', {
            text: 'Synthetic fact.',
            sourceIds: [results[0].sourceId]
          });
        return { kind: 'final', text: 'Saved.' };
      }
    }
  });
  assert.equal(result.run.status, 'completed', result.run.snapshot.code);
  assert.equal(calls, 3);
  assert.ok((await project.readResearchReport(f.request)).report);
  const again = await project.workResearchTask({
    ...f.request,
    gateway: {
      mode: 'fixture',
      next() {
        throw Error('NO_REPLAY');
      }
    }
  });
  assert.equal(again.run.status, 'completed');
  assert.deepEqual(await readFile(join(f.root, 'tasks/contract.json')), bytes);
});
test('citation-degraded publication also respects artifact contract across publication checkpoint recovery', async (t) => {
  const f = await fixture(t);
  await project.submitResearchTask(f.request);
  let calls = 0;
  const gateway = {
    mode: 'fixture',
    next({ messages }) {
      calls++;
      assert.ok(calls <= 2);
      if (calls === 1) return call('read', 'read_page', { documentId: f.doc, page: 1 });
      return call('save', 'save_report', {
        text: 'Original answer with unverified calculation [C1].',
        sourceIds: [messages.find((m) => m.callId === 'read').result.value.sourceId]
      });
    }
  };
  const stop = new AbortController();
  const paused = await project.workResearchTask({
    ...f.request,
    gateway,
    hostSignal: stop.signal,
    onCheckpoint(e) {
      if (e.phase === 'publication-committed') stop.abort();
    }
  });
  assert.equal(paused.workerStatus, 'interrupted');
  const first = await project.readResearchOutput(f.request);
  assert.equal(first.report, null);
  const finished = await project.workResearchTask({ ...f.request, gateway });
  assert.equal(finished.run.status, 'failed');
  assert.equal(finished.run.snapshot.code, 'REPORT_ARTIFACT_REQUIRED');
  assert.equal(calls, 2);
  assert.deepEqual((await project.readResearchOutput(f.request)).publication, first.publication);
});
test('unknown contract is rejected and CLI explicitly admits the supported contract', async (t) => {
  const f = await fixture(t, 'invented');
  await assert.rejects(project.submitResearchTask(f.request), { code: 'PROJECT_REPORT_DELIVERY' });
  const question = join(f.root, 'question.txt');
  await writeFile(question, f.request.question);
  let stdout = '',
    stderr = '';
  const code = await runResearchCli(
    [
      'run',
      'submit',
      '--project',
      f.root,
      '--run',
      'cli',
      '--question',
      question,
      '--manifest',
      f.request.sourceManifestSha256,
      '--report-delivery',
      contract
    ],
    { stdout: { write: (s) => (stdout += s) }, stderr: { write: (s) => (stderr += s) } }
  );
  assert.equal(code, 0, stderr);
  assert.equal(
    (await project.inspectResearchTask({ projectDir: f.root, runId: 'cli' })).definition
      .reportDelivery,
    contract
  );
});
test('new terminal contract keeps unknown-outcome priority and rejects a fabricated completed checkpoint', async (t) => {
  const { decideRunControl } = await import('../src/runtime/run-control.mts');
  const { validateRuntimeCheckpoint } = await import('../src/composition/runtime.mts');
  assert.deepEqual(
    decideRunControl(
      { kind: 'sealed-final', reportPresent: false, publicationCommitted: true },
      { reportDelivery: contract, unknown: true }
    ),
    { action: 'stop', reason: 'OUTCOME_UNKNOWN' }
  );
  const f = await fixture(t);
  await project.submitResearchTask(f.request);
  const done = await project.workResearchTask({
    ...f.request,
    gateway: { mode: 'fixture', next: async () => ({ kind: 'final', text: 'Original answer.' }) }
  });
  const changed = structuredClone(done.run.snapshot);
  changed.status = 'completed';
  changed.code = null;
  changed.outcome.status = 'completed';
  changed.outcome.code = null;
  assert.throws(() => validateRuntimeCheckpoint(changed, done.run.definition), {
    code: 'INVALID_REPORT_DELIVERY_OUTCOME'
  });
});
test('artifact contract refuses protected and scheduled Runtime scope without weakening disclosure rules', async () => {
  const { run } = await import('../src/composition/runtime.mts');
  for (const scope of [
    { documentProtection: true, durable: { store: { schemaVersion: 4 } } },
    { durable: { store: { schemaVersion: 5 } } }
  ])
    await assert.rejects(
      run({
        question: 'Original task',
        gateway: {
          mode: 'fixture',
          next() {
            assert.fail('Must not dispatch');
          }
        },
        publication: true,
        requireReport: true,
        reportDelivery: contract,
        ...scope
      }),
      { code: 'INVALID_REPORT_DELIVERY' }
    );
});
test('plain final publication checkpoint resumes to required-report failure without model replay', async (t) => {
  const f = await fixture(t);
  await project.submitResearchTask(f.request);
  let calls = 0;
  const stop = new AbortController();
  const paused = await project.workResearchTask({
    ...f.request,
    gateway: {
      mode: 'fixture',
      next() {
        calls++;
        return { kind: 'final', text: 'Saved original answer without report.' };
      }
    },
    hostSignal: stop.signal,
    onCheckpoint(e) {
      if (e.phase === 'publication-committed') stop.abort();
    }
  });
  assert.equal(paused.workerStatus, 'interrupted');
  const original = (await project.readResearchOutput(f.request)).publication;
  const { spawnSync } = await import('node:child_process'),
    { pathToFileURL } = await import('node:url');
  const script = `import * as p from ${JSON.stringify(pathToFileURL(resolve('src/research-project/project.mts')).href)};const r=await p.workResearchTask({...${JSON.stringify(f.request)},gateway:{mode:'fixture',next(){throw Error('MUST_NOT_REPLAY');}}});console.log(JSON.stringify({pid:process.pid,status:r.run.status,code:r.run.snapshot.code,publication:(await p.readResearchOutput(${JSON.stringify(f.request)})).publication}));`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30000
  });
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout);
  assert.notEqual(result.pid, process.pid);
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'REPORT_ARTIFACT_REQUIRED');
  assert.deepEqual(result.publication, original);
  assert.equal(calls, 1);
});

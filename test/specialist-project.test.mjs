import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import * as project from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { CLAIM_COMPARISON_METHOD } from '../src/child/runner.mts';
const call = (id, name, args) => ({
  kind: 'calls',
  calls: [{ id, name, arguments: args }],
  usage: null
});
test('selected Project task freezes one method body; ACK and cold Child consume without catalog', async (t) => {
  const root = await mkdtemp(join(process.env.V027_TEST_ROOT ?? tmpdir(), 'specialist-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await project.createResearchProject({
    directory: root,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'profiles' },
      capabilities: ['report', 'child']
    }
  });
  const source = join(root, 'source.md');
  await writeFile(source, 'SYNTHETIC service supports CSV.');
  const bundle = await importProjectSources({ projectDir: root, files: [source] });
  const store = await project.openProjectSpecialists({ projectDir: root, create: true });
  const p = await store.createProfile(randomUUID(), {
    name: 'Compare',
    description: 'Synthetic comparison',
    enabled: true,
    method: CLAIM_COMPARISON_METHOD
  });
  const args = {
    projectDir: root,
    runId: 'selected',
    question: 'Ask the specialist to check source formats and save a report.',
    sourceManifestSha256: bundle.manifestSha256,
    specialistSelection: { profiles: [{ profileId: p.profileId, revision: 1 }], maxChildren: 1 }
  };
  await project.submitResearchTask(args);
  const path = join(root, 'tasks/selected.json'),
    before = await readFile(path);
  const { definition } = JSON.parse(before);
  assert.equal(definition.specialistSelection.profiles[0].profileId, p.profileId);
  assert.equal(definition.config.childExecution.methods[0].id, CLAIM_COMPARISON_METHOD.id);
  assert.equal(
    JSON.stringify(definition.specialistSelection).includes(CLAIM_COMPARISON_METHOD.text),
    false
  );
  await store.removeProfile(p.profileId, 1);
  await rename(join(root, 'specialists'), join(root, 'catalog-removed'));
  await project.submitResearchTask(args);
  assert.deepEqual(await readFile(path), before);
  await assert.rejects(
    project.submitResearchTask({ ...args, runId: 'new' }),
    (e) => e.code === 'ENOENT'
  );
  await assert.rejects(
    project.submitResearchTask({
      ...args,
      specialistSelection: { ...args.specialistSelection, maxChildren: 2 }
    }),
    (e) => e.code === 'PROJECT_TASK_ALREADY_DEFINED'
  );
  let childCalls = 0;
  const gateway = {
    mode: 'fixture',
    async next({ messages, reservation }) {
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
      assert.ok(
        results.every((r) => r.status === 'succeeded'),
        JSON.stringify(results)
      );
      if (reservation.runId !== 'selected') {
        childCalls++;
        if (!results.length)
          return call('read', 'read_page', { documentId: bundle.catalog.documents[0].id, page: 1 });
        return { kind: 'final', text: 'Original confirms CSV.', usage: null };
      }
      if (!results.some((r) => r.value?.child))
        return call('delegate', 'delegate_child', {
          methodId: CLAIM_COMPARISON_METHOD.id,
          question: 'Check supported formats.',
          documents: [bundle.catalog.documents[0].id]
        });
      if (!results.some((r) => r.value?.path === 'report.md'))
        return call('save', 'save_report', {
          text: '# Synthetic formats\nCSV supported.',
          sourceIds: results.find((r) => r.value?.child).value.sources.map((s) => s.sourceId)
        });
      return { kind: 'final', text: 'Saved.', usage: null };
    }
  };
  const { execFile } = await import('node:child_process'),
    { promisify } = await import('node:util'),
    { pathToFileURL } = await import('node:url');
  const worker = `import assert from 'node:assert/strict';import * as project from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/research-project/project.mts')).href)};const root=${JSON.stringify(root)},bundle=${JSON.stringify(bundle)};const call=${call.toString()},CLAIM_COMPARISON_METHOD=${JSON.stringify(CLAIM_COMPARISON_METHOD)};let childCalls=0;const gateway={mode:'fixture',${gateway.next.toString()}};const result=await project.workResearchTask({projectDir:root,runId:'selected',gateway});assert.equal(result.run.status,'completed',JSON.stringify(result));assert.ok(childCalls>=2);console.log(JSON.stringify({pid:process.pid,status:result.run.status,childCalls}));`;
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--input-type=module', '--eval', worker],
    { timeout: 30000, maxBuffer: 1048576 }
  );
  const result = JSON.parse(stdout);
  assert.notEqual(result.pid, process.pid);
  assert.equal(result.status, 'completed');
  assert.ok(result.childCalls >= 2);
  const replay = `import * as project from ${JSON.stringify(pathToFileURL(join(process.cwd(), 'src/research-project/project.mts')).href)};const result=await project.workResearchTask({projectDir:${JSON.stringify(root)},runId:'selected',gateway:{mode:'fixture',next(){throw new Error('MUST_NOT_DISPATCH')}}});if(result.run.status!=='completed')process.exitCode=1;`;
  await promisify(execFile)(process.execPath, ['--input-type=module', '--eval', replay], {
    timeout: 30000,
    maxBuffer: 1048576
  });
  assert.match(
    (await project.readResearchReport({ projectDir: root, runId: 'selected' })).report.text,
    /CSV/
  );
});

test('operator CLI lifecycle and preset selection uses explicit revisions', async (t) => {
  const { runResearchCli } = await import('../src/research-project/cli.mts');
  const root = await mkdtemp(join(process.env.V027_TEST_ROOT ?? tmpdir(), 'specialist-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await project.createResearchProject({
    directory: root,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'profiles' },
      capabilities: ['report', 'child']
    }
  });
  async function cli(args) {
    let stdout = '',
      stderr = '';
    const code = await runResearchCli([...args, '--project', root], {
      stdout: { write: (v) => (stdout += v) },
      stderr: { write: (v) => (stderr += v) }
    });
    assert.equal(code, 0, stderr);
    return JSON.parse(stdout);
  }
  await cli(['specialist', 'init']);
  const file = join(root, 'profile-input.json');
  await writeFile(
    file,
    JSON.stringify({
      name: 'Check',
      description: 'Original sources',
      enabled: true,
      method: CLAIM_COMPARISON_METHOD
    })
  );
  const p = await cli(['specialist', 'create', '--id', 'cli-profile', '--profile', file]);
  assert.equal((await cli(['specialist', 'read', '--id', p.profileId])).revision, 1);
  const presetFile = join(root, 'preset-input.json');
  await writeFile(
    presetFile,
    JSON.stringify({ name: 'One', profiles: [{ profileId: p.profileId, revision: 1 }] })
  );
  const preset = await cli(['preset', 'create', '--id', 'cli-preset', '--preset', presetFile]);
  const selection = join(root, 'selection.json'),
    question = join(root, 'question.txt'),
    source = join(root, 'source.md');
  await writeFile(
    selection,
    JSON.stringify({ presetId: preset.presetId, revision: 1, maxChildren: 1 })
  );
  await writeFile(question, 'Check the source.');
  await writeFile(source, 'Synthetic CSV.');
  const bundle = await importProjectSources({ projectDir: root, files: [source] });
  const result = await cli([
    'run',
    'submit',
    '--run',
    'cli-task',
    '--question',
    question,
    '--manifest',
    bundle.manifestSha256,
    '--specialists',
    selection
  ]);
  assert.equal(result.specialistSelection.preset.presetId, preset.presetId);
  await cli(['preset', 'remove', '--id', preset.presetId, '--revision', '1']);
  await cli(['specialist', 'remove', '--id', p.profileId, '--revision', '1']);
  assert.equal((await cli(['specialist', 'list'])).profiles.length, 0);
  await cli([
    'run',
    'submit',
    '--run',
    'cli-task',
    '--question',
    question,
    '--manifest',
    bundle.manifestSha256,
    '--specialists',
    selection
  ]);
});

test('original constructed Child 16000-byte and Session 65536-byte bounds remain exact', async (t) => {
  const { childMethodQuestion } = await import('../src/child/runner.mts');
  const { sha256 } = await import('../src/artifacts/source.mts');
  const { openSession } = await import('../src/session/owner.mts');
  const root = await mkdtemp(join(process.env.V027_TEST_ROOT ?? tmpdir(), 'specialist-bounds-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = await openSession({ directory: root, clock: () => 100 });
  t.after(() => store.close());
  const definition = (question) => ({
    question,
    grantId: 'test',
    bindings: {
      gateway: {
        mode: 'fixture',
        provider: 'local',
        protocol: 'fixture@1',
        model: 'synthetic',
        version: '1'
      },
      plugins: [],
      adapters: []
    },
    limits: { maxRounds: 4, maxTools: 4, timeoutMs: 10000 },
    rootLimits: { model: 5, tool: 5 },
    deadlineAt: 10000,
    config: {}
  });
  const create = (runId, d) =>
    store.create({
      runId,
      directory: root,
      definition: d,
      snapshot: { schemaVersion: 'runtime-checkpoint@1', phase: 'ready' }
    });
  const text = 'x'.repeat(8000),
    method = { ...CLAIM_COMPARISON_METHOD, text, contentSha256: sha256(text) };
  const constructed = childMethodQuestion({
    method,
    question: 'Original',
    localQuestion: 'Local',
    documents: ['atlas-a'],
    callId: 'call'
  });
  assert.ok(Buffer.byteLength(constructed) > 16000);
  assert.throws(
    () => create('child-too-large', definition(constructed)),
    (e) => e.code === 'INVALID_DEFINITION'
  );
  const short = childMethodQuestion({
    method: CLAIM_COMPARISON_METHOD,
    question: 'Original',
    localQuestion: 'Local',
    documents: ['atlas-a'],
    callId: 'call'
  });
  create('child-valid', definition(short));
  let exact = definition('x' + '\u0001'.repeat(10000));
  exact.question += 'x'.repeat(65536 - Buffer.byteLength(JSON.stringify(exact)));
  assert.equal(Buffer.byteLength(JSON.stringify(exact)), 65536);
  assert.ok(Buffer.byteLength(exact.question) <= 16000);
  create('definition-exact', exact);
  assert.throws(
    () => create('definition-over', { ...exact, question: exact.question + 'x' }),
    (e) => e.code === 'JSON_BOUND'
  );
});

test('two meaningful specialist methods reach original Child; old inline execution remains usable', async (t) => {
  const { sha256 } = await import('../src/artifacts/source.mts');
  const methods = [
    CLAIM_COMPARISON_METHOD,
    {
      ...CLAIM_COMPARISON_METHOD,
      id: 'fee-basis-audit',
      version: '1',
      text: 'Audit fee units, annualization, as-of dates and share-class scope. Do not compare unlike denominators. Read only the granted source; return missing basis explicitly.',
      allowedTools: ['read_page', 'read_result'],
      limits: { maxRounds: 4, maxTools: 2, timeoutMs: 30000 },
      input: { maxQuestionBytes: 500, maxDocuments: 1 },
      output: { maxSummaryBytes: 2000 }
    }
  ];
  methods[1].contentSha256 = sha256(methods[1].text);
  for (const inline of [false, true]) {
    const root = await mkdtemp(join(process.env.V027_TEST_ROOT ?? tmpdir(), 'specialist-pair-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const execution = { schemaVersion: 'child-execution@1', maxChildren: 2, methods };
    await project.createResearchProject({
      directory: root,
      config: {
        schemaVersion: 'research-project@1',
        gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'profiles' },
        capabilities: ['report', 'child'],
        ...(inline ? { childExecution: execution } : {})
      }
    });
    const file = join(root, 'fees.md');
    await writeFile(
      file,
      'SYNTHETIC fund annual management fee 0.20%, share class A, as of 2026-11-01.'
    );
    const bundle = await importProjectSources({ projectDir: root, files: [file] });
    let specialistSelection;
    if (!inline) {
      const s = await project.openProjectSpecialists({ projectDir: root, create: true });
      const refs = [];
      for (const [i, method] of methods.entries()) {
        const p = await s.createProfile('profile-' + i, {
          name: method.id,
          description: 'Synthetic bounded method',
          enabled: true,
          method
        });
        refs.push({ profileId: p.profileId, revision: p.revision });
      }
      const preset = await s.createPreset('paired', {
        name: 'Compare and audit fee basis',
        profiles: refs
      });
      specialistSelection = {
        presetId: preset.presetId,
        revision: preset.revision,
        maxChildren: 2
      };
    }
    await project.submitResearchTask({
      projectDir: root,
      runId: 'pair',
      question: 'Compare the stated claim then audit its fee basis.',
      sourceManifestSha256: bundle.manifestSha256,
      ...(specialistSelection ? { specialistSelection } : {})
    });
    const observed = new Set();
    const gateway = {
      mode: 'fixture',
      async next({ messages, reservation }) {
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
        assert.ok(
          results.every((r) => r.status === 'succeeded'),
          JSON.stringify(results)
        );
        if (reservation.runId !== 'pair') {
          const question = messages[0].content;
          const frozen = JSON.parse(question);
          const method = methods.find((m) => m.id === frozen.method.id);
          assert.ok(method);
          assert.deepEqual(frozen.method, {
            id: method.id,
            version: method.version,
            contentSha256: method.contentSha256,
            text: method.text,
            allowedTools: method.allowedTools
          });
          observed.add(method.id);
          if (!results.length)
            return call('read', 'read_page', {
              documentId: bundle.catalog.documents[0].id,
              page: 1
            });
          return {
            kind: 'final',
            text:
              method.id === 'fee-basis-audit'
                ? '0.20% is an annual management fee for class A at the stated date; no other fee components supplied.'
                : 'The source states the annual class-A management fee; no conflicting proposition is present.',
            usage: null
          };
        }
        const children = results.filter((r) => r.value?.child);
        if (children.length < 2)
          return call('delegate-' + children.length, 'delegate_child', {
            methodId: methods[children.length].id,
            question: children.length ? 'Audit fee units and scope.' : 'Check the stated claim.',
            documents: [bundle.catalog.documents[0].id]
          });
        if (!results.some((r) => r.value?.path === 'report.md'))
          return call('save', 'save_report', {
            text: '# Synthetic fee analysis\nAnnual class-A management fee: 0.20%; other components unspecified.',
            sourceIds: [...new Set(children.flatMap((r) => r.value.sources.map((s) => s.sourceId)))]
          });
        return { kind: 'final', text: 'Saved.', usage: null };
      }
    };
    const result = await project.workResearchTask({ projectDir: root, runId: 'pair', gateway });
    assert.equal(result.run.status, 'completed', JSON.stringify(result));
    assert.deepEqual([...observed].sort(), methods.map((m) => m.id).sort());
    assert.match(
      (await project.readResearchReport({ projectDir: root, runId: 'pair' })).report.text,
      /0.20%/
    );
  }
});

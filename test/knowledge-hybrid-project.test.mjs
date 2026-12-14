import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha256, readCatalogPage } from '../src/artifacts/source.mts';
import {
  createResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchKnowledge,
  readResearchReport
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
test('application admission freezes provider evidence; fresh process resumes without provider or query redispatch', async () => {
  await mkdir('test-output', { recursive: true });
  const projectDir = await mkdtemp(resolve('test-output/hybrid-project-'));
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'hybrid' },
      capabilities: ['report', 'knowledge'],
      knowledge: { algorithm: 'hybrid' }
    }
  });
  const path = join(projectDir, 'cash.md');
  await writeFile(path, 'SYNTHETIC: cash reserves cover redemptions.');
  const bundle = await importProjectSources({ projectDir, files: [path] });
  const source = readCatalogPage(bundle.catalog, {
    documentId: bundle.catalog.documents[0].id,
    page: 1
  });
  const evidence = {
    schemaVersion: 'knowledge-vector-evidence@1',
    provider: { id: 'synthetic', model: 'hand-authored-test-vectors', revision: '1' },
    dimensions: 2,
    pages: [{ sourceId: source.sourceId, sha256: source.sha256, vector: [1, 0] }],
    queries: [{ querySha256: sha256('liquidity'), vector: [1, 0] }]
  };
  const task = {
    projectDir,
    runId: 'hybrid',
    question: 'Find liquidity evidence.',
    sourceManifestSha256: bundle.manifestSha256
  };
  await assert.rejects(submitResearchTask(task), { code: 'KNOWLEDGE_VECTOR_EVIDENCE' });
  const evidencePath = join(projectDir, 'vectors.json'),
    questionPath = join(projectDir, 'question.txt');
  await writeFile(evidencePath, JSON.stringify(evidence));
  await writeFile(questionPath, task.question);
  const admitted = spawnSync(
    process.execPath,
    [
      'src/research-cli.mjs',
      'run',
      'submit',
      '--project',
      projectDir,
      '--run',
      task.runId,
      '--question',
      questionPath,
      '--manifest',
      bundle.manifestSha256,
      '--knowledge-vectors',
      evidencePath
    ],
    { encoding: 'utf8' }
  );
  assert.equal(admitted.status, 0, admitted.stderr);
  const before = await inspectResearchKnowledge(task);
  const casesPath = join(projectDir, 'cases.json');
  await writeFile(
    casesPath,
    JSON.stringify({
      schemaVersion: 'knowledge-retrieval-evaluation@1',
      provenance: 'synthetic',
      k: 1,
      cases: [{ query: 'liquidity', relevantSourceIds: [source.sourceId] }]
    })
  );
  const evaluated = spawnSync(
    process.execPath,
    [
      'scripts/evaluate-knowledge.mjs',
      '--project',
      projectDir,
      '--manifest',
      bundle.manifestSha256,
      '--vectors',
      evidencePath,
      '--cases',
      casesPath
    ],
    { encoding: 'utf8' }
  );
  assert.equal(evaluated.status, 0, evaluated.stderr);
  const evaluation = JSON.parse(evaluated.stdout);
  assert.equal(evaluation.metrics.hybrid.recallAtK, 1);
  assert.equal(evaluation.metrics.bm25.recallAtK, 0);
  assert.equal(evaluation.qualification, 'not-certified');
  assert.equal(evaluation.vectorCoveredQueries, 1);
  evidence.pages[0].vector = [0, 1];
  await assert.rejects(submitResearchTask({ ...task, knowledgeVectorEvidence: evidence }), {
    code: 'PROJECT_TASK_ALREADY_DEFINED'
  });
  await submitResearchTask(task);
  assert.deepEqual(await inspectResearchKnowledge(task), before);
  const program = `import {workResearchTask} from './src/research-project/project.mts';const c=new AbortController();const r=await workResearchTask({projectDir:${JSON.stringify(projectDir)},runId:'hybrid',hostSignal:c.signal,gateway:{mode:'fixture',async next(){return {kind:'calls',calls:[{id:'q',name:'knowledge_query',arguments:{query:'liquidity'}}]};}},onCheckpoint({phase}){if(phase==='result-consumed')c.abort();}});console.log(JSON.stringify(r.workerStatus));`;
  const first = spawnSync(process.execPath, ['--input-type=module', '--eval', program], {
    encoding: 'utf8'
  });
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout), 'interrupted');
  let observed;
  const outcome = await workResearchTask({
    ...task,
    gateway: {
      mode: 'fixture',
      async next({ messages }) {
        const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
        observed = results.find((r) => r.value?.kind === 'knowledge-evidence')?.value;
        assert.ok(observed, 'query result restored without redispatch');
        assert.equal(observed.retrieval.channels.vector.matched, 1);
        assert.equal(observed.retrieval.channels.lexical.matched, 0);
        assert.match(observed.sources[0].resultRef, /^result:sha256:/);
        if (!results.some((r) => r.value?.path === 'report.md'))
          return {
            kind: 'calls',
            calls: [
              {
                id: 'save',
                name: 'save_report',
                arguments: {
                  text: '# Liquidity\nCash reserves cover redemptions [1].',
                  sourceIds: observed.sources.map((s) => s.sourceId)
                }
              }
            ]
          };
        return { kind: 'final', text: 'Saved.' };
      }
    }
  });
  assert.equal(outcome.run.status, 'completed');
  assert.equal((await readResearchReport(task)).revision.sources[0].text, source.text);
  let calls = 0;
  const replay = await workResearchTask({
    ...task,
    gateway: {
      mode: 'fixture',
      next() {
        calls++;
        throw Error('unexpected');
      }
    }
  });
  assert.equal(replay.run.status, 'completed');
  assert.equal(calls, 0);
});

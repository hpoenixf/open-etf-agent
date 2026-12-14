import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  createResearchProject,
  inspectResearchKnowledge,
  workResearchTask
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { acquireKnowledgeVectors } from '../src/knowledge/acquisition.mts';
import { submitPreparedKnowledgeTask } from '../src/knowledge/prepared-task.mts';
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/prepared-task-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  await createResearchProject({
    directory: projectDir,
    config: {
      schemaVersion: 'research-project@1',
      gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'prepared' },
      capabilities: ['report', 'knowledge'],
      knowledge: { algorithm: 'hybrid' }
    }
  });
  const path = join(root, 'cash.md');
  await writeFile(path, 'Cash reserves cover redemptions.');
  const bundle = await importProjectSources({ projectDir, files: [path] });
  let calls = 0;
  const backend = {
    maxTokens: 8,
    tokenize: async () => {
      calls++;
      return { tokenIds: [1], truncated: false };
    },
    encodeDocument: async (r) => ({
      vector: [1, 0],
      tokenIdsSha256: r.tokenIdsSha256,
      truncated: false
    }),
    encodeQuery: async (r) => ({
      vector: [1, 0],
      tokenIdsSha256: r.tokenIdsSha256,
      truncated: false
    })
  };
  return {
    projectDir,
    sourceManifestSha256: bundle.manifestSha256,
    question: 'Find cash evidence.',
    async prepare(acquisitionId, query) {
      return acquireKnowledgeVectors({
        projectDir,
        manifestSha256: bundle.manifestSha256,
        acquisitionId,
        provider: { id: 'synthetic', model: 'test', revision: '1' },
        dimensions: 2,
        queries: [query],
        backend,
        approveSelectedText: true
      });
    },
    calls: () => calls
  };
}
test('new prepared queries admit new tasks without mutating old bindings or backend replay', async (t) => {
  const a = await setup(t);
  await a.prepare('first', 'liquidity');
  const first = {
    projectDir: a.projectDir,
    runId: 'first',
    question: a.question,
    sourceManifestSha256: a.sourceManifestSha256,
    acquisitionId: 'first',
    requiredQueries: ['liquidity']
  };
  await submitPreparedKnowledgeTask(first);
  const old = await inspectResearchKnowledge(first);
  await a.prepare('second', 'repayment');
  await submitPreparedKnowledgeTask({
    ...first,
    runId: 'second',
    acquisitionId: 'second',
    requiredQueries: ['repayment']
  });
  assert.deepEqual(await inspectResearchKnowledge(first), old);
  assert.notDeepEqual(await inspectResearchKnowledge({ ...first, runId: 'second' }), old);
  const calls = a.calls();
  await submitPreparedKnowledgeTask(first);
  assert.equal(a.calls(), calls);
  await assert.rejects(
    submitPreparedKnowledgeTask({
      ...first,
      acquisitionId: 'second',
      requiredQueries: ['repayment']
    }),
    { code: 'PROJECT_TASK_ALREADY_DEFINED' }
  );
});
test('required vector coverage and exact source manifest are admission prerequisites', async (t) => {
  const a = await setup(t);
  await a.prepare('first', 'liquidity');
  const task = {
    projectDir: a.projectDir,
    runId: 'test',
    question: a.question,
    sourceManifestSha256: a.sourceManifestSha256,
    acquisitionId: 'first'
  };
  await assert.rejects(submitPreparedKnowledgeTask({ ...task, requiredQueries: ['unprepared'] }), {
    code: 'KNOWLEDGE_QUERY_NOT_PREPARED'
  });
  await assert.rejects(
    submitPreparedKnowledgeTask({
      ...task,
      requiredQueries: ['liquidity'],
      sourceManifestSha256: 'a'.repeat(64)
    }),
    { code: 'KNOWLEDGE_PREPARATION_SOURCE_MISMATCH' }
  );
  await assert.rejects(submitPreparedKnowledgeTask({ ...task, requiredQueries: [,] }), {
    code: 'KNOWLEDGE_PREPARATION_INPUT'
  });
});
test('real Runtime consumes prepared evidence then resumes in new process without acquisition or backend', async (t) => {
  const a = await setup(t);
  await a.prepare('first', 'liquidity');
  const task = {
    projectDir: a.projectDir,
    runId: 'runtime',
    question: a.question,
    sourceManifestSha256: a.sourceManifestSha256,
    acquisitionId: 'first',
    requiredQueries: ['liquidity']
  };
  await submitPreparedKnowledgeTask(task);
  const controller = new AbortController();
  const interrupted = await workResearchTask({
    ...task,
    hostSignal: controller.signal,
    gateway: {
      mode: 'fixture',
      async next() {
        return {
          kind: 'calls',
          calls: [{ id: 'q', name: 'knowledge_query', arguments: { query: 'liquidity' } }]
        };
      }
    },
    onCheckpoint({ phase }) {
      if (phase === 'result-consumed') controller.abort();
    }
  });
  assert.equal(interrupted.workerStatus, 'interrupted');
  const calls = a.calls();
  await rm(join(a.projectDir, 'knowledge-acquisitions'), { recursive: true });
  const code = `import {workResearchTask} from './src/research-project/project.mts';const result=await workResearchTask({projectDir:${JSON.stringify(a.projectDir)},runId:'runtime',gateway:{mode:'fixture',async next({messages}){const results=messages.filter(m=>m.role==='tool').map(m=>m.result),v=results.find(r=>r.value?.kind==='knowledge-evidence')?.value;if(!v||v.retrieval.channels.vector.status!=='available')throw Error('missing frozen result');if(!results.some(r=>r.value?.path==='report.md'))return{kind:'calls',calls:[{id:'save',name:'save_report',arguments:{text:'# Cash\\nCash reserves cover redemptions [1].',sourceIds:v.sources.map(s=>s.sourceId)}}]};return{kind:'final',text:'Saved.'};}}});console.log(result.run.status);`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
    encoding: 'utf8'
  });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout.trim(), 'completed');
  assert.equal(a.calls(), calls);
});
test('incomplete acquisition and callback injection cannot become task admission', async (t) => {
  const a = await setup(t);
  await mkdir(join(a.projectDir, 'knowledge-acquisitions', 'incomplete'), { recursive: true });
  const task = {
    projectDir: a.projectDir,
    runId: 'test',
    question: a.question,
    sourceManifestSha256: a.sourceManifestSha256,
    acquisitionId: 'incomplete',
    requiredQueries: ['cash']
  };
  await assert.rejects(submitPreparedKnowledgeTask(task), {
    code: 'KNOWLEDGE_PREPARATION_INCOMPLETE'
  });
  let calls = 0;
  await assert.rejects(
    submitPreparedKnowledgeTask({
      ...task,
      backend: () => {
        calls++;
      }
    }),
    { code: 'KNOWLEDGE_PREPARATION_INPUT' }
  );
  assert.equal(calls, 0);
});

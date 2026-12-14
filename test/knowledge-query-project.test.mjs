import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import workers from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import pg from 'pg';
import {
  POSTGRES_SCOPE_LOCK,
  postgresOwnerScope,
  postgresScopeLockKey
} from '../src/postgres/owner-scope.mts';
import {
  createResearchProject,
  updateResearchProject,
  submitResearchTask,
  workResearchTask,
  inspectResearchKnowledge,
  inspectResearchTask,
  readResearchPublication
} from '../src/research-project/project.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { acquireKnowledgeVectors } from '../src/knowledge/acquisition.mts';
import { pageVectorIdentity } from '../src/knowledge/query-tool.mts';
import { parseResearchArguments } from '../src/research-project/cli.mts';
const identity = { model: 'synthetic-local', manifestSha256: 'a'.repeat(64) };
async function setup(t, maxQueries = 2) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/dynamic-project-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project');
  const config = {
    schemaVersion: 'research-project@1',
    gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'test' },
    capabilities: ['report', 'knowledge'],
    knowledge: { algorithm: 'hybrid' }
  };
  const project = await createResearchProject({ directory: projectDir, config });
  const file = join(root, 'cash.txt');
  await writeFile(file, 'Cash and overnight deposits cover redemptions.');
  const sources = await importProjectSources({ projectDir, files: [file] });
  let encodes = 0;
  const backend = {
    identity,
    maxTokens: 8,
    tokenize: async () => ({ tokenIds: [1], truncated: false }),
    encodeDocument: async (r) => ({
      vector: [1, 0],
      truncated: false,
      tokenIdsSha256: r.tokenIdsSha256
    }),
    encodeQuery: async (r) => {
      encodes++;
      return { vector: [1, 0], truncated: false, tokenIdsSha256: r.tokenIdsSha256 };
    }
  };
  const prepared = await acquireKnowledgeVectors({
    projectDir,
    manifestSha256: sources.manifestSha256,
    acquisitionId: 'pages',
    provider: {
      id: 'local-sentence-transformers',
      model: identity.model,
      revision: identity.manifestSha256
    },
    dimensions: 2,
    queries: ['seed-not-the-business-query'],
    backend,
    approveSelectedText: true
  });
  const queryConfig = {
    schemaVersion: 'local-knowledge-query@1',
    sourceManifestSha256: sources.manifestSha256,
    modelManifestSha256: identity.manifestSha256,
    pageEvidenceSha256: pageVectorIdentity(prepared.vectorEvidence),
    maxTokens: 8,
    maxQueries
  };
  await updateResearchProject({
    projectDir,
    expectedConfigSha256: project.configSha256,
    config: { ...config, knowledgeQuery: queryConfig }
  });
  return {
    projectDir,
    config,
    project,
    queryConfig,
    backend,
    vectorEvidence: prepared.vectorEvidence,
    sourceManifestSha256: sources.manifestSha256,
    encodes: () => encodes
  };
}
const query = 'liquidity';
test('new dynamic tasks freeze returned-evidence guidance and preserve it on duplicate admission and cold work', async (t) => {
  const a = await setup(t),
    options = {
      projectDir: a.projectDir,
      runId: 'scope',
      question: 'Find liquidity evidence',
      sourceManifestSha256: a.sourceManifestSha256,
      knowledgeVectorEvidence: a.vectorEvidence
    };
  await submitResearchTask(options);
  const before = await inspectResearchTask(options);
  assert.equal(before.definition.reportGuidance, 'source-faithful-local-query@1');
  assert.match(
    before.run.definition.question,
    /Returned pages are not the entire admitted collection/
  );
  assert.match(before.run.definition.question, /partial.*absence/i);
  assert.match(before.run.definition.question, /report body and final answer/);
  assert.ok(before.run.definition.question.endsWith(options.question));
  await submitResearchTask(options);
  assert.deepEqual((await inspectResearchTask(options)).definition, before.definition);
  const done = await workResearchTask({
    ...options,
    embeddingBackend: a.backend,
    gateway: {
      mode: 'fixture',
      async next({ messages }) {
        assert.ok(
          messages.some(
            (m) =>
              typeof m.content === 'string' &&
              m.content.includes('Returned pages are not the entire admitted collection')
          )
        );
        return {
          kind: 'final',
          text: 'The task has not acquired evidence to answer the question.'
        };
      }
    }
  });
  assert.equal(done.run.status, 'completed');
  assert.equal(
    (await inspectResearchTask(options)).run.definition.question,
    before.run.definition.question
  );
});
test('Project admits a new dynamic task, uses original Runtime and cold-reads a query never prepared before admission', async (t) => {
  const a = await setup(t);
  const options = {
    projectDir: a.projectDir,
    runId: 'dynamic',
    question: 'Find liquidity evidence',
    sourceManifestSha256: a.sourceManifestSha256,
    knowledgeVectorEvidence: a.vectorEvidence
  };
  await submitResearchTask(options);
  const before = a.encodes();
  const gateway = {
    mode: 'fixture',
    async next({ messages }) {
      const results = messages.filter((m) => m.role === 'tool').map((m) => m.result);
      const evidence = results.find((r) => r.value?.kind === 'knowledge-evidence')?.value;
      if (!evidence)
        return {
          kind: 'calls',
          calls: [{ id: 'q', name: 'knowledge_query', arguments: { query } }]
        };
      if (!results.some((r) => r.value?.path === 'report.md'))
        return {
          kind: 'calls',
          calls: [
            {
              id: 'save',
              name: 'save_report',
              arguments: {
                text: 'Cash covers redemptions [1].',
                sourceIds: evidence.sources.map((s) => s.sourceId)
              }
            }
          ]
        };
      return { kind: 'final', text: 'Saved.' };
    }
  };
  const done = await workResearchTask({ ...options, gateway, embeddingBackend: a.backend });
  assert.equal(done.run.status, 'completed');
  assert.equal(a.encodes(), before + 1);
  const inspection = await inspectResearchKnowledge(options);
  assert.equal(inspection.binding.id, 'knowledge-query-effect');
  assert.equal(inspection.dynamicQueries.budget.reservedQueries, 1);
  assert.equal(inspection.dynamicQueries.budget.dispatchedPhysicalOperations, 2);
  await workResearchTask({
    ...options,
    gateway: { mode: 'fixture', next: () => assert.fail('terminal read called model') },
    embeddingBackend: { ...a.backend, tokenize: () => assert.fail('terminal read encoded') }
  });
  assert.equal(a.encodes(), before + 1);
});
test('CLI selects an explicit local embedding runtime only for work', () => {
  assert.equal(
    parseResearchArguments([
      'run',
      'work',
      '--project',
      '/project',
      '--run',
      'query',
      '--embedding-runtime',
      '/runtime.json'
    ]).options['embedding-runtime'],
    '/runtime.json'
  );
  assert.throws(
    () =>
      parseResearchArguments([
        'run',
        'inspect',
        '--project',
        '/project',
        '--run',
        'query',
        '--embedding-runtime',
        '/runtime.json'
      ]),
    { code: 'CLI_UNKNOWN_OPTION' }
  );
});
test('new profile rejects capabilities and source/vector rebinding before dispatch', async (t) => {
  const a = await setup(t);
  const bad = {
    ...a.vectorEvidence,
    pages: a.vectorEvidence.pages.map((p) => ({ ...p, vector: [0, 1] }))
  };
  await assert.rejects(
    submitResearchTask({
      projectDir: a.projectDir,
      runId: 'changed',
      question: 'Query',
      sourceManifestSha256: a.sourceManifestSha256,
      knowledgeVectorEvidence: bad
    }),
    { code: 'PROJECT_KNOWLEDGE_QUERY_BINDING' }
  );
  const project = await createResearchProject({
    directory: join(a.projectDir, 'other'),
    config: a.config
  });
  await assert.rejects(
    updateResearchProject({
      projectDir: join(a.projectDir, 'other'),
      expectedConfigSha256: project.configSha256,
      config: {
        ...a.config,
        capabilities: ['report', 'knowledge', 'child'],
        knowledgeQuery: a.queryConfig
      }
    }),
    { code: 'PROJECT_KNOWLEDGE_QUERY_SCOPE' }
  );
});

const connectionString = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const pgEnabled = {
  skip: !connectionString && 'requires a disposable PostgreSQL role',
  timeout: 20000
};
function forbidPostgresBridge(t) {
  const Worker = workers.Worker;
  const wait = t.mock.method(Atomics, 'wait', () => assert.fail('used synchronous PG bridge'));
  let bridgeWorkers = 0;
  workers.Worker = class extends Worker {
    constructor(source, ...args) {
      if (String(source).endsWith('/postgres-client-worker.mjs')) {
        bridgeWorkers++;
        assert.fail('constructed synchronous PG bridge');
      }
      super(source, ...args);
    }
  };
  syncBuiltinESMExports();
  t.after(() => {
    workers.Worker = Worker;
    syncBuiltinESMExports();
    assert.equal(bridgeWorkers, 0);
    assert.equal(wait.mock.callCount(), 0);
  });
  const env = ['OPEN_ETF_AGENT_RUNTIME_STORE', 'OPEN_ETF_AGENT_RUNTIME_DATABASE_URL'];
  const saved = env.map((name) => process.env[name]);
  [process.env[env[0]], process.env[env[1]]] = ['postgres', connectionString];
  t.after(() => {
    env.forEach((name, i) => {
      if (saved[i] === undefined) delete process.env[name];
      else process.env[name] = saved[i];
    });
  });
}
const budget = (complete, stages) => ({
  maxQueries: 1,
  reservedQueries: 1,
  reservedPhysicalOperations: 2,
  dispatchedPhysicalOperations: stages,
  completedQueries: complete ? 1 : 0,
  unsettledQueries: complete ? 0 : 1
});

test(
  'PG Project query yields during real owner lock, confirms a lost completion ACK, supports original report read-back',
  pgEnabled,
  async (t) => {
    forbidPostgresBridge(t);
    const a = await setup(t, 1);
    const options = {
      projectDir: a.projectDir,
      runId: 'pg-rag-bound',
      question: 'Find the synthetic liquidity evidence.',
      sourceManifestSha256: a.sourceManifestSha256,
      knowledgeVectorEvidence: a.vectorEvidence
    };
    await submitResearchTask(options);
    await submitResearchTask(options);
    const other = { ...options, runId: 'pg-rag-independent' };
    await submitResearchTask(other);
    assert.equal((await inspectResearchTask(other)).run.rootUsage.tool, 0);
    const blocker = new pg.Client({ connectionString });
    await blocker.connect();
    t.after(() => blocker.end());
    const beforeEncode = Promise.withResolvers(),
      proceed = Promise.withResolvers();
    t.after(() => proceed.resolve());
    let tokenizations = 0,
      encodings = 0,
      models = 0,
      acksLost = 0;
    const queryMethod = pg.Client.prototype.query,
      completing = new WeakSet();
    t.mock.method(pg.Client.prototype, 'query', function (sql, ...args) {
      if (typeof sql === 'string' && sql.startsWith('UPDATE knowledge_query_effects SET fact=')) {
        const fact = JSON.parse(args[0][0]);
        if (fact.status === 'completed') completing.add(this);
      }
      const result = queryMethod.call(this, sql, ...args);
      if (sql !== 'COMMIT' || !completing.delete(this)) return result;
      return result.then(() => {
        acksLost++;
        throw new Error('fixture: completion committed but acknowledgment lost');
      });
    });
    const running = workResearchTask({
      ...options,
      embeddingBackend: {
        ...a.backend,
        async tokenize() {
          tokenizations++;
          beforeEncode.resolve();
          await proceed.promise;
          return { tokenIds: [1], truncated: false };
        },
        encodeDocument: () => assert.fail('query re-encoded the admitted document'),
        async encodeQuery(input) {
          encodings++;
          return { vector: [1, 0], truncated: false, tokenIdsSha256: input.tokenIdsSha256 };
        }
      },
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          models++;
          const results = messages.filter((m) => m.role === 'tool').map((m) => m.result),
            evidence = results.find((r) => r.value?.kind === 'knowledge-evidence')?.value;
          if (!evidence)
            return {
              kind: 'calls',
              calls: [{ id: 'query-one', name: 'knowledge_query', arguments: { query } }]
            };
          if (!results.some((r) => r.value?.path === 'report.md'))
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'save',
                  name: 'save_report',
                  arguments: {
                    sourceIds: evidence.sources.map((s) => s.sourceId),
                    text: 'Synthetic cash covers redemptions [1].'
                  }
                }
              ]
            };
          return { kind: 'final', text: 'Synthetic liquidity verified.' };
        }
      }
    });
    // Propagate a failed Run promptly rather than waiting for a barrier it never reaches.
    await Promise.race([
      beforeEncode.promise,
      running.then((value) => assert.fail(JSON.stringify(value)))
    ]);
    const [{ pid }] = (await blocker.query('SELECT pg_backend_pid() AS pid')).rows;
    await blocker.query('BEGIN');
    try {
      await blocker.query(POSTGRES_SCOPE_LOCK, [
        postgresScopeLockKey(
          postgresOwnerScope(
            { workspace: a.project.projectId, namespace: options.runId },
            'session'
          )
        )
      ]);
      proceed.resolve();
      let blocked = false;
      for (let i = 0; i < 120 && !blocked; i++) {
        blocked = (
          await blocker.query(
            'SELECT EXISTS(SELECT FROM pg_locks WHERE NOT granted AND $1=ANY(pg_blocking_pids(pid))) AS waiting',
            [pid]
          )
        ).rows[0].waiting;
        if (!blocked) await delay(10);
      }
      assert.ok(blocked, 'native encode-dispatch writer did not wait behind the owner lock');
      assert.equal(tokenizations, 1);
      assert.equal(encodings, 0);
      const view = await inspectResearchTask(options);
      assert.equal(view.run.snapshot.phase, 'tool-dispatched');
      assert.equal(view.run.rootUsage.tool, 1);
      assert.deepEqual(
        (await inspectResearchKnowledge(options)).dynamicQueries.budget,
        budget(false, 1)
      );
      assert.equal((await inspectResearchTask(other)).run.rootUsage.tool, 0);
      assert.equal(encodings, 0, 'encoder started before stage commit');
    } finally {
      await blocker.query('ROLLBACK');
    }
    const done = await running;
    assert.equal(done.run.status, 'completed', done.run.snapshot.code);
    assert.equal(done.run.rootUsage.tool, 2);
    assert.equal(tokenizations, 1);
    assert.equal(encodings, 1);
    assert.equal(acksLost, 1);
    assert.equal(models, 3);
    assert.deepEqual(
      (await inspectResearchKnowledge(options)).dynamicQueries.budget,
      budget(true, 2)
    );
    const published = await readResearchPublication(options);
    assert.equal(published.publication.content.text, 'Synthetic liquidity verified.');
    const report = await readFile(join(done.run.directory, 'report.md'), 'utf8');
    assert.match(report, /Synthetic cash covers redemptions/);
    const reopened = await workResearchTask({
      ...options,
      gateway: {
        mode: 'fixture',
        next: () => assert.fail('cold terminal read contacted the gateway')
      },
      embeddingBackend: {
        ...a.backend,
        tokenize: () => assert.fail('cold terminal read contacted encoder')
      }
    });
    assert.deepEqual(reopened.run.rootUsage, done.run.rootUsage);
    assert.deepEqual(await readResearchPublication(options), published);
    assert.equal(await readFile(join(done.run.directory, 'report.md'), 'utf8'), report);
  }
);

test(
  'PG Project query budget failure rolls back tool debit and the second dispatch checkpoint',
  pgEnabled,
  async (t) => {
    forbidPostgresBridge(t);
    const a = await setup(t, 1);
    const options = {
      projectDir: a.projectDir,
      runId: 'pg-rag-budget',
      question: 'Test the synthetic retrieval budget.',
      sourceManifestSha256: a.sourceManifestSha256,
      knowledgeVectorEvidence: a.vectorEvidence
    };
    await submitResearchTask(options);
    const beforeEncodes = a.encodes();
    let turns = 0;
    const done = await workResearchTask({
      ...options,
      embeddingBackend: a.backend,
      gateway: {
        mode: 'fixture',
        async next() {
          turns++;
          if (turns < 3)
            return {
              kind: 'calls',
              calls: [
                {
                  id: 'query-' + turns,
                  name: 'knowledge_query',
                  arguments: { query: 'cash ' + turns }
                }
              ]
            };
          return { kind: 'final', text: 'No further verified evidence.' };
        }
      }
    });
    assert.equal(a.encodes(), beforeEncodes + 1);
    assert.equal(done.run.rootUsage.tool, 1);
    assert.deepEqual(
      (await inspectResearchKnowledge(options)).dynamicQueries.budget,
      budget(true, 2)
    );
    assert.ok(
      done.run.snapshot.messages.find(
        (m) =>
          m.role === 'tool' &&
          m.callId === 'query-2' &&
          m.result.dispatched === false &&
          m.result.error === 'KNOWLEDGE_QUERY_BUDGET_EXHAUSTED'
      )
    );
  }
);

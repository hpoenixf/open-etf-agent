import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { acquireKnowledgeVectors } from '../src/knowledge/acquisition.mts';
import { pageVectorIdentity } from '../src/knowledge/query-tool.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import {
  createResearchProject,
  submitResearchTask,
  updateResearchProject,
  workResearchTask
} from '../src/research-project/project.mts';

const exec = promisify(execFile);
const repository = fileURLToPath(new URL('../', import.meta.url));
const researchCli = fileURLToPath(new URL('../src/research-cli.mjs', import.meta.url));
const url = process.env.OPEN_ETF_TEST_POSTGRES_URL;
const isolated = { skip: !url && 'requires the dedicated, freshly migrated PostgreSQL fixture' };
const base = {
  schemaVersion: 'research-project@1',
  gateway: {
    mode: 'fixture',
    provider: 'local',
    model: 'synthetic',
    protocol: 'fixture@1'
  }
};
const call = (id, name, args) => ({ kind: 'calls', calls: [{ id, name, arguments: args }] });

async function projectFixture(t, config) {
  const previous = {
    store: process.env.OPEN_ETF_AGENT_RUNTIME_STORE,
    database: process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL
  };
  process.env.OPEN_ETF_AGENT_RUNTIME_STORE = 'postgres';
  process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = url;
  t.after(() => {
    if (previous.store === undefined) delete process.env.OPEN_ETF_AGENT_RUNTIME_STORE;
    else process.env.OPEN_ETF_AGENT_RUNTIME_STORE = previous.store;
    if (previous.database === undefined) delete process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL;
    else process.env.OPEN_ETF_AGENT_RUNTIME_DATABASE_URL = previous.database;
  });
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'v118-profile-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const projectDir = join(directory, 'project');
  const project = await createResearchProject({ directory: projectDir, config });
  const source = join(directory, 'source.txt');
  await writeFile(source, 'Synthetic cash reserves cover redemptions. Distributions are monthly.');
  const sources = await importProjectSources({ projectDir, files: [source] });
  return { directory, projectDir, project, sources };
}

async function cli(projectDir, ...args) {
  const { stdout } = await exec(process.execPath, [researchCli, ...args, '--project', projectDir], {
    timeout: 45000
  });
  return JSON.parse(stdout);
}

async function noSqlite(projectDir) {
  const files = await readdir(projectDir, { recursive: true });
  assert.deepEqual(
    files.filter((name) => /\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?$/i.test(name)),
    []
  );
}

test(
  'hosted interaction receives, deduplicates and adopts one cold CLI reply',
  isolated,
  async (t) => {
    const f = await projectFixture(t, {
      ...base,
      capabilities: ['report', 'response'],
      interaction: { schemaVersion: 'human-interaction@1' }
    });
    const runId = 'preference';
    const options = {
      projectDir: f.projectDir,
      runId,
      sourceManifestSha256: f.sources.manifestSha256,
      question: 'Ask which distribution interval to review, then write a synthetic report.'
    };
    await submitResearchTask(options);
    let calls = 0;
    const gateway = {
      mode: 'fixture',
      async next({ messages }) {
        calls++;
        const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
        const answer = values.find((v) => v.kind === 'human-interaction@1');
        if (!answer) return call('ask', 'ask_response', { question: 'Which interval?' });
        const source = values.find((v) => v.sourceId);
        if (!source)
          return call('read', 'read_page', {
            documentId: f.sources.catalog.documents[0].id,
            page: 1
          });
        if (!values.some((v) => v.path === 'report.md'))
          return call('report', 'save_report', {
            text: '# Interval\nThe requested distribution interval is ' + answer.text + '.',
            sourceIds: [source.sourceId]
          });
        return { kind: 'final', text: 'Saved the synthetic report.' };
      }
    };
    const waiting = await workResearchTask({ ...options, gateway });
    assert.equal(waiting.run.snapshot.phase, 'awaiting-response');
    const inbox = await cli(f.projectDir, 'interaction', 'list', '--run', runId);
    assert.equal(inbox.items.length, 1);
    const { questionId } = inbox.items[0];
    const reply = join(f.directory, 'reply.txt');
    await writeFile(reply, 'monthly');
    const argv = [
      'run',
      'respond',
      '--run',
      runId,
      '--question-id',
      questionId,
      '--response-id',
      'once',
      '--text',
      reply
    ];
    const accepted = await cli(f.projectDir, ...argv);
    assert.equal(accepted.text, 'monthly');
    assert.deepEqual(await cli(f.projectDir, ...argv), accepted);
    const pending = await cli(
      f.projectDir,
      'interaction',
      'inspect',
      '--run',
      runId,
      '--question-id',
      questionId
    );
    assert.deepEqual(pending.receipt, accepted);
    assert.equal(pending.adoption, null);
    const beforeAdoption = await cli(f.projectDir, 'run', 'inspect', '--run', runId);
    assert.deepEqual(beforeAdoption.run.rootUsage, waiting.run.rootUsage);
    assert.equal(calls, 1);

    const complete = await workResearchTask({ ...options, gateway });
    assert.equal(complete.run.status, 'completed');
    const adopted = await cli(
      f.projectDir,
      'interaction',
      'inspect',
      '--run',
      runId,
      '--question-id',
      questionId
    );
    assert.deepEqual(adopted.receipt, accepted);
    assert.match(adopted.adoption.checkpointHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(await cli(f.projectDir, ...argv), accepted);
    const final = await cli(f.projectDir, 'run', 'inspect', '--run', runId);
    assert.deepEqual(final.run.rootUsage, complete.run.rootUsage);
    assert.equal(final.run.rootUsage.model, calls);
    assert.equal(calls, 4);
    await noSqlite(f.projectDir);
  }
);

// The public Project inspection exposes aggregate accounting. A separate Node
// process also opens the original read-only Session to read the full typed effect.
async function coldKnowledgeEffect(projectDir, runId, callId) {
  const script = `
    import { join } from 'node:path';
    import { readProjectJson } from './src/research-project/project.mts';
    import { openSession } from './src/session/owner.mts';
    const [directory, run, call] = process.argv.slice(1);
    const project = await readProjectJson(join(directory, 'project.json'));
    const store = await openSession({ directory: join(directory, 'sessions', run), profile: 'local-knowledge-query@1',
      readOnly: true, existingOnly: true, postgres: { connectionString: process.env.OPEN_ETF_TEST_POSTGRES_URL,
        workspace: project.projectId, namespace: run } });
    try {
      const {run: saved, budget} = await store.inspectKnowledgeQueriesAsync(run);
      process.stdout.write(JSON.stringify({ effect: await store.knowledgeQueryEffectAsync(run, call), budget,
        usage: saved.rootUsage }));
    } finally { store.close(); }
  `;
  const { stdout } = await exec(
    process.execPath,
    ['--input-type=module', '-e', script, projectDir, runId, callId],
    { cwd: repository, timeout: 45000 }
  );
  return JSON.parse(stdout);
}

test(
  'hosted knowledge query reopens the typed encoding receipt without a second debit',
  isolated,
  async (t) => {
    const config = {
      ...base,
      capabilities: ['report', 'knowledge'],
      knowledge: { algorithm: 'hybrid' }
    };
    const f = await projectFixture(t, config);
    const identity = { model: 'synthetic-local', manifestSha256: 'a'.repeat(64) };
    let encodes = 0;
    const vector = (r) => ({ vector: [1, 0], truncated: false, tokenIdsSha256: r.tokenIdsSha256 });
    const backend = {
      identity,
      maxTokens: 8,
      tokenize: async () => ({ tokenIds: [1], truncated: false }),
      encodeDocument: async (r) => vector(r),
      encodeQuery: async (r) => {
        encodes++;
        return vector(r);
      }
    };
    const prepared = await acquireKnowledgeVectors({
      projectDir: f.projectDir,
      manifestSha256: f.sources.manifestSha256,
      acquisitionId: 'seed',
      provider: {
        id: 'local-sentence-transformers',
        model: identity.model,
        revision: identity.manifestSha256
      },
      dimensions: 2,
      queries: ['unrelated prepared query'],
      backend,
      approveSelectedText: true
    });
    await updateResearchProject({
      projectDir: f.projectDir,
      expectedConfigSha256: f.project.configSha256,
      config: {
        ...config,
        knowledgeQuery: {
          schemaVersion: 'local-knowledge-query@1',
          sourceManifestSha256: f.sources.manifestSha256,
          modelManifestSha256: identity.manifestSha256,
          pageEvidenceSha256: pageVectorIdentity(prepared.vectorEvidence),
          maxTokens: 8,
          maxQueries: 2
        }
      }
    });
    const options = {
      projectDir: f.projectDir,
      runId: 'liquidity',
      question: 'Find the synthetic liquidity evidence.',
      sourceManifestSha256: f.sources.manifestSha256,
      knowledgeVectorEvidence: prepared.vectorEvidence
    };
    await submitResearchTask(options);
    const before = encodes;
    let calls = 0;
    const done = await workResearchTask({
      ...options,
      embeddingBackend: backend,
      gateway: {
        mode: 'fixture',
        async next({ messages }) {
          calls++;
          const values = messages.filter((m) => m.role === 'tool').map((m) => m.result.value);
          const evidence = values.find((v) => v.kind === 'knowledge-evidence');
          if (!evidence) return call('query', 'knowledge_query', { query: 'liquidity' });
          if (!values.some((v) => v.path === 'report.md'))
            return call('save', 'save_report', {
              text: 'Synthetic cash reserves cover redemptions.',
              sourceIds: evidence.sources.map((s) => s.sourceId)
            });
          return { kind: 'final', text: 'Saved.' };
        }
      }
    });
    assert.equal(done.run.status, 'completed');
    assert.equal(encodes, before + 1);
    const first = await coldKnowledgeEffect(f.projectDir, options.runId, 'query');
    assert.equal(first.effect.schemaVersion, 'knowledge-query-effect@1');
    assert.equal(first.effect.status, 'completed');
    assert.equal(first.effect.runId, options.runId);
    assert.equal(first.effect.call.id, 'query');
    assert.deepEqual(first.effect.encoded.vector, [1, 0]);
    assert.match(first.effect.encodedSha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(first.budget, {
      maxQueries: 2,
      reservedQueries: 1,
      reservedPhysicalOperations: 2,
      dispatchedPhysicalOperations: 2,
      completedQueries: 1,
      unsettledQueries: 0
    });
    assert.deepEqual(first.usage, done.run.rootUsage);
    assert.equal(first.usage.model, calls);
    const stopped = () => assert.fail('terminal replay dispatched new work');
    await workResearchTask({
      ...options,
      gateway: { mode: 'fixture', next: stopped },
      embeddingBackend: { ...backend, tokenize: stopped, encodeQuery: stopped }
    });
    const cold = await cli(f.projectDir, 'knowledge', 'inspect', '--run', options.runId);
    assert.deepEqual(cold.dynamicQueries.budget, first.budget);
    assert.deepEqual(await coldKnowledgeEffect(f.projectDir, options.runId, 'query'), first);
    assert.equal(encodes, before + 1);
    await noSqlite(f.projectDir);
  }
);

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createResearchProject } from '../src/research-project/project.mts';
import { queryCurrentKnowledge, rebuildCurrentKnowledge } from '../src/knowledge/current.mts';
import { multiPagePdf } from './fixtures/native-table-pdf.mjs';
import { sha256 } from '../src/artifacts/source.mts';

const projectConfig = {
  schemaVersion: 'research-project@1',
  gateway: { mode: 'fixture', provider: 'test', protocol: 'fixture@1', model: 'fixture' },
  capabilities: ['report']
};

function call(args) {
  const processResult = spawnSync(process.execPath, ['src/research-cli.mjs', ...args], {
    encoding: 'utf8',
    timeout: 15000
  });
  return {
    ...processResult,
    json: processResult.status === 0 ? JSON.parse(processResult.stdout) : null
  };
}

function accepted(result) {
  assert.equal(result.status, 0, result.stderr || String(result.error));
  return result.json;
}

function rejected(result, code) {
  assert.equal(result.status, 1, result.stderr || String(result.error));
  assert.equal(result.stdout, '');
  assert.equal(JSON.parse(result.stderr).error, code);
}

async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/current-knowledge-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project with space #1');
  const queryFile = join(root, 'query.txt');
  const { projectId } = await createResearchProject({
    directory: projectDir,
    config: projectConfig
  });
  const material = (command, ...args) =>
    call(['material', command, '--project', projectDir, ...args]);
  const knowledge = (command, ...args) =>
    call(['knowledge', command, '--project', projectDir, ...args]);
  const read = ({ documentId, revision, page, sha256 }, ...extra) =>
    knowledge(
      'read-page',
      '--id',
      documentId,
      '--revision',
      String(revision),
      '--page',
      String(page),
      ...(sha256 ? ['--sha256', sha256] : []),
      ...extra
    );
  const query = async (text, ...extra) => {
    await writeFile(queryFile, text);
    return knowledge('query', '--query', queryFile, ...extra);
  };
  return { root, projectDir, projectId, material, knowledge, read, query };
}

test('a fresh CLI process sees incremental registration, replacement, rebuild and removal of active versions', async (t) => {
  const f = await setup(t);
  const alpha = join(f.root, 'alpha.md');
  const beta = join(f.root, 'beta.txt');
  await writeFile(alpha, 'Synthetic ledger notes: retiredcertainty is classified as experimental.');
  await writeFile(beta, 'Synthetic reference: steadyblue is a separate policy.');
  const first = accepted(f.material('register', '--id', 'alpha', '--file', alpha));
  const before = accepted(f.knowledge('rebuild'));
  const objects = join(f.projectDir, 'sources', 'objects');
  assert.deepEqual(accepted(f.material('register', '--id', 'alpha', '--file', alpha)), first);
  assert.equal((await readdir(objects)).length, 1);
  assert.deepEqual(accepted(f.knowledge('rebuild')), before);
  const firstHit = accepted(await f.query('retiredcertainty')).sources[0];
  assert.deepEqual(accepted(f.read(firstHit)).source, firstHit);
  assert.equal(firstHit.revision, 1);
  assert.equal(firstHit.sha256, sha256(firstHit.text));

  accepted(f.material('register', '--id', 'beta', '--file', beta));
  const afterAdd = accepted(f.knowledge('rebuild'));
  assert.equal(afterAdd.documents, 2);
  assert.notEqual(afterAdd.indexSha256, before.indexSha256);
  await writeFile(alpha, '');
  rejected(
    f.material('replace', '--id', 'alpha', '--file', alpha, '--revision', '1'),
    'PROJECT_SOURCE_EMPTY_OR_BINARY'
  );
  assert.deepEqual(accepted(await f.query('retiredcertainty')).sources, [firstHit]);

  await writeFile(alpha, 'Synthetic update: currentcertainty replaces the former classification.');
  const second = accepted(
    f.material('replace', '--id', 'alpha', '--file', alpha, '--revision', '1')
  );
  assert.equal(second.revision, 2);
  assert.deepEqual(
    accepted(f.material('replace', '--id', 'alpha', '--file', alpha, '--revision', '1')),
    second
  );
  assert.equal((await readdir(objects)).length, 3);
  rejected(f.read(firstHit), 'MATERIAL_CONFLICT');
  assert.equal(accepted(await f.query('retiredcertainty')).status, 'no-evidence');
  const afterUpdate = accepted(f.knowledge('rebuild'));
  const latest = accepted(await f.query('currentcertainty'));
  assert.equal(latest.indexSha256, afterUpdate.indexSha256);
  assert.equal(latest.sources[0].revision, 2);
  assert.equal(accepted(await f.query('steadyblue')).sources[0].documentId, 'beta');
  const latestHit = latest.sources[0];
  assert.deepEqual(accepted(f.read(latestHit)).source, latestHit);
  rejected(f.read({ ...latestHit, sha256: '0'.repeat(64) }), 'KNOWLEDGE_PAGE_HASH_MISMATCH');

  accepted(f.material('remove', '--id', 'alpha', '--revision', '2'));
  assert.equal(accepted(await f.query('currentcertainty')).status, 'no-evidence');
  rejected(f.read(latestHit), 'MATERIAL_REMOVED');
  assert.equal(accepted(f.knowledge('rebuild')).documents, 1);
  assert.equal(accepted(await f.query('steadyblue')).sources[0].documentId, 'beta');
  accepted(f.material('remove', '--id', 'beta', '--revision', '1'));
  const empty = accepted(await f.query('steadyblue'));
  assert.equal(empty.status, 'no-evidence');
  assert.deepEqual(empty.sources, []);
  assert.equal(empty.retrieval.lexical.status, 'available');
});

test('duplicate content under distinct active IDs has one lexical hit and keeps independent removal authority', async (t) => {
  const f = await setup(t);
  const file = join(f.root, 'shared.md');
  await writeFile(file, 'Synthetic shared xylophonemark.');
  accepted(f.material('register', '--id', 'z-alias', '--file', file));
  accepted(f.material('register', '--id', 'a-first', '--file', file));
  const result = accepted(await f.query('xylophonemark'));
  assert.deepEqual(
    result.sources.map((source) => source.documentId),
    ['a-first']
  );
  assert.equal((await readdir(join(f.projectDir, 'sources', 'objects'))).length, 1);
  accepted(f.material('remove', '--id', 'a-first', '--revision', '1'));
  assert.deepEqual(
    accepted(await f.query('xylophonemark')).sources.map((source) => source.documentId),
    ['z-alias']
  );
});

test('corrupt current original fails both readback and rebuild', async (t) => {
  const f = await setup(t);
  const file = join(f.root, 'report.md');
  await writeFile(file, 'Synthetic policy trustmarker.');
  accepted(f.material('register', '--id', 'report', '--file', file));
  const [hit] = accepted(await f.query('trustmarker')).sources;
  const object = join(f.projectDir, 'sources', 'objects', hit.originalSha256 + '.bin');
  await writeFile(object, 'invalid cached original');
  rejected(f.read(hit), 'PROJECT_SOURCE_HASH_MISMATCH');
  rejected(f.knowledge('rebuild'), 'PROJECT_SOURCE_HASH_MISMATCH');
  rejected(await f.query('trustmarker'), 'PROJECT_SOURCE_HASH_MISMATCH');
});

test('the PDF path returns the exact physical page even after an earlier blank page and original-file removal', async (t) => {
  const f = await setup(t);
  const path = join(f.root, 'public-synthetic.pdf');
  const pdf = multiPagePdf([
    [[720, [80, 'Synthetic opening page.']]],
    [],
    [[720, [80, 'Liquidityanchor appears on this physical page.']]]
  ]);
  await writeFile(path, pdf);
  accepted(f.material('register', '--id', 'pdf', '--file', path));
  await rm(path);
  const rebuild = accepted(f.knowledge('rebuild'));
  assert.equal(rebuild.pages, 2);
  const [hit] = accepted(await f.query('liquidityanchor')).sources;
  assert.equal(hit.page, 3);
  assert.equal(hit.pageCount, 3);
  assert.equal(hit.originalSha256, sha256(pdf));
  assert.equal(hit.extraction, 'text-layer');
  assert.match(hit.sourceId, /:p3$/);
  assert.match(hit.text, /physical page/);
  assert.deepEqual(accepted(f.read(hit)).source, hit);
  rejected(f.read({ ...hit, page: 2, sha256: undefined }), 'KNOWLEDGE_PAGE_NO_TEXT');
});

async function fakeModel(f) {
  const manifestFile = join(f.root, 'model.json');
  const model = 'synthetic-local';
  const dimensions = 2;
  const maxTokens = 8;
  const modelManifest = JSON.stringify({
    schemaVersion: 'local-embedding-model@1',
    model,
    dimensions,
    maxTokens
  });
  await writeFile(manifestFile, modelManifest);
  const manifestSha256 = sha256(modelManifest);
  const mapping = {
    schemaVersion: 'local-embedding-runtime@1',
    modelDirectory: f.root,
    manifestFile,
    python: join(f.root, 'unavailable-local-worker')
  };
  const profile = { model, manifestSha256, dimensions, maxTokens };
  const embedding = { mapping, profile };
  const runtimeFile = join(f.root, 'embedding.json');
  await writeFile(runtimeFile, JSON.stringify(embedding));
  const backendFactory = async () => ({
    identity: { manifestSha256, model },
    maxTokens,
    tokenize: async () => ({ tokenIds: [1], truncated: false }),
    encodeDocument: async (input) => ({
      vector: [1, 0],
      truncated: false,
      tokenIdsSha256: input.tokenIdsSha256
    }),
    encodeQuery: async (input) => ({
      vector: [1, 0],
      truncated: false,
      tokenIdsSha256: input.tokenIdsSha256
    }),
    close() {}
  });
  return { embedding, runtimeFile, backendFactory };
}

test('local vector cache is version-bound, fails back to BM25 on missing worker, and rebuild repairs corruption', async (t) => {
  const f = await setup(t);
  const model = await fakeModel(f);
  const options = {
    projectDir: f.projectDir,
    projectId: f.projectId,
    embedding: model.embedding,
    backendFactory: model.backendFactory
  };
  const runtimeArgs = ['--embedding-runtime', model.runtimeFile];
  const source = join(f.root, 'sample.md');
  await writeFile(source, 'Synthetic obsoletebenchmark original.');
  accepted(f.material('register', '--id', 'report', '--file', source));

  const noWorker = accepted(f.knowledge('rebuild', ...runtimeArgs));
  assert.deepEqual(noWorker.retrieval.vector, {
    status: 'unavailable',
    reason: 'local-embedding-unavailable'
  });
  assert.equal(noWorker.retrieval.lexical.status, 'available');

  const rebuilt = await rebuildCurrentKnowledge(options);
  assert.equal(rebuilt.retrieval.vector.status, 'ready');
  assert.deepEqual(await rebuildCurrentKnowledge(options), rebuilt);
  const semantic = await queryCurrentKnowledge({ ...options, query: 'no lexical synonym' });
  assert.equal(semantic.algorithm, 'rrf');
  assert.equal(semantic.retrieval.vector.status, 'available');
  assert.equal(semantic.sources[0].revision, 1);
  const missingWorker = accepted(await f.query('obsoletebenchmark', ...runtimeArgs));
  assert.equal(missingWorker.algorithm, 'bm25');
  assert.equal(missingWorker.retrieval.vector.reason, 'local-embedding-unavailable');
  assert.equal(missingWorker.sources[0].revision, 1);

  const dir = join(f.projectDir, 'knowledge-index');
  const [cache] = await readdir(dir);
  const record = await readFile(join(dir, cache));
  await writeFile(join(dir, cache), '{}');
  const corrupt = await queryCurrentKnowledge({ ...options, query: 'obsoletebenchmark' });
  assert.equal(corrupt.retrieval.vector.reason, 'index-unreadable');
  assert.equal(corrupt.sources[0].revision, 1);
  assert.deepEqual(await rebuildCurrentKnowledge(options), rebuilt);
  assert.deepEqual(await readFile(join(dir, cache)), record);

  await writeFile(source, 'Synthetic currentbenchmark updated.');
  accepted(f.material('replace', '--id', 'report', '--file', source, '--revision', '1'));
  const fresh = await queryCurrentKnowledge({ ...options, query: 'obsoletebenchmark' });
  assert.equal(fresh.retrieval.vector.reason, 'index-not-built');
  assert.equal(fresh.status, 'no-evidence');
  const newIndex = await rebuildCurrentKnowledge(options);
  assert.notEqual(newIndex.indexSha256, rebuilt.indexSha256);
  const newResult = await queryCurrentKnowledge({ ...options, query: 'no lexical synonym' });
  assert.equal(newResult.algorithm, 'rrf');
  assert.equal(newResult.sources[0].revision, 2);
  assert.match(newResult.sources[0].text, /currentbenchmark/);
  assert.doesNotMatch(newResult.sources[0].text, /obsoletebenchmark/);
  accepted(f.material('remove', '--id', 'report', '--revision', '2'));
  const deleted = accepted(await f.query('currentbenchmark', ...runtimeArgs));
  assert.equal(deleted.status, 'no-evidence');
  assert.deepEqual(deleted.sources, []);
});

test('a query encoding across a removal returns a conflict instead of emitting retired evidence', async (t) => {
  const f = await setup(t);
  const model = await fakeModel(f);
  const options = {
    projectDir: f.projectDir,
    projectId: f.projectId,
    embedding: model.embedding,
    backendFactory: model.backendFactory
  };
  const source = join(f.root, 'sample.md');
  await writeFile(source, 'Synthetic concurrentword.');
  accepted(f.material('register', '--id', 'report', '--file', source));
  assert.equal((await rebuildCurrentKnowledge(options)).retrieval.vector.status, 'ready');
  await assert.rejects(
    queryCurrentKnowledge({
      ...options,
      query: 'concurrentword',
      backendFactory: async () => {
        const backend = await model.backendFactory();
        return {
          ...backend,
          encodeQuery: async (input) => {
            accepted(f.material('remove', '--id', 'report', '--revision', '1'));
            return backend.encodeQuery(input);
          }
        };
      }
    }),
    { code: 'MATERIAL_CONFLICT' }
  );
  assert.equal(accepted(await f.query('concurrentword')).status, 'no-evidence');
});

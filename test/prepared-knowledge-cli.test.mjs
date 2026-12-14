import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { sha256 } from '../src/artifacts/source.mts';
import { importProjectSources } from '../src/research-project/sources.mts';
import { main } from '../scripts/prepared-knowledge.mjs';
async function setup(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/prepared-cli-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const projectDir = join(root, 'project'),
    file = join(root, 'source.md');
  await writeFile(file, 'Cash covers redemptions.');
  const { manifestSha256 } = await importProjectSources({ projectDir, files: [file] });
  const modelDir = join(root, 'model');
  await mkdir(modelDir);
  const modelManifest = join(root, 'model.json'),
    bytes =
      JSON.stringify({
        schemaVersion: 'local-embedding-model@1',
        model: 'synthetic',
        revision: '1',
        dimensions: 2,
        maxTokens: 8,
        prompts: { document: '', query: '' },
        files: { 'model.safetensors': 'a'.repeat(64) }
      }) + '\n';
  await writeFile(modelManifest, bytes);
  const queries = join(root, 'queries.json');
  await writeFile(queries, JSON.stringify(['liquidity']));
  const args = [
    'prepare',
    '--project',
    projectDir,
    '--manifest',
    manifestSha256,
    '--acquisition',
    'first',
    '--model-dir',
    modelDir,
    '--model-manifest',
    modelManifest,
    '--model-sha',
    sha256(bytes),
    '--python',
    '/usr/bin/python3',
    '--queries',
    queries,
    '--approve-selected-text'
  ];
  return { root, projectDir, manifestSha256, args };
}
function injected() {
  let starts = 0,
    closes = 0,
    calls = 0;
  return {
    backendFactory: (config) => {
      starts++;
      return {
        identity: config.identity,
        maxTokens: config.maxTokens,
        tokenize: async () => {
          calls++;
          return { tokenIds: [1], truncated: false };
        },
        encodeDocument: async (r) => ({
          vector: [1, 0],
          truncated: false,
          tokenIdsSha256: r.tokenIdsSha256
        }),
        encodeQuery: async (r) => ({
          vector: [1, 0],
          truncated: false,
          tokenIdsSha256: r.tokenIdsSha256
        }),
        close: () => {
          closes++;
        }
      };
    },
    write: () => {},
    counts: () => ({ starts, closes, calls })
  };
}
test('import to prepare, cold query and export works without Runtime or HTTP', async (t) => {
  const a = await setup(t),
    deps = injected();
  await main(a.args, deps);
  assert.deepEqual(deps.counts(), { starts: 1, closes: 1, calls: 2 });
  const q = join(a.root, 'query.txt');
  await writeFile(q, 'liquidity');
  const cli = spawnSync(
    process.execPath,
    [
      'scripts/prepared-knowledge.mjs',
      'query',
      '--project',
      a.projectDir,
      '--manifest',
      a.manifestSha256,
      '--acquisition',
      'first',
      '--query',
      q
    ],
    { encoding: 'utf8' }
  );
  assert.equal(cli.status, 0, cli.stderr);
  const result = JSON.parse(cli.stdout);
  assert.equal(result.result.retrieval.channels.vector.status, 'available');
  assert.equal(result.result.sources[0].text, 'Cash covers redemptions.');
  const output = join(a.root, 'vectors.json');
  await main(
    ['export', '--project', a.projectDir, '--acquisition', 'first', '--output', output],
    deps
  );
  assert.equal(JSON.parse(await readFile(output)).schemaVersion, 'knowledge-vector-evidence@1');
  assert.deepEqual(deps.counts(), { starts: 1, closes: 1, calls: 2 });
  await assert.rejects(
    main(['export', '--project', a.projectDir, '--acquisition', 'first', '--output', output], deps),
    { code: 'EEXIST' }
  );
});
test('missing approval and changed model-manifest digest never create backend', async (t) => {
  const a = await setup(t),
    deps = injected();
  await assert.rejects(
    main(
      a.args.filter((v) => v !== '--approve-selected-text'),
      deps
    )
  );
  const wrong = [...a.args];
  wrong[wrong.indexOf('--model-sha') + 1] = '0'.repeat(64);
  await assert.rejects(main(wrong, deps), { code: 'LOCAL_MODEL_MANIFEST_CHANGED' });
  assert.equal(deps.counts().starts, 0);
});
test('query-only reuse invokes no document tokenize; source mismatch and unknown fail', async (t) => {
  const a = await setup(t),
    deps = injected();
  await main(a.args, deps);
  const next = [...a.args];
  next[next.indexOf('--acquisition') + 1] = 'second';
  next.push('--reuse', 'first');
  await main(next, deps);
  assert.deepEqual(deps.counts(), { starts: 2, closes: 2, calls: 3 });
  const q = join(a.root, 'query.txt');
  await writeFile(q, 'liquidity');
  await assert.rejects(
    main(
      [
        'query',
        '--project',
        a.projectDir,
        '--manifest',
        '0'.repeat(64),
        '--acquisition',
        'second',
        '--query',
        q
      ],
      deps
    ),
    { code: 'KNOWLEDGE_PREPARATION_SOURCE_MISMATCH' }
  );
  await mkdir(join(a.projectDir, 'knowledge-acquisitions', 'unknown'));
  await assert.rejects(
    main(
      [
        'export',
        '--project',
        a.projectDir,
        '--acquisition',
        'unknown',
        '--output',
        join(a.root, 'bad.json')
      ],
      deps
    ),
    { code: 'KNOWLEDGE_PREPARATION_INCOMPLETE' }
  );
});
test('backend failure closes resources and never substitutes synthetic or lexical vectors', async (t) => {
  const a = await setup(t);
  let closed = 0;
  const deps = {
    write: () => {},
    backendFactory: (c) => ({
      identity: c.identity,
      maxTokens: c.maxTokens,
      tokenize: async () => {
        throw Error('simulated unavailable local dependency');
      },
      encodeDocument: async () => {
        throw Error('unexpected');
      },
      encodeQuery: async () => {
        throw Error('unexpected');
      },
      close: () => {
        closed++;
      }
    })
  };
  await assert.rejects(main(a.args, deps), { code: 'EMBEDDING_ACQUISITION_INCOMPLETE' });
  assert.equal(closed, 1);
  const status = await main(['inspect', '--project', a.projectDir, '--acquisition', 'first'], {
    write: () => {},
    backendFactory: () => {
      throw Error('inspection must never spawn');
    }
  });
  assert.equal(status.status, 'unknown');
  await assert.rejects(
    main(
      [
        'export',
        '--project',
        a.projectDir,
        '--acquisition',
        'first',
        '--output',
        join(a.root, 'bad.json')
      ],
      deps
    ),
    { code: 'KNOWLEDGE_PREPARATION_INCOMPLETE' }
  );
});
test('unprepared exact query remains honest lexical fallback without any backend', async (t) => {
  const a = await setup(t);
  await main(a.args, injected());
  const q = join(a.root, 'other.txt');
  await writeFile(q, 'cash');
  const result = await main(
    [
      'query',
      '--project',
      a.projectDir,
      '--manifest',
      a.manifestSha256,
      '--acquisition',
      'first',
      '--query',
      q
    ],
    {
      write: () => {},
      backendFactory: () => {
        throw Error('query must not spawn');
      }
    }
  );
  assert.equal(result.result.retrieval.channels.vector.reason, 'query-not-in-snapshot');
  assert.equal(result.result.ranking.algorithm, 'bm25');
  assert.equal(result.result.sources[0].text, 'Cash covers redemptions.');
});
async function evaluationFixture(t) {
  const a = await setup(t);
  await main(a.args, injected());
  const q = join(a.root, 'query.txt');
  await writeFile(q, 'liquidity');
  const found = await main(
    [
      'query',
      '--project',
      a.projectDir,
      '--manifest',
      a.manifestSha256,
      '--acquisition',
      'first',
      '--query',
      q
    ],
    { write: () => {} }
  );
  const labels = join(a.root, 'labels.json');
  const input = {
    schemaVersion: 'knowledge-retrieval-evaluation@2',
    provenance: 'synthetic',
    k: 1,
    cases: [
      { query: 'liquidity', relevantSourceIds: [found.result.sources[0].sourceId] },
      { query: 'zxq921', relevantSourceIds: [] }
    ]
  };
  await writeFile(labels, JSON.stringify(input));
  return {
    ...a,
    labels,
    input,
    evaluateArgs: [
      'evaluate',
      '--project',
      a.projectDir,
      '--manifest',
      a.manifestSha256,
      '--acquisition',
      'first',
      '--labels',
      labels
    ]
  };
}
test('cold evaluation compares all three profiles with truthful vector coverage and negative labels', async (t) => {
  const a = await evaluationFixture(t);
  const cli = spawnSync(process.execPath, ['scripts/prepared-knowledge.mjs', ...a.evaluateArgs], {
    encoding: 'utf8'
  });
  assert.equal(cli.status, 0, cli.stderr);
  const r = JSON.parse(cli.stdout);
  assert.equal(r.schemaVersion, 'prepared-knowledge-evaluation@1');
  assert.equal(r.manifestSha256, a.manifestSha256);
  assert.equal(r.labelsSha256, sha256(await readFile(a.labels)));
  assert.equal(r.result.qualification, 'not-certified');
  assert.equal(r.result.provenance, 'synthetic');
  assert.equal(r.result.totalQueries, 2);
  assert.equal(r.result.vectorCoveredQueries, 1);
  assert.equal(r.result.positiveQueries, 1);
  assert.equal(r.result.negativeQueries, 1);
  assert.equal(r.result.metrics.hybrid.recallAtK, 1);
  assert.equal(r.result.metrics.bm25.recallAtK, 0);
  assert.equal(r.result.metrics.lexical.recallAtK, 0);
  assert.equal(r.result.metrics.hybrid.noEvidenceAccuracy, 1);
  assert.equal(r.result.metrics.hybrid.falsePositiveRate, 0);
});
test('evaluation is read-only, exact repeated output, never starts backend', async (t) => {
  const a = await evaluationFixture(t);
  const snapshot = async () => {
    const { readdir } = await import('node:fs/promises');
    const rows = [];
    async function walk(p) {
      for (const e of await readdir(p, { withFileTypes: true })) {
        const f = join(p, e.name);
        if (e.isDirectory()) await walk(f);
        else rows.push([f, sha256(await readFile(f))]);
      }
    }
    await walk(a.projectDir);
    return rows.sort();
  };
  const before = await snapshot();
  const deps = {
    write: () => {},
    backendFactory: () => {
      throw Error('evaluation must never spawn');
    }
  };
  const one = await main(a.evaluateArgs, deps),
    two = await main(a.evaluateArgs, deps);
  assert.deepEqual(one, two);
  assert.deepEqual(await snapshot(), before);
});
test('evaluation refuses missing/corrupt labels, scope mismatch and unknown evidence without output', async (t) => {
  const a = await evaluationFixture(t);
  let writes = 0;
  const deps = {
    write: () => writes++,
    backendFactory: () => {
      throw Error('must not spawn');
    }
  };
  const args = [...a.evaluateArgs];
  args[args.indexOf('--manifest') + 1] = '0'.repeat(64);
  await assert.rejects(main(args, deps), { code: 'KNOWLEDGE_PREPARATION_SOURCE_MISMATCH' });
  await mkdir(join(a.projectDir, 'knowledge-acquisitions', 'unknown'));
  const unknown = [...a.evaluateArgs];
  unknown[unknown.indexOf('--acquisition') + 1] = 'unknown';
  await assert.rejects(main(unknown, deps), { code: 'KNOWLEDGE_PREPARATION_INCOMPLETE' });
  for (const data of [
    '{',
    JSON.stringify({
      ...a.input,
      cases: [{ query: 'cash', relevantSourceIds: ['outside@v1:p1'] }]
    }),
    'x'.repeat(1048577),
    Buffer.from([0xff])
  ]) {
    await writeFile(a.labels, data);
    await assert.rejects(main(a.evaluateArgs, deps));
  }
  await rm(a.labels);
  await assert.rejects(main(a.evaluateArgs, deps), { code: 'ENOENT' });
  assert.equal(writes, 0);
});
test('evaluation reports negative vector false positive instead of calling coverage success', async (t) => {
  const a = await evaluationFixture(t);
  await writeFile(
    a.labels,
    JSON.stringify({
      ...a.input,
      provenance: 'externally-supplied',
      cases: [{ query: 'liquidity', relevantSourceIds: [] }]
    })
  );
  const r = await main(a.evaluateArgs, {
    write: () => {},
    backendFactory: () => {
      throw Error('must not spawn');
    }
  });
  assert.equal(r.result.vectorCoveredQueries, 1);
  assert.equal(r.result.positiveQueries, 0);
  assert.equal(r.result.metrics.hybrid.recallAtK, null);
  assert.equal(r.result.metrics.hybrid.falsePositiveRate, 1);
  assert.equal(r.result.metrics.hybrid.noEvidenceAccuracy, 0);
  assert.equal(r.result.metrics.bm25.falsePositiveRate, 0);
  assert.equal(r.result.qualification, 'not-certified');
  assert.match(r.result.boundary, /not authenticated/);
});

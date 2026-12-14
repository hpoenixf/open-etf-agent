import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile, rm, symlink, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  prepareLocalModelManifest,
  writeLocalModelManifest
} from '../src/embedding/local-model-manifest.mts';
test('large standard tokenizer JSON is inventoried while other JSON keeps the smaller bound', async (t) => {
  const a = await fixture(t);
  const content = JSON.stringify({ padding: 'x'.repeat(3 * 1024 ** 2) });
  await writeFile(join(a.modelDir, 'tokenizer.json'), content);
  const result = await prepareLocalModelManifest(a);
  assert.ok(Object.hasOwn(result.manifest.files, 'tokenizer.json'));
  await writeFile(join(a.modelDir, 'other.json'), content);
  await assert.rejects(prepareLocalModelManifest(a), { code: 'MODEL_MANIFEST_LIMIT' });
  await rm(join(a.modelDir, 'other.json'));
  await writeFile(
    join(a.modelDir, 'tokenizer.json'),
    JSON.stringify({ auto_map: { bad: 'untrusted' }, padding: 'x'.repeat(3 * 1024 ** 2) })
  );
  await assert.rejects(prepareLocalModelManifest(a), { code: 'MODEL_MANIFEST_UNSUPPORTED' });
  await writeFile(join(a.modelDir, 'tokenizer.json'), ' '.repeat(32 * 1024 ** 2 + 1));
  await assert.rejects(prepareLocalModelManifest(a), { code: 'MODEL_MANIFEST_LIMIT' });
});
async function fixture(t) {
  await mkdir('test-output', { recursive: true });
  const root = await mkdtemp(resolve('test-output/model-manifest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const modelDir = join(root, 'model');
  await mkdir(modelDir);
  await writeFile(
    join(modelDir, 'modules.json'),
    JSON.stringify([
      { type: 'sentence_transformers.models.Transformer', path: '' },
      { type: 'sentence_transformers.models.Pooling', path: '1_Pooling' }
    ])
  );
  await mkdir(join(modelDir, '1_Pooling'));
  await writeFile(join(modelDir, '1_Pooling', 'config.json'), '{}');
  await writeFile(join(modelDir, 'model.safetensors'), 'SYNTHETIC NOT REAL WEIGHTS');
  return {
    root,
    modelDir,
    model: 'synthetic',
    revision: 'fixed-test',
    dimensions: 2,
    maxTokens: 8,
    prompts: { document: 'D', query: 'Q' }
  };
}
test('offline manifest is complete, deterministic and responds to byte changes', async (t) => {
  const a = await fixture(t);
  const first = await prepareLocalModelManifest(a),
    second = await prepareLocalModelManifest(a);
  assert.deepEqual(first, second);
  assert.deepEqual(Object.keys(first.manifest.files), [
    '1_Pooling/config.json',
    'model.safetensors',
    'modules.json'
  ]);
  assert.equal(first.manifest.prompts.query, 'Q');
  await writeFile(join(a.modelDir, 'model.safetensors'), 'DIFFERENT SYNTHETIC BYTES');
  assert.notEqual((await prepareLocalModelManifest(a)).manifestSha256, first.manifestSha256);
});
test('manifest writer is exclusive and refuses to modify the model directory', async (t) => {
  const a = await fixture(t);
  await assert.rejects(
    writeLocalModelManifest({ ...a, output: join(a.modelDir, 'manifest.json') }),
    { code: 'MODEL_MANIFEST_OUTPUT_SCOPE' }
  );
  const output = join(a.root, 'manifest.json'),
    r = await writeLocalModelManifest({ ...a, output });
  assert.deepEqual(JSON.parse(await readFile(output)), r.manifest);
  await assert.rejects(writeLocalModelManifest({ ...a, output }), { code: 'EEXIST' });
});
test('symlinks, pickle/code weights, custom modules and remote code config fail closed', async (t) => {
  for (const kind of ['symlink', 'pickle', 'code', 'custom', 'remote', 'escape']) {
    const a = await fixture(t);
    if (kind === 'symlink') await symlink(join(a.root, 'missing'), join(a.modelDir, 'linked'));
    if (kind === 'pickle') await writeFile(join(a.modelDir, 'pytorch_model.bin'), 'not read');
    if (kind === 'code') await writeFile(join(a.modelDir, 'custom.py'), 'not executed');
    if (kind === 'custom' || kind === 'escape')
      await writeFile(
        join(a.modelDir, 'modules.json'),
        JSON.stringify([
          {
            type: kind === 'custom' ? 'custom.Module' : 'sentence_transformers.models.Transformer',
            path: kind === 'escape' ? '../outside' : ''
          }
        ])
      );
    if (kind === 'remote')
      await writeFile(
        join(a.modelDir, 'config.json'),
        JSON.stringify({ nested: { auto_map: { AutoModel: 'remote.Model' } } })
      );
    await assert.rejects(prepareLocalModelManifest(a), { code: 'MODEL_MANIFEST_UNSUPPORTED' });
  }
});
test('missing safetensors, invalid settings and excessive input reject without output', async (t) => {
  const a = await fixture(t);
  for (const patch of [
    { dimensions: 0 },
    { maxTokens: 0 },
    { prompts: { document: 'x' } },
    { revision: '' },
    { maxModelBytes: 8 }
  ])
    await assert.rejects(prepareLocalModelManifest({ ...a, ...patch }));
  await rm(join(a.modelDir, 'model.safetensors'));
  await assert.rejects(prepareLocalModelManifest(a), { code: 'MODEL_MANIFEST_UNSUPPORTED' });
});
test('CLI produces worker-consumable manifest bytes with exact SHA and no model execution', async (t) => {
  const { spawnSync } = await import('node:child_process'),
    { createHash } = await import('node:crypto');
  const a = await fixture(t),
    config = join(a.root, 'config.json'),
    output = join(a.root, 'cli-manifest.json');
  const { root, ...settings } = a;
  await writeFile(config, JSON.stringify(settings));
  const child = spawnSync(
    process.execPath,
    ['scripts/prepare-local-model.mjs', '--config', config, '--output', output],
    { encoding: 'utf8' }
  );
  assert.equal(child.status, 0, child.stderr);
  const result = JSON.parse(child.stdout),
    bytes = await readFile(output);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), result.manifestSha256);
  assert.equal(JSON.parse(bytes).schemaVersion, 'local-embedding-model@1');
  assert.equal(result.qualification, 'byte-inventory-only');
});
test('output parent symlink cannot place manifest inside weights', async (t) => {
  const a = await fixture(t);
  await symlink(a.modelDir, join(a.root, 'alias'));
  await assert.rejects(
    writeLocalModelManifest({ ...a, output: join(a.root, 'alias', 'manifest.json') }),
    { code: 'MODEL_MANIFEST_OUTPUT_SCOPE' }
  );
});
test('__proto__ file is included as an own manifest key and affects exact identity', async (t) => {
  const a = await fixture(t);
  await writeFile(join(a.modelDir, '__proto__'), 'first');
  const first = await prepareLocalModelManifest(a);
  assert.equal(first.fileCount, Object.keys(first.manifest.files).length);
  assert.equal(Object.hasOwn(first.manifest.files, '__proto__'), true);
  const { createHash } = await import('node:crypto');
  assert.equal(first.manifest.files.__proto__, createHash('sha256').update('first').digest('hex'));
  await writeFile(join(a.modelDir, '__proto__'), 'second');
  const second = await prepareLocalModelManifest(a);
  assert.notEqual(second.manifestSha256, first.manifestSha256);
});
test('generated manifest with __proto__ is accepted by worker full-file verification', async (t) => {
  const a = await fixture(t);
  await writeFile(join(a.modelDir, '__proto__'), 'not hidden');
  const output = join(a.root, 'worker-manifest.json'),
    result = await writeLocalModelManifest({ ...a, output });
  const { spawnSync } = await import('node:child_process');
  const code = `import importlib.util,sys,types
spec=importlib.util.spec_from_file_location('fake_test','test/local-embedding-worker.test.py')
fake_test=importlib.util.module_from_spec(spec);spec.loader.exec_module(fake_test)
fake=types.ModuleType('sentence_transformers');fake.SentenceTransformer=fake_test.FakeModel
sys.modules['sentence_transformers']=fake
fake_test.worker.main()
`;
  const request = {
    id: 1,
    operation: 'tokenize',
    manifestSha256: result.manifestSha256,
    input: { kind: 'query', text: 'cash', truncation: false }
  };
  const worker = spawnSync(
    'python3',
    [
      '-c',
      code,
      '--model-dir',
      a.modelDir,
      '--manifest',
      output,
      '--manifest-sha256',
      result.manifestSha256
    ],
    { input: JSON.stringify(request) + '\n', encoding: 'utf8', timeout: 5000 }
  );
  assert.equal(worker.status, 0, worker.stderr);
  const response = JSON.parse(worker.stdout);
  assert.equal(response.manifestSha256, result.manifestSha256);
  assert.deepEqual(
    response.result.tokenIds,
    [...'Qcash'].map((c) => c.charCodeAt(0))
  );
  assert.equal(result.fileCount, Object.keys(result.manifest.files).length);
});
